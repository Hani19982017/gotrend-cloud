// Background work: notifications every minute; once a day the notification plans, the morning e-mail, backups,
// storage accounting and archiving of companies nobody used for 3 months. Work over all companies is done one
// company at a time with a pause in between, so the server keeps answering requests.
import fs from 'node:fs';
import path from 'node:path';
import { pdb, kvGet, kvSet, nowIso } from './platform.js';
import { db, runInTenant, tenantExistsOnDisk, tenantPaths } from './db.js';
import { tick, refreshTenantSchedule, upcoming, utcToLocal, localToUtcIso, TIME_ZONE } from './reminders.js';
import { runDailyBackup } from './export.js';
import { runArchiving } from './archive.js';
import { sendPlatformMail, platformMailReady, tenantEmails, APP_URL, APP_NAME } from './notify.js';
import { todayLocal, addDays } from './util.js';
import { checkDisk, recordError } from './monitor.js';
import { runRecurringAll } from './recurring.js';
import { closeStaleShifts, eraseOldPositions } from './time.js';

const pause = () => new Promise((r) => setImmediate(r));

/** Companies someone used in the last `days` days (only they get plans, e-mails and backups). */
function recentTenants(days) {
  const since = new Date(Date.now() - days * 86400_000).toISOString();
  return pdb.prepare("SELECT id, name, digest_email, sub_status FROM tenants WHERE status = 'active' AND deleted_at IS NULL AND last_active_at >= ?").all(since);
}

export async function refreshAllSchedules() {
  let n = 0;
  for (const t of recentTenants(60)) {
    try { refreshTenantSchedule(t.id); n++; } catch (e) { console.error('[jobs] schedule', t.id, e.message); }
    await pause();
  }
  return n;
}

export async function backupAll() {
  let n = 0;
  for (const t of recentTenants(3)) {
    if (!tenantExistsOnDisk(t.id)) continue;
    // paying companies keep 14 daily copies, companies on the free trial 3 (the disk is shared by everybody)
    const keep = ['active', 'trialing', 'past_due'].includes(t.sub_status) ? undefined : Number(process.env.BACKUP_KEEP_DAYS_TRIAL || 3);
    try { await runInTenant(t.id, () => runDailyBackup(keep)); n++; } catch (e) { console.error('[jobs] backup', t.id, e.message); }
    await pause();
  }
  return n;
}

export function dirSize(dir) {
  let total = 0;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) total += dirSize(p);
    else if (e.isFile()) total += fs.statSync(p).size;
  }
  return total;
}

export async function measureStorage() {
  for (const t of recentTenants(2)) {
    const { dir } = tenantPaths(t.id);
    if (fs.existsSync(dir)) pdb.prepare('UPDATE tenants SET storage_bytes = ? WHERE id = ?').run(dirSize(dir), t.id);
    await pause();
  }
}

/**
 * The morning e-mail at 7 o'clock by the company's own clock: what is due today and what is overdue. Only when there
 * is something to say. Checked every round; `digest:<company>` keeps when the next one is due (UTC), so a company is
 * opened for it once a day only.
 */
export async function sendDigests(now = Date.now()) {
  if (!platformMailReady()) return 0;
  let n = 0;
  const nowIso = new Date(now).toISOString();
  for (const t of recentTenants(45)) {
    if (!t.digest_email) continue;
    const next = kvGet(`digest:${t.id}`);
    if (next && next > nowIso) continue;
    if (!tenantExistsOnDisk(t.id)) continue;
    try {
      const plan = runInTenant(t.id, () => {
        const today = utcToLocal(now).slice(0, 10);
        const seven = localToUtcIso(`${today}T07:00`);
        const tomorrow = localToUtcIso(`${addDays(today, 1)}T07:00`);
        if (seven > nowIso) return { next: seven }; // not 7 o'clock there yet
        if (!next) return { next: tomorrow }; // a company seen for the first time after 7: from tomorrow morning on
        // due (also late, after the server slept): send, the next one tomorrow at 7
        return { next: tomorrow, today, items: upcoming({ days: 1 }).filter((i) => i.at.slice(0, 10) <= today) };
      });
      kvSet(`digest:${t.id}`, plan.next);
      const { today, items = [] } = plan;
      if (items.length) {
        const lines = items.slice(0, 30).map((i) => `• ${i.at.slice(0, 10) < today ? '⚠️ ' : ''}${i.title}${i.body ? ` — ${i.body}` : ''}`);
        const to = tenantEmails(t.id)[0];
        if (to) {
          await sendPlatformMail({
            to,
            subject: `${APP_NAME}: ${items.length} تذكير اليوم – Erinnerungen heute`,
            text: `صباح الخير،\n\nهاد اللي عليك اليوم (والمتأخر):\n\n${lines.join('\n')}\n\n${APP_URL}/reminders\n\n—\nGuten Morgen, das steht heute an (und ist überfällig). Abbestellen: Einstellungen → Benachrichtigungen.\n`,
          });
          n++;
        }
      }
    } catch (e) {
      console.error('[jobs] digest', t.id, e.message);
    }
    await pause();
  }
  return n;
}

/** Working time: shifts nobody ended are closed, and old coordinates are erased (the times stay). */
export async function tidyTime() {
  let n = 0;
  for (const t of recentTenants(60)) {
    if (!tenantExistsOnDisk(t.id)) continue;
    try {
      n += runInTenant(t.id, () => {
        if (!db.prepare('SELECT 1 FROM shifts LIMIT 1').get()) return 0;
        const closed = closeStaleShifts();
        eraseOldPositions();
        return closed;
      });
    } catch (e) { console.error('[jobs] time', t.id, e.message); }
    await pause();
  }
  return n;
}

const platformHour = () => Number(utcToLocal(Date.now(), TIME_ZONE).slice(11, 13));

/** Runs `fn` once per day, at or after `hour` (the platform's time; companies' own clocks do not matter here). */
async function daily(name, hour, fn) {
  const today = todayLocal(TIME_ZONE);
  if (platformHour() < hour || kvGet(`job:${name}`) === today) return;
  kvSet(`job:${name}`, today);
  const started = Date.now();
  try {
    const r = await fn();
    console.log(`[jobs] ${name} done (${typeof r === 'object' ? '' : r ?? ''}) in ${Date.now() - started} ms`);
  } catch (e) {
    console.error(`[jobs] ${name} failed`, e);
    recordError(e, { kind: 'job', path: `job:${name}` });
  }
}

/** Old links and half-finished logins go away (they are checked for their date anyway; this keeps the tables small). */
export function cleanPlatform() {
  const now = nowIso();
  pdb.prepare('DELETE FROM email_verifications WHERE expires_at < ?').run(now);
  pdb.prepare('DELETE FROM login_tickets WHERE expires_at < ?').run(now);
  pdb.prepare('DELETE FROM oauth_states WHERE expires_at < ?').run(now);
  pdb.prepare('DELETE FROM password_resets WHERE expires_at < ?').run(now);
  pdb.prepare('DELETE FROM sessions WHERE expires_at < ?').run(now);
}

let busy = false;
async function hourly() {
  if (busy) return;
  busy = true;
  try {
    await daily('backup', 3, backupAll);
    await daily('storage', 3, measureStorage);
    await daily('archive', 4, runArchiving);
    await daily('disk', 4, checkDisk);
    await daily('clean', 4, cleanPlatform);
    await daily('schedules', 5, refreshAllSchedules);
    // recurring invoices go out in the morning (6 o'clock), before the customer's working day starts
    await daily('recurring', 6, runRecurringAll);
    await daily('time', 4, tidyTime);
    const mails = await sendDigests(); // every round: each company gets it at 7 by its own clock
    if (mails) console.log(`[jobs] digest sent to ${mails} companies`);
  } finally {
    busy = false;
  }
}

export function startJobs() {
  const minute = setInterval(() => tick().catch((e) => console.error('[jobs] tick', e)), 60_000);
  const hour = setInterval(() => hourly().catch((e) => console.error('[jobs] hourly', e)), 10 * 60_000);
  minute.unref();
  hour.unref();
  setTimeout(() => hourly().catch(() => null), 20_000).unref();
  console.log(`[jobs] started (time zone ${TIME_ZONE}, ${nowIso()})`);
}
