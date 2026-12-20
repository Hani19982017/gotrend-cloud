// Accounts: sign-up of a new company (14 free days), login, password reset, team members, deleting the account.
// Users, sessions and companies live in the platform database (platform.js), never in a company's own database.
import { logSecurity, failedLogins, clearFailedLogins, LOCK_AFTER } from './security-log.js';
import crypto from 'node:crypto';
import fs from 'node:fs';
import bcrypt from 'bcryptjs';
import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import {
  pdb, createTenant, getTenant, touchTenant, tenantSummary, adminEmails, isPlatformAdmin, dropOrphanPush, nowIso,
  accountantCompanies, removeAccountantAccess, detachAccountantsFrom, workerCount,
} from './platform.js';
import { cleanLang, isUiLang, serverLang } from './langs.js';
import { maxUsers, workerLimit, hasFeature, plansEnabled, yearlyEnabled, workerSeatsSold, includedWorkers, planLabels, usersOfPlan, aiDocLimit } from './plans.js';
import { tenantPaths, closeTenantDb } from './db.js';
import { seedSettings, keepLegacySettings } from './settings.js';
import { COUNTRIES } from './countries.js';
import { legacyDataPresent } from './platform.js';
import { HttpError, wrap, str } from './util.js';
import QRCode from 'qrcode';
import { sendPlatformMail, platformMailReady, APP_URL, APP_NAME, vapidKeys } from './notify.js';
import { restoreTenant } from './archive.js';
import { cancelSubscriptionNow, billingEnabled } from './billing.js';
import { aiEnabled } from './ai.js';
import { AVV_VERSION, TERMS_VERSION, TRIAL_DAYS } from './platform.js';
import { PERMISSIONS, DEFAULT_MEMBER_PERMISSIONS, permissionsOf, cleanPermissions } from './permissions.js';
import { newSecret, verifyCode, otpauthUrl, newRecoveryCodes, hashRecovery } from './totp.js';
import { encrypt, decrypt } from './secret.js';

const COOKIE = 'gt_session';
const RESET_MINUTES = 30; // a password link works half an hour, once
// A login lasts 30 days at most, and ends after 14 days without use (a phone or computer that is not used any more).
const SESSION_DAYS = Math.max(1, Number(process.env.SESSION_DAYS || 30));
const SESSION_IDLE_DAYS = Math.max(1, Number(process.env.SESSION_IDLE_DAYS || 14));
const MAX_USERS = () => Math.max(1, Number(process.env.MAX_USERS_PER_COMPANY || 3));
// A worker's phone stays logged in for half a year (they open the app to clock in, often with weeks in between)
const WORKER_SESSION_DAYS = Math.max(1, Number(process.env.WORKER_SESSION_DAYS || 180));
const WORKER_IDLE_DAYS = Math.max(1, Number(process.env.WORKER_IDLE_DAYS || 60));
// The accountant is free and not one of the users above
const MAX_ACCOUNTANTS = () => Math.max(1, Number(process.env.MAX_ACCOUNTANTS_PER_COMPANY || 2));
const INVITE_DAYS = 7; // the accountant's invitation link works a week, once

const hashToken = (t) => crypto.createHash('sha256').update(t).digest('hex');
// bcryptjs in its async form works in small steps, so one login does not stop every other company's requests
const hashPassword = (pw) => bcrypt.hash(String(pw), 12);
const checkPassword = (pw, hash) => bcrypt.compare(String(pw || ''), hash || '');
// compared against when an address does not exist, so a wrong address takes as long as a wrong password
const DUMMY_HASH = bcrypt.hashSync('nivo-smart-no-such-user', 12);

function parseCookies(header = '') {
  const out = {};
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i > 0) {
      try { out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim()); } catch { /* ignore a broken cookie */ }
    }
  }
  return out;
}

function setSessionCookie(req, res, token, days = SESSION_DAYS) {
  const parts = [
    `${COOKIE}=${token}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${days * 86400}`,
  ];
  // HTTPS only on the live server (behind Render's proxy req.secure is true; in production the cookie is never sent unencrypted)
  if (req.secure || process.env.NODE_ENV === 'production') parts.push('Secure');
  res.setHeader('Set-Cookie', parts.join('; '));
}

function createSession(req, res, userId, { worker = false } = {}) {
  const ua = req.get('user-agent');
  const token = crypto.randomBytes(32).toString('base64url');
  const days = worker ? WORKER_SESSION_DAYS : SESSION_DAYS;
  const expires = new Date(Date.now() + days * 86400 * 1000).toISOString();
  pdb.prepare('INSERT INTO sessions (id, user_id, expires_at, user_agent, last_used_at) VALUES (?,?,?,?,?)')
    .run(hashToken(token), userId, expires, str(ua, 200), nowIso());
  pdb.prepare('UPDATE users SET last_login_at = ? WHERE id = ?').run(nowIso(), userId);
  setSessionCookie(req, res, token, days);
}

/** Reads the session cookie: sets req.user and req.tenant (the company), nothing else. */
export function loadUser(req, _res, next) {
  const token = parseCookies(req.headers.cookie)[COOKIE];
  if (token) {
    const sid = hashToken(token);
    const row = pdb.prepare(`SELECT u.id, u.name, u.email, u.role, u.email_verified_at, u.tenant_id, u.permissions, u.verify_required,
        u.totp_enabled_at, u.lang, u.login, u.employee_id, s.expires_at, s.last_used_at, s.created_at AS session_created
      FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.id = ?`).get(sid);
    const now = Date.now();
    const lastUsed = Date.parse(row?.last_used_at || row?.session_created || 0) || 0;
    const idleDays = row?.role === 'worker' ? WORKER_IDLE_DAYS : SESSION_IDLE_DAYS;
    if (row && row.expires_at > nowIso() && now - lastUsed > idleDays * 86400_000) {
      // not used for too long: this login is over (the next request asks for the password again)
      pdb.prepare('DELETE FROM sessions WHERE id = ?').run(sid);
      pdb.prepare('DELETE FROM push_subscriptions WHERE session_id = ?').run(sid);
    } else if (row && row.expires_at > nowIso()) {
      const tenant = getTenant(row.tenant_id);
      // an accountant whose access to this company was taken away meanwhile sees nothing of it
      const allowed = row.role !== 'accountant' || !!pdb.prepare('SELECT 1 FROM accountant_access WHERE user_id = ? AND tenant_id = ?').get(row.id, row.tenant_id);
      if (tenant && !tenant.deleted_at && allowed) {
        const isAdmin = isPlatformAdmin(row);
        const permissions = permissionsOf(row);
        req.user = {
          id: row.id, name: row.name, email: row.email, role: row.role, isAdmin, tenantId: row.tenant_id,
          // In ADMIN_EMAILS but not confirmed yet: the settings page offers the confirmation e-mail
          adminPending: !isAdmin && adminEmails().includes(String(row.email).toLowerCase()),
          permissions, perms: new Set(permissions),
          // signed up with e-mail confirmation on and has not opened the link yet: only the account pages work
          verifyRequired: !!row.verify_required && !row.email_verified_at,
          twoFactor: !!row.totp_enabled_at,
          lang: cleanLang(row.lang),
          // a worker: the name they log in with and the employee file they clock in for
          login: row.login || null,
          employeeId: row.role === 'worker' ? row.employee_id : null,
        };
        req.tenant = tenant;
        req.sessionId = sid;
        touchTenant(tenant.id);
        if (now - lastUsed > 3600_000) pdb.prepare('UPDATE sessions SET last_used_at = ? WHERE id = ?').run(nowIso(), sid);
      }
    }
  }
  next();
}

export function requireAuth(req, _res, next) {
  if (!req.user) return next(new HttpError(401, 'يرجى تسجيل الدخول'));
  next();
}

export function requireOwner(req, _res, next) {
  if (req.user?.role !== 'owner') return next(new HttpError(403, 'بس صاحب الحساب فيه يعمل هالشي'));
  next();
}

/** Everything outside the account pages waits until a new account's e-mail address is confirmed. */
export function requireVerified(req, _res, next) {
  if (req.user?.verifyRequired) return next(new HttpError(403, 'verify_email'));
  next();
}

// Simple CSRF guard: state-changing requests must carry a custom header,
// which cross-site forms cannot set.
export function csrfGuard(req, _res, next) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  if (req.get('x-gt') !== '1') return next(new HttpError(403, 'طلب مرفوض'));
  next();
}

const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: Number(process.env.AUTH_RATE_LIMIT || 10),
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'محاولات كتيرة، جرّب بعد ربع ساعة' },
});

// Steps of a logged-in person on their own account (two-step login, confirmation e-mail): counted per person.
const accountLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: Number(process.env.ACCOUNT_RATE_LIMIT || 30),
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => `u:${req.user?.id || 'anon'}`,
  message: { error: 'محاولات كتيرة، جرّب بعد ربع ساعة' },
});

const EMAIL_RE = /^[^\s@<>(),;:"[\]]+@[^\s@<>(),;:"[\]]+\.[^\s@<>(),;:"[\]]{2,}$/;

function validatePassword(pw) {
  if (typeof pw !== 'string' || pw.length < 8) throw new HttpError(400, 'كلمة السر لازم تكون ٨ أحرف على الأقل');
  if (pw.length > 200) throw new HttpError(400, 'كلمة السر طويلة كتير');
}
function validEmail(raw) {
  const email = str(raw, 120).toLowerCase();
  if (!EMAIL_RE.test(email)) throw new HttpError(400, 'الإيميل مو صحيح');
  return email;
}

export const signupEnabled = () => process.env.SIGNUP_DISABLED !== '1';

export const authRouter = Router();

authRouter.get('/state', wrap(async (req, res) => {
  // Someone still logged in to a company that was archived meanwhile: bring it back before answering
  if (req.tenant?.status === 'archived') {
    await restoreTenant(req.tenant.id);
    req.tenant = getTenant(req.tenant.id);
  }
  res.json({
    user: req.user ? {
      id: req.user.id, name: req.user.name, email: req.user.email, role: req.user.role, isAdmin: req.user.isAdmin, adminPending: req.user.adminPending,
      permissions: req.user.permissions, needsVerify: req.user.verifyRequired, twoFactor: req.user.twoFactor,
      readOnly: req.user.role === 'accountant',
      lang: req.user.lang,
      ...(req.user.role === 'worker' ? { login: req.user.login } : {}),
      ...(req.user.role === 'accountant' ? { companies: accountantCompanies(req.user.id), companyId: req.user.tenantId } : {}),
    } : null,
    // a worker learns the company's name and whether it is open, nothing about its subscription
    tenant: !req.tenant ? null : req.user?.role === 'worker'
      ? (({ id, name, access, status, features }) => ({ id, name, access, status, features: features.filter((f) => f === 'time') }))(tenantSummary(req.tenant))
      : tenantSummary(req.tenant),
    flags: {
      signup: signupEnabled(),
      emailVerification: emailVerificationOn(),
      maxUsers: MAX_USERS(),
      microsoftMail: Boolean(process.env.MS_CLIENT_ID && process.env.MS_CLIENT_SECRET),
      avvVersion: AVV_VERSION,
      termsVersion: TERMS_VERSION,
      billing: billingEnabled(),
      ai: aiEnabled(),
      pushKey: vapidKeys().publicKey,
      appName: APP_NAME,
      supportEmail: process.env.SUPPORT_EMAIL || '',
      price: process.env.PRICE_LABEL || '99 €',
      // the three packages as the front page shows them (labels only; the amounts live at Stripe)
      packages: plansEnabled() ? { ...planLabels(), included: includedWorkers(), yearly: yearlyEnabled(), seats: workerSeatsSold(), users: { start: usersOfPlan('start'), business: usersOfPlan('business'), team: usersOfPlan('team') }, aiDocs: Number(process.env.AI_DOCS_START || 5) } : null,
      // Company behind the service, for Impressum / privacy policy / terms
      operator: {
        name: process.env.LEGAL_NAME || '',
        address: process.env.LEGAL_ADDRESS || '',
        email: process.env.LEGAL_EMAIL || process.env.SUPPORT_EMAIL || '',
        phone: process.env.LEGAL_PHONE || '',
        representative: process.env.LEGAL_REPRESENTATIVE || '',
        register: process.env.LEGAL_REGISTER || '',
        vatId: process.env.LEGAL_VAT_ID || '',
        // optional: the business identification number (W-IdNr.), who sends the system e-mails, the data protection authority
        wId: process.env.LEGAL_W_ID || '',
        mailProvider: process.env.LEGAL_MAIL_PROVIDER || '',
        supervisory: process.env.LEGAL_SUPERVISORY || '',
      },
      // figures the legal texts quote
      legal: { trialDays: TRIAL_DAYS, storageGb: Number(process.env.STORAGE_LIMIT_GB || 2), archiveDays: Number(process.env.ARCHIVE_AFTER_DAYS || 90) },
    },
  });
}));

authRouter.post('/signup', authLimiter, wrap(async (req, res) => {
  if (!signupEnabled()) throw new HttpError(403, 'التسجيل مسكّر حالياً');
  const company = str(req.body.company, 120);
  const name = str(req.body.name, 80);
  const email = validEmail(req.body.email);
  if (company.length < 2) throw new HttpError(400, 'اكتب اسم الشركة');
  if (name.length < 2) throw new HttpError(400, 'اكتب اسمك');
  validatePassword(req.body.password);
  // one tick covers the terms, the privacy policy and the data processing agreement (Art. 28 GDPR)
  if (req.body.acceptTerms !== true) throw new HttpError(400, 'لازم توافق على الشروط وسياسة الخصوصية');
  // the offer is for businesses only (net prices, no consumer contract): the person confirms to act as one
  if (req.body.business !== true) throw new HttpError(400, 'البرنامج للشركات والمستقلين بس. أكّد إنك عم تسجّل كصاحب عمل');
  if (pdb.prepare('SELECT 1 FROM users WHERE email = ?').get(email)) throw new HttpError(400, 'هالإيميل مستعمل. سجّل دخول أو غيّر كلمة السر');
  const lang = cleanLang(req.body.lang);
  const taxMode = req.body.taxMode === 'kleinunternehmer' ? 'kleinunternehmer' : 'standard';
  const country = COUNTRIES[req.body.country] ? req.body.country : 'DE';
  const passwordHash = await hashPassword(req.body.password);
  if (pdb.prepare('SELECT 1 FROM users WHERE email = ?').get(email)) throw new HttpError(400, 'هالإيميل مستعمل. سجّل دخول أو غيّر كلمة السر');
  const ids = createTenant({
    company, name, email, lang,
    passwordHash,
    seed: () => seedSettings({ company, owner: name, email, taxMode, country, hasRegister: req.body.hasRegister === true || req.body.hasRegister === 'true', timezone: str(req.body.timezone, 64) }),
  });
  pdb.prepare('UPDATE tenants SET avv_accepted_at = ?, avv_version = ?, avv_accepted_by = ?, business_confirmed_at = ?, terms_version = ? WHERE id = ?').run(nowIso(), AVV_VERSION, email, nowIso(), TERMS_VERSION, ids.tenantId);
  createSession(req, res, ids.userId);
  let verify = false;
  if (emailVerificationOn()) {
    // The account works once the link in the e-mail was opened. If the e-mail cannot be sent at all (mail server
    // down), nobody is locked out: the account opens without the check and the failure is logged for the operator.
    pdb.prepare('UPDATE users SET verify_required = 1 WHERE id = ?').run(ids.userId);
    verify = await sendVerification({ id: ids.userId, name, email }, { welcome: company });
    if (!verify) {
      pdb.prepare('UPDATE users SET verify_required = 0 WHERE id = ?').run(ids.userId);
      console.error(`[auth] confirmation e-mail to a new account could not be sent (company ${ids.tenantId}); opened without it`);
    }
  } else {
    sendPlatformMail({
      to: email,
      subject: `${APP_NAME}: أهلاً فيك – Willkommen`,
      text: `أهلاً ${name}،\n\nحساب «${company}» جاهز، وعندك ١٤ يوم تجربة مجانية.\n${APP_URL}\n\n—\n\nHallo ${name},\n\nIhr Konto für „${company}“ ist bereit. Sie können ${APP_NAME} 14 Tage kostenlos testen.\n${APP_URL}\n`,
    }).catch(() => null);
  }
  res.json({ ok: true, verify });
}));

// ───────────── Confirming the e-mail address of a new account ─────────────
/** On when the platform can send e-mail (SMTP set up); REQUIRE_EMAIL_VERIFICATION=0 switches it off. */
export function emailVerificationOn() {
  return process.env.REQUIRE_EMAIL_VERIFICATION !== '0' && platformMailReady();
}

const VERIFY_HOURS = 48;
/** Sends the link (a new one every time; older links of the user stop working). Returns whether the e-mail left. */
async function sendVerification(user, { welcome = '' } = {}) {
  const token = crypto.randomBytes(32).toString('base64url');
  pdb.prepare('DELETE FROM email_verifications WHERE user_id = ?').run(user.id);
  pdb.prepare('INSERT INTO email_verifications (token_hash, user_id, email, expires_at) VALUES (?,?,?,?)')
    .run(hashToken(token), user.id, user.email, new Date(Date.now() + VERIFY_HOURS * 3600_000).toISOString());
  const link = `${APP_URL}/verify?token=${encodeURIComponent(token)}`;
  const hello = welcome ? `حساب «${welcome}» جاهز، وعندك ١٤ يوم تجربة مجانية. ` : '';
  const helloDe = welcome ? `Ihr Konto für „${welcome}“ ist bereit, Sie können ${APP_NAME} 14 Tage kostenlos testen. ` : '';
  return sendPlatformMail({
    to: user.email,
    subject: `${APP_NAME}: أكّد إيميلك – E-Mail-Adresse bestätigen`,
    text: `أهلاً ${user.name}،\n\n${hello}باقي خطوة وحدة: افتح هالرابط لتأكّد إيميلك (صالح ليومين):\n${link}\n\nإذا ما سجّلت عنا، تجاهل هالإيميل.\n\n—\n\nHallo ${user.name},\n\n${helloDe}Bitte bestätigen Sie Ihre E-Mail-Adresse über diesen Link (48 Stunden gültig):\n${link}\n\nFalls Sie sich nicht registriert haben, ignorieren Sie diese E-Mail.\n`,
  });
}

/** The link from the e-mail. Works in any browser (the phone's mail app often opens another one than the app). */
authRouter.post('/verify', authLimiter, wrap((req, res) => {
  const token = str(req.body.token, 200);
  const row = token ? pdb.prepare('SELECT * FROM email_verifications WHERE token_hash = ?').get(hashToken(token)) : null;
  if (!row || row.expires_at < nowIso()) throw new HttpError(400, 'الرابط انتهى أو مستعمل. اطلب رابط جديد');
  const user = pdb.prepare('SELECT id, email FROM users WHERE id = ?').get(row.user_id);
  // the address was changed after this link went out: only the newest link counts
  if (!user || user.email.toLowerCase() !== row.email.toLowerCase()) throw new HttpError(400, 'الرابط انتهى أو مستعمل. اطلب رابط جديد');
  pdb.transaction(() => {
    pdb.prepare('UPDATE users SET email_verified_at = COALESCE(email_verified_at, ?), verify_required = 0 WHERE id = ?').run(nowIso(), user.id);
    pdb.prepare('DELETE FROM email_verifications WHERE user_id = ?').run(user.id);
  })();
  res.json({ ok: true, email: user.email });
}));

authRouter.post('/verify/resend', requireAuth, accountLimiter, wrap(async (req, res) => {
  if (!req.user.verifyRequired) return res.json({ ok: true, verified: true });
  const last = pdb.prepare('SELECT created_at FROM email_verifications WHERE user_id = ? ORDER BY created_at DESC LIMIT 1').get(req.user.id);
  if (last && Date.now() - Date.parse(last.created_at) < 60_000) throw new HttpError(429, 'بعتنالك الإيميل هلق. استنى دقيقة وجرّب كمان مرة');
  const sent = await sendVerification(req.user);
  if (!sent) throw new HttpError(502, 'ما قدرنا نبعت الإيميل. جرّب بعد شوي');
  res.json({ ok: true });
}));

/** Typed the wrong address at sign-up: change it (with the password) and get a new link. */
authRouter.post('/verify/email', requireAuth, accountLimiter, wrap(async (req, res) => {
  if (!req.user.verifyRequired) throw new HttpError(400, 'الإيميل متأكد من قبل');
  const email = validEmail(req.body.email);
  const user = pdb.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id);
  if (!(await checkPassword(req.body.password, user.password_hash))) throw new HttpError(400, 'كلمة السر غلط');
  if (email !== user.email.toLowerCase() && pdb.prepare('SELECT 1 FROM users WHERE email = ?').get(email)) throw new HttpError(400, 'هالإيميل مستعمل');
  pdb.prepare('UPDATE users SET email = ? WHERE id = ?').run(email, user.id);
  const sent = await sendVerification({ id: user.id, name: user.name, email });
  if (!sent) throw new HttpError(502, 'ما قدرنا نبعت الإيميل. جرّب بعد شوي');
  res.json({ ok: true, email });
}));

/** Any signed-in person: the language of the screens, so e-mails and notifications follow it. */
authRouter.post('/lang', requireAuth, wrap((req, res) => {
  if (!isUiLang(req.body?.lang)) throw new HttpError(400, 'طلب غير صحيح');
  pdb.prepare('UPDATE users SET lang = ? WHERE id = ?').run(req.body.lang, req.user.id);
  res.json({ ok: true, lang: req.body.lang });
}));

authRouter.post('/login', authLimiter, wrap(async (req, res) => {
  // the office logs in with an e-mail address, a worker with the login name on their invitation
  const email = str(req.body.email, 120).toLowerCase();
  // too many wrong passwords for this address (from any number of places): locked for a while, the password is not even tried
  if (email && failedLogins(email) >= LOCK_AFTER()) {
    logSecurity('login_blocked', { email, ip: req.ip });
    throw new HttpError(429, 'محاولات غلط كتيرة لهالحساب. جرّب بعد ربع ساعة، أو اعمل كلمة سر جديدة من «نسيت كلمة السر»');
  }
  const user = email.includes('@') ? pdb.prepare('SELECT * FROM users WHERE email = ?').get(email)
    : email ? pdb.prepare('SELECT * FROM users WHERE login = ? COLLATE NOCASE').get(email) : null;
  const ok = await checkPassword(req.body.password, user ? user.password_hash : DUMMY_HASH) && !!user;
  if (!ok) {
    logSecurity('login_failed', { email, ip: req.ip, userId: user?.id ?? null, tenantId: user?.tenant_id ?? null, detail: user ? 'password' : 'unknown address' });
    throw new HttpError(401, 'الإيميل أو كلمة السر غلط');
  }
  clearFailedLogins(email);
  const tenant = getTenant(user.tenant_id);
  if (!tenant || tenant.deleted_at) throw new HttpError(401, 'الإيميل أو كلمة السر غلط');
  if (tenant.status === 'archiving') throw new HttpError(503, 'عم نجهّز الحساب، جرّب بعد دقيقة');
  // A company that was archived after months without use comes back as it was.
  if (tenant.status === 'archived') await restoreTenant(tenant.id);
  pdb.prepare('DELETE FROM sessions WHERE expires_at < ?').run(nowIso());
  pdb.prepare('DELETE FROM login_tickets WHERE expires_at < ?').run(nowIso());
  dropOrphanPush();
  if (user.totp_enabled_at) {
    // Password was right; the session starts only after the code of the authenticator app (5 minutes, 5 tries).
    const ticket = crypto.randomBytes(32).toString('base64url');
    pdb.prepare('INSERT INTO login_tickets (id, user_id, expires_at) VALUES (?,?,?)').run(hashToken(ticket), user.id, new Date(Date.now() + 5 * 60_000).toISOString());
    return res.json({ ok: true, twoFactor: true, ticket });
  }
  createSession(req, res, user.id, { worker: user.role === 'worker' });
  res.json({ ok: true });
}));

/** Checks a code of the authenticator app, or one of the one-time recovery codes (which is then used up). */
function checkSecondStep(user, typed) {
  const code = String(typed || '').trim();
  if (!code || !user.totp_secret) return false;
  if (/^\d{6}$/.test(code.replace(/\s/g, ''))) {
    let secret;
    try { secret = decrypt(user.totp_secret); } catch { return false; }
    const step = verifyCode(secret, code, { lastStep: user.totp_last_step });
    if (step === null) return false;
    pdb.prepare('UPDATE users SET totp_last_step = ? WHERE id = ?').run(step, user.id);
    return true;
  }
  let list = [];
  try { list = JSON.parse(user.totp_recovery || '[]'); } catch { list = []; }
  const h = hashRecovery(code);
  if (!list.includes(h)) return false;
  pdb.prepare('UPDATE users SET totp_recovery = ? WHERE id = ?').run(JSON.stringify(list.filter((x) => x !== h)), user.id);
  return true;
}

authRouter.post('/login/2fa', authLimiter, wrap(async (req, res) => {
  const id = hashToken(str(req.body.ticket, 200));
  const t = pdb.prepare('SELECT * FROM login_tickets WHERE id = ?').get(id);
  if (!t || t.expires_at < nowIso() || t.attempts >= 5) {
    if (t) pdb.prepare('DELETE FROM login_tickets WHERE id = ?').run(id);
    throw new HttpError(401, 'انتهى الوقت. سجّل دخول من جديد');
  }
  pdb.prepare('UPDATE login_tickets SET attempts = attempts + 1 WHERE id = ?').run(id);
  const user = pdb.prepare('SELECT * FROM users WHERE id = ?').get(t.user_id);
  if (!user || !checkSecondStep(user, req.body.code)) {
    logSecurity('2fa_failed', { email: user?.email, ip: req.ip, userId: user?.id ?? null, tenantId: user?.tenant_id ?? null });
    throw new HttpError(401, 'الرمز غلط. جرّب الرمز الجديد من التطبيق');
  }
  pdb.prepare('DELETE FROM login_tickets WHERE id = ?').run(id);
  createSession(req, res, user.id);
  res.json({ ok: true });
}));

authRouter.post('/logout', (req, res) => {
  if (req.sessionId) {
    pdb.prepare('DELETE FROM sessions WHERE id = ?').run(req.sessionId);
    // this device must not keep showing the company's reminders
    pdb.prepare('DELETE FROM push_subscriptions WHERE session_id = ?').run(req.sessionId);
  }
  res.setHeader('Set-Cookie', `${COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`);
  res.json({ ok: true });
});

/**
 * Moving from the single-company app on the same disk: with LEGACY_IMPORT_EMAIL set, the server itself turns the old
 * data into one company owned by that address when it starts — never through a sign-up, so nobody else can claim it
 * by typing the address first. The owner then sets the password with "forgot password": only that inbox gets in.
 */
export async function importLegacyIfConfigured() {
  const email = String(process.env.LEGACY_IMPORT_EMAIL || '').trim().toLowerCase();
  if (!email || !legacyDataPresent()) return null;
  if (pdb.prepare('SELECT 1 FROM users WHERE email = ?').get(email)) {
    console.error(`[legacy] ${email} has an account already – the old data was NOT imported`);
    return null;
  }
  const company = str(process.env.LEGACY_IMPORT_COMPANY, 120) || 'Go.Trend';
  const name = str(process.env.LEGACY_IMPORT_NAME, 80) || company;
  const ids = createTenant({
    company, name, email, legacy: true,
    passwordHash: await hashPassword(crypto.randomBytes(24).toString('base64url')),
    seed: ({ adopted }) => (adopted ? keepLegacySettings({ company, owner: name, email }) : seedSettings({ company, owner: name, email, taxMode: 'kleinunternehmer' })),
  });
  console.log(`[legacy] the old data is now company ${ids.tenantId}; ${email} sets the password with “forgot password”`);
  return ids;
}

// ───────────── Forgotten password ─────────────
authRouter.post('/forgot', authLimiter, wrap(async (req, res) => {
  const email = str(req.body.email, 120).toLowerCase();
  const user = pdb.prepare('SELECT id, name FROM users WHERE email = ?').get(email);
  if (user) {
    const token = crypto.randomBytes(32).toString('base64url');
    pdb.prepare('DELETE FROM password_resets WHERE user_id = ?').run(user.id);
    pdb.prepare('INSERT INTO password_resets (token_hash, user_id, expires_at) VALUES (?,?,?)')
      .run(hashToken(token), user.id, new Date(Date.now() + RESET_MINUTES * 60_000).toISOString());
    logSecurity('reset_requested', { email, ip: req.ip, userId: user.id });
    const link = `${APP_URL}/reset?token=${encodeURIComponent(token)}`;
    await sendPlatformMail({
      to: email,
      subject: `${APP_NAME}: كلمة سر جديدة – Neues Passwort`,
      text: `أهلاً ${user.name}،\n\nلتعمل كلمة سر جديدة افتح هالرابط (صالح لنص ساعة):\n${link}\n\nإذا ما طلبت هالشي، تجاهل هالإيميل.\n\n—\n\nÜber diesen Link (30 Minuten gültig) legen Sie ein neues Passwort fest:\n${link}\n`,
    });
  }
  // Same answer whether the address exists or not
  res.json({ ok: true });
}));

authRouter.post('/reset', authLimiter, wrap(async (req, res) => {
  const token = str(req.body.token, 200);
  validatePassword(req.body.password);
  const row = pdb.prepare('SELECT * FROM password_resets WHERE token_hash = ?').get(hashToken(token));
  if (!row || row.used_at || row.expires_at < nowIso()) throw new HttpError(400, 'الرابط انتهى أو مستعمل. اطلب رابط جديد');
  const hash = await hashPassword(req.body.password);
  const used = pdb.transaction(() => {
    // single use, also when the link is opened twice at the same moment
    if (!pdb.prepare('UPDATE password_resets SET used_at = ? WHERE token_hash = ? AND used_at IS NULL').run(nowIso(), row.token_hash).changes) return false;
    // the link reached this inbox, so the address belongs to whoever opened it
    pdb.prepare('UPDATE users SET password_hash = ?, email_verified_at = COALESCE(email_verified_at, ?) WHERE id = ?').run(hash, nowIso(), row.user_id);
    pdb.prepare('DELETE FROM sessions WHERE user_id = ?').run(row.user_id);
    return true;
  })();
  if (!used) throw new HttpError(400, 'الرابط انتهى أو مستعمل. اطلب رابط جديد');
  dropOrphanPush();
  const owner = pdb.prepare('SELECT email, tenant_id FROM users WHERE id = ?').get(row.user_id);
  if (owner) { clearFailedLogins(owner.email); logSecurity('password_reset', { email: owner.email, ip: req.ip, userId: row.user_id, tenantId: owner.tenant_id }); }
  // the link proves the inbox, so the address counts as confirmed from now on
  pdb.prepare('UPDATE users SET verify_required = 0 WHERE id = ?').run(row.user_id);
  pdb.prepare('DELETE FROM email_verifications WHERE user_id = ?').run(row.user_id);
  // With two-step login the new password alone is not enough: the person logs in and types the code as usual.
  if (pdb.prepare('SELECT totp_enabled_at FROM users WHERE id = ?').get(row.user_id)?.totp_enabled_at) return res.json({ ok: true, login: true });
  createSession(req, res, row.user_id);
  res.json({ ok: true });
}));

// ───────────── Logged-in account ─────────────
authRouter.post('/password', requireAuth, accountLimiter, wrap(async (req, res) => {
  const user = pdb.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id);
  if (!(await checkPassword(req.body.current, user.password_hash))) {
    logSecurity('password_wrong', { email: user.email, ip: req.ip, userId: user.id, tenantId: user.tenant_id });
    throw new HttpError(400, 'كلمة السر الحالية غلط');
  }
  validatePassword(req.body.password);
  pdb.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(await hashPassword(req.body.password), user.id);
  // sign out all other sessions (and their devices' notifications)
  pdb.prepare('DELETE FROM sessions WHERE user_id = ? AND id != ?').run(user.id, req.sessionId);
  dropOrphanPush();
  logSecurity('password_changed', { email: user.email, ip: req.ip, userId: user.id, tenantId: user.tenant_id });
  res.json({ ok: true });
}));

// ───────────── Two-step login (authenticator app) ─────────────
authRouter.get('/2fa', requireAuth, (req, res) => {
  const u = pdb.prepare('SELECT totp_enabled_at, totp_recovery FROM users WHERE id = ?').get(req.user.id);
  let left = 0;
  try { left = JSON.parse(u.totp_recovery || '[]').length; } catch { left = 0; }
  res.json({ enabled: !!u.totp_enabled_at, since: u.totp_enabled_at, recoveryLeft: u.totp_enabled_at ? left : 0 });
});

/** Step 1: a new secret as QR code. Nothing is switched on until a code from the app proves the phone has it. */
authRouter.post('/2fa/setup', requireAuth, accountLimiter, wrap(async (req, res) => {
  const u = pdb.prepare('SELECT totp_enabled_at FROM users WHERE id = ?').get(req.user.id);
  if (u.totp_enabled_at) throw new HttpError(400, 'التحقق بخطوتين مفعّل من قبل');
  const secret = newSecret();
  pdb.prepare('UPDATE users SET totp_secret = ?, totp_recovery = NULL, totp_last_step = NULL WHERE id = ?').run(encrypt(secret), req.user.id);
  const url = otpauthUrl({ secret, account: req.user.email, issuer: APP_NAME });
  const qr = await QRCode.toDataURL(url, { errorCorrectionLevel: 'M', margin: 1, width: 440 });
  res.json({ secret, qr, url });
}));

/** Step 2: the first code from the app switches it on. The recovery codes are shown this one time only. */
authRouter.post('/2fa/enable', requireAuth, accountLimiter, wrap((req, res) => {
  const u = pdb.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id);
  if (u.totp_enabled_at) throw new HttpError(400, 'التحقق بخطوتين مفعّل من قبل');
  if (!u.totp_secret) throw new HttpError(400, 'ابدأ الإعداد من جديد');
  let secret;
  try { secret = decrypt(u.totp_secret); } catch { throw new HttpError(400, 'ابدأ الإعداد من جديد'); }
  const step = verifyCode(secret, req.body.code);
  if (step === null) throw new HttpError(400, 'الرمز غلط. جرّب الرمز الجديد من التطبيق');
  const codes = newRecoveryCodes();
  pdb.prepare('UPDATE users SET totp_enabled_at = ?, totp_last_step = ?, totp_recovery = ? WHERE id = ?')
    .run(nowIso(), step, JSON.stringify(codes.map(hashRecovery)), u.id);
  // every other device has to log in again, now with the code
  pdb.prepare('DELETE FROM sessions WHERE user_id = ? AND id != ?').run(u.id, req.sessionId);
  dropOrphanPush();
  res.json({ ok: true, recoveryCodes: codes });
}));

authRouter.post('/2fa/disable', requireAuth, accountLimiter, wrap(async (req, res) => {
  const u = pdb.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id);
  if (!u.totp_enabled_at) return res.json({ ok: true });
  if (!(await checkPassword(req.body.password, u.password_hash))) throw new HttpError(400, 'كلمة السر غلط');
  if (!checkSecondStep(u, req.body.code)) throw new HttpError(400, 'الرمز غلط. جرّب الرمز الجديد من التطبيق');
  pdb.prepare('UPDATE users SET totp_secret = NULL, totp_enabled_at = NULL, totp_recovery = NULL, totp_last_step = NULL WHERE id = ?').run(u.id);
  logSecurity('2fa_disabled', { email: u.email, ip: req.ip, userId: u.id, tenantId: u.tenant_id });
  res.json({ ok: true });
}));

// ───────────── Data processing agreement (companies from before it existed accept it once) ─────────────
authRouter.post('/accept-avv', requireAuth, requireOwner, wrap((req, res) => {
  if (req.body.accept !== true) throw new HttpError(400, 'لازم توافق لتكمل');
  pdb.prepare('UPDATE tenants SET avv_accepted_at = ?, avv_version = ?, avv_accepted_by = ? WHERE id = ?').run(nowIso(), AVV_VERSION, req.user.email, req.tenant.id);
  res.json({ ok: true, version: AVV_VERSION });
}));

// ───────────── Team: the owner adds up to two people and decides what each one sees ─────────────
authRouter.get('/users', requireAuth, requireOwner, (req, res) => {
  const rows = pdb.prepare("SELECT id, name, email, role, created_at, last_login_at, permissions, totp_enabled_at FROM users WHERE tenant_id = ? AND role IN ('owner','member') ORDER BY role = 'owner' DESC, id").all(req.user.tenantId);
  res.json({
    max: maxUsers(req.tenant),
    accountants: accountantsOf(req.user.tenantId),
    maxAccountants: MAX_ACCOUNTANTS(),
    areas: PERMISSIONS,
    defaults: DEFAULT_MEMBER_PERMISSIONS,
    users: rows.map((u) => ({
      id: u.id, name: u.name, email: u.email, role: u.role, created_at: u.created_at, last_login_at: u.last_login_at,
      permissions: permissionsOf(u), twoFactor: !!u.totp_enabled_at,
    })),
  });
});

authRouter.post('/users', requireAuth, requireOwner, wrap(async (req, res) => {
  const name = str(req.body.name, 80);
  const email = validEmail(req.body.email);
  if (!name) throw new HttpError(400, 'الاسم والإيميل مطلوبين');
  validatePassword(req.body.password);
  if (pdb.prepare('SELECT 1 FROM users WHERE email = ?').get(email)) throw new HttpError(400, 'هالإيميل مستعمل');
  const count = pdb.prepare("SELECT COUNT(*) AS c FROM users WHERE tenant_id = ? AND role IN ('owner','member')").get(req.user.tenantId).c;
  if (count >= maxUsers(req.tenant)) throw new HttpError(400, 'وصلت للحد الأقصى من المستخدمين');
  // what the owner ticked; nothing sent = the everyday areas without the company's figures
  const permissions = req.body.permissions === undefined ? DEFAULT_MEMBER_PERMISSIONS : cleanPermissions(req.body.permissions);
  const hash = await hashPassword(req.body.password);
  if (pdb.prepare('SELECT 1 FROM users WHERE email = ?').get(email)) throw new HttpError(400, 'هالإيميل مستعمل');
  const lang = pdb.prepare('SELECT lang FROM users WHERE id = ?').get(req.user.id)?.lang || 'ar';
  const info = pdb.prepare('INSERT INTO users (tenant_id, name, email, password_hash, role, permissions, lang) VALUES (?,?,?,?,?,?,?)')
    .run(req.user.tenantId, name, email, hash, 'member', JSON.stringify(permissions), lang);
  res.json({ id: Number(info.lastInsertRowid), permissions });
}));

/** Change a member: name, what they may see, or a new password (which signs them out everywhere). */
authRouter.put('/users/:id', requireAuth, requireOwner, wrap(async (req, res) => {
  const id = Number(req.params.id);
  const member = pdb.prepare("SELECT * FROM users WHERE id = ? AND tenant_id = ? AND role = 'member'").get(id, req.user.tenantId);
  if (!member) throw new HttpError(404, 'المستخدم مو موجود');
  if (req.body.name !== undefined) {
    const name = str(req.body.name, 80);
    if (name.length < 2) throw new HttpError(400, 'اكتب اسمك');
    pdb.prepare('UPDATE users SET name = ? WHERE id = ?').run(name, id);
  }
  if (req.body.permissions !== undefined) {
    pdb.prepare('UPDATE users SET permissions = ? WHERE id = ?').run(JSON.stringify(cleanPermissions(req.body.permissions)), id);
  }
  if (req.body.password) {
    validatePassword(req.body.password);
    pdb.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(await hashPassword(req.body.password), id);
    pdb.prepare('DELETE FROM sessions WHERE user_id = ?').run(id);
    dropOrphanPush();
  }
  // the owner can switch a member's two-step login off (lost phone); the member sets it up again
  if (req.body.resetTwoFactor === true) {
    pdb.prepare('UPDATE users SET totp_secret = NULL, totp_enabled_at = NULL, totp_recovery = NULL, totp_last_step = NULL WHERE id = ?').run(id);
  }
  const u = pdb.prepare('SELECT id, name, email, role, permissions, totp_enabled_at FROM users WHERE id = ?').get(id);
  res.json({ id: u.id, name: u.name, email: u.email, role: u.role, permissions: permissionsOf(u), twoFactor: !!u.totp_enabled_at });
}));

authRouter.delete('/users/:id', requireAuth, requireOwner, wrap((req, res) => {
  const id = Number(req.params.id);
  if (id === req.user.id) throw new HttpError(400, 'ما فيك تحذف حسابك');
  const r = pdb.prepare("DELETE FROM users WHERE id = ? AND tenant_id = ? AND role = 'member'").run(id, req.user.tenantId);
  if (!r.changes) throw new HttpError(404, 'المستخدم مو موجود');
  pdb.prepare('DELETE FROM push_subscriptions WHERE user_id = ?').run(id);
  res.json({ ok: true });
}));

// ───────────── The accountant: invited by e-mail, free, reads and downloads, changes nothing ─────────────
function accountantsOf(tenantId) {
  return pdb.prepare(`SELECT u.id, u.name, u.email, u.last_login_at, u.email_verified_at, a.created_at FROM accountant_access a
    JOIN users u ON u.id = a.user_id WHERE a.tenant_id = ? ORDER BY a.created_at`).all(tenantId)
    .map((u) => ({ id: u.id, name: u.name, email: u.email, last_login_at: u.last_login_at, created_at: u.created_at, accepted: !!u.email_verified_at }));
}

/** The invitation: a link to set the password (or, for an accountant who already has one, a note about the new company). */
async function sendAccountantInvite(user, tenant, owner, { newAccount }) {
  let link = `${APP_URL}/login`;
  if (newAccount) {
    const token = crypto.randomBytes(32).toString('base64url');
    pdb.prepare('DELETE FROM password_resets WHERE user_id = ?').run(user.id);
    pdb.prepare('INSERT INTO password_resets (token_hash, user_id, expires_at) VALUES (?,?,?)')
      .run(hashToken(token), user.id, new Date(Date.now() + INVITE_DAYS * 86400_000).toISOString());
    link = `${APP_URL}/reset?token=${encodeURIComponent(token)}&invite=1`;
  }
  const de = newAccount
    ? `Guten Tag ${user.name},\n\n${owner.name} von „${tenant.name}“ lädt Sie als Steuerberater/in in ${APP_NAME} ein. Sie sehen dort Belege, Rechnungen, Kassenbuch, Mitarbeiter und die Monatspakete (DATEV) und können alles herunterladen – kostenlos, nur lesend.\n\nÜber diesen Link legen Sie Ihr Passwort fest (${INVITE_DAYS} Tage gültig):\n${link}\n`
    : `Guten Tag ${user.name},\n\n${owner.name} hat Ihnen Zugriff auf „${tenant.name}“ in ${APP_NAME} gegeben. Melden Sie sich wie gewohnt an und wählen Sie oben die Firma:\n${link}\n`;
  const ar = newAccount
    ? `أهلاً ${user.name}،\n\n${owner.name} من «${tenant.name}» عازمك كمحاسب على ${APP_NAME}. بتشوف الإيصالات والفواتير ودفتر الصندوق والموظفين وملفات الشهر وبتنزّلها، مجاناً وللقراءة بس.\n\nاعمل كلمة السر من هالرابط (صالح ${INVITE_DAYS} أيام):\n${link}\n`
    : `أهلاً ${user.name}،\n\n${owner.name} عطاك دخول على «${tenant.name}». سجّل دخول عادي واختار الشركة من فوق:\n${link}\n`;
  return sendPlatformMail({ to: user.email, subject: `${APP_NAME}: ${tenant.name} – Zugang für Steuerberater`, text: `${de}\n—\n\n${ar}` });
}

authRouter.post('/accountants', requireAuth, requireOwner, accountLimiter, wrap(async (req, res) => {
  const name = str(req.body.name, 80);
  const email = validEmail(req.body.email);
  if (name.length < 2) throw new HttpError(400, 'اكتب اسم المحاسب أو المكتب');
  const tenant = getTenant(req.user.tenantId);
  const have = accountantsOf(tenant.id);
  if (have.some((a) => a.email.toLowerCase() === email)) throw new HttpError(400, 'هالمحاسب عندو دخول من قبل');
  if (have.length >= MAX_ACCOUNTANTS()) throw new HttpError(400, 'وصلت للحد الأقصى من المحاسبين');
  const existing = pdb.prepare('SELECT * FROM users WHERE email = ?').get(email);
  if (existing && existing.role !== 'accountant') throw new HttpError(400, 'هالإيميل مستعمل لحساب عادي. استعمل إيميل تاني للمحاسب');
  let user = existing;
  if (!user) {
    // no password yet: an unguessable one, replaced through the invitation link
    const hash = await hashPassword(crypto.randomBytes(32).toString('hex'));
    if (pdb.prepare('SELECT 1 FROM users WHERE email = ?').get(email)) throw new HttpError(400, 'هالإيميل مستعمل');
    const id = pdb.transaction(() => {
      const info = pdb.prepare("INSERT INTO users (tenant_id, name, email, password_hash, role, lang) VALUES (?,?,?,?,'accountant','de')").run(tenant.id, name, email, hash);
      const uid = Number(info.lastInsertRowid);
      pdb.prepare('INSERT INTO accountant_access (user_id, tenant_id, invited_by) VALUES (?,?,?)').run(uid, tenant.id, req.user.id);
      return uid;
    })();
    user = pdb.prepare('SELECT * FROM users WHERE id = ?').get(id);
  } else {
    pdb.prepare('INSERT OR IGNORE INTO accountant_access (user_id, tenant_id, invited_by) VALUES (?,?,?)').run(user.id, tenant.id, req.user.id);
  }
  const sent = await sendAccountantInvite(user, tenant, req.user, { newAccount: !existing });
  res.json({ ok: true, sent, accountants: accountantsOf(tenant.id) });
}));

authRouter.post('/accountants/:id/resend', requireAuth, requireOwner, accountLimiter, wrap(async (req, res) => {
  const user = pdb.prepare(`SELECT u.* FROM users u JOIN accountant_access a ON a.user_id = u.id WHERE u.id = ? AND a.tenant_id = ?`).get(Number(req.params.id), req.user.tenantId);
  if (!user) throw new HttpError(404, 'المحاسب مو موجود');
  // a new link only while the accountant has never set a password; afterwards the note is enough
  const sent = await sendAccountantInvite(user, getTenant(req.user.tenantId), req.user, { newAccount: !user.email_verified_at });
  res.json({ ok: true, sent });
}));

authRouter.delete('/accountants/:id', requireAuth, requireOwner, wrap((req, res) => {
  const id = Number(req.params.id);
  const row = pdb.prepare('SELECT 1 FROM accountant_access WHERE user_id = ? AND tenant_id = ?').get(id, req.user.tenantId);
  if (!row) throw new HttpError(404, 'المحاسب مو موجود');
  pdb.transaction(() => removeAccountantAccess(id, req.user.tenantId))();
  dropOrphanPush();
  res.json({ ok: true, accountants: accountantsOf(req.user.tenantId) });
}));

/** An accountant with several client companies opens another one. */
authRouter.post('/switch-company', requireAuth, wrap((req, res) => {
  if (req.user.role !== 'accountant') throw new HttpError(400, 'طلب غير صحيح');
  const id = Number(req.body.tenantId);
  if (!accountantCompanies(req.user.id).some((c) => c.id === id)) throw new HttpError(404, 'الشركة مو موجودة');
  pdb.prepare('UPDATE users SET tenant_id = ? WHERE id = ?').run(id, req.user.id);
  res.json({ ok: true });
}));

// ───────────── Workers: a login that only clocks in and out, made by the company for one employee file ─────────────
// No e-mail address is needed: the owner hands over (or shows as QR code) a one-time code; the worker types it in the
// app, chooses a password and stays logged in on that phone.
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // without 0/O and 1/I
const WORKER_INVITE_DAYS = 7;
const newInviteCode = () => Array.from(crypto.randomBytes(10), (b) => CODE_ALPHABET[b % 32]).join('');
const cleanCode = (raw) => String(raw || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 20);
export const prettyCode = (code) => `${code.slice(0, 5)}-${code.slice(5)}`;

/** A login name from the first name ("lea4821"); names in other alphabets get a neutral one ("w482193"). */
function newLoginName(firstName) {
  const base = String(firstName || '').normalize('NFKD').replace(/[^A-Za-z]/g, '').toLowerCase().slice(0, 12);
  for (let i = 0; i < 50; i++) {
    const n = crypto.randomInt(base ? 1000 : 100000, base ? 10000 : 1000000);
    const login = `${base || 'w'}${n}`;
    if (!pdb.prepare('SELECT 1 FROM users WHERE login = ? COLLATE NOCASE').get(login)) return login;
  }
  return `w${crypto.randomBytes(5).toString('hex')}`;
}

function newWorkerInvite(userId) {
  const code = newInviteCode();
  pdb.prepare('DELETE FROM password_resets WHERE user_id = ?').run(userId);
  pdb.prepare('INSERT INTO password_resets (token_hash, user_id, expires_at) VALUES (?,?,?)')
    .run(hashToken(code), userId, new Date(Date.now() + WORKER_INVITE_DAYS * 86400_000).toISOString());
  return code;
}

/** The worker login of an employee file, if there is one. */
export function workerOf(tenantId, employeeId) {
  const u = pdb.prepare("SELECT id, name, login, lang, last_login_at, email_verified_at, created_at FROM users WHERE tenant_id = ? AND role = 'worker' AND employee_id = ?").get(tenantId, Number(employeeId));
  if (!u) return null;
  const invite = pdb.prepare('SELECT expires_at, used_at FROM password_resets WHERE user_id = ?').get(u.id);
  return {
    id: u.id, login: u.login, lang: u.lang, lastLoginAt: u.last_login_at, joined: !!u.email_verified_at,
    inviteOpen: !!invite && !invite.used_at && invite.expires_at > nowIso(),
  };
}

/**
 * Gives an employee the app (or a fresh code when the phone or the password is gone: all their logins end).
 * Returns the login name and the one-time code; the code is shown this once and never stored readable.
 */
export async function grantWorkerAccess(tenant, employee) {
  let user = pdb.prepare("SELECT * FROM users WHERE tenant_id = ? AND role = 'worker' AND employee_id = ?").get(tenant.id, employee.id);
  const name = `${employee.first_name} ${employee.last_name}`.trim() || 'Mitarbeiter';
  if (!user) {
    if (!hasFeature(tenant, 'time')) throw new HttpError(403, 'هالقسم مو ضمن باقتك الحالية');
    if (workerCount(tenant.id) >= workerLimit(tenant)) throw new HttpError(400, 'وصلت لعدد العمال اللي بباقتك');
    const login = newLoginName(employee.first_name);
    const hash = await hashPassword(crypto.randomBytes(32).toString('hex'));
    const info = pdb.prepare("INSERT INTO users (tenant_id, name, email, password_hash, role, lang, login, employee_id, permissions) VALUES (?,?,?,?,'worker',?,?,?,'[]')")
      .run(tenant.id, name, `${login}@worker.invalid`, hash, 'de', login, employee.id);
    user = pdb.prepare('SELECT * FROM users WHERE id = ?').get(Number(info.lastInsertRowid));
  } else {
    // a new code replaces the password: whoever still holds the old phone is out
    pdb.prepare('UPDATE users SET name = ?, password_hash = ?, email_verified_at = NULL WHERE id = ?').run(name, await hashPassword(crypto.randomBytes(32).toString('hex')), user.id);
    pdb.prepare('DELETE FROM sessions WHERE user_id = ?').run(user.id);
    dropOrphanPush();
  }
  const code = newWorkerInvite(user.id);
  const link = `${APP_URL}/join?code=${code}`;
  const qr = await QRCode.toDataURL(link, { errorCorrectionLevel: 'M', margin: 1, width: 440 });
  return { login: user.login, code: prettyCode(code), link, qr, validDays: WORKER_INVITE_DAYS };
}

/** Takes the app away from an employee: the login and everything signed in with it are gone. */
export function revokeWorkerAccess(tenantId, employeeId) {
  const u = pdb.prepare("SELECT id FROM users WHERE tenant_id = ? AND role = 'worker' AND employee_id = ?").get(tenantId, Number(employeeId));
  if (!u) return false;
  pdb.transaction(() => {
    pdb.prepare('DELETE FROM sessions WHERE user_id = ?').run(u.id);
    pdb.prepare('DELETE FROM push_subscriptions WHERE user_id = ?').run(u.id);
    pdb.prepare('DELETE FROM users WHERE id = ?').run(u.id);
  })();
  return true;
}

function inviteByCode(raw) {
  const code = cleanCode(raw);
  if (code.length !== 10) return null;
  const row = pdb.prepare('SELECT * FROM password_resets WHERE token_hash = ?').get(hashToken(code));
  if (!row || row.used_at || row.expires_at < nowIso()) return null;
  const user = pdb.prepare("SELECT * FROM users WHERE id = ? AND role = 'worker'").get(row.user_id);
  if (!user) return null;
  const tenant = getTenant(user.tenant_id);
  if (!tenant || tenant.deleted_at) return null;
  return { row, user, tenant };
}

const BAD_CODE = 'الرمز غلط أو انتهى. اطلب رمز جديد من صاحب الشغل';

/** The code from the invitation: who it is for (so the screen can greet by name before a password is chosen). */
authRouter.post('/join/check', authLimiter, wrap((req, res) => {
  const inv = inviteByCode(req.body?.code);
  if (!inv) throw new HttpError(400, BAD_CODE);
  res.json({ name: inv.user.name, company: inv.tenant.name, login: inv.user.login });
}));

/** The worker chooses a password (6 characters or more) and is logged in on this phone. */
authRouter.post('/join', authLimiter, wrap(async (req, res) => {
  const inv = inviteByCode(req.body?.code);
  if (!inv) throw new HttpError(400, BAD_CODE);
  const pw = req.body?.password;
  if (typeof pw !== 'string' || pw.length < 6) throw new HttpError(400, 'كلمة السر لازم تكون ٦ أحرف أو أرقام على الأقل');
  if (pw.length > 200) throw new HttpError(400, 'كلمة السر طويلة كتير');
  const hash = await hashPassword(pw);
  const used = pdb.transaction(() => {
    if (!pdb.prepare('UPDATE password_resets SET used_at = ? WHERE token_hash = ? AND used_at IS NULL').run(nowIso(), inv.row.token_hash).changes) return false;
    pdb.prepare('UPDATE users SET password_hash = ?, email_verified_at = ?, lang = ? WHERE id = ?').run(hash, nowIso(), cleanLang(req.body?.lang, inv.user.lang || 'de'), inv.user.id);
    pdb.prepare('DELETE FROM sessions WHERE user_id = ?').run(inv.user.id);
    return true;
  })();
  if (!used) throw new HttpError(400, BAD_CODE);
  createSession(req, res, inv.user.id, { worker: true });
  res.json({ ok: true, login: inv.user.login });
}));

/** Deletes a deleted company's folder and archive as soon as no request or job holds its database (tries for 2 minutes). */
function removeCompanyFiles(tenant, tries = 0) {
  if (!closeTenantDb(tenant.id) && tries < 240) {
    setTimeout(() => removeCompanyFiles(tenant, tries + 1), 500).unref();
    return;
  }
  try {
    fs.rmSync(tenantPaths(tenant.id).dir, { recursive: true, force: true });
    if (tenant.archive_file) fs.rmSync(tenant.archive_file, { force: true });
  } catch (e) {
    console.error('[delete] files of company', tenant.id, e.message);
  }
}

/**
 * Deletes the whole company: its database, its files, its users, and cancels the subscription at Stripe.
 * The owner confirms with the password and the word «حذف» (or "LÖSCHEN").
 */
authRouter.post('/delete-account', requireAuth, requireOwner, accountLimiter, wrap(async (req, res) => {
  const user = pdb.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id);
  if (!(await checkPassword(req.body.password, user.password_hash))) throw new HttpError(400, 'كلمة السر غلط');
  const word = str(req.body.confirm, 20);
  if (word !== 'حذف' && !['LÖSCHEN', 'DELETE'].includes(word.toUpperCase())) throw new HttpError(400, 'اكتب كلمة «حذف» للتأكيد');
  const tenant = getTenant(req.tenant.id);
  // Stripe first: if the subscription cannot be stopped, nothing is deleted (otherwise Stripe keeps charging)
  await cancelSubscriptionNow(tenant);
  const emails = pdb.prepare("SELECT email FROM users WHERE tenant_id = ? AND role IN ('owner','member')").all(tenant.id).map((r) => r.email);
  pdb.transaction(() => {
    detachAccountantsFrom(tenant.id);
    pdb.prepare('DELETE FROM sessions WHERE user_id IN (SELECT id FROM users WHERE tenant_id = ?)').run(tenant.id);
    pdb.prepare('DELETE FROM push_subscriptions WHERE tenant_id = ?').run(tenant.id);
    pdb.prepare('DELETE FROM schedule WHERE tenant_id = ?').run(tenant.id);
    pdb.prepare('DELETE FROM users WHERE tenant_id = ?').run(tenant.id);
    pdb.prepare("UPDATE tenants SET status = 'deleted', deleted_at = ?, name = '[gelöscht]' WHERE id = ?").run(nowIso(), tenant.id);
  })();
  // Other requests of this company may still hold its database: remove the folder once nobody uses it.
  res.on('finish', () => removeCompanyFiles(tenant));
  res.setHeader('Set-Cookie', `${COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`);
  for (const to of emails) {
    sendPlatformMail({ to, subject: `${APP_NAME}: الحساب انحذف – Konto gelöscht`, text: `حساب «${tenant.name}» وكل بياناته انحذفوا.\n\nDas Konto „${tenant.name}“ und alle Daten wurden gelöscht.\n` }).catch(() => null);
  }
  res.json({ ok: true });
}));
