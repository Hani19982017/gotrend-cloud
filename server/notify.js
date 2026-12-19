import crypto from 'node:crypto';
import fs from 'node:fs';
// Getting a message to a person: web push (browser / installed web app) and e-mail. The phone apps schedule their own
// alarms from the reminder list (see client/src/lib/native.ts), so they ring even without a connection.
import nodemailer from 'nodemailer';
import { generateVAPIDKeys, sendNotification, setVapidDetails } from 'web-push';
import { pdb, kvGet, kvSet } from './platform.js';
import { permissionsOf } from './permissions.js';
import { serverLang } from './langs.js';

export const APP_URL = (process.env.APP_URL || 'http://localhost:3000').replace(/\/+$/, '');
// The product's name. An APP_NAME still set to the old name (Go.Trend, before NIVO SMART) does not count.
const envName = String(process.env.APP_NAME || '').trim();
export const APP_NAME = envName && !/go\W?trend/i.test(envName) ? envName : 'NIVO SMART';
/** The slogan of the brand guide, under every e-mail of the platform. */
export const SLOGAN = {
  ar: 'شركتك، فواتيرك، ومحاسبتك، كلّها في مكان واحد.',
  de: 'Ihr Unternehmen. Ihre Belege. Ihre Buchhaltung – alles an einem Ort.',
};

// ───────────── Web push ─────────────

let vapid = null;
/** A P-256 key pair from a secret (HMAC → private key below the curve order), as web-push wants it (base64url). */
export function vapidFromSecret(secret) {
  const order = BigInt('0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551');
  for (let i = 0; i < 16; i++) {
    const d = crypto.createHmac('sha256', String(secret)).update(`nivo-web-push-${i}`).digest();
    const n = BigInt(`0x${d.toString('hex')}`);
    if (n === 0n || n >= order) continue;
    const ecdh = crypto.createECDH('prime256v1');
    ecdh.setPrivateKey(d);
    return { publicKey: ecdh.getPublicKey().toString('base64url'), privateKey: d.toString('base64url') };
  }
  return generateVAPIDKeys();
}
export function vapidKeys() {
  if (vapid) return vapid;
  if (process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY) {
    vapid = { publicKey: process.env.VAPID_PUBLIC_KEY, privateKey: process.env.VAPID_PRIVATE_KEY };
  } else if (process.env.APP_SECRET) {
    // Worked out from the app's own secret: the same keys after every restart and deploy, even when the database
    // starts empty, so the browsers' subscriptions keep working.
    vapid = vapidFromSecret(process.env.APP_SECRET);
  } else {
    // Created once and kept in the platform database, so subscriptions stay valid across restarts and deploys.
    vapid = kvGet('vapid');
    if (!vapid) {
      vapid = generateVAPIDKeys();
      kvSet('vapid', vapid);
    }
  }
  const subject = process.env.VAPID_SUBJECT || `mailto:${process.env.SUPPORT_EMAIL || 'support@example.com'}`;
  setVapidDetails(subject, vapid.publicKey, vapid.privateKey);
  return vapid;
}

// The push services of the browsers (Chrome/Edge/Opera/Samsung: Google FCM, Firefox: Mozilla, Edge: Windows,
// Safari and iPhone: Apple). The server only ever talks to these, never to an address a customer typed in.
const PUSH_HOSTS = ['fcm.googleapis.com', 'android.googleapis.com', 'push.services.mozilla.com', 'notify.windows.com', 'push.apple.com'];
export function isPushEndpoint(endpoint) {
  let u;
  try { u = new URL(String(endpoint)); } catch { return false; }
  if (u.protocol !== 'https:' || u.port || u.username || u.password || String(endpoint).length > 800) return false;
  const host = u.hostname.toLowerCase();
  return PUSH_HOSTS.some((d) => host === d || host.endsWith(`.${d}`));
}

export function savePushSubscription(user, sub, sessionId = null) {
  const endpoint = String(sub?.endpoint || '');
  const p256dh = String(sub?.keys?.p256dh || '');
  const auth = String(sub?.keys?.auth || '');
  if (!isPushEndpoint(endpoint) || !p256dh || !auth || p256dh.length > 200 || auth.length > 100) return false;
  pdb.prepare(`INSERT INTO push_subscriptions (user_id, tenant_id, endpoint, p256dh, auth, session_id) VALUES (?,?,?,?,?,?)
    ON CONFLICT(endpoint) DO UPDATE SET user_id = excluded.user_id, tenant_id = excluded.tenant_id, p256dh = excluded.p256dh,
    auth = excluded.auth, session_id = excluded.session_id`)
    .run(user.id, user.tenantId, endpoint, p256dh, auth, sessionId);
  return true;
}

export function removePushSubscription(user, endpoint) {
  pdb.prepare('DELETE FROM push_subscriptions WHERE endpoint = ? AND user_id = ?').run(String(endpoint || ''), user.id);
}

/**
 * Sends to every browser of every user of the company, all at once and never longer than 10 s. Returns how many got it.
 * `permission`: only to people who may see that area (a member without the invoices never gets "invoice due").
 */
export async function pushToTenant(tenantId, payload, { permission = null } = {}) {
  const subs = pdb.prepare(`SELECT p.*, u.role, u.permissions FROM push_subscriptions p JOIN users u ON u.id = p.user_id WHERE p.tenant_id = ? AND u.role IN ('owner','member')`).all(tenantId)
    .filter((s) => isPushEndpoint(s.endpoint) && (!permission || permissionsOf(s).includes(permission)));
  if (!subs.length) return 0;
  vapidKeys();
  const results = await Promise.allSettled(subs.map((s) => sendNotification(
    { endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, JSON.stringify(payload), { TTL: 24 * 3600, timeout: 10_000 },
  )));
  let sent = 0;
  results.forEach((r, i) => {
    if (r.status === 'fulfilled') return void sent++;
    const e = r.reason;
    // 404/410: the browser dropped the subscription — forget it
    if (e?.statusCode === 404 || e?.statusCode === 410) pdb.prepare('DELETE FROM push_subscriptions WHERE id = ?').run(subs[i].id);
    else console.error('[push]', e?.statusCode || '', e?.message);
  });
  return sent;
}

/**
 * The same notification in each person's language: `make('ar' | 'de' | 'en')` gives the payload. Sent like
 * pushToTenant, to the office people who may see the area.
 */
export async function pushToTenantL(tenantId, make, { permission = null } = {}) {
  const subs = pdb.prepare(`SELECT p.*, u.role, u.permissions, u.lang FROM push_subscriptions p JOIN users u ON u.id = p.user_id WHERE p.tenant_id = ? AND u.role IN ('owner','member')`).all(tenantId)
    .filter((s) => isPushEndpoint(s.endpoint) && (!permission || permissionsOf(s).includes(permission)));
  if (!subs.length) return 0;
  vapidKeys();
  const payloads = {};
  const results = await Promise.allSettled(subs.map((s) => {
    const l = serverLang(s.lang);
    payloads[l] ||= JSON.stringify(make(l));
    return sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, payloads[l], { TTL: 6 * 3600, timeout: 10_000 });
  }));
  let sent = 0;
  results.forEach((r, i) => {
    if (r.status === 'fulfilled') return void sent++;
    const e = r.reason;
    if (e?.statusCode === 404 || e?.statusCode === 410) pdb.prepare('DELETE FROM push_subscriptions WHERE id = ?').run(subs[i].id);
    else console.error('[push]', e?.statusCode || '', e?.message);
  });
  return sent;
}

// ───────────── E-mail from the platform (not the company's own mailbox) ─────────────

let transport = null;
// MAIL_OUTBOX_FILE (tests, trying things locally): e-mails are written to that file instead of being sent.
export const platformMailReady = () => Boolean(process.env.MAIL_OUTBOX_FILE || (process.env.SMTP_HOST && process.env.SMTP_USER && process.env.SMTP_PASS));

function mailer() {
  if (transport) return transport;
  const port = Number(process.env.SMTP_PORT || 465);
  transport = nodemailer.createTransport({
    host: process.env.SMTP_HOST,
    port,
    secure: port === 465,
    auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS },
  });
  return transport;
}

export async function sendPlatformMail({ to, subject, text }) {
  if (!platformMailReady()) {
    console.log(`[mail] not configured, skipped: ${subject} → ${to}`);
    return false;
  }
  const from = process.env.MAIL_FROM || `${APP_NAME} <${process.env.SMTP_USER}>`;
  const signed = `${text.replace(/\s+$/, '')}\n\n—\n${APP_NAME}\n${SLOGAN.ar}\n${SLOGAN.de}\n${APP_URL}\n`;
  if (process.env.MAIL_OUTBOX_FILE) {
    try {
      fs.appendFileSync(process.env.MAIL_OUTBOX_FILE, `${JSON.stringify({ at: new Date().toISOString(), to, subject, text: signed })}\n`);
      return true;
    } catch (e) {
      console.error('[mail] outbox', e.message);
      return false;
    }
  }
  try {
    await mailer().sendMail({ from, to, subject, text: signed });
    return true;
  } catch (e) {
    console.error('[mail]', e.message);
    return false;
  }
}

/** The e-mail addresses of a company's users. */
export function tenantEmails(tenantId) {
  return pdb.prepare("SELECT email FROM users WHERE tenant_id = ? AND role IN ('owner','member') ORDER BY role = 'owner' DESC, id").all(tenantId).map((r) => r.email);
}
