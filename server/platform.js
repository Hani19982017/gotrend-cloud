// The platform database: customer companies (tenants), their users and sessions, the subscription state from Stripe,
// push subscriptions, AI usage and the notification schedule. It never holds accounting data — that stays in each
// company's own database (see db.js).
import Database from 'better-sqlite3';
import path from 'node:path';
import fs from 'node:fs';
import { DATA_DIR, runInTenant, tenantPaths, setOpenGate } from './db.js';
import { planOf, featuresOf, maxUsers, workerLimit, plansEnabled } from './plans.js';

export const TRIAL_DAYS = Number(process.env.TRIAL_DAYS || 14);
/** Days a failed payment keeps access open while Stripe retries the charge. */
export const PAST_DUE_GRACE_DAYS = Number(process.env.PAST_DUE_GRACE_DAYS || 10);

const SCHEMA = `
CREATE TABLE IF NOT EXISTS tenants (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active',
  trial_ends_at TEXT NOT NULL,
  sub_status TEXT NOT NULL DEFAULT 'none',
  stripe_customer_id TEXT UNIQUE,
  stripe_subscription_id TEXT,
  current_period_end TEXT,
  cancel_at_period_end INTEGER NOT NULL DEFAULT 0,
  past_due_since TEXT,
  last_active_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  archived_at TEXT,
  archive_file TEXT,
  storage_bytes INTEGER NOT NULL DEFAULT 0,
  digest_email INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  deleted_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_tenants_status ON tenants(status);
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tenant_id INTEGER NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'member',
  is_admin INTEGER NOT NULL DEFAULT 0,
  lang TEXT NOT NULL DEFAULT 'ar',
  email_verified_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  last_login_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_users_tenant ON users(tenant_id);
CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  expires_at TEXT NOT NULL,
  user_agent TEXT
);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
CREATE TABLE IF NOT EXISTS password_resets (
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at TEXT NOT NULL,
  used_at TEXT
);
CREATE TABLE IF NOT EXISTS push_subscriptions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  tenant_id INTEGER NOT NULL,
  endpoint TEXT NOT NULL UNIQUE,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  session_id TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_push_tenant ON push_subscriptions(tenant_id);
CREATE TABLE IF NOT EXISTS ai_usage (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tenant_id INTEGER NOT NULL,
  user_id INTEGER,
  at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  ym TEXT NOT NULL,
  feature TEXT NOT NULL,
  model TEXT NOT NULL,
  input_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  cost_micro_usd INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_ai_usage_tenant ON ai_usage(tenant_id, ym);
-- What to notify and when (filled from each tenant's reminders, invoices and documents; see reminders.js)
CREATE TABLE IF NOT EXISTS schedule (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tenant_id INTEGER NOT NULL,
  key TEXT NOT NULL,
  notify_at TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '',
  url TEXT NOT NULL DEFAULT '/reminders',
  sent_at TEXT,
  UNIQUE (tenant_id, key)
);
CREATE INDEX IF NOT EXISTS idx_schedule_due ON schedule(sent_at, notify_at);
CREATE TABLE IF NOT EXISTS stripe_events (
  id TEXT PRIMARY KEY,
  type TEXT NOT NULL,
  received_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE TABLE IF NOT EXISTS kv (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
-- The link in the "confirm your e-mail" message (sign-up, changed address). One open link per user.
CREATE TABLE IF NOT EXISTS email_verifications (
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  email TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_email_verifications_user ON email_verifications(user_id);
-- Between the password and the code of the authenticator app (two-step login): valid for a few minutes, few tries.
CREATE TABLE IF NOT EXISTS login_tickets (
  id TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0
);
-- Errors of the server (for the people who run it, see monitor.js). The same error counts up instead of filling the table.
CREATE TABLE IF NOT EXISTS error_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  fingerprint TEXT NOT NULL UNIQUE,
  kind TEXT NOT NULL DEFAULT 'request',
  status INTEGER,
  method TEXT,
  path TEXT,
  tenant_id INTEGER,
  user_id INTEGER,
  message TEXT NOT NULL,
  stack TEXT,
  count INTEGER NOT NULL DEFAULT 1,
  first_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  last_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  mailed_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_error_log_last ON error_log(last_at);
-- The company's accountant (tax advisor): one login that may open several client companies, read only.
-- users.tenant_id of an accountant is the company they have open right now; this table says which ones they may open.
CREATE TABLE IF NOT EXISTS accountant_access (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  tenant_id INTEGER NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  invited_by INTEGER,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (user_id, tenant_id)
);
CREATE INDEX IF NOT EXISTS idx_accountant_access_tenant ON accountant_access(tenant_id);
-- "Sign in with Microsoft" for a company's mailbox: the state of a login that is under way (ten minutes).
CREATE TABLE IF NOT EXISTS oauth_states (
  state TEXT PRIMARY KEY,
  tenant_id INTEGER NOT NULL,
  user_id INTEGER NOT NULL,
  verifier TEXT NOT NULL,
  expires_at TEXT NOT NULL
);
`;

function open() {
  const file = process.env.PLATFORM_DB || path.join(DATA_DIR, 'platform.db');
  const d = new Database(file);
  d.pragma('journal_mode = WAL');
  d.pragma('foreign_keys = ON');
  d.pragma('busy_timeout = 5000');
  d.exec(SCHEMA);
  // Columns added after the first release
  const has = (table, col) => d.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === col);
  if (!has('users', 'email_verified_at')) d.exec('ALTER TABLE users ADD COLUMN email_verified_at TEXT');
  if (!has('push_subscriptions', 'session_id')) d.exec('ALTER TABLE push_subscriptions ADD COLUMN session_id TEXT');
  const add = (table, col, def) => { if (!has(table, col)) d.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${def}`); };
  // Team members: what the owner lets each one see (JSON list; NULL = everything, as before this existed)
  add('users', 'permissions', 'TEXT');
  // 1 = signed up while e-mail confirmation was on and has not opened the link yet (accounts from before: 0)
  add('users', 'verify_required', 'INTEGER NOT NULL DEFAULT 0');
  // Two-step login (authenticator app): the secret is stored encrypted, on from totp_enabled_at
  add('users', 'totp_secret', 'TEXT');
  add('users', 'totp_enabled_at', 'TEXT');
  add('users', 'totp_recovery', 'TEXT');
  add('users', 'totp_last_step', 'INTEGER');
  add('sessions', 'last_used_at', 'TEXT');
  // Data processing agreement (Art. 28 GDPR): when the company's owner accepted which version
  add('tenants', 'avv_accepted_at', 'TEXT');
  add('tenants', 'avv_version', 'TEXT');
  add('tenants', 'avv_accepted_by', 'TEXT');
  // The offer is for businesses only: when (and which version of the terms) the owner confirmed to act as one
  add('tenants', 'business_confirmed_at', 'TEXT');
  add('tenants', 'terms_version', 'TEXT');
  // The package bought at Stripe (start | business | team; NULL = from before packages: everything), how it is
  // paid (month | year) and the extra worker logins bought with it
  add('tenants', 'plan', 'TEXT');
  add('tenants', 'plan_interval', 'TEXT');
  add('tenants', 'worker_seats', 'INTEGER NOT NULL DEFAULT 0');
  // Workers (people who only clock in and out): they log in with a name instead of an e-mail address and belong to
  // one employee file of the company
  add('users', 'login', 'TEXT');
  add('users', 'employee_id', 'INTEGER');
  d.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_users_login ON users(login COLLATE NOCASE) WHERE login IS NOT NULL');
  d.exec('CREATE INDEX IF NOT EXISTS idx_push_session ON push_subscriptions(session_id)');
  return d;
}

export const pdb = open();

// Only active companies may be opened. One being archived, archived or deleted is never opened (or re-created)
// by a late request or a timer; see db.js.
const statusStmt = pdb.prepare('SELECT status FROM tenants WHERE id = ?');
setOpenGate((id) => statusStmt.get(id)?.status === 'active');

export const nowIso = () => new Date().toISOString();
const addDaysIso = (days, from = Date.now()) => new Date(from + days * 86400_000).toISOString();

export function kvGet(key) {
  const r = pdb.prepare('SELECT value FROM kv WHERE key = ?').get(key);
  return r ? JSON.parse(r.value) : null;
}
export function kvSet(key, value) {
  pdb.prepare('INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, JSON.stringify(value));
}

/** The companies an accountant may open (active, not deleted), by name. */
export function accountantCompanies(userId) {
  return pdb.prepare(`SELECT t.id, t.name FROM accountant_access a JOIN tenants t ON t.id = a.tenant_id
    WHERE a.user_id = ? AND t.deleted_at IS NULL AND t.status != 'deleted' ORDER BY t.name COLLATE NOCASE`).all(userId);
}

/**
 * Takes a company away from an accountant. When it was the one they had open, another of their companies opens;
 * an accountant without any company left is removed (with their logins). Runs inside the caller's transaction.
 */
export function removeAccountantAccess(userId, tenantId) {
  pdb.prepare('DELETE FROM accountant_access WHERE user_id = ? AND tenant_id = ?').run(userId, tenantId);
  pdb.prepare('DELETE FROM push_subscriptions WHERE user_id = ? AND tenant_id = ?').run(userId, tenantId);
  const user = pdb.prepare("SELECT id, tenant_id FROM users WHERE id = ? AND role = 'accountant'").get(userId);
  if (!user) return;
  const left = accountantCompanies(userId);
  if (!left.length) {
    pdb.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId);
    pdb.prepare('DELETE FROM users WHERE id = ?').run(userId);
  } else if (user.tenant_id === tenantId) {
    pdb.prepare('UPDATE users SET tenant_id = ? WHERE id = ?').run(left[0].id, userId);
  }
}

/** Before a company is deleted: its accountants keep their other companies (see removeAccountantAccess). */
export function detachAccountantsFrom(tenantId) {
  const ids = pdb.prepare('SELECT user_id FROM accountant_access WHERE tenant_id = ?').all(tenantId).map((r) => r.user_id);
  const stray = pdb.prepare("SELECT id FROM users WHERE tenant_id = ? AND role = 'accountant'").all(tenantId).map((r) => r.id);
  for (const id of new Set([...ids, ...stray])) removeAccountantAccess(id, tenantId);
}

export function getTenant(id) {
  return pdb.prepare('SELECT * FROM tenants WHERE id = ?').get(Number(id)) || null;
}

export function adminEmails() {
  return String(process.env.ADMIN_EMAILS || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
}

/**
 * Platform admin = the address is in ADMIN_EMAILS AND its owner proved it by opening a link sent to it (password
 * reset). Anyone can type any address when signing up or adding a team member, so the address alone is not enough.
 */
export function isPlatformAdmin(user) {
  return !!(user?.email_verified_at && adminEmails().includes(String(user.email || '').toLowerCase()));
}

/** Push subscriptions belong to a login: when the session ends (logout, password change), the device stops ringing. */
export function dropOrphanPush() {
  pdb.prepare('DELETE FROM push_subscriptions WHERE session_id IS NOT NULL AND session_id NOT IN (SELECT id FROM sessions)').run();
}

/**
 * Creates a company with its owner. The company's database is created right away and its settings are filled with
 * what the owner typed, so the first invoice already carries the right name.
 */
export function createTenant({ company, name, email, passwordHash, lang = 'ar', seed, legacy = false }) {
  const trialEnds = addDaysIso(TRIAL_DAYS);
  const create = pdb.transaction(() => {
    const t = pdb.prepare('INSERT INTO tenants (name, trial_ends_at) VALUES (?, ?)').run(company, trialEnds);
    const tenantId = Number(t.lastInsertRowid);
    const u = pdb.prepare('INSERT INTO users (tenant_id, name, email, password_hash, role, lang) VALUES (?,?,?,?,?,?)')
      .run(tenantId, name, email, passwordHash, 'owner', lang);
    return { tenantId, userId: Number(u.lastInsertRowid) };
  });
  const ids = create();
  try {
    const adopted = legacy ? adoptLegacyData(ids.tenantId) : false;
    runInTenant(ids.tenantId, () => seed?.({ ...ids, adopted }));
  } catch (e) {
    // Without its database the company cannot work: undo the sign-up completely.
    pdb.prepare('DELETE FROM tenants WHERE id = ?').run(ids.tenantId);
    fs.rmSync(tenantPaths(ids.tenantId).dir, { recursive: true, force: true });
    throw e;
  }
  return ids;
}

/** Remembers that someone used the company (at most once per 10 minutes, it is only used for archiving). */
export function touchTenant(id) {
  const t = pdb.prepare('SELECT last_active_at FROM tenants WHERE id = ?').get(id);
  if (!t) return;
  if (Date.now() - Date.parse(t.last_active_at || 0) < 10 * 60_000) return;
  pdb.prepare('UPDATE tenants SET last_active_at = ? WHERE id = ?').run(nowIso(), id);
}

/**
 * What the company may do right now:
 *  - 'trial'    : inside the free days, no subscription needed yet
 *  - 'active'   : paid subscription (or Stripe trial running)
 *  - 'grace'    : the last payment failed, Stripe is still retrying — everything works, a banner asks to fix it
 *  - 'locked'   : trial over and no working subscription — only billing, export and account deletion work
 */
export function accessOf(t, now = Date.now()) {
  if (!t) return { state: 'locked', reason: 'missing' };
  if (t.status === 'archived') return { state: 'locked', reason: 'archived' };
  const trialEnds = Date.parse(t.trial_ends_at);
  const daysLeft = Math.max(0, Math.ceil((trialEnds - now) / 86400_000));
  if (['active', 'trialing'].includes(t.sub_status)) return { state: 'active', daysLeft };
  if (t.sub_status === 'past_due') {
    const since = Date.parse(t.past_due_since || t.current_period_end || now);
    if (now - since < PAST_DUE_GRACE_DAYS * 86400_000) return { state: 'grace', daysLeft };
  }
  if (now < trialEnds) return { state: 'trial', daysLeft };
  return { state: 'locked', reason: t.sub_status === 'none' ? 'trial_over' : 'payment', daysLeft: 0 };
}

/** Version of the data processing agreement shown in the app (pages/Legal.tsx). A new version asks owners again. */
export const AVV_VERSION = process.env.AVV_VERSION || '2026-12-20';
/** The version of the terms a new customer accepts at sign-up (kept with the company). */
export const TERMS_VERSION = process.env.TERMS_VERSION || '2026-12-20';

export function tenantSummary(t) {
  const a = accessOf(t);
  return {
    avvAccepted: !!t.avv_accepted_at && t.avv_version === AVV_VERSION,
    id: t.id,
    name: t.name,
    access: a.state,
    reason: a.reason || null,
    trialEndsAt: t.trial_ends_at,
    trialDaysLeft: a.daysLeft ?? 0,
    subStatus: t.sub_status,
    currentPeriodEnd: t.current_period_end,
    cancelAtPeriodEnd: !!t.cancel_at_period_end,
    status: t.status,
    // the package: what counts now, which sections it opens, and its limits
    plans: plansEnabled(),
    plan: planOf(t),
    features: featuresOf(t),
    maxUsers: maxUsers(t),
    workerLimit: workerLimit(t),
  };
}

/** Logins of workers (clocking in and out only) a company has given out. */
export function workerCount(tenantId) {
  return pdb.prepare("SELECT COUNT(*) AS c FROM users WHERE tenant_id = ? AND role = 'worker'").get(tenantId).c;
}

/** Office people of a company: the owner and the team members (never accountants or workers). */
export const OFFICE_ROLES = "('owner','member')";

export function recordAiUsage({ tenantId, userId, feature, model, inputTokens, outputTokens, costMicroUsd }) {
  pdb.prepare(`INSERT INTO ai_usage (tenant_id, user_id, ym, feature, model, input_tokens, output_tokens, cost_micro_usd)
    VALUES (?,?,?,?,?,?,?,?)`).run(tenantId, userId ?? null, new Date().toISOString().slice(0, 7), feature, model,
    inputTokens || 0, outputTokens || 0, costMicroUsd || 0);
}

export function aiUsageThisMonth(tenantId) {
  const ym = new Date().toISOString().slice(0, 7);
  return pdb.prepare(`SELECT COUNT(*) AS requests, COALESCE(SUM(input_tokens),0) AS input, COALESCE(SUM(output_tokens),0) AS output,
    COALESCE(SUM(cost_micro_usd),0) AS cost FROM ai_usage WHERE tenant_id = ? AND ym = ?`).get(tenantId, ym);
}

export function aiRequestsToday(tenantId) {
  const since = new Date(Date.now() - 86400_000).toISOString();
  return pdb.prepare('SELECT COUNT(*) AS c FROM ai_usage WHERE tenant_id = ? AND at >= ?').get(tenantId, since).c;
}

export const legacyDataPresent = () => fs.existsSync(path.join(DATA_DIR, 'gotrend.db'));

/**
 * Upgrade in place from the single-company app: moves the old data folder (DATA_DIR/gotrend.db, files/, invoices/,
 * backups/) into a company. Only called for the company the server creates for LEGACY_IMPORT_EMAIL (auth.js).
 */
export function adoptLegacyData(tenantId) {
  if (!legacyDataPresent()) return false;
  const t = tenantPaths(tenantId);
  fs.mkdirSync(t.dir, { recursive: true });
  for (const name of ['gotrend.db', 'gotrend.db-wal', 'gotrend.db-shm', 'files', 'invoices', 'backups']) {
    const from = path.join(DATA_DIR, name);
    if (fs.existsSync(from)) fs.renameSync(from, path.join(t.dir, name));
  }
  console.log(`[platform] old single-company data moved into company ${tenantId}`);
  return true;
}
