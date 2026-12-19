// For the people who run the service (ADMIN_EMAILS): all companies at a glance, their subscription and use,
// extending a trial, archiving and restoring by hand.
import { Router } from 'express';
import { pdb, accessOf, getTenant } from './platform.js';
import { archiveTenant, restoreTenant } from './archive.js';
import { HttpError, wrap, str } from './util.js';
import { listErrors, clearErrors, healthDetails } from './monitor.js';
import { logSecurity, securityOverview } from './security-log.js';

export const adminRouter = Router();

adminRouter.use((req, _res, next) => {
  if (!req.user?.isAdmin) {
    logSecurity('admin_denied', { email: req.user?.email, ip: req.ip, userId: req.user?.id ?? null, tenantId: req.user?.tenantId ?? null, detail: `${req.method} ${req.originalUrl}`.slice(0, 200) });
    return next(new HttpError(403, 'مو مسموح'));
  }
  next();
});

adminRouter.get('/overview', (_req, res) => {
  const tenants = pdb.prepare("SELECT * FROM tenants WHERE deleted_at IS NULL").all();
  const count = { trial: 0, active: 0, grace: 0, locked: 0, archived: 0 };
  for (const t of tenants) {
    if (t.status === 'archived') count.archived++;
    else count[accessOf(t).state]++;
  }
  const ym = new Date().toISOString().slice(0, 7);
  const ai = pdb.prepare('SELECT COALESCE(SUM(cost_micro_usd),0) AS cost, COUNT(*) AS requests FROM ai_usage WHERE ym = ?').get(ym);
  const storage = pdb.prepare('SELECT COALESCE(SUM(storage_bytes),0) AS b FROM tenants WHERE deleted_at IS NULL').get().b;
  const paying = pdb.prepare("SELECT COUNT(*) AS c FROM tenants WHERE sub_status IN ('active','past_due') AND deleted_at IS NULL").get().c;
  res.json({ companies: tenants.length, ...count, paying, aiCostUsd: ai.cost / 1e6, aiRequests: ai.requests, storageBytes: storage });
});

adminRouter.get('/tenants', (req, res) => {
  const q = str(req.query.q, 80);
  const ym = new Date().toISOString().slice(0, 7);
  const rows = pdb.prepare(`SELECT t.*, (SELECT email FROM users u WHERE u.tenant_id = t.id AND u.role = 'owner' ORDER BY u.id LIMIT 1) AS owner_email,
      (SELECT COUNT(*) FROM users u WHERE u.tenant_id = t.id AND u.role IN ('owner','member')) AS users,
      (SELECT COALESCE(SUM(input_tokens + output_tokens),0) FROM ai_usage a WHERE a.tenant_id = t.id AND a.ym = ?) AS ai_tokens
    FROM tenants t WHERE t.deleted_at IS NULL ${q ? "AND (t.name LIKE ? OR EXISTS (SELECT 1 FROM users u WHERE u.tenant_id = t.id AND u.email LIKE ?))" : ''}
    ORDER BY t.id DESC LIMIT 500`).all(ym, ...(q ? [`%${q}%`, `%${q}%`] : []));
  res.json(rows.map((t) => ({
    id: t.id, name: t.name, ownerEmail: t.owner_email, users: t.users, status: t.status, access: t.status === 'archived' ? 'archived' : accessOf(t).state,
    subStatus: t.sub_status, trialEndsAt: t.trial_ends_at, currentPeriodEnd: t.current_period_end, lastActiveAt: t.last_active_at,
    createdAt: t.created_at, storageBytes: t.storage_bytes, aiTokens: t.ai_tokens,
  })));
});

adminRouter.post('/tenants/:id/extend-trial', wrap((req, res) => {
  const t = getTenant(req.params.id);
  if (!t) throw new HttpError(404, 'مو موجود');
  const days = Math.min(365, Math.max(1, Number(req.body?.days) || 7));
  const from = Math.max(Date.now(), Date.parse(t.trial_ends_at));
  pdb.prepare('UPDATE tenants SET trial_ends_at = ? WHERE id = ?').run(new Date(from + days * 86400_000).toISOString(), t.id);
  res.json({ ok: true, trialEndsAt: getTenant(t.id).trial_ends_at });
}));

adminRouter.post('/tenants/:id/archive', wrap(async (req, res) => {
  const ok = await archiveTenant(Number(req.params.id));
  if (!ok) throw new HttpError(409, 'ما انأرشف (مستعمل هلق أو مأرشف من قبل)');
  res.json({ ok: true });
}));

adminRouter.post('/tenants/:id/restore', wrap(async (req, res) => {
  const ok = await restoreTenant(Number(req.params.id));
  if (!ok) throw new HttpError(409, 'مو مأرشف');
  res.json({ ok: true });
}));

// ───────────── The server itself: errors and health ─────────────
adminRouter.get('/health', (_req, res) => res.json(healthDetails()));

adminRouter.get('/security', (req, res) => res.json(securityOverview(Number(req.query.limit) || 100)));
adminRouter.get('/errors', (req, res) => res.json(listErrors(Number(req.query.limit) || 100)));

adminRouter.post('/errors/clear', wrap((req, res) => {
  clearErrors(req.body?.id || null);
  res.json({ ok: true });
}));

/** A customer lost the phone with the authenticator app and the recovery codes: switch the second step off. */
adminRouter.post('/tenants/:id/reset-2fa', wrap((req, res) => {
  const t = getTenant(req.params.id);
  if (!t) throw new HttpError(404, 'مو موجود');
  const email = str(req.body?.email, 120).toLowerCase();
  const r = pdb.prepare(`UPDATE users SET totp_secret = NULL, totp_enabled_at = NULL, totp_recovery = NULL, totp_last_step = NULL
    WHERE tenant_id = ? AND (? = '' AND role = 'owner' OR lower(email) = ?)`).run(t.id, email, email);
  if (!r.changes) throw new HttpError(404, 'المستخدم مو موجود');
  res.json({ ok: true, users: r.changes });
}));
