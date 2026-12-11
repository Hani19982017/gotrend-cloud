// Background work: notifications every minute; once a day the notification plans, the morning e-mail, backups,
// storage accounting and archiving of companies nobody used for 3 months. Work over all companies is done one
// company at a time with a pause in between, so the server keeps answering requests.
import fs from 'node:fs';
import path from 'node:path';
import { pdb, kvGet, kvSet, nowIso } from './platform.js';
import { runInTenant, tenantExistsOnDisk, tenantPaths } from './db.js';
import { tick, refreshTenantSchedule, upcoming, utcToLocal, TIME_ZONE } from './reminders.js';
import { runDailyBackup } from './export.js';
import { runArchiving } from './archive.js';
import { sendPlatformMail, platformMailReady, tenantEmails, APP_URL, APP_NAME } from './notify.js';
import { todayBerlin } from './util.js';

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

/** The morning e-mail: what is due today and what is overdue. Only when there is something to say. */
export async function sendDigests() {
  if (!platformMailReady()) return 0;
  let n = 0;
  const today = todayBerlin();
  for (const t of recentTenants(45)) {
    if (!t.digest_email || !tenantExistsOnDisk(t.id)) continue;
    try {
      const items = runInTenant(t.id, () => upcoming({ days: 1 })).filter((i) => i.at.slice(0, 10) <= today);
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

const berlinHour = () => Number(utcToLocal(Date.now()).slice(11, 13));

/** Runs `fn` once per day, at or after `hour` (German time). */
async function daily(name, hour, fn) {
  const today = todayBerlin();
  if (berlinHour() < hour || kvGet(`job:${name}`) === today) return;
  kvSet(`job:${name}`, today);
  const started = Date.now();
  try {
    const r = await fn();
    console.log(`[jobs] ${name} done (${r ?? ''}) in ${Date.now() - started} ms`);
  } catch (e) {
    console.error(`[jobs] ${name} failed`, e);
  }
}

let busy = false;
async function hourly() {
  if (busy) return;
  busy = true;
  try {
    await daily('backup', 3, backupAll);
    await daily('storage', 3, measureStorage);
    await daily('archive', 4, runArchiving);
    await daily('schedules', 5, refreshAllSchedules);
    await daily('digest', 7, sendDigests);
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
