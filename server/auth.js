// Accounts: sign-up of a new company (14 free days), login, password reset, team members, deleting the account.
// Users, sessions and companies live in the platform database (platform.js), never in a company's own database.
import crypto from 'node:crypto';
import fs from 'node:fs';
import bcrypt from 'bcryptjs';
import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import {
  pdb, createTenant, getTenant, touchTenant, tenantSummary, adminEmails, isPlatformAdmin, dropOrphanPush, nowIso,
} from './platform.js';
import { tenantPaths, closeTenantDb } from './db.js';
import { seedSettings, keepLegacySettings } from './settings.js';
import { COUNTRIES } from './countries.js';
import { legacyDataPresent } from './platform.js';
import { HttpError, wrap, str } from './util.js';
import { sendPlatformMail, APP_URL, APP_NAME, vapidKeys } from './notify.js';
import { restoreTenant } from './archive.js';
import { cancelSubscriptionNow, billingEnabled } from './billing.js';
import { aiEnabled } from './ai.js';

const COOKIE = 'gt_session';
const SESSION_DAYS = 60;

const hashToken = (t) => crypto.createHash('sha256').update(t).digest('hex');
// bcryptjs in its async form works in small steps, so one login does not stop every other company's requests
const hashPassword = (pw) => bcrypt.hash(String(pw), 12);
const checkPassword = (pw, hash) => bcrypt.compare(String(pw || ''), hash || '');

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

function setSessionCookie(req, res, token) {
  const parts = [
    `${COOKIE}=${token}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${SESSION_DAYS * 86400}`,
  ];
  if (req.secure) parts.push('Secure');
  res.setHeader('Set-Cookie', parts.join('; '));
}

function createSession(req, res, userId) {
  const ua = req.get('user-agent');
  const token = crypto.randomBytes(32).toString('base64url');
  const expires = new Date(Date.now() + SESSION_DAYS * 86400 * 1000).toISOString();
  pdb.prepare('INSERT INTO sessions (id, user_id, expires_at, user_agent) VALUES (?,?,?,?)')
    .run(hashToken(token), userId, expires, str(ua, 200));
  pdb.prepare('UPDATE users SET last_login_at = ? WHERE id = ?').run(nowIso(), userId);
  setSessionCookie(req, res, token);
}

/** Reads the session cookie: sets req.user and req.tenant (the company), nothing else. */
export function loadUser(req, _res, next) {
  const token = parseCookies(req.headers.cookie)[COOKIE];
  if (token) {
    const row = pdb.prepare(`SELECT u.id, u.name, u.email, u.role, u.email_verified_at, u.tenant_id, s.expires_at
      FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.id = ?`).get(hashToken(token));
    if (row && row.expires_at > nowIso()) {
      const tenant = getTenant(row.tenant_id);
      if (tenant && !tenant.deleted_at) {
        const isAdmin = isPlatformAdmin(row);
        req.user = {
          id: row.id, name: row.name, email: row.email, role: row.role, isAdmin, tenantId: row.tenant_id,
          // In ADMIN_EMAILS but not confirmed yet: the settings page offers the confirmation e-mail
          adminPending: !isAdmin && adminEmails().includes(String(row.email).toLowerCase()),
        };
        req.tenant = tenant;
        req.sessionId = hashToken(token);
        touchTenant(tenant.id);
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
    user: req.user ? { id: req.user.id, name: req.user.name, email: req.user.email, role: req.user.role, isAdmin: req.user.isAdmin, adminPending: req.user.adminPending } : null,
    tenant: req.tenant ? tenantSummary(req.tenant) : null,
    flags: {
      signup: signupEnabled(),
      billing: billingEnabled(),
      ai: aiEnabled(),
      pushKey: vapidKeys().publicKey,
      appName: APP_NAME,
      supportEmail: process.env.SUPPORT_EMAIL || '',
      price: process.env.PRICE_LABEL || '99 €',
      // Company behind the service, for Impressum / privacy policy / terms
      operator: {
        name: process.env.LEGAL_NAME || '',
        address: process.env.LEGAL_ADDRESS || '',
        email: process.env.LEGAL_EMAIL || process.env.SUPPORT_EMAIL || '',
        phone: process.env.LEGAL_PHONE || '',
        representative: process.env.LEGAL_REPRESENTATIVE || '',
        register: process.env.LEGAL_REGISTER || '',
        vatId: process.env.LEGAL_VAT_ID || '',
      },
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
  if (req.body.acceptTerms !== true) throw new HttpError(400, 'لازم توافق على الشروط وسياسة الخصوصية');
  if (pdb.prepare('SELECT 1 FROM users WHERE email = ?').get(email)) throw new HttpError(400, 'هالإيميل مستعمل. سجّل دخول أو غيّر كلمة السر');
  const lang = req.body.lang === 'de' ? 'de' : 'ar';
  const taxMode = req.body.taxMode === 'kleinunternehmer' ? 'kleinunternehmer' : 'standard';
  const country = COUNTRIES[req.body.country] ? req.body.country : 'DE';
  const passwordHash = await hashPassword(req.body.password);
  if (pdb.prepare('SELECT 1 FROM users WHERE email = ?').get(email)) throw new HttpError(400, 'هالإيميل مستعمل. سجّل دخول أو غيّر كلمة السر');
  const ids = createTenant({
    company, name, email, lang,
    passwordHash,
    seed: () => seedSettings({ company, owner: name, email, taxMode, country, hasRegister: req.body.hasRegister === true || req.body.hasRegister === 'true', timezone: str(req.body.timezone, 64) }),
  });
  createSession(req, res, ids.userId);
  sendPlatformMail({
    to: email,
    subject: `${APP_NAME}: أهلاً فيك – Willkommen`,
    text: `أهلاً ${name}،\n\nحساب «${company}» جاهز، وعندك ١٤ يوم تجربة مجانية.\n${APP_URL}\n\n—\n\nHallo ${name},\n\nIhr Konto für „${company}“ ist bereit. Sie können ${APP_NAME} 14 Tage kostenlos testen.\n${APP_URL}\n`,
  }).catch(() => null);
  res.json({ ok: true });
}));

authRouter.post('/login', authLimiter, wrap(async (req, res) => {
  const email = str(req.body.email, 120).toLowerCase();
  const user = pdb.prepare('SELECT * FROM users WHERE email = ?').get(email);
  const ok = user && (await checkPassword(req.body.password, user.password_hash));
  if (!ok) throw new HttpError(401, 'الإيميل أو كلمة السر غلط');
  const tenant = getTenant(user.tenant_id);
  if (!tenant || tenant.deleted_at) throw new HttpError(401, 'الإيميل أو كلمة السر غلط');
  if (tenant.status === 'archiving') throw new HttpError(503, 'عم نجهّز الحساب، جرّب بعد دقيقة');
  // A company that was archived after months without use comes back as it was.
  if (tenant.status === 'archived') await restoreTenant(tenant.id);
  pdb.prepare('DELETE FROM sessions WHERE expires_at < ?').run(nowIso());
  dropOrphanPush();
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
      .run(hashToken(token), user.id, new Date(Date.now() + 3600_000).toISOString());
    const link = `${APP_URL}/reset?token=${encodeURIComponent(token)}`;
    await sendPlatformMail({
      to: email,
      subject: `${APP_NAME}: كلمة سر جديدة – Neues Passwort`,
      text: `أهلاً ${user.name}،\n\nلتعمل كلمة سر جديدة افتح هالرابط (صالح لساعة وحدة):\n${link}\n\nإذا ما طلبت هالشي، تجاهل هالإيميل.\n\n—\n\nÜber diesen Link (1 Stunde gültig) legen Sie ein neues Passwort fest:\n${link}\n`,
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
  createSession(req, res, row.user_id);
  res.json({ ok: true });
}));

// ───────────── Logged-in account ─────────────
authRouter.post('/password', requireAuth, wrap(async (req, res) => {
  const user = pdb.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id);
  if (!(await checkPassword(req.body.current, user.password_hash))) throw new HttpError(400, 'كلمة السر الحالية غلط');
  validatePassword(req.body.password);
  pdb.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(await hashPassword(req.body.password), user.id);
  // sign out all other sessions (and their devices' notifications)
  pdb.prepare('DELETE FROM sessions WHERE user_id = ? AND id != ?').run(user.id, req.sessionId);
  dropOrphanPush();
  res.json({ ok: true });
}));

authRouter.get('/users', requireAuth, (req, res) => {
  res.json(pdb.prepare('SELECT id, name, email, role, created_at FROM users WHERE tenant_id = ? ORDER BY id').all(req.user.tenantId));
});

authRouter.post('/users', requireAuth, requireOwner, wrap(async (req, res) => {
  const name = str(req.body.name, 80);
  const email = validEmail(req.body.email);
  if (!name) throw new HttpError(400, 'الاسم والإيميل مطلوبين');
  validatePassword(req.body.password);
  if (pdb.prepare('SELECT 1 FROM users WHERE email = ?').get(email)) throw new HttpError(400, 'هالإيميل مستعمل');
  const count = pdb.prepare('SELECT COUNT(*) AS c FROM users WHERE tenant_id = ?').get(req.user.tenantId).c;
  // for now one person per company (the owner); a team plan can raise this later
  if (count >= Number(process.env.MAX_USERS_PER_COMPANY || 1)) throw new HttpError(400, 'وصلت للحد الأقصى من المستخدمين');
  const hash = await hashPassword(req.body.password);
  if (pdb.prepare('SELECT 1 FROM users WHERE email = ?').get(email)) throw new HttpError(400, 'هالإيميل مستعمل');
  const info = pdb.prepare('INSERT INTO users (tenant_id, name, email, password_hash, role) VALUES (?,?,?,?,?)')
    .run(req.user.tenantId, name, email, hash, 'member');
  res.json({ id: Number(info.lastInsertRowid) });
}));

authRouter.delete('/users/:id', requireAuth, requireOwner, wrap((req, res) => {
  const id = Number(req.params.id);
  if (id === req.user.id) throw new HttpError(400, 'ما فيك تحذف حسابك');
  const r = pdb.prepare('DELETE FROM users WHERE id = ? AND tenant_id = ?').run(id, req.user.tenantId);
  if (!r.changes) throw new HttpError(404, 'المستخدم مو موجود');
  pdb.prepare('DELETE FROM push_subscriptions WHERE user_id = ?').run(id);
  res.json({ ok: true });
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
authRouter.post('/delete-account', requireAuth, requireOwner, wrap(async (req, res) => {
  const user = pdb.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id);
  if (!(await checkPassword(req.body.password, user.password_hash))) throw new HttpError(400, 'كلمة السر غلط');
  const word = str(req.body.confirm, 20);
  if (word !== 'حذف' && !['LÖSCHEN', 'DELETE'].includes(word.toUpperCase())) throw new HttpError(400, 'اكتب كلمة «حذف» للتأكيد');
  const tenant = getTenant(req.tenant.id);
  // Stripe first: if the subscription cannot be stopped, nothing is deleted (otherwise Stripe keeps charging)
  await cancelSubscriptionNow(tenant);
  const emails = pdb.prepare('SELECT email FROM users WHERE tenant_id = ?').all(tenant.id).map((r) => r.email);
  pdb.transaction(() => {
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
