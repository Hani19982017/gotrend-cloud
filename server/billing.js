// Subscriptions with Stripe. Either one price for everything (STRIPE_PRICE_ID), or three packages paid by the month
// or the year plus extra worker logins (see plans.js). The first 14 days are free without a card.
// Whoever subscribes during the free days is charged automatically when they end (Stripe trial_end); after that
// Stripe charges every month. Purchases happen on the website only — the phone apps never show a buy button
// (App Store / Google Play rules), see client/src/lib/native.ts.
import Stripe from 'stripe';
import { Router } from 'express';
import { pdb, getTenant, tenantSummary, nowIso, workerCount } from './platform.js';
import { PLANS, priceIds, plansEnabled, plansShown, yearlyShown, seatShown, yearlyEnabled, workerSeatsSold, planLabels, includedWorkers, planOf, usersOfPlan } from './plans.js';
import { HttpError, wrap } from './util.js';
import { APP_URL, sendPlatformMail, tenantEmails, APP_NAME } from './notify.js';

export const billingEnabled = () => Boolean(process.env.STRIPE_SECRET_KEY && (process.env.STRIPE_PRICE_ID || plansEnabled()));

let client = null;
export function stripe() {
  if (!billingEnabled()) throw new HttpError(503, 'الدفع مو مفعّل على الخادم لسا');
  if (!client) {
    client = new Stripe(process.env.STRIPE_SECRET_KEY, {
      maxNetworkRetries: 2,
      timeout: 20_000,
      // Only for tests against a local fake Stripe
      ...(process.env.STRIPE_API_HOST ? { host: process.env.STRIPE_API_HOST, port: Number(process.env.STRIPE_API_PORT || 443), protocol: process.env.STRIPE_API_PROTOCOL || 'https' } : {}),
    });
  }
  return client;
}
/** Tests swap in a fake Stripe client. */
export function setStripeClient(c) { client = c; }

const isoFromUnix = (s) => (s ? new Date(s * 1000).toISOString() : null);

const priceOf = (item) => (typeof item?.price === 'string' ? item.price : item?.price?.id) || '';

/** Which package, interval and number of extra workers a Stripe subscription holds (null: one of the old single price). */
export function readPlan(sub) {
  const ids = priceIds();
  let plan = null;
  let interval = null;
  let seats = 0;
  let planItem = null;
  let workerItem = null;
  for (const it of sub?.items?.data || []) {
    const pid = priceOf(it);
    if (!pid) continue;
    for (const p of PLANS) {
      for (const iv of ['month', 'year']) {
        if (ids[p][iv] === pid) { plan = p; interval = iv; planItem = it; }
      }
    }
    if (pid === ids.worker.month || pid === ids.worker.year) { seats = Math.max(0, Number(it.quantity || 0)); workerItem = it; }
  }
  return { plan, interval, seats, planItem, workerItem };
}

/** Copies a Stripe subscription onto the company. */
export function applySubscription(sub, tenantIdHint) {
  const customerId = typeof sub.customer === 'string' ? sub.customer : sub.customer?.id;
  let tenant = customerId ? pdb.prepare('SELECT * FROM tenants WHERE stripe_customer_id = ?').get(customerId) : null;
  const metaId = Number(sub.metadata?.tenant_id || tenantIdHint || 0);
  if (!tenant && metaId) tenant = getTenant(metaId);
  if (!tenant) {
    console.error('[billing] no company for subscription', sub.id);
    return null;
  }
  // A company has one subscription. An old, ended one must not overwrite a newer running one.
  if (tenant.stripe_subscription_id && tenant.stripe_subscription_id !== sub.id
    && ['active', 'trialing', 'past_due'].includes(tenant.sub_status) && ['canceled', 'incomplete_expired'].includes(sub.status)) {
    return tenant;
  }
  const periodEnd = sub.current_period_end ?? sub.items?.data?.[0]?.current_period_end ?? null;
  const pastDueSince = sub.status === 'past_due' ? (tenant.past_due_since || nowIso()) : null;
  pdb.prepare(`UPDATE tenants SET sub_status = ?, stripe_subscription_id = ?, stripe_customer_id = COALESCE(stripe_customer_id, ?),
    current_period_end = ?, cancel_at_period_end = ?, past_due_since = ? WHERE id = ?`)
    .run(sub.status, sub.id, customerId || null, isoFromUnix(periodEnd), sub.cancel_at_period_end ? 1 : 0, pastDueSince, tenant.id);
  // the package this subscription pays for (a subscription of the single old price keeps "everything")
  const bought = readPlan(sub);
  if (bought.plan) {
    pdb.prepare('UPDATE tenants SET plan = ?, plan_interval = ?, worker_seats = ? WHERE id = ?').run(bought.plan, bought.interval, bought.seats, tenant.id);
  }
  return getTenant(tenant.id);
}

async function ensureCustomer(tenant, user) {
  if (tenant.stripe_customer_id) return tenant.stripe_customer_id;
  const c = await stripe().customers.create({
    email: user.email,
    name: tenant.name,
    metadata: { tenant_id: String(tenant.id) },
    preferred_locales: ['de'],
  });
  // Two clicks at once must not create two customers: keep the first one stored.
  pdb.prepare('UPDATE tenants SET stripe_customer_id = COALESCE(stripe_customer_id, ?) WHERE id = ?').run(c.id, tenant.id);
  return getTenant(tenant.id).stripe_customer_id;
}

/** Statuses in which Stripe still charges, or will. */
const RUNNING = ['active', 'trialing', 'past_due', 'unpaid', 'incomplete', 'paused'];

/**
 * Ends every running subscription of the company at Stripe right away (account deletion). Throws when Stripe cannot
 * be reached or refuses, so the caller can stop instead of deleting an account that keeps being charged.
 */
export async function cancelSubscriptionNow(tenant) {
  if (!billingEnabled() || (!tenant?.stripe_customer_id && !tenant?.stripe_subscription_id)) return;
  try {
    const ids = new Set();
    if (tenant.stripe_customer_id) {
      // also one that was just bought and whose webhook has not arrived yet
      const list = await stripe().subscriptions.list({ customer: tenant.stripe_customer_id, status: 'all', limit: 100 });
      for (const sub of list.data) if (RUNNING.includes(sub.status)) ids.add(sub.id);
    } else if (RUNNING.includes(tenant.sub_status)) {
      ids.add(tenant.stripe_subscription_id);
    }
    for (const id of ids) await stripe().subscriptions.cancel(id);
  } catch (e) {
    console.error('[billing] cancel failed', tenant.id, e.message);
    throw new HttpError(502, 'ما قدرنا نوقف الاشتراك عند Stripe، فما انحذف شي. جرّب كمان شوي');
  }
}

export const billingRouter = Router();

/** People with an office login (the owner and team members; accountants and workers are not counted). */
const officeUsers = (tenantId) => pdb.prepare("SELECT COUNT(*) AS c FROM users WHERE tenant_id = ? AND role IN ('owner','member')").get(tenantId).c;

/** What the buyer picked: a package, how to pay it and how many workers beyond the included ones. */
function pickedPlan(body, tenant) {
  const plan = PLANS.includes(body?.plan) ? body.plan : 'team';
  const interval = body?.interval === 'year' ? 'year' : 'month';
  if (interval === 'year' && !yearlyEnabled()) throw new HttpError(400, 'الدفع السنوي مو متوفر حالياً');
  let workers = Math.floor(Number(body?.workers || 0));
  if (!Number.isFinite(workers) || workers < 0 || workers > 500) throw new HttpError(400, 'عدد العمال مو صحيح');
  if (plan !== 'team') workers = 0;
  if (workers > 0 && !workerSeatsSold(interval)) throw new HttpError(400, 'العمال الإضافيين مو متوفرين حالياً');
  // nobody loses a login without knowing: first take the access away from workers, then buy fewer seats
  const used = workerCount(tenant.id);
  const allowed = plan === 'team' ? includedWorkers() + workers : 0;
  if (used > allowed) throw new HttpError(400, `عندك ${used} عامل مفعّل دخولهم. وقّف دخول ${used - allowed} منهم أول، أو زيد عدد العمال`);
  // the same for the people in the office: a smaller package never silently locks somebody out
  const users = officeUsers(tenant.id);
  const seatsOffice = usersOfPlan(plan);
  if (users > seatsOffice) throw new HttpError(400, `عندك ${users} مستخدمين بالمكتب، وهالباقة فيها ${seatsOffice} مع صاحب الحساب. احذف ${users - seatsOffice} منهم أول من «الفريق»، أو اختار باقة أكبر`);
  const ids = priceIds();
  const items = [{ price: ids[plan][interval], quantity: 1 }];
  if (workers > 0) items.push({ price: ids.worker[interval], quantity: workers });
  return { plan, interval, workers, items };
}

billingRouter.get('/status', (req, res) => {
  const t = getTenant(req.tenant.id);
  const labels = planLabels();
  res.json({
    ...tenantSummary(t), enabled: billingEnabled(), price: process.env.PRICE_LABEL || '99 €', isOwner: req.user.role === 'owner',
    packages: plansShown() ? {
      list: PLANS.map((id) => ({ id, month: labels[id].month, year: yearlyShown() ? labels[id].year : null, yearMonth: yearlyShown() ? labels[id].yearMonth : null, users: usersOfPlan(id) })),
      usersActive: officeUsers(t.id),
      worker: { month: seatShown('month') ? labels.worker.month : null, year: seatShown('year') ? labels.worker.year : null },
      includedWorkers: includedWorkers(),
      current: planOf(t),
      bought: PLANS.includes(t.plan) ? t.plan : null,
      interval: t.plan_interval === 'year' ? 'year' : 'month',
      seats: Math.max(0, Number(t.worker_seats || 0)),
      workersActive: workerCount(t.id),
    } : null,
  });
});

billingRouter.post('/checkout', wrap(async (req, res) => {
  if (req.user.role !== 'owner') throw new HttpError(403, 'بس صاحب الحساب فيه يفعّل الاشتراك');
  const tenant = getTenant(req.tenant.id);
  if (['active', 'trialing', 'past_due'].includes(tenant.sub_status)) throw new HttpError(400, 'الاشتراك مفعّل. لتغيير الدفع افتح «إدارة الاشتراك»');
  const customer = await ensureCustomer(tenant, req.user);
  const trialEnd = Date.parse(tenant.trial_ends_at);
  // Stripe needs a trial end at least 48 hours ahead; closer than that, the first month starts right away.
  const keepTrial = trialEnd - Date.now() > 49 * 3600_000;
  const subscriptionData = {
    metadata: { tenant_id: String(tenant.id) },
    ...(keepTrial ? { trial_end: Math.floor(trialEnd / 1000) } : {}),
    ...(process.env.STRIPE_TAX_RATE_ID ? { default_tax_rates: [process.env.STRIPE_TAX_RATE_ID] } : {}),
  };
  const session = await stripe().checkout.sessions.create({
    mode: 'subscription',
    customer,
    client_reference_id: String(tenant.id),
    line_items: plansEnabled() ? pickedPlan(req.body, tenant).items : [{ price: process.env.STRIPE_PRICE_ID, quantity: 1 }],
    subscription_data: subscriptionData,
    payment_method_collection: 'always',
    billing_address_collection: 'required',
    customer_update: { name: 'auto', address: 'auto' },
    tax_id_collection: { enabled: true },
    automatic_tax: { enabled: process.env.STRIPE_AUTOMATIC_TAX === '1' },
    allow_promotion_codes: process.env.STRIPE_PROMO_CODES === '1',
    locale: 'auto',
    success_url: `${APP_URL}/billing?done=1`,
    cancel_url: `${APP_URL}/billing`,
  });
  res.json({ url: session.url });
}));

/** Another package, another interval or more / fewer workers on a running subscription. Stripe settles the difference. */
billingRouter.post('/plan', wrap(async (req, res) => {
  if (req.user.role !== 'owner') throw new HttpError(403, 'بس صاحب الحساب فيه يدير الاشتراك');
  if (!plansEnabled()) throw new HttpError(400, 'الباقات مو مفعّلة على الخادم');
  const tenant = getTenant(req.tenant.id);
  if (!tenant.stripe_subscription_id || !['active', 'trialing', 'past_due'].includes(tenant.sub_status)) throw new HttpError(400, 'ما في اشتراك لسا');
  const want = pickedPlan(req.body, tenant);
  const sub = await stripe().subscriptions.retrieve(tenant.stripe_subscription_id);
  const have = readPlan(sub);
  const items = [];
  // the old single price is replaced by the package; other lines of the subscription stay as they are
  const base = have.planItem || (sub.items?.data || []).find((it) => priceOf(it) === process.env.STRIPE_PRICE_ID) || null;
  items.push(base ? { id: base.id, price: want.items[0].price, quantity: 1 } : want.items[0]);
  if (want.workers > 0) items.push(have.workerItem ? { id: have.workerItem.id, price: want.items[1].price, quantity: want.workers } : want.items[1]);
  else if (have.workerItem) items.push({ id: have.workerItem.id, deleted: true });
  const updated = await stripe().subscriptions.update(sub.id, { items, proration_behavior: 'create_prorations', metadata: { ...(sub.metadata || {}), tenant_id: String(tenant.id) } });
  applySubscription(updated, tenant.id);
  // Stripe answers with the subscription; if a fake or an old API version left the lines out, what was asked counts
  if (!readPlan(updated).plan) pdb.prepare('UPDATE tenants SET plan = ?, plan_interval = ?, worker_seats = ? WHERE id = ?').run(want.plan, want.interval, want.workers, tenant.id);
  res.json({ ok: true, ...tenantSummary(getTenant(tenant.id)) });
}));

billingRouter.post('/portal', wrap(async (req, res) => {
  if (req.user.role !== 'owner') throw new HttpError(403, 'بس صاحب الحساب فيه يدير الاشتراك');
  const tenant = getTenant(req.tenant.id);
  if (!tenant.stripe_customer_id) throw new HttpError(400, 'ما في اشتراك لسا');
  const portal = await stripe().billingPortal.sessions.create({ customer: tenant.stripe_customer_id, return_url: `${APP_URL}/billing` });
  res.json({ url: portal.url });
}));

/** Stripe → us. Mounted with a raw body (the signature covers the exact bytes). */
export const webhookHandler = wrap(async (req, res) => {
  const secret = process.env.STRIPE_WEBHOOK_SECRET;
  if (!secret || !billingEnabled()) throw new HttpError(503, 'not configured');
  let event;
  try {
    event = stripe().webhooks.constructEvent(req.body, req.get('stripe-signature') || '', secret);
  } catch {
    throw new HttpError(400, 'bad signature');
  }
  const seen = pdb.prepare('INSERT OR IGNORE INTO stripe_events (id, type) VALUES (?, ?)').run(event.id, event.type);
  if (!seen.changes) return res.json({ received: true, duplicate: true });
  try {
    await handleEvent(event);
  } catch (e) {
    // Let Stripe send it again later
    pdb.prepare('DELETE FROM stripe_events WHERE id = ?').run(event.id);
    throw e;
  }
  res.json({ received: true });
});

// Events of one customer are handled one after the other, each with the subscription as Stripe has it *now*:
// Stripe does not promise the order of webhooks, so the copy inside an event may already be old.
const queues = new Map();
function oneAtATime(key, fn) {
  const run = (queues.get(key) || Promise.resolve()).then(fn, fn);
  const tail = run.catch(() => null);
  queues.set(key, tail);
  tail.then(() => { if (queues.get(key) === tail) queues.delete(key); });
  return run;
}

async function syncSubscription(subId, tenantIdHint) {
  let sub;
  try {
    sub = await stripe().subscriptions.retrieve(subId);
  } catch (e) {
    // gone at Stripe (e.g. test data deleted): nothing to copy, and no point in Stripe sending it again
    if (e?.code === 'resource_missing') return void console.error('[billing] subscription not found', subId);
    throw e;
  }
  const tenant = applySubscription(sub, tenantIdHint);
  // A company that was deleted must never be charged again
  if (tenant?.status === 'deleted' && RUNNING.includes(sub.status)) await stripe().subscriptions.cancel(sub.id);
  return tenant;
}

export async function handleEvent(event) {
  const o = event.data.object;
  switch (event.type) {
    case 'checkout.session.completed': {
      if (o.mode !== 'subscription' || !o.subscription) break;
      const tenantId = Number(o.client_reference_id || 0);
      if (tenantId && o.customer) {
        pdb.prepare('UPDATE tenants SET stripe_customer_id = COALESCE(stripe_customer_id, ?) WHERE id = ?').run(o.customer, tenantId);
      }
      const subId = typeof o.subscription === 'string' ? o.subscription : o.subscription.id;
      await oneAtATime(String(o.customer || subId), () => syncSubscription(subId, tenantId));
      break;
    }
    case 'customer.subscription.created':
    case 'customer.subscription.updated':
    case 'customer.subscription.deleted':
    case 'customer.subscription.paused':
    case 'customer.subscription.resumed': {
      const customer = typeof o.customer === 'string' ? o.customer : o.customer?.id;
      await oneAtATime(String(customer || o.id), () => syncSubscription(o.id, Number(o.metadata?.tenant_id || 0)));
      break;
    }
    case 'invoice.payment_failed': {
      const tenant = o.customer ? pdb.prepare('SELECT * FROM tenants WHERE stripe_customer_id = ?').get(o.customer) : null;
      if (tenant) {
        for (const to of tenantEmails(tenant.id).slice(0, 1)) {
          await sendPlatformMail({
            to,
            subject: `${APP_NAME}: الدفع ما زبط – Zahlung fehlgeschlagen`,
            text: `الدفعة الشهرية لـ «${tenant.name}» ما زبطت. حدّث طريقة الدفع من هون:\n${APP_URL}/billing\n\nDie Monatszahlung für „${tenant.name}“ ist fehlgeschlagen. Bitte aktualisieren Sie die Zahlungsart:\n${APP_URL}/billing\n`,
          });
        }
      }
      break;
    }
    default:
      break;
  }
}
