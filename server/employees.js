// Staff: one file per employee (data, contract, papers), the payslips the payroll office makes (the AI reads gross,
// net and the employer's total cost and books the cost into the month), and each month's hours, overtime, holidays
// and sick days — the list the accountant asks for to do the payroll. The pay itself is calculated and reported to
// the social insurance by a certified payroll program (the accountant's or the payroll office's), not here.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { Router } from 'express';
import multer from 'multer';
import { fileTypeFromFile } from 'file-type';
import { db, tx, filesDir, storedPath, currentTenantId } from './db.js';
import { trackedHours } from './time.js';
import { workerOf, grantWorkerAccess, revokeWorkerAccess } from './auth.js';
import { assertFeature, hasFeature, workerLimit } from './plans.js';
import { workerCount, getTenant } from './platform.js';
import { compressStoredImage } from './compress.js';
import { aiEnabled, fileBlock, readPayslip } from './ai.js';
import { getSettings } from './settings.js';
import { scheduleRefresh } from './reminders.js';
import { renderTablePdf } from './pdf/table.js';
import { monthLabel } from './cashbook.js';
import { HttpError, wrap, str, toCents, assertDate, assertYm, monthRange, todayLocal, fmtEur, fmtNum, fmtDate, csvEscape, audit, sendStoredFile, validIban } from './util.js';

export const employeesRouter = Router();

const EMPLOYMENT = ['fulltime', 'parttime', 'minijob', 'student', 'trainee', 'other'];
const EMPLOYMENT_DE = { fulltime: 'Vollzeit', parttime: 'Teilzeit', minijob: 'Minijob', student: 'Werkstudent', trainee: 'Auszubildende/r', other: 'Sonstige' };
const FILE_KINDS = ['contract', 'payslip', 'sick_note', 'certificate', 'other'];
const ALLOWED = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'application/pdf': 'pdf' };

const upload = multer({
  storage: multer.diskStorage({
    destination: (req, _file, cb) => cb(null, req.tenantCtx.entry.paths.filesDir),
    filename: (_req, _file, cb) => cb(null, `emp_${Date.now()}_${crypto.randomBytes(8).toString('hex')}.upload`),
  }),
  limits: { fileSize: 25 * 1024 * 1024, files: 1 },
  defParamCharset: 'utf8',
});

const fullName = (e) => `${e.first_name} ${e.last_name}`.trim();
const num = (v, max = 1e6) => {
  if (v === undefined || v === null || v === '') return null;
  const n = Number(String(v).replace(',', '.'));
  return Number.isFinite(n) && n >= 0 && n <= max ? Math.round(n * 100) / 100 : null;
};
const centsOrNull = (v) => (v === undefined || v === null || v === '' ? null : Math.abs(toCents(v)));
const dateOrNull = (v) => (v ? assertDate(String(v), 'date') : null);

function getEmployee(id) {
  if (!/^\d+$/.test(String(id))) throw new HttpError(404, 'الموظف مو موجود');
  const e = db.prepare('SELECT * FROM employees WHERE id = ? AND deleted_at IS NULL').get(Number(id));
  if (!e) throw new HttpError(404, 'الموظف مو موجود');
  return e;
}

/** Holidays: what the contract gives this year (pro rata from the start date), what was taken, what is left. */
function vacationOf(e, year = todayLocal().slice(0, 4)) {
  if (e.vacation_days === null || e.vacation_days === undefined) return null;
  let entitled = e.vacation_days;
  if (e.start_date && e.start_date.slice(0, 4) === year) entitled = Math.round((e.vacation_days * (13 - Number(e.start_date.slice(5, 7)))) / 12 * 2) / 2;
  if (e.end_date && e.end_date.slice(0, 4) === year) entitled = Math.min(entitled, Math.round((e.vacation_days * Number(e.end_date.slice(5, 7))) / 12 * 2) / 2);
  const taken = db.prepare("SELECT COALESCE(SUM(vacation_days),0) AS s FROM employee_months WHERE employee_id = ? AND substr(ym,1,4) = ?").get(e.id, year).s;
  return { year, entitled, taken, left: Math.round((entitled - taken) * 2) / 2 };
}

function publicFile(f) {
  const { stored_name: _s, sha256: _h, ...rest } = f;
  return rest;
}

function present(e, { full = false } = {}) {
  const today = todayLocal();
  const status = e.end_date && e.end_date < today ? 'left' : e.start_date && e.start_date > today ? 'upcoming' : 'active';
  const lastSlip = db.prepare("SELECT MAX(ym) AS ym FROM employee_files WHERE employee_id = ? AND kind = 'payslip' AND deleted_at IS NULL").get(e.id).ym;
  const out = { ...e, name: fullName(e), status, employment_label: EMPLOYMENT_DE[e.employment] || e.employment, vacation: vacationOf(e), lastPayslip: lastSlip };
  // the app on the employee's phone (clocking in and out): the login name and whether it was used
  out.access = workerOf(currentTenantId(), e.id);
  if (full) {
    out.files = db.prepare('SELECT * FROM employee_files WHERE employee_id = ? AND deleted_at IS NULL ORDER BY COALESCE(ym, substr(created_at,1,7)) DESC, id DESC').all(e.id).map(publicFile);
    out.months = db.prepare('SELECT * FROM employee_months WHERE employee_id = ? ORDER BY ym DESC LIMIT 24').all(e.id);
  }
  return out;
}

function fromBody(b, old = {}) {
  const pick = (k, max) => (b[k] !== undefined ? str(b[k], max) : old[k] ?? '');
  const e = {
    first_name: pick('first_name', 80),
    last_name: pick('last_name', 80),
    position: pick('position', 120),
    employment: EMPLOYMENT.includes(b.employment) ? b.employment : old.employment || 'fulltime',
    start_date: b.start_date !== undefined ? dateOrNull(b.start_date) : old.start_date ?? null,
    probation_end: b.probation_end !== undefined ? dateOrNull(b.probation_end) : old.probation_end ?? null,
    end_date: b.end_date !== undefined ? dateOrNull(b.end_date) : old.end_date ?? null,
    weekly_hours: b.weekly_hours !== undefined ? num(b.weekly_hours, 80) : old.weekly_hours ?? null,
    salary_cents: b.salary !== undefined ? centsOrNull(b.salary) : old.salary_cents ?? null,
    hourly_cents: b.hourly !== undefined ? centsOrNull(b.hourly) : old.hourly_cents ?? null,
    vacation_days: b.vacation_days !== undefined ? num(b.vacation_days, 60) : old.vacation_days ?? null,
    tax_class: b.tax_class !== undefined ? (/^[1-6]?$/.test(String(b.tax_class)) ? String(b.tax_class) : '') : old.tax_class || '',
    tax_id: pick('tax_id', 20).replace(/\s/g, ''),
    social_security_no: pick('social_security_no', 20).replace(/\s/g, '').toUpperCase(),
    health_insurance: pick('health_insurance', 120),
    birth_date: b.birth_date !== undefined ? dateOrNull(b.birth_date) : old.birth_date ?? null,
    email: pick('email', 120),
    phone: pick('phone', 40),
    address: pick('address', 300),
    iban: pick('iban', 40).replace(/\s/g, '').toUpperCase(),
    notes: pick('notes', 3000),
  };
  if (!e.first_name && !e.last_name) throw new HttpError(400, 'اكتب اسم الموظف');
  if (e.iban && !validIban(e.iban)) throw new HttpError(400, 'رقم الآيبان مو صحيح');
  if (e.start_date && e.end_date && e.end_date < e.start_date) throw new HttpError(400, 'تاريخ نهاية الشغل قبل البداية');
  if (e.tax_id && !/^\d{11}$/.test(e.tax_id)) throw new HttpError(400, 'رقم الضريبة الشخصي لازم يكون ١١ رقم');
  return e;
}

/** Who works in a month (started before its end, not left before its start). */
function staffOf(ym) {
  const { start, end } = monthRange(ym);
  return db.prepare(`SELECT * FROM employees WHERE deleted_at IS NULL AND (start_date IS NULL OR start_date <= ?) AND (end_date IS NULL OR end_date >= ?)
    ORDER BY last_name COLLATE NOCASE, first_name COLLATE NOCASE`).all(end, start);
}

// ───────────── The salary as an expense of the month ─────────────

/**
 * Books a payslip's cost (the employer's total, else the gross) as an expense of its month: folder "other", no VAT,
 * marked as payroll (the booking file leaves it to the payroll office). Booking again replaces the earlier line.
 */
function bookPayslip(req, f, e) {
  const cents = f.employer_cost_cents ?? f.gross_cents;
  if (!cents || !f.ym) return null;
  const date = monthRange(f.ym).end;
  const what = f.employer_cost_cents ? 'Arbeitgeberkosten' : 'Bruttolohn';
  const old = f.entry_id ? db.prepare('SELECT id FROM entries WHERE id = ? AND deleted_at IS NULL').get(f.entry_id) : null;
  if (old) {
    db.prepare(`UPDATE entries SET date = ?, vendor = ?, description = ?, amount_cents = ?, updated_at = datetime('now') WHERE id = ?`)
      .run(date, `Lohn: ${fullName(e)}`.slice(0, 150), `Lohn/Gehalt ${f.ym} (${what})`, cents, old.id);
    return old.id;
  }
  const info = db.prepare(`INSERT INTO entries (folder, date, vendor, description, amount_cents, payment_method, notes, vat_rate, payroll)
    VALUES ('other', ?, ?, ?, ?, 'bank', ?, 0, 1)`).run(date, `Lohn: ${fullName(e)}`.slice(0, 150), `Lohn/Gehalt ${f.ym} (${what})`, cents,
    'Aus der Lohnabrechnung (Personal). Wird über die Lohnbuchhaltung gebucht, nicht im DATEV-Buchungsstapel.');
  const id = Number(info.lastInsertRowid);
  db.prepare('UPDATE employee_files SET entry_id = ? WHERE id = ?').run(id, f.id);
  audit(req, 'create', 'entry', id, { payroll: f.id });
  return id;
}

// ───────────── Routes ─────────────

employeesRouter.get('/employees', (req, res) => {
  const all = req.query.all === '1';
  const rows = db.prepare('SELECT * FROM employees WHERE deleted_at IS NULL ORDER BY last_name COLLATE NOCASE, first_name COLLATE NOCASE').all().map((e) => present(e));
  res.json(all ? rows : rows.filter((e) => e.status !== 'left'));
});

employeesRouter.get('/employees/:id', (req, res) => res.json(present(getEmployee(req.params.id), { full: true })));

employeesRouter.post('/employees', wrap((req, res) => {
  const e = fromBody(req.body || {});
  const info = db.prepare(`INSERT INTO employees (first_name, last_name, position, employment, start_date, probation_end, end_date, weekly_hours,
      salary_cents, hourly_cents, vacation_days, tax_class, tax_id, social_security_no, health_insurance, birth_date, email, phone, address, iban, notes)
    VALUES (@first_name, @last_name, @position, @employment, @start_date, @probation_end, @end_date, @weekly_hours, @salary_cents, @hourly_cents,
      @vacation_days, @tax_class, @tax_id, @social_security_no, @health_insurance, @birth_date, @email, @phone, @address, @iban, @notes)`).run(e);
  const id = Number(info.lastInsertRowid);
  audit(req, 'create', 'employee', id);
  scheduleRefresh(req.tenant.id);
  res.json(present(getEmployee(id), { full: true }));
}));

employeesRouter.put('/employees/:id', wrap((req, res) => {
  const old = getEmployee(req.params.id);
  const e = fromBody(req.body || {}, old);
  db.prepare(`UPDATE employees SET first_name=@first_name, last_name=@last_name, position=@position, employment=@employment, start_date=@start_date,
      probation_end=@probation_end, end_date=@end_date, weekly_hours=@weekly_hours, salary_cents=@salary_cents, hourly_cents=@hourly_cents,
      vacation_days=@vacation_days, tax_class=@tax_class, tax_id=@tax_id, social_security_no=@social_security_no, health_insurance=@health_insurance,
      birth_date=@birth_date, email=@email, phone=@phone, address=@address, iban=@iban, notes=@notes, updated_at=datetime('now') WHERE id=@id`).run({ ...e, id: old.id });
  audit(req, 'update', 'employee', old.id);
  scheduleRefresh(req.tenant.id);
  res.json(present(getEmployee(old.id), { full: true }));
}));

/** Only someone entered by mistake: an employee with papers stays (they must be kept), set the last working day instead. */
employeesRouter.delete('/employees/:id', wrap((req, res) => {
  const e = getEmployee(req.params.id);
  if (db.prepare('SELECT 1 FROM employee_files WHERE employee_id = ? AND deleted_at IS NULL LIMIT 1').get(e.id)) {
    throw new HttpError(400, 'الموظف عندو أوراق محفوظة ولازم تنحفظ. حط آخر يوم شغل بدل الحذف');
  }
  if (db.prepare("SELECT 1 FROM shifts WHERE employee_id = ? AND deleted_at IS NULL LIMIT 1").get(e.id)) {
    throw new HttpError(400, 'الموظف عندو ساعات دوام مسجّلة ولازم تنحفظ. حط آخر يوم شغل بدل الحذف');
  }
  db.prepare("UPDATE employees SET deleted_at = datetime('now') WHERE id = ?").run(e.id);
  revokeWorkerAccess(req.tenant.id, e.id);
  audit(req, 'delete', 'employee', e.id);
  scheduleRefresh(req.tenant.id);
  res.json({ ok: true });
}));

// ───────────── The app for the employee: a login that only clocks in and out ─────────────

employeesRouter.get('/employees/access/seats', (req, res) => {
  const t = getTenant(req.tenant.id);
  res.json({ used: workerCount(t.id), limit: workerLimit(t), enabled: hasFeature(t, 'time') });
});

/** Gives the employee the app, or a fresh code (lost phone, forgotten password). The code is shown once. */
employeesRouter.post('/employees/:id/access', wrap(async (req, res) => {
  assertFeature(req, 'time');
  const e = getEmployee(req.params.id);
  if (e.end_date && e.end_date < todayLocal()) throw new HttpError(400, 'الموظف ترك الشغل. شيل تاريخ آخر يوم أول');
  const invite = await grantWorkerAccess(getTenant(req.tenant.id), e);
  audit(req, 'update', 'employee', e.id, 'app access');
  res.json({ ...invite, access: workerOf(req.tenant.id, e.id) });
}));

employeesRouter.delete('/employees/:id/access', wrap((req, res) => {
  const e = getEmployee(req.params.id);
  revokeWorkerAccess(req.tenant.id, e.id);
  audit(req, 'update', 'employee', e.id, 'app access removed');
  res.json({ ok: true });
}));

/**
 * A paper for the employee file. Payslips: the AI reads month, gross, net and the employer's cost (what the form sent
 * wins), and unless book=0 the cost goes into the month as an expense.
 */
employeesRouter.post('/employees/:id/files', upload.single('file'), wrap(async (req, res) => {
  const tmp = req.file?.path;
  try {
    const e = getEmployee(req.params.id);
    if (!req.file) throw new HttpError(400, 'ما في ملف');
    const type = await fileTypeFromFile(tmp).catch(() => null);
    if (!type || !ALLOWED[type.mime]) throw new HttpError(400, 'لازم يكون صورة (JPG / PNG) أو PDF');
    let mime = type.mime;
    let size = req.file.size;
    const c = await compressStoredImage(tmp, mime);
    if (c) { mime = 'image/jpeg'; size = c.size; }
    const stored = path.basename(tmp).replace(/\.upload$/, `.${mime === 'image/jpeg' ? 'jpg' : ALLOWED[mime]}`);
    const final = path.join(filesDir(), stored);
    fs.renameSync(tmp, final);
    const sha = crypto.createHash('sha256').update(fs.readFileSync(final)).digest('hex');
    const b = req.body || {};
    const kind = FILE_KINDS.includes(b.kind) ? b.kind : 'other';
    let ym = /^\d{4}-(0[1-9]|1[0-2])$/.test(String(b.ym || '')) ? String(b.ym) : null;
    let gross = centsOrNull(b.gross);
    let net = centsOrNull(b.net);
    let cost = centsOrNull(b.employer_cost);
    let aiError = null;
    let aiStatus = 'none';
    if (kind === 'payslip' && b.analyze !== '0' && aiEnabled()) {
      try {
        const r = await readPayslip(await fileBlock(stored, mime), req);
        ym ||= r.ym;
        gross ??= r.gross_cents;
        net ??= r.net_cents;
        cost ??= r.employer_cost_cents;
        aiStatus = 'done';
      } catch (err) {
        aiError = err.message;
        aiStatus = 'failed';
      }
    }
    if (kind === 'payslip' && !ym) ym = todayLocal().slice(0, 7);
    const id = tx(() => {
      const info = db.prepare(`INSERT INTO employee_files (employee_id, kind, ym, title, original_name, stored_name, mime, size, sha256, gross_cents, net_cents, employer_cost_cents, ai_status)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(e.id, kind, ym, str(b.title, 150), str(req.file.originalname, 200) || stored, stored, mime, size, sha,
        kind === 'payslip' ? gross : null, kind === 'payslip' ? net : null, kind === 'payslip' ? cost : null, aiStatus);
      const fid = Number(info.lastInsertRowid);
      if (kind === 'payslip' && b.book !== '0') bookPayslip(req, db.prepare('SELECT * FROM employee_files WHERE id = ?').get(fid), e);
      audit(req, 'create', 'employee_file', fid, { employee: e.id, kind, ym });
      return fid;
    });
    res.json({ file: publicFile(db.prepare('SELECT * FROM employee_files WHERE id = ?').get(id)), aiError, employee: present(e, { full: true }) });
  } finally {
    if (tmp && fs.existsSync(tmp)) fs.rmSync(tmp, { force: true });
  }
}));

function getFile(id) {
  const f = db.prepare('SELECT * FROM employee_files WHERE id = ? AND deleted_at IS NULL').get(Number(id));
  if (!f) throw new HttpError(404, 'الملف مو موجود');
  return f;
}

employeesRouter.get('/employees/files/:fid', wrap((req, res) => {
  const f = getFile(req.params.fid);
  sendStoredFile(res, storedPath(filesDir(), f.stored_name), { mime: f.mime, name: f.original_name || 'datei', download: !!req.query.download });
}));

/** Correct a payslip's figures (or its month) and book it again. */
employeesRouter.put('/employees/files/:fid', wrap((req, res) => {
  const f = getFile(req.params.fid);
  const b = req.body || {};
  const ym = b.ym !== undefined ? assertYm(String(b.ym)) : f.ym;
  const upd = {
    ym,
    title: b.title !== undefined ? str(b.title, 150) : f.title,
    gross_cents: b.gross !== undefined ? centsOrNull(b.gross) : f.gross_cents,
    net_cents: b.net !== undefined ? centsOrNull(b.net) : f.net_cents,
    employer_cost_cents: b.employer_cost !== undefined ? centsOrNull(b.employer_cost) : f.employer_cost_cents,
  };
  tx(() => {
    db.prepare('UPDATE employee_files SET ym=@ym, title=@title, gross_cents=@gross_cents, net_cents=@net_cents, employer_cost_cents=@employer_cost_cents WHERE id=@id').run({ ...upd, id: f.id });
    if (f.kind === 'payslip' && (b.book === true || f.entry_id)) bookPayslip(req, db.prepare('SELECT * FROM employee_files WHERE id = ?').get(f.id), getEmployee(f.employee_id));
    audit(req, 'update', 'employee_file', f.id);
  });
  res.json(publicFile(db.prepare('SELECT * FROM employee_files WHERE id = ?').get(f.id)));
}));

/** A paper uploaded by mistake: hidden (the file stays in the backups), and its booked salary goes too. */
employeesRouter.delete('/employees/files/:fid', wrap((req, res) => {
  const f = getFile(req.params.fid);
  tx(() => {
    db.prepare("UPDATE employee_files SET deleted_at = datetime('now') WHERE id = ?").run(f.id);
    if (f.entry_id) db.prepare("UPDATE entries SET deleted_at = datetime('now') WHERE id = ? AND payroll = 1").run(f.entry_id);
    audit(req, 'delete', 'employee_file', f.id);
  });
  res.json({ ok: true });
}));

// ───────────── The month: hours, overtime, holidays, sick days, bonus ─────────────

export function staffMonth(ym) {
  // hours clocked with the app: shown next to what the office typed, and used when nothing was typed
  const tracked = trackedHours(ym);
  const rows = staffOf(ym).map((e) => {
    let m = db.prepare('SELECT * FROM employee_months WHERE employee_id = ? AND ym = ?').get(e.id, ym) || null;
    const t = tracked.get(e.id) || null;
    if (t && (m?.hours === null || m?.hours === undefined)) m = { ...(m || { employee_id: e.id, ym, overtime: null, vacation_days: null, sick_days: null, bonus_cents: null, notes: '' }), hours: t.hours, hours_tracked: true };
    if (t) m = { ...m, tracked_hours: t.hours, tracked_shifts: t.shifts };
    const slip = db.prepare("SELECT id, gross_cents, net_cents, employer_cost_cents FROM employee_files WHERE employee_id = ? AND kind = 'payslip' AND ym = ? AND deleted_at IS NULL ORDER BY id DESC LIMIT 1").get(e.id, ym) || null;
    return { employee: present(e), month: m, payslip: slip };
  });
  return { ym, rows };
}

employeesRouter.get('/employees/month/:ym', (req, res) => res.json(staffMonth(assertYm(req.params.ym))));

employeesRouter.put('/employees/:id/month/:ym', wrap((req, res) => {
  const e = getEmployee(req.params.id);
  const ym = assertYm(req.params.ym);
  const b = req.body || {};
  const row = {
    employee_id: e.id, ym,
    hours: num(b.hours, 400), overtime: num(b.overtime, 300), vacation_days: num(b.vacation_days, 31), sick_days: num(b.sick_days, 31),
    bonus_cents: centsOrNull(b.bonus), notes: str(b.notes, 1000),
  };
  db.prepare(`INSERT INTO employee_months (employee_id, ym, hours, overtime, vacation_days, sick_days, bonus_cents, notes, updated_at)
    VALUES (@employee_id, @ym, @hours, @overtime, @vacation_days, @sick_days, @bonus_cents, @notes, datetime('now'))
    ON CONFLICT(employee_id, ym) DO UPDATE SET hours=excluded.hours, overtime=excluded.overtime, vacation_days=excluded.vacation_days,
      sick_days=excluded.sick_days, bonus_cents=excluded.bonus_cents, notes=excluded.notes, updated_at=excluded.updated_at`).run(row);
  audit(req, 'update', 'employee_month', e.id, ym);
  res.json(db.prepare('SELECT * FROM employee_months WHERE employee_id = ? AND ym = ?').get(e.id, ym));
}));

const h = (v) => (v === null || v === undefined ? '' : fmtNum(Math.round(v * 100)));

export function staffCsv(ym) {
  const m = staffMonth(ym);
  if (!m.rows.length) return null;
  const rows = [['Name', 'Tätigkeit', 'Beschäftigung', 'Eintritt', 'Austritt', 'Wochenstunden', 'Monatslohn', 'Stundenlohn', 'Stunden', 'Überstunden', 'Urlaubstage', 'Krankheitstage', 'Zuschlag/Prämie', 'Notiz']];
  for (const r of m.rows) {
    const e = r.employee;
    const x = r.month || {};
    rows.push([e.name, e.position, e.employment_label, e.start_date ? fmtDate(e.start_date) : '', e.end_date ? fmtDate(e.end_date) : '', h(e.weekly_hours),
      e.salary_cents ? fmtNum(e.salary_cents) : '', e.hourly_cents ? fmtNum(e.hourly_cents) : '', h(x.hours), h(x.overtime), h(x.vacation_days), h(x.sick_days),
      x.bonus_cents ? fmtNum(x.bonus_cents) : '', x.notes || '']);
  }
  return `﻿${rows.map((r) => r.map(csvEscape).join(';')).join('\r\n')}\r\n`;
}

export async function staffPdf(ym) {
  const m = staffMonth(ym);
  const settings = getSettings();
  const val = (v, unit = '') => (v === null || v === undefined || v === '' ? '—' : `${h(v)}${unit}`);
  return renderTablePdf({
    title: `Stunden und Abwesenheiten ${monthLabel(ym)}`,
    subtitle: 'Vorerfassung für die Lohnabrechnung',
    company: settings.company,
    accent: settings.invoice.accentColor,
    columns: [
      { label: 'Name', w: 20, align: 'left' }, { label: 'Beschäftigung', w: 14, align: 'left' }, { label: 'Vertrag', w: 15, align: 'left' },
      { label: 'Stunden', w: 9, align: 'right' }, { label: 'Überst.', w: 8, align: 'right' }, { label: 'Urlaub', w: 8, align: 'right' },
      { label: 'Krank', w: 8, align: 'right' }, { label: 'Prämie', w: 9, align: 'right' }, { label: 'Notiz', w: 15, align: 'left' },
    ],
    rows: m.rows.map(({ employee: e, month: x }) => [
      `${e.name}${e.end_date && e.end_date.slice(0, 7) === ym ? `\nAustritt ${fmtDate(e.end_date)}` : ''}${e.start_date && e.start_date.slice(0, 7) === ym ? `\nEintritt ${fmtDate(e.start_date)}` : ''}`,
      e.employment_label,
      [e.weekly_hours ? `${h(e.weekly_hours)} Std./Woche` : '', e.salary_cents ? `${fmtEur(e.salary_cents)} / Monat` : '', e.hourly_cents ? `${fmtEur(e.hourly_cents)} / Std.` : ''].filter(Boolean).join('\n'),
      val(x?.hours), val(x?.overtime), val(x?.vacation_days), val(x?.sick_days), x?.bonus_cents ? fmtEur(x.bonus_cents) : '—', x?.notes || '',
    ]),
    empty: 'Keine Mitarbeiter in diesem Monat.',
    notes: ['Erfasst vom Arbeitgeber. Lohnberechnung, Meldungen zur Sozialversicherung und Lohnsteuer erfolgen über die Lohnbuchhaltung.'],
    footer: settings.company.name,
  });
}

employeesRouter.get('/employees/month/:ym/export.csv', wrap((req, res) => {
  const ym = assertYm(req.params.ym);
  res.type('text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="Stundenliste_${ym}.csv"`);
  res.send(staffCsv(ym) || '﻿Keine Mitarbeiter\r\n');
}));

employeesRouter.get('/employees/month/:ym/export.pdf', wrap(async (req, res) => {
  const ym = assertYm(req.params.ym);
  res.type('application/pdf');
  res.setHeader('Content-Disposition', `${req.query.download ? 'attachment' : 'inline'}; filename="Stundenliste_${ym}.pdf"`);
  res.setHeader('Cache-Control', 'private, no-store');
  res.send(await staffPdf(ym));
}));

/** The payslips of a month (for the accountant's package). */
export function payslipsOf(ym) {
  return db.prepare(`SELECT f.*, e.first_name, e.last_name FROM employee_files f JOIN employees e ON e.id = f.employee_id
    WHERE f.kind = 'payslip' AND f.ym = ? AND f.deleted_at IS NULL ORDER BY e.last_name, e.first_name, f.id`).all(ym);
}
