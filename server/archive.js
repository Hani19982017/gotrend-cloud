// Companies that nobody used for 3 months and that have no running subscription are archived, never deleted:
// their folder is packed into one ZIP under DATA_DIR/archive and removed from the live disk. When someone of that
// company logs in again (or an admin restores it), the ZIP is unpacked and everything is back as it was.
import fs from 'node:fs';
import path from 'node:path';
import yauzl from 'yauzl';
import { ZipArchive } from 'archiver';
import { ARCHIVE_DIR, TENANTS_DIR, tenantPaths, closeTenantDb } from './db.js';
import { pdb, getTenant, nowIso } from './platform.js';

export const ARCHIVE_AFTER_DAYS = Number(process.env.ARCHIVE_AFTER_DAYS || 90);

function zipFolder(dir, target) {
  return new Promise((resolve, reject) => {
    const out = fs.createWriteStream(target);
    const zip = new ZipArchive({ zlib: { level: 6 } });
    out.on('close', resolve);
    out.on('error', reject);
    zip.on('error', reject);
    zip.pipe(out);
    zip.directory(dir, false);
    zip.finalize();
  });
}

function unzipTo(file, dir) {
  return new Promise((resolve, reject) => {
    yauzl.open(file, { lazyEntries: true, autoClose: true }, (err, zip) => {
      if (err) return reject(err);
      zip.on('error', reject);
      zip.on('end', resolve);
      zip.on('entry', (entry) => {
        const name = entry.fileName.replace(/\\/g, '/');
        const target = path.resolve(dir, name);
        // Our own ZIP, still: nothing may land outside the company's folder
        if (!target.startsWith(path.resolve(dir) + path.sep)) return reject(new Error(`bad entry ${name}`));
        if (name.endsWith('/')) {
          fs.mkdirSync(target, { recursive: true });
          return zip.readEntry();
        }
        fs.mkdirSync(path.dirname(target), { recursive: true });
        zip.openReadStream(entry, (e2, stream) => {
          if (e2) return reject(e2);
          const out = fs.createWriteStream(target);
          stream.on('error', reject);
          out.on('error', reject);
          out.on('finish', () => zip.readEntry());
          stream.pipe(out);
        });
      });
      zip.readEntry();
    });
  });
}

const running = new Set();

/** Packs one company away. Returns false if it is in use right now (it is tried again on the next run). */
export async function archiveTenant(id) {
  if (running.has(id)) return false;
  // 'archiving' first: from now on requests of this company wait (503) instead of writing into a folder that goes away
  const claimed = pdb.prepare("UPDATE tenants SET status = 'archiving' WHERE id = ? AND status = 'active'").run(id).changes;
  if (!claimed) return false;
  running.add(id);
  let done = false;
  try {
    if (!closeTenantDb(id)) return false;
    const { dir } = tenantPaths(id);
    if (!fs.existsSync(dir)) return false;
    for (const ext of ['-wal', '-shm']) fs.rmSync(path.join(dir, `gotrend.db${ext}`), { force: true });
    const stamp = new Date().toISOString().slice(0, 10);
    const target = path.join(ARCHIVE_DIR, `company_${id}_${stamp}.zip`);
    await zipFolder(dir, target);
    if (!fs.existsSync(target) || fs.statSync(target).size < 100) throw new Error('archive is empty');
    pdb.prepare("UPDATE tenants SET status = 'archived', archived_at = ?, archive_file = ? WHERE id = ?").run(nowIso(), target, id);
    pdb.prepare('DELETE FROM schedule WHERE tenant_id = ?').run(id);
    fs.rmSync(dir, { recursive: true, force: true });
    done = true;
    console.log(`[archive] company ${id} archived → ${path.basename(target)}`);
    return true;
  } finally {
    if (!done) pdb.prepare("UPDATE tenants SET status = 'active' WHERE id = ? AND status = 'archiving'").run(id);
    running.delete(id);
  }
}

/** Unpacks an archived company back to the live disk. Safe to call twice at once (the second waits for nothing). */
export async function restoreTenant(id) {
  if (restoring.has(id)) return restoring.get(id);
  const t = getTenant(id);
  if (!t || t.status !== 'archived') return false;
  const job = unpack(id, t).finally(() => restoring.delete(id));
  restoring.set(id, job);
  return job;
}

const restoring = new Map();

async function unpack(id, t) {
  running.add(id);
  try {
    const { dir } = tenantPaths(id);
    const tmp = path.join(TENANTS_DIR, `.restore_${id}_${Date.now()}`);
    fs.mkdirSync(tmp, { recursive: true });
    try {
      await unzipTo(t.archive_file, tmp);
      if (!fs.existsSync(path.join(tmp, 'gotrend.db'))) throw new Error('archive has no database');
    } catch (e) {
      fs.rmSync(tmp, { recursive: true, force: true });
      throw e;
    }
    // No connection may point at the old (deleted) files, or new writes would land there and be lost
    if (!closeTenantDb(id)) {
      fs.rmSync(tmp, { recursive: true, force: true });
      throw new Error('company database still in use');
    }
    fs.rmSync(dir, { recursive: true, force: true });
    fs.renameSync(tmp, dir);
    pdb.prepare("UPDATE tenants SET status = 'active', archived_at = NULL, archive_file = NULL, last_active_at = ? WHERE id = ?").run(nowIso(), id);
    fs.rmSync(t.archive_file, { force: true });
    console.log(`[archive] company ${id} restored`);
    return true;
  } finally {
    running.delete(id);
  }
}

/** Companies to archive: no use for ARCHIVE_AFTER_DAYS and no subscription that is running or being retried. */
export function archiveCandidates(now = Date.now()) {
  const before = new Date(now - ARCHIVE_AFTER_DAYS * 86400_000).toISOString();
  return pdb.prepare(`SELECT id FROM tenants WHERE status = 'active' AND deleted_at IS NULL AND last_active_at < ?
    AND sub_status NOT IN ('active', 'trialing', 'past_due') AND trial_ends_at < ?`).all(before, new Date(now).toISOString()).map((r) => r.id);
}

export async function runArchiving() {
  let n = 0;
  for (const id of archiveCandidates()) {
    try {
      if (await archiveTenant(id)) n++;
    } catch (e) {
      console.error('[archive] failed for', id, e.message);
    }
  }
  return n;
}
