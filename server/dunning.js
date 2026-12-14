// Payment reminders: when an invoice stays unpaid, the program prepares the next letter on its own — a friendly
// reminder, then the first and the second dunning letter with fees and (last level) default interest — and the
// company sends it with one tap (by e-mail with the invoice attached, or prints it). Every letter is kept as a PDF.
//
// Germany: default interest § 288 BGB = base rate (§ 247 BGB) + 5 points for consumers, + 9 points for businesses;
// a business customer also owes a 40 € flat fee (§ 288 Abs. 5 BGB) — only charged when the company switches it on.
import fs from 'node:fs';
import path from 'node:path';
import { Router } from 'express';
import { db, tx, invoicesDir, storedPath } from './db.js';
import { getSettings } from './settings.js';
import { parseInvoice, getInvoicePdf, invoicePdfName, getLogo } from './invoices.js';
import { renderInvoicePdf } from './pdf/invoice.js';
import { DUNNING, dunningLang } from './pdf/docs-i18n.js';
import { greetingFor } from './pdf/invoice-i18n.js';
import { sendMail, publicMailSettings, mailConfigured } from './mail.js';
import { scheduleRefresh } from './reminders.js';
import { parseAddressList } from './mail-rules.js';
import { HttpError, wrap, str, todayLocal, addDays, fmtEur, fmtDate, fmtRate, audit, safeFileName, sendStoredFile } from './util.js';

export const dunningRouter = Router();

const daysBetween = (a, b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400_000);

/** A customer that is a company (pays the higher default interest and may owe the flat fee). */
export function looksLikeBusiness(client = {}) {
  return !!(String(client.vat_id || '').trim() || String(client.company || '').trim());
}

function getInvoice(id) {
  const row = db.prepare('SELECT * FROM invoices WHERE id = ?').get(Number(id));
  if (!row) throw new HttpError(404, 'الفاتورة مو موجودة');
  return parseInvoice(row);
}

const lettersOf = (invoiceId) => db.prepare('SELECT * FROM dunnings WHERE invoice_id = ? ORDER BY id').all(invoiceId);

/**
 * Where an unpaid invoice stands: the last letter, the next level and from which day it is due.
 * null when the invoice is not an open, overdue invoice.
 */
export function dunningState(inv, { today = todayLocal(), settings = getSettings() } = {}) {
  if (inv.kind !== 'invoice' || inv.status !== 'issued' || !inv.due_date || inv.due_date >= today) return null;
  const letters = lettersOf(inv.id);
  const last = letters[letters.length - 1] || null;
  const wait = settings.dunning?.waitDays ?? 7;
  const nextLevel = last ? (last.level < 3 ? last.level + 1 : null) : 1;
  // the first letter a week after the due date, every next one a week after the last letter's deadline
  const nextAt = nextLevel ? (last ? addDays(last.deadline, 1) : addDays(inv.due_date, wait)) : null;
  return {
    overdueDays: daysBetween(inv.due_date, today),
    lastLevel: last?.level || 0,
    lastDate: last?.letter_date || null,
    lastDeadline: last?.deadline || null,
    lastSent: !!last?.sent_at,
    nextLevel,
    nextAt,
    ready: !!nextLevel && nextAt <= today,
    letters: letters.length,
  };
}

/**
 * The figures of a letter of `level` for `inv` written today: fee, interest, flat fee, what is open in total.
 * `business` decides the interest rate (and the flat fee); `fee` (cents) may replace the standard fee.
 */
export function computeLetter(inv, level, { business = looksLikeBusiness(inv.client), fee, today = todayLocal(), settings = getSettings() } = {}) {
  const cfg = settings.dunning || {};
  const earlier = lettersOf(inv.id).filter((l) => l.level < level);
  const earlierFees = earlier.reduce((a, l) => a + l.fee_cents, 0);
  const flatBefore = earlier.some((l) => l.flat_cents > 0);
  const feeCents = Number.isInteger(fee) && fee >= 0 && fee <= 1_000_000 ? fee : (cfg.fees?.[level - 1] ?? 0);
  const rate = Math.round(((Number(cfg.baseRate) || 0) + (business ? 9 : 5)) * 100) / 100;
  const days = Math.max(0, daysBetween(inv.due_date, today));
  const withInterest = level === 3 && cfg.interest !== false && rate > 0 && days > 0;
  const interest = withInterest ? Math.round((inv.total_cents * rate * days) / 36500) : 0;
  const flat = level >= 2 && business && cfg.flatFee && !flatBefore ? 4000 : 0;
  return {
    level,
    business,
    letter_date: today,
    deadline: addDays(today, cfg.deadlineDays ?? 10),
    invoice_cents: inv.total_cents,
    earlier_fees_cents: earlierFees,
    fee_cents: feeCents,
    flat_cents: flat,
    interest_cents: interest,
    interest_rate: withInterest ? rate : 0,
    interest_days: withInterest ? days : 0,
    open_cents: inv.total_cents + earlierFees + feeCents + flat + interest,
  };
}

/** The texts of a letter: the company's own (sent with the request) or the standard ones, placeholders filled. */
function lettersTexts(inv, c, body = {}) {
  const L = dunningLang(inv.language);
  const D = DUNNING[L];
  const fill = (s) => String(s || '')
    .replace(/\{number\}/g, inv.number || '')
    .replace(/\{date\}/g, fmtDate(inv.issue_date, L))
    .replace(/\{due\}/g, fmtDate(inv.due_date, L))
    .replace(/\{total\}/g, fmtEur(inv.total_cents, L))
    .replace(/\{open\}/g, fmtEur(c.open_cents, L))
    .replace(/\{deadline\}/g, fmtDate(c.deadline, L));
  const intro = typeof body.intro === 'string' && body.intro.trim() ? str(body.intro, 3000) : D.intro[c.level];
  const outro = typeof body.outro === 'string' && body.outro.trim() ? str(body.outro, 3000) : D.outro[c.level];
  return { lang: L, title: D.title[c.level], intro: fill(intro), outro: fill(outro), rawIntro: intro, rawOutro: outro };
}

/** The letter as a PDF, in the company's invoice design. */
async function renderLetter(inv, c, texts, { draft = false } = {}) {
  const settings = getSettings();
  const L = texts.lang;
  const D = DUNNING[L];
  const items = [{ description: D.claim(inv.number, fmtDate(inv.issue_date, L)), total_cents: inv.total_cents }];
  if (c.earlier_fees_cents) items.push({ description: `${D.fee} (${L === 'de' ? 'frühere Schreiben' : 'earlier letters'})`, total_cents: c.earlier_fees_cents });
  if (c.fee_cents) items.push({ description: D.fee, total_cents: c.fee_cents });
  if (c.flat_cents) items.push({ description: D.flat, total_cents: c.flat_cents });
  if (c.interest_cents) items.push({ description: D.interest(fmtRate(c.interest_rate, L), c.interest_days), total_cents: c.interest_cents });
  const greeting = greetingFor(L, inv.client?.contact);
  const pseudo = { ...inv, language: L };
  return renderInvoicePdf(pseudo, settings, getLogo(settings), {
    draft,
    dunning: {
      title: texts.title,
      metaRows: [
        [D.letterDate, fmtDate(c.letter_date, L)],
        [D.invoice, inv.number],
        [D.invoiceDate, fmtDate(inv.issue_date, L)],
        [D.due, fmtDate(inv.due_date, L)],
        [D.deadline, fmtDate(c.deadline, L)],
      ],
      items,
      openLabel: D.open,
      intro: `${greeting}\n\n${texts.intro}`,
      outro: texts.outro,
    },
  });
}

function mailDefaults(inv, d) {
  const L = dunningLang(inv.language);
  const D = DUNNING[L];
  const sender = publicMailSettings().fromName || getSettings().company.name;
  const text = D.body
    .replace('{greeting}', greetingFor(L, inv.client?.contact))
    .replace(/\{number\}/g, inv.number)
    .replace(/\{open\}/g, fmtEur(d.open_cents, L))
    .replace(/\{deadline\}/g, fmtDate(d.deadline, L))
    .replace('{sender}', sender);
  return { to: inv.client?.email || '', subject: D.subject(D.title[d.level], inv.number), text };
}

function publicLetter(d) {
  const { pdf_file: _f, intro_text: _i, outro_text: _o, ...rest } = d;
  return rest;
}

// ───────────── Routes ─────────────

/** Every overdue invoice with its reminder state, the ones whose next letter is due first. */
dunningRouter.get('/dunning', (req, res) => {
  const today = todayLocal();
  const settings = getSettings();
  const rows = db.prepare(`SELECT * FROM invoices WHERE kind = 'invoice' AND status = 'issued' AND due_date IS NOT NULL AND due_date < ? ORDER BY due_date`).all(today);
  const list = rows.map((r) => {
    const inv = parseInvoice(r);
    const st = dunningState(inv, { today, settings });
    return { id: inv.id, number: inv.number, client: inv.client, issue_date: inv.issue_date, due_date: inv.due_date, total_cents: inv.total_cents, ...st };
  }).filter((x) => x.overdueDays !== undefined);
  list.sort((a, b) => Number(b.ready) - Number(a.ready) || a.due_date.localeCompare(b.due_date));
  res.json({ invoices: list, ready: list.filter((x) => x.ready).length, mailReady: mailConfigured() });
});

/** The next letter of an invoice as it would be written today (figures and texts, nothing saved). */
dunningRouter.get('/dunning/invoice/:id', (req, res) => {
  const inv = getInvoice(req.params.id);
  const st = dunningState(inv);
  if (!st) throw new HttpError(400, 'هالفاتورة مو متأخرة أو مدفوعة');
  const level = [1, 2, 3].includes(Number(req.query.level)) ? Number(req.query.level) : st.nextLevel;
  if (!level) return res.json({ state: st, letter: null, letters: lettersOf(inv.id).map(publicLetter) });
  const business = req.query.business === undefined ? looksLikeBusiness(inv.client) : req.query.business === '1';
  const c = computeLetter(inv, level, { business });
  const texts = lettersTexts(inv, c);
  res.json({ state: st, letter: { ...c, title: texts.title, intro: texts.rawIntro, outro: texts.rawOutro, lang: texts.lang }, mail: mailDefaults(inv, c), letters: lettersOf(inv.id).map(publicLetter), mailReady: mailConfigured() });
});

function readBody(inv, body) {
  const st = dunningState(inv);
  if (!st) throw new HttpError(400, 'هالفاتورة مو متأخرة أو مدفوعة');
  const level = Number(body.level) || st.nextLevel;
  if (![1, 2, 3].includes(level)) throw new HttpError(400, 'وصلت لآخر إنذار لهالفاتورة');
  if (level <= st.lastLevel) throw new HttpError(400, 'هالدرجة انبعتت من قبل. اختار الدرجة الجاية');
  const business = body.business === undefined ? looksLikeBusiness(inv.client) : !!body.business;
  const fee = body.fee_cents === undefined || body.fee_cents === null || body.fee_cents === '' ? undefined : Math.round(Number(body.fee_cents));
  if (fee !== undefined && (!Number.isInteger(fee) || fee < 0 || fee > 1_000_000)) throw new HttpError(400, 'رسوم التذكير مو صحيحة');
  const c = computeLetter(inv, level, { business, fee });
  return { c, texts: lettersTexts(inv, c, body) };
}

/** The letter as a draft PDF, before it is written. */
dunningRouter.post('/dunning/invoice/:id/preview', wrap(async (req, res) => {
  const inv = getInvoice(req.params.id);
  const { c, texts } = readBody(inv, req.body || {});
  const buf = await renderLetter(inv, c, texts, { draft: true });
  res.type('application/pdf');
  res.setHeader('Cache-Control', 'private, no-store');
  res.send(buf);
}));

/**
 * Writes the letter (PDF kept for good). With send=true it goes out right away by e-mail from the company's
 * mailbox, the invoice PDF attached; otherwise the company downloads or prints it.
 */
dunningRouter.post('/dunning/invoice/:id', wrap(async (req, res) => {
  const inv = getInvoice(req.params.id);
  const b = req.body || {};
  const { c, texts } = readBody(inv, b);
  let mail = null;
  if (b.send) {
    if (!mailConfigured()) throw new HttpError(400, 'اربط إيميل الشركة أول من الإعدادات، أو نزّل الرسالة وابعتها بنفسك');
    mail = checkMail(b, inv, c);
  }
  const buf = await renderLetter(inv, c, texts);
  const id = tx(() => {
    const info = db.prepare(`INSERT INTO dunnings (invoice_id, level, letter_date, deadline, open_cents, fee_cents, interest_cents, flat_cents,
        interest_rate, interest_days, business, language, intro_text, outro_text, user_name)
      VALUES (@invoice_id, @level, @letter_date, @deadline, @open_cents, @fee_cents, @interest_cents, @flat_cents, @interest_rate, @interest_days,
        @business, @language, @intro_text, @outro_text, @user_name)`)
      .run({ ...c, invoice_id: inv.id, business: c.business ? 1 : 0, language: texts.lang, intro_text: texts.intro, outro_text: texts.outro, user_name: req.user?.name ?? null });
    const newId = Number(info.lastInsertRowid);
    const file = `dunning_${newId}_${safeFileName(inv.number)}_${c.level}.pdf`;
    fs.writeFileSync(path.join(invoicesDir(), file), buf);
    db.prepare('UPDATE dunnings SET pdf_file = ? WHERE id = ?').run(file, newId);
    audit(req, 'dunning', 'invoice', inv.id, { level: c.level, open: c.open_cents });
    return newId;
  });
  let sent = null;
  if (mail) sent = await sendLetter(req, id, mail);
  scheduleRefresh(req.tenant.id);
  res.json({ dunning: publicLetter(db.prepare('SELECT * FROM dunnings WHERE id = ?').get(id)), sent });
}));

function getLetter(id) {
  const d = db.prepare('SELECT * FROM dunnings WHERE id = ?').get(Number(id));
  if (!d) throw new HttpError(404, 'الرسالة مو موجودة');
  return d;
}
const letterName = (inv, d) => `${safeFileName(DUNNING[dunningLang(d.language)].title[d.level])}_${safeFileName(inv.number)}.pdf`;

dunningRouter.get('/dunning/:id/pdf', wrap((req, res) => {
  const d = getLetter(req.params.id);
  const inv = getInvoice(d.invoice_id);
  sendStoredFile(res, storedPath(invoicesDir(), d.pdf_file || ''), { mime: 'application/pdf', name: letterName(inv, d), download: !!req.query.download });
}));

function checkMail(b, inv, d) {
  const def = mailDefaults(inv, d);
  const to = parseAddressList(b.to ?? def.to);
  const cc = parseAddressList(b.cc || '');
  if (!to.ok.length || to.bad.length || cc.bad.length) throw new HttpError(400, `عنوان الإيميل مو صحيح: ${[...to.bad, ...cc.bad].join(', ') || '—'}`);
  const subject = str(b.subject ?? def.subject, 250);
  const text = String(b.text ?? def.text).replace(/\r\n?/g, '\n').slice(0, 50_000);
  if (!subject || !text.trim()) throw new HttpError(400, 'اكتب موضوع ونص الإيميل');
  return { to: to.ok, cc: cc.ok, subject, text };
}

async function sendLetter(req, id, mail) {
  const d = getLetter(id);
  const inv = getInvoice(d.invoice_id);
  const p = storedPath(invoicesDir(), d.pdf_file || '');
  if (!p || !fs.existsSync(p)) throw new HttpError(404, 'الملف مو موجود');
  const attachments = [
    { filename: letterName(inv, d), content: fs.readFileSync(p), contentType: 'application/pdf' },
    { filename: invoicePdfName(inv), content: await getInvoicePdf(inv), contentType: 'application/pdf' },
  ];
  const r = await sendMail({ ...mail, attachments });
  db.prepare("UPDATE dunnings SET sent_at = datetime('now'), sent_to = ? WHERE id = ?").run(mail.to.join(', '), d.id);
  audit(req, 'dunning_email', 'invoice', inv.id, { level: d.level, to: mail.to });
  return { ...r, to: mail.to };
}

/** Sends a written letter by e-mail (again). */
dunningRouter.post('/dunning/:id/email', wrap(async (req, res) => {
  const d = getLetter(req.params.id);
  const inv = getInvoice(d.invoice_id);
  if (!mailConfigured()) throw new HttpError(400, 'اربط إيميل الشركة أول من الإعدادات، أو نزّل الرسالة وابعتها بنفسك');
  const mail = checkMail(req.body || {}, inv, d);
  res.json({ ok: true, ...(await sendLetter(req, d.id, mail)) });
}));

/** A letter that was handed over another way (post, in person): marked as sent without an e-mail. */
dunningRouter.post('/dunning/:id/sent', wrap((req, res) => {
  const d = getLetter(req.params.id);
  db.prepare("UPDATE dunnings SET sent_at = COALESCE(sent_at, datetime('now')), sent_to = CASE WHEN sent_to = '' THEN 'Post' ELSE sent_to END WHERE id = ?").run(d.id);
  audit(req, 'dunning_sent', 'invoice', d.invoice_id, { level: d.level });
  res.json({ ok: true });
}));
