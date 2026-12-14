// Watching the server itself, for the people who run it (ADMIN_EMAILS):
//  - every server error is kept in the platform database (the same error counts up, it does not fill the table)
//  - a new error, or one that comes back after hours, goes out as an e-mail and as a push message to the admins' phones
//  - the disk is checked every day (a full disk stops every company at once)
//  - /api/health answers only when the database answers; /api/admin/health shows the details
// An outside uptime check (UptimeRobot, Better Stack …) on /api/health is still needed: a server that is down cannot
// send its own alarm. See docs/LAUNCH.md.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import { pdb, adminEmails, nowIso, kvGet, kvSet } from './platform.js';
import { DATA_DIR, openTenantCount } from './db.js';
import { sendPlatformMail, APP_NAME, APP_URL, isPushEndpoint, vapidKeys } from './notify.js';
import { sendNotification } from 'web-push';
import { heavyState } from './queue.js';

const STARTED = Date.now();
const KEEP = 500; // different errors kept
const REMAIL_AFTER_MS = 6 * 3600_000; // the same error mails again after 6 hours at the earliest
const MAIL_GAP_MS = 5 * 60_000; // never more than one alarm e-mail in 5 minutes

/** ids and numbers out of a path, so /invoices/12 and /invoices/13 are the same place */
const shapeOf = (p) => String(p || '').split('?')[0].replace(/\/\d+(?=\/|$)/g, '/:id').replace(/\/\d{4}-\d{2}(?=\/|$)/g, '/:ym').slice(0, 200);

function fingerprintOf({ kind, message, stack, path }) {
  const frame = String(stack || '').split('\n').find((l) => l.includes('/server/') && !l.includes('node_modules')) || '';
  return crypto.createHash('sha1').update(`${kind}|${String(message).slice(0, 300)}|${frame.trim()}|${shapeOf(path)}`).digest('hex');
}

/** Everyone who should hear about a problem: ALERT_EMAILS, otherwise the admins. */
export const alertEmails = () => {
  const own = String(process.env.ALERT_EMAILS || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
  return own.length ? own : adminEmails();
};

async function pushAdmins(payload) {
  const emails = adminEmails();
  if (!emails.length) return 0;
  const subs = pdb.prepare(`SELECT p.* FROM push_subscriptions p JOIN users u ON u.id = p.user_id
    WHERE u.email_verified_at IS NOT NULL AND lower(u.email) IN (${emails.map(() => '?').join(',')})`).all(...emails).filter((s) => isPushEndpoint(s.endpoint));
  if (!subs.length) return 0;
  vapidKeys();
  const r = await Promise.allSettled(subs.map((s) => sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, JSON.stringify(payload), { TTL: 3600, timeout: 10_000 })));
  return r.filter((x) => x.status === 'fulfilled').length;
}

/** Tells the admins (e-mail + phone). Never throws, never waits for the request that had the error. */
export function alertAdmins(subject, text) {
  const last = kvGet('monitor:lastMail') || 0;
  if (Date.now() - last < MAIL_GAP_MS) return false;
  kvSet('monitor:lastMail', Date.now());
  const to = alertEmails();
  for (const addr of to) sendPlatformMail({ to: addr, subject: `${APP_NAME} ⚠️ ${subject}`.slice(0, 180), text }).catch(() => null);
  pushAdmins({ title: `⚠️ ${subject}`.slice(0, 120), body: String(text).split('\n').find(Boolean)?.slice(0, 180) || '', url: '/admin', tag: 'monitor' }).catch(() => null);
  return to.length > 0;
}

/**
 * Keeps a server error. ctx: { kind: 'request'|'job'|'crash'|'disk'|'mail', status, method, path, tenantId, userId }.
 * Returns the row's id (or null when even the log failed — the error is on the console then).
 */
export function recordError(err, ctx = {}) {
  try {
    const kind = ctx.kind || 'request';
    const message = String(err?.message || err || 'error').slice(0, 1000);
    const stack = String(err?.stack || '').slice(0, 6000);
    const fp = fingerprintOf({ kind, message, stack, path: ctx.path });
    const now = nowIso();
    const row = pdb.prepare(`INSERT INTO error_log (fingerprint, kind, status, method, path, tenant_id, user_id, message, stack, first_at, last_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(fingerprint) DO UPDATE SET count = count + 1, last_at = excluded.last_at, status = excluded.status,
        tenant_id = excluded.tenant_id, user_id = excluded.user_id, stack = excluded.stack
      RETURNING id, count, mailed_at`).get(fp, kind, ctx.status ?? null, ctx.method ?? null, shapeOf(ctx.path), ctx.tenantId ?? null, ctx.userId ?? null, message, stack, now, now);
    if (!row.mailed_at || Date.now() - Date.parse(row.mailed_at) > REMAIL_AFTER_MS) {
      const sent = alertAdmins(
        `${kind === 'request' ? 'خطأ بالخادم' : kind === 'disk' ? 'القرص عم يمتلي' : 'خطأ'}: ${message.slice(0, 90)}`,
        `${message}\n\n${ctx.method || ''} ${shapeOf(ctx.path)}${ctx.tenantId ? `\nشركة رقم ${ctx.tenantId}` : ''}\nصار ${row.count} مرة.\n\nالتفاصيل: ${APP_URL}/admin\n\n${stack.split('\n').slice(0, 8).join('\n')}`,
      );
      if (sent) pdb.prepare('UPDATE error_log SET mailed_at = ? WHERE id = ?').run(now, row.id);
    }
    // only the newest different errors are kept
    pdb.prepare('DELETE FROM error_log WHERE id NOT IN (SELECT id FROM error_log ORDER BY last_at DESC LIMIT ?)').run(KEEP);
    return row.id;
  } catch (e) {
    console.error('[monitor] could not record an error', e?.message);
    return null;
  }
}

export function listErrors(limit = 100) {
  return pdb.prepare('SELECT id, kind, status, method, path, tenant_id, message, stack, count, first_at, last_at FROM error_log ORDER BY last_at DESC LIMIT ?').all(Math.min(500, Math.max(1, limit)));
}
export function clearErrors(id = null) {
  if (id) pdb.prepare('DELETE FROM error_log WHERE id = ?').run(Number(id));
  else pdb.prepare('DELETE FROM error_log').run();
}

/** Free space on the disk the data lives on (null where the system cannot tell). */
export function diskState() {
  try {
    const s = fs.statfsSync(DATA_DIR);
    const total = Number(s.blocks) * Number(s.bsize);
    const free = Number(s.bavail) * Number(s.bsize);
    return { total, free, usedPercent: total ? Math.round(((total - free) / total) * 1000) / 10 : 0 };
  } catch {
    return null;
  }
}

/** Quick check for Render and uptime monitors: the platform database answers. */
export function healthy() {
  try {
    return pdb.prepare('SELECT 1 AS ok').get().ok === 1;
  } catch {
    return false;
  }
}

/** Everything an admin wants to see at a glance. */
export function healthDetails() {
  const day = new Date(Date.now() - 86400_000).toISOString();
  const errors = pdb.prepare('SELECT COUNT(*) AS kinds, COALESCE(SUM(count),0) AS total FROM error_log WHERE last_at >= ?').get(day);
  const m = process.memoryUsage();
  return {
    ok: healthy(),
    startedAt: new Date(STARTED).toISOString(),
    uptimeHours: Math.round(((Date.now() - STARTED) / 3600_000) * 10) / 10,
    node: process.version,
    memoryMb: Math.round(m.rss / 1048576),
    load: os.loadavg().map((n) => Math.round(n * 100) / 100),
    disk: diskState(),
    openCompanies: openTenantCount(),
    heavy: heavyState(),
    errors24h: errors,
    alertsTo: alertEmails(),
  };
}

/** Daily: warn before the disk is full (less than 15 % or less than 1 GB free). */
export function checkDisk() {
  const d = diskState();
  if (!d || !d.total) return null;
  if (d.free / d.total < 0.15 || d.free < 1024 ** 3) {
    recordError(new Error(`Disk almost full: ${d.usedPercent} % used, ${(d.free / 1024 ** 3).toFixed(1)} GB free`), { kind: 'disk' });
  }
  return d;
}

/** Errors outside any request: keep them, tell the admins. A crash still ends the process (Render starts it again). */
export function watchProcess() {
  process.on('unhandledRejection', (reason) => {
    console.error('[unhandledRejection]', reason);
    recordError(reason instanceof Error ? reason : new Error(String(reason)), { kind: 'job' });
  });
  process.on('uncaughtException', (err) => {
    console.error('[uncaughtException]', err);
    recordError(err, { kind: 'crash' });
    setTimeout(() => process.exit(1), 500).unref();
  });
}
