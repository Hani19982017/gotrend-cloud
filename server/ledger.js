// Period figures (month, quarter, year) shared by the month page, the reports and the accountant export.
// Income counts on the invoice date (issued invoices and cancellation invoices), expenses on the receipt date.
// Loans are financing: they are listed, but never counted as income or expense.
import { db } from './db.js';
import { getSettings } from './settings.js';
import { computeTotals } from './calc.js';

export const EXPENSE_FOLDERS = ['purchase', 'subscription', 'other'];

/** VAT contained in a gross amount: 119,00 € at 19 % → 19,00 € */
export function vatPart(grossCents, rate) {
  const r = Number(rate) || 0;
  if (!r || !grossCents) return 0;
  return Math.round((grossCents * r) / (100 + r));
}

/**
 * VAT inside an expense receipt, per rate: [{ rate, base_cents, tax_cents }].
 * A receipt that came as an e-invoice carries the exact amounts per rate (also several rates on one invoice);
 * they count as long as the receipt still shows the invoice's total and nobody chose another rate by hand.
 * Every other receipt: the VAT contained in its gross amount at its one rate.
 */
export function expenseVatLines(e, currency = null) {
  if (e?.einvoice_json) {
    try {
      const d = typeof e.einvoice_json === 'string' ? JSON.parse(e.einvoice_json) : e.einvoice_json;
      const taxed = (d.taxes || []).filter((t) => t.category === 'S' && Number(t.rate) > 0);
      const untouched = taxed.length === 1 ? Number(e.vat_rate) === Number(taxed[0].rate) : e.vat_rate === null || e.vat_rate === undefined;
      if (taxed.length && untouched && Math.abs(d.total_cents) === e.amount_cents && (!currency || !d.currency || d.currency === currency)) {
        return taxed.map((t) => ({ rate: Number(t.rate), base_cents: Math.abs(t.base_cents), tax_cents: Math.abs(t.tax_cents) }));
      }
    } catch { /* unreadable data: the receipt's own rate counts */ }
  }
  const rate = Number(e?.vat_rate) || 0;
  if (!rate || !e.amount_cents) return [];
  const tax = vatPart(e.amount_cents, rate);
  return [{ rate, base_cents: e.amount_cents - tax, tax_cents: tax }];
}

/** Date from which the company charges VAT (Regelbesteuerung); null = Kleinunternehmer the whole time. */
export function standardSince(settings = getSettings()) {
  if (settings.tax.mode !== 'standard') return null;
  return /^\d{4}-\d{2}-\d{2}$/.test(settings.tax.standardSince || '') ? settings.tax.standardSince : '0000-01-01';
}

function withFiles(rows) {
  if (!rows.length) return rows.map((r) => ({ ...r, files: [] }));
  const ids = rows.map((r) => r.id);
  const files = db.prepare(`SELECT id, entry_id, original_name, mime, size, created_at FROM files WHERE entry_id IN (${ids.map(() => '?').join(',')}) ORDER BY id`).all(...ids);
  const map = {};
  for (const f of files) (map[f.entry_id] ||= []).push(f);
  return rows.map((r) => ({ ...r, files: map[r.id] || [] }));
}

export function invoicesBetween(start, end) {
  return db.prepare(`SELECT id, kind, number, status, client_id, client_snapshot, issue_date, due_date, title, net_cents, tax_cents, total_cents,
      related_id, cancelled_by_id, paid_date, pdf_file, items, tax_mode, tax_treatment, internal_note, language
    FROM invoices WHERE kind IN ('invoice','storno') AND status != 'draft' AND issue_date BETWEEN ? AND ?
    ORDER BY issue_date, number`).all(start, end)
    .map((r) => ({ ...r, client: JSON.parse(r.client_snapshot || '{}'), items: JSON.parse(r.items || '[]'), client_snapshot: undefined }));
}

export function entriesBetween(start, end) {
  return withFiles(db.prepare('SELECT * FROM entries WHERE deleted_at IS NULL AND date BETWEEN ? AND ? ORDER BY date, id').all(start, end));
}

const sum = (arr, fn) => arr.reduce((s, x) => s + (fn(x) || 0), 0);

/** A cash register entry's own data (daily closing or file), or null. */
export function registerOf(e) {
  if (e?.folder !== 'register' || !e.register_json) return null;
  try { return JSON.parse(e.register_json); } catch { return null; }
}

/** Gross amounts per VAT rate of an income entry: a register closing has several, other entries one. */
export function vatLinesOf(e) {
  const r = registerOf(e);
  if (r?.kind === 'file') return [];
  if (r && Array.isArray(r.vat) && r.vat.length) return r.vat.map((l) => ({ rate: Number(l.rate) || 0, gross_cents: Number(l.gross_cents) || 0 }));
  const rate = Number(e.vat_rate) || 0;
  return rate ? [{ rate, gross_cents: e.amount_cents }] : [];
}
const vatOfEntry = (e) => vatLinesOf(e).reduce((s, l) => s + vatPart(l.gross_cents, l.rate), 0);

/**
 * All figures of a period. `invoices`/`entries` may be passed in when the caller already loaded them.
 * Returned money is in cents; *_net = without VAT that can be passed on / deducted.
 */
export function periodFigures(start, end, { invoices = invoicesBetween(start, end), entries = entriesBetween(start, end), settings = getSettings() } = {}) {
  const since = standardSince(settings);
  const deductible = (e) => since !== null && e.date >= since;
  const currency = settings.region?.currency || null;
  const byFolder = {};
  for (const e of entries) (byFolder[e.folder] ||= []).push(e);
  const list = (f) => byFolder[f] || [];

  // Output VAT from our own invoices (per rate) and from manual income entries with VAT
  const out = {};
  const addOut = (rate, base, tax) => {
    if (!rate) return;
    out[rate] ||= { rate, base_cents: 0, tax_cents: 0 };
    out[rate].base_cents += base;
    out[rate].tax_cents += tax;
  };
  for (const inv of invoices) {
    if (inv.tax_mode !== 'standard' || !inv.tax_cents) continue;
    const t = computeTotals(inv.items, inv.tax_mode, inv.tax_treatment || 'auto');
    for (const l of t.taxLines) addOut(l.rate, l.base_cents, l.tax_cents);
  }
  // manual income and the cash register's daily closings (VAT charged from the day the company charges VAT)
  const charged = (e) => since !== null && e.date >= since;
  for (const e of [...list('income'), ...list('register')]) {
    if (!charged(e)) continue;
    for (const l of vatLinesOf(e)) {
      const tax = vatPart(l.gross_cents, l.rate);
      addOut(l.rate, l.gross_cents - tax, tax);
    }
  }
  // Input VAT (Vorsteuer) from receipts — only deductible from the day the company charges VAT itself
  const vin = {};
  let vatInNotDeductible = 0;
  for (const e of EXPENSE_FOLDERS.flatMap(list)) {
    for (const l of expenseVatLines(e, currency)) {
      if (deductible(e)) {
        vin[l.rate] ||= { rate: l.rate, base_cents: 0, tax_cents: 0 };
        vin[l.rate].base_cents += l.base_cents;
        vin[l.rate].tax_cents += l.tax_cents;
      } else {
        vatInNotDeductible += l.tax_cents;
      }
    }
  }

  const incomeInvoices = sum(invoices, (i) => i.total_cents);
  const incomeInvoicesNet = sum(invoices, (i) => i.net_cents);
  const incomeManual = sum(list('income'), (e) => e.amount_cents);
  const incomeRegister = sum(list('register'), (e) => e.amount_cents); // register files have 0
  const incomeManualVat = sum([...list('income'), ...list('register')].filter(charged), vatOfEntry);
  const expenses = sum(EXPENSE_FOLDERS.flatMap(list), (e) => e.amount_cents);
  const vatIn = Object.values(vin).reduce((s, l) => s + l.tax_cents, 0);
  const vatOut = Object.values(out).reduce((s, l) => s + l.tax_cents, 0);
  const incomeNet = incomeInvoicesNet + incomeManual + incomeRegister - incomeManualVat;
  const expensesNet = expenses - vatIn;
  const loansReceived = sum(list('loan').filter((e) => e.loan_kind !== 'repaid'), (e) => e.amount_cents);
  const loansRepaid = sum(list('loan').filter((e) => e.loan_kind === 'repaid'), (e) => e.amount_cents);

  return {
    byFolder,
    totals: {
      income_cents: incomeInvoices + incomeManual + incomeRegister,
      income_invoices_cents: incomeInvoices,
      income_manual_cents: incomeManual,
      register_cents: incomeRegister,
      register_cash_cents: sum(list('register'), (e) => registerOf(e)?.cash_cents),
      register_card_cents: sum(list('register'), (e) => registerOf(e)?.card_cents),
      register_days: list('register').filter((e) => registerOf(e)?.kind !== 'file' && e.amount_cents > 0).length,
      income_net_cents: incomeNet,
      expenses_cents: expenses,
      expenses_net_cents: expensesNet,
      purchase_cents: sum(list('purchase'), (e) => e.amount_cents),
      subscription_cents: sum(list('subscription'), (e) => e.amount_cents),
      other_cents: sum(list('other'), (e) => e.amount_cents),
      profit_cents: incomeNet - expensesNet,
      vat_out_cents: vatOut,
      vat_in_cents: vatIn,
      vat_payable_cents: vatOut - vatIn,
      vat_in_not_deductible_cents: vatInNotDeductible,
      loan_received_cents: loansReceived,
      loan_repaid_cents: loansRepaid,
    },
    vat: {
      out: Object.values(out).sort((a, b) => b.rate - a.rate),
      in: Object.values(vin).sort((a, b) => b.rate - a.rate),
    },
  };
}

/** Every loan with what was paid back so far (all time, or until `asOf`). */
export function loanOverview(asOf = '9999-12-31') {
  const loans = db.prepare(`SELECT * FROM entries WHERE deleted_at IS NULL AND folder = 'loan' AND (loan_kind IS NULL OR loan_kind = 'received') AND date <= ?
    ORDER BY date, id`).all(asOf);
  const repaid = db.prepare(`SELECT related_id, vendor, SUM(amount_cents) AS s, MAX(date) AS last FROM entries
    WHERE deleted_at IS NULL AND folder = 'loan' AND loan_kind = 'repaid' AND date <= ? GROUP BY related_id`).all(asOf);
  return loans.map((l) => {
    const r = repaid.find((x) => x.related_id === l.id);
    const back = r?.s || 0;
    return {
      id: l.id, lender: l.vendor, date: l.date, amount_cents: l.amount_cents, repaid_cents: back,
      remaining_cents: Math.max(0, l.amount_cents - back), due_date: l.due_date, notes: l.notes, description: l.description,
      last_repayment: r?.last || null,
    };
  });
}

/** Net revenue that counts for the small-business limits (§ 19 UStG): invoices net + manual income net. */
export function revenueOfYear(year) {
  const start = `${year}-01-01`;
  const end = `${year}-12-31`;
  return periodFigures(start, end).totals.income_net_cents;
}

/** § 19 UStG since 2025: previous year ≤ 25.000 € and current year ≤ 100.000 € (net).
 *  In the founding year only 25.000 € on the actual revenue of that year (no projection). */
export const KLEINUNTERNEHMER_LIMITS = { previousYearCents: 2_500_000, currentYearCents: 10_000_000, foundingYearCents: 2_500_000 };

/** First year with an invoice or a receipt in this program (null = nothing yet). */
export function firstActivityYear() {
  const r = db.prepare(`SELECT MIN(y) y FROM (
      SELECT MIN(substr(issue_date, 1, 4)) y FROM invoices WHERE status != 'draft' AND kind IN ('invoice', 'storno')
      UNION ALL SELECT MIN(substr(date, 1, 4)) FROM entries WHERE deleted_at IS NULL AND folder != 'loan')`).get();
  return r?.y ? Number(r.y) : null;
}

/**
 * Small-business check (§ 19 UStG) for one calendar year — pure, tested.
 * status: ok | warn (near a limit) | next (fine this year, but VAT from 1 January next year) | over (VAT needed already)
 * reason (when not ok): founding | previous | current | next
 */
export function smallBusinessCheck({ year, startYear, currentCents, previousCents }) {
  const L = KLEINUNTERNEHMER_LIMITS;
  const founding = !!startYear && startYear === year;
  const beforeStart = !!startYear && year < startYear;
  let status = 'ok';
  let reason = null;
  if (beforeStart) status = 'ok';
  else if (founding) {
    if (currentCents > L.foundingYearCents) { status = 'over'; reason = 'founding'; }
    else if (currentCents > L.foundingYearCents * 0.8) { status = 'warn'; reason = 'founding'; }
  } else if (previousCents > L.previousYearCents) { status = 'over'; reason = 'previous'; }
  else if (currentCents > L.currentYearCents) { status = 'over'; reason = 'current'; }
  else if (currentCents > L.previousYearCents) { status = 'next'; reason = 'next'; }
  else if (currentCents > L.previousYearCents * 0.8) { status = 'warn'; reason = 'next'; }
  else if (currentCents > L.currentYearCents * 0.8) { status = 'warn'; reason = 'current'; }
  return { founding, beforeStart, status, reason };
}
