// Tests of the subscription service: companies are separated, trial and payment, Stripe webhook, reminders,
// AI document reading (with a local fake of the Anthropic API), archiving and deleting. Run: npm test
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import Database from 'better-sqlite3';
import Stripe from 'stripe';
import { ZipArchive } from 'archiver';

const PORT = 3997;
const BASE = `http://localhost:${PORT}`;
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'gt-saas-'));
const STRIPE_PORT = 4101;
const AI_PORT = 4102;
const WHSEC = 'whsec_test_secret';
let proc;
let fakeStripe;
let fakeAi;
const stripeCalls = [];
const aiCalls = [];
// What the fake Stripe "has": the server always reads a subscription from here, never from the webhook copy
const stripeState = { subs: {}, failCancel: false };

const jars = {};
async function api(who, method, url, body, { raw = false, form = null, headers = {} } = {}) {
  const h = { 'x-gt': '1', cookie: jars[who] || '', ...headers };
  let payload;
  if (form) payload = form;
  else if (body !== undefined) { h['content-type'] = 'application/json'; payload = JSON.stringify(body); }
  const res = await fetch(BASE + url, { method, headers: h, body: payload });
  const sc = res.headers.get('set-cookie');
  if (sc) jars[who] = sc.split(';')[0];
  if (raw) return res;
  const data = res.headers.get('content-type')?.includes('json') ? await res.json() : await res.text();
  return { status: res.status, data };
}

const PDF = Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj 2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj 3 0 obj<</Type/Page/MediaBox[0 0 3 3]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF');
const plus = (days) => new Date(Date.now() + days * 86400000).toISOString().slice(0, 10);

function platformDb() {
  return new Database(path.join(DATA, 'platform.db'));
}
function sql(q, ...args) {
  const d = platformDb();
  try { return q.trim().toUpperCase().startsWith('SELECT') ? d.prepare(q).all(...args) : d.prepare(q).run(...args); } finally { d.close(); }
}

function readBody(req) {
  return new Promise((r) => { const c = []; req.on('data', (d) => c.push(d)); req.on('end', () => r(Buffer.concat(c).toString('utf8'))); });
}

before(async () => {
  fakeStripe = http.createServer(async (req, res) => {
    const body = await readBody(req);
    stripeCalls.push({ method: req.method, url: req.url, body: new URLSearchParams(body) });
    const send = (o) => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(o)); };
    if (req.url === '/v1/customers' && req.method === 'POST') return send({ id: 'cus_test_1', object: 'customer' });
    if (req.url === '/v1/checkout/sessions') return send({ id: 'cs_test_1', object: 'checkout.session', url: 'https://checkout.stripe.test/cs_test_1' });
    if (req.url === '/v1/billing_portal/sessions') return send({ id: 'bps_1', object: 'billing_portal.session', url: 'https://billing.stripe.test/p' });
    const u = new URL(req.url, 'http://x');
    const subId = u.pathname.startsWith('/v1/subscriptions/') ? decodeURIComponent(u.pathname.split('/')[3]) : null;
    if (subId && req.method === 'DELETE') {
      if (stripeState.failCancel) { res.statusCode = 500; return send({ error: { message: 'down', type: 'api_error' } }); }
      const sub = stripeState.subs[subId] || { id: subId, object: 'subscription', customer: 'cus_test_1' };
      stripeState.subs[subId] = { ...sub, status: 'canceled' };
      return send(stripeState.subs[subId]);
    }
    if (subId && req.method === 'GET') {
      if (stripeState.subs[subId]) return send(stripeState.subs[subId]);
      res.statusCode = 404;
      return send({ error: { message: 'No such subscription', type: 'invalid_request_error', code: 'resource_missing' } });
    }
    if (u.pathname === '/v1/subscriptions' && req.method === 'GET') {
      const data = Object.values(stripeState.subs).filter((x) => x.customer === u.searchParams.get('customer'));
      return send({ object: 'list', data, has_more: false, url: '/v1/subscriptions' });
    }
    res.statusCode = 404;
    send({ error: { message: 'not found' } });
  });
  fakeAi = http.createServer(async (req, res) => {
    const body = JSON.parse(await readBody(req));
    aiCalls.push(body);
    res.setHeader('content-type', 'application/json');
    const usage = { input_tokens: 4000, output_tokens: 300 };
    if (body.tools?.[0]?.name === 'save_closing') {
      return res.end(JSON.stringify({
        content: [{ type: 'tool_use', name: 'save_closing', id: 'tu_z', input: {
          date: '2026-12-10', total: 2000, cash: 1500, card: 500, vat: [{ rate: 19, gross: 1200 }, { rate: 7, gross: 800 }, { rate: 16, gross: 5 }], report_number: 'Z 42',
        } }],
        stop_reason: 'tool_use', usage,
      }));
    }
    if (body.tools) {
      return res.end(JSON.stringify({
        content: [{
          type: 'tool_use', name: 'save_document', id: 'tu_1',
          input: {
            doc_type: 'contract', category: 'electricity', title: 'Stromvertrag Stadtwerke', counterparty: 'Stadtwerke Essen', reference: 'V-123',
            start_date: '2025-01-01', end_date: plus(60), notice_period_days: 30, auto_renews: true, amount: 89.5, billing_interval: 'monthly',
            summary_ar: 'عقد كهربا مع شتادتفيركه. لازم تلغيه قبل ٣٠ يوم من نهايته.', summary_de: 'Stromvertrag.', important_dates: [{ date: plus(30), what: 'آخر يوم للإلغاء' }, { date: 'kaputt', what: 'x' }],
            injected: 'ignored',
          },
        }],
        stop_reason: 'tool_use', usage,
      }));
    }
    if (JSON.stringify(body.messages).includes('slow please')) await new Promise((r) => setTimeout(r, 400));
    if (String(body.system).startsWith('Translate')) return res.end(JSON.stringify({ content: [{ type: 'text', text: '# ترجمة\nعقد كهربا' }], stop_reason: 'end_turn', usage }));
    return res.end(JSON.stringify({ content: [{ type: 'text', text: `جواب على: ${body.messages.at(-1).content.at?.(-1)?.text || body.messages.at(-1).content}` }], stop_reason: 'end_turn', usage }));
  });
  await new Promise((r) => fakeStripe.listen(STRIPE_PORT, '127.0.0.1', r));
  await new Promise((r) => fakeAi.listen(AI_PORT, '127.0.0.1', r));
  proc = spawn(process.execPath, ['server/index.js'], {
    env: {
      ...process.env, PORT: String(PORT), DATA_DIR: DATA, NO_JOBS: '1', APP_URL: BASE, ADMIN_EMAILS: 'boss@gotrend.test,ops@gotrend.test',
      STRIPE_SECRET_KEY: 'sk_test_fake', STRIPE_PRICE_ID: 'price_99', STRIPE_WEBHOOK_SECRET: WHSEC,
      STRIPE_API_HOST: '127.0.0.1', STRIPE_API_PORT: String(STRIPE_PORT), STRIPE_API_PROTOCOL: 'http',
      ANTHROPIC_API_KEY: 'test-key', ANTHROPIC_BASE_URL: `http://127.0.0.1:${AI_PORT}`, AUTH_RATE_LIMIT: '100', MAX_USERS_PER_COMPANY: '10', API_RATE_LIMIT: '100000',
    },
    stdio: 'pipe',
  });
  proc.stderr.on('data', (d) => process.stderr.write(d));
  for (let i = 0; i < 300; i++) {
    try { const r = await fetch(`${BASE}/api/health`); if (r.ok) return; } catch { /* wait */ }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('server did not start');
});

after(async () => {
  proc.kill();
  await new Promise((r) => fakeStripe.close(r));
  await new Promise((r) => fakeAi.close(r));
  fs.rmSync(DATA, { recursive: true, force: true });
});

let clientA;
test('two companies never see each other’s data', async () => {
  let r = await api('A', 'POST', '/api/auth/signup', { company: 'Go Trend', name: 'Boss', email: 'boss@gotrend.test', password: 'geheim123', acceptTerms: true, business: true });
  assert.equal(r.status, 200);
  r = await api('B', 'POST', '/api/auth/signup', { company: 'Firma B', name: 'Kunde', email: 'kunde@firma.test', password: 'geheim123', acceptTerms: true, business: true });
  assert.equal(r.status, 200);
  r = await api('A', 'POST', '/api/clients', { company: 'Geheimkunde A GmbH' });
  clientA = r.data.id;
  const fd = new FormData();
  fd.append('folder', 'purchase');
  fd.append('amount', '10');
  fd.append('files', new Blob([PDF], { type: 'application/pdf' }), 'a.pdf');
  r = await api('A', 'POST', '/api/entries', undefined, { form: fd });
  const fileA = r.data.entry.files[0].id;

  r = await api('B', 'GET', '/api/clients');
  assert.deepEqual(r.data, [], 'B sees no clients of A');
  r = await api('B', 'GET', `/api/clients/${clientA}`);
  assert.equal(r.status, 404);
  r = await api('B', 'GET', `/api/files/${fileA}`);
  assert.equal(r.status, 404, 'B cannot open A’s receipt');
  r = await api('B', 'GET', '/api/settings');
  assert.equal(r.data.company.name, 'Firma B');
  r = await api('B', 'GET', '/api/auth/users');
  assert.deepEqual(r.data.users.map((u) => u.email), ['kunde@firma.test']);
  assert.ok(fs.existsSync(path.join(DATA, 'tenants', '1', 'gotrend.db')) && fs.existsSync(path.join(DATA, 'tenants', '2', 'gotrend.db')));
  r = await api('B', 'GET', '/api/admin/overview');
  assert.equal(r.status, 403, 'only admins');
  r = await api('A', 'GET', '/api/admin/overview');
  assert.equal(r.status, 403, 'an address in ADMIN_EMAILS alone is not enough');
  r = await api('A', 'GET', '/api/auth/state');
  assert.equal(r.data.user.adminPending, true);
  // the operator opens the link from the e-mail (here: a reset token put in directly) → address confirmed
  const token = crypto.randomBytes(16).toString('hex');
  sql("INSERT INTO password_resets (token_hash, user_id, expires_at) VALUES (?, (SELECT id FROM users WHERE email = 'boss@gotrend.test'), ?)",
    crypto.createHash('sha256').update(token).digest('hex'), new Date(Date.now() + 3600_000).toISOString());
  r = await api('A', 'POST', '/api/auth/reset', { token, password: 'geheim123' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  r = await api('A', 'POST', '/api/auth/reset', { token, password: 'geheim123' });
  assert.equal(r.status, 400, 'a link works once');
  r = await api('A', 'GET', '/api/admin/overview');
  assert.equal(r.data.companies, 2);
});

test('team member: owner adds a member, member cannot delete the company', async () => {
  let r = await api('B', 'POST', '/api/auth/users', { name: 'Mitarbeiter', email: 'm@firma.test', password: 'geheim123' });
  assert.equal(r.status, 200);
  r = await api('M', 'POST', '/api/auth/login', { email: 'm@firma.test', password: 'geheim123' });
  assert.equal(r.status, 200);
  r = await api('M', 'GET', '/api/settings');
  assert.equal(r.data.company.name, 'Firma B', 'member works in the same company');
  r = await api('M', 'POST', '/api/auth/delete-account', { password: 'geheim123', confirm: 'حذف' });
  assert.equal(r.status, 403);
  r = await api('M', 'POST', '/api/billing/checkout');
  assert.equal(r.status, 403);
  r = await api('M', 'POST', '/api/backup/restore/upload?id=0123456789abcdef0123&part=0', undefined, { form: new Blob(['x']) });
  assert.equal(r.status, 403, 'only the owner restores backups');
});

test('an admin address typed in by a customer gives no admin rights', async () => {
  let r = await api('B', 'POST', '/api/auth/users', { name: 'Fake Ops', email: 'ops@gotrend.test', password: 'geheim123' });
  assert.equal(r.status, 200);
  r = await api('X', 'POST', '/api/auth/login', { email: 'ops@gotrend.test', password: 'geheim123' });
  assert.equal(r.status, 200);
  r = await api('X', 'GET', '/api/admin/tenants');
  assert.equal(r.status, 403);
  r = await api('X', 'POST', '/api/admin/tenants/1/archive');
  assert.equal(r.status, 403);
  r = await api('X', 'GET', '/api/auth/state');
  assert.equal(r.data.user.isAdmin, false);
  const id = r.data.user.id;
  r = await api('B', 'DELETE', `/api/auth/users/${id}`);
  assert.equal(r.status, 200);
});

test('push: only the browsers’ push services are accepted', async () => {
  const keys = { p256dh: 'BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM', auth: 'tBHItJI5svbpez7KI4CCXg' };
  let r = await api('A', 'POST', '/api/push/subscribe', { subscription: { endpoint: `https://127.0.0.1:${STRIPE_PORT}/x`, keys } });
  assert.equal(r.status, 400, 'internal address refused');
  r = await api('A', 'POST', '/api/push/subscribe', { subscription: { endpoint: 'https://fcm.googleapis.com.evil.test/fcm/send/abc', keys } });
  assert.equal(r.status, 400, 'look-alike host refused');
  r = await api('A', 'POST', '/api/push/subscribe', { subscription: { endpoint: 'https://fcm.googleapis.com/fcm/send/abc123', keys } });
  assert.equal(r.status, 200);
  assert.equal(sql("SELECT COUNT(*) AS c FROM push_subscriptions WHERE endpoint LIKE 'https://fcm.googleapis.com/%'")[0].c, 1);
  r = await api('A2', 'POST', '/api/auth/login', { email: 'boss@gotrend.test', password: 'geheim123' });
  // logging out on the device that subscribed ends its notifications; other logins are not affected
  r = await api('A', 'POST', '/api/auth/logout');
  assert.equal(sql("SELECT COUNT(*) AS c FROM push_subscriptions WHERE endpoint LIKE 'https://fcm.googleapis.com/%'")[0].c, 0);
  jars.A = jars.A2;
});

test('checkout during the trial keeps the free days (first charge when they end)', async () => {
  const r = await api('B', 'POST', '/api/billing/checkout');
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.url, 'https://checkout.stripe.test/cs_test_1');
  const call = stripeCalls.find((c) => c.url === '/v1/checkout/sessions');
  assert.equal(call.body.get('mode'), 'subscription');
  assert.equal(call.body.get('line_items[0][price]'), 'price_99');
  assert.equal(call.body.get('customer'), 'cus_test_1');
  const trialEnd = Number(call.body.get('subscription_data[trial_end]'));
  assert.ok(Math.abs(trialEnd * 1000 - (Date.now() + 14 * 86400000)) < 120_000, 'trial end = end of the 14 free days');
  assert.equal(sql('SELECT stripe_customer_id FROM tenants WHERE id = 2')[0].stripe_customer_id, 'cus_test_1');
});

test('trial over → locked (402), but billing, data export and account stay reachable', async () => {
  sql("UPDATE tenants SET trial_ends_at = '2020-01-01T00:00:00.000Z' WHERE id = 2");
  let r = await api('B', 'GET', '/api/clients');
  assert.equal(r.status, 402);
  r = await api('B', 'GET', '/api/auth/state');
  assert.equal(r.data.tenant.access, 'locked');
  assert.equal(r.data.tenant.reason, 'trial_over');
  r = await api('B', 'GET', '/api/billing/status');
  assert.equal(r.status, 200);
  r = await api('B', 'GET', '/api/backup', undefined, { raw: true });
  assert.equal(r.status, 200, 'the data can always be taken out');
  r = await api('B', 'POST', '/api/billing/checkout');
  assert.equal(r.status, 200);
  const last = stripeCalls.filter((c) => c.url === '/v1/checkout/sessions').at(-1);
  assert.equal(last.body.get('subscription_data[trial_end]'), null, 'no trial left → first month starts right away');
});

function signed(event) {
  const payload = JSON.stringify(event);
  const header = Stripe.webhooks.generateTestHeaderString({ payload, secret: WHSEC });
  return fetch(`${BASE}/api/stripe/webhook`, { method: 'POST', headers: { 'content-type': 'application/json', 'stripe-signature': header }, body: payload });
}

test('Stripe webhook: only signed events count; a paid subscription unlocks the company', async () => {
  const sub = { id: 'sub_test_1', object: 'subscription', customer: 'cus_test_1', status: 'active', cancel_at_period_end: false, metadata: { tenant_id: '2' }, items: { data: [{ current_period_end: Math.floor(Date.now() / 1000) + 30 * 86400 }] } };
  stripeState.subs.sub_test_1 = sub;
  let res = await fetch(`${BASE}/api/stripe/webhook`, { method: 'POST', headers: { 'content-type': 'application/json', 'stripe-signature': 't=1,v1=bad' }, body: JSON.stringify({ id: 'evt_x', type: 'customer.subscription.updated', data: { object: sub } }) });
  assert.equal(res.status, 400, 'forged event refused');
  res = await signed({ id: 'evt_1', object: 'event', type: 'customer.subscription.updated', data: { object: sub } });
  assert.equal(res.status, 200);
  let r = await api('B', 'GET', '/api/auth/state');
  assert.equal(r.data.tenant.access, 'active');
  assert.ok(r.data.tenant.currentPeriodEnd);
  r = await api('B', 'GET', '/api/clients');
  assert.equal(r.status, 200);
  res = await signed({ id: 'evt_1', object: 'event', type: 'customer.subscription.updated', data: { object: { ...sub, status: 'canceled' } } });
  assert.equal((await res.json()).duplicate, true, 'the same event twice changes nothing');
  assert.equal(sql('SELECT sub_status FROM tenants WHERE id = 2')[0].sub_status, 'active');
  // a late, older event ("created", still incomplete) must not undo the payment: Stripe's current state counts
  res = await signed({ id: 'evt_old', object: 'event', type: 'customer.subscription.created', data: { object: { ...sub, status: 'incomplete' } } });
  assert.equal(res.status, 200);
  assert.equal(sql('SELECT sub_status FROM tenants WHERE id = 2')[0].sub_status, 'active');
  // payment fails → grace period: still works
  stripeState.subs.sub_test_1 = { ...sub, status: 'past_due' };
  res = await signed({ id: 'evt_2', object: 'event', type: 'customer.subscription.updated', data: { object: { ...sub, status: 'past_due' } } });
  r = await api('B', 'GET', '/api/auth/state');
  assert.equal(r.data.tenant.access, 'grace');
  r = await api('B', 'GET', '/api/clients');
  assert.equal(r.status, 200);
  stripeState.subs.sub_test_1 = sub;
  res = await signed({ id: 'evt_3', object: 'event', type: 'customer.subscription.updated', data: { object: sub } });
  assert.equal(sql('SELECT sub_status FROM tenants WHERE id = 2')[0].sub_status, 'active');
  r = await api('B', 'POST', '/api/billing/portal');
  assert.equal(r.data.url, 'https://billing.stripe.test/p');
});

test('reminders: own reminders, unpaid invoices and repeating ones; the notification plan is filled', async () => {
  const tomorrow = plus(1);
  let r = await api('A', 'POST', '/api/reminders', { title: 'Termin Steuerberater', kind: 'appointment', due_at: `${tomorrow}T10:30`, remind_before_min: 60, repeat: 'monthly' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const remId = r.data.id;
  r = await api('A', 'POST', '/api/reminders', { title: 'x', due_at: '2026-13-01T10:00' });
  assert.equal(r.status, 400);
  // an issued invoice with a due date shows up by itself
  r = await api('A', 'POST', '/api/invoices', { kind: 'invoice', client_id: clientA, issue_date: plus(0), items: [{ description: 'Ads', qty: 1, price: 500 }] });
  const inv = r.data.id;
  r = await api('A', 'POST', `/api/invoices/${inv}/issue`);
  assert.equal(r.status, 200, JSON.stringify(r.data));
  r = await api('A', 'GET', '/api/reminders/upcoming?days=30');
  const keys = r.data.map((i) => i.key);
  assert.ok(keys.some((k) => k.startsWith(`r:${remId}:`)), 'own reminder');
  assert.ok(keys.some((k) => k.startsWith(`inv:${inv}:`)), 'invoice due date');
  const own = r.data.find((i) => i.key.startsWith(`r:${remId}:`));
  assert.equal(own.at, `${tomorrow}T10:30`);
  assert.equal(Date.parse(own.notifyAt), Date.parse(r.data.find((i) => i.key === own.key).notifyAt));
  await new Promise((res) => setTimeout(res, 2200));
  const plan = sql('SELECT key, notify_at FROM schedule WHERE tenant_id = 1');
  assert.ok(plan.some((p) => p.key.startsWith(`r:${remId}:`)), 'notification plan has the reminder');
  assert.ok(plan.some((p) => p.key.startsWith(`inv:${inv}:`)), 'and the invoice');
  // done on a monthly reminder → next month, still open
  r = await api('A', 'POST', `/api/reminders/${remId}/done`, { done: true });
  assert.equal(r.data.done_at, null);
  assert.ok(r.data.due_at > `${tomorrow}T10:30`);
  // paid invoice disappears from the list
  await api('A', 'POST', `/api/invoices/${inv}/paid`, {});
  r = await api('A', 'GET', '/api/reminders/upcoming?days=30');
  assert.ok(!r.data.some((i) => i.key.startsWith(`inv:${inv}:`)));
  // other company sees nothing of it
  r = await api('B', 'GET', '/api/reminders/upcoming?days=30');
  assert.deepEqual(r.data, []);
});

let docId;
test('AI reads a contract: fields, deadlines and reminders are filled; bad output is cleaned', async () => {
  const fd = new FormData();
  fd.append('file', new Blob([PDF], { type: 'application/pdf' }), 'Stromvertrag.pdf');
  fd.append('analyze', '1');
  let r = await api('A', 'POST', '/api/documents', undefined, { form: fd });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.aiError, null);
  const d = r.data.document;
  docId = d.id;
  assert.equal(d.doc_type, 'contract');
  assert.equal(d.counterparty, 'Stadtwerke Essen');
  assert.equal(d.amount_cents, 8950);
  assert.equal(d.end_date, plus(60));
  assert.equal(d.cancel_by, plus(30), 'cancel-by date = end − notice period');
  assert.equal(d.important_dates.length, 1, 'invalid date dropped');
  const sent = aiCalls.at(-1);
  assert.equal(sent.model, 'claude-haiku-5-5');
  assert.equal(sent.messages[0].content[0].type, 'document', 'the PDF itself is sent');
  r = await api('A', 'GET', '/api/reminders/upcoming?days=90');
  assert.ok(r.data.some((i) => i.key.startsWith(`doc-cancel30:${docId}:`) || i.key.startsWith(`doc-cancel7:${docId}:`)), 'cancel deadline reminders');
  r = await api('B', 'GET', `/api/documents/${docId}`);
  assert.equal(r.status, 404, 'other company cannot open it');
});

test('AI translation is stored (no second charge) and questions get answers; usage is metered', async () => {
  const before = aiCalls.length;
  let r = await api('A', 'POST', '/api/ai/translate', { source: 'document', id: docId, lang: 'ar' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.match(r.data.text, /عقد كهربا/);
  r = await api('A', 'POST', '/api/ai/translate', { source: 'document', id: docId, lang: 'ar' });
  assert.equal(r.data.cached, true);
  assert.equal(aiCalls.length, before + 1, 'second time from the archive');
  r = await api('A', 'POST', '/api/ai/chat', { source: 'document', id: docId, messages: [{ role: 'assistant', content: 'hi' }, { role: 'user', content: 'قديش بدفع؟' }] });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.match(r.data.answer, /جواب/);
  assert.equal(aiCalls.at(-1).messages[0].role, 'user', 'conversation starts with a question');
  r = await api('A', 'GET', '/api/ai/usage');
  assert.ok(r.data.tokensUsed > 0 && r.data.requests >= 3);
  const cost = sql('SELECT SUM(cost_micro_usd) AS c FROM ai_usage WHERE tenant_id = 1')[0].c;
  assert.ok(cost > 0);
  // many questions at the same moment: only a few run, the rest are told to wait
  const answers = await Promise.all(Array.from({ length: 6 }, () => api('A', 'POST', '/api/ai/chat', { source: 'document', id: docId, messages: [{ role: 'user', content: 'slow please' }] })));
  const okCount = answers.filter((x) => x.status === 200).length;
  assert.equal(okCount, 2, answers.map((x) => x.status).join(','));
  assert.ok(answers.every((x) => x.status === 200 || x.status === 429));
});

test('a doctored backup or database cannot reach files outside the company', async () => {
  // 1. a backup whose database points outside the company folder is refused before anything changes
  const tenantDb = path.join(DATA, 'tenants', '1', 'gotrend.db');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gt-evil-'));
  const evilDb = path.join(tmp, 'gotrend.db');
  const live = new Database(tenantDb);
  await live.backup(evilDb);
  live.close();
  const e = new Database(evilDb);
  e.prepare("UPDATE files SET stored_name = '../../2/gotrend.db'").run();
  e.close();
  const zipFile = path.join(tmp, 'evil.zip');
  await new Promise((resolve, reject) => {
    const out = fs.createWriteStream(zipFile);
    const z = new ZipArchive();
    out.on('close', resolve);
    z.on('error', reject);
    z.pipe(out);
    z.file(evilDb, { name: 'GoTrend_Sicherung/gotrend.db' });
    z.finalize();
  });
  const id = crypto.randomUUID();
  let r = await api('A', 'POST', `/api/backup/restore/upload?id=${id}&part=0`, undefined, { form: fs.readFileSync(zipFile), headers: { 'content-type': 'application/octet-stream' } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  r = await api('A', 'POST', '/api/backup/restore/inspect', { id });
  assert.equal(r.status, 400);
  assert.match(r.data.error, /أسماء ملفات/);
  assert.deepEqual(fs.readdirSync(path.join(DATA, 'tmp', 'restore')), [], 'nothing of it stays on the disk');
  fs.rmSync(tmp, { recursive: true, force: true });

  // 2. even a bad name inside the live database never leaves the folder, and never stops the server
  const d = new Database(tenantDb);
  const f = d.prepare('SELECT id FROM files LIMIT 1').get();
  const before = d.prepare('SELECT stored_name FROM files WHERE id = ?').get(f.id).stored_name;
  for (const bad of ['../../../platform.db', '.', '..', '../../2/gotrend.db']) {
    d.prepare('UPDATE files SET stored_name = ? WHERE id = ?').run(bad, f.id);
    r = await api('A', 'GET', `/api/files/${f.id}`);
    assert.equal(r.status, 404, bad);
  }
  d.prepare('UPDATE files SET stored_name = ?, mime = ? WHERE id = ?').run(before, 'text/html', f.id);
  r = await api('A', 'GET', `/api/files/${f.id}`, undefined, { raw: true });
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('content-type'), 'application/octet-stream', 'never served as a web page');
  assert.match(r.headers.get('content-disposition'), /^attachment/);
  d.prepare('UPDATE files SET mime = ? WHERE id = ?').run('application/pdf', f.id);
  d.close();
  r = await fetch(`${BASE}/api/health`);
  assert.equal(r.status, 200, 'server still running');
});

test('uploads stop at the storage limit of a company; everything else keeps working', async () => {
  sql('UPDATE tenants SET storage_bytes = ? WHERE id = 1', 20 * 1024 ** 3);
  const fd = new FormData();
  fd.append('folder', 'purchase');
  fd.append('amount', '5');
  fd.append('files', new Blob([PDF], { type: 'application/pdf' }), 'b.pdf');
  let r = await api('A', 'POST', '/api/entries', undefined, { form: fd });
  assert.equal(r.status, 413);
  r = await api('A', 'PUT', '/api/notifications/settings', { digest: true });
  assert.equal(r.status, 200, 'typing data is never blocked');
  r = await api('B', 'POST', '/api/entries', undefined, { form: fd });
  assert.notEqual(r.status, 413, 'the other company is not affected');
  sql('UPDATE tenants SET storage_bytes = 0 WHERE id = 1');
});

test('archiving: an unused company is packed away and comes back on login', async () => {
  sql("UPDATE tenants SET last_active_at = '2020-01-01T00:00:00.000Z' WHERE id = 2");
  let r = await api('A', 'POST', '/api/admin/tenants/2/archive');
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.ok(!fs.existsSync(path.join(DATA, 'tenants', '2')), 'removed from the live disk');
  const arch = sql('SELECT status, archive_file FROM tenants WHERE id = 2')[0];
  assert.equal(arch.status, 'archived');
  assert.ok(fs.existsSync(arch.archive_file));
  // still logged in from before: the first request brings the company back (never an empty new company)
  r = await api('B', 'GET', '/api/settings');
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.company.name, 'Firma B');
  assert.equal(sql('SELECT status FROM tenants WHERE id = 2')[0].status, 'active');
  r = await api('A', 'POST', '/api/admin/tenants/2/archive');
  assert.equal(r.status, 200, 'archived again');
  r = await api('B2', 'POST', '/api/auth/login', { email: 'kunde@firma.test', password: 'geheim123' });
  assert.equal(r.status, 200);
  assert.equal(sql('SELECT status FROM tenants WHERE id = 2')[0].status, 'active');
  r = await api('B2', 'GET', '/api/settings');
  assert.equal(r.data.company.name, 'Firma B', 'everything is back');
});

test('deleting the account removes the company completely', async () => {
  stripeState.subs.sub_test_1 = { ...stripeState.subs.sub_test_1, status: 'active' };
  stripeState.failCancel = true;
  let r = await api('B2', 'POST', '/api/auth/delete-account', { password: 'geheim123', confirm: 'حذف' });
  assert.equal(r.status, 502, 'Stripe could not stop the subscription → nothing is deleted');
  assert.equal(sql('SELECT status FROM tenants WHERE id = 2')[0].status, 'active');
  assert.ok(fs.existsSync(path.join(DATA, 'tenants', '2', 'gotrend.db')));
  stripeState.failCancel = false;
  r = await api('B2', 'POST', '/api/auth/delete-account', { password: 'falsch', confirm: 'حذف' });
  assert.equal(r.status, 400);
  r = await api('B2', 'POST', '/api/auth/delete-account', { password: 'geheim123', confirm: 'nein' });
  assert.equal(r.status, 400);
  r = await api('B2', 'POST', '/api/auth/delete-account', { password: 'geheim123', confirm: 'حذف' });
  assert.equal(r.status, 200);
  await new Promise((res) => setTimeout(res, 900));
  assert.ok(!fs.existsSync(path.join(DATA, 'tenants', '2')), 'files gone');
  assert.ok(stripeCalls.some((c) => c.method === 'DELETE' && c.url === '/v1/subscriptions/sub_test_1'), 'subscription cancelled');
  assert.equal(stripeState.subs.sub_test_1.status, 'canceled');
  r = await api('B3', 'POST', '/api/auth/login', { email: 'kunde@firma.test', password: 'geheim123' });
  assert.equal(r.status, 401);
  r = await api('B3', 'POST', '/api/auth/login', { email: 'm@firma.test', password: 'geheim123' });
  assert.equal(r.status, 401, 'team members are gone too');
  r = await api('A', 'GET', '/api/clients');
  assert.equal(r.data.length, 1, 'the other company is untouched');
});

test('mail settings cannot reach servers inside our network', async () => {
  const r = await api('A', 'PUT', '/api/mail/settings', { user: 'x@y.de', password: 'p', imapHost: '127.0.0.1', imapPort: 993, smtpHost: '10.0.0.5', smtpPort: 465 });
  assert.equal(r.status, 200);
  assert.equal(r.data.test.ok, false);
});

test('any mailbox: the provider and its servers are found from the address', async () => {
  let r = await api('A', 'GET', '/api/mail/detect?email=Chef@Gmail.com');
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.deepEqual([r.data.provider.id, r.data.provider.login, r.data.imapHost, r.data.smtpHost, r.data.smtpPort], ['gmail', 'app', 'imap.gmail.com', 'smtp.gmail.com', 465]);
  r = await api('A', 'GET', '/api/mail/detect?email=info@web.de');
  assert.deepEqual([r.data.provider.login, r.data.smtpHost, r.data.smtpPort], ['enable', 'smtp.web.de', 587]);
  r = await api('A', 'GET', '/api/mail/detect?email=x@hotmail.de');
  assert.equal(r.data.provider.login, 'oauth', 'Microsoft: no password login');
  r = await api('A', 'GET', '/api/mail/detect?email=kein-email');
  assert.equal(r.status, 400);
  const { providerFor } = await import('../server/mail-rules.js');
  const at = (mx) => providerFor('info@firma.de', [mx]);
  assert.equal(at('aspmx.l.google.com.').provider.id, 'gmail', 'company domain at Google Workspace');
  assert.equal(at('aspmx.l.google.com.').provider.viaMx, true);
  assert.equal(at('firma-de.mail.protection.outlook.com').provider.login, 'oauth');
  assert.equal(at('mx00.ionos.de').imapHost, 'imap.ionos.de');
  assert.equal(at('smtpin.rzone.de').smtpHost, 'smtp.strato.de');
  assert.equal(at('mx1.hostinger.com').imapHost, 'imap.hostinger.com');
  assert.equal(at('w0123456.kasserver.com').imapHost, 'w0123456.kasserver.com', 'all-inkl: the server is the MX host');
  assert.deepEqual([at('mx.irgendwo.de').guessed, at('mx.irgendwo.de').imapHost], [true, 'imap.firma.de']);
  assert.ok(!at('fcm.googleapis.com.evil.test').provider || at('fcm.googleapis.com.evil.test').guessed);
});

test('a company in the Netherlands: Dutch VAT rates, its own language and currency, other countries too', async () => {
  let r = await api('NL', 'POST', '/api/auth/signup', { company: 'Amsterdam BV', name: 'Sam', email: 'sam@nl.test', password: 'geheim123', acceptTerms: true, business: true, country: 'NL' });
  assert.equal(r.status, 200);
  r = await api('NL', 'GET', '/api/settings');
  assert.equal(r.data.region.country, 'NL');
  assert.deepEqual(r.data.meta.rates, [21, 9, 0]);
  assert.equal(r.data.meta.currency, 'EUR');
  assert.equal(r.data.tax.defaultRate, 21);
  assert.equal(r.data.invoice.defaultLanguage, 'nl');
  assert.equal(r.data.company.country, 'Nederland');
  assert.match(r.data.invoice.introNl, /Hartelijk dank/); // standard Dutch text without saving anything
  assert.match(r.data.email.invoiceBodyPl, /\{greeting\}/);

  // receipts: 21 % and 9 % exist here, 19 % (German) does not
  r = await api('NL', 'POST', '/api/entries', { folder: 'purchase', amount: '121', vat_rate: 21 });
  assert.equal(r.data.entry.vat_rate, 21);
  r = await api('NL', 'POST', '/api/entries', { folder: 'purchase', amount: '119', vat_rate: 19 });
  assert.equal(r.data.entry.vat_rate, null);

  // an invoice in Dutch with Dutch VAT; a German rate falls back to the standard rate
  r = await api('NL', 'POST', '/api/clients', { company: 'Klant BV', language: 'nl' });
  const client = r.data.id;
  r = await api('NL', 'GET', `/api/clients/${client}`);
  assert.equal(r.data.language, 'nl');
  r = await api('NL', 'POST', '/api/invoices', { client_id: client, language: 'nl', items: [{ description: 'Advies', qty: 1, price: 100, tax_rate: 9 }, { description: 'Extra', qty: 1, price: 100, tax_rate: 19 }] });
  assert.equal(r.status, 200);
  r = await api('NL', 'GET', `/api/invoices/${r.data.id}`);
  const inv = r.data;
  assert.equal(inv.language, 'nl');
  assert.deepEqual(inv.items.map((i) => i.tax_rate), [9, 21]);
  assert.equal(inv.tax_cents, 900 + 2100);
  const pdf = await api('NL', 'GET', `/api/invoices/${inv.id}/pdf`, undefined, { raw: true });
  assert.equal(pdf.status, 200);
  assert.equal((await pdf.arrayBuffer()).byteLength > 3000, true);
  r = await api('NL', 'GET', `/api/invoices/${inv.id}/email`);
  assert.match(r.data.subject, /^Factuur /);
  assert.match(r.data.text, /^Geachte heer, mevrouw,|^Beste /);

  // moving the company to Denmark: kroner, 25 %, and the German rate is never offered
  r = await api('NL', 'PUT', '/api/settings', { region: { country: 'DK' } });
  assert.equal(r.status, 200);
  assert.equal(r.data.meta.currency, 'EUR'); // currency only changes when asked
  r = await api('NL', 'PUT', '/api/settings', { region: { currency: 'DKK' } });
  assert.equal(r.data.meta.currency, 'DKK');
  assert.equal(r.data.tax.defaultRate, 25);
  assert.deepEqual(r.data.meta.rates, [25, 0]);
  r = await api('NL', 'PUT', '/api/settings', { region: { country: 'XX' } });
  assert.equal(r.status, 400);
  r = await api('NL', 'PUT', '/api/settings', { company: { vatId: 'DK 1234 5678' } });
  assert.equal(r.data.company.vatId, 'DK12345678');
  // invoice texts and e-mails can be written per language
  r = await api('NL', 'PUT', '/api/settings', { invoice: { introDa: 'Tak!', defaultLanguage: 'da' }, email: { invoiceSubjectDa: 'Faktura {number}' } });
  assert.equal(r.data.invoice.introDa, 'Tak!');
  assert.equal(r.data.invoice.defaultLanguage, 'da');
  assert.equal(r.data.email.invoiceSubjectDa, 'Faktura {number}');
  // German companies (no country given, as before) stay exactly as they were
  r = await api('DE2', 'POST', '/api/auth/signup', { company: 'Berlin GmbH', name: 'Max', email: 'max@de.test', password: 'geheim123', acceptTerms: true, business: true });
  assert.equal(r.status, 200);
  r = await api('DE2', 'GET', '/api/settings');
  assert.deepEqual([r.data.meta.country, r.data.meta.currency, r.data.tax.defaultRate], ['DE', 'EUR', 19]);
});

// 'YYYY-MM-DDTHH:MM' by a zone's clock → UTC ISO, worked out here (not with the server's code, which is tested)
function localToUtcIso(local, tz) {
  const [d, t] = local.split('T');
  const [y, m, day] = d.split('-').map(Number);
  const [hh, mm] = t.split(':').map(Number);
  const wanted = Date.UTC(y, m - 1, day, hh, mm);
  const f = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  const at = (ms) => { const p = Object.fromEntries(f.formatToParts(new Date(ms)).map((x) => [x.type, x.value])); return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute); };
  let utc = wanted;
  for (let i = 0; i < 3; i++) utc = wanted - (at(utc) - utc);
  return new Date(utc).toISOString();
}

test('accountant package: every folder (also empty), loans and register inside, gaps flagged', async () => {
  let r = await api('ACC', 'POST', '/api/auth/signup', { company: 'Laden am Markt', name: 'Sara', email: 'sara@laden.test', password: 'geheim123', acceptTerms: true, business: true, hasRegister: true });
  assert.equal(r.status, 200);
  // last month: every working day (Mon–Sat) of it is in the past
  const now = new Date(new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Berlin' }).format(new Date()) + 'T12:00:00Z');
  const first = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1, 12));
  const ym = first.toISOString().slice(0, 7);
  const days = [];
  for (let d = new Date(first); d.toISOString().slice(0, 7) === ym; d.setUTCDate(d.getUTCDate() + 1)) if (d.getUTCDay() !== 0) days.push(d.toISOString().slice(0, 10));
  const post = async (fields, file) => {
    const fd = new FormData();
    for (const [k, v] of Object.entries(fields)) fd.append(k, typeof v === 'string' ? v : JSON.stringify(v));
    if (file) fd.append('files', new Blob([file.body], { type: file.type }), file.name);
    const res = await api('ACC', 'POST', '/api/entries', undefined, { form: fd });
    assert.equal(res.status, 200, JSON.stringify(res.data));
    return res.data.entry;
  };
  // the empty month first: the whole structure is there, empty folders included
  let zip = await api('ACC', 'GET', `/api/months/${ym}/export`, undefined, { raw: true });
  let names = Buffer.from(await zip.arrayBuffer()).toString('latin1');
  for (const d of ['01_Ausgangsrechnungen', '02_Einkaeufe', '03_Abonnements_Fixkosten', '04_Sonstige_Ausgaben', '05_Kontoauszug', '06_Darlehen', '07_Kasse']) {
    assert.ok(names.includes(`NIVO_Buchhaltung_${ym}/${d}/`), `${d} is in the package`);
  }
  r = await api('ACC', 'GET', `/api/months/${ym}`);
  assert.equal(r.data.checks.register.enabled, true);
  // the register was switched on today: last month nothing was expected yet
  assert.deepEqual(r.data.checks.register.missingDays, []);
  assert.equal(r.data.checks.register.active, false);
  assert.equal(r.data.checks.register.file, false);

  await post({ folder: 'purchase', date: days[0], vendor: 'Metro', amount: '119', vat_rate: '19' }, { body: PDF, type: 'application/pdf', name: 'metro.pdf' });
  await post({ folder: 'bank', date: days[1], vendor: 'Sparkasse' }, { body: PDF, type: 'application/pdf', name: 'auszug.pdf' });
  const loan = await post({ folder: 'loan', loan_kind: 'received', date: days[2], vendor: 'Hausbank', amount: '5000', due_date: '2030-01-31' }, { body: PDF, type: 'application/pdf', name: 'vertrag.pdf' });
  await post({ folder: 'loan', loan_kind: 'repaid', date: days[3], vendor: 'Hausbank', amount: '250', related_id: String(loan.id) });
  await post({ folder: 'loan', loan_kind: 'received', date: days[4], vendor: 'Bruder', amount: '1000' }); // no contract
  await post({ folder: 'register', date: days[0], register: { kind: 'day', cash: '800', card: '200', vat: [{ rate: 7, gross: '300' }] } }, { body: PDF, type: 'application/pdf', name: 'zbon.pdf' });
  await post({ folder: 'register', date: days[1], register: { kind: 'day', cash: '500' } }); // no Z report
  await post({ folder: 'register', date: days[days.length - 1], register: { kind: 'file' }, description: 'Monatsjournal' }, { body: 'Datum;Umsatz\n', type: 'text/csv', name: 'journal.csv' });

  r = await api('ACC', 'GET', `/api/months/${ym}`);
  // closings recorded from the first working day on: every later working day without one is flagged
  assert.equal(r.data.checks.register.active, true);
  assert.deepEqual(r.data.checks.register.missingDays, days.slice(2), 'days with a closing are not flagged, the others are');
  assert.equal(r.data.checks.register.missingZ, 1);
  assert.equal(r.data.checks.register.file, true);
  assert.equal(r.data.checks.loanContracts, 1);
  assert.equal(r.data.entries.loan.length, 3);

  zip = await api('ACC', 'GET', `/api/months/${ym}/export`, undefined, { raw: true });
  assert.equal(zip.status, 200);
  names = Buffer.from(await zip.arrayBuffer()).toString('latin1');
  assert.match(names, new RegExp(`NIVO_Buchhaltung_${ym}/06_Darlehen/[^/]*Hausbank[^/]*\\.pdf`), 'the loan contract is in 06_Darlehen');
  assert.match(names, /07_Kasse\/[^\/]*Z-Bon[^\/]*\.pdf/);
  assert.match(names, /07_Kasse\/[^\/]*Kasse_Export[^\/]*\.csv/);
  assert.match(names, /02_Einkaeufe\/[^\/]*Metro[^\/]*\.pdf/);
  assert.match(names, /05_Kontoauszug\/[^\/]*\.pdf/);
  for (const d of ['01_Ausgangsrechnungen', '03_Abonnements_Fixkosten', '04_Sonstige_Ausgaben']) assert.ok(names.includes(`NIVO_Buchhaltung_${ym}/${d}/`), `${d} (empty) is there`);
  assert.ok(names.includes(`00_Monatsuebersicht_${ym}.pdf`) && names.includes(`00_Buchungsliste_${ym}.csv`));
});

test('time zones: reminders, register alarms and "today" follow the company\'s own clock', async () => {
  // a Portuguese company, signed up on a phone in the Azores
  let r = await api('PT', 'POST', '/api/auth/signup', { company: 'Ponta Delgada Lda', name: 'Rui', email: 'rui@pt.test', password: 'geheim123', acceptTerms: true, business: true, country: 'PT', timezone: 'Atlantic/Azores' });
  assert.equal(r.status, 200);
  r = await api('PT', 'GET', '/api/settings');
  assert.equal(r.data.meta.timezone, 'Atlantic/Azores');
  assert.deepEqual(r.data.meta.zones, ['Europe/Lisbon', 'Atlantic/Azores']);
  assert.deepEqual(r.data.meta.countries.ES.zones, ['Europe/Madrid', 'Atlantic/Canary']);
  assert.deepEqual(r.data.meta.countries.FI.zones, ['Europe/Helsinki']);

  // an appointment at 09:00 there
  const day = new Date(Date.now() + 3 * 86400_000).toISOString().slice(0, 10);
  r = await api('PT', 'POST', '/api/reminders', { title: 'Contabilista', kind: 'appointment', due_at: `${day}T09:00`, remind_before_min: 0, repeat: 'none' });
  assert.equal(r.status, 200);
  const notifyAt = async () => (await api('PT', 'GET', '/api/reminders/upcoming?days=10')).data.find((i) => i.title === 'Contabilista').notifyAt;
  assert.equal(await notifyAt(), localToUtcIso(`${day}T09:00`, 'Atlantic/Azores'));

  // the mainland is an hour ahead: the same 09:00 comes an hour earlier
  r = await api('PT', 'PUT', '/api/settings', { region: { timezone: 'Europe/Lisbon' } });
  assert.equal(r.status, 200);
  assert.equal(r.data.meta.timezone, 'Europe/Lisbon');
  assert.equal(await notifyAt(), localToUtcIso(`${day}T09:00`, 'Europe/Lisbon'));
  assert.equal(Date.parse(localToUtcIso(`${day}T09:00`, 'Atlantic/Azores')) - Date.parse(await notifyAt()), 3600_000);

  // a clock of another country is refused; a new country brings its own clock (the phone's, when it is one of them)
  r = await api('PT', 'PUT', '/api/settings', { region: { timezone: 'Europe/Berlin' } });
  assert.equal(r.status, 400);
  r = await api('PT', 'PUT', '/api/settings', { region: { country: 'ES', currency: 'EUR', timezone: 'Atlantic/Canary' } });
  assert.equal(r.data.meta.timezone, 'Atlantic/Canary');
  r = await api('PT', 'PUT', '/api/settings', { region: { country: 'DE', currency: 'EUR', timezone: 'Atlantic/Canary' } });
  assert.equal(r.data.meta.timezone, 'Europe/Berlin');
  r = await api('PT', 'PUT', '/api/settings', { region: { country: 'GR', currency: 'EUR' } });
  assert.equal(r.data.meta.timezone, 'Europe/Athens');
  assert.equal(await notifyAt(), localToUtcIso(`${day}T09:00`, 'Europe/Athens'));

  // a Greek shop: "did you close the register?" at 20:00 Athens time
  r = await api('PT', 'PUT', '/api/settings', { register: { enabled: true, reminderAt: '20:00', days: [0, 1, 2, 3, 4, 5, 6] } });
  assert.equal(r.status, 200);
  const reg = (await api('PT', 'GET', '/api/reminders/upcoming?days=14&alarms=1')).data.filter((i) => i.key.startsWith('reg:'));
  assert.ok(reg.length >= 13);
  for (const i of reg) assert.equal(i.notifyAt, localToUtcIso(i.at, 'Europe/Athens'));
  // the first one is today by the Athens clock (or tomorrow when 20:00 there is long gone)
  const athensToday = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Athens' }).format(new Date());
  assert.ok(reg[0].at.slice(0, 10) >= athensToday && reg[0].at.slice(0, 10) <= new Date(Date.parse(athensToday) + 86400_000).toISOString().slice(0, 10));
});

test('cash register: daily closings with VAT split, register files, AI reads the Z report, all in the accountant package', async () => {
  let r = await api('SHOP', 'POST', '/api/auth/signup', { company: 'Laden GmbH', name: 'Ali', email: 'ali@laden.test', password: 'geheim123', acceptTerms: true, business: true, hasRegister: true });
  assert.equal(r.status, 200);
  r = await api('SHOP', 'GET', '/api/settings');
  assert.equal(r.data.register.enabled, true);
  const ym = new Date().toISOString().slice(0, 7);
  const day = `${ym}-01`;

  // a day: 1.500 € cash + 500 € card, of which 800 € food at 7 % → the rest (1.200 €) at 19 %, with the Z report photo
  let fd = new FormData();
  fd.append('folder', 'register');
  fd.append('date', day);
  fd.append('register', JSON.stringify({ kind: 'day', cash: '1500', card: '500', vat: [{ rate: 7, gross: '800' }, { rate: 19, gross: '999' }] }));
  fd.append('files', new Blob([PDF], { type: 'application/pdf' }), 'zbon.pdf');
  r = await api('SHOP', 'POST', '/api/entries', undefined, { form: fd });
  assert.equal(r.status, 200);
  const closing = r.data.entry;
  assert.equal(closing.amount_cents, 200000);
  assert.equal(closing.vat_rate, null);
  assert.deepEqual(JSON.parse(closing.register_json).vat, [{ rate: 19, gross_cents: 120000 }, { rate: 7, gross_cents: 80000 }]);

  // more VAT-split than sales is refused
  r = await api('SHOP', 'POST', '/api/entries', { folder: 'register', date: day, register: { kind: 'day', cash: '100', vat: [{ rate: 7, gross: '150' }] } });
  assert.equal(r.status, 400);

  // the register's own export for the accountant: CSV is fine here, a web page is not; CSV is not a receipt elsewhere
  fd = new FormData();
  fd.append('folder', 'register');
  fd.append('date', day);
  fd.append('description', 'Monatsbericht');
  fd.append('register', JSON.stringify({ kind: 'file' }));
  fd.append('files', new Blob(['Datum;Umsatz\n01.12.;2000,00\n'], { type: 'text/csv' }), 'kasse.csv');
  r = await api('SHOP', 'POST', '/api/entries', undefined, { form: fd });
  assert.equal(r.status, 200);
  assert.equal(r.data.entry.amount_cents, 0);
  assert.equal(r.data.entry.files[0].mime, 'text/csv');
  const csvFile = r.data.entry.files[0].id;
  const dl = await api('SHOP', 'GET', `/api/files/${csvFile}`, undefined, { raw: true });
  assert.match(dl.headers.get('content-disposition'), /^attachment/); // never shown in the browser
  fd = new FormData();
  fd.append('folder', 'register');
  fd.append('date', day);
  fd.append('register', JSON.stringify({ kind: 'file' }));
  fd.append('files', new Blob(['<html><script>alert(1)</script></html>'], { type: 'text/html' }), 'x.html');
  r = await api('SHOP', 'POST', '/api/entries', undefined, { form: fd });
  assert.equal(r.status, 400);
  fd = new FormData();
  fd.append('folder', 'purchase');
  fd.append('amount', '10');
  fd.append('files', new Blob(['a;b\n'], { type: 'text/csv' }), 'a.csv');
  r = await api('SHOP', 'POST', '/api/entries', undefined, { form: fd });
  assert.equal(r.status, 400);

  // the month: register sales are income, VAT per rate, cash and card apart
  r = await api('SHOP', 'GET', `/api/months/${ym}`);
  const t = r.data.totals;
  assert.equal(t.register_cents, 200000);
  assert.equal(t.register_cash_cents, 150000);
  assert.equal(t.register_card_cents, 50000);
  assert.equal(t.register_days, 1);
  assert.equal(t.income_cents, 200000);
  const out = Object.fromEntries(r.data.vat.out.map((l) => [l.rate, l.tax_cents]));
  assert.equal(out[19], Math.round(120000 * 19 / 119));
  assert.equal(out[7], Math.round(80000 * 7 / 107));
  assert.equal(t.vat_out_cents, out[19] + out[7]);

  // the accountant's package has the register folder with the Z report and the export
  const zip = await api('SHOP', 'GET', `/api/months/${ym}/export`, undefined, { raw: true });
  assert.equal(zip.status, 200);
  const bytes = Buffer.from(await zip.arrayBuffer()).toString('latin1');
  assert.match(bytes, /07_Kasse\/[^\/]*Z-Bon[^\/]*\.pdf/);
  assert.match(bytes, /07_Kasse\/[^\/]*Kasse_Export[^\/]*\.csv/);

  // the AI reads a Z report: numbers and VAT rates of the country only (16 % does not exist here)
  fd = new FormData();
  fd.append('file', new Blob([PDF], { type: 'application/pdf' }), 'zbon.pdf');
  r = await api('SHOP', 'POST', '/api/ai/zbon', undefined, { form: fd });
  assert.equal(r.status, 200);
  assert.deepEqual(r.data, { date: '2026-12-10', total: 2000, cash: 1500, card: 500, other: null, vat: [{ rate: 19, gross: 1200 }, { rate: 7, gross: 800 }], report_number: 'Z 42' });
  const zcall = aiCalls.at(-1);
  assert.equal(zcall.tools[0].name, 'save_closing');
  assert.match(zcall.system, /Germany; amounts are in EUR/);

  // the daily reminder: on by default, every chosen day at the chosen time, gone for a day that has its closing
  r = await api('SHOP', 'GET', '/api/settings');
  assert.deepEqual([r.data.register.reminder, r.data.register.reminderAt, r.data.register.days], [true, '20:00', [1, 2, 3, 4, 5, 6]]);
  r = await api('SHOP', 'PUT', '/api/settings', { register: { reminderAt: '25:00' } });
  assert.equal(r.status, 400);
  r = await api('SHOP', 'PUT', '/api/settings', { register: { days: [] } });
  assert.equal(r.status, 400);
  r = await api('SHOP', 'PUT', '/api/settings', { register: { reminderAt: '23:59', days: [0, 1, 2, 3, 4, 5, 6, 9] } });
  assert.deepEqual(r.data.register.days, [0, 1, 2, 3, 4, 5, 6]);
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Berlin' }).format(new Date());
  r = await api('SHOP', 'GET', '/api/reminders/upcoming?days=10&alarms=1');
  const regKeys = r.data.filter((i) => i.key.startsWith('reg:')).map((i) => i.key);
  assert.ok(regKeys.includes(`reg:${today}:23:59`), 'today is planned');
  assert.equal(r.data.find((i) => i.key === `reg:${today}:23:59`).url, `/entry/new?folder=register&date=${today}`);
  r = await api('SHOP', 'GET', '/api/reminders/upcoming?days=10');
  assert.equal(r.data.filter((i) => i.key.startsWith('reg:')).length, 0, 'not in the lists of the app');
  r = await api('SHOP', 'POST', '/api/entries', { folder: 'register', date: today, register: { kind: 'day', cash: '50' } });
  assert.equal(r.status, 200);
  const todays = r.data.entry.id;
  r = await api('SHOP', 'GET', '/api/reminders/upcoming?days=10&alarms=1');
  const after = r.data.filter((i) => i.key.startsWith('reg:')).map((i) => i.key);
  assert.ok(!after.includes(`reg:${today}:23:59`), 'closed today: no reminder');
  assert.equal(after.length, regKeys.length - 1);
  await api('SHOP', 'DELETE', `/api/entries/${todays}`);

  // editing a closing keeps its files; switching the register off hides it in the app only
  r = await api('SHOP', 'PUT', `/api/entries/${closing.id}`, { folder: 'register', date: day, register: { kind: 'day', cash: '1600', card: '500' } });
  assert.equal(r.data.amount_cents, 210000);
  assert.equal(r.data.files.length, 1);
  r = await api('SHOP', 'PUT', '/api/settings', { register: { enabled: false } });
  assert.equal(r.data.register.enabled, false);
});

test('rules without the server: time zones, repeats, AI clean-up, access', async () => {
  process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'gt-unit-'));
  const { localToUtcIso, utcToLocal, addInterval } = await import('../server/reminders.js');
  const { cleanAnalysis } = await import('../server/ai.js');
  const { accessOf } = await import('../server/platform.js');
  assert.equal(localToUtcIso('2026-01-15T10:00'), '2026-01-15T09:00:00.000Z', 'winter time +1');
  assert.equal(localToUtcIso('2026-07-15T10:00'), '2026-07-15T08:00:00.000Z', 'summer time +2');
  assert.equal(utcToLocal(Date.parse('2026-07-15T08:00:00Z')), '2026-07-15T10:00');
  // other clocks: Lisbon (winter = UTC), Athens (UTC+2), Azores (UTC-1 in winter, UTC in summer), Helsinki
  assert.equal(localToUtcIso('2026-01-15T10:00', 'Europe/Lisbon'), '2026-01-15T10:00:00.000Z');
  assert.equal(localToUtcIso('2026-01-15T10:00', 'Europe/Athens'), '2026-01-15T08:00:00.000Z');
  assert.equal(localToUtcIso('2026-01-15T10:00', 'Atlantic/Azores'), '2026-01-15T11:00:00.000Z');
  assert.equal(localToUtcIso('2026-07-15T10:00', 'Atlantic/Azores'), '2026-07-15T10:00:00.000Z');
  assert.equal(utcToLocal(Date.parse('2026-01-15T08:00:00Z'), 'Europe/Helsinki'), '2026-01-15T10:00');
  const { todayLocal } = await import('../server/util.js');
  // push keys from the app secret: the same after every restart (browsers' subscriptions keep working)
  const { vapidFromSecret } = await import('../server/notify.js');
  const k1 = vapidFromSecret('s3cret');
  assert.deepEqual(vapidFromSecret('s3cret'), k1);
  assert.notEqual(vapidFromSecret('other').publicKey, k1.publicKey);
  assert.equal(Buffer.from(k1.publicKey, 'base64url').length, 65);
  assert.equal(Buffer.from(k1.privateKey, 'base64url').length, 32);
  assert.notEqual(todayLocal('Pacific/Kiritimati'), todayLocal('Pacific/Pago_Pago'), 'UTC+14 and UTC-11 are never on the same day');
  const { ZONES, zoneOf, COUNTRY_CODES } = await import('../server/countries.js');
  for (const code of COUNTRY_CODES) {
    assert.ok(ZONES[code]?.length, `${code} has a clock`);
    for (const z of ZONES[code]) assert.doesNotThrow(() => new Intl.DateTimeFormat('en', { timeZone: z }), z);
  }
  assert.equal(zoneOf({ region: { country: 'PT', timezone: 'Atlantic/Azores' } }), 'Atlantic/Azores');
  assert.equal(zoneOf({ region: { country: 'PT', timezone: 'Europe/Berlin' } }), 'Europe/Lisbon', 'a zone of another country does not count');
  assert.equal(zoneOf({ region: { country: 'FI' } }), 'Europe/Helsinki');
  assert.equal(zoneOf({}), 'Europe/Berlin');
  assert.equal(addInterval('2026-01-31T09:00', 'monthly'), '2026-02-28T09:00');
  assert.equal(addInterval('2028-02-29T09:00', 'yearly'), '2029-02-28T09:00');
  assert.equal(addInterval('2026-12-28T09:00', 'weekly'), '2027-01-04T09:00');
  const a = cleanAnalysis({ doc_type: 'hack', end_date: '2027-03-31', notice_period_days: 90, amount: -12.345, cancel_by: 'bald', title: 'x'.repeat(500) });
  assert.equal(a.doc_type, 'other');
  assert.equal(a.cancel_by, '2026-12-31');
  assert.equal(a.amount_cents, 1235);
  assert.equal(a.title.length, 150);
  const now = Date.parse('2026-06-01T00:00:00Z');
  assert.equal(accessOf({ status: 'active', sub_status: 'none', trial_ends_at: '2026-06-10T00:00:00Z' }, now).state, 'trial');
  assert.equal(accessOf({ status: 'active', sub_status: 'none', trial_ends_at: '2026-05-10T00:00:00Z' }, now).state, 'locked');
  assert.equal(accessOf({ status: 'active', sub_status: 'trialing', trial_ends_at: '2026-05-10T00:00:00Z' }, now).state, 'active');
  assert.equal(accessOf({ status: 'active', sub_status: 'past_due', past_due_since: '2026-05-28T00:00:00Z', trial_ends_at: '2026-01-01T00:00:00Z' }, now).state, 'grace');
  assert.equal(accessOf({ status: 'active', sub_status: 'past_due', past_due_since: '2026-04-01T00:00:00Z', trial_ends_at: '2026-01-01T00:00:00Z' }, now).state, 'locked');
  assert.equal(accessOf({ status: 'archived', sub_status: 'active', trial_ends_at: '2026-01-01T00:00:00Z' }, now).state, 'locked');
});

test('archive and restore: closed doors while packing, nothing lost afterwards (in process)', async () => {
  const { createTenant, pdb } = await import('../server/platform.js');
  const { runInTenant, db: tdb, tenantPaths, closeTenantDb } = await import('../server/db.js');
  const { archiveTenant, restoreTenant } = await import('../server/archive.js');
  const { refreshTenantSchedule } = await import('../server/reminders.js');
  const { tenantId: id } = createTenant({ company: 'Archiv GmbH', name: 'A', email: 'archiv@x.test', passwordHash: 'x', seed: () => null });
  runInTenant(id, () => tdb.prepare("INSERT INTO clients (company) VALUES ('Vorher')").run());
  pdb.prepare("UPDATE tenants SET status = 'archiving' WHERE id = ?").run(id);
  assert.throws(() => runInTenant(id, () => 1), (e) => e.status === 503, 'no request or timer opens it while it is packed');
  assert.equal(refreshTenantSchedule(id), 0);
  pdb.prepare("UPDATE tenants SET status = 'active' WHERE id = ?").run(id);
  assert.equal(await archiveTenant(id), true);
  assert.equal(refreshTenantSchedule(id), 0, 'a late timer does nothing');
  assert.throws(() => runInTenant(id, () => 1), (e) => e.status === 503);
  assert.ok(!fs.existsSync(tenantPaths(id).dir), 'no empty company was created');
  assert.equal(await restoreTenant(id), true);
  runInTenant(id, () => tdb.prepare("INSERT INTO clients (company) VALUES ('Nachher')").run());
  assert.ok(closeTenantDb(id));
  const check = new Database(tenantPaths(id).dbPath, { readonly: true });
  assert.deepEqual(check.prepare('SELECT company FROM clients ORDER BY id').all().map((r) => r.company), ['Vorher', 'Nachher']);
  check.close();
});
