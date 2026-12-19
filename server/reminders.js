// Reminders: appointments and to-dos the user types in, plus deadlines the app knows by itself —
// unpaid invoices, bills to pay, contracts to cancel in time (read by the AI), loans to pay back.
// All of them become one notification plan per company (platform table `schedule`), which a ticker sends as
// web push; the phone apps fetch the same plan and set real alarms on the device.
import { Router } from 'express';
import { db, runInTenant, tenantExistsOnDisk } from './db.js';
import { pdb, nowIso } from './platform.js';
import { HttpError, wrap, str, intOrNull, audit, todayLocal, addDays, isDate, companyZone, PLATFORM_ZONE } from './util.js';
import { pushToTenant } from './notify.js';
import { getSettings } from './settings.js';
import { can, permissionOfScheduleKey } from './permissions.js';

/** The platform's own clock (daily jobs); every company's reminders follow its own zone (companyZone()). */
export const TIME_ZONE = PLATFORM_ZONE;
const KINDS = ['appointment', 'payment', 'contract', 'tax', 'other'];
const REPEATS = ['none', 'weekly', 'monthly', 'yearly'];
const LOCAL_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/;
const HORIZON_DAYS = 60;

// ───────────── Time helpers (everything the user sees is in the company's local time) ─────────────

const zoneFormats = new Map();
function zoneParts(ms, tz) {
  let f = zoneFormats.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-CA', {
      timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    });
    zoneFormats.set(tz, f);
  }
  const p = Object.fromEntries(f.formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute);
}

/** 'YYYY-MM-DDTHH:MM' local time of the company (or of `tz`) → UTC ISO string (handles summer/winter time). */
export function localToUtcIso(local, tz = companyZone()) {
  if (!LOCAL_RE.test(local)) throw new Error(`bad local time ${local}`);
  const [d, t] = local.split('T');
  const [y, m, day] = d.split('-').map(Number);
  const [hh, mm] = t.split(':').map(Number);
  const wanted = Date.UTC(y, m - 1, day, hh, mm);
  let utc = wanted;
  for (let i = 0; i < 3; i++) utc = wanted - (zoneParts(utc, tz) - utc);
  return new Date(utc).toISOString();
}

/** UTC ms → 'YYYY-MM-DDTHH:MM' local time of the company (or of `tz`). */
export function utcToLocal(ms, tz = companyZone()) {
  return new Date(zoneParts(ms, tz)).toISOString().slice(0, 16);
}

export function isLocalDateTime(s) {
  if (typeof s !== 'string' || !LOCAL_RE.test(s)) return false;
  return isDate(s.slice(0, 10)) && +s.slice(11, 13) < 24 && +s.slice(14, 16) < 60;
}

function addInterval(local, repeat) {
  const [d, t] = local.split('T');
  if (repeat === 'weekly') return `${addDays(d, 7)}T${t}`;
  const [y, m, day] = d.split('-').map(Number);
  const months = repeat === 'yearly' ? 12 : 1;
  const total = y * 12 + (m - 1) + months;
  const ny = Math.floor(total / 12);
  const nm = (total % 12) + 1;
  const last = new Date(Date.UTC(ny, nm, 0)).getUTCDate();
  return `${ny}-${String(nm).padStart(2, '0')}-${String(Math.min(day, last)).padStart(2, '0')}T${t}`;
}

const at9 = (date) => `${date}T09:00`;

// German bank working days (social security contributions are due on the third-to-last one of each month, § 23 SGB IV):
// Monday to Friday, without the TARGET holidays and 24 / 31 December.
function easter(year) {
  const a = year % 19; const b = Math.floor(year / 100); const c = year % 100; const d = Math.floor(b / 4); const e = b % 4;
  const f = Math.floor((b + 8) / 25); const g = Math.floor((b - f + 1) / 3); const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4); const k = c % 4; const l = (32 + 2 * e + 2 * i - h - k) % 7; const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31); const day = ((h + l - 7 * m + 114) % 31) + 1;
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}
export function isBankDay(date) {
  const wd = new Date(`${date}T12:00:00Z`).getUTCDay();
  if (wd === 0 || wd === 6) return false;
  const y = Number(date.slice(0, 4));
  const e = easter(y);
  const md = date.slice(5);
  return !['01-01', '05-01', '12-24', '12-25', '12-26', '12-31'].includes(md) && date !== addDays(e, -2) && date !== addDays(e, 1);
}
/** The third-to-last bank working day of a month (YYYY-MM). */
export function socialSecurityDue(ym) {
  const [y, m] = ym.split('-').map(Number);
  let d = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
  let n = 0;
  for (;;) {
    if (isBankDay(d) && ++n === 3) return d;
    d = addDays(d, -1);
  }
}
const fmtDe = (date) => date.split('-').reverse().join('.');
const euro = (cents) => new Intl.NumberFormat('de-DE', { style: 'currency', currency: 'EUR' }).format((cents || 0) / 100);

// ───────────── What is coming (in the current company's context) ─────────────

/**
 * Every deadline of the company from `fromDate` until `days` ahead (and what is overdue), as one list.
 * Each item: { key, kind, title, body, at (local), notifyAt (UTC ISO), url, overdue, ref }.
 */
export function upcoming({ days = HORIZON_DAYS, includeOverdue = true, lang = 'ar', alarms = false } = {}) {
  const L = (ar, de) => (lang === 'de' ? de : ar);
  const today = todayLocal();
  const until = addDays(today, days);
  const nowLocal = utcToLocal(Date.now());
  const items = [];
  const push = (it) => {
    const notifyLocal = it.notifyLocal || it.at;
    items.push({ ...it, notifyAt: localToUtcIso(notifyLocal), overdue: it.at < nowLocal });
  };

  // 1. Reminders the user (or the AI) created
  const rems = db.prepare(`SELECT r.*, d.title AS doc_title FROM reminders r LEFT JOIN documents d ON d.id = r.document_id
    WHERE r.deleted_at IS NULL AND r.done_at IS NULL AND r.due_at <= ? ${includeOverdue ? '' : 'AND r.due_at >= ?'} ORDER BY r.due_at`)
    .all(`${until}T23:59`, ...(includeOverdue ? [] : [`${today}T00:00`]));
  for (const r of rems) {
    const notifyMs = Date.parse(localToUtcIso(r.due_at)) - r.remind_before_min * 60_000;
    push({
      key: `r:${r.id}:${r.due_at}:${r.remind_before_min}`,
      kind: r.kind,
      title: r.title,
      body: r.notes || (r.doc_title ? r.doc_title : ''),
      at: r.due_at,
      notifyLocal: utcToLocal(notifyMs),
      url: `/reminders?open=${r.id}`,
      ref: { type: 'reminder', id: r.id },
    });
  }

  // 2. Invoices to customers that are issued but not paid
  const invs = db.prepare(`SELECT id, number, client_snapshot, due_date, total_cents FROM invoices
    WHERE kind = 'invoice' AND status = 'issued' AND due_date IS NOT NULL AND due_date <= ?`).all(until);
  for (const i of invs) {
    let client = '';
    try { client = JSON.parse(i.client_snapshot || '{}').company || JSON.parse(i.client_snapshot || '{}').contact || ''; } catch { /* ignore */ }
    push({
      key: `inv:${i.id}:${i.due_date}`,
      kind: 'invoice',
      title: L(`فاتورة ${i.number} مستحقة اليوم`, `Rechnung ${i.number} heute fällig`),
      body: `${client} · ${euro(i.total_cents)} · ${fmtDe(i.due_date)}`,
      at: at9(i.due_date),
      url: `/invoices/${i.id}`,
      ref: { type: 'invoice', id: i.id },
    });
    // the next payment reminder: a week after the due date, then after each letter's deadline (dunning.js)
    const last = db.prepare('SELECT level, deadline FROM dunnings WHERE invoice_id = ? ORDER BY id DESC LIMIT 1').get(i.id);
    const level = last ? last.level + 1 : 1;
    const wait = getSettings().dunning?.waitDays ?? 7;
    const ready = last ? addDays(last.deadline, 1) : addDays(i.due_date, wait);
    if (level <= 3 && ready <= until) {
      const what = { 1: L('رسالة التذكير', 'Zahlungserinnerung'), 2: L('الإنذار الأول', '1. Mahnung'), 3: L('الإنذار التاني', '2. Mahnung') }[level];
      push({
        key: `inv${level === 1 ? '7' : `d${level}`}:${i.id}:${ready}`,
        kind: 'invoice',
        title: L(`فاتورة ${i.number} ما اندفعت: ${what} جاهزة`, `Rechnung ${i.number} unbezahlt: ${what} bereit`),
        body: `${client} · ${euro(i.total_cents)}`,
        at: at9(ready),
        url: `/invoices/${i.id}?dunning=1`,
        ref: { type: 'invoice', id: i.id },
      });
    }
  }

  // 2b. Staff: end of the probation period and of the contract, and the day the social security contributions are due
  const staff = db.prepare(`SELECT id, first_name, last_name, probation_end, end_date FROM employees WHERE deleted_at IS NULL
    AND (end_date IS NULL OR end_date >= ?)`).all(today);
  for (const e of staff) {
    const name = `${e.first_name} ${e.last_name}`.trim();
    if (e.probation_end && e.probation_end >= today) {
      const day = addDays(e.probation_end, -14) < today ? e.probation_end : addDays(e.probation_end, -14);
      if (day <= until) {
        push({
          key: `emp-prob:${e.id}:${e.probation_end}`,
          kind: 'other',
          title: L(`فترة التجربة لـ${name} بتخلص ${fmtDe(e.probation_end)}`, `Probezeit von ${name} endet am ${fmtDe(e.probation_end)}`),
          body: L('قرّر إذا بدك تكمل معه، الإلغاء بفترة التجربة إلو مهلة أقصر', 'Entscheiden, ob das Arbeitsverhältnis weitergeht (kürzere Kündigungsfrist in der Probezeit)'),
          at: at9(day),
          url: `/employees/${e.id}`,
          ref: { type: 'employee', id: e.id },
        });
      }
    }
    if (e.end_date) {
      const day = addDays(e.end_date, -30) < today ? e.end_date : addDays(e.end_date, -30);
      if (day <= until) {
        push({
          key: `emp-end:${e.id}:${e.end_date}`,
          kind: 'other',
          title: L(`عقد ${name} بيخلص ${fmtDe(e.end_date)}`, `Vertrag von ${name} endet am ${fmtDe(e.end_date)}`),
          body: L('خبّر المحاسب، وجهّز الأوراق الأخيرة', 'Steuerberatung informieren, Abschlusspapiere vorbereiten'),
          at: at9(day),
          url: `/employees/${e.id}`,
          ref: { type: 'employee', id: e.id },
        });
      }
    }
  }
  if (staff.length) {
    for (const ym of [today.slice(0, 7), addDays(`${today.slice(0, 7)}-28`, 7).slice(0, 7)]) {
      const due = socialSecurityDue(ym);
      const day = addDays(due, -2);
      if (due < today || day > until) continue;
      push({
        key: `emp-sv:${ym}:${due}`,
        kind: 'payment',
        title: L(`التأمينات الاجتماعية بتنسحب ${fmtDe(due)}`, `Sozialversicherungsbeiträge fällig am ${fmtDe(due)}`),
        body: L('تأكّد إنو في رصيد كافي بحساب البنك', 'Für ausreichende Deckung auf dem Konto sorgen'),
        at: at9(day < today ? today : day),
        url: '/employees',
        ref: { type: 'employees', ym },
      });
    }
  }

  // 3. Contracts to cancel in time and bills to pay (from the smart archive)
  const docs = db.prepare(`SELECT id, title, counterparty, doc_type, cancel_by, end_date, payment_due, amount_cents, auto_renews FROM documents
    WHERE deleted_at IS NULL AND status = 'active' AND (cancel_by <= ? OR payment_due <= ? OR end_date <= ?)`).all(until, until, until);
  for (const d of docs) {
    const name = d.title || d.counterparty || 'Vertrag';
    if (d.cancel_by) {
      for (const before of [30, 7, 1]) {
        const day = addDays(d.cancel_by, -before);
        if (day > until) continue;
        push({
          key: `doc-cancel${before}:${d.id}:${d.cancel_by}`,
          kind: 'contract',
          title: before === 1
            ? L(`بكرة آخر يوم لإلغاء «${name}»`, `Morgen letzter Kündigungstag: ${name}`)
            : L(`باقي ${before} يوم لآخر يوم لإلغاء «${name}»`, `Noch ${before} Tage bis zur Kündigungsfrist: ${name}`),
          body: `${d.counterparty ? `${d.counterparty} · ` : ''}${fmtDe(d.cancel_by)}${d.auto_renews ? L(' · بيتجدد لحاله إذا ما لغيته', ' · verlängert sich sonst automatisch') : ''}`,
          at: at9(day),
          url: `/documents/${d.id}`,
          ref: { type: 'document', id: d.id },
        });
      }
    } else if (d.end_date && d.doc_type === 'contract') {
      const day = addDays(d.end_date, -14);
      if (day <= until) {
        push({
          key: `doc-end:${d.id}:${d.end_date}`,
          kind: 'contract',
          title: L(`العقد «${name}» بينتهي بعد أسبوعين`, `Vertrag endet in 2 Wochen: ${name}`),
          body: `${d.counterparty ? `${d.counterparty} · ` : ''}${fmtDe(d.end_date)}`,
          at: at9(day),
          url: `/documents/${d.id}`,
          ref: { type: 'document', id: d.id },
        });
      }
    }
    if (d.payment_due) {
      for (const before of [3, 0]) {
        const day = addDays(d.payment_due, -before);
        if (day > until) continue;
        push({
          key: `doc-pay${before}:${d.id}:${d.payment_due}`,
          kind: 'payment',
          title: before ? `دفعة «${name}» بعد ${before} أيام · Zahlung fällig` : `اليوم آخر يوم لدفع «${name}» · Heute fällig`,
          body: `${d.amount_cents ? `${euro(d.amount_cents)} · ` : ''}${fmtDe(d.payment_due)}`,
          at: at9(day),
          url: `/documents/${d.id}`,
          ref: { type: 'document', id: d.id },
        });
      }
    }
  }

  // 4. Loans with a repayment date
  const loans = db.prepare(`SELECT id, vendor, due_date, amount_cents FROM entries WHERE deleted_at IS NULL AND folder = 'loan'
    AND (loan_kind IS NULL OR loan_kind = 'received') AND due_date IS NOT NULL AND due_date <= ?`).all(until);
  for (const l of loans) {
    const repaid = db.prepare("SELECT COALESCE(SUM(amount_cents),0) AS s FROM entries WHERE deleted_at IS NULL AND folder = 'loan' AND loan_kind = 'repaid' AND related_id = ?").get(l.id).s;
    if (repaid >= l.amount_cents) continue;
    push({
      key: `loan:${l.id}:${l.due_date}`,
      kind: 'payment',
      title: L('موعد رجوع القرض', 'Darlehen zurückzahlen'),
      body: `${l.vendor} · ${euro(l.amount_cents - repaid)} · ${fmtDe(l.due_date)}`,
      at: at9(addDays(l.due_date, -7) < today ? l.due_date : addDays(l.due_date, -7)),
      url: `/entry/${l.id}`,
      ref: { type: 'entry', id: l.id },
    });
  }

  // 5. A shop with a cash register: "did you close the register today?" at closing time, on the shop's days, and not
  //    on days that already have a closing. Only for the notification plan and the phone alarms (not lists or e-mails).
  if (alarms) {
    const reg = getSettings().register || {};
    if (reg.enabled && reg.reminder !== false) {
      const time = /^([01]\d|2[0-3]):[0-5]\d$/.test(reg.reminderAt || '') ? reg.reminderAt : '20:00';
      const weekdays = Array.isArray(reg.days) && reg.days.length ? reg.days : [1, 2, 3, 4, 5, 6];
      const closed = new Set(db.prepare("SELECT date FROM entries WHERE deleted_at IS NULL AND folder = 'register' AND amount_cents > 0 AND date >= ?")
        .all(today).map((r) => r.date));
      const tooLate = utcToLocal(Date.now() - 2 * 3600_000);
      // two weeks ahead: the phone keeps ringing even if the app stays closed for a while
      for (let i = 0; i < 14; i++) {
        const date = addDays(today, i);
        if (!weekdays.includes(new Date(`${date}T12:00:00Z`).getUTCDay()) || closed.has(date)) continue;
        const at = `${date}T${time}`;
        if (at < tooLate) continue;
        push({
          key: `reg:${date}:${time}`,
          kind: 'register',
          title: L('سجّلت إقفال الكاسة اليوم؟', 'Kassenabschluss heute schon erfasst?'),
          body: L('صوّر تقرير آخر النهار أو اكتب مبيعات اليوم', 'Z-Bon fotografieren oder den Tagesumsatz eintragen'),
          at,
          url: `/entry/new?folder=register&date=${date}`,
          ref: { type: 'register', date },
        });
      }
    }
  }

  items.sort((a, b) => a.at.localeCompare(b.at));
  return items;
}

// ───────────── The notification plan (platform table) ─────────────

/**
 * Recomputes a company's plan. Every row is identified by its key (which contains the time), rows that were sent
 * are never touched again, so nothing is sent twice. Companies that are archived, being archived or deleted are
 * skipped: their database is not opened.
 */
export function refreshTenantSchedule(tenantId) {
  if (pdb.prepare('SELECT status FROM tenants WHERE id = ?').get(tenantId)?.status !== 'active') return 0;
  if (!tenantExistsOnDisk(tenantId)) return 0;
  const owner = pdb.prepare("SELECT lang FROM users WHERE tenant_id = ? AND role IN ('owner','member') ORDER BY role = 'owner' DESC, id LIMIT 1").get(tenantId);
  const items = runInTenant(tenantId, () => upcoming({ lang: owner?.lang === 'de' ? 'de' : 'ar', alarms: true }));
  const oldest = new Date(Date.now() - 24 * 3600_000).toISOString();
  const rows = items.filter((i) => i.notifyAt >= oldest);
  pdb.transaction(() => {
    const up = pdb.prepare(`INSERT INTO schedule (tenant_id, key, notify_at, title, body, url) VALUES (?,?,?,?,?,?)
      ON CONFLICT(tenant_id, key) DO UPDATE SET notify_at = excluded.notify_at, title = excluded.title, body = excluded.body, url = excluded.url
      WHERE schedule.sent_at IS NULL`);
    for (const i of rows) up.run(tenantId, i.key, i.notifyAt, str(i.title, 200), str(i.body, 400), i.url);
    // what is not planned any more (done, paid, deleted) and was not sent yet goes away
    pdb.prepare('DELETE FROM schedule WHERE tenant_id = ? AND sent_at IS NULL AND key NOT IN (SELECT value FROM json_each(?))')
      .run(tenantId, JSON.stringify(rows.map((i) => i.key)));
  })();
  return rows.length;
}

const pending = new Map();
/** Refresh soon (several changes in a row cost one refresh). */
export function scheduleRefresh(tenantId, delay = 1500) {
  clearTimeout(pending.get(tenantId));
  pending.set(tenantId, setTimeout(() => {
    pending.delete(tenantId);
    try { refreshTenantSchedule(tenantId); } catch (e) { console.error('[schedule]', tenantId, e.message); }
  }, delay).unref());
}

let ticking = false;
/**
 * Sends everything that is due. Runs every minute. The due rows are marked as sent in one step before anything is
 * sent, so a plan refresh in between cannot bring them back. Sending runs in parallel, every push gives up after
 * 10 s (notify.js), so one slow device never holds up the others.
 */
export async function tick(now = Date.now()) {
  if (ticking) return 0;
  ticking = true;
  try {
    const due = pdb.prepare(`UPDATE schedule SET sent_at = ? WHERE id IN (
      SELECT s.id FROM schedule s JOIN tenants t ON t.id = s.tenant_id
      WHERE s.sent_at IS NULL AND s.notify_at <= ? AND t.status = 'active' ORDER BY s.notify_at LIMIT 300) RETURNING *`)
      .all(nowIso(), new Date(now).toISOString());
    for (let i = 0; i < due.length; i += 25) {
      await Promise.allSettled(due.slice(i, i + 25).map((s) => pushToTenant(s.tenant_id, { title: s.title, body: s.body, url: s.url, tag: s.key },
        { permission: permissionOfScheduleKey(s.key) })));
    }
    return due.length;
  } finally {
    ticking = false;
  }
}

// ───────────── API ─────────────

export const remindersRouter = Router();

function reminderFields(b, existing = {}) {
  const title = b.title !== undefined ? str(b.title, 200) : existing.title;
  if (!title) throw new HttpError(400, 'اكتب عنوان للتذكير');
  const due = b.due_at !== undefined ? str(b.due_at, 16) : existing.due_at;
  if (!isLocalDateTime(due)) throw new HttpError(400, 'الوقت مو صحيح');
  const before = b.remind_before_min !== undefined ? intOrNull(b.remind_before_min) : existing.remind_before_min ?? 0;
  if (before === null || before < 0 || before > 60 * 24 * 60) throw new HttpError(400, 'وقت التنبيه مو صحيح');
  return {
    title,
    notes: b.notes !== undefined ? str(b.notes, 2000) : existing.notes || '',
    kind: KINDS.includes(b.kind) ? b.kind : existing.kind || 'other',
    due_at: due,
    remind_before_min: before,
    repeat: REPEATS.includes(b.repeat) ? b.repeat : existing.repeat || 'none',
    document_id: b.document_id !== undefined ? intOrNull(b.document_id) : existing.document_id ?? null,
  };
}

function getReminder(id) {
  const r = db.prepare('SELECT * FROM reminders WHERE id = ? AND deleted_at IS NULL').get(Number(id));
  if (!r) throw new HttpError(404, 'التذكير مو موجود');
  return r;
}

const afterChange = (req) => scheduleRefresh(req.tenant.id);

remindersRouter.get('/reminders', (req, res) => {
  const done = req.query.status === 'done';
  const rows = db.prepare(`SELECT r.*, d.title AS doc_title FROM reminders r LEFT JOIN documents d ON d.id = r.document_id
    WHERE r.deleted_at IS NULL AND r.done_at IS ${done ? 'NOT NULL' : 'NULL'} ORDER BY ${done ? 'r.done_at DESC' : 'r.due_at'} LIMIT 500`).all();
  res.json(rows);
});

/** Everything coming up (reminders, invoices, contracts, bills, loans) — for the start page and the phone alarms. */
remindersRouter.get('/reminders/upcoming', (req, res) => {
  // the accountant gets no alarms of the company's own deadlines
  if (req.user.role === 'accountant') return res.json([]);
  const days = Math.min(365, Math.max(1, Number(req.query.days) || HORIZON_DAYS));
  const lang = req.query.lang === 'de' ? 'de' : 'ar';
  // Notifications follow the language the person uses the app in
  const changed = pdb.prepare('UPDATE users SET lang = ? WHERE id = ? AND lang != ?').run(lang, req.user.id, lang).changes;
  if (changed) scheduleRefresh(req.tenant.id);
  // the phone app asks with alarms=1: it also gets the daily register reminder to ring offline.
  // A team member gets only the deadlines of the areas the owner opened for them.
  res.json(upcoming({ days, lang, alarms: req.query.alarms === '1' }).filter((i) => can(req, permissionOfScheduleKey(i.key))));
});

remindersRouter.post('/reminders', wrap((req, res) => {
  const f = reminderFields(req.body);
  if (f.document_id && !db.prepare('SELECT 1 FROM documents WHERE id = ?').get(f.document_id)) f.document_id = null;
  const info = db.prepare(`INSERT INTO reminders (title, notes, kind, due_at, remind_before_min, repeat, document_id, source)
    VALUES (@title, @notes, @kind, @due_at, @remind_before_min, @repeat, @document_id, 'manual')`).run(f);
  audit(req, 'create', 'reminder', info.lastInsertRowid, f.title);
  afterChange(req);
  res.json(getReminder(info.lastInsertRowid));
}));

remindersRouter.put('/reminders/:id', wrap((req, res) => {
  const r = getReminder(req.params.id);
  const f = reminderFields(req.body, r);
  db.prepare(`UPDATE reminders SET title=@title, notes=@notes, kind=@kind, due_at=@due_at, remind_before_min=@remind_before_min,
    repeat=@repeat, document_id=@document_id, updated_at=datetime('now') WHERE id=@id`).run({ ...f, id: r.id });
  audit(req, 'update', 'reminder', r.id, f.title);
  afterChange(req);
  res.json(getReminder(r.id));
}));

/** Done: a repeating reminder moves to its next date, any other one is ticked off. */
remindersRouter.post('/reminders/:id/done', wrap((req, res) => {
  const r = getReminder(req.params.id);
  if (req.body?.done === false) {
    db.prepare("UPDATE reminders SET done_at = NULL, updated_at = datetime('now') WHERE id = ?").run(r.id);
  } else if (r.repeat !== 'none') {
    let next = addInterval(r.due_at, r.repeat);
    const nowLocal = utcToLocal(Date.now());
    while (next < nowLocal) next = addInterval(next, r.repeat);
    db.prepare("UPDATE reminders SET due_at = ?, updated_at = datetime('now') WHERE id = ?").run(next, r.id);
  } else {
    db.prepare("UPDATE reminders SET done_at = datetime('now'), updated_at = datetime('now') WHERE id = ?").run(r.id);
  }
  audit(req, req.body?.done === false ? 'reopen' : 'done', 'reminder', r.id);
  afterChange(req);
  res.json(getReminder(r.id));
}));

remindersRouter.delete('/reminders/:id', wrap((req, res) => {
  const r = getReminder(req.params.id);
  db.prepare("UPDATE reminders SET deleted_at = datetime('now') WHERE id = ?").run(r.id);
  audit(req, 'delete', 'reminder', r.id, r.title);
  afterChange(req);
  res.json({ ok: true });
}));

export { addInterval };
