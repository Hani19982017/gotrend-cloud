// Smart archive: upload a contract, bill or letter (photo or PDF), the AI reads it, files it under its kind and the
// deadlines (cancel by, pay by, contract end) go into the reminders and the phone alarms automatically.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { Router } from 'express';
import multer from 'multer';
import { fileTypeFromFile } from 'file-type';
import { db, filesDir, storedPath } from './db.js';
import { compressStoredImage } from './compress.js';
import { aiEnabled, analyzeFile, fileBlock, withAiDoc } from './ai.js';
import { scheduleRefresh } from './reminders.js';
import { HttpError, wrap, str, toCents, assertDate, intOrNull, audit, sendStoredFile } from './util.js';

export const documentsRouter = Router();

const ALLOWED = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'application/pdf': 'pdf' };
const TYPES = ['contract', 'bill', 'letter', 'receipt', 'other'];
const STATUSES = ['active', 'paid', 'cancelled', 'ended'];

const upload = multer({
  storage: multer.diskStorage({
    destination: (req, _file, cb) => cb(null, req.tenantCtx.entry.paths.filesDir),
    filename: (_req, _file, cb) => cb(null, `doc_${Date.now()}_${crypto.randomBytes(8).toString('hex')}.upload`),
  }),
  limits: { fileSize: 25 * 1024 * 1024, files: 1 },
  defParamCharset: 'utf8',
});

const LIST_COLS = `id, doc_type, category, title, counterparty, reference, start_date, end_date, notice_days, cancel_by, auto_renews,
  amount_cents, billing_interval, payment_due, status, ai_status, original_name, mime, size, created_at, updated_at`;

function getDoc(id) {
  const d = db.prepare('SELECT * FROM documents WHERE id = ? AND deleted_at IS NULL').get(Number(id));
  if (!d) throw new HttpError(404, 'المستند مو موجود');
  let ai = null;
  try { ai = d.ai_json ? JSON.parse(d.ai_json) : null; } catch { /* ignore */ }
  const { ai_json: _omit, stored_name: _s, ...rest } = d;
  return { ...rest, hasFile: !!d.stored_name, summary_ar: ai?.summary_ar || '', summary_de: ai?.summary_de || '', summary_en: ai?.summary_en || '', important_dates: ai?.important_dates || [] };
}

function applyAnalysis(id, a) {
  db.prepare(`UPDATE documents SET doc_type=@doc_type, category=@category, title=@title, counterparty=@counterparty, reference=@reference,
    start_date=@start_date, end_date=@end_date, notice_days=@notice_days, cancel_by=@cancel_by, auto_renews=@auto_renews,
    amount_cents=@amount_cents, billing_interval=@billing_interval, payment_due=@payment_due, summary=@summary,
    ai_status='done', ai_json=@ai_json, updated_at=datetime('now') WHERE id=@id`)
    .run({ ...a, summary: a.summary_ar, ai_json: JSON.stringify(a), id });
}

async function runAnalysis(req, id) {
  const d = db.prepare('SELECT stored_name, mime FROM documents WHERE id = ?').get(id);
  try {
    const block = await fileBlock(d.stored_name, d.mime);
    const a = await withAiDoc(req, 'document', id, () => analyzeFile(block, req));
    applyAnalysis(id, a);
    audit(req, 'ai_analyze', 'document', id, { type: a.doc_type, cancel_by: a.cancel_by, payment_due: a.payment_due });
    return null;
  } catch (e) {
    db.prepare("UPDATE documents SET ai_status = 'failed', updated_at = datetime('now') WHERE id = ?").run(id);
    return e.message || 'AI error';
  }
}

documentsRouter.get('/documents', (req, res) => {
  const type = TYPES.includes(req.query.type) ? req.query.type : null;
  const rows = db.prepare(`SELECT ${LIST_COLS} FROM documents WHERE deleted_at IS NULL ${type ? 'AND doc_type = ?' : ''}
    ORDER BY COALESCE(cancel_by, payment_due, end_date, '9999') , created_at DESC LIMIT 1000`).all(...(type ? [type] : []));
  res.json(rows);
});

documentsRouter.get('/documents/:id', (req, res) => res.json(getDoc(req.params.id)));

/** Upload (one photo or PDF). With analyze=1 the AI reads it right away (takes ~5–20 seconds). */
documentsRouter.post('/documents', upload.single('file'), wrap(async (req, res) => {
  const tmp = req.file?.path;
  try {
    if (!req.file) throw new HttpError(400, 'ما في ملف');
    const type = await fileTypeFromFile(tmp).catch(() => null);
    if (!type || !ALLOWED[type.mime]) throw new HttpError(400, 'لازم يكون صورة (JPG / PNG) أو PDF');
    let mime = type.mime;
    let size = req.file.size;
    const c = await compressStoredImage(tmp, mime);
    if (c) { mime = 'image/jpeg'; size = c.size; }
    const stored = path.basename(tmp).replace(/\.upload$/, `.${mime === 'image/jpeg' ? 'jpg' : ALLOWED[mime]}`);
    fs.renameSync(tmp, path.join(filesDir(), stored));
    const info = db.prepare(`INSERT INTO documents (doc_type, title, original_name, stored_name, mime, size, ai_status, notes)
      VALUES (?,?,?,?,?,?,?,?)`).run(
      TYPES.includes(req.body.doc_type) ? req.body.doc_type : 'other',
      str(req.body.title, 150) || str(req.file.originalname, 150).replace(/\.[a-z0-9]+$/i, ''),
      str(req.file.originalname, 200) || stored, stored, mime, size,
      req.body.analyze === '1' && aiEnabled() ? 'pending' : 'none',
      str(req.body.notes, 2000),
    );
    const id = Number(info.lastInsertRowid);
    audit(req, 'create', 'document', id, req.file.originalname);
    let aiError = null;
    if (req.body.analyze === '1' && aiEnabled()) aiError = await runAnalysis(req, id);
    scheduleRefresh(req.tenant.id);
    res.json({ document: getDoc(id), aiError });
  } finally {
    if (tmp && fs.existsSync(tmp)) fs.rmSync(tmp, { force: true });
  }
}));

documentsRouter.post('/documents/:id/analyze', wrap(async (req, res) => {
  const d = getDoc(req.params.id);
  if (!d.hasFile) throw new HttpError(400, 'ما في ملف للمستند');
  db.prepare("UPDATE documents SET ai_status = 'pending' WHERE id = ?").run(d.id);
  const aiError = await runAnalysis(req, d.id);
  scheduleRefresh(req.tenant.id);
  if (aiError) throw new HttpError(502, aiError);
  res.json(getDoc(d.id));
}));

documentsRouter.put('/documents/:id', wrap((req, res) => {
  const d = getDoc(req.params.id);
  const b = req.body || {};
  const date = (k) => (b[k] === undefined ? d[k] : b[k] ? assertDate(b[k], k) : null);
  const f = {
    id: d.id,
    doc_type: TYPES.includes(b.doc_type) ? b.doc_type : d.doc_type,
    category: b.category !== undefined ? str(b.category, 40) || 'other' : d.category,
    title: b.title !== undefined ? str(b.title, 150) : d.title,
    counterparty: b.counterparty !== undefined ? str(b.counterparty, 150) : d.counterparty,
    reference: b.reference !== undefined ? str(b.reference, 100) : d.reference,
    start_date: date('start_date'),
    end_date: date('end_date'),
    cancel_by: date('cancel_by'),
    payment_due: date('payment_due'),
    notice_days: b.notice_days !== undefined ? intOrNull(b.notice_days) : d.notice_days,
    auto_renews: b.auto_renews !== undefined ? (b.auto_renews === null ? null : b.auto_renews ? 1 : 0) : d.auto_renews,
    amount_cents: b.amount !== undefined ? (b.amount === '' || b.amount === null ? null : Math.abs(toCents(b.amount))) : d.amount_cents,
    billing_interval: ['monthly', 'quarterly', 'yearly', 'once'].includes(b.billing_interval) ? b.billing_interval : b.billing_interval === null ? null : d.billing_interval,
    status: STATUSES.includes(b.status) ? b.status : d.status,
    notes: b.notes !== undefined ? str(b.notes, 2000) : d.notes,
  };
  db.prepare(`UPDATE documents SET doc_type=@doc_type, category=@category, title=@title, counterparty=@counterparty, reference=@reference,
    start_date=@start_date, end_date=@end_date, cancel_by=@cancel_by, payment_due=@payment_due, notice_days=@notice_days,
    auto_renews=@auto_renews, amount_cents=@amount_cents, billing_interval=@billing_interval, status=@status, notes=@notes,
    updated_at=datetime('now') WHERE id=@id`).run(f);
  audit(req, 'update', 'document', d.id);
  scheduleRefresh(req.tenant.id);
  res.json(getDoc(d.id));
}));

documentsRouter.delete('/documents/:id', wrap((req, res) => {
  const d = getDoc(req.params.id);
  db.prepare("UPDATE documents SET deleted_at = datetime('now') WHERE id = ?").run(d.id);
  audit(req, 'trash', 'document', d.id, d.title);
  scheduleRefresh(req.tenant.id);
  res.json({ ok: true });
}));

documentsRouter.get('/documents/:id/file', wrap((req, res) => {
  const d = db.prepare('SELECT stored_name, mime, original_name FROM documents WHERE id = ? AND deleted_at IS NULL').get(Number(req.params.id));
  if (!d?.stored_name) throw new HttpError(404, 'الملف مو موجود');
  sendStoredFile(res, storedPath(filesDir(), d.stored_name), { mime: d.mime, name: d.original_name || 'dokument', download: !!req.query.download });
}));
