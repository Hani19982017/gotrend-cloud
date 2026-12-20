import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import express, { Router } from 'express';
import helmet from 'helmet';
import compression from 'compression';
import rateLimit, { ipKeyGenerator } from 'express-rate-limit';
import { DATA_DIR, tenantMiddleware } from './db.js';
import { pdb, accessOf, getTenant } from './platform.js';
import { restoreTenant } from './archive.js';
import { authRouter, loadUser, requireAuth, requireVerified, csrfGuard, importLegacyIfConfigured } from './auth.js';
import { permissionGuard } from './permissions.js';
import { recordError, healthy, watchProcess } from './monitor.js';
import { landingHtml, robotsTxt, sitemapXml, llmsTxt } from './landing-seo.js';
import { bankRouter } from './bank.js';
import { dunningRouter } from './dunning.js';
import { recurringRouter } from './recurring.js';
import { cashbookRouter } from './cashbook.js';
import { employeesRouter } from './employees.js';
import { timeRouter, pingByToken } from './time.js';
import { tripsRouter } from './trips.js';
import { planGuard } from './plans.js';
import { router } from './routes.js';
import { invoicesRouter } from './invoices.js';
import { exportRouter } from './export.js';
import { reportsRouter } from './reports.js';
import { mailRouter } from './mail-routes.js';
import { restoreRouter, maintenance } from './restore.js';
import { billingRouter, webhookHandler } from './billing.js';
import { remindersRouter } from './reminders.js';
import { documentsRouter } from './documents.js';
import { aiRouter } from './ai.js';
import { eInvoiceRouter } from './einvoice-import.js';
import { datevRouter } from './datev.js';
import { ustvaRouter } from './ustva.js';
import { mailOauthRouter, mailOauthCallback } from './mail-oauth.js';
import { adminRouter } from './admin.js';
import { savePushSubscription, removePushSubscription, pushToTenant, platformMailReady, vapidKeys } from './notify.js';
import { startJobs } from './jobs.js';
import { HttpError, wrap } from './util.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const DIST = path.join(here, '..', 'client', 'dist');
const PORT = Number(process.env.PORT || 3000);

export const app = express();
app.set('trust proxy', 1);
app.disable('x-powered-by');
app.use(helmet({
  contentSecurityPolicy: {
    useDefaults: true,
    directives: {
      'default-src': ["'self'"],
      'img-src': ["'self'", 'data:', 'blob:'],
      'script-src': ["'self'"],
      'style-src': ["'self'", "'unsafe-inline'"],
      'font-src': ["'self'", 'data:'],
      'worker-src': ["'self'", 'blob:'],
      'frame-src': ["'self'", 'blob:'],
      'object-src': ["'self'", 'blob:'],
      'connect-src': ["'self'"],
      'form-action': ["'self'", 'https://checkout.stripe.com', 'https://billing.stripe.com'],
      'upgrade-insecure-requests': process.env.NODE_ENV === 'production' ? [] : null,
    },
  },
  crossOriginEmbedderPolicy: false,
  referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
}));
// What scripts on the page may use at all: the camera (scanning receipts) on our own pages, nothing else
app.use((_req, res, next) => {
  res.setHeader('Permissions-Policy', 'camera=(self), microphone=(), geolocation=(self), payment=(), usb=(), serial=(), bluetooth=(), interest-cohort=()');
  next();
});
app.use(compression());

// Stripe signs the exact bytes, so its webhook gets the raw body (before the JSON parser).
app.post('/api/stripe/webhook', express.raw({ type: () => true, limit: '1mb' }), webhookHandler);

app.use(express.json({ limit: '2mb' }));
app.use(loadUser);

// Render and outside uptime checks ask here: "ok" only when the database answers.
app.get('/api/health', (_req, res) => {
  if (healthy()) return res.json({ ok: true });
  res.status(503).json({ ok: false });
});

// Every request counts against a limit (per login, otherwise per address): a script or a bot that hammers the
// server is slowed down, people at work never reach it. The login pages have their own, much lower limit (auth.js).
const apiLimiter = rateLimit({
  windowMs: 60_000,
  limit: Number(process.env.API_RATE_LIMIT || 300),
  standardHeaders: true,
  legacyHeaders: false,
  // (an IPv6 address counts as its /56 block, so one line cannot dodge the limit by changing addresses)
  keyGenerator: (req) => (req.sessionId ? `s:${req.sessionId}` : `ip:${ipKeyGenerator(req.ip || '')}`),
  message: { error: 'طلبات كتيرة ورا بعض. استنى دقيقة وكمّل' },
});
app.use('/api', apiLimiter);
app.use('/api', csrfGuard);
// Microsoft sends the browser back here after the owner allowed the mailbox (its one-time code says for which company)
app.get('/api/oauth/microsoft/callback', mailOauthCallback);
// Working time: the phone's "still at the site" while a shift runs, with the shift's own key (no login cookie)
app.post('/api/time/ping/:token', pingByToken);
app.use('/api/auth', authRouter);
app.use('/api', requireAuth);
// a new account works once its e-mail address is confirmed (the account pages above stay reachable)
app.use('/api', requireVerified);
app.use('/api', wrap(async (req, _res, next) => {
  if (req.tenant.status === 'archiving') throw new HttpError(503, 'عم نجهّز الحساب، جرّب بعد دقيقة');
  if (req.tenant.status === 'archived') {
    await restoreTenant(req.tenant.id);
    req.tenant = getTenant(req.tenant.id);
  }
  if (req.tenant.status !== 'active') throw new HttpError(503, 'عم نجهّز الحساب، جرّب بعد دقيقة');
  next();
}));
app.use('/api', tenantMiddleware);
app.use('/api', (req, res, next) => {
  if (maintenance.isOn(req.tenant.id) && !req.path.startsWith('/backup/restore')) return res.status(503).json({ error: 'عم يتم استرجاع نسخة احتياطية، جرّب بعد دقيقة' });
  next();
});
// Team members: only the areas the owner opened for them (permissions.js)
app.use('/api', permissionGuard);

// ── Always reachable, also when the trial is over: paying, notifications, the full data export, admin ──
app.use('/api/billing', billingRouter);
app.use('/api/admin', adminRouter);

const pushRouter = Router();
pushRouter.get('/push/key', (_req, res) => res.json({ key: vapidKeys().publicKey }));
pushRouter.post('/push/subscribe', wrap((req, res) => {
  if (!savePushSubscription(req.user, req.body?.subscription, req.sessionId)) throw new HttpError(400, 'اشتراك الإشعارات مو صحيح');
  res.json({ ok: true });
}));
pushRouter.post('/push/unsubscribe', wrap((req, res) => {
  removePushSubscription(req.user, req.body?.endpoint);
  res.json({ ok: true });
}));
pushRouter.post('/push/test', wrap(async (req, res) => {
  const n = await pushToTenant(req.tenant.id, { title: 'تجربة الإشعارات · Test', body: 'الإشعارات شغالة ✓ · Benachrichtigungen funktionieren', url: '/reminders', tag: 'test' });
  res.json({ devices: n });
}));
pushRouter.get('/notifications/settings', (req, res) => {
  res.json({ digest: !!req.tenant.digest_email, emailReady: platformMailReady() });
});
pushRouter.put('/notifications/settings', wrap((req, res) => {
  if (req.user.role !== 'owner') throw new HttpError(403, 'بس صاحب الحساب فيه يعمل هالشي');
  pdb.prepare('UPDATE tenants SET digest_email = ? WHERE id = ?').run(req.body?.digest ? 1 : 0, req.tenant.id);
  res.json({ ok: true });
}));
app.use('/api', pushRouter);

// ── Everything else needs a running trial or subscription ──
app.use('/api', (req, _res, next) => {
  const a = accessOf(req.tenant);
  if (a.state !== 'locked') return next();
  if (req.method === 'GET' && req.path === '/backup') return next(); // the customer can always take the data out
  next(new HttpError(402, 'locked'));
});
// The package: sections that are not in it answer "not in your package" (plans.js)
app.use('/api', planGuard);
// Uploads stop at the company's storage limit (counted every night and right after a restore). JSON is never blocked.
const STORAGE_LIMIT = Number(process.env.STORAGE_LIMIT_GB || 2) * 1024 ** 3;
app.use('/api', (req, _res, next) => {
  if (!['POST', 'PUT'].includes(req.method)) return next();
  const type = String(req.headers['content-type'] || '');
  if (!Number(req.headers['content-length'] || 0) || type.startsWith('application/json')) return next();
  if ((req.tenant.storage_bytes || 0) >= STORAGE_LIMIT) return next(new HttpError(413, 'وصلت لحد التخزين لشركتك. احذف ملفات قديمة أو تواصل معنا'));
  next();
});
app.use('/api/invoices', invoicesRouter);
app.use('/api', exportRouter);
app.use('/api', reportsRouter);
app.use('/api', mailOauthRouter);
app.use('/api', mailRouter);
app.use('/api', restoreRouter);
app.use('/api', remindersRouter);
app.use('/api', documentsRouter);
app.use('/api', aiRouter);
app.use('/api', eInvoiceRouter);
app.use('/api', bankRouter);
app.use('/api', dunningRouter);
app.use('/api', recurringRouter);
app.use('/api', cashbookRouter);
app.use('/api', employeesRouter);
app.use('/api', timeRouter);
app.use('/api', tripsRouter);
app.use('/api', datevRouter);
app.use('/api', ustvaRouter);
app.use('/api', router);
app.use('/api', (_req, _res, next) => next(new HttpError(404, 'غير موجود')));

// For search engines and AI assistants: what may be read, where the front page is, and what the product is
app.get('/robots.txt', (_req, res) => res.type('text/plain').set('Cache-Control', 'public, max-age=3600').send(robotsTxt()));
app.get('/sitemap.xml', (_req, res) => res.type('application/xml').set('Cache-Control', 'public, max-age=3600').send(sitemapXml()));
app.get('/llms.txt', (_req, res, next) => {
  const text = llmsTxt();
  if (!text) return next();
  res.type('text/plain').set('Cache-Control', 'public, max-age=3600').send(text);
});

if (fs.existsSync(DIST)) {
  // The front page: the app's page with the marketing texts already in it (see landing-seo.js)
  app.get('/', (_req, res, next) => {
    const html = landingHtml(path.join(DIST, 'index.html'));
    if (!html) return next();
    res.type('html').set('Cache-Control', 'no-cache').send(html);
  });
  app.use(express.static(DIST, {
    index: false,
    setHeaders: (res, p) => {
      if (p.includes(`${path.sep}assets${path.sep}`)) res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
      // the logo's pictures (start screen, loading): a new logo gets new file names
      else if (p.includes(`${path.sep}brand${path.sep}`)) res.setHeader('Cache-Control', 'public, max-age=2592000');
      // the short videos of the front page: big files, and a changed video gets a new file name
      else if (p.includes(`${path.sep}videos${path.sep}`)) res.setHeader('Cache-Control', 'public, max-age=2592000');
      else res.setHeader('Cache-Control', 'no-cache');
    },
  }));
  app.get(/^\/(?!api\/).*/, (_req, res) => {
    res.setHeader('Cache-Control', 'no-cache');
    res.sendFile(path.join(DIST, 'index.html'));
  });
}

// eslint-disable-next-line no-unused-vars
app.use((err, _req, res, _next) => {
  if (err?.code === 'LIMIT_FILE_SIZE') return res.status(413).json({ error: 'الملف كبير كتير (الحد ٢٥ ميغا)' });
  if (err?.code === 'LIMIT_FILE_COUNT' || err?.code === 'LIMIT_UNEXPECTED_FILE') return res.status(400).json({ error: 'ملفات كتير مرة وحدة' });
  if (err?.type === 'entity.too.large') return res.status(413).json({ error: 'البيانات كبيرة كتير' });
  const status = err.status || 500;
  if (status >= 500) console.error(err);
  // real faults of the server are kept for the people who run it (502/503 are "busy" or "the other side is down")
  if (status >= 500 && status !== 502 && status !== 503) {
    recordError(err, { kind: 'request', status, method: _req.method, path: _req.originalUrl, tenantId: _req.tenant?.id, userId: _req.user?.id });
  }
  res.status(status).json({ error: status >= 500 && status !== 502 && status !== 503 ? 'صار خطأ بالخادم' : err.message });
});

// Moving from the single-company app on the same disk (LEGACY_IMPORT_EMAIL): done before the first request
await importLegacyIfConfigured();

const server = app.listen(PORT, () => {
  console.log(`NIVO SMART läuft auf http://localhost:${PORT} (Daten: ${DATA_DIR})`);
});

watchProcess();
if (process.env.NO_JOBS !== '1') startJobs();

export default server;
