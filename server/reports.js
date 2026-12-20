// Monthly and yearly report: income, expenses, profit/loss, VAT, clients, suppliers, small-business limits, loans.
import { Router } from 'express';
import PDFDocument from 'pdfkit';
import { db } from './db.js';
import { getSettings } from './settings.js';
import {
  invoicesBetween, entriesBetween, periodFigures, loanOverview, revenueOfYear, KLEINUNTERNEHMER_LIMITS, EXPENSE_FOLDERS, standardSince, firstActivityYear, smallBusinessCheck,
} from './ledger.js';
import { countryOf, smallRefOf } from './countries.js';
import { registerFonts, pdfToBuffer, safeHex } from './pdf/common.js';
import { HttpError, wrap, monthRange, todayLocal, fmtEur, fmtDate, audit } from './util.js';
import { heavy } from './queue.js';

export const reportsRouter = Router();

const MONTHS_DE = ['Januar', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember'];
const MONTHS_SHORT = ['Jan', 'Feb', 'Mär', 'Apr', 'Mai', 'Jun', 'Jul', 'Aug', 'Sep', 'Okt', 'Nov', 'Dez'];
const FOLDER_DE = { purchase: 'Einkäufe', subscription: 'Abos & Fixkosten', other: 'Sonstige Ausgaben' };

function parsePeriod(q) {
  const year = /^\d{4}$/.test(String(q.year || '')) ? Number(q.year) : Number(todayLocal().slice(0, 4));
  if (year < 2000 || year > 2100) throw new HttpError(400, 'سنة غير صحيحة');
  const m = q.month ? Number(q.month) : null;
  if (m !== null && !(m >= 1 && m <= 12)) throw new HttpError(400, 'شهر غير صحيح');
  return { year, month: m };
}

function rangeOf(year, month) {
  if (!month) return { start: `${year}-01-01`, end: `${year}-12-31` };
  return monthRange(`${year}-${String(month).padStart(2, '0')}`);
}

const pick = (t) => ({
  income_cents: t.income_cents, income_net_cents: t.income_net_cents, expenses_cents: t.expenses_cents, expenses_net_cents: t.expenses_net_cents,
  profit_cents: t.profit_cents, vat_out_cents: t.vat_out_cents, vat_in_cents: t.vat_in_cents,
});

function rankBy(rows, keyFn, valFn, limit = 8) {
  const map = new Map();
  for (const r of rows) {
    const k = (keyFn(r) || '').trim() || '—';
    const cur = map.get(k.toLowerCase()) || { name: k, cents: 0, count: 0 };
    cur.cents += valFn(r);
    cur.count += 1;
    map.set(k.toLowerCase(), cur);
  }
  return [...map.values()].filter((x) => x.cents !== 0).sort((a, b) => b.cents - a.cents).slice(0, limit);
}

export function buildReport({ year, month }) {
  const settings = getSettings();
  const { start, end } = rangeOf(year, month);
  const invoices = invoicesBetween(start, end);
  const entries = entriesBetween(start, end);
  const fig = periodFigures(start, end, { invoices, entries, settings });
  const today = todayLocal();

  // Month series of the year (also shown in the month view for context)
  const series = [];
  for (let i = 1; i <= 12; i++) {
    const r = rangeOf(year, i);
    const t = r.start > today ? null : periodFigures(r.start, r.end, { settings }).totals;
    series.push({ month: i, ...(t ? pick(t) : { income_cents: 0, income_net_cents: 0, expenses_cents: 0, expenses_net_cents: 0, profit_cents: 0, vat_out_cents: 0, vat_in_cents: 0 }), future: !t });
  }

  // Comparison: month → previous month and the same month last year; year → previous year
  const compare = [];
  if (month) {
    const pm = month === 1 ? { y: year - 1, m: 12 } : { y: year, m: month - 1 };
    const p = rangeOf(pm.y, pm.m);
    compare.push({ key: 'prev', year: pm.y, month: pm.m, ...pick(periodFigures(p.start, p.end, { settings }).totals) });
    const ly = rangeOf(year - 1, month);
    compare.push({ key: 'lastYear', year: year - 1, month, ...pick(periodFigures(ly.start, ly.end, { settings }).totals) });
  } else {
    const ly = rangeOf(year - 1, null);
    compare.push({ key: 'prevYear', year: year - 1, month: null, ...pick(periodFigures(ly.start, ly.end, { settings }).totals) });
  }

  const income = fig.byFolder.income || [];
  const expenseEntries = EXPENSE_FOLDERS.flatMap((f) => fig.byFolder[f] || []);
  const clients = rankBy(
    [...invoices.map((i) => ({ name: i.client?.company || i.client?.contact || '', cents: i.net_cents })), ...income.map((e) => ({ name: e.vendor, cents: e.amount_cents }))],
    (r) => r.name, (r) => r.cents,
  );
  const vendors = rankBy(expenseEntries, (e) => e.vendor, (e) => e.amount_cents);
  const categories = EXPENSE_FOLDERS.map((f) => ({ folder: f, cents: (fig.byFolder[f] || []).reduce((s, e) => s + e.amount_cents, 0), count: (fig.byFolder[f] || []).length }));

  const open = db.prepare(`SELECT id, number, client_snapshot, issue_date, due_date, total_cents FROM invoices WHERE kind = 'invoice' AND status = 'issued' ORDER BY due_date`).all()
    .map((r) => ({ ...r, client: JSON.parse(r.client_snapshot || '{}'), client_snapshot: undefined, overdue: !!r.due_date && r.due_date < today }));
  const receivables = { count: open.length, cents: open.reduce((s, r) => s + r.total_cents, 0), overdue: open.filter((r) => r.overdue).length, overdue_cents: open.filter((r) => r.overdue).reduce((s, r) => s + r.total_cents, 0) };

  const currentRevenue = revenueOfYear(year);
  const previousRevenue = revenueOfYear(year - 1);
  const autoStart = firstActivityYear();
  const startYear = Number(settings.tax.startYear) || autoStart || null;
  const check = smallBusinessCheck({ year, startYear, currentCents: currentRevenue, previousCents: previousRevenue });
  const ku = {
    mode: settings.tax.mode,
    year, next_year: year + 1, current_cents: currentRevenue,
    previous_year: year - 1, previous_cents: previousRevenue,
    limit_25k_cents: KLEINUNTERNEHMER_LIMITS.previousYearCents, limit_100k_cents: KLEINUNTERNEHMER_LIMITS.currentYearCents,
    start_year: startYear, start_year_auto: !Number(settings.tax.startYear),
    ...check,
  };

  const loans = loanOverview(end);
  return {
    year, month, start, end, today,
    taxMode: settings.tax.mode, standardSince: standardSince(settings), country: countryOf(settings), smallRef: smallRefOf(settings),
    totals: fig.totals,
    vat: fig.vat,
    series,
    compare,
    clients,
    vendors,
    categories,
    receivables,
    // the limits checked here are Germany's (§ 19 UStG); other countries have their own, so no check there
    kleinunternehmer: countryOf(settings) === 'DE' ? ku : null,
    loans: { list: loans.filter((l) => l.remaining_cents > 0), open_cents: loans.reduce((s, l) => s + l.remaining_cents, 0) },
    counts: { invoices: invoices.filter((i) => i.kind === 'invoice').length, stornos: invoices.filter((i) => i.kind === 'storno').length, entries: entries.length },
  };
}

reportsRouter.get('/reports', wrap((req, res) => {
  res.json(buildReport(parsePeriod(req.query)));
}));

// ───────────── PDF ─────────────
export async function reportPdf(r, settings) {
  const title = r.month ? `Monatsbericht ${MONTHS_DE[r.month - 1]} ${r.year}` : `Jahresbericht ${r.year}`;
  const doc = new PDFDocument({ size: 'A4', margins: { top: 50, bottom: 40, left: 50, right: 50 }, bufferPages: true, info: { Title: title, Author: settings.company.name } });
  registerFonts(doc, 'inter');
  const accent = safeHex(settings.invoice.accentColor);
  const W = 595.28 - 100;
  const dark = '#111827';
  const mid = '#6b7280';
  const green = '#047857';
  const red = '#b91c1c';
  let y = 50;
  const text = (s, x, yy, o = {}) => doc.font(o.font || 'R').fontSize(o.size || 9).fillColor(o.color || dark)
    .text(String(s ?? ''), x, yy, { width: o.width, align: o.align || 'left', lineBreak: o.lineBreak ?? true });
  const ensure = (h) => { if (y + h > 790) { doc.addPage(); y = 50; } };
  const heading = (s) => { ensure(40); text(s, 50, y, { font: 'B', size: 12 }); y += 20; };

  text(settings.company.name, 50, y, { font: 'B', size: 11, color: accent });
  text(`Erstellt am ${fmtDate(r.today)}`, 50, y, { size: 8, color: mid, width: W, align: 'right' });
  y += 22;
  text(title, 50, y, { font: 'B', size: 20 });
  y += 30;
  text(`Zeitraum ${fmtDate(r.start)} – ${fmtDate(r.end)} · ${r.taxMode === 'standard' ? 'Regelbesteuerung' : r.smallRef ? `Kleinunternehmer (${r.smallRef})` : 'Kleinunternehmer (ohne Umsatzsteuer)'}`, 50, y, { size: 8.5, color: mid });
  y += 22;

  const t = r.totals;
  const boxes = [
    ['Einnahmen (netto)', t.income_net_cents, green],
    ['Ausgaben (netto)', t.expenses_net_cents, red],
    [t.profit_cents < 0 ? 'Verlust' : 'Gewinn', t.profit_cents, t.profit_cents < 0 ? red : accent],
  ];
  const bw = (W - 20) / 3;
  boxes.forEach(([label, cents, color], i) => {
    const x = 50 + i * (bw + 10);
    doc.save().roundedRect(x, y, bw, 54, 6).fill(i === 2 ? color : '#f3f4f6').restore();
    text(label, x + 12, y + 10, { size: 8.5, color: i === 2 ? '#ffffff' : mid, width: bw - 24 });
    text(fmtEur(cents), x + 12, y + 26, { font: 'B', size: 14.5, color: i === 2 ? '#ffffff' : color, width: bw - 24 });
  });
  y += 70;
  const line = (label, value, o = {}) => {
    ensure(16);
    text(label, 54, y, { size: 9, color: o.color || dark, width: W - 130, font: o.bold ? 'B' : 'R' });
    text(value, 50 + W - 124, y, { size: 9, width: 120, align: 'right', font: o.bold ? 'B' : 'R', color: o.color || dark });
    y += 15;
    doc.save().moveTo(50, y - 2).lineTo(50 + W, y - 2).lineWidth(0.4).strokeColor('#e5e7eb').stroke().restore();
  };
  heading('Übersicht');
  line('Einnahmen aus Rechnungen (brutto)', fmtEur(t.income_invoices_cents));
  line('Weitere Einnahmen (extern)', fmtEur(t.income_manual_cents));
  line('Einkäufe', fmtEur(t.purchase_cents));
  line('Abonnements & Fixkosten', fmtEur(t.subscription_cents));
  line('Sonstige Ausgaben', fmtEur(t.other_cents));
  line(t.profit_cents < 0 ? 'Verlust (netto)' : 'Gewinn (netto)', fmtEur(t.profit_cents), { bold: true, color: t.profit_cents < 0 ? red : dark });
  line('Offene Rechnungen (heute)', `${r.receivables.count} · ${fmtEur(r.receivables.cents)}`);
  if (t.loan_received_cents || t.loan_repaid_cents) {
    line('Darlehen erhalten (keine Einnahme)', fmtEur(t.loan_received_cents));
    line('Darlehen zurückgezahlt (keine Ausgabe)', fmtEur(t.loan_repaid_cents));
  }
  y += 10;

  heading('Umsatzsteuer');
  if (r.taxMode !== 'standard' && !t.vat_out_cents && !t.vat_in_cents) {
    ensure(30);
    text(`Kleinunternehmer${r.smallRef ? ` (${r.smallRef})` : ''}: Es wird keine Umsatzsteuer berechnet und keine Vorsteuer abgezogen.`, 54, y, { size: 9, color: mid, width: W - 8 });
    y = doc.y + 6;
    if (t.vat_in_not_deductible_cents) line('In Ausgaben enthaltene USt (nicht abziehbar)', fmtEur(t.vat_in_not_deductible_cents));
  } else {
    for (const l of r.vat.out) line(`Umsatzsteuer ${l.rate} % auf ${fmtEur(l.base_cents)}`, fmtEur(l.tax_cents));
    line('Umsatzsteuer gesamt', fmtEur(t.vat_out_cents), { bold: true });
    for (const l of r.vat.in) line(`Vorsteuer ${l.rate} % aus Belegen`, fmtEur(l.tax_cents));
    line('Vorsteuer gesamt', fmtEur(t.vat_in_cents), { bold: true });
    line(t.vat_payable_cents >= 0 ? 'Zahllast (an das Finanzamt)' : 'Erstattung (vom Finanzamt)', fmtEur(Math.abs(t.vat_payable_cents)), { bold: true, color: accent });
    if (t.vat_in_not_deductible_cents) line('USt in Ausgaben vor Beginn der Regelbesteuerung (nicht abziehbar)', fmtEur(t.vat_in_not_deductible_cents));
  }
  y += 10;

  // Month table + bar chart (year report and month report alike: the whole year)
  heading(`Monate ${r.year}`);
  const max = Math.max(1, ...r.series.map((m) => Math.max(m.income_net_cents, m.expenses_net_cents)));
  ensure(120);
  const chartH = 90;
  const colW = W / 12;
  r.series.forEach((m, i) => {
    const x = 50 + i * colW;
    const hi = (m.income_net_cents / max) * chartH;
    const he = (m.expenses_net_cents / max) * chartH;
    const sel = r.month === m.month;
    if (sel) doc.save().rect(x + 1, y, colW - 2, chartH + 14).fill('#eef2ff').restore();
    doc.save().rect(x + colW * 0.2, y + chartH - hi, colW * 0.28, Math.max(hi, 0.5)).fill(green).restore();
    doc.save().rect(x + colW * 0.52, y + chartH - he, colW * 0.28, Math.max(he, 0.5)).fill(red).restore();
    text(MONTHS_SHORT[i], x, y + chartH + 3, { size: 7, color: mid, width: colW, align: 'center' });
  });
  y += chartH + 20;
  text('■ Einnahmen  ', 50, y, { size: 7.5, color: green, lineBreak: false });
  text('■ Ausgaben (netto)', 110, y, { size: 7.5, color: red, lineBreak: false });
  y += 16;
  const cols = [{ h: 'Monat', w: 95 }, { h: 'Einnahmen', w: 90, a: 'right' }, { h: 'Ausgaben', w: 90, a: 'right' }, { h: 'Ergebnis', w: 90, a: 'right' }, { h: 'USt − VSt', w: W - 365, a: 'right' }];
  ensure(30);
  doc.save().rect(50, y - 3, W, 16).fill('#f3f4f6').restore();
  let x = 50;
  for (const c of cols) { text(c.h, x + 4, y, { font: 'M', size: 7.8, color: mid, width: c.w - 8, align: c.a }); x += c.w; }
  y += 17;
  for (const m of r.series) {
    if (m.future) continue;
    ensure(15);
    const row = [`${MONTHS_DE[m.month - 1]}`, fmtEur(m.income_net_cents), fmtEur(m.expenses_net_cents), fmtEur(m.profit_cents), fmtEur(m.vat_out_cents - m.vat_in_cents)];
    x = 50;
    cols.forEach((c, i) => { text(row[i], x + 4, y, { size: 8.3, width: c.w - 8, align: c.a, color: i === 3 && m.profit_cents < 0 ? red : dark, font: r.month === m.month ? 'B' : 'R' }); x += c.w; });
    y += 14;
    doc.save().moveTo(50, y - 2).lineTo(50 + W, y - 2).lineWidth(0.4).strokeColor('#e5e7eb').stroke().restore();
  }
  y += 12;

  const ranking = (title, list) => {
    if (!list.length) return;
    heading(title);
    for (const c of list) line(`${c.name} (${c.count})`, fmtEur(c.cents));
    y += 8;
  };
  ranking('Kunden (netto)', r.clients);
  ranking('Lieferanten & Ausgaben', r.vendors);

  if (r.taxMode !== 'standard' && r.kleinunternehmer) {
    heading('Kleinunternehmergrenzen (§ 19 UStG)');
    const k = r.kleinunternehmer;
    const bisher = k.year === Number(r.today.slice(0, 4)) ? ' bisher' : '';
    if (k.founding) {
      line(`Gründungsjahr ${k.year}: Umsatz${bisher} (Grenze ${fmtEur(k.limit_25k_cents)})`, fmtEur(k.current_cents), { color: k.current_cents > k.limit_25k_cents ? red : dark });
    } else {
      line(`Umsatz ${k.previous_year} (Grenze ${fmtEur(k.limit_25k_cents)}, maßgeblich für ${k.year})`, fmtEur(k.previous_cents), { color: k.previous_cents > k.limit_25k_cents ? red : dark });
      line(`Umsatz ${k.year}${bisher} (Grenze ${fmtEur(k.limit_100k_cents)} im laufenden Jahr)`, fmtEur(k.current_cents), { color: k.current_cents > k.limit_100k_cents ? red : dark });
      line(`Umsatz ${k.year}${bisher} (Grenze ${fmtEur(k.limit_25k_cents)}, maßgeblich für ${k.next_year})`, fmtEur(k.current_cents), { color: k.current_cents > k.limit_25k_cents ? red : dark });
    }
    ensure(28);
    text('Werte aus diesem Programm (Rechnungen netto + externe Einnahmen). Maßgeblich ist die Prüfung durch die Steuerberatung.', 54, y, { size: 7.8, color: mid, width: W - 8 });
    y = doc.y + 12;
  }

  if (r.loans.list.length) {
    heading('Offene Darlehen');
    for (const l of r.loans.list) {
      line(`${l.lender || 'Darlehen'} · erhalten ${fmtDate(l.date)}${l.due_date ? ` · fällig ${fmtDate(l.due_date)}` : ''}`, `${fmtEur(l.remaining_cents)} offen`);
    }
  }

  const range = doc.bufferedPageRange();
  for (let i = 0; i < range.count; i++) {
    doc.switchToPage(range.start + i);
    doc.page.margins.bottom = 0;
    doc.font('R').fontSize(7).fillColor(mid).text(`${settings.company.name} · ${title} · Seite ${i + 1} von ${range.count}`, 50, 815, { width: W, align: 'center', lineBreak: false });
  }
  return pdfToBuffer(doc);
}

reportsRouter.get('/reports/pdf', heavy(), wrap(async (req, res) => {
  const period = parsePeriod(req.query);
  const r = buildReport(period);
  const buf = await reportPdf(r, getSettings());
  const name = r.month ? `Monatsbericht_${r.year}-${String(r.month).padStart(2, '0')}.pdf` : `Jahresbericht_${r.year}.pdf`;
  res.type('application/pdf').setHeader('Content-Disposition', `${req.query.download ? 'attachment' : 'inline'}; filename="${name}"`);
  res.setHeader('Cache-Control', 'private, no-store');
  audit(req, 'report_pdf', 'report', null, name);
  res.send(buf);
}));
