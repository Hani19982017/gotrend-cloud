// Microsoft mailboxes (Outlook.com, Hotmail, Microsoft 365) no longer take a password over IMAP/SMTP: the owner signs in
// at Microsoft and allows this app to read and send mail. Microsoft hands back a refresh token (kept encrypted with the
// mailbox settings); from it a short-lived access token is fetched whenever the mailbox is used (XOAUTH2).
// Works once the operator has registered the app at Microsoft (Azure → App registrations) and set MS_CLIENT_ID and
// MS_CLIENT_SECRET; the redirect address to register there is APP_URL + /api/oauth/microsoft/callback.
import crypto from 'node:crypto';
import { Router } from 'express';
import { pdb, nowIso } from './platform.js';
import { db, runInTenant } from './db.js';
import { encrypt, decrypt } from './secret.js';
import { APP_URL } from './notify.js';
import { HttpError, wrap, audit } from './util.js';

const AUTH_URL = () => process.env.MS_AUTH_URL || 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize';
const TOKEN_URL = () => process.env.MS_TOKEN_URL || 'https://login.microsoftonline.com/common/oauth2/v2.0/token';
const MAIL_SCOPES = 'https://outlook.office.com/IMAP.AccessAsUser.All https://outlook.office.com/SMTP.Send offline_access';
const SIGNIN_SCOPES = `${MAIL_SCOPES} openid email`;
/** Microsoft's own directory for private accounts (outlook.com, hotmail.com, live.com) */
const CONSUMER_TENANT = '9188040d-6c67-4c5b-b112-36a304b66dad';

export const microsoftReady = () => Boolean(process.env.MS_CLIENT_ID && process.env.MS_CLIENT_SECRET);
const redirectUri = () => `${APP_URL}/api/oauth/microsoft/callback`;
const b64url = (buf) => Buffer.from(buf).toString('base64url');

async function tokenRequest(params) {
  const body = new URLSearchParams({ client_id: process.env.MS_CLIENT_ID, client_secret: process.env.MS_CLIENT_SECRET, ...params });
  let res;
  try {
    res = await fetch(TOKEN_URL(), { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body, signal: AbortSignal.timeout(20_000) });
  } catch {
    throw new HttpError(502, 'ما قدرت اتصل بمايكروسوفت. جرّب بعد شوي');
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.access_token) {
    const e = new Error(String(data.error || `token ${res.status}`));
    e.oauth = String(data.error || '');
    throw e;
  }
  return data;
}

/** What Microsoft says about who signed in (the token comes straight from Microsoft over TLS, so it is only read). */
function idClaims(idToken) {
  try { return JSON.parse(Buffer.from(String(idToken).split('.')[1], 'base64url').toString('utf8')); } catch { return {}; }
}

// access tokens live about an hour: one per company in memory, fetched again shortly before it ends
const tokens = new Map(); // tenant id → { token, until }

/**
 * A valid access token for the mailbox of the company in this request (settings = the stored mailbox settings).
 * Microsoft may hand out a new refresh token with it; that one replaces the stored one.
 */
export async function microsoftAccessToken(tenantId, settings) {
  const cached = tokens.get(tenantId);
  if (cached && cached.until > Date.now() + 60_000 && cached.user === settings.user) return cached.token;
  if (!microsoftReady()) throw Object.assign(new Error('microsoft not configured'), { oauth: 'not_configured' });
  const data = await tokenRequest({ grant_type: 'refresh_token', refresh_token: decrypt(settings.refresh), scope: MAIL_SCOPES });
  if (data.refresh_token) {
    const row = db.prepare("SELECT value FROM settings WHERE key = 'mail'").get();
    try {
      const cur = JSON.parse(row?.value || '{}');
      if (cur.oauth === 'microsoft' && cur.user === settings.user) {
        cur.refresh = encrypt(data.refresh_token);
        db.prepare("UPDATE settings SET value = ? WHERE key = 'mail'").run(JSON.stringify(cur));
      }
    } catch { /* the old token keeps working until Microsoft retires it */ }
  }
  tokens.set(tenantId, { token: data.access_token, until: Date.now() + (Number(data.expires_in) || 3600) * 1000, user: settings.user });
  return data.access_token;
}
export const forgetMicrosoftToken = (tenantId) => tokens.delete(tenantId);

/** The address Microsoft's servers are reached at for this kind of account. */
export const microsoftServers = (consumer) => ({
  imapHost: 'outlook.office365.com', imapPort: 993,
  smtpHost: consumer ? 'smtp-mail.outlook.com' : 'smtp.office365.com', smtpPort: 587,
});

// ───────────── Sign-in: start (inside the app) and Microsoft's answer (a page of its own) ─────────────
export const mailOauthRouter = Router();

/** Step 1 — the address of Microsoft's sign-in page for this company. Opens in the browser. */
mailOauthRouter.post('/mail/oauth/microsoft/start', wrap((req, res) => {
  if (!microsoftReady()) throw new HttpError(409, 'الربط مع مايكروسوفت مو مفعّل عالسيرفر لسا');
  pdb.prepare('DELETE FROM oauth_states WHERE expires_at < ? OR user_id = ?').run(nowIso(), req.user.id);
  const state = b64url(crypto.randomBytes(32));
  const verifier = b64url(crypto.randomBytes(48));
  pdb.prepare('INSERT INTO oauth_states (state, tenant_id, user_id, verifier, expires_at) VALUES (?,?,?,?,?)')
    .run(state, req.tenant.id, req.user.id, verifier, new Date(Date.now() + 10 * 60_000).toISOString());
  const url = new URL(AUTH_URL());
  url.search = new URLSearchParams({
    client_id: process.env.MS_CLIENT_ID, response_type: 'code', redirect_uri: redirectUri(), response_mode: 'query', scope: SIGNIN_SCOPES,
    state, code_challenge: b64url(crypto.createHash('sha256').update(verifier).digest()), code_challenge_method: 'S256', prompt: 'select_account',
    ...(/^[^@\s]+@[^@\s]+$/.test(String(req.body?.email || '')) ? { login_hint: String(req.body.email).slice(0, 254) } : {}),
  }).toString();
  res.json({ url: url.toString() });
}));

const page = (ok, ar, de) => `<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>NIVO SMART</title><style>body{font-family:system-ui,-apple-system,'Segoe UI',Tahoma,sans-serif;background:#f6f7fb;color:#111827;display:grid;place-items:center;min-height:100vh;margin:0}
.c{background:#fff;border-radius:20px;box-shadow:0 10px 40px rgba(17,24,39,.12);padding:32px 28px;max-width:420px;text-align:center;margin:16px}
.i{width:56px;height:56px;border-radius:50%;display:grid;place-items:center;margin:0 auto 14px;font-size:28px;color:#fff;background:${ok ? '#16a34a' : '#dc2626'}}
p{line-height:1.7;margin:6px 0}small{color:#6b7280}a{display:inline-block;margin-top:16px;background:#0063f1;color:#fff;text-decoration:none;padding:12px 22px;border-radius:12px;font-weight:600}</style></head>
<body><div class="c"><div class="i">${ok ? '✓' : '!'}</div><p><b>${ar}</b></p><p dir="ltr"><small>${de}</small></p><a href="${APP_URL}/settings/email">NIVO SMART</a></div></body></html>`;

/**
 * Step 2 — Microsoft sends the browser back here. No session is needed (the phone app opens the sign-in in the system
 * browser, where nobody is logged in): the one-time `state` from step 1 says which company and who started it.
 */
export const mailOauthCallback = wrap(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'");
  const state = String(req.query.state || '');
  const row = /^[A-Za-z0-9_-]{20,100}$/.test(state) ? pdb.prepare('SELECT * FROM oauth_states WHERE state = ?').get(state) : null;
  if (row) pdb.prepare('DELETE FROM oauth_states WHERE state = ?').run(state); // one use only
  const fail = (ar, de, code = 400) => res.status(code).type('html').send(page(false, ar, de));
  if (!row || row.expires_at < nowIso()) return fail('انتهت صلاحية الطلب. ارجع للتطبيق واضغط «اربط مع مايكروسوفت» من جديد', 'Die Anfrage ist abgelaufen. Bitte in der App erneut starten.');
  if (req.query.error || !req.query.code) return fail('ما تم الربط (ما عطيت الموافقة عند مايكروسوفت)', 'Die Verbindung wurde bei Microsoft nicht bestätigt.');
  if (!microsoftReady()) return fail('الربط مع مايكروسوفت مو مفعّل عالسيرفر', 'Microsoft-Anmeldung ist auf dem Server nicht eingerichtet.', 409);
  let data;
  try {
    data = await tokenRequest({ grant_type: 'authorization_code', code: String(req.query.code), redirect_uri: redirectUri(), code_verifier: row.verifier, scope: SIGNIN_SCOPES });
  } catch (e) {
    if (e instanceof HttpError) return fail(e.message, 'Microsoft ist gerade nicht erreichbar.', 502);
    return fail('مايكروسوفت رفضت الربط. جرّب مرة تانية', 'Microsoft hat die Verbindung abgelehnt.');
  }
  const claims = idClaims(data.id_token);
  const email = String(claims.email || claims.preferred_username || '').trim().toLowerCase();
  if (!data.refresh_token || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return fail('مايكروسوفت ما رجّعت عنوان الإيميل أو صلاحية البقاء متصل', 'Microsoft hat keine E-Mail-Adresse oder kein dauerhaftes Zugriffsrecht geliefert.');
  const tenant = pdb.prepare('SELECT * FROM tenants WHERE id = ?').get(row.tenant_id);
  const user = pdb.prepare('SELECT id, name, email FROM users WHERE id = ? AND tenant_id = ?').get(row.user_id, row.tenant_id);
  if (!tenant || !user) return fail('الحساب مو موجود', 'Konto nicht gefunden.', 404);
  runInTenant(tenant.id, () => {
    const old = db.prepare("SELECT value FROM settings WHERE key = 'mail'").get();
    let before = {};
    try { before = JSON.parse(old?.value || '{}'); } catch { before = {}; }
    const next = {
      ...microsoftServers(claims.tid === CONSUMER_TENANT), user: email, password: '', oauth: 'microsoft', refresh: encrypt(data.refresh_token),
      fromName: before.fromName || '', signature: before.signature || '',
    };
    db.prepare("INSERT INTO settings (key, value) VALUES ('mail', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(JSON.stringify(next));
    audit({ user, tenant }, 'mail_connect', 'mail', null, { provider: 'microsoft', user: email });
  });
  tokens.set(tenant.id, { token: data.access_token, until: Date.now() + (Number(data.expires_in) || 3600) * 1000, user: email });
  res.type('html').send(page(true, `تم ربط ${email}. ارجع للتطبيق`, `${email} ist verbunden. Sie können zur App zurückkehren.`));
});
