import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { Router } from 'express';
import multer from 'multer';
import { fileTypeFromFile } from 'file-type';
import { db, tx, filesDir, storedPath, ENTRY_FOLDERS } from './db.js';
import { compressStoredImage } from './compress.js';
import { getSettings, saveSettings, EMAIL_TEMPLATE_KEYS, INVOICE_TEXT_KEYS, DEFAULT_SETTINGS } from './settings.js';
import { scheduleRefresh } from './reminders.js';
import { COUNTRIES, CURRENCIES, INVOICE_LANGS, countryInfo, countryOf, currencyOf, ratesOf, mainLangOf, isInvoiceLang, cleanVatId, zonesOf, zoneOf } from './countries.js';
import { ALL_TEXT_KEYS, ALL_MAIL_KEYS, suffix, textFor } from './pdf/invoice-i18n.js';
import { invoicesBetween, entriesBetween, periodFigures, loanOverview, registerOf } from './ledger.js';
import { HttpError, wrap, str, toCents, assertDate, assertYm, monthRange, todayLocal, addDays, audit, intOrNull, validIban, sendStoredFile } from './util.js';
import { can, canFolder, allowedFolders, assertFolder, isOwner } from './permissions.js';
import { attachEInvoiceData } from './einvoice-import.js';
import { bankCheck } from './bank.js';

export const router = Router();

const FOLDERS = ENTRY_FOLDERS;
const EXPENSE_FOLDERS = ['purchase', 'subscription', 'other'];
const LOAN_KINDS = ['received', 'repaid'];
const METHODS = ['card', 'bank', 'cash', 'paypal', 'other'];
const ALLOWED_MIME = ['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif', 'application/pdf'];

// ───────────── Upload handling ─────────────
const upload = multer({
  storage: multer.diskStorage({
    // The company's own folder (the request's company is known before any file arrives)
    destination: (req, _file, cb) => cb(null, req.tenantCtx.entry.paths.filesDir),
    filename: (_req, _file, cb) => cb(null, `${Date.now()}_${crypto.randomBytes(8).toString('hex')}.upload`),
  }),
  limits: { fileSize: 25 * 1024 * 1024, files: 12 },
  defParamCharset: 'utf8',
});

function sha256File(p) {
  return crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
}

const EXT = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/heic': 'heic', 'image/heif': 'heif', 'application/pdf': 'pdf' };

// What cash registers hand out for the accountant (Z reports, DSFinV-K, DATEV and Excel exports): allowed in the
// register folder only, always served as a download.
const REGISTER_MIME = {
  'application/zip': 'zip', 'application/x-zip-compressed': 'zip', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx',
  'application/x-cfb': 'xls', 'application/vnd.ms-excel': 'xls', 'application/vnd.oasis.opendocument.spreadsheet': 'ods', 'application/xml': 'xml',
};
const REGISTER_TEXT = { csv: 'text/csv', txt: 'text/plain', tsv: 'text/tab-separated-values', json: 'application/json', xml: 'application/xml' };

/** A text export (CSV, TXT, JSON, XML) has no signature: known by its name, and only if it really is text. */
function registerTextType(tmpPath, originalName) {
  const ext = String(originalName || '').toLowerCase().split('.').pop();
  if (!REGISTER_TEXT[ext]) return null;
  const fd = fs.openSync(tmpPath, 'r');
  try {
    const buf = Buffer.alloc(65536);
    const n = fs.readSync(fd, buf, 0, buf.length, 0);
    if (buf.subarray(0, n).includes(0)) return null;
  } finally {
    fs.closeSync(fd);
  }
  return { mime: REGISTER_TEXT[ext], ext };
}

/** Moves one uploaded temp file into the archive of an entry (type checked by content, not by name). */
async function storeOne(entryId, tmpPath, originalName, uploadedSize) {
  let size = uploadedSize;
  const type = await fileTypeFromFile(tmpPath).catch(() => null);
  let mime = type?.mime;
  const isRegister = db.prepare('SELECT folder FROM entries WHERE id = ?').get(entryId)?.folder === 'register';
  let registerExt = null;
  if (isRegister && (!mime || !ALLOWED_MIME.includes(mime))) {
    if (mime && REGISTER_MIME[mime]) registerExt = REGISTER_MIME[mime];
    else if (!mime) { const t = registerTextType(tmpPath, originalName); if (t) { mime = t.mime; registerExt = t.ext; } }
  }
  if (!mime || (!ALLOWED_MIME.includes(mime) && !registerExt)) {
    fs.rmSync(tmpPath, { force: true });
    throw new HttpError(400, isRegister
      ? `نوع الملف مو مدعوم: ${originalName}. المسموح: صور، PDF، أو ملفات الكاسة (CSV، Excel، ZIP، XML، TXT)`
      : `نوع الملف مو مدعوم: ${originalName}. المسموح: صور أو PDF`);
  }
  let ext = registerExt || EXT[mime];
  let finalMime = mime;
  // Photos are made smaller on the server too (phones, e-mail attachments): long edge ≤ 2000 px, JPEG.
  const compressed = await compressStoredImage(tmpPath, mime);
  if (compressed) { ext = 'jpg'; finalMime = 'image/jpeg'; size = compressed.size; }
  const finalName = path.basename(tmpPath).replace(/\.(upload|tmp)$/, '') + `.${ext}`;
  fs.renameSync(tmpPath, path.join(filesDir(), finalName));
  const hash = sha256File(path.join(filesDir(), finalName));
  const dup = db.prepare(`SELECT f.entry_id, e.date, e.vendor FROM files f JOIN entries e ON e.id = f.entry_id
    WHERE f.sha256 = ? AND e.deleted_at IS NULL AND f.entry_id != ? LIMIT 1`).get(hash, entryId);
  const info = db.prepare('INSERT INTO files (entry_id, original_name, stored_name, mime, size, sha256) VALUES (?,?,?,?,?,?)')
    .run(entryId, str(originalName, 200) || `beleg.${ext}`, finalName, finalMime, size, hash);
  return { id: Number(info.lastInsertRowid), duplicate: dup ? { file: originalName, ...dup } : null };
}

async function storeUploadedFiles(entryId, files) {
  const stored = [];
  const duplicates = [];
  for (const f of files || []) {
    const r = await storeOne(entryId, f.path, f.originalname, f.size);
    stored.push(r.id);
    if (r.duplicate) duplicates.push(r.duplicate);
  }
  return { stored, duplicates };
}

/** Same as an upload, but from memory (e.g. an e-mail attachment). */
export async function storeBufferFile(entryId, buffer, originalName) {
  const tmp = path.join(filesDir(), `${Date.now()}_${crypto.randomBytes(8).toString('hex')}.tmp`);
  fs.writeFileSync(tmp, buffer);
  try {
    return await storeOne(entryId, tmp, originalName, buffer.length);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

export { getEntry, entryFields };

function cleanupTemp(files) {
  for (const f of files || []) if (f.path && fs.existsSync(f.path)) fs.rmSync(f.path, { force: true });
}

// ───────────── Entries (Belege) ─────────────
function filesFor(entryIds) {
  if (!entryIds.length) return {};
  const rows = db.prepare(`SELECT id, entry_id, original_name, mime, size, created_at FROM files WHERE entry_id IN (${entryIds.map(() => '?').join(',')}) ORDER BY id`).all(...entryIds);
  const map = {};
  for (const r of rows) (map[r.entry_id] ||= []).push(r);
  return map;
}
function withFiles(rows) {
  const map = filesFor(rows.map((r) => r.id));
  return rows.map((r) => ({ ...r, files: map[r.id] || [] }));
}
function getEntry(id, includeDeleted = false) {
  const row = db.prepare(`SELECT * FROM entries WHERE id = ? ${includeDeleted ? '' : 'AND deleted_at IS NULL'}`).get(Number(id));
  if (!row) throw new HttpError(404, 'الإيصال مو موجود');
  return withFiles([row])[0];
}
/**
 * A cash register entry: a day's closing (sales by payment and by VAT rate, from the Z report) or a file of the
 * register for the accountant. VAT: reduced rates are typed in, the rest of the day's sales is at the standard rate.
 */
function registerFields(body, existing, settings) {
  let raw = body.register;
  if (typeof raw === 'string') { try { raw = JSON.parse(raw); } catch { raw = null; } }
  let old = null;
  try { old = existing.register_json ? JSON.parse(existing.register_json) : null; } catch { old = null; }
  const r = raw && typeof raw === 'object' ? raw : old || {};
  if (r.kind === 'file') return { kind: 'file', amount_cents: 0, vat_rate: null, payment_method: 'other', json: { kind: 'file' } };
  const cents = (v) => Math.abs(toCents(v ?? 0) || 0);
  const cash = cents(r.cash);
  const card = cents(r.card);
  const other = cents(r.other);
  const total = cash + card + other;
  const lines = [];
  if (settings.tax.mode === 'standard') {
    const rates = ratesOf(settings);
    const keep = new Set((old?.vat || []).map((l) => Number(l.rate))); // rates of a closing made before a change of country
    const byRate = new Map();
    for (const l of Array.isArray(r.vat) ? r.vat : []) {
      const rate = Number(l?.rate);
      const g = cents(l?.gross);
      if (!g || rate === rates[0] || (!rates.includes(rate) && !keep.has(rate))) continue;
      byRate.set(rate, (byRate.get(rate) || 0) + g);
    }
    let rest = total;
    for (const [rate, g] of byRate) { lines.push({ rate, gross_cents: g }); rest -= g; }
    if (rest < 0) throw new HttpError(400, 'المبالغ حسب نسبة الضريبة أكبر من مبيعات اليوم');
    if (rest > 0) lines.unshift({ rate: rates[0], gross_cents: rest });
  }
  return {
    kind: 'day',
    amount_cents: total,
    vat_rate: lines.length === 1 ? lines[0].rate : null,
    payment_method: card > cash ? 'card' : 'cash',
    json: { kind: 'day', cash_cents: cash, card_cents: card, other_cents: other, vat: lines },
  };
}

function entryFields(body, existing = {}) {
  const folder = FOLDERS.includes(body.folder) ? body.folder : existing.folder || 'purchase';
  const date = body.date !== undefined ? assertDate(body.date) : existing.date || todayLocal();
  const subId = body.subscription_id !== undefined ? intOrNull(body.subscription_id) : existing.subscription_id ?? null;
  const pick = (k, fn, fallback = null) => (body[k] !== undefined ? fn(body[k]) : existing[k] ?? fallback);
  // the company's country decides the rates; a receipt keeps the rate it already had (country changed later)
  const rates = ratesOf(getSettings());
  const vat = pick('vat_rate', (v) => (v === '' || v === null ? null
    : rates.includes(Number(v)) || Number(v) === existing.vat_rate ? Number(v) : null));
  const isLoan = folder === 'loan';
  const loanKind = isLoan ? pick('loan_kind', (v) => (LOAN_KINDS.includes(v) ? v : 'received'), 'received') || 'received' : null;
  const due = isLoan && loanKind === 'received' ? pick('due_date', (v) => (v ? assertDate(v, 'due_date') : null)) : null;
  let related = isLoan && loanKind === 'repaid' ? pick('related_id', intOrNull) : null;
  if (related) {
    const loan = db.prepare("SELECT id FROM entries WHERE id = ? AND folder = 'loan' AND (loan_kind IS NULL OR loan_kind = 'received')").get(related);
    if (!loan || loan.id === existing.id) related = null;
  }
  const reg = folder === 'register' ? registerFields(body, existing, getSettings()) : null;
  // a service from abroad where the company owes the VAT itself: the receipt has no VAT in it
  const reverse = EXPENSE_FOLDERS.includes(folder) ? pick('reverse_charge', (v) => (['eu', 'non_eu'].includes(v) ? v : null)) : null;
  return {
    folder,
    date,
    vendor: body.vendor !== undefined ? str(body.vendor, 150) : existing.vendor || '',
    description: body.description !== undefined ? str(body.description, 500) : existing.description || '',
    amount_cents: reg ? reg.amount_cents : body.amount !== undefined ? Math.abs(toCents(body.amount)) : existing.amount_cents || 0,
    payment_method: reg ? reg.payment_method : METHODS.includes(body.payment_method) ? body.payment_method : existing.payment_method || (['loan', 'bank'].includes(folder) ? 'bank' : 'card'),
    notes: body.notes !== undefined ? str(body.notes, 2000) : existing.notes || '',
    subscription_id: ['subscription', 'other'].includes(folder) ? subId : null,
    vat_rate: reg ? reg.vat_rate : ['bank', 'loan'].includes(folder) || reverse ? null : vat,
    reverse_charge: reverse,
    due_date: due,
    loan_kind: loanKind,
    related_id: related,
    register_json: reg ? JSON.stringify(reg.json) : null,
    // the supplier's invoice number, and the booking account when the folder's standard one does not fit
    doc_number: body.doc_number !== undefined ? str(body.doc_number, 60) : existing.doc_number || '',
    account: body.account !== undefined ? (/^\d{4,8}$/.test(String(body.account).trim()) ? String(body.account).trim() : null) : existing.account ?? null,
  };
}

// A day's closing removes that day's register reminder; loans have repayment reminders.
router.use('/entries', (req, res, next) => {
  if (req.method !== 'GET' && req.tenant) {
    const id = req.tenant.id;
    res.on('finish', () => { if (res.statusCode < 400) scheduleRefresh(id); });
  }
  next();
});

router.get('/entries', (req, res) => {
  const where = ['deleted_at IS NULL'];
  const params = [];
  if (req.query.ym) {
    const { start, end } = monthRange(assertYm(req.query.ym));
    where.push('date BETWEEN ? AND ?');
    params.push(start, end);
  }
  if (FOLDERS.includes(req.query.folder)) { assertFolder(req, req.query.folder); where.push('folder = ?'); params.push(req.query.folder); }
  // a team member sees the folders the owner opened for them
  const folders = allowedFolders(req);
  where.push(`folder IN (${folders.map(() => '?').join(',') || "''"})`);
  params.push(...folders);
  if (req.query.q) {
    where.push('(vendor LIKE ? OR description LIKE ? OR notes LIKE ?)');
    const q = `%${String(req.query.q).slice(0, 80)}%`;
    params.push(q, q, q);
  }
  const rows = db.prepare(`SELECT * FROM entries WHERE ${where.join(' AND ')} ORDER BY date DESC, id DESC LIMIT 2000`).all(...params);
  res.json(withFiles(rows));
});

router.get('/vendors', (req, res) => {
  // Most recent folder / method per vendor → used for autocomplete and smart defaults
  const folders = allowedFolders(req);
  res.json(db.prepare(`SELECT vendor, folder, payment_method, MAX(date) AS last, COUNT(*) AS n FROM entries
    WHERE deleted_at IS NULL AND vendor != '' AND folder IN (${folders.map(() => '?').join(',') || "''"})
    GROUP BY vendor COLLATE NOCASE ORDER BY n DESC, last DESC LIMIT 300`).all(...folders));
});

/** The receipt, if this person may see its folder (team members: only the areas the owner opened). */
function entryFor(req, id, includeDeleted = false) {
  const e = getEntry(id, includeDeleted);
  assertFolder(req, e.folder);
  return e;
}

router.get('/entries/:id', wrap((req, res) => res.json(entryFor(req, req.params.id))));

router.post('/entries', upload.array('files', 12), wrap(async (req, res) => {
  try {
    const f = entryFields(req.body);
    assertFolder(req, f.folder);
    const info = db.prepare(`INSERT INTO entries (folder, date, vendor, description, amount_cents, payment_method, notes, subscription_id, vat_rate, due_date, loan_kind, related_id, register_json, doc_number, account, reverse_charge)
      VALUES (@folder, @date, @vendor, @description, @amount_cents, @payment_method, @notes, @subscription_id, @vat_rate, @due_date, @loan_kind, @related_id, @register_json, @doc_number, @account, @reverse_charge)`).run(f);
    const id = Number(info.lastInsertRowid);
    let result;
    try {
      result = await storeUploadedFiles(id, req.files);
    } catch (e) {
      db.prepare('DELETE FROM entries WHERE id = ?').run(id);
      throw e;
    }
    // a PDF that carries an e-invoice (ZUGFeRD): its exact data goes with the receipt
    if (result.stored.length) await attachEInvoiceData(id).catch(() => false);
    audit(req, 'create', 'entry', id, { folder: f.folder, amount: f.amount_cents, files: result.stored.length });
    res.json({ entry: getEntry(id), duplicates: result.duplicates });
  } finally {
    cleanupTemp(req.files);
  }
}));

router.put('/entries/:id', wrap((req, res) => {
  const existing = entryFor(req, req.params.id);
  const f = entryFields(req.body, existing);
  assertFolder(req, f.folder);
  db.prepare(`UPDATE entries SET folder=@folder, date=@date, vendor=@vendor, description=@description, amount_cents=@amount_cents,
    payment_method=@payment_method, notes=@notes, subscription_id=@subscription_id, vat_rate=@vat_rate, due_date=@due_date,
    loan_kind=@loan_kind, related_id=@related_id, register_json=@register_json, doc_number=@doc_number, account=@account, reverse_charge=@reverse_charge, updated_at=datetime('now') WHERE id=@id`).run({ ...f, id: existing.id });
  audit(req, 'update', 'entry', existing.id, f);
  res.json(getEntry(existing.id));
}));

router.post('/entries/:id/files', upload.array('files', 12), wrap(async (req, res) => {
  try {
    const existing = entryFor(req, req.params.id);
    const result = await storeUploadedFiles(existing.id, req.files);
    if (result.stored.length) await attachEInvoiceData(existing.id).catch(() => false);
    db.prepare("UPDATE entries SET updated_at = datetime('now') WHERE id = ?").run(existing.id);
    audit(req, 'add_files', 'entry', existing.id, { files: result.stored.length });
    res.json({ entry: getEntry(existing.id), duplicates: result.duplicates });
  } finally {
    cleanupTemp(req.files);
  }
}));

router.delete('/entries/:id/files/:fileId', wrap((req, res) => {
  const entry = entryFor(req, req.params.id);
  const file = db.prepare('SELECT * FROM files WHERE id = ? AND entry_id = ?').get(Number(req.params.fileId), entry.id);
  if (!file) throw new HttpError(404, 'الملف مو موجود');
  db.prepare('DELETE FROM files WHERE id = ?').run(file.id);
  const fp = storedPath(filesDir(), file.stored_name);
  if (fp) fs.rmSync(fp, { force: true });
  audit(req, 'delete_file', 'entry', entry.id, file.original_name);
  res.json(getEntry(entry.id));
}));

router.delete('/entries/:id', wrap((req, res) => {
  const entry = entryFor(req, req.params.id);
  // a statement file that was read: its bank lines go with it (they show income: the figures area decides)
  const lines = entry.folder === 'bank' ? db.prepare('SELECT count(*) AS n FROM bank_transactions WHERE statement_entry_id = ?').get(entry.id).n : 0;
  if (lines && !can(req, 'finance')) throw new HttpError(403, 'ما عندك صلاحية لهالقسم. اطلبها من صاحب الحساب');
  tx(() => {
    if (lines) db.prepare('DELETE FROM bank_transactions WHERE statement_entry_id = ?').run(entry.id);
    db.prepare("UPDATE entries SET deleted_at = datetime('now') WHERE id = ?").run(entry.id);
  });
  audit(req, 'trash', 'entry', entry.id, lines ? { bankLines: lines } : '');
  res.json({ ok: true });
}));

router.post('/entries/:id/restore', wrap((req, res) => {
  const entry = entryFor(req, req.params.id, true);
  db.prepare('UPDATE entries SET deleted_at = NULL WHERE id = ?').run(entry.id);
  audit(req, 'restore', 'entry', entry.id);
  res.json(getEntry(entry.id));
}));

router.delete('/entries/:id/permanent', wrap((req, res) => {
  const entry = entryFor(req, req.params.id, true);
  if (!entry.deleted_at) throw new HttpError(400, 'لازم تنحذف لسلة المحذوفات أول');
  tx(() => {
    for (const f of entry.files) {
      const st = db.prepare('SELECT stored_name FROM files WHERE id = ?').get(f.id);
      const fp = st && storedPath(filesDir(), st.stored_name);
      if (fp) fs.rmSync(fp, { force: true });
    }
    db.prepare('DELETE FROM entries WHERE id = ?').run(entry.id);
  });
  audit(req, 'delete_permanent', 'entry', entry.id, { vendor: entry.vendor, amount: entry.amount_cents, date: entry.date });
  res.json({ ok: true });
}));

router.get('/trash', (req, res) => {
  const rows = db.prepare('SELECT * FROM entries WHERE deleted_at IS NOT NULL ORDER BY deleted_at DESC LIMIT 500').all();
  res.json(withFiles(rows.filter((e) => canFolder(req, e.folder))));
});

router.get('/files/:id', wrap((req, res) => {
  const file = db.prepare('SELECT * FROM files WHERE id = ?').get(Number(req.params.id));
  if (!file) throw new HttpError(404, 'الملف مو موجود');
  assertFolder(req, db.prepare('SELECT folder FROM entries WHERE id = ?').get(file.entry_id)?.folder);
  sendStoredFile(res, storedPath(filesDir(), file.stored_name), { mime: file.mime, name: file.original_name, download: !!req.query.download });
}));

// ───────────── Clients ─────────────
function clientFields(b, existing = {}) {
  const pick = (k, max = 200) => (b[k] !== undefined ? str(b[k], max) : existing[k] ?? '');
  const f = {
    company: pick('company'),
    contact: pick('contact'),
    street: pick('street'),
    zip: pick('zip', 20),
    city: pick('city', 100),
    country: pick('country', 80) || 'Deutschland',
    email: pick('email', 150),
    phone: pick('phone', 60),
    vat_id: pick('vat_id', 40).toUpperCase().replace(/\s/g, ''),
    payment_days: b.payment_days !== undefined ? intOrNull(b.payment_days) : existing.payment_days ?? null,
    language: isInvoiceLang(b.language ?? existing.language) ? b.language ?? existing.language : getSettings().invoice.defaultLanguage || 'de',
    notes: pick('notes', 2000),
    // public authorities give their suppliers a routing number for e-invoices (Leitweg-ID)
    buyer_reference: pick('buyer_reference', 100),
  };
  if (!f.company && !f.contact) throw new HttpError(400, 'اكتب اسم الشركة أو اسم الشخص');
  if (f.payment_days !== null && (f.payment_days < 0 || f.payment_days > 365)) f.payment_days = null;
  return f;
}

/** What each customer bought is part of the customers area; with the invoices alone a member gets the address only. */
function clientFor(req, row) {
  if (can(req, 'clients')) return row;
  const { invoice_count: _c, revenue_cents: _r, open_cents: _o, last_invoice: _l, notes: _n, ...rest } = row;
  return rest;
}

const CLIENT_STATS = `
  SELECT c.*,
    (SELECT COUNT(*) FROM invoices i WHERE i.client_id = c.id AND i.kind = 'invoice' AND i.status != 'draft') AS invoice_count,
    (SELECT COALESCE(SUM(total_cents),0) FROM invoices i WHERE i.client_id = c.id AND i.kind IN ('invoice','storno') AND i.status != 'draft') AS revenue_cents,
    (SELECT COALESCE(SUM(total_cents),0) FROM invoices i WHERE i.client_id = c.id AND i.kind = 'invoice' AND i.status = 'issued') AS open_cents,
    (SELECT MAX(issue_date) FROM invoices i WHERE i.client_id = c.id AND i.kind IN ('invoice','storno') AND i.status != 'draft') AS last_invoice
  FROM clients c`;

router.get('/clients', (req, res) => {
  const archived = req.query.archived === '1' ? 1 : 0;
  const q = req.query.q ? `%${String(req.query.q).slice(0, 80)}%` : null;
  const rows = db.prepare(`${CLIENT_STATS} WHERE c.archived = ? ${q ? 'AND (c.company LIKE ? OR c.contact LIKE ? OR c.city LIKE ? OR c.email LIKE ?)' : ''}
    ORDER BY COALESCE(NULLIF(c.company,''), c.contact) COLLATE NOCASE`).all(...(q ? [archived, q, q, q, q] : [archived]));
  res.json(rows.map((r) => clientFor(req, r)));
});

router.get('/clients/:id', wrap((req, res) => {
  const row = db.prepare(`${CLIENT_STATS} WHERE c.id = ?`).get(Number(req.params.id));
  if (!row) throw new HttpError(404, 'العميل مو موجود');
  res.json(clientFor(req, row));
}));

router.post('/clients', wrap((req, res) => {
  const f = clientFields(req.body);
  const info = db.prepare(`INSERT INTO clients (company, contact, street, zip, city, country, email, phone, vat_id, payment_days, language, notes, buyer_reference)
    VALUES (@company, @contact, @street, @zip, @city, @country, @email, @phone, @vat_id, @payment_days, @language, @notes, @buyer_reference)`).run(f);
  audit(req, 'create', 'client', info.lastInsertRowid, f.company || f.contact);
  res.json({ id: Number(info.lastInsertRowid) });
}));

router.put('/clients/:id', wrap((req, res) => {
  const existing = db.prepare('SELECT * FROM clients WHERE id = ?').get(Number(req.params.id));
  if (!existing) throw new HttpError(404, 'العميل مو موجود');
  const f = clientFields(req.body, existing);
  const archived = req.body.archived !== undefined ? (req.body.archived ? 1 : 0) : existing.archived;
  db.prepare(`UPDATE clients SET company=@company, contact=@contact, street=@street, zip=@zip, city=@city, country=@country, email=@email,
    phone=@phone, vat_id=@vat_id, payment_days=@payment_days, language=@language, notes=@notes, buyer_reference=@buyer_reference, archived=@archived, updated_at=datetime('now') WHERE id=@id`)
    .run({ ...f, archived, id: existing.id });
  audit(req, 'update', 'client', existing.id);
  res.json({ ok: true });
}));

router.delete('/clients/:id', wrap((req, res) => {
  const id = Number(req.params.id);
  const used = db.prepare('SELECT COUNT(*) AS c FROM invoices WHERE client_id = ?').get(id).c;
  if (used > 0) {
    db.prepare("UPDATE clients SET archived = 1, updated_at = datetime('now') WHERE id = ?").run(id);
    audit(req, 'archive', 'client', id);
    return res.json({ archived: true });
  }
  db.prepare('DELETE FROM clients WHERE id = ?').run(id);
  audit(req, 'delete', 'client', id);
  res.json({ deleted: true });
}));

// ───────────── Subscriptions (recurring receipts) ─────────────
function subFields(b, existing = {}) {
  const name = b.name !== undefined ? str(b.name, 120) : existing.name;
  if (!name) throw new HttpError(400, 'اكتب اسم الاشتراك');
  const start = b.start_ym !== undefined ? assertYm(b.start_ym) : existing.start_ym || todayLocal().slice(0, 7);
  const end = b.end_ym !== undefined ? (b.end_ym ? assertYm(b.end_ym) : null) : existing.end_ym ?? null;
  return {
    name,
    vendor: b.vendor !== undefined ? str(b.vendor, 150) : existing.vendor || '',
    amount_cents: b.amount !== undefined ? Math.abs(toCents(b.amount)) : existing.amount_cents || 0,
    payment_method: METHODS.includes(b.payment_method) ? b.payment_method : existing.payment_method || 'card',
    folder: ['subscription', 'other'].includes(b.folder) ? b.folder : existing.folder || 'subscription',
    interval: ['monthly', 'quarterly', 'yearly'].includes(b.interval) ? b.interval : existing.interval || 'monthly',
    start_ym: start,
    end_ym: end,
    active: b.active !== undefined ? (b.active ? 1 : 0) : existing.active ?? 1,
    notes: b.notes !== undefined ? str(b.notes, 1000) : existing.notes || '',
  };
}

router.get('/subscriptions', (_req, res) => {
  res.json(db.prepare('SELECT * FROM subscriptions ORDER BY active DESC, name COLLATE NOCASE').all());
});
router.post('/subscriptions', wrap((req, res) => {
  const f = subFields(req.body);
  const info = db.prepare(`INSERT INTO subscriptions (name, vendor, amount_cents, payment_method, folder, interval, start_ym, end_ym, active, notes)
    VALUES (@name, @vendor, @amount_cents, @payment_method, @folder, @interval, @start_ym, @end_ym, @active, @notes)`).run(f);
  audit(req, 'create', 'subscription', info.lastInsertRowid, f.name);
  res.json({ id: Number(info.lastInsertRowid) });
}));
router.put('/subscriptions/:id', wrap((req, res) => {
  const existing = db.prepare('SELECT * FROM subscriptions WHERE id = ?').get(Number(req.params.id));
  if (!existing) throw new HttpError(404, 'الاشتراك مو موجود');
  const f = subFields(req.body, existing);
  db.prepare(`UPDATE subscriptions SET name=@name, vendor=@vendor, amount_cents=@amount_cents, payment_method=@payment_method, folder=@folder,
    interval=@interval, start_ym=@start_ym, end_ym=@end_ym, active=@active, notes=@notes WHERE id=@id`).run({ ...f, id: existing.id });
  audit(req, 'update', 'subscription', existing.id);
  res.json({ ok: true });
}));
router.delete('/subscriptions/:id', wrap((req, res) => {
  db.prepare('DELETE FROM subscriptions WHERE id = ?').run(Number(req.params.id));
  audit(req, 'delete', 'subscription', Number(req.params.id));
  res.json({ ok: true });
}));

export function subscriptionsDue(ym) {
  const subs = db.prepare('SELECT * FROM subscriptions WHERE active = 1 AND start_ym <= ? AND (end_ym IS NULL OR end_ym >= ?)').all(ym, ym);
  const [y, m] = ym.split('-').map(Number);
  return subs.filter((s) => {
    const [sy, sm] = s.start_ym.split('-').map(Number);
    const diff = (y - sy) * 12 + (m - sm);
    if (s.interval === 'quarterly') return diff % 3 === 0;
    if (s.interval === 'yearly') return diff % 12 === 0;
    return true;
  });
}

// ───────────── Month summary ─────────────
export function monthData(ym) {
  const { start, end } = monthRange(ym);
  const settings = getSettings();
  const invoices = invoicesBetween(start, end);
  const drafts = db.prepare(`SELECT COUNT(*) AS c FROM invoices WHERE kind = 'invoice' AND status = 'draft' AND issue_date BETWEEN ? AND ?`).get(start, end).c;
  const entries = entriesBetween(start, end);
  const fig = periodFigures(start, end, { invoices, entries, settings });
  const byFolder = Object.fromEntries(FOLDERS.map((f) => [f, fig.byFolder[f] || []]));
  const subs = subscriptionsDue(ym).map((s) => {
    const e = entries.find((x) => x.subscription_id === s.id);
    return { ...s, entry_id: e?.id ?? null, has_file: !!e?.files.length };
  });
  // the register's closings have their own hint (Z report missing) on the register folder
  const missingFiles = entries.filter((e) => !['bank', 'loan', 'register'].includes(e.folder) && !e.files.length).length;
  const month = db.prepare('SELECT * FROM months WHERE ym = ?').get(ym) || { ym, done_at: null, exported_at: null, note: '' };
  // Loans that are still open at the end of this month (for the accountant), with what was paid back
  const loans = loanOverview(end).filter((l) => l.remaining_cents > 0 || byFolder.loan.some((e) => e.id === l.id || e.related_id === l.id));
  // A shop with a register: its working days of the month (up to yesterday) without a day's closing, Z reports and
  // the month's file from the register — the accountant needs all of it
  let register = null;
  if (settings.register?.enabled || byFolder.register.length) {
    const workdays = Array.isArray(settings.register?.days) && settings.register.days.length ? settings.register.days : [1, 2, 3, 4, 5, 6];
    const closings = byFolder.register.filter((e) => registerOf(e)?.kind !== 'file');
    const closedOn = new Set(closings.map((e) => e.date));
    const yesterday = addDays(todayLocal(), -1);
    const last = end < yesterday ? end : yesterday;
    // from the day the register was switched on, or the first closing ever recorded (whichever is earlier)
    const firstEver = db.prepare("SELECT MIN(date) AS d FROM entries WHERE folder = 'register'").get().d;
    const since = [settings.register?.since, firstEver].filter(Boolean).sort()[0];
    const from = since && since > start ? since : start;
    const missingDays = [];
    if (settings.register?.enabled && since) {
      for (let d = from; d <= last; d = addDays(d, 1)) {
        if (workdays.includes(new Date(`${d}T12:00:00Z`).getUTCDay()) && !closedOn.has(d)) missingDays.push(d);
      }
    }
    register = {
      enabled: !!settings.register?.enabled,
      // the register was in use in this month (switched on before its end, or closings recorded)
      active: (!!settings.register?.enabled && !!since && since <= end) || byFolder.register.length > 0,
      closings: closings.length,
      missingZ: closings.filter((e) => e.amount_cents > 0 && !e.files.length).length,
      file: byFolder.register.some((e) => registerOf(e)?.kind === 'file' && e.files.length > 0),
      missingDays,
    };
  }
  const bank = bankCheck(ym);
  return {
    ym,
    ...month,
    monthEnd: end,
    taxMode: settings.tax.mode,
    invoices: invoices.map(({ items: _items, ...inv }) => inv),
    entries: byFolder,
    subscriptions: subs,
    loans,
    totals: fig.totals,
    vat: fig.vat,
    checks: {
      drafts,
      missingFiles,
      missingSubs: subs.filter((s) => !s.entry_id || !s.has_file).length,
      bankStatement: byFolder.bank.some((e) => e.files.length > 0) || bank.lines > 0,
      bank,
      register,
      // a loan that came in should come with its contract (or at least the transfer)
      loanContracts: byFolder.loan.filter((e) => e.loan_kind === 'received' && !e.files.length).length,
    },
  };
}

/**
 * The month as a team member may see it: folders, invoices and figures of areas the owner did not open are left out
 * (empty lists, zero totals) and named in `hidden`, so the app can leave those parts off the page.
 */
function monthForMember(req, data) {
  const hidden = { folders: FOLDERS.filter((f) => !canFolder(req, f)), totals: !can(req, 'finance'), invoices: !can(req, 'invoices'), export: !can(req, 'export') };
  const entries = Object.fromEntries(FOLDERS.map((f) => [f, hidden.folders.includes(f) ? [] : data.entries[f]]));
  const zero = Object.fromEntries(Object.keys(data.totals).map((k) => [k, 0]));
  const receipts = can(req, 'receipts');
  return {
    ...data,
    entries,
    invoices: hidden.invoices ? [] : data.invoices,
    openInvoices: hidden.invoices ? [] : data.openInvoices,
    totals: hidden.totals ? zero : data.totals,
    vat: hidden.totals ? { out: [], in: [] } : data.vat,
    loans: can(req, 'finance') ? data.loans : [],
    subscriptions: receipts ? data.subscriptions : [],
    note: can(req, 'receipts') || can(req, 'export') ? data.note : '',
    checks: {
      drafts: hidden.invoices ? 0 : data.checks.drafts,
      missingFiles: ['purchase', 'subscription', 'other', 'income'].filter((f) => canFolder(req, f)).flatMap((f) => data.entries[f]).filter((e) => !e.files.length).length,
      missingSubs: receipts ? data.checks.missingSubs : 0,
      bankStatement: receipts ? data.checks.bankStatement : true,
      bank: can(req, 'finance') ? data.checks.bank : { lines: 0, missing: 0 },
      register: can(req, 'income') ? data.checks.register : null,
      loanContracts: can(req, 'finance') ? data.checks.loanContracts : 0,
    },
    hidden,
  };
}

router.get('/months/:ym', (req, res) => {
  const ym = assertYm(req.params.ym);
  const data = monthData(ym);
  const today = todayLocal();
  const open = db.prepare(`SELECT id, number, client_snapshot, issue_date, due_date, total_cents FROM invoices
    WHERE kind = 'invoice' AND status = 'issued' ORDER BY due_date`).all()
    .map((r) => ({ ...r, client: JSON.parse(r.client_snapshot || '{}'), client_snapshot: undefined, overdue: r.due_date && r.due_date < today }));
  const full = { ...data, openInvoices: open };
  res.json(isOwner(req) ? full : monthForMember(req, full));
});

router.post('/months/:ym/done', wrap((req, res) => {
  const ym = assertYm(req.params.ym);
  db.prepare("INSERT INTO months (ym, done_at) VALUES (?, CASE WHEN ? THEN datetime('now') END) ON CONFLICT(ym) DO UPDATE SET done_at = excluded.done_at")
    .run(ym, req.body.done ? 1 : 0);
  audit(req, req.body.done ? 'month_done' : 'month_reopen', 'month', null, ym);
  res.json({ ok: true });
}));

router.put('/months/:ym/note', wrap((req, res) => {
  const ym = assertYm(req.params.ym);
  const note = str(req.body.note, 4000);
  db.prepare('INSERT INTO months (ym, note) VALUES (?, ?) ON CONFLICT(ym) DO UPDATE SET note = excluded.note').run(ym, note);
  audit(req, 'month_note', 'month', null, ym);
  res.json({ ok: true, note });
}));

router.get('/loans', (_req, res) => res.json(loanOverview()));

router.get('/overview', (req, res) => {
  const year = /^\d{4}$/.test(String(req.query.year)) ? String(req.query.year) : todayLocal().slice(0, 4);
  const inc = db.prepare(`SELECT substr(issue_date,6,2) AS m, SUM(total_cents) AS s FROM invoices
    WHERE kind IN ('invoice','storno') AND status != 'draft' AND substr(issue_date,1,4) = ? GROUP BY m`).all(year);
  const ent = db.prepare(`SELECT substr(date,6,2) AS m, folder, SUM(amount_cents) AS s, COUNT(*) AS c FROM entries
    WHERE deleted_at IS NULL AND substr(date,1,4) = ? GROUP BY m, folder`).all(year);
  const months = db.prepare('SELECT * FROM months WHERE substr(ym,1,4) = ?').all(year);
  const out = [];
  // team members without the figures: which months have something (of their folders), never the sums
  const figures = can(req, 'finance');
  for (let i = 1; i <= 12; i++) {
    const m = String(i).padStart(2, '0');
    const income = !figures ? 0 : (inc.find((r) => r.m === m)?.s || 0) + (ent.find((r) => r.m === m && r.folder === 'income')?.s || 0);
    const expenses = !figures ? 0 : ent.filter((r) => r.m === m && ['purchase', 'subscription', 'other'].includes(r.folder)).reduce((s, r) => s + r.s, 0);
    const count = ent.filter((r) => r.m === m && canFolder(req, r.folder)).reduce((s, r) => s + r.c, 0);
    const mm = months.find((x) => x.ym === `${year}-${m}`);
    out.push({ ym: `${year}-${m}`, income_cents: income, expenses_cents: expenses, entries: count, done_at: mm?.done_at || null, exported_at: mm?.exported_at || null });
  }
  res.json(out);
});

// ───────────── Settings ─────────────
/** Settings as the app sees them: every language's texts filled in, and what it needs to know about the country. */
function settingsForApp(s) {
  const code = countryOf(s);
  const info = countryInfo(code);
  // texts the company did not write itself come in the standard version of their language
  const invoice = { ...s.invoice };
  const email = { ...s.email };
  for (const l of INVOICE_LANGS) {
    for (const k of ALL_TEXT_KEYS) invoice[`${k}${suffix(l)}`] = textFor(s.invoice, k, l);
    for (const k of ALL_MAIL_KEYS) email[`${k}${suffix(l)}`] = textFor(s.email, k, l);
  }
  const meta = {
    country: code, currency: currencyOf(s), rates: info.rates, langs: INVOICE_LANGS, countryLangs: info.langs,
    vatExample: info.vatExample, idLabel: info.idLabel || '', smallRef: info.smallRef || '', notRegistered: !!info.notRegistered,
    timezone: zoneOf(s), zones: zonesOf(code),
    countries: Object.fromEntries(Object.entries(COUNTRIES).map(([k, v]) => [k, {
      currency: v.currency, rates: v.rates, lang: mainLangOf(k), vatExample: v.vatExample, idLabel: v.idLabel || '', smallRef: v.smallRef || '', notRegistered: !!v.notRegistered,
      zones: zonesOf(k),
    }])),
    currencies: CURRENCIES,
  };
  return { ...s, invoice, email, meta };
}

router.get('/settings', (_req, res) => {
  const year = Number(todayLocal().slice(0, 4));
  const counters = {};
  for (const kind of ['invoice', 'quote', 'storno', 'order', 'delivery']) {
    const row = db.prepare('SELECT next FROM counters WHERE kind = ? AND year = ?').get(kind, year);
    counters[kind] = row ? row.next : 1;
  }
  res.json({ ...settingsForApp(getSettings()), counters, counterYear: year });
});

router.put('/settings', wrap((req, res) => {
  const b = req.body || {};
  const patch = {};
  if (b.company) {
    patch.company = {};
    for (const k of ['name', 'owner', 'street', 'zip', 'city', 'country', 'phone', 'email', 'website', 'vatId', 'taxNumber', 'bankName', 'accountHolder', 'iban', 'bic']) {
      if (b.company[k] !== undefined) patch.company[k] = str(b.company[k], 200);
    }
    if (patch.company.iban) {
      patch.company.iban = patch.company.iban.replace(/\s/g, '').toUpperCase();
      if (!validIban(patch.company.iban)) throw new HttpError(400, 'رقم الآيبان مو صحيح');
    }
    if (patch.company.bic) patch.company.bic = patch.company.bic.replace(/\s/g, '').toUpperCase();
    if (patch.company.vatId) {
      try {
        patch.company.vatId = cleanVatId(patch.company.vatId);
      } catch (e) {
        if (e.message === 'vat-de') throw new HttpError(400, 'رقم ضريبة القيمة المضافة الألماني لازم يكون DE وبعدها ٩ أرقام');
        throw new HttpError(400, `رقم ضريبة القيمة المضافة مو صحيح (مثلاً ${countryInfo(countryOf(getSettings())).vatExample})`);
      }
    }
  }
  if (b.region && typeof b.region === 'object') {
    patch.region = {};
    if (b.region.country !== undefined) {
      if (!COUNTRIES[b.region.country]) throw new HttpError(400, 'الدولة مو معروفة');
      patch.region.country = b.region.country;
    }
    if (b.region.currency !== undefined) {
      if (!CURRENCIES.includes(b.region.currency)) throw new HttpError(400, 'العملة مو معروفة');
      patch.region.currency = b.region.currency;
    }
    // The clock reminders ring by: one of the country's zones. With a new country a phone's zone from elsewhere
    // (or none) gives the new country's usual one.
    const before = countryOf(getSettings());
    const zones = zonesOf(patch.region.country ?? before);
    const moved = !!patch.region.country && patch.region.country !== before;
    if (b.region.timezone !== undefined && zones.includes(String(b.region.timezone))) patch.region.timezone = String(b.region.timezone);
    else if (moved) patch.region.timezone = zones[0];
    else if (b.region.timezone !== undefined) throw new HttpError(400, 'المنطقة الزمنية مو من دولة الشركة');
  }
  // after a change of country the default VAT rate has to be one of the new country's rates
  const nextRates = countryInfo(patch.region?.country ?? countryOf(getSettings())).rates;
  if (b.tax) {
    patch.tax = {};
    const before = getSettings().tax;
    if (['kleinunternehmer', 'standard'].includes(b.tax.mode)) patch.tax.mode = b.tax.mode;
    if (nextRates.includes(Number(b.tax.defaultRate))) patch.tax.defaultRate = Number(b.tax.defaultRate);
    if (b.tax.smallBusinessRef !== undefined) patch.tax.smallBusinessRef = str(b.tax.smallBusinessRef, 120);
    // From which day VAT is charged (and receipts' VAT is deductible). Regelbesteuerung always has a date:
    // without one, receipts from the Kleinunternehmer time would count as deductible. Default = 1st of this month.
    if (b.tax.standardSince !== undefined) patch.tax.standardSince = b.tax.standardSince ? assertDate(b.tax.standardSince, 'standardSince') : '';
    if (b.tax.startYear !== undefined) {
      const y = String(b.tax.startYear ?? '').trim();
      if (y && !(/^\d{4}$/.test(y) && Number(y) >= 1990 && Number(y) <= Number(todayLocal().slice(0, 4)) + 1)) throw new HttpError(400, 'سنة بداية الشغل مو صحيحة');
      patch.tax.startYear = y ? Number(y) : '';
    }
    const mode = patch.tax.mode ?? before.mode;
    const since = patch.tax.standardSince ?? before.standardSince;
    if (mode === 'standard' && !since) patch.tax.standardSince = todayLocal().slice(0, 8) + '01';
  }
  if (patch.region?.country && !nextRates.includes(Number(patch.tax?.defaultRate ?? getSettings().tax.defaultRate))) {
    patch.tax = { ...(patch.tax || {}), defaultRate: nextRates[0] };
  }
  if (b.email && typeof b.email === 'object') {
    patch.email = {};
    for (const k of EMAIL_TEMPLATE_KEYS) {
      if (b.email[k] === undefined) continue;
      const v = String(b.email[k]).replace(/\r\n?/g, '\n').slice(0, k.includes('Subject') ? 250 : 4000);
      // emptied → back to the standard text of that language
      patch.email[k] = v.trim() ? v : DEFAULT_SETTINGS.email[k] ?? '';
    }
  }
  if (b.datev && typeof b.datev === 'object') {
    const d = b.datev;
    patch.datev = {};
    if (d.skr !== undefined) {
      if (!['03', '04'].includes(String(d.skr))) throw new HttpError(400, 'دليل الحسابات لازم يكون SKR03 أو SKR04');
      patch.datev.skr = String(d.skr);
    }
    if (d.consultant !== undefined) {
      const v = String(d.consultant ?? '').replace(/\s/g, '');
      if (v && !/^\d{4,7}$/.test(v)) throw new HttpError(400, 'رقم المحاسب (Beraternummer) من ٤ لـ ٧ أرقام');
      patch.datev.consultant = v;
    }
    if (d.client !== undefined) {
      const v = String(d.client ?? '').replace(/\s/g, '');
      if (v && !/^\d{1,5}$/.test(v)) throw new HttpError(400, 'رقم الشركة عند المحاسب (Mandantennummer) لحد ٥ أرقام');
      patch.datev.client = v;
    }
    if (d.accounts && typeof d.accounts === 'object') {
      patch.datev.accounts = {};
      for (const k of EXPENSE_FOLDERS) {
        if (d.accounts[k] === undefined) continue;
        const v = String(d.accounts[k] ?? '').replace(/\s/g, '');
        if (v && !/^\d{4}$/.test(v)) throw new HttpError(400, 'رقم الحساب لازم يكون ٤ أرقام');
        patch.datev.accounts[k] = v;
      }
    }
  }
  if (b.register && typeof b.register === 'object') {
    const r = b.register;
    patch.register = {};
    if (r.enabled !== undefined) {
      patch.register.enabled = !!r.enabled;
      // closings are expected from the day the register is switched on
      if (r.enabled && !getSettings().register?.enabled) patch.register.since = todayLocal();
    }
    if (r.reminder !== undefined) patch.register.reminder = !!r.reminder;
    if (r.reminderAt !== undefined) {
      if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(String(r.reminderAt))) throw new HttpError(400, 'وقت التذكير مو صحيح');
      patch.register.reminderAt = String(r.reminderAt);
    }
    if (Array.isArray(r.days)) {
      const days = [...new Set(r.days.map(Number).filter((d) => Number.isInteger(d) && d >= 0 && d <= 6))].sort();
      if (!days.length) throw new HttpError(400, 'اختار يوم واحد عالأقل، أو طفّي التذكير');
      patch.register.days = days;
    }
  }
  if (b.invoice) {
    const i = b.invoice;
    patch.invoice = {};
    if (['modern', 'classic', 'minimal'].includes(i.template)) patch.invoice.template = i.template;
    if (/^#[0-9a-f]{6}$/i.test(i.accentColor || '')) patch.invoice.accentColor = i.accentColor;
    if (['inter', 'manrope', 'serif'].includes(i.font)) patch.invoice.font = i.font;
    if (['left', 'right', 'center'].includes(i.logoPosition)) patch.invoice.logoPosition = i.logoPosition;
    if (i.logoSize !== undefined) patch.invoice.logoSize = Math.max(60, Math.min(240, Number(i.logoSize) || 150));
    for (const k of ['showQr', 'showBank', 'deliveryPrices']) if (i[k] !== undefined) patch.invoice[k] = !!i[k];
    for (const k of ['paymentDays', 'quoteValidDays']) if (i[k] !== undefined) patch.invoice[k] = Math.max(0, Math.min(365, parseInt(i[k], 10) || 0));
    if (isInvoiceLang(i.defaultLanguage)) patch.invoice.defaultLanguage = i.defaultLanguage;
    for (const k of [...INVOICE_TEXT_KEYS, 'footerNote']) {
      if (i[k] !== undefined) patch.invoice[k] = str(i[k], 2000);
    }
  }
  if (b.numbering) {
    patch.numbering = {};
    for (const k of ['invoicePrefix', 'quotePrefix', 'stornoPrefix', 'orderPrefix', 'deliveryPrefix']) {
      if (b.numbering[k] !== undefined) {
        const v = str(b.numbering[k], 10).toUpperCase().replace(/[^A-Z0-9]/g, '');
        if (!v) throw new HttpError(400, 'البادئة لازم تكون حروف أو أرقام');
        patch.numbering[k] = v;
      }
    }
    if (b.numbering.digits !== undefined) patch.numbering.digits = Math.min(6, Math.max(3, parseInt(b.numbering.digits, 10) || 4));
  }
  if (Array.isArray(b.units)) patch.units = b.units.map((u) => str(u, 20)).filter(Boolean).slice(0, 20);
  if (b.dunning) {
    const dn = b.dunning;
    patch.dunning = {};
    if (Array.isArray(dn.fees)) patch.dunning.fees = [0, 1, 2].map((i) => Math.max(0, Math.min(10_000, Math.round(Number(dn.fees[i]) || 0))));
    for (const k of ['interest', 'flatFee']) if (dn[k] !== undefined) patch.dunning[k] = !!dn[k];
    if (dn.baseRate !== undefined) {
      const r = Number(String(dn.baseRate).replace(',', '.'));
      if (!Number.isFinite(r) || r < -10 || r > 20) throw new HttpError(400, 'سعر الفائدة الأساسي مو صحيح');
      patch.dunning.baseRate = Math.round(r * 100) / 100;
    }
    if (dn.deadlineDays !== undefined) patch.dunning.deadlineDays = Math.max(1, Math.min(60, parseInt(dn.deadlineDays, 10) || 10));
    if (dn.waitDays !== undefined) patch.dunning.waitDays = Math.max(1, Math.min(60, parseInt(dn.waitDays, 10) || 7));
  }
  const saved = saveSettings(patch);
  audit(req, 'update', 'settings', null, Object.keys(patch).join(','));
  if (patch.register || patch.region) scheduleRefresh(req.tenant.id); // the register reminder and the company's clock follow at once
  res.json(settingsForApp(saved));
}));

router.put('/settings/counter', wrap((req, res) => {
  const kind = ['invoice', 'quote', 'storno', 'order', 'delivery'].includes(req.body.kind) ? req.body.kind : null;
  const year = parseInt(req.body.year, 10);
  const next = parseInt(req.body.next, 10);
  if (!kind || !year || !next || next < 1) throw new HttpError(400, 'قيمة غير صحيحة');
  const current = db.prepare('SELECT next FROM counters WHERE kind = ? AND year = ?').get(kind, year)?.next || 1;
  const used = db.prepare("SELECT COUNT(*) AS c FROM invoices WHERE kind = ? AND number IS NOT NULL AND substr(issue_date,1,4) = ?").get(kind, String(year)).c;
  if (next < current && used > 0) throw new HttpError(400, `ما فيك ترجع الترقيم لورا. أصغر رقم مسموح: ${current}`);
  db.prepare('INSERT INTO counters (kind, year, next) VALUES (?,?,?) ON CONFLICT(kind, year) DO UPDATE SET next = excluded.next').run(kind, year, next);
  audit(req, 'counter', kind, null, { year, next });
  res.json({ ok: true });
}));

const logoUpload = multer({
  storage: multer.diskStorage({
    destination: (req, _file, cb) => cb(null, req.tenantCtx.entry.paths.filesDir),
    filename: (_req, _file, cb) => cb(null, `${Date.now()}_${crypto.randomBytes(8).toString('hex')}.logo`),
  }),
  limits: { fileSize: 5 * 1024 * 1024, files: 1 },
});
router.post('/settings/logo', logoUpload.single('logo'), wrap(async (req, res) => {
  try {
    if (!req.file) throw new HttpError(400, 'ما في ملف');
    const type = await fileTypeFromFile(req.file.path).catch(() => null);
    if (!type || !['image/png', 'image/jpeg'].includes(type.mime)) throw new HttpError(400, 'اللوغو لازم يكون PNG أو JPG');
    const ext = type.mime === 'image/png' ? 'png' : 'jpg';
    for (const e of ['png', 'jpg']) fs.rmSync(path.join(filesDir(), `logo.${e}`), { force: true });
    fs.renameSync(req.file.path, path.join(filesDir(), `logo.${ext}`));
    saveSettings({ invoice: { hasLogo: true } });
    audit(req, 'logo', 'settings', null);
    res.json({ ok: true });
  } finally {
    if (req.file && fs.existsSync(req.file.path)) fs.rmSync(req.file.path, { force: true });
  }
}));
router.delete('/settings/logo', wrap((req, res) => {
  for (const e of ['png', 'jpg']) fs.rmSync(path.join(filesDir(), `logo.${e}`), { force: true });
  saveSettings({ invoice: { hasLogo: false } });
  audit(req, 'logo_delete', 'settings', null);
  res.json({ ok: true });
}));
router.get('/settings/logo', (_req, res) => {
  for (const ext of ['png', 'jpg']) {
    const p = path.join(filesDir(), `logo.${ext}`);
    if (fs.existsSync(p)) {
      res.setHeader('Cache-Control', 'no-cache');
      return res.type(ext === 'png' ? 'image/png' : 'image/jpeg').sendFile(p);
    }
  }
  res.status(404).end();
});

// ───────────── Audit log ─────────────
router.get('/audit', (req, res) => {
  const limit = Math.min(500, parseInt(req.query.limit, 10) || 200);
  res.json(db.prepare('SELECT * FROM audit_log ORDER BY id DESC LIMIT ?').all(limit));
});
