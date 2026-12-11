// Runs in a worker thread (see restore.js): checking and preparing an uploaded database can take seconds for a big
// company, and must not stop the server for everybody else meanwhile.
import { parentPort, workerData } from 'node:worker_threads';
import Database from 'better-sqlite3';
import { migrate, isSafeStoredName } from './db.js';

class CheckError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

/** Every file name the database points to must be a plain name: no folders, no '..', no hidden files. */
function assertSafeNames(d) {
  const has = (t) => !!d.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(t);
  const lists = [
    d.prepare('SELECT stored_name AS n FROM files').all(),
    d.prepare('SELECT pdf_file AS n FROM invoices WHERE pdf_file IS NOT NULL').all(),
    has('documents') ? d.prepare('SELECT stored_name AS n FROM documents WHERE stored_name IS NOT NULL').all() : [],
  ];
  for (const rows of lists) {
    for (const r of rows) if (!isSafeStoredName(r.n)) throw new CheckError(400, 'النسخة فيها أسماء ملفات مو سليمة، ما فينا نسترجعها');
  }
}

function inspect(dbFile) {
  const d = new Database(dbFile, { readonly: true, fileMustExist: true });
  d.pragma('trusted_schema = OFF');
  try {
    const ok = d.pragma('integrity_check', { simple: true });
    if (ok !== 'ok') throw new CheckError(400, 'قاعدة البيانات بالنسخة خربانة');
    const has = (t) => !!d.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(t);
    for (const t of ['users', 'invoices', 'entries', 'files', 'clients', 'settings']) if (!has(t)) throw new CheckError(400, 'هاد الملف مو نسخة احتياطية من هالبرنامج');
    assertSafeNames(d);
    const c = (sql) => d.prepare(sql).get().c;
    return {
      entries: c('SELECT COUNT(*) AS c FROM entries WHERE deleted_at IS NULL'),
      invoices: c("SELECT COUNT(*) AS c FROM invoices WHERE status != 'draft'"),
      drafts: c("SELECT COUNT(*) AS c FROM invoices WHERE status = 'draft'"),
      clients: c('SELECT COUNT(*) AS c FROM clients'),
      fileRows: c('SELECT COUNT(*) AS c FROM files'),
      lastChange: d.prepare('SELECT MAX(x) AS m FROM (SELECT MAX(updated_at) AS x FROM entries UNION ALL SELECT MAX(updated_at) FROM invoices UNION ALL SELECT MAX(at) FROM audit_log)').get().m,
      storedNames: d.prepare('SELECT stored_name FROM files').all().map((r) => r.stored_name),
    };
  } finally {
    d.close();
  }
}

/** Newest schema; this server's users, sessions and e-mail access are kept (nobody is logged out). */
function prepare(dbFile, currentDb) {
  const d = new Database(dbFile);
  d.pragma('trusted_schema = OFF');
  try {
    // The app itself uses no triggers or views: any in a backup were put there by hand, so they go
    for (const r of d.prepare("SELECT type, name FROM sqlite_master WHERE type IN ('trigger', 'view')").all()) {
      d.exec(`DROP ${r.type === 'view' ? 'VIEW' : 'TRIGGER'} IF EXISTS "${String(r.name).replace(/"/g, '""')}"`);
    }
    migrate(d);
    assertSafeNames(d);
    d.prepare('ATTACH DATABASE ? AS cur').run(currentDb);
    d.transaction(() => {
      d.exec(`DELETE FROM main.sessions; DELETE FROM main.users;
        INSERT INTO main.users (id, name, email, password_hash, created_at) SELECT id, name, email, password_hash, created_at FROM cur.users;
        INSERT INTO main.sessions (id, user_id, created_at, expires_at, user_agent) SELECT id, user_id, created_at, expires_at, user_agent FROM cur.sessions;
        DELETE FROM main.settings WHERE key = 'mail';
        INSERT INTO main.settings (key, value) SELECT key, value FROM cur.settings WHERE key = 'mail';`);
    })();
    d.exec('DETACH DATABASE cur');
    d.pragma('wal_checkpoint(TRUNCATE)');
    d.pragma('journal_mode = DELETE');
    return true;
  } finally {
    d.close();
  }
}

try {
  const out = workerData.task === 'inspect' ? inspect(workerData.dbFile) : prepare(workerData.dbFile, workerData.currentDb);
  parentPort.postMessage({ ok: true, out });
} catch (e) {
  parentPort.postMessage({ ok: false, status: e.status || 500, message: e.status ? e.message : String(e?.message || e) });
}
