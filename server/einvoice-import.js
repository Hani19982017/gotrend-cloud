// Reading e-invoices of suppliers. Since 2025 every business in Germany has to be able to receive them:
//  - XRechnung and other EN 16931 invoices as plain XML, in both syntaxes of the standard (UN/CEFACT CII and UBL)
//  - ZUGFeRD / Factur-X: a PDF with the XML inside
// The numbers are taken from the XML exactly as they are (no guessing, no AI): supplier, invoice number, dates,
// amounts, VAT per rate, bank details. The original file is kept unchanged as the receipt (the XML is the legal
// original); an XML without a PDF gets a readable page next to it.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { Router } from 'express';
import multer from 'multer';
import PDFDocument from 'pdfkit';
import { XMLParser } from 'fast-xml-parser';
import { fileTypeFromBuffer } from 'file-type';
import { db, tx, filesDir, TMP_DIR } from './db.js';
import { getSettings } from './settings.js';
import { ratesOf, countryOf, EU_COUNTRIES } from './countries.js';
import { registerFonts, pdfToBuffer } from './pdf/common.js';
import { storeBufferFile, getEntry } from './routes.js';
import { assertFolder } from './permissions.js';
import { scheduleRefresh } from './reminders.js';
import { HttpError, wrap, str, audit, todayLocal, isDate, fmtEur, fmtDate, safeFileName } from './util.js';

const MAX_XML = 5 * 1024 * 1024;
const MAX_PDF = 25 * 1024 * 1024;

// ───────────── XML → plain object ─────────────
const LISTS = new Set([
  // CII
  'IncludedSupplyChainTradeLineItem', 'ApplicableTradeTax', 'SpecifiedTaxRegistration', 'IncludedNote', 'SpecifiedTradeSettlementPaymentMeans',
  'SpecifiedTradePaymentTerms', 'SpecifiedTradeAllowanceCharge',
  // UBL
  'InvoiceLine', 'CreditNoteLine', 'TaxTotal', 'TaxSubtotal', 'PartyTaxScheme', 'PaymentMeans', 'PaymentTerms', 'Note', 'PartyIdentification', 'AllowanceCharge',
]);
const parser = new XMLParser({
  ignoreAttributes: false, attributeNamePrefix: '@', textNodeName: '#', removeNSPrefix: true,
  parseTagValue: false, parseAttributeValue: false, trimValues: true, processEntities: true,
  isArray: (name) => LISTS.has(name),
});

const text = (v) => (v === undefined || v === null ? '' : typeof v === 'object' ? String(v['#'] ?? '') : String(v)).trim();
const first = (v) => (Array.isArray(v) ? v[0] : v);
/** "1234.50" → 123450 (exact, no floating point) */
export function centsOf(v) {
  const s = text(v).replace(/\s/g, '');
  const m = /^(-?)(\d+)(?:\.(\d+))?$/.exec(s);
  if (!m) return 0;
  const frac = (m[3] || '').padEnd(3, '0');
  const cents = Number(m[2]) * 100 + Number(frac.slice(0, 2)) + (Number(frac[2]) >= 5 ? 1 : 0);
  return m[1] ? -cents : cents;
}
const numberOf = (v) => { const n = Number(text(v)); return Number.isFinite(n) ? n : 0; };
/** CII dates are YYYYMMDD (format 102), UBL dates YYYY-MM-DD */
function dateOf(v) {
  const s = text(v?.DateTimeString ?? v);
  const m = /^(\d{4})-?(\d{2})-?(\d{2})/.exec(s);
  const iso = m ? `${m[1]}-${m[2]}-${m[3]}` : '';
  return isDate(iso) ? iso : '';
}

function partyCii(p = {}) {
  const a = p.PostalTradeAddress || {};
  const regs = p.SpecifiedTaxRegistration || [];
  const reg = (scheme) => text(regs.map((r) => r.ID).find((id) => id?.['@schemeID'] === scheme));
  const c = p.DefinedTradeContact || {};
  return {
    name: text(p.Name) || text(p.SpecifiedLegalOrganization?.TradingBusinessName),
    street: [text(a.LineOne), text(a.LineTwo)].filter(Boolean).join(', '), zip: text(a.PostcodeCode), city: text(a.CityName), country: text(a.CountryID),
    vatId: reg('VA'), taxNumber: reg('FC'),
    email: text(c.EmailURIUniversalCommunication?.URIID) || text(p.URIUniversalCommunication?.URIID), phone: text(c.TelephoneUniversalCommunication?.CompleteNumber),
    contact: text(c.PersonName),
  };
}

function fromCii(root) {
  const doc = root.ExchangedDocument || {};
  const tr = root.SupplyChainTradeTransaction || {};
  const ag = tr.ApplicableHeaderTradeAgreement || {};
  const st = tr.ApplicableHeaderTradeSettlement || {};
  const sum = st.SpecifiedTradeSettlementHeaderMonetarySummation || {};
  const means = first(st.SpecifiedTradeSettlementPaymentMeans) || {};
  const terms = first(st.SpecifiedTradePaymentTerms) || {};
  const type = text(doc.TypeCode);
  const taxTotal = [].concat(sum.TaxTotalAmount || []).map((t) => centsOf(t))[0] || 0;
  return {
    syntax: 'CII',
    profile: text(root.ExchangedDocumentContext?.GuidelineSpecifiedDocumentContextParameter?.ID),
    type, creditNote: ['381', '261', '262', '396', '532'].includes(type),
    number: text(doc.ID), issueDate: dateOf(doc.IssueDateTime),
    dueDate: dateOf(terms.DueDateDateTime), deliveryDate: dateOf(tr.ApplicableHeaderTradeDelivery?.ActualDeliverySupplyChainEvent?.OccurrenceDateTime),
    currency: text(st.InvoiceCurrencyCode) || 'EUR',
    seller: partyCii(ag.SellerTradeParty), buyer: partyCii(ag.BuyerTradeParty), buyerReference: text(ag.BuyerReference),
    net_cents: centsOf(sum.TaxBasisTotalAmount), tax_cents: taxTotal, total_cents: centsOf(sum.GrandTotalAmount),
    due_cents: sum.DuePayableAmount !== undefined ? centsOf(sum.DuePayableAmount) : centsOf(sum.GrandTotalAmount),
    taxes: (st.ApplicableTradeTax || []).map((t) => ({ category: text(t.CategoryCode), rate: numberOf(t.RateApplicablePercent), base_cents: centsOf(t.BasisAmount), tax_cents: centsOf(t.CalculatedAmount), reason: text(t.ExemptionReason) })),
    lines: (tr.IncludedSupplyChainTradeLineItem || []).map((l) => {
      const s = l.SpecifiedLineTradeSettlement || {};
      const qty = l.SpecifiedLineTradeDelivery?.BilledQuantity;
      return {
        name: text(l.SpecifiedTradeProduct?.Name), description: text(l.SpecifiedTradeProduct?.Description),
        qty: numberOf(qty), unit: text(qty?.['@unitCode']),
        price_cents: centsOf(l.SpecifiedLineTradeAgreement?.NetPriceProductTradePrice?.ChargeAmount),
        net_cents: centsOf(s.SpecifiedTradeSettlementLineMonetarySummation?.LineTotalAmount),
        rate: numberOf(first(s.ApplicableTradeTax)?.RateApplicablePercent),
      };
    }),
    payment: {
      iban: text(means.PayeePartyCreditorFinancialAccount?.IBANID), bic: text(means.PayeeSpecifiedCreditorFinancialInstitution?.BICID),
      holder: text(means.PayeePartyCreditorFinancialAccount?.AccountName), reference: text(st.PaymentReference), terms: text(terms.Description),
    },
    notes: (doc.IncludedNote || []).map((n) => text(n.Content)).filter(Boolean),
  };
}

function partyUbl(wrap = {}) {
  const p = wrap.Party || {};
  const a = p.PostalAddress || {};
  const schemes = p.PartyTaxScheme || [];
  const ids = schemes.map((s) => ({ id: text(s.CompanyID), scheme: text(s.TaxScheme?.ID) }));
  return {
    name: text(p.PartyName?.Name) || text(p.PartyLegalEntity?.RegistrationName),
    street: [text(a.StreetName), text(a.AdditionalStreetName)].filter(Boolean).join(', '), zip: text(a.PostalZone), city: text(a.CityName), country: text(a.Country?.IdentificationCode),
    vatId: ids.find((x) => x.scheme.toUpperCase() === 'VAT')?.id || '', taxNumber: ids.find((x) => x.scheme.toUpperCase() !== 'VAT')?.id || '',
    email: text(p.Contact?.ElectronicMail) || text(p.EndpointID), phone: text(p.Contact?.Telephone), contact: text(p.Contact?.Name),
  };
}

function fromUbl(root, creditNote) {
  const sum = root.LegalMonetaryTotal || {};
  const taxTotals = root.TaxTotal || [];
  const main = taxTotals.find((t) => (t.TaxSubtotal || []).length) || taxTotals[0] || {};
  const means = first(root.PaymentMeans) || {};
  const lines = (creditNote ? root.CreditNoteLine : root.InvoiceLine) || [];
  const type = text(creditNote ? root.CreditNoteTypeCode : root.InvoiceTypeCode) || (creditNote ? '381' : '380');
  return {
    syntax: 'UBL',
    profile: text(root.CustomizationID),
    type, creditNote,
    number: text(root.ID), issueDate: dateOf(root.IssueDate),
    dueDate: dateOf(root.DueDate) || dateOf(means.PaymentDueDate), deliveryDate: dateOf(root.Delivery?.ActualDeliveryDate),
    currency: text(root.DocumentCurrencyCode) || 'EUR',
    seller: partyUbl(root.AccountingSupplierParty), buyer: partyUbl(root.AccountingCustomerParty), buyerReference: text(root.BuyerReference),
    net_cents: centsOf(sum.TaxExclusiveAmount), tax_cents: centsOf(main.TaxAmount), total_cents: centsOf(sum.TaxInclusiveAmount),
    due_cents: sum.PayableAmount !== undefined ? centsOf(sum.PayableAmount) : centsOf(sum.TaxInclusiveAmount),
    taxes: (main.TaxSubtotal || []).map((t) => ({ category: text(t.TaxCategory?.ID), rate: numberOf(t.TaxCategory?.Percent), base_cents: centsOf(t.TaxableAmount), tax_cents: centsOf(t.TaxAmount), reason: text(t.TaxCategory?.TaxExemptionReason) })),
    lines: lines.map((l) => {
      const qty = creditNote ? l.CreditedQuantity : l.InvoicedQuantity;
      return {
        name: text(l.Item?.Name), description: text(l.Item?.Description),
        qty: numberOf(qty), unit: text(qty?.['@unitCode']),
        price_cents: centsOf(l.Price?.PriceAmount), net_cents: centsOf(l.LineExtensionAmount),
        rate: numberOf(l.Item?.ClassifiedTaxCategory?.Percent),
      };
    }),
    payment: {
      iban: text(means.PayeeFinancialAccount?.ID), bic: text(means.PayeeFinancialAccount?.FinancialInstitutionBranch?.ID),
      holder: text(means.PayeeFinancialAccount?.Name), reference: text(means.PaymentID), terms: text(first(root.PaymentTerms)?.Note),
    },
    notes: (root.Note || []).map((n) => text(n)).filter(Boolean),
  };
}

/**
 * An e-invoice (CII or UBL) as one plain object, or null when the XML is something else.
 * Throws for XML that tries to load things from outside (a DTD has no place in an invoice).
 */
export function parseEInvoice(xml) {
  const s = Buffer.isBuffer(xml) ? xml.toString('utf8') : String(xml || '');
  if (!s.trim().startsWith('<') || s.length > MAX_XML) return null;
  if (/<!DOCTYPE|<!ENTITY/i.test(s)) throw new HttpError(400, 'ملف XML مو مقبول (فيه تعريفات خارجية)');
  let o;
  try { o = parser.parse(s); } catch { return null; }
  let data = null;
  if (o.CrossIndustryInvoice) data = fromCii(o.CrossIndustryInvoice);
  else if (o.Invoice && (o.Invoice.AccountingSupplierParty || o.Invoice.InvoiceLine)) data = fromUbl(o.Invoice, false);
  else if (o.CreditNote && (o.CreditNote.AccountingSupplierParty || o.CreditNote.CreditNoteLine)) data = fromUbl(o.CreditNote, true);
  if (!data || !data.number || (!data.total_cents && !data.lines.length)) return null;
  // older ZUGFeRD files (1.0) name the totals differently; without a grand total the lines give it
  if (!data.total_cents) data.total_cents = data.net_cents + data.tax_cents;
  return data;
}

/** The invoice XML inside a ZUGFeRD / Factur-X PDF, or null for an ordinary PDF. */
export async function xmlFromPdf(buffer) {
  if (!buffer || buffer.length > MAX_PDF) return null;
  // quick look first: a PDF without embedded files is never opened by the PDF reader
  if (!buffer.includes('EmbeddedFile') && !buffer.includes('/AF')) return null;
  let task = null;
  try {
    const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
    task = getDocument({ data: new Uint8Array(buffer), verbosity: 0, isEvalSupported: false, useSystemFonts: false, disableFontFace: true });
    const doc = await task.promise;
    const list = await doc.getAttachments();
    if (!list || !list.size) return null;
    const names = [...list.keys()];
    const known = ['factur-x.xml', 'zugferd-invoice.xml', 'xrechnung.xml'];
    const ordered = [...names.filter((n) => known.includes(String(list.get(n)?.filename || n).toLowerCase())), ...names.filter((n) => /\.xml$/i.test(String(list.get(n)?.filename || n)))];
    for (const id of [...new Set(ordered)]) {
      const content = await doc.getAttachmentContent(id);
      const bytes = content?.content || content;
      if (!bytes || !bytes.length || bytes.length > MAX_XML) continue;
      const xml = Buffer.from(bytes).toString('utf8').replace(/^﻿/, '');
      let ok = null;
      try { ok = parseEInvoice(xml); } catch { ok = null; }
      if (ok) return { xml, name: String(list.get(id)?.filename || id), data: ok };
    }
    return null;
  } catch {
    return null;
  } finally {
    try { await task?.destroy(); } catch { /* ignore */ }
  }
}

/** What kind of file this is and the invoice in it: { kind: 'xml'|'pdf', data, xml } or null (not an e-invoice). */
export async function readEInvoiceFile(buffer) {
  const type = await fileTypeFromBuffer(buffer).catch(() => null);
  if (type?.mime === 'application/pdf') {
    const r = await xmlFromPdf(buffer);
    return r ? { kind: 'pdf', data: r.data, xml: r.xml } : null;
  }
  if (type && type.mime !== 'application/xml') return null;
  if (buffer.length > MAX_XML) return null;
  const xml = buffer.toString('utf8').replace(/^﻿/, '');
  const data = parseEInvoice(xml);
  return data ? { kind: 'xml', data, xml } : null;
}

// ───────────── The invoice as a receipt of the company ─────────────

/** What the receipt keeps from the XML (shown on the receipt, used for exact VAT and the booking file). */
export function summaryOf(d) {
  return {
    syntax: d.syntax, profile: d.profile, type: d.type, creditNote: d.creditNote, number: d.number, issueDate: d.issueDate, dueDate: d.dueDate,
    deliveryDate: d.deliveryDate, currency: d.currency,
    seller: d.seller, net_cents: d.net_cents, tax_cents: d.tax_cents, total_cents: d.total_cents, due_cents: d.due_cents,
    taxes: d.taxes.map((t) => ({ category: t.category, rate: t.rate, base_cents: t.base_cents, tax_cents: t.tax_cents })),
    lines: d.lines.slice(0, 60).map((l) => ({ name: str(l.name, 200), qty: l.qty, unit: l.unit, price_cents: l.price_cents, net_cents: l.net_cents, rate: l.rate })),
    payment: d.payment,
  };
}

/** Fields of a receipt from an e-invoice (the person can still change every one of them). */
export function entryFieldsFrom(d, settings = getSettings()) {
  const rates = ratesOf(settings);
  const taxed = d.taxes.filter((t) => t.category === 'S' && t.rate > 0);
  // one VAT rate → the receipt's rate; several → kept per rate in the e-invoice data (ledger.js counts them exactly)
  const single = taxed.length === 1 && d.taxes.filter((t) => t.base_cents !== 0).length === 1 && rates.includes(taxed[0].rate) ? taxed[0].rate : null;
  const what = d.lines.map((l) => l.name).filter(Boolean).slice(0, 3).join(', ');
  // "VAT reverse charge" on an invoice from another country: the company owes the VAT itself (§ 13b UStG)
  const home = countryOf(settings);
  const from = String(d.seller.country || '').toUpperCase();
  const reverse = !d.creditNote && d.taxes.length > 0 && d.taxes.every((t) => t.category === 'AE') && from && from !== home
    ? (EU_COUNTRIES.includes(from) ? 'eu' : 'non_eu') : null;
  const notes = [
    // a credit note takes money off an earlier invoice: it is kept with its amount in the note and not counted as an
    // expense, the accountant books it against the invoice it belongs to
    d.creditNote ? `GUTSCHRIFT über ${fmtEur(Math.abs(d.total_cents), 'de', { country: 'DE', currency: /^[A-Z]{3}$/.test(d.currency) ? d.currency : 'EUR' })} – nicht als Ausgabe gezählt, bitte mit der Steuerberatung verbuchen` : '',
    d.dueDate ? `Fällig: ${fmtDate(d.dueDate)}` : '',
    d.payment.iban ? `IBAN: ${d.payment.iban}${d.payment.holder ? ` (${d.payment.holder})` : ''}` : '',
    d.payment.reference && d.payment.reference !== d.number ? `Verwendungszweck: ${d.payment.reference}` : '',
    d.payment.terms ? d.payment.terms.replace(/\s+/g, ' ').slice(0, 300) : '',
    d.currency !== (settings.region?.currency || 'EUR') ? `Währung der Rechnung: ${d.currency}` : '',
  ].filter(Boolean).join('\n');
  return {
    vendor: str(d.seller.name, 150),
    date: isDate(d.issueDate) ? d.issueDate : todayLocal(),
    description: str([what, d.lines.length > 3 ? '…' : ''].filter(Boolean).join(' ') || `Rechnung ${d.number}`, 500),
    amount_cents: d.creditNote ? 0 : Math.abs(d.total_cents),
    vat_rate: d.creditNote || reverse ? null : single,
    reverse_charge: reverse,
    doc_number: str(d.number, 60),
    notes: str(notes, 2000),
  };
}

/** The standard's unit codes as people write them (anything else is shown as it is). */
const UNIT_LABEL = { C62: 'Stk.', H87: 'Stk.', HUR: 'Std.', LS: 'pauschal', MON: 'Monat', DAY: 'Tag', WEE: 'Woche', ANN: 'Jahr', MIN: 'Min.', KMT: 'km', MTR: 'm', MTK: 'm²', MTQ: 'm³', KGM: 'kg', GRM: 'g', TNE: 't', LTR: 'l', MLT: 'ml', KWH: 'kWh', XPK: 'Paket', XPP: 'Stk.', SET: 'Set', PR: 'Paar' };

/** A page a person can read, for invoices that arrived as XML only (the XML itself stays the original). */
export async function readablePdf(d) {
  const doc = new PDFDocument({ size: 'A4', margins: { top: 50, bottom: 50, left: 50, right: 50 }, info: { Title: `E-Rechnung ${d.number}`, Creator: 'NIVO SMART' } });
  registerFonts(doc, 'inter');
  const W = 595.28 - 100;
  const mid = '#6b7280';
  const dark = '#111827';
  const money = { country: 'DE', currency: /^[A-Z]{3}$/.test(d.currency) ? d.currency : 'EUR' };
  const eur = (c) => fmtEur(c, 'de', money);
  const t = (s, x, y, o = {}) => doc.font(o.font || 'R').fontSize(o.size || 9).fillColor(o.color || dark).text(String(s ?? ''), x, y, { width: o.width, align: o.align || 'left', lineBreak: o.lineBreak ?? true });
  let y = 50;
  t('Lesefassung einer E-Rechnung (XML)', 50, y, { size: 8, color: mid });
  t('Das Original ist die XML-Datei. Diese Seite wurde daraus erzeugt.', 50, y, { size: 8, color: mid, width: W, align: 'right' });
  y += 20;
  t(`${d.creditNote ? 'Gutschrift' : 'Rechnung'} ${d.number}`, 50, y, { font: 'B', size: 18 });
  y = doc.y + 10;
  const party = (p) => [p.name, p.street, [p.zip, p.city].filter(Boolean).join(' '), p.country, p.vatId && `USt-IdNr. ${p.vatId}`, p.taxNumber && `Steuernr. ${p.taxNumber}`, p.email, p.phone].filter(Boolean).join('\n');
  t('Rechnungssteller', 50, y, { font: 'M', size: 8, color: mid });
  t('Rechnungsempfänger', 50 + W / 2, y, { font: 'M', size: 8, color: mid });
  y += 12;
  t(party(d.seller), 50, y, { width: W / 2 - 10 });
  const left = doc.y;
  t(party(d.buyer), 50 + W / 2, y, { width: W / 2 - 10 });
  y = Math.max(left, doc.y) + 14;
  const meta = [['Rechnungsdatum', fmtDate(d.issueDate)], d.deliveryDate && ['Leistungsdatum', fmtDate(d.deliveryDate)], d.dueDate && ['Fällig am', fmtDate(d.dueDate)], d.buyerReference && ['Käuferreferenz', d.buyerReference], ['Währung', d.currency]].filter(Boolean);
  for (const [k, v] of meta) { t(k, 50, y, { color: mid, width: 120 }); t(v, 175, y, { font: 'M', width: 300 }); y += 13; }
  y += 8;
  const cols = [[50, 250, 'Bezeichnung', 'left'], [305, 60, 'Menge', 'right'], [370, 70, 'Einzelpreis', 'right'], [445, 35, 'USt.', 'right'], [485, 60, 'Netto', 'right']];
  const head = () => { for (const [x, w, label, align] of cols) t(label, x, y, { font: 'M', size: 8, color: mid, width: w, align }); y += 13; doc.moveTo(50, y - 2).lineTo(545, y - 2).lineWidth(0.6).strokeColor('#d1d5db').stroke(); y += 3; };
  head();
  for (const l of d.lines) {
    const name = [l.name, l.description].filter(Boolean).join(' – ') || '—';
    doc.font('R').fontSize(9);
    const h = doc.heightOfString(name, { width: 250 }) + 5;
    if (y + h > 760) { doc.addPage(); y = 50; head(); }
    t(name, 50, y, { width: 250 });
    t(`${String(l.qty).replace('.', ',')} ${UNIT_LABEL[l.unit] ?? l.unit}`.trim(), 305, y, { width: 60, align: 'right' });
    t(eur(l.price_cents), 370, y, { width: 70, align: 'right' });
    t(`${String(l.rate).replace('.', ',')} %`, 445, y, { width: 35, align: 'right' });
    t(eur(l.net_cents), 485, y, { width: 60, align: 'right' });
    y += h;
  }
  if (y > 660) { doc.addPage(); y = 50; }
  y += 8;
  const row = (k, v, bold) => { t(k, 330, y, { font: bold ? 'B' : 'R', size: bold ? 10.5 : 9, color: bold ? dark : mid, width: 130 }); t(v, 445, y, { font: bold ? 'B' : 'R', size: bold ? 10.5 : 9, width: 100, align: 'right' }); y += bold ? 17 : 14; };
  row('Summe netto', eur(d.net_cents));
  for (const x of d.taxes) row(x.category === 'S' ? `USt. ${String(x.rate).replace('.', ',')} % auf ${eur(x.base_cents)}` : `${x.category}: ${x.reason || 'ohne Umsatzsteuer'}`.slice(0, 40), eur(x.tax_cents));
  row('Gesamtbetrag', eur(d.total_cents), true);
  if (d.due_cents !== d.total_cents) row('Zahlbetrag', eur(d.due_cents), true);
  y += 6;
  const pay = [d.payment.iban && `IBAN ${d.payment.iban}`, d.payment.bic && `BIC ${d.payment.bic}`, d.payment.holder, d.payment.reference && `Verwendungszweck: ${d.payment.reference}`, d.payment.terms].filter(Boolean).join('\n');
  if (pay) { t('Zahlung', 50, y, { font: 'M', size: 8, color: mid }); y += 12; t(pay, 50, y, { width: W }); y = doc.y + 8; }
  if (d.notes.length) { t('Hinweise', 50, y, { font: 'M', size: 8, color: mid }); y += 12; t(d.notes.join('\n').slice(0, 3000), 50, y, { width: W, size: 8.5 }); }
  return pdfToBuffer(doc);
}

/** Stores an XML file as a receipt file (downloads only: XML is never shown inside the app's own pages). */
function storeXmlFile(entryId, xml, name) {
  const buf = Buffer.from(xml, 'utf8');
  const stored = `${Date.now()}_${crypto.randomBytes(8).toString('hex')}.xml`;
  fs.writeFileSync(path.join(filesDir(), stored), buf);
  const sha = crypto.createHash('sha256').update(buf).digest('hex');
  const dup = db.prepare(`SELECT f.entry_id, e.date, e.vendor FROM files f JOIN entries e ON e.id = f.entry_id
    WHERE f.sha256 = ? AND e.deleted_at IS NULL AND f.entry_id != ? LIMIT 1`).get(sha, entryId);
  db.prepare('INSERT INTO files (entry_id, original_name, stored_name, mime, size, sha256) VALUES (?,?,?,?,?,?)')
    .run(entryId, str(name, 200) || 'rechnung.xml', stored, 'application/xml', buf.length, sha);
  return dup ? { file: name, ...dup } : null;
}

/**
 * Creates the receipt for an e-invoice file. `fields` (from a form or an e-mail) win over what the XML says.
 * Returns { entry, duplicate, einvoice } — the caller has checked that the person may use the folder.
 */
export async function importEInvoice(buffer, originalName, { folder = 'purchase', fields = {}, read = null } = {}) {
  const r = read || await readEInvoiceFile(buffer);
  if (!r) return null;
  const settings = getSettings();
  const f = { ...entryFieldsFrom(r.data, settings), ...Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== undefined && v !== '' && v !== null)) };
  const expense = ['purchase', 'subscription', 'other'].includes(folder);
  const id = tx(() => Number(db.prepare(`INSERT INTO entries (folder, date, vendor, description, amount_cents, payment_method, notes, vat_rate, doc_number, einvoice_json, reverse_charge)
    VALUES (?, ?, ?, ?, ?, 'bank', ?, ?, ?, ?, ?)`).run(folder, f.date, f.vendor, f.description, f.amount_cents, f.notes, ['bank', 'loan'].includes(folder) ? null : f.vat_rate, f.doc_number,
    JSON.stringify(summaryOf(r.data)), expense ? f.reverse_charge : null).lastInsertRowid));
  let duplicate = null;
  try {
    const base = safeFileName(`${r.data.seller.name || 'Rechnung'}_${r.data.number}`, 80);
    if (r.kind === 'pdf') {
      duplicate = (await storeBufferFile(id, buffer, originalName || `${base}.pdf`)).duplicate;
    } else {
      duplicate = storeXmlFile(id, r.xml, /\.xml$/i.test(originalName || '') ? originalName : `${base}.xml`);
      await storeBufferFile(id, await readablePdf(r.data), `${base}_Lesefassung.pdf`);
    }
  } catch (e) {
    db.prepare('DELETE FROM entries WHERE id = ?').run(id);
    throw e;
  }
  return { entry: getEntry(id), duplicate, einvoice: summaryOf(r.data) };
}

/**
 * A PDF that was stored as an ordinary receipt and turns out to carry an e-invoice: its data is attached to the
 * receipt when the amounts agree (or no amount was typed), so VAT and invoice number are exact.
 */
export async function attachEInvoiceData(entryId) {
  const entry = db.prepare('SELECT * FROM entries WHERE id = ?').get(entryId);
  if (!entry || entry.einvoice_json || ['bank', 'loan', 'register'].includes(entry.folder)) return false;
  const files = db.prepare("SELECT stored_name FROM files WHERE entry_id = ? AND mime = 'application/pdf' ORDER BY id").all(entryId);
  for (const file of files) {
    const p = path.join(filesDir(), path.basename(file.stored_name));
    if (!fs.existsSync(p) || fs.statSync(p).size > MAX_PDF) continue;
    const r = await xmlFromPdf(fs.readFileSync(p));
    if (!r) continue;
    const f = entryFieldsFrom(r.data);
    if (entry.amount_cents && entry.amount_cents !== f.amount_cents) return false; // the person typed another amount: theirs counts
    db.prepare(`UPDATE entries SET einvoice_json = ?, doc_number = CASE WHEN doc_number = '' THEN ? ELSE doc_number END,
        vat_rate = CASE WHEN amount_cents = 0 OR vat_rate IS NULL THEN ? ELSE vat_rate END,
        reverse_charge = CASE WHEN reverse_charge IS NULL AND folder IN ('purchase', 'subscription', 'other') THEN ? ELSE reverse_charge END,
        notes = CASE WHEN ? = 1 AND notes = '' THEN ? ELSE notes END,
        amount_cents = CASE WHEN amount_cents = 0 THEN ? ELSE amount_cents END, vendor = CASE WHEN vendor = '' THEN ? ELSE vendor END WHERE id = ?`)
      .run(JSON.stringify(summaryOf(r.data)), f.doc_number, f.vat_rate, f.reverse_charge, r.data.creditNote ? 1 : 0, f.notes, f.amount_cents, f.vendor, entryId);
    return true;
  }
  return false;
}

// ───────────── API ─────────────
export const eInvoiceRouter = Router();

const upload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, TMP_DIR),
    filename: (_req, _file, cb) => cb(null, `einv_${Date.now()}_${crypto.randomBytes(8).toString('hex')}.upload`),
  }),
  limits: { fileSize: MAX_PDF, files: 10 },
  defParamCharset: 'utf8',
});
const cleanup = (files) => { for (const f of files || []) fs.rmSync(f.path, { force: true }); };

/** Looks into a file without storing anything: is it an e-invoice, and what does it say? (fills the receipt form) */
eInvoiceRouter.post('/einvoice/read', upload.single('file'), wrap(async (req, res) => {
  try {
    if (!req.file) throw new HttpError(400, 'ما في ملف');
    const r = await readEInvoiceFile(fs.readFileSync(req.file.path));
    if (!r) return res.json({ einvoice: false });
    res.json({ einvoice: true, kind: r.kind, fields: entryFieldsFrom(r.data), data: summaryOf(r.data) });
  } finally {
    cleanup(req.file ? [req.file] : []);
  }
}));

/**
 * E-invoices of suppliers → receipts, one per file (XML or ZUGFeRD PDF). A file that is not an e-invoice is
 * reported back and not stored (the normal upload takes photos and ordinary PDFs).
 */
eInvoiceRouter.post('/einvoice/import', upload.array('files', 10), wrap(async (req, res) => {
  try {
    const folder = ['purchase', 'subscription', 'other'].includes(req.body.folder) ? req.body.folder : 'purchase';
    assertFolder(req, folder);
    if (!req.files?.length) throw new HttpError(400, 'ما في ملف');
    const imported = [];
    const skipped = [];
    for (const file of req.files) {
      const buffer = fs.readFileSync(file.path);
      const read = await readEInvoiceFile(buffer);
      if (!read) { skipped.push(file.originalname); continue; }
      const r = await importEInvoice(buffer, file.originalname, { folder, read });
      audit(req, 'create', 'entry', r.entry.id, { from: 'einvoice', number: r.einvoice.number, vendor: r.entry.vendor, amount: r.entry.amount_cents });
      imported.push({ entry: r.entry, duplicate: r.duplicate });
    }
    if (!imported.length) throw new HttpError(400, 'هالملف مو فاتورة إلكترونية (XRechnung أو ZUGFeRD). الصور وملفات PDF العادية بتنرفع من «ارفع ملف»');
    scheduleRefresh(req.tenant.id);
    res.json({ imported, skipped });
  } finally {
    cleanup(req.files);
  }
}));
