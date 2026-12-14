// Restore a full backup ZIP (the file from Settings → Backup): upload in pieces, check it, then put it back.
// Safety: before anything changes, the current database is copied to backups/. Files are only added, never deleted.
// Users, sessions and the e-mail access of this server are kept, so nobody is logged out and no password changes.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { Worker } from 'node:worker_threads';
import express, { Router } from 'express';
import yauzl from 'yauzl';
import { db, reopenDb, dbPath, filesDir, invoicesDir, backupsDir, currentTenantId, TMP_DIR, isSafeStoredName } from './db.js';
import { HttpError, wrap, audit } from './util.js';
import { pdb } from './platform.js';
import { dirSize } from './jobs.js';
import { heavy } from './queue.js';

export const restoreRouter = Router();

// Restoring replaces the company's data: only the owner may do it.
restoreRouter.use('/backup/restore', (req, _res, next) => next(req.user?.role === 'owner' ? undefined : new HttpError(403, 'بس صاحب الحساب فيه يسترجع نسخة')));

// On the data disk (not /tmp, which is small on most hosts). Uploads of an earlier run are useless: start empty.
const TMP = path.join(TMP_DIR, 'restore');
fs.rmSync(TMP, { recursive: true, force: true });
fs.mkdirSync(TMP, { recursive: true });
const MB = 1024 * 1024;
const GB = 1024 * MB;
const MAX_BYTES = 2 * GB; // one backup ZIP
const MAX_PENDING = Number(process.env.RESTORE_TMP_MAX_GB || 8) * GB; // all uploads waiting on the server together, unpacked included
// An accounting database without its files stays small (a few MB, even after years). Bigger ones are refused, so a
// free account cannot fill the disk with a padded database (and its 14 daily copies).
const MAX_DB_BYTES = Number(process.env.RESTORE_MAX_DB_MB || 150) * MB;
const MAX_FILE_BYTES = 60 * MB; // one receipt or invoice inside the ZIP, unpacked
const MAX_FILES_TOTAL = Number(process.env.RESTORE_MAX_FILES_GB || 3) * GB; // all files of one restore, unpacked
const uploads = new Map(); // id → { dir, file, size, dbSize, parts, at, tenant, checked }

/** Removes an upload with everything unpacked from it (its own folder: ZIP, database, -wal/-shm, upgrade copies). */
function dropUpload(id) {
  const u = uploads.get(id);
  if (!u) return;
  fs.rmSync(u.dir, { recursive: true, force: true });
  uploads.delete(id);
}

/** Checks or prepares an uploaded database in a worker thread (see restore-check.js). */
function runCheck(data) {
  return new Promise((resolve, reject) => {
    const w = new Worker(new URL('./restore-check.js', import.meta.url), { workerData: data });
    let answered = false;
    w.once('message', (m) => {
      answered = true;
      if (m.ok) resolve(m.out);
      else reject(m.status && m.status < 500 ? new HttpError(m.status, m.message) : new Error(m.message));
    });
    w.once('error', (e) => { answered = true; reject(e); });
    w.once('exit', (code) => { if (!answered) reject(new Error(`restore check stopped (${code})`)); });
  });
}
/** Companies that are restoring right now (their requests wait until it is done). */
export const maintenance = { tenants: new Set(), isOn: (id) => maintenance.tenants.has(Number(id)) };

function cleanupOld() {
  const now = Date.now();
  for (const [id, u] of uploads) if (now - u.at > 3 * 3600 * 1000) dropUpload(id);
}

const validId = (id) => typeof id === 'string' && /^[a-f0-9-]{16,64}$/i.test(id);

restoreRouter.post('/backup/restore/upload', express.raw({ type: () => true, limit: '12mb' }), wrap((req, res) => {
  cleanupOld();
  const id = String(req.query.id || '');
  const part = Number(req.query.part);
  if (!validId(id) || !Number.isInteger(part) || part < 0) throw new HttpError(400, 'طلب غير صحيح');
  let u = uploads.get(id);
  if (part === 0) {
    if (u && u.tenant !== currentTenantId()) throw new HttpError(400, 'طلب غير صحيح');
    // one upload per company at a time: a new one replaces the old one
    for (const [k, v] of uploads) if (v.tenant === currentTenantId()) dropUpload(k);
    const dir = path.join(TMP, id);
    fs.mkdirSync(dir, { recursive: true });
    u = { dir, file: path.join(dir, 'backup.zip'), size: 0, dbSize: 0, parts: 0, at: Date.now(), tenant: currentTenantId() };
    fs.writeFileSync(u.file, Buffer.alloc(0));
    uploads.set(id, u);
  }
  if (!u || u.parts !== part || u.tenant !== currentTenantId()) throw new HttpError(400, 'الرفع انقطع، جرّب مرة تانية');
  const chunk = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
  if (u.size + chunk.length > MAX_BYTES) {
    dropUpload(id);
    throw new HttpError(413, 'الملف كبير كتير');
  }
  let pending = 0;
  for (const v of uploads.values()) pending += v.size + v.dbSize;
  if (pending + chunk.length > MAX_PENDING) throw new HttpError(503, 'الخادم مشغول باسترجاعات تانية، جرّب بعد شوي');
  fs.appendFileSync(u.file, chunk);
  u.size += chunk.length;
  u.parts += 1;
  u.at = Date.now();
  res.json({ ok: true, size: u.size });
}));

function openZip(file) {
  return new Promise((resolve, reject) => {
    yauzl.open(file, { lazyEntries: true, autoClose: false, strictFileNames: false }, (err, zip) => (err ? reject(err) : resolve(zip)));
  });
}

/** Walks the ZIP; `onEntry(entry, rel, kind)` may return a write target path (string) to extract the entry there. */
async function walkZip(file, onEntry) {
  const zip = await openZip(file);
  try {
    await new Promise((resolve, reject) => {
      zip.on('error', reject);
      zip.on('end', resolve);
      zip.on('entry', async (entry) => {
        try {
          const name = entry.fileName.replace(/\\/g, '/');
          const parts = name.split('/').filter(Boolean);
          // Expected layout: <Root>/nivo.db (gotrend.db in copies from before the rename), <Root>/files/<name>,
          // <Root>/invoices/<name>; the root folder is optional
          const rel = parts.length && /^(NIVO|GoTrend)_Sicherung/i.test(parts[0]) ? parts.slice(1) : parts;
          let kind = null;
          if (rel.length === 1 && (rel[0] === 'nivo.db' || rel[0] === 'gotrend.db')) kind = 'db';
          else if (rel.length === 2 && rel[0] === 'files') kind = 'file';
          else if (rel.length === 2 && rel[0] === 'invoices') kind = 'invoice';
          const target = !/\/$/.test(name) && kind ? await onEntry(entry, rel, kind) : null;
          if (!target) return zip.readEntry();
          // yauzl checks that the real size matches this header value, so a small ZIP cannot unpack into a huge file
          if (entry.uncompressedSize > (kind === 'db' ? MAX_DB_BYTES : MAX_FILE_BYTES)) throw new HttpError(400, 'ملف جوّا النسخة كبير كتير');
          zip.openReadStream(entry, (err, stream) => {
            if (err) return reject(err);
            const out = fs.createWriteStream(target);
            stream.on('error', reject);
            out.on('error', reject);
            out.on('finish', () => zip.readEntry());
            stream.pipe(out);
          });
        } catch (e) {
          reject(e);
        }
      });
      zip.readEntry();
    });
  } finally {
    zip.close();
  }
}

function currentCounts() {
  const c = (sql) => db.prepare(sql).get().c;
  return {
    entries: c('SELECT COUNT(*) AS c FROM entries WHERE deleted_at IS NULL'),
    invoices: c("SELECT COUNT(*) AS c FROM invoices WHERE status != 'draft'"),
    clients: c('SELECT COUNT(*) AS c FROM clients'),
    fileRows: c('SELECT COUNT(*) AS c FROM files'),
  };
}

restoreRouter.post('/backup/restore/inspect', heavy(), wrap(async (req, res) => {
  const id = String(req.body?.id || '');
  const u = uploads.get(id);
  if (!u || u.tenant !== currentTenantId()) throw new HttpError(400, 'ارفع الملف أول');
  const dbFile = path.join(u.dir, 'gotrend.db');
  for (const f of [dbFile, `${dbFile}-wal`, `${dbFile}-shm`]) fs.rmSync(f, { force: true });
  u.checked = false;
  const zipNames = { file: new Set(), invoice: new Set() };
  let s;
  try {
    try {
      await walkZip(u.file, (entry, rel, kind) => {
        if (kind === 'db') return dbFile;
        zipNames[kind].add(rel[1]);
        return null;
      });
    } catch (e) {
      throw e instanceof HttpError ? e : new HttpError(400, 'هاد الملف مو ملف ZIP صحيح');
    }
    if (!fs.existsSync(dbFile)) throw new HttpError(400, 'ما لقيت قاعدة البيانات جوّا الملف');
    u.dbSize = fs.statSync(dbFile).size;
    s = await runCheck({ task: 'inspect', dbFile });
  } catch (e) {
    // nothing of a refused backup stays on the disk
    dropUpload(id);
    throw e instanceof HttpError ? e : new HttpError(400, 'هاد الملف مو نسخة احتياطية صحيحة');
  }
  const missing = s.storedNames.filter((n) => !zipNames.file.has(n)).length;
  u.checked = true;
  res.json({
    ok: true, size: u.size,
    backup: { entries: s.entries, invoices: s.invoices, drafts: s.drafts, clients: s.clients, files: zipNames.file.size, missingFiles: missing, lastChange: s.lastChange },
    current: currentCounts(),
  });
}));

restoreRouter.post('/backup/restore/apply', heavy(), wrap(async (req, res) => {
  const id = String(req.body?.id || '');
  const u = uploads.get(id);
  if (!u || !u.checked || u.tenant !== currentTenantId()) throw new HttpError(400, 'افحص الملف أول');
  if (req.body?.confirm !== 'restore') throw new HttpError(400, 'لازم تأكد الاسترجاع');
  const dbFile = path.join(u.dir, 'gotrend.db');
  if (!fs.existsSync(dbFile)) throw new HttpError(400, 'افحص الملف أول');
  const tenantId = currentTenantId();
  if (maintenance.isOn(tenantId)) throw new HttpError(409, 'في استرجاع شغال هلق');
  maintenance.tenants.add(tenantId);
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const safety = path.join(backupsDir(), `sicherheit_vor_wiederherstellung_${stamp}.db`);
  try {
    // 1. Safety copy of the current database
    await db.backup(safety);

    // 2. Prepare the restored database (worker thread): newest schema, safe file names, keep this server's
    //    users, sessions and e-mail access
    await runCheck({ task: 'prepare', dbFile, currentDb: dbPath() });

    // 3. Files: add what is missing (same name + same size = already there)
    let added = 0;
    let total = 0;
    await walkZip(u.file, (entry, rel, kind) => {
      if (kind === 'db') return null;
      const name = rel[1];
      if (!isSafeStoredName(name) || entry.uncompressedSize > MAX_FILE_BYTES) return null;
      const dir = kind === 'file' ? filesDir() : invoicesDir();
      const target = path.join(dir, name);
      if (fs.existsSync(target) && fs.statSync(target).size === entry.uncompressedSize) return null;
      total += entry.uncompressedSize;
      if (total > MAX_FILES_TOTAL) throw new HttpError(400, 'الملفات بالنسخة كبيرة كتير');
      added++;
      return target;
    });

    // 4. Copy next to the live database (slow part, while everything keeps running), then swap in one step
    const target = dbPath();
    const staged = `${target}.restore`;
    try {
      await fs.promises.copyFile(dbFile, staged);
      reopenDb(() => fs.renameSync(staged, target));
    } finally {
      fs.rmSync(staged, { force: true });
    }
    audit(req, 'backup_restore', 'system', null, { safety: path.basename(safety), filesAdded: added, size: u.size });
    dropUpload(id);
    // the storage limit sees the restored data right away (not only after tonight's count)
    pdb.prepare('UPDATE tenants SET storage_bytes = ? WHERE id = ?').run(dirSize(path.dirname(dbPath())), tenantId);
    res.json({ ok: true, filesAdded: added, safety: path.basename(safety), current: currentCounts() });
  } finally {
    maintenance.tenants.delete(tenantId);
  }
}));

/** Daily server backups (database only) — listed so the owner sees they exist. */
restoreRouter.get('/backup/list', (_req, res) => {
  const dir = backupsDir();
  const list = fs.readdirSync(dir).filter((f) => f.endsWith('.db'))
    .map((f) => ({ name: f, size: fs.statSync(path.join(dir, f)).size, at: fs.statSync(path.join(dir, f)).mtime.toISOString() }))
    .sort((a, b) => b.at.localeCompare(a.at));
  res.json(list);
});

export const newUploadId = () => crypto.randomUUID();
