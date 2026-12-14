// Suspicious activity, kept for the people who run the service (admin page → security):
// failed logins and wrong codes, accounts locked for a while, password changes and resets, members knocking on areas
// that are not theirs, non-admins on the admin pages. A wave of failed logins across the platform (someone trying
// passwords) is mailed to the admins. Kept 90 days.
import { pdb } from './platform.js';
import { alertAdmins } from './monitor.js';

pdb.exec(`
CREATE TABLE IF NOT EXISTS security_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  kind TEXT NOT NULL,
  email TEXT NOT NULL DEFAULT '',
  ip TEXT NOT NULL DEFAULT '',
  user_id INTEGER,
  tenant_id INTEGER,
  detail TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS security_events_kind_at ON security_events(kind, at);
CREATE INDEX IF NOT EXISTS security_events_email_at ON security_events(email, at);
`);

const since = (minutes) => new Date(Date.now() - minutes * 60_000).toISOString();

/** Login attempts per address before it is locked, and for how long. */
export const LOCK_AFTER = () => Math.max(3, Number(process.env.LOGIN_LOCK_AFTER || 8));
export const LOCK_MINUTES = () => Math.max(1, Number(process.env.LOGIN_LOCK_MINUTES || 15));
/** Failed logins on the whole platform within 10 minutes that count as an attack (admins get an e-mail). */
const WAVE = () => Math.max(10, Number(process.env.LOGIN_ALERT_THRESHOLD || 50));

let writes = 0;
export function logSecurity(kind, { email = '', ip = '', userId = null, tenantId = null, detail = '' } = {}) {
  try {
    pdb.prepare('INSERT INTO security_events (kind, email, ip, user_id, tenant_id, detail) VALUES (?,?,?,?,?,?)')
      .run(kind, String(email).toLowerCase().slice(0, 120), String(ip).slice(0, 64), userId, tenantId, String(detail).slice(0, 300));
    if (++writes % 200 === 0) pdb.prepare('DELETE FROM security_events WHERE at < ?').run(since(90 * 24 * 60));
    if (kind === 'login_failed' || kind === '2fa_failed') {
      const n = pdb.prepare("SELECT count(*) AS n FROM security_events WHERE kind IN ('login_failed','2fa_failed') AND at >= ?").get(since(10)).n;
      if (n >= WAVE()) alertAdmins('Viele fehlgeschlagene Anmeldungen', `In den letzten 10 Minuten: ${n} fehlgeschlagene Anmeldungen auf der Plattform.\nDetails: Admin-Seite → Sicherheit.`);
    }
  } catch (e) {
    console.error('[security] could not log', e?.message);
  }
}

/** Failed logins of one address in the lock window. */
export function failedLogins(email) {
  return pdb.prepare("SELECT count(*) AS n FROM security_events WHERE kind = 'login_failed' AND email = ? AND at >= ?").get(String(email).toLowerCase(), since(LOCK_MINUTES())).n;
}
/** A successful login starts the count from zero again. */
export function clearFailedLogins(email) {
  pdb.prepare("UPDATE security_events SET kind = 'login_failed_cleared' WHERE kind = 'login_failed' AND email = ? AND at >= ?").run(String(email).toLowerCase(), since(LOCK_MINUTES()));
}

export function securityOverview(limit = 100) {
  const day = since(24 * 60);
  const counts = Object.fromEntries(pdb.prepare('SELECT kind, count(*) AS n FROM security_events WHERE at >= ? GROUP BY kind').all(day).map((r) => [r.kind, r.n]));
  const events = pdb.prepare("SELECT id, at, kind, email, ip, tenant_id, detail FROM security_events WHERE kind != 'login_failed_cleared' ORDER BY id DESC LIMIT ?").all(Math.min(500, Math.max(1, limit)));
  const topIps = pdb.prepare("SELECT ip, count(*) AS n FROM security_events WHERE kind IN ('login_failed','2fa_failed') AND at >= ? GROUP BY ip ORDER BY n DESC LIMIT 5").all(day);
  return { counts, events, topIps };
}
