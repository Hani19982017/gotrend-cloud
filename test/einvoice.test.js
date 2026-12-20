// E-invoices: every issued invoice carries its data as EN 16931 XML inside the PDF (ZUGFeRD / Factur-X) and can go
// out as XRechnung; e-invoices of suppliers (XML in both syntaxes, ZUGFeRD PDFs) become receipts with exact VAT.
// The XML written here is also checked with the official rule sets (XML schema, EN 16931 schematron, XRechnung
// schematron) — see docs/LAUNCH.md; these tests keep the structure and the sums from breaking. Run: npm test
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { XMLParser } from 'fast-xml-parser';

process.env.DATA_DIR ||= fs.mkdtempSync(path.join(os.tmpdir(), 'gt-einv-unit-'));

const PORT = 3992;
const BASE = `http://localhost:${PORT}`;
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'gt-einv-'));
let proc;

const jars = {};
async function api(who, method, url, body, { raw = false, form = null } = {}) {
  const h = { 'x-gt': '1', cookie: jars[who] || '' };
  let payload;
  if (form) payload = form;
  else if (body !== undefined) { h['content-type'] = 'application/json'; payload = JSON.stringify(body); }
  const res = await fetch(BASE + url, { method, headers: h, body: payload });
  const sc = res.headers.get('set-cookie');
  if (sc) jars[who] = sc.split(';')[0];
  if (raw) return res;
  const data = res.headers.get('content-type')?.includes('json') ? await res.json() : await res.text();
  return { status: res.status, data };
}
const xmlp = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '@', textNodeName: '#', removeNSPrefix: true, parseTagValue: false, isArray: (n) => ['IncludedSupplyChainTradeLineItem', 'ApplicableTradeTax', 'SpecifiedTaxRegistration', 'IncludedNote'].includes(n) });
const val = (v) => (typeof v === 'object' && v !== null ? v['#'] : v);
const num = (v) => Math.round(Number(val(v)) * 100);

before(async () => {
  proc = spawn(process.execPath, ['server/index.js'], { env: { ...process.env, PORT: String(PORT), DATA_DIR: DATA, NO_JOBS: '1', API_RATE_LIMIT: '100000', AUTH_RATE_LIMIT: '500' }, stdio: 'pipe' });
  proc.stderr.on('data', (d) => process.stderr.write(d));
  for (let i = 0; i < 300; i++) {
    try { const r = await fetch(`${BASE}/api/health`); if (r.ok) return; } catch { /* wait */ }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('server did not start');
});
after(() => {
  proc?.kill();
  fs.rmSync(DATA, { recursive: true, force: true });
});

const COMPANY = { name: 'Muster & Söhne GmbH', owner: 'Max Mustermann', street: 'Hauptstraße 12', zip: '45879', city: 'Gelsenkirchen', phone: '+49 209 123456', email: 'info@muster-soehne.de', vatId: 'DE123456789', taxNumber: '319/5912/3456', bankName: 'Sparkasse', accountHolder: 'Muster & Söhne GmbH', iban: 'DE89370400440532013000', bic: 'COBADEFFXXX' };
let clientId;
let invoiceId;
let invoiceNumber;
let stornoId;
let sellerXml;
let sellerPdf;

test('an issued invoice is a ZUGFeRD invoice: PDF/A-3 with the EN 16931 data inside', async () => {
  let r = await api('S', 'POST', '/api/auth/signup', { company: 'Muster & Söhne GmbH', name: 'Max Mustermann', email: 'max@muster.test', password: 'geheim123', acceptTerms: true, business: true, taxMode: 'standard', country: 'DE' });
  assert.equal(r.status, 200);
  r = await api('S', 'PUT', '/api/settings', { company: COMPANY });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  r = await api('S', 'POST', '/api/clients', { company: 'Kunde <Test> & Partner AG', contact: 'Erika Beispiel', street: 'Musterweg 5', zip: '10115', city: 'Berlin', country: 'Deutschland', email: 'rechnung@kunde.test', vat_id: 'DE987654321', buyer_reference: '04011000-12345-06' });
  clientId = r.data.id;
  r = await api('S', 'POST', '/api/invoices', { client_id: clientId, title: 'Website-Relaunch', service_from: '2026-11-01', service_to: '2026-11-30', items: [
    { description: 'Webdesign\nStartseite und 5 Unterseiten', qty: 1, unit: 'Pauschal', price: 2400, tax_rate: 19 },
    { description: 'Beratung', qty: 3.5, unit: 'Std.', price: 95, tax_rate: 19 },
    { description: 'Fachbuch', qty: 2, unit: 'Stk.', price: 29.9, tax_rate: 7 },
    { description: 'Treuerabatt', qty: 1, unit: '', price: -45, tax_rate: 19 },
  ] });
  invoiceId = r.data.id;
  // a draft says what is missing (here: nothing) and has no XML yet
  r = await api('S', 'GET', `/api/invoices/${invoiceId}`);
  assert.deepEqual(r.data.einvoice, { ready: false, embedded: false, missing: [], xrechnung: false, xrechnungMissing: [] });
  r = await api('S', 'GET', `/api/invoices/${invoiceId}/xml`);
  assert.equal(r.status, 404);
  r = await api('S', 'POST', `/api/invoices/${invoiceId}/issue`);
  assert.equal(r.status, 200, JSON.stringify(r.data));
  invoiceNumber = r.data.number;
  r = await api('S', 'GET', `/api/invoices/${invoiceId}`);
  assert.deepEqual(r.data.einvoice, { ready: true, embedded: true, missing: [], xrechnung: true, xrechnungMissing: [] });
  assert.equal(r.data.client.buyer_reference, '04011000-12345-06', 'frozen with the invoice');

  // the PDF: archive format, the XML attached as the invoice's other form
  let res = await api('S', 'GET', `/api/invoices/${invoiceId}/pdf`, undefined, { raw: true });
  sellerPdf = Buffer.from(await res.arrayBuffer());
  const pdfText = sellerPdf.toString('latin1');
  assert.ok(pdfText.startsWith('%PDF-1.7'));
  for (const needle of ['/AFRelationship /Alternative', '(factur-x.xml)', '/Subtype /text#2Fxml', '/OutputIntents', '/GTS_PDFA1']) assert.ok(pdfText.includes(needle), `PDF has ${needle}`);
  // (the description of the file is stored compressed or plain, depending on the PDF library)
  const { xmlFromPdf } = await import('../server/einvoice-import.js');
  const inside = await xmlFromPdf(sellerPdf);
  assert.ok(inside, 'a PDF reader finds the invoice data');
  assert.equal(inside.name, 'factur-x.xml');

  res = await api('S', 'GET', `/api/invoices/${invoiceId}/xml`, undefined, { raw: true });
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-disposition'), /attachment; filename=".+\.xml"/);
  sellerXml = await res.text();
  assert.equal(inside.xml, sellerXml, 'the XML in the PDF is the XML that is handed out');
});

test('the XML says what the invoice says: parties, lines, VAT per rate, sums that add up', async () => {
  const inv = xmlp.parse(sellerXml).CrossIndustryInvoice;
  assert.equal(inv.ExchangedDocumentContext.GuidelineSpecifiedDocumentContextParameter.ID, 'urn:cen.eu:en16931:2017');
  assert.equal(inv.ExchangedDocument.ID, invoiceNumber);
  assert.equal(inv.ExchangedDocument.TypeCode, '380');
  assert.match(val(inv.ExchangedDocument.IssueDateTime.DateTimeString), /^\d{8}$/);
  assert.equal(inv.ExchangedDocument.IssueDateTime.DateTimeString['@format'], '102');
  const tr = inv.SupplyChainTradeTransaction;
  const ag = tr.ApplicableHeaderTradeAgreement;
  assert.equal(ag.BuyerReference, '04011000-12345-06');
  assert.equal(ag.SellerTradeParty.Name, 'Muster & Söhne GmbH', 'special characters survive');
  assert.equal(ag.SellerTradeParty.PostalTradeAddress.CountryID, 'DE');
  assert.deepEqual(ag.SellerTradeParty.SpecifiedTaxRegistration.map((x) => [x.ID['@schemeID'], x.ID['#']]), [['VA', 'DE123456789'], ['FC', '319/5912/3456']]);
  assert.equal(ag.SellerTradeParty.DefinedTradeContact.TelephoneUniversalCommunication.CompleteNumber, '+49 209 123456');
  assert.equal(ag.BuyerTradeParty.Name, 'Kunde <Test> & Partner AG');
  assert.equal(ag.BuyerTradeParty.PostalTradeAddress.CountryID, 'DE', '"Deutschland" → DE');
  assert.equal(ag.BuyerTradeParty.SpecifiedTaxRegistration[0].ID['#'], 'DE987654321');

  const lines = tr.IncludedSupplyChainTradeLineItem;
  assert.equal(lines.length, 4);
  assert.equal(lines[0].SpecifiedTradeProduct.Name, 'Webdesign');
  assert.equal(lines[0].SpecifiedTradeProduct.Description, 'Startseite und 5 Unterseiten');
  assert.deepEqual([lines[0].SpecifiedLineTradeDelivery.BilledQuantity['@unitCode'], lines[1].SpecifiedLineTradeDelivery.BilledQuantity['@unitCode'], lines[2].SpecifiedLineTradeDelivery.BilledQuantity['@unitCode']], ['LS', 'HUR', 'H87']);
  // a discount: the price is never negative in the standard, the quantity carries the sign
  assert.equal(lines[3].SpecifiedLineTradeAgreement.NetPriceProductTradePrice.ChargeAmount, '45.00');
  assert.equal(val(lines[3].SpecifiedLineTradeDelivery.BilledQuantity), '-1');
  assert.equal(lines[3].SpecifiedLineTradeSettlement.SpecifiedTradeSettlementLineMonetarySummation.LineTotalAmount, '-45.00');
  // every line: quantity × price = line amount
  for (const l of lines) {
    const q = Number(val(l.SpecifiedLineTradeDelivery.BilledQuantity));
    assert.equal(Math.round(q * num(l.SpecifiedLineTradeAgreement.NetPriceProductTradePrice.ChargeAmount)), num(l.SpecifiedLineTradeSettlement.SpecifiedTradeSettlementLineMonetarySummation.LineTotalAmount));
  }
  const st = tr.ApplicableHeaderTradeSettlement;
  const sum = st.SpecifiedTradeSettlementHeaderMonetarySummation;
  const lineSum = lines.reduce((s, l) => s + num(l.SpecifiedLineTradeSettlement.SpecifiedTradeSettlementLineMonetarySummation.LineTotalAmount), 0);
  assert.equal(num(sum.LineTotalAmount), lineSum, 'BR-CO-10');
  assert.equal(num(sum.TaxBasisTotalAmount), lineSum, 'BR-CO-13');
  const taxes = st.ApplicableTradeTax;
  assert.deepEqual(taxes.map((t) => [t.CategoryCode, t.RateApplicablePercent, t.BasisAmount, t.CalculatedAmount]), [['S', '19', '2687.50', '510.63'], ['S', '7', '59.80', '4.19']]);
  for (const t of taxes) assert.equal(num(t.CalculatedAmount), Math.round((num(t.BasisAmount) * Number(t.RateApplicablePercent)) / 100), 'BR-S-9');
  assert.equal(taxes.reduce((s, t) => s + num(t.BasisAmount), 0), lineSum);
  assert.equal(num(sum.TaxTotalAmount), taxes.reduce((s, t) => s + num(t.CalculatedAmount), 0), 'BR-CO-14');
  assert.equal(sum.TaxTotalAmount['@currencyID'], 'EUR');
  assert.equal(num(sum.GrandTotalAmount), num(sum.TaxBasisTotalAmount) + num(sum.TaxTotalAmount), 'BR-CO-15');
  assert.equal(num(sum.DuePayableAmount), num(sum.GrandTotalAmount), 'BR-CO-16');
  // the same total as the invoice in the app
  const r = await api('S', 'GET', `/api/invoices/${invoiceId}`);
  assert.equal(num(sum.GrandTotalAmount), r.data.total_cents);
  assert.equal(num(sum.TaxTotalAmount), r.data.tax_cents);
  assert.equal(st.SpecifiedTradeSettlementPaymentMeans.TypeCode, '58');
  assert.equal(st.SpecifiedTradeSettlementPaymentMeans.PayeePartyCreditorFinancialAccount.IBANID, 'DE89370400440532013000');
  assert.equal(val(st.BillingSpecifiedPeriod.StartDateTime.DateTimeString), '20261101');
  assert.equal(val(st.BillingSpecifiedPeriod.EndDateTime.DateTimeString), '20261130');
  assert.ok(val(st.SpecifiedTradePaymentTerms.DueDateDateTime.DateTimeString));
  assert.equal(st.PaymentReference, invoiceNumber);
});

test('XRechnung for public authorities: the same data under the German rule set', async () => {
  const res = await api('S', 'GET', `/api/invoices/${invoiceId}/xml?profile=xrechnung`, undefined, { raw: true });
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-disposition'), /_xrechnung\.xml/);
  const xr = await res.text();
  const inv = xmlp.parse(xr).CrossIndustryInvoice;
  assert.equal(inv.ExchangedDocumentContext.GuidelineSpecifiedDocumentContextParameter.ID, 'urn:cen.eu:en16931:2017#compliant#urn:xeinkauf.de:kosit:xrechnung_3.0');
  assert.equal(inv.ExchangedDocumentContext.BusinessProcessSpecifiedDocumentContextParameter.ID, 'urn:fdc:peppol.eu:2017:poacc:billing:01:1.0');
  assert.equal(inv.SupplyChainTradeTransaction.ApplicableHeaderTradeAgreement.BuyerReference, '04011000-12345-06');
  // everything else is unchanged
  assert.equal(xr.replace(/<rsm:ExchangedDocumentContext>.*?<\/rsm:ExchangedDocumentContext>/s, ''), sellerXml.replace(/<rsm:ExchangedDocumentContext>.*?<\/rsm:ExchangedDocumentContext>/s, ''));

  // a customer without e-mail: the PDF is still an e-invoice, XRechnung says what to fill in
  let r = await api('S', 'POST', '/api/clients', { contact: 'Hans Privat', street: 'Gasse 3', zip: '44652', city: 'Herne' });
  r = await api('S', 'POST', '/api/invoices', { client_id: r.data.id, items: [{ description: 'Reparatur', qty: 1.25, unit: 'Std.', price: 59.99, tax_rate: 19 }] });
  const id = r.data.id;
  await api('S', 'POST', `/api/invoices/${id}/issue`);
  r = await api('S', 'GET', `/api/invoices/${id}`);
  assert.equal(r.data.einvoice.embedded, true);
  assert.equal(r.data.einvoice.xrechnung, false);
  assert.equal(r.data.einvoice.xrechnungMissing.length, 1);
  r = await api('S', 'GET', `/api/invoices/${id}/xml?profile=xrechnung`);
  assert.equal(r.status, 400);
  r = await api('S', 'GET', `/api/invoices/${id}/xml`, undefined, { raw: true });
  const plain = xmlp.parse(await r.text()).CrossIndustryInvoice;
  assert.equal(plain.SupplyChainTradeTransaction.ApplicableHeaderTradeAgreement.BuyerReference, undefined, 'no made-up reference in the normal file');
  assert.equal(plain.SupplyChainTradeTransaction.ApplicableHeaderTradeAgreement.BuyerTradeParty.Name, 'Hans Privat');
  // a quote is never an e-invoice
  r = await api('S', 'POST', '/api/invoices', { kind: 'quote', client_id: clientId, items: [{ description: 'Angebot', qty: 1, price: 100 }] });
  const q = r.data.id;
  await api('S', 'POST', `/api/invoices/${q}/issue`);
  r = await api('S', 'GET', `/api/invoices/${q}`);
  assert.equal(r.data.einvoice, null);
  r = await api('S', 'GET', `/api/invoices/${q}/xml`);
  assert.equal(r.status, 404);
});

test('a cancellation invoice is a credit note (381) that points to the invoice it cancels', async () => {
  let r = await api('S', 'POST', `/api/invoices/${invoiceId}/cancel`, { reason: 'Falscher Betrag' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  stornoId = r.data.stornoId;
  const res = await api('S', 'GET', `/api/invoices/${stornoId}/xml`, undefined, { raw: true });
  assert.equal(res.status, 200);
  const inv = xmlp.parse(await res.text()).CrossIndustryInvoice;
  assert.equal(inv.ExchangedDocument.TypeCode, '381');
  const st = inv.SupplyChainTradeTransaction.ApplicableHeaderTradeSettlement;
  assert.equal(st.InvoiceReferencedDocument.IssuerAssignedID, invoiceNumber);
  assert.match(val(st.InvoiceReferencedDocument.FormattedIssueDateTime.DateTimeString), /^\d{8}$/);
  const orig = xmlp.parse(sellerXml).CrossIndustryInvoice.SupplyChainTradeTransaction.ApplicableHeaderTradeSettlement.SpecifiedTradeSettlementHeaderMonetarySummation;
  assert.equal(st.SpecifiedTradeSettlementHeaderMonetarySummation.GrandTotalAmount, orig.GrandTotalAmount, 'positive amounts, the type says "credit"');
  assert.ok(st.SpecifiedTradePaymentTerms.Description, 'payment terms (BR-CO-25)');
  assert.equal(st.SpecifiedTradePaymentTerms.DueDateDateTime, undefined);
  // the cancelled invoice keeps its own frozen file
  r = await api('S', 'GET', `/api/invoices/${invoiceId}/xml`, undefined, { raw: true });
  assert.equal(await r.text(), sellerXml);
});

test('small business, reverse charge, service abroad: the right VAT category each time', async () => {
  // small business with a tax number only
  let r = await api('K', 'POST', '/api/auth/signup', { company: 'Klein Design', name: 'Lina Klein', email: 'lina@klein.test', password: 'geheim123', acceptTerms: true, business: true, taxMode: 'kleinunternehmer', country: 'DE' });
  await api('K', 'PUT', '/api/settings', { company: { name: 'Klein Design', owner: 'Lina Klein', street: 'Dorfstraße 1', zip: '44652', city: 'Herne', phone: '0176 1234567', email: 'lina@klein-design.de', taxNumber: '325/5123/4567' } });
  r = await api('K', 'POST', '/api/clients', { company: 'Bäckerei Müller', street: 'Markt 2', zip: '45879', city: 'Gelsenkirchen', email: 'mueller@baeckerei.test' });
  r = await api('K', 'POST', '/api/invoices', { client_id: r.data.id, items: [{ description: 'Logo-Design', qty: 1, unit: 'Pauschal', price: 350 }] });
  let id = r.data.id;
  await api('K', 'POST', `/api/invoices/${id}/issue`);
  let res = await api('K', 'GET', `/api/invoices/${id}/xml`, undefined, { raw: true });
  let inv = xmlp.parse(await res.text()).CrossIndustryInvoice.SupplyChainTradeTransaction;
  let tax = inv.ApplicableHeaderTradeSettlement.ApplicableTradeTax[0];
  assert.equal(tax.CategoryCode, 'E');
  assert.equal(tax.CalculatedAmount, '0.00');
  assert.match(tax.ExemptionReason, /§ 19 UStG/);
  assert.equal(inv.ApplicableHeaderTradeAgreement.SellerTradeParty.ID, '325/5123/4567', 'a seller identifier when there is no VAT number (BR-CO-26)');
  assert.equal(inv.ApplicableHeaderTradeSettlement.SpecifiedTradeSettlementPaymentMeans.TypeCode, '1', 'no bank account given');
  r = await api('K', 'GET', `/api/invoices/${id}`);
  assert.equal(r.data.einvoice.xrechnung, false, 'XRechnung wants the IBAN');
  assert.match(r.data.einvoice.xrechnungMissing[0], /الآيبان/);

  // reverse charge inside the EU
  r = await api('S', 'POST', '/api/clients', { company: 'Voorbeeld BV', street: 'Straat 1', zip: '1011 AB', city: 'Amsterdam', country: 'Niederlande', email: 'ap@voorbeeld.test', vat_id: 'NL123456789B01' });
  r = await api('S', 'POST', '/api/invoices', { client_id: r.data.id, tax_treatment: 'reverse_charge', items: [{ description: 'Kampagne', qty: 1, unit: 'Monat', price: 1800 }] });
  id = r.data.id;
  await api('S', 'POST', `/api/invoices/${id}/issue`);
  res = await api('S', 'GET', `/api/invoices/${id}/xml`, undefined, { raw: true });
  inv = xmlp.parse(await res.text()).CrossIndustryInvoice.SupplyChainTradeTransaction;
  tax = inv.ApplicableHeaderTradeSettlement.ApplicableTradeTax[0];
  assert.deepEqual([tax.CategoryCode, tax.ExemptionReasonCode, tax.RateApplicablePercent], ['AE', 'VATEX-EU-AE', '0']);
  assert.equal(inv.ApplicableHeaderTradeAgreement.BuyerTradeParty.PostalTradeAddress.CountryID, 'NL');
  assert.equal(inv.ApplicableHeaderTradeAgreement.BuyerTradeParty.SpecifiedTaxRegistration[0].ID['#'], 'NL123456789B01');

  // a service for a customer outside the EU: outside the scope of VAT, and then no VAT numbers on the invoice
  r = await api('S', 'POST', '/api/clients', { company: 'Example Inc.', street: '1 Main St', zip: '10001', city: 'New York', country: 'USA', email: 'ap@example.test' });
  r = await api('S', 'POST', '/api/invoices', { client_id: r.data.id, tax_treatment: 'export', items: [{ description: 'Consulting', qty: 12, unit: 'Std.', price: 120 }] });
  id = r.data.id;
  await api('S', 'POST', `/api/invoices/${id}/issue`);
  res = await api('S', 'GET', `/api/invoices/${id}/xml`, undefined, { raw: true });
  inv = xmlp.parse(await res.text()).CrossIndustryInvoice.SupplyChainTradeTransaction;
  tax = inv.ApplicableHeaderTradeSettlement.ApplicableTradeTax[0];
  assert.equal(tax.CategoryCode, 'O');
  assert.equal(inv.IncludedSupplyChainTradeLineItem[0].SpecifiedLineTradeSettlement.ApplicableTradeTax[0].RateApplicablePercent, undefined, 'no rate on the line');
  assert.equal(inv.ApplicableHeaderTradeAgreement.BuyerTradeParty.PostalTradeAddress.CountryID, 'US');
  assert.deepEqual(inv.ApplicableHeaderTradeAgreement.SellerTradeParty.SpecifiedTaxRegistration.map((x) => x.ID['@schemeID']), ['FC'], 'BR-O-2');
  assert.equal(inv.ApplicableHeaderTradeAgreement.SellerTradeParty.ID, '319/5912/3456');
});

test('company data missing: the invoice is issued as a plain PDF and the page says what to fill in', async () => {
  let r = await api('N', 'POST', '/api/auth/signup', { company: 'Neu & Leer', name: 'Neu', email: 'neu@leer.test', password: 'geheim123', acceptTerms: true, business: true });
  r = await api('N', 'POST', '/api/clients', { company: 'Irgendwer' });
  r = await api('N', 'POST', '/api/invoices', { client_id: r.data.id, items: [{ description: 'Leistung', qty: 1, price: 100 }] });
  const id = r.data.id;
  r = await api('N', 'GET', `/api/invoices/${id}`);
  assert.equal(r.data.einvoice.missing.length, 2, 'address and tax number');
  r = await api('N', 'POST', `/api/invoices/${id}/issue`);
  assert.equal(r.status, 200, 'issuing is never blocked');
  r = await api('N', 'GET', `/api/invoices/${id}`);
  assert.equal(r.data.einvoice.embedded, false);
  const res = await api('N', 'GET', `/api/invoices/${id}/pdf`, undefined, { raw: true });
  const pdf = Buffer.from(await res.arrayBuffer()).toString('latin1');
  assert.ok(pdf.startsWith('%PDF-') && !pdf.includes('factur-x.xml'));
  r = await api('N', 'GET', `/api/invoices/${id}/xml`);
  assert.equal(r.status, 404);
});

const UBL = `<?xml version="1.0" encoding="UTF-8"?>
<Invoice xmlns="urn:oasis:names:specification:ubl:schema:xsd:Invoice-2" xmlns:cac="urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2" xmlns:cbc="urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2">
  <cbc:CustomizationID>urn:cen.eu:en16931:2017#compliant#urn:xeinkauf.de:kosit:xrechnung_3.0</cbc:CustomizationID>
  <cbc:ID>LIEF-2026-77</cbc:ID><cbc:IssueDate>2026-12-01</cbc:IssueDate><cbc:DueDate>2026-12-15</cbc:DueDate>
  <cbc:InvoiceTypeCode>380</cbc:InvoiceTypeCode><cbc:Note>Danke für Ihren Auftrag</cbc:Note><cbc:DocumentCurrencyCode>EUR</cbc:DocumentCurrencyCode><cbc:BuyerReference>K-1</cbc:BuyerReference>
  <cac:AccountingSupplierParty><cac:Party><cac:PartyName><cbc:Name>Großhandel Öztürk &amp; Co. KG</cbc:Name></cac:PartyName>
    <cac:PostalAddress><cbc:StreetName>Industriestr. 9</cbc:StreetName><cbc:CityName>Essen</cbc:CityName><cbc:PostalZone>45127</cbc:PostalZone><cac:Country><cbc:IdentificationCode>DE</cbc:IdentificationCode></cac:Country></cac:PostalAddress>
    <cac:PartyTaxScheme><cbc:CompanyID>DE111222333</cbc:CompanyID><cac:TaxScheme><cbc:ID>VAT</cbc:ID></cac:TaxScheme></cac:PartyTaxScheme>
    <cac:PartyLegalEntity><cbc:RegistrationName>Großhandel Öztürk &amp; Co. KG</cbc:RegistrationName></cac:PartyLegalEntity>
    <cac:Contact><cbc:Name>Vertrieb</cbc:Name><cbc:Telephone>0201 555</cbc:Telephone><cbc:ElectronicMail>vertrieb@grosshandel.test</cbc:ElectronicMail></cac:Contact></cac:Party></cac:AccountingSupplierParty>
  <cac:AccountingCustomerParty><cac:Party><cac:PostalAddress><cbc:CityName>Herne</cbc:CityName><cbc:PostalZone>44652</cbc:PostalZone><cac:Country><cbc:IdentificationCode>DE</cbc:IdentificationCode></cac:Country></cac:PostalAddress>
    <cac:PartyLegalEntity><cbc:RegistrationName>Empfänger GmbH</cbc:RegistrationName></cac:PartyLegalEntity></cac:Party></cac:AccountingCustomerParty>
  <cac:PaymentMeans><cbc:PaymentMeansCode>58</cbc:PaymentMeansCode><cbc:PaymentID>LIEF-2026-77</cbc:PaymentID><cac:PayeeFinancialAccount><cbc:ID>DE02120300000000202051</cbc:ID><cbc:Name>Großhandel</cbc:Name></cac:PayeeFinancialAccount></cac:PaymentMeans>
  <cac:TaxTotal><cbc:TaxAmount currencyID="EUR">26.00</cbc:TaxAmount>
    <cac:TaxSubtotal><cbc:TaxableAmount currencyID="EUR">100.00</cbc:TaxableAmount><cbc:TaxAmount currencyID="EUR">19.00</cbc:TaxAmount><cac:TaxCategory><cbc:ID>S</cbc:ID><cbc:Percent>19</cbc:Percent><cac:TaxScheme><cbc:ID>VAT</cbc:ID></cac:TaxScheme></cac:TaxCategory></cac:TaxSubtotal>
    <cac:TaxSubtotal><cbc:TaxableAmount currencyID="EUR">100.00</cbc:TaxableAmount><cbc:TaxAmount currencyID="EUR">7.00</cbc:TaxAmount><cac:TaxCategory><cbc:ID>S</cbc:ID><cbc:Percent>7</cbc:Percent><cac:TaxScheme><cbc:ID>VAT</cbc:ID></cac:TaxScheme></cac:TaxCategory></cac:TaxSubtotal>
  </cac:TaxTotal>
  <cac:LegalMonetaryTotal><cbc:LineExtensionAmount currencyID="EUR">200.00</cbc:LineExtensionAmount><cbc:TaxExclusiveAmount currencyID="EUR">200.00</cbc:TaxExclusiveAmount><cbc:TaxInclusiveAmount currencyID="EUR">226.00</cbc:TaxInclusiveAmount><cbc:PayableAmount currencyID="EUR">226.00</cbc:PayableAmount></cac:LegalMonetaryTotal>
  <cac:InvoiceLine><cbc:ID>1</cbc:ID><cbc:InvoicedQuantity unitCode="H87">10</cbc:InvoicedQuantity><cbc:LineExtensionAmount currencyID="EUR">100.00</cbc:LineExtensionAmount><cac:Item><cbc:Name>Reiniger</cbc:Name><cac:ClassifiedTaxCategory><cbc:ID>S</cbc:ID><cbc:Percent>19</cbc:Percent><cac:TaxScheme><cbc:ID>VAT</cbc:ID></cac:TaxScheme></cac:ClassifiedTaxCategory></cac:Item><cac:Price><cbc:PriceAmount currencyID="EUR">10.00</cbc:PriceAmount></cac:Price></cac:InvoiceLine>
  <cac:InvoiceLine><cbc:ID>2</cbc:ID><cbc:InvoicedQuantity unitCode="KGM">50</cbc:InvoicedQuantity><cbc:LineExtensionAmount currencyID="EUR">100.00</cbc:LineExtensionAmount><cac:Item><cbc:Name>Mehl</cbc:Name><cac:ClassifiedTaxCategory><cbc:ID>S</cbc:ID><cbc:Percent>7</cbc:Percent><cac:TaxScheme><cbc:ID>VAT</cbc:ID></cac:TaxScheme></cac:ClassifiedTaxCategory></cac:Item><cac:Price><cbc:PriceAmount currencyID="EUR">2.00</cbc:PriceAmount></cac:Price></cac:InvoiceLine>
</Invoice>`;

const xmlForm = (content, name, extra = {}) => {
  const f = new FormData();
  f.append('files', new Blob([content], { type: 'text/xml' }), name);
  for (const [k, v] of Object.entries(extra)) f.append(k, v);
  return f;
};

test('receiving: a supplier\'s XRechnung (UBL) becomes a receipt with exact VAT for both rates', async () => {
  let r = await api('E', 'POST', '/api/auth/signup', { company: 'Empfänger GmbH', name: 'Emp Fänger', email: 'emp@test.test', password: 'geheim123', acceptTerms: true, business: true, taxMode: 'standard', country: 'DE' });
  assert.equal(r.status, 200);
  await api('E', 'PUT', '/api/settings', { tax: { mode: 'standard', standardSince: '2020-01-01' } });
  r = await api('E', 'POST', '/api/einvoice/import', undefined, { form: xmlForm(UBL, 'LIEF-2026-77.xml') });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.imported.length, 1);
  const e = r.data.imported[0].entry;
  assert.equal(e.folder, 'purchase');
  assert.equal(e.vendor, 'Großhandel Öztürk & Co. KG');
  assert.equal(e.date, '2026-12-01');
  assert.equal(e.amount_cents, 22600);
  assert.equal(e.doc_number, 'LIEF-2026-77');
  assert.equal(e.vat_rate, null, 'two rates: kept per rate in the invoice data');
  assert.equal(e.description, 'Reiniger, Mehl');
  assert.match(e.notes, /Fällig: 15\.12\.2026/);
  assert.match(e.notes, /IBAN: DE02120300000000202051/);
  const data = JSON.parse(e.einvoice_json);
  assert.equal(data.syntax, 'UBL');
  assert.deepEqual(data.taxes, [{ category: 'S', rate: 19, base_cents: 10000, tax_cents: 1900 }, { category: 'S', rate: 7, base_cents: 10000, tax_cents: 700 }]);
  assert.equal(data.seller.vatId, 'DE111222333');
  // the XML is kept as the original, next to it a page people can read
  assert.deepEqual(e.files.map((f) => f.mime), ['application/xml', 'application/pdf']);
  assert.match(e.files[1].original_name, /Lesefassung\.pdf$/);
  let res = await api('E', 'GET', `/api/files/${e.files[0].id}`, undefined, { raw: true });
  assert.equal(await res.text(), UBL, 'unchanged');
  assert.match(res.headers.get('content-disposition'), /^attachment/, 'XML is a download, never a page of the app');
  res = await api('E', 'GET', `/api/files/${e.files[1].id}`, undefined, { raw: true });
  assert.ok(Buffer.from(await res.arrayBuffer()).toString('latin1').startsWith('%PDF-'));

  // the report counts the input VAT of both rates exactly
  r = await api('E', 'GET', '/api/reports?year=2026&month=12');
  assert.deepEqual(r.data.vat.in, [{ rate: 19, base_cents: 10000, tax_cents: 1900 }, { rate: 7, base_cents: 10000, tax_cents: 700 }]);
  assert.equal(r.data.totals.vat_in_cents, 2600);
  assert.equal(r.data.totals.expenses_net_cents, 20000);
  // the person changes the amount by hand: their receipt counts again, not the old invoice data
  r = await api('E', 'PUT', `/api/entries/${e.id}`, { amount: '119', vat_rate: 19 });
  assert.equal(r.status, 200);
  r = await api('E', 'GET', '/api/reports?year=2026&month=12');
  assert.deepEqual(r.data.vat.in, [{ rate: 19, base_cents: 10000, tax_cents: 1900 }]);
  // the same file again: stored, and reported as a duplicate
  r = await api('E', 'POST', '/api/einvoice/import', undefined, { form: xmlForm(UBL, 'nochmal.xml') });
  assert.equal(r.data.imported[0].duplicate.vendor, 'Großhandel Öztürk & Co. KG');
});

test('receiving: our own invoice arrives at the customer — as XML and as ZUGFeRD PDF', async () => {
  // XML (CII)
  let r = await api('E', 'POST', '/api/einvoice/import', undefined, { form: xmlForm(sellerXml, 'rechnung.xml', { folder: 'other' }) });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  let e = r.data.imported[0].entry;
  assert.equal(e.folder, 'other');
  assert.equal(e.vendor, 'Muster & Söhne GmbH');
  assert.equal(e.doc_number, invoiceNumber);
  const seller = await api('S', 'GET', `/api/invoices/${invoiceId}`);
  assert.equal(e.amount_cents, seller.data.total_cents, 'the customer books what the seller invoiced');
  assert.equal(JSON.parse(e.einvoice_json).syntax, 'CII');
  // PDF with the XML inside: the PDF itself is the receipt
  const f = new FormData();
  f.append('files', new Blob([sellerPdf], { type: 'application/pdf' }), 'Rechnung.pdf');
  r = await api('E', 'POST', '/api/einvoice/import', undefined, { form: f });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  e = r.data.imported[0].entry;
  assert.deepEqual(e.files.map((x) => x.mime), ['application/pdf']);
  assert.equal(e.amount_cents, seller.data.total_cents);
  assert.equal(JSON.parse(e.einvoice_json).taxes.length, 2);
  // looking into a file without storing it (the receipt form fills itself)
  const one = new FormData();
  one.append('file', new Blob([sellerPdf], { type: 'application/pdf' }), 'Rechnung.pdf');
  r = await api('E', 'POST', '/api/einvoice/read', undefined, { form: one });
  assert.equal(r.data.einvoice, true);
  assert.equal(r.data.fields.doc_number, invoiceNumber);
  assert.equal(r.data.fields.amount_cents, seller.data.total_cents);

  // the normal upload of a ZUGFeRD PDF: the receipt gets the invoice's data when no other amount was typed
  const up = new FormData();
  up.append('files', new Blob([sellerPdf], { type: 'application/pdf' }), 'Rechnung.pdf');
  up.append('folder', 'purchase');
  up.append('date', '2026-12-13');
  r = await api('E', 'POST', '/api/entries', undefined, { form: up });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  r = await api('E', 'GET', `/api/entries/${r.data.entry.id}`);
  assert.equal(r.data.amount_cents, seller.data.total_cents);
  assert.equal(r.data.vendor, 'Muster & Söhne GmbH');
  assert.equal(r.data.doc_number, invoiceNumber);
  assert.ok(r.data.einvoice_json);
  // a typed amount that differs wins, and the invoice data is not attached
  const up2 = new FormData();
  up2.append('files', new Blob([sellerPdf], { type: 'application/pdf' }), 'Rechnung.pdf');
  up2.append('folder', 'purchase');
  up2.append('date', '2026-12-13');
  up2.append('amount', '50');
  r = await api('E', 'POST', '/api/entries', undefined, { form: up2 });
  r = await api('E', 'GET', `/api/entries/${r.data.entry.id}`);
  assert.equal(r.data.amount_cents, 5000);
  assert.equal(r.data.einvoice_json, null);
});

test('receiving: what is not an e-invoice is refused, and XML cannot load anything from outside', async () => {
  const PDF = Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj 2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj 3 0 obj<</Type/Page/MediaBox[0 0 3 3]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF');
  let f = new FormData();
  f.append('files', new Blob([PDF], { type: 'application/pdf' }), 'normal.pdf');
  let r = await api('E', 'POST', '/api/einvoice/import', undefined, { form: f });
  assert.equal(r.status, 400);
  r = await api('E', 'POST', '/api/einvoice/import', undefined, { form: xmlForm('<html><body>keine Rechnung</body></html>', 'seite.xml') });
  assert.equal(r.status, 400);
  r = await api('E', 'POST', '/api/einvoice/import', undefined, { form: xmlForm('das ist kein XML', 'text.xml') });
  assert.equal(r.status, 400);
  const evil = UBL.replace('<?xml version="1.0" encoding="UTF-8"?>', '<?xml version="1.0"?><!DOCTYPE Invoice [<!ENTITY xxe SYSTEM "file:///etc/passwd">]>').replace('Danke für Ihren Auftrag', '&xxe;');
  r = await api('E', 'POST', '/api/einvoice/import', undefined, { form: xmlForm(evil, 'evil.xml') });
  assert.equal(r.status, 400, 'a DTD is refused');
  // one good and one bad file together: the good one is stored, the other named
  f = xmlForm(UBL.replace('LIEF-2026-77', 'LIEF-2026-78'), 'gut.xml');
  f.append('files', new Blob([PDF], { type: 'application/pdf' }), 'normal.pdf');
  r = await api('E', 'POST', '/api/einvoice/import', undefined, { form: f });
  assert.equal(r.status, 200);
  assert.equal(r.data.imported.length, 1);
  assert.deepEqual(r.data.skipped, ['normal.pdf']);
  // another company never sees these receipts
  r = await api('S', 'GET', '/api/entries');
  assert.equal(r.data.length, 0);
});

test('reading rules without the server: amounts, dates, credit notes, countries, units', async () => {
  const { parseEInvoice, centsOf, entryFieldsFrom } = await import('../server/einvoice-import.js');
  const { countryCode, unitCode, toXRechnung, buildInvoiceXml, eInvoiceProblems } = await import('../server/einvoice.js');
  assert.equal(centsOf('1234.50'), 123450);
  assert.equal(centsOf('0.335'), 34);
  assert.equal(centsOf('-45'), -4500);
  assert.equal(centsOf({ '#': '19.00', '@currencyID': 'EUR' }), 1900);
  assert.equal(centsOf('abc'), 0);
  assert.equal(parseEInvoice('<a/>'), null);
  assert.equal(parseEInvoice('kein xml'), null);
  assert.throws(() => parseEInvoice('<!DOCTYPE x []><Invoice/>'), /XML/);
  const credit = parseEInvoice(UBL.replaceAll('<Invoice ', '<CreditNote ').replaceAll('</Invoice>', '</CreditNote>').replaceAll('InvoiceLine', 'CreditNoteLine').replaceAll('InvoicedQuantity', 'CreditedQuantity').replace('<cbc:InvoiceTypeCode>380</cbc:InvoiceTypeCode>', '<cbc:CreditNoteTypeCode>381</cbc:CreditNoteTypeCode>'));
  assert.equal(credit.creditNote, true);
  assert.equal(credit.lines.length, 2);
  const d = parseEInvoice(UBL);
  const settings = { region: { country: 'DE', currency: 'EUR' } };
  // a supplier's credit note is kept with its amount in the note and never counted as an expense
  const cn = entryFieldsFrom({ ...d, creditNote: true }, settings);
  assert.match(cn.notes, /^GUTSCHRIFT über 226,00\s€ – nicht als Ausgabe gezählt/);
  assert.deepEqual([cn.amount_cents, cn.vat_rate, cn.reverse_charge], [0, null, null]);
  // "reverse charge" on an invoice from abroad: the company owes the VAT itself (EU or not decides the line of the VAT return)
  const ae = [{ category: 'AE', rate: 0, base_cents: 50000, tax_cents: 0 }];
  const ie = entryFieldsFrom({ ...d, total_cents: 50000, taxes: ae, seller: { ...d.seller, country: 'IE' } }, settings);
  assert.deepEqual([ie.amount_cents, ie.vat_rate, ie.reverse_charge], [50000, null, 'eu']);
  assert.equal(entryFieldsFrom({ ...d, taxes: ae, seller: { ...d.seller, country: 'US' } }, settings).reverse_charge, 'non_eu');
  assert.equal(entryFieldsFrom({ ...d, taxes: ae, seller: { ...d.seller, country: 'CH' } }, settings).reverse_charge, 'non_eu');
  assert.equal(entryFieldsFrom({ ...d, taxes: ae, seller: { ...d.seller, country: 'DE' } }, settings).reverse_charge, null, 'inside the country: the accountant decides');
  assert.equal(entryFieldsFrom(d, settings).reverse_charge, null);
  assert.equal(entryFieldsFrom({ ...d, taxes: [d.taxes[0]] }, settings).vat_rate, 19, 'one rate → the receipt\'s rate');
  assert.equal(entryFieldsFrom({ ...d, taxes: [{ category: 'S', rate: 21, base_cents: 100, tax_cents: 21 }] }, settings).vat_rate, null, 'a rate the country does not have stays in the data only');
  assert.match(entryFieldsFrom({ ...d, currency: 'USD' }, settings).notes, /Währung der Rechnung: USD/);

  assert.equal(countryCode('Deutschland'), 'DE');
  assert.equal(countryCode('Germany'), 'DE');
  assert.equal(countryCode('ألمانيا'), 'DE');
  assert.equal(countryCode('Österreich'), 'AT');
  assert.equal(countryCode('Türkei'), 'TR');
  assert.equal(countryCode('nl'), 'NL');
  assert.equal(countryCode('', 'AT'), 'AT');
  assert.equal(countryCode('Atlantis', 'DE'), 'DE');
  assert.equal(unitCode('Std.'), 'HUR');
  assert.equal(unitCode('Pauschal'), 'LS');
  assert.equal(unitCode('m²'), 'MTK');
  assert.equal(unitCode('irgendwas'), 'C62');
  assert.equal(unitCode(''), 'C62');

  // control characters and markup in what people type never break the XML
  const inv = { kind: 'invoice', number: 'RE-1', issue_date: '2026-12-01', due_date: '2026-12-15', tax_mode: 'standard', tax_treatment: 'auto',
    client: { company: 'A & B <C> "D"\u0007', city: 'X', zip: '1', country: 'Deutschland' }, title: '', items: [{ description: 'Zeile <1> & "2"\u0001', qty: 1, unit: '', price_cents: 1000, tax_rate: 19, total_cents: 1000 }] };
  const set = { company: { name: 'Fa. <X> & Y', street: 'S 1', zip: '1', city: 'O', taxNumber: '1/2/3' }, tax: { mode: 'standard' }, region: { country: 'DE', currency: 'EUR' } };
  assert.deepEqual(eInvoiceProblems(inv, set), []);
  const xml = buildInvoiceXml(inv, set);
  const back = parseEInvoice(xml);
  assert.equal(back.buyer.name, 'A & B <C> "D"');
  assert.equal(back.lines[0].name, 'Zeile <1> & "2"');
  assert.equal(back.seller.name, 'Fa. <X> & Y');
  assert.equal(back.total_cents, 1190);
  assert.ok(toXRechnung(xml).includes('xrechnung_3.0'));
  assert.ok(toXRechnung(xml).includes('<ram:BuyerReference>n/a</ram:BuyerReference>'));
  assert.equal(toXRechnung(toXRechnung(xml)), toXRechnung(xml));
});
