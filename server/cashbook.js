// The cash book (Kassenbuch) of a business that takes or pays cash: every movement in date order with a number
// without gaps, the balance after it, never below zero. Lines are never changed or deleted — a mistake is undone by
// a counter-entry with a reason — and a closed day takes no new lines (GoBD). The accountant gets each month as a
// PDF and a CSV, also inside the month's package.
//
// The cash book is a journal of its own: it is not counted as income or expense here (the receipts, invoices and
// the register's daily closings already are), so nothing is counted twice.
import { Router } from 'express';
import { db, tx } from './db.js';
import { getSettings } from './settings.js';
import { renderTablePdf } from './pdf/table.js';
import { HttpError, wrap, str, toCents, assertDate, assertYm, monthRange, todayLocal, fmtEur, fmtNum, fmtDate, csvEscape, audit } from './util.js';

const MONTHS_DE = ['Januar', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember'];
export const monthLabel = (ym) => `${MONTHS_DE[Number(ym.slice(5, 7)) - 1]} ${ym.slice(0, 4)}`;

export const cashbookRouter = Router();

export const CASH_IN = ['sale', 'bank_withdrawal', 'private_in', 'other_in'];
export const CASH_OUT = ['purchase', 'expense', 'bank_deposit', 'private_out', 'wages', 'other_out'];
const CATEGORY_DE = {
  opening: 'Anfangsbestand', sale: 'Tageseinnahmen', bank_withdrawal: 'Geldtransit Bank zur Kasse', private_in: 'Privateinlage', other_in: 'Sonstige Einnahme',
  purchase: 'Wareneinkauf', expense: 'Betriebsausgabe', bank_deposit: 'Geldtransit Kasse zur Bank', private_out: 'Privatentnahme', wages: 'Lohn / Aushilfe',
  other_out: 'Sonstige Ausgabe', reversal: 'Storno',
};

const lastClosed = () => db.prepare('SELECT MAX(date) AS d FROM cash_days').get().d || null;
const balanceBefore = (date) => db.prepare('SELECT COALESCE(SUM(amount_cents),0) AS s FROM cash_entries WHERE date < ?').get(date).s;
export const cashBalance = () => db.prepare('SELECT COALESCE(SUM(amount_cents),0) AS s FROM cash_entries').get().s;

/**
 * Would the cash go below zero anywhere if `amount` (signed cents) is added on `date` after the lines already on
 * that day? Checked over every later line too: an expense written for last Monday must not empty Tuesday's cash.
 */
function lowestAfter(date, amount) {
  let bal = balanceBefore(date);
  let low = Infinity;
  const same = db.prepare('SELECT amount_cents FROM cash_entries WHERE date = ? ORDER BY number').all(date);
  for (const r of same) bal += r.amount_cents;
  bal += amount;
  low = Math.min(low, bal);
  const later = db.prepare('SELECT amount_cents FROM cash_entries WHERE date > ? ORDER BY date, number').all(date);
  for (const r of later) { bal += r.amount_cents; low = Math.min(low, bal); }
  return low;
}

function insertLine(req, line) {
  const number = (db.prepare('SELECT MAX(number) AS n FROM cash_entries').get().n || 0) + 1;
  const info = db.prepare(`INSERT INTO cash_entries (number, date, kind, amount_cents, description, counterparty, category, vat_rate, receipt_no, entry_id, reverses_id, reason, user_name)
    VALUES (@number, @date, @kind, @amount_cents, @description, @counterparty, @category, @vat_rate, @receipt_no, @entry_id, @reverses_id, @reason, @user_name)`)
    .run({ description: '', counterparty: '', category: 'other_in', vat_rate: null, receipt_no: '', entry_id: null, reverses_id: null, reason: '', ...line, number, user_name: req.user?.name ?? null });
  return Number(info.lastInsertRowid);
}

function checkDate(date) {
  if (date > todayLocal()) throw new HttpError(400, 'ما فيك تسجّل حركة كاش بتاريخ بالمستقبل');
  const closed = lastClosed();
  if (closed && date <= closed) throw new HttpError(400, `الصندوق مقفل لحد ${fmtDate(closed, 'de')}. سجّل الحركة بتاريخ بعدو`);
}

function present(r) {
  return { ...r, category_label: CATEGORY_DE[r.kind === 'opening' || r.kind === 'reversal' ? r.kind : r.category] || r.category };
}

/** The month as the screen and the accountant see it: lines with the balance after each, opening and closing balance. */
export function cashMonth(ym) {
  const { start, end } = monthRange(ym);
  const opening = balanceBefore(start);
  let bal = opening;
  const lines = db.prepare('SELECT * FROM cash_entries WHERE date BETWEEN ? AND ? ORDER BY date, number').all(start, end).map((r) => {
    bal += r.amount_cents;
    return { ...present(r), balance_cents: bal };
  });
  const sumIn = lines.filter((l) => l.amount_cents > 0).reduce((a, l) => a + l.amount_cents, 0);
  const sumOut = lines.filter((l) => l.amount_cents < 0).reduce((a, l) => a - l.amount_cents, 0);
  const days = db.prepare('SELECT * FROM cash_days WHERE date BETWEEN ? AND ? ORDER BY date').all(start, end);
  const any = db.prepare('SELECT COUNT(*) AS c FROM cash_entries').get().c;
  return { ym, opening_cents: opening, closing_cents: bal, in_cents: sumIn, out_cents: sumOut, lines, days, closedUntil: lastClosed(), balance_cents: cashBalance(), started: any > 0 };
}

// ───────────── Routes ─────────────

cashbookRouter.get('/cashbook', (req, res) => {
  const ym = req.query.month ? assertYm(String(req.query.month)) : todayLocal().slice(0, 7);
  res.json({ ...cashMonth(ym), categories: { in: CASH_IN, out: CASH_OUT } });
});

/** A new line: cash in or out (or, once, the cash there was on the first day). */
cashbookRouter.post('/cashbook', wrap((req, res) => {
  const b = req.body || {};
  const date = assertDate(b.date || todayLocal(), 'date');
  const kind = ['opening', 'in', 'out'].includes(b.kind) ? b.kind : null;
  if (!kind) throw new HttpError(400, 'اختار دخل أو صرف');
  const cents = Math.abs(toCents(b.amount ?? 0));
  if (kind !== 'opening' && cents <= 0) throw new HttpError(400, 'اكتب المبلغ');
  if (cents > 100_000_000_00) throw new HttpError(400, 'المبلغ كبير كتير');
  const id = tx(() => {
    checkDate(date);
    if (kind === 'opening') {
      if (db.prepare('SELECT 1 FROM cash_entries LIMIT 1').get()) throw new HttpError(400, 'الرصيد الأول بيتسجّل مرة وحدة بس، قبل أي حركة');
    }
    const category = kind === 'opening' ? 'opening' : kind === 'in' ? (CASH_IN.includes(b.category) ? b.category : 'other_in') : (CASH_OUT.includes(b.category) ? b.category : 'other_out');
    const amount = kind === 'out' ? -cents : cents;
    if (lowestAfter(date, amount) < 0) throw new HttpError(400, 'الصندوق ما فيه هالمبلغ: الرصيد بيصير تحت الصفر. سجّل الدخل قبل أو صحّح المبلغ');
    const rate = b.vat_rate === '' || b.vat_rate === null || b.vat_rate === undefined ? null : Number(b.vat_rate);
    const entryId = b.entry_id ? Number(b.entry_id) : null;
    if (entryId && !db.prepare('SELECT 1 FROM entries WHERE id = ? AND deleted_at IS NULL').get(entryId)) throw new HttpError(400, 'الإيصال مو موجود');
    const newId = insertLine(req, {
      date, kind, amount_cents: amount, category,
      description: str(b.description, 300) || CATEGORY_DE[category],
      counterparty: str(b.counterparty, 150),
      vat_rate: Number.isFinite(rate) && rate >= 0 && rate <= 30 ? rate : null,
      receipt_no: str(b.receipt_no, 40),
      entry_id: entryId,
    });
    audit(req, 'create', 'cash', newId, { kind, amount });
    return newId;
  });
  res.json(present(db.prepare('SELECT * FROM cash_entries WHERE id = ?').get(id)));
}));

/** A mistake: a counter-entry of the same amount, dated today, with the reason. The wrong line stays visible. */
cashbookRouter.post('/cashbook/:id/reverse', wrap((req, res) => {
  const reason = str(req.body?.reason, 300);
  if (reason.length < 3) throw new HttpError(400, 'اكتب ليش عم تلغي هالحركة');
  const id = tx(() => {
    const r = db.prepare('SELECT * FROM cash_entries WHERE id = ?').get(Number(req.params.id));
    if (!r) throw new HttpError(404, 'الحركة مو موجودة');
    if (r.kind === 'reversal' || r.reversed_by_id) throw new HttpError(400, 'هالحركة ملغاية من قبل');
    const date = todayLocal();
    checkDate(date);
    if (lowestAfter(date, -r.amount_cents) < 0) throw new HttpError(400, 'إلغاء هالحركة بينزّل الرصيد تحت الصفر');
    const newId = insertLine(req, {
      date, kind: 'reversal', amount_cents: -r.amount_cents, category: r.category,
      description: `Storno Nr. ${r.number}: ${r.description}`.slice(0, 300), counterparty: r.counterparty, vat_rate: r.vat_rate,
      receipt_no: r.receipt_no, reverses_id: r.id, reason,
    });
    db.prepare('UPDATE cash_entries SET reversed_by_id = ? WHERE id = ?').run(newId, r.id);
    audit(req, 'reverse', 'cash', r.id, { reason, by: newId });
    return newId;
  });
  res.json(present(db.prepare('SELECT * FROM cash_entries WHERE id = ?').get(id)));
}));

/**
 * Closes the cash book up to a day (that day and everything before it). With the counted cash: it has to match the
 * book, a difference is first written as a line of its own (that is how the tax office wants it).
 */
cashbookRouter.post('/cashbook/close', wrap((req, res) => {
  const date = assertDate(req.body?.date || todayLocal(), 'date');
  if (date > todayLocal()) throw new HttpError(400, 'ما فيك تقفل يوم لسا ما إجا');
  const r = tx(() => {
    const closed = lastClosed();
    if (closed && date <= closed) throw new HttpError(400, 'هاليوم مقفول من قبل');
    const bal = balanceBefore(addOne(date));
    let counted = null;
    if (req.body?.counted !== undefined && req.body?.counted !== '' && req.body?.counted !== null) {
      counted = toCents(req.body.counted);
      if (counted !== bal) throw new HttpError(400, `الكاش المعدود مختلف عن الدفتر بـ ${fmtEur(counted - bal, 'de')}. سجّل الفرق كحركة (دخل أو صرف) وبعدين اقفل`);
    }
    db.prepare('INSERT INTO cash_days (date, closing_cents, counted_cents, user_name) VALUES (?,?,?,?)').run(date, bal, counted, req.user?.name ?? null);
    audit(req, 'close', 'cash', null, { date, balance: bal });
    return { date, closing_cents: bal };
  });
  res.json({ ok: true, ...r });
}));
const addOne = (date) => {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
};

// ───────────── For the accountant ─────────────

export function cashCsv(ym) {
  const m = cashMonth(ym);
  if (!m.lines.length) return null;
  const rows = [['Nr.', 'Datum', 'Art', 'Beschreibung', 'Geschäftspartner', 'Belegnr.', 'USt-Satz', 'Einnahme', 'Ausgabe', 'Bestand', 'Storno-Grund']];
  rows.push(['', fmtDate(monthRange(ym).start), 'Anfangsbestand', '', '', '', '', '', '', fmtNum(m.opening_cents), '']);
  for (const l of m.lines) {
    rows.push([l.number, fmtDate(l.date), l.category_label, l.description, l.counterparty, l.receipt_no, l.vat_rate === null ? '' : `${l.vat_rate} %`,
      l.amount_cents > 0 ? fmtNum(l.amount_cents) : '', l.amount_cents < 0 ? fmtNum(-l.amount_cents) : '', fmtNum(l.balance_cents), l.reason]);
  }
  return `﻿${rows.map((r) => r.map(csvEscape).join(';')).join('\r\n')}\r\n`;
}

export async function cashPdf(ym) {
  const m = cashMonth(ym);
  const settings = getSettings();
  const rows = [['', fmtDate(monthRange(ym).start), 'Anfangsbestand', '', '', '', fmtEur(m.opening_cents)]];
  for (const l of m.lines) {
    rows.push([String(l.number), fmtDate(l.date), `${l.category_label}${l.reason ? ` (${l.reason})` : ''}`, [l.description, l.counterparty].filter(Boolean).join(' · '), l.receipt_no,
      l.amount_cents > 0 ? fmtEur(l.amount_cents) : `− ${fmtEur(-l.amount_cents)}`, fmtEur(l.balance_cents)]);
  }
  const closed = m.days.length ? `Abgeschlossen bis ${fmtDate(m.closedUntil)}` : 'Noch nicht abgeschlossen';
  return renderTablePdf({
    title: `Kassenbuch ${monthLabel(ym)}`,
    subtitle: closed,
    company: settings.company,
    accent: settings.invoice.accentColor,
    columns: [
      { label: 'Nr.', w: 5, align: 'left' }, { label: 'Datum', w: 10, align: 'left' }, { label: 'Art', w: 17, align: 'left' },
      { label: 'Beschreibung', w: 30, align: 'left' }, { label: 'Beleg', w: 9, align: 'left' }, { label: 'Betrag', w: 14, align: 'right' }, { label: 'Bestand', w: 15, align: 'right' },
    ],
    rows,
    strong: new Set([0]),
    totals: [['Einnahmen', fmtEur(m.in_cents)], ['Ausgaben', fmtEur(m.out_cents)], ['Endbestand', fmtEur(m.closing_cents)]],
    notes: ['Einträge werden nicht geändert oder gelöscht; Korrekturen erscheinen als Storno-Buchung mit Grund.'],
    footer: settings.company.name,
  });
}

cashbookRouter.get('/cashbook/export.csv', wrap((req, res) => {
  const ym = assertYm(String(req.query.month || ''));
  const csv = cashCsv(ym) || '﻿Keine Kassenbewegungen\r\n';
  res.type('text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="Kassenbuch_${ym}.csv"`);
  res.send(csv);
}));

cashbookRouter.get('/cashbook/export.pdf', wrap(async (req, res) => {
  const ym = assertYm(String(req.query.month || ''));
  const buf = await cashPdf(ym);
  res.type('application/pdf');
  res.setHeader('Content-Disposition', `${req.query.download ? 'attachment' : 'inline'}; filename="Kassenbuch_${ym}.pdf"`);
  res.setHeader('Cache-Control', 'private, no-store');
  res.send(buf);
}));
