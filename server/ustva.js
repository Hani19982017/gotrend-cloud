// The figures of the German advance VAT return (Umsatzsteuer-Voranmeldung) for a month or a quarter, by the numbers
// of the official form ("Kennzahlen"): what was invoiced per VAT rate, services where the customer or the company
// itself owes the VAT (§ 13b UStG), the input VAT of the receipts, and what is left to pay.
// The return itself is handed in by the company (or its accountant) in "Mein ELSTER": these are the figures to type in.
// Sending it from here would need the tax authority's ERiC software and a registration as a software maker.
import { Router } from 'express';
import { getSettings } from './settings.js';
import { countryOf } from './countries.js';
import { computeTotals } from './calc.js';
import { invoicesBetween, entriesBetween, expenseVatLines, vatLinesOf, vatPart, standardSince, EXPENSE_FOLDERS, registerOf } from './ledger.js';
import { countryCode } from './einvoice.js';
import { HttpError, wrap, todayLocal } from './util.js';

export const ustvaRouter = Router();

const STANDARD_RATE = 19;
/** whole euros, cut off (the form takes the base "in vollen Euro"; cutting off is in the company's favour and usual) */
const euros = (cents) => Math.trunc(cents / 100) * 100;

function periodOf(q) {
  const year = /^\d{4}$/.test(String(q.year)) ? Number(q.year) : Number(todayLocal().slice(0, 4));
  const pad = (n) => String(n).padStart(2, '0');
  const lastDay = (m) => new Date(Date.UTC(year, m, 0)).getUTCDate();
  if (/^[1-4]$/.test(String(q.quarter))) {
    const qu = Number(q.quarter);
    const m1 = (qu - 1) * 3 + 1;
    return { year, quarter: qu, month: null, start: `${year}-${pad(m1)}-01`, end: `${year}-${pad(m1 + 2)}-${pad(lastDay(m1 + 2))}`, label: `${qu}. Quartal ${year}` };
  }
  const month = /^(0?[1-9]|1[0-2])$/.test(String(q.month)) ? Number(q.month) : Number(todayLocal().slice(5, 7));
  return { year, quarter: null, month, start: `${year}-${pad(month)}-01`, end: `${year}-${pad(month)}-${pad(lastDay(month))}`, label: `${pad(month)}/${year}` };
}

/**
 * The return of a period — pure calculation, tested.
 * lines: [{ kz, taxKz?, label, base_cents?, tax_cents? }] in the order of the form; base in whole euros.
 * open: revenue the program cannot place on its own (the company or the accountant decides where it belongs).
 */
export function buildUstva(start, end, { settings = getSettings(), invoices = invoicesBetween(start, end), entries = entriesBetween(start, end) } = {}) {
  const since = standardSince(settings);
  const currency = settings.region?.currency || 'EUR';
  const sum = { 19: 0, 7: 0, euService: 0, domestic13b: 0, abroad: 0, zero: 0, small: 0 };
  // our invoices and cancellations (a cancellation carries negative amounts and takes the revenue back)
  for (const inv of invoices) {
    const treatment = inv.tax_treatment || 'auto';
    if (inv.tax_mode !== 'standard') { sum.small += inv.total_cents; continue; }
    if (treatment === 'reverse_charge') {
      if (countryCode(inv.client?.country, 'DE') === 'DE') sum.domestic13b += inv.net_cents; else sum.euService += inv.net_cents;
      continue;
    }
    if (treatment === 'export') { sum.abroad += inv.net_cents; continue; }
    const t = computeTotals(inv.items, inv.tax_mode, treatment);
    let rest = inv.net_cents;
    for (const l of t.taxLines) {
      rest -= l.base_cents;
      if (l.rate === 19 || l.rate === 7) sum[l.rate] += l.base_cents; else sum.zero += l.base_cents;
    }
    sum.zero += rest;
  }
  // income entered by hand and the cash register's daily closings
  for (const e of entries.filter((x) => x.folder === 'income' || x.folder === 'register')) {
    if (registerOf(e)?.kind === 'file' || !e.amount_cents) continue;
    if (since === null || e.date < since) { sum.small += e.amount_cents; continue; }
    let rest = e.amount_cents;
    for (const l of vatLinesOf(e)) {
      const net = l.gross_cents - vatPart(l.gross_cents, l.rate);
      rest -= l.gross_cents;
      if (l.rate === 19 || l.rate === 7) sum[l.rate] += net; else sum.zero += net;
    }
    sum.zero += rest;
  }
  // receipts: input VAT, and services from abroad for which the company owes the VAT itself
  let inputVat = 0;
  let inputVatLost = 0;
  const rc = { eu: 0, non_eu: 0, euLost: 0, non_euLost: 0 };
  for (const e of entries.filter((x) => EXPENSE_FOLDERS.includes(x.folder))) {
    const deductible = since !== null && e.date >= since;
    if (e.reverse_charge === 'eu' || e.reverse_charge === 'non_eu') {
      rc[e.reverse_charge] += e.amount_cents;
      if (!deductible) rc[`${e.reverse_charge}Lost`] += e.amount_cents;
      continue;
    }
    for (const l of expenseVatLines(e, currency)) {
      if (deductible) inputVat += l.tax_cents; else inputVatLost += l.tax_cents;
    }
  }

  const taxOn = (base, rate) => Math.round((euros(base) * rate) / 100);
  const b81 = euros(sum[19]);
  const b86 = euros(sum[7]);
  const b46 = euros(rc.eu);
  const b84 = euros(rc.non_eu);
  const t81 = taxOn(sum[19], 19);
  const t86 = taxOn(sum[7], 7);
  const t47 = Math.round((b46 * STANDARD_RATE) / 100);
  const t85 = Math.round((b84 * STANDARD_RATE) / 100);
  // the VAT the company owes for services from abroad is input VAT again — only for the part that may be deducted
  const k67 = Math.round((euros(rc.eu - rc.euLost) * STANDARD_RATE) / 100) + Math.round((euros(rc.non_eu - rc.non_euLost) * STANDARD_RATE) / 100);
  const outputTax = t81 + t86 + t47 + t85;
  const payable = outputTax - inputVat - k67;

  const lines = [
    { kz: '81', label: 'Steuerpflichtige Umsätze zum Steuersatz von 19 %', base_cents: b81, tax_cents: t81 },
    { kz: '86', label: 'Steuerpflichtige Umsätze zum Steuersatz von 7 %', base_cents: b86, tax_cents: t86 },
    { kz: '60', label: 'Umsätze, für die der Leistungsempfänger die Steuer nach § 13b Abs. 5 UStG schuldet', base_cents: euros(sum.domestic13b) },
    { kz: '46', taxKz: '47', label: 'Sonstige Leistungen eines Unternehmers aus dem übrigen EU-Gebiet (§ 13b Abs. 1 UStG)', base_cents: b46, tax_cents: t47 },
    { kz: '84', taxKz: '85', label: 'Andere Leistungen (§ 13b Abs. 2 Nr. 1, 2, 4 bis 12 UStG)', base_cents: b84, tax_cents: t85 },
    { kz: '21', label: 'Nicht steuerbare sonstige Leistungen gemäß § 18b Satz 1 Nr. 2 UStG (EU-Kunden)', base_cents: euros(sum.euService) },
    { kz: '45', label: 'Übrige nicht steuerbare Umsätze (Leistungsort nicht im Inland)', base_cents: euros(sum.abroad) },
    { kz: '66', label: 'Vorsteuerbeträge aus Rechnungen von anderen Unternehmern', tax_cents: inputVat },
    { kz: '67', label: 'Vorsteuerbeträge aus Leistungen im Sinne des § 13b UStG', tax_cents: k67 },
    { kz: '83', label: payable >= 0 ? 'Verbleibende Umsatzsteuer-Vorauszahlung' : 'Verbleibender Überschuss (Erstattung)', tax_cents: payable, total: true },
  ].filter((l) => l.total || l.base_cents || l.tax_cents);

  return {
    lines,
    output_tax_cents: outputTax,
    input_tax_cents: inputVat + k67,
    payable_cents: payable,
    // revenue the form has several places for; the program does not guess
    open: [
      sum.zero ? { key: 'zero', cents: sum.zero } : null,
      sum.small ? { key: 'small', cents: sum.small } : null,
    ].filter(Boolean),
    hints: {
      // exact VAT of the invoices next to what the form calculates from whole euros (small differences are normal)
      inputVatNotDeductible_cents: inputVatLost,
      reverseChargeNotDeductible_cents: Math.round(((rc.euLost + rc.non_euLost) * STANDARD_RATE) / 100),
      euCustomers: sum.euService !== 0,
    },
    empty: !invoices.length && !entries.some((e) => e.amount_cents),
  };
}

ustvaRouter.get('/ustva', wrap((req, res) => {
  const settings = getSettings();
  if (countryOf(settings) !== 'DE') throw new HttpError(400, 'كشف ضريبة القيمة المضافة الشهري موجود للشركات بألمانيا بس');
  const p = periodOf(req.query);
  const r = buildUstva(p.start, p.end, { settings });
  const since = standardSince(settings);
  res.json({
    period: p,
    // a small business (§ 19 UStG) hands in no advance return — unless it bought services from abroad (§ 13b)
    mode: since === null ? 'small' : since > p.end ? 'small' : 'standard',
    since,
    taxNumber: settings.company?.taxNumber || '',
    ...r,
  });
}));
