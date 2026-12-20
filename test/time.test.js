// Working time and the packages: workers who only clock in and out (invited by code, no e-mail address), the site
// check at start and end, "left the site / came back / no signal" in between, the board, corrections with a reason,
// the month's record and the invoice from hours — and the three packages that open or close whole sections.
// Run: npm test
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import Stripe from 'stripe';
import yauzl from 'yauzl';

process.env.DATA_DIR ||= fs.mkdtempSync(path.join(os.tmpdir(), 'gt-time-unit-'));

const PORT = 3993;
const STRIPE_PORT = 4103;
const GEO_PORT = 4104;
const BASE = `http://localhost:${PORT}`;
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'gt-time-'));
const WHSEC = 'whsec_time_test';
let proc;
let fakeStripe;
let fakeGeo;
const stripeCalls = [];
const stripeState = { subs: {} };
const jars = {};

async function api(who, method, url, body, { raw = false } = {}) {
  const h = { 'x-gt': '1', cookie: jars[who] || '' };
  let payload;
  if (body !== undefined) { h['content-type'] = 'application/json'; payload = JSON.stringify(body); }
  const res = await fetch(BASE + url, { method, headers: h, body: payload });
  const sc = res.headers.get('set-cookie');
  if (sc && who) jars[who] = sc.split(';')[0];
  if (raw) return res;
  const text = await res.text();
  let data = text;
  try { data = JSON.parse(text); } catch { /* text */ }
  return { status: res.status, data };
}
const TODAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Berlin' }).format(new Date());
const YM = TODAY.slice(0, 7);
const WEEKDAY = new Date(`${TODAY}T00:00:00Z`).getUTCDay() || 7;
const tenantDb = (id) => new Database(path.join(DATA, 'tenants', String(id), 'gotrend.db'));
const platformDb = () => new Database(path.join(DATA, 'platform.db'));
function inTenant(id, fn) { const d = tenantDb(id); try { return fn(d); } finally { d.close(); } }
function sql(q, ...args) { const d = platformDb(); try { return /^\s*select/i.test(q) ? d.prepare(q).all(...args) : d.prepare(q).run(...args); } finally { d.close(); } }
const ago = (min) => new Date(Date.now() - min * 60_000).toISOString();
const readBody = (req) => new Promise((r) => { const c = []; req.on('data', (d) => c.push(d)); req.on('end', () => r(Buffer.concat(c).toString('utf8'))); });
async function zipNames(res) {
  const buf = Buffer.from(await res.arrayBuffer());
  return new Promise((resolve, reject) => {
    yauzl.fromBuffer(buf, { lazyEntries: true }, (err, zf) => {
      if (err) return reject(err);
      const names = [];
      zf.on('entry', (e) => { names.push(e.fileName); zf.readEntry(); });
      zf.on('end', () => resolve(names));
      zf.readEntry();
    });
  });
}
function signed(event) {
  const payload = JSON.stringify(event);
  const header = Stripe.webhooks.generateTestHeaderString({ payload, secret: WHSEC });
  return fetch(`${BASE}/api/stripe/webhook`, { method: 'POST', headers: { 'content-type': 'application/json', 'stripe-signature': header }, body: payload });
}
const subOf = (id, customer, tenantId, items) => ({
  id, object: 'subscription', customer, status: 'active', cancel_at_period_end: false, metadata: { tenant_id: String(tenantId) },
  items: { data: items.map((it, i) => ({ id: it.id || `si_${id}_${i}`, price: { id: it.price }, quantity: it.quantity ?? 1, current_period_end: Math.floor(Date.now() / 1000) + 30 * 86400 })) },
});

// The site: the town hall square of Gelsenkirchen; "far" is about 1.5 km north of it
const SITE = { lat: 51.5177, lng: 7.0857 };
const NEAR = { lat: 51.5179, lng: 7.0860, acc: 12 };
const FAR = { lat: 51.5312, lng: 7.0857, acc: 10 };

before(async () => {
  fakeStripe = http.createServer(async (req, res) => {
    const body = new URLSearchParams(await readBody(req));
    stripeCalls.push({ method: req.method, url: req.url, body });
    res.setHeader('content-type', 'application/json');
    const send = (o) => res.end(JSON.stringify(o));
    if (req.method === 'POST' && req.url === '/v1/customers') return send({ id: `cus_${body.get('metadata[tenant_id]')}`, object: 'customer' });
    if (req.url === '/v1/checkout/sessions') return send({ id: 'cs_1', object: 'checkout.session', url: 'https://checkout.stripe.test/cs_1' });
    const m = /^\/v1\/subscriptions\/([^/?]+)/.exec(req.url);
    if (m && req.method === 'GET') return stripeState.subs[m[1]] ? send(stripeState.subs[m[1]]) : (res.statusCode = 404, send({ error: { code: 'resource_missing', message: 'no', type: 'invalid_request_error' } }));
    if (m && req.method === 'POST') {
      // an update of the subscription's lines, as Stripe does it: change by id, add without id, drop with deleted
      const sub = stripeState.subs[m[1]];
      const data = [...sub.items.data];
      for (let i = 0; body.has(`items[${i}][price]`) || body.has(`items[${i}][id]`); i++) {
        const id = body.get(`items[${i}][id]`);
        const price = body.get(`items[${i}][price]`);
        const quantity = Number(body.get(`items[${i}][quantity]`) || 1);
        const at = id ? data.findIndex((x) => x.id === id) : -1;
        if (body.get(`items[${i}][deleted]`) === 'true') { if (at >= 0) data.splice(at, 1); continue; }
        if (at >= 0) data[at] = { ...data[at], price: { id: price }, quantity };
        else data.push({ id: `si_new_${data.length}`, price: { id: price }, quantity });
      }
      stripeState.subs[m[1]] = { ...sub, items: { data } };
      return send(stripeState.subs[m[1]]);
    }
    if (req.url.startsWith('/v1/subscriptions')) return send({ object: 'list', data: [], has_more: false });
    res.statusCode = 404;
    send({ error: { message: `unexpected ${req.method} ${req.url}`, type: 'invalid_request_error' } });
  });
  fakeGeo = http.createServer((req, res) => {
    res.setHeader('content-type', 'application/json');
    const q = new URL(req.url, 'http://x').searchParams.get('q') || '';
    res.end(JSON.stringify(q.includes('Nirgendwo') ? [] : [{ lat: String(SITE.lat), lon: String(SITE.lng), display_name: 'Rathausplatz, Gelsenkirchen' }]));
  });
  await new Promise((r) => fakeStripe.listen(STRIPE_PORT, '127.0.0.1', r));
  await new Promise((r) => fakeGeo.listen(GEO_PORT, '127.0.0.1', r));
  proc = spawn(process.execPath, ['server/index.js'], {
    env: {
      ...process.env, PORT: String(PORT), DATA_DIR: DATA, NO_JOBS: '1', APP_URL: BASE, API_RATE_LIMIT: '100000', AUTH_RATE_LIMIT: '1000', ACCOUNT_RATE_LIMIT: '1000',
      REQUIRE_EMAIL_VERIFICATION: '0', ANTHROPIC_API_KEY: '', GEOCODE_URL: `http://127.0.0.1:${GEO_PORT}`,
      STRIPE_SECRET_KEY: 'sk_test_fake', STRIPE_WEBHOOK_SECRET: WHSEC, STRIPE_API_HOST: '127.0.0.1', STRIPE_API_PORT: String(STRIPE_PORT), STRIPE_API_PROTOCOL: 'http',
      STRIPE_PRICE_START: 'price_start', STRIPE_PRICE_BUSINESS: 'price_business', STRIPE_PRICE_TEAM: 'price_team', STRIPE_PRICE_WORKER: 'price_worker',
      STRIPE_PRICE_START_YEAR: 'price_start_y', STRIPE_PRICE_BUSINESS_YEAR: 'price_business_y', STRIPE_PRICE_TEAM_YEAR: 'price_team_y', STRIPE_PRICE_WORKER_YEAR: 'price_worker_y',
      INCLUDED_WORKERS: '2',
    },
    stdio: 'pipe',
  });
  proc.stderr.on('data', (d) => { if (!/\[security\]|ValidationError|\[push\]/.test(String(d))) process.stderr.write(d); });
  for (let i = 0; i < 300; i++) {
    try { const r = await fetch(`${BASE}/api/health`); if (r.ok) return; } catch { /* wait */ }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('server did not start');
});
after(() => { proc?.kill(); fakeStripe?.close(); fakeGeo?.close(); fs.rmSync(DATA, { recursive: true, force: true }); });

const C = {};

test('the free days come with everything; the language of the screens is remembered', async () => {
  let r = await api('A', 'POST', '/api/auth/signup', { company: 'Glanz Gebäudereinigung', name: 'Chefin A', email: 'chef@a.test', password: 'Geheim-123', acceptTerms: true, business: true, country: 'DE', lang: 'tr' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  r = await api('B', 'POST', '/api/auth/signup', { company: 'Beta UG', name: 'Chef B', email: 'chef@b.test', password: 'Geheim-123', acceptTerms: true, business: true, country: 'DE', lang: 'klingon' });
  assert.equal(r.status, 200);
  r = await api('A', 'GET', '/api/auth/state');
  assert.equal(r.data.user.lang, 'tr');
  assert.equal(r.data.tenant.plan, 'team');
  assert.equal(r.data.tenant.plans, true);
  assert.ok(r.data.tenant.features.includes('time') && r.data.tenant.features.includes('cashbook'));
  assert.equal(r.data.tenant.workerLimit, 2);
  assert.ok(r.data.user.permissions.includes('time'));
  assert.equal((await api('B', 'GET', '/api/auth/state')).data.user.lang, 'ar', 'an unknown language falls back');
  r = await api('A', 'POST', '/api/auth/lang', { lang: 'fr' });
  assert.equal(r.status, 200);
  assert.equal((await api('A', 'POST', '/api/auth/lang', { lang: 'xx' })).status, 400);
  assert.equal(sql('SELECT lang FROM users WHERE email = ?', 'chef@a.test')[0].lang, 'fr');
  r = await api('A', 'PUT', '/api/settings', { company: { street: 'Hauptstr. 1', zip: '45879', city: 'Gelsenkirchen', iban: 'DE89370400440532013000', bankName: 'Testbank', taxNumber: '123/456/78901' } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
});

test('sites of a customer, with the address looked up and a code to print', async () => {
  let r = await api('A', 'POST', '/api/clients', { company: 'Hotel Am Dom', street: 'Domplatz 1', zip: '45879', city: 'Gelsenkirchen', email: 'gm@hotel.test' });
  C.client = r.data.id;
  r = await api('A', 'POST', '/api/time/geocode', { street: 'Rathausplatz 1', zip: '45879', city: 'Gelsenkirchen' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.deepEqual([r.data.lat, r.data.lng], [SITE.lat, SITE.lng]);
  assert.equal((await api('A', 'POST', '/api/time/geocode', { street: 'Nirgendwo 99', zip: '00000', city: 'X' })).status, 404);
  r = await api('A', 'POST', '/api/time/sites', { name: 'Hotel Am Dom – Zimmer', client_id: C.client, street: 'Domplatz 1', zip: '45879', city: 'Gelsenkirchen', lat: SITE.lat, lng: SITE.lng, radius_m: 100, rate: '25,00' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  C.site = r.data.id;
  assert.equal(r.data.rate_cents, 2500);
  assert.match(r.data.qr_link, /\/t\/s\/[\w-]{10,}$/);
  C.qr = r.data.qr_link.split('/').pop();
  assert.equal((await api('A', 'POST', '/api/time/sites', { name: 'X' })).status, 400);
  assert.equal((await api('A', 'POST', '/api/time/sites', { name: 'Halb', lat: 51 })).status, 400, 'half a position is none');
  r = await api('A', 'POST', '/api/time/sites', { name: 'Büro Nord' });
  C.site2 = r.data.id;
  assert.equal(r.data.radius_m, 150);
  r = await api('A', 'GET', `/api/time/sites/${C.site}`);
  assert.match(r.data.qr, /^data:image\/png;base64,/);
  const pdf = await api('A', 'GET', `/api/time/sites/${C.site}/qr.pdf`, undefined, { raw: true });
  assert.equal(pdf.headers.get('content-type'), 'application/pdf');
  assert.equal(Buffer.from(await pdf.arrayBuffer()).subarray(0, 5).toString(), '%PDF-');
  r = await api('A', 'GET', '/api/time/sites');
  assert.equal(r.data.length, 2);
  assert.ok(!JSON.stringify(r.data).includes(C.qr), 'the list does not carry the codes');
  assert.equal((await api('B', 'GET', `/api/time/sites/${C.site}`)).status, 404, 'another company sees nothing');
});

test('a worker gets the app by code: own login, nothing of the company', async () => {
  let r = await api('A', 'POST', '/api/employees', { first_name: 'Lea', last_name: 'Schmidt', employment: 'minijob', start_date: '2026-01-01', hourly_cents: 1400 });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  C.emp = r.data.id;
  assert.equal(r.data.access, null);
  r = await api('A', 'POST', `/api/employees/${C.emp}/access`);
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.match(r.data.login, /^lea\d{4}$/);
  assert.match(r.data.code, /^[A-Z2-9]{5}-[A-Z2-9]{5}$/);
  assert.match(r.data.qr, /^data:image\/png/);
  C.login = r.data.login;
  C.code = r.data.code;
  assert.equal(r.data.access.joined, false);
  // the code: who it is for, then a password
  r = await api(null, 'POST', '/api/auth/join/check', { code: 'AAAAA-AAAAA' });
  assert.equal(r.status, 400);
  r = await api(null, 'POST', '/api/auth/join/check', { code: C.code.toLowerCase() });
  assert.deepEqual(r.data, { name: 'Lea Schmidt', company: 'Glanz Gebäudereinigung', login: C.login });
  assert.equal((await api('W', 'POST', '/api/auth/join', { code: C.code, password: '123' })).status, 400, 'too short');
  r = await api('W', 'POST', '/api/auth/join', { code: C.code, password: '482915', lang: 'pl' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal((await api('X', 'POST', '/api/auth/join', { code: C.code, password: '999999' })).status, 400, 'a code works once');
  r = await api('W', 'GET', '/api/auth/state');
  assert.equal(r.data.user.role, 'worker');
  assert.equal(r.data.user.lang, 'pl');
  assert.equal(r.data.user.login, C.login);
  assert.deepEqual(Object.keys(r.data.tenant).sort(), ['access', 'features', 'id', 'name', 'status']);
  assert.deepEqual(r.data.user.permissions, []);
  // nothing of the company is reachable with this login
  for (const url of ['/api/clients', '/api/invoices', '/api/employees', '/api/time/now', '/api/time/sites', '/api/billing/status', '/api/settings', '/api/overview', `/api/months/${YM}`, '/api/reminders/upcoming', '/api/auth/users']) {
    assert.equal((await api('W', 'GET', url)).status, 403, url);
  }
  assert.equal((await api('W', 'POST', '/api/time/sites', { name: 'Hack' })).status, 403);
  // and the office has no clock
  assert.equal((await api('A', 'GET', '/api/time/me')).status, 403);
  // the worker does not count as a user, gets no company mail and sits in no user list
  r = await api('A', 'GET', '/api/auth/users');
  assert.equal(r.data.users.length, 1);
  r = await api('A', 'GET', `/api/employees/${C.emp}`);
  assert.equal(r.data.access.joined, true);
  assert.equal(r.data.access.login, C.login);
  // logging in again later: the login name and the password
  assert.equal((await api('W2', 'POST', '/api/auth/login', { email: C.login, password: 'falsch' })).status, 401);
  r = await api('W2', 'POST', '/api/auth/login', { email: C.login.toUpperCase(), password: '482915' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.match(jars.W2 || '', /^gt_session=/);
  const maxAge = Number(/Max-Age=(\d+)/.exec((await api(null, 'POST', '/api/auth/login', { email: C.login, password: '482915' }, { raw: true })).headers.get('set-cookie'))[1]);
  assert.ok(maxAge > 100 * 86400, 'a worker stays logged in for months');
});

test('the plan: who works where today', async () => {
  let r = await api('A', 'POST', '/api/time/assignments', { employee_id: C.emp, site_id: C.site, kind: 'weekly', weekdays: [WEEKDAY], start_time: '00:01', end_time: '23:59', note: 'Zimmer 1–20' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  C.assign = r.data.id;
  assert.equal((await api('A', 'POST', '/api/time/assignments', { employee_id: C.emp, site_id: C.site, kind: 'weekly', weekdays: [], start_time: '08:00', end_time: '12:00' })).status, 400);
  assert.equal((await api('A', 'POST', '/api/time/assignments', { employee_id: C.emp, site_id: C.site, kind: 'once', date: TODAY, start_time: '25:00', end_time: '12:00' })).status, 400);
  r = await api('A', 'GET', `/api/time/plan?from=${TODAY}`);
  assert.equal(r.data.length, 7);
  assert.equal(r.data[0].items.length, 1);
  assert.equal(r.data[1].items.length, 0, 'tomorrow is another weekday');
  r = await api('W', 'GET', '/api/time/me');
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.name, 'Lea Schmidt');
  assert.equal(r.data.needsNotice, true);
  assert.equal(r.data.jobs.length, 1);
  assert.equal(r.data.jobs[0].site.name, 'Hotel Am Dom – Zimmer');
  assert.equal(r.data.sites.length, 2);
  assert.equal(r.data.open, null);
  assert.ok(!JSON.stringify(r.data).includes(C.qr), 'the code of a site is never sent to the phone');
});

test('start and end are checked against the site; in between only "left" and "came back" are kept', async () => {
  let r = await api('W', 'POST', '/api/time/me/start', { site_id: C.site, ...NEAR });
  assert.equal(r.status, 400, 'the notice comes first');
  assert.equal((await api('W', 'POST', '/api/time/me/notice')).status, 200);
  r = await api('W', 'POST', '/api/time/me/start', { site_id: C.site, ...NEAR, monitor: 'app' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.place.ok, 1);
  assert.ok(r.data.place.dist < 60);
  C.shift = r.data.open.id;
  // the shift's own key: the phone reports with it, without the login
  C.pingToken = r.data.open.ping_token;
  assert.match(C.pingToken, /^1-[\w-]{20,}$/);
  assert.deepEqual((await api(null, 'POST', `/api/time/ping/${C.pingToken}`, { inside: true, monitor: 'app' })).data, { open: true, watch: true });
  assert.equal((await api(null, 'POST', '/api/time/ping/1-aaaaaaaaaaaaaaaaaaaaaaaa', { inside: false })).data.open, false);
  assert.equal((await api(null, 'POST', '/api/time/ping/zzz', { inside: false })).data.open, false);
  r = await api('A', 'GET', '/api/time/options');
  assert.ok(r.data.employees.some((e) => e.app) && r.data.employees.every((e) => e.id && e.name));
  assert.ok(Array.isArray(r.data.clients));
  assert.equal((await api('W', 'POST', '/api/time/me/start', { site_id: C.site, ...NEAR })).status, 409, 'one shift at a time');
  r = await api('A', 'GET', '/api/time/now');
  assert.equal(r.data.working.length, 1);
  assert.equal(r.data.working[0].live.state, 'inside');
  assert.equal(r.data.plan[0].status, 'working');
  // two hours ago it started; the worker left for 50 minutes and came back; then 20 minutes without any signal
  inTenant(1, (d) => {
    d.prepare('UPDATE shifts SET started_at = ?, last_ping_at = ? WHERE id = ?').run(ago(120), ago(120), C.shift);
    d.prepare("INSERT INTO shift_events (shift_id, kind, at) VALUES (?, 'left', ?), (?, 'returned', ?)").run(C.shift, ago(100), C.shift, ago(50));
    d.prepare('UPDATE shifts SET last_ping_at = ?, inside = 1 WHERE id = ?').run(ago(20), C.shift);
  });
  r = await api('A', 'GET', '/api/time/now');
  assert.equal(r.data.working[0].live.state, 'nosignal');
  assert.equal(r.data.counts.nosignal, 1);
  r = await api('W', 'POST', '/api/time/me/ping', { inside: true, monitor: 'app' });
  assert.equal(r.data.open, true);
  r = await api('W', 'POST', '/api/time/me/ping', { inside: false });
  r = await api('A', 'GET', '/api/time/now');
  assert.equal(r.data.working[0].live.state, 'outside');
  assert.deepEqual(r.data.working[0].events.map((e) => e.kind), ['left', 'returned', 'gap', 'left']);
  assert.equal(r.data.working[0].away_min, 50);
  assert.ok(r.data.working[0].gap_min >= 19 && r.data.working[0].gap_min <= 21);
  await api('W', 'POST', '/api/time/me/ping', { inside: false });
  await api('W', 'POST', '/api/time/me/ping', { inside: null });
  r = await api('A', 'GET', `/api/time/shifts/${C.shift}`);
  assert.equal(r.data.events.filter((e) => e.kind === 'left').length, 2, 'the same state twice is one event');
  // the end, back at the site
  r = await api('W', 'POST', '/api/time/me/stop', { ...NEAR });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.place.ok, 1);
  assert.ok(r.data.minutes >= 119 && r.data.minutes <= 121, `two hours, got ${r.data.minutes}`);
  r = await api('A', 'GET', `/api/time/shifts/${C.shift}`);
  assert.equal(r.data.status, 'closed');
  assert.equal(r.data.events.at(-1).kind, 'returned');
  assert.deepEqual(r.data.flags.sort(), ['away', 'gap']);
  assert.equal(r.data.start.lat, NEAR.lat);
  assert.ok(!('lat' in r.data.events[0]), 'no place is kept for what happens in between');
  assert.equal((await api('W', 'POST', '/api/time/me/stop', {})).status, 409);
  assert.equal((await api(null, 'POST', `/api/time/ping/${C.pingToken}`, { inside: true })).data.open, false, 'the key ends with the shift');
  assert.equal((await api('W', 'POST', '/api/time/me/ping', { inside: true })).data.open, false);
  // the time away is taken off only when the office says so
  r = await api('A', 'POST', `/api/time/shifts/${C.shift}/deduct-away`);
  assert.equal(r.data.deduct_min, 50);
  assert.ok(r.data.minutes >= 69 && r.data.minutes <= 71);
  r = await api('A', 'POST', `/api/time/shifts/${C.shift}/deduct-away`, { undo: true });
  assert.equal(r.data.deduct_min, 0);
  r = await api('A', 'GET', `/api/time/shifts/${C.shift}`);
  assert.equal(r.data.edits.length, 2);
});

test('away from the site: marked, or refused when the company wants that; the code at the site always counts', async () => {
  let r = await api('W', 'POST', '/api/time/me/start', { site_id: C.site, ...FAR });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.place.ok, 0);
  assert.ok(r.data.place.dist > 1000);
  r = await api('W', 'POST', '/api/time/me/stop', { ...NEAR, mock: true });
  assert.deepEqual([r.data.place.ok, r.data.place.method], [0, 'mock'], 'a position faked by an app proves nothing');
  r = await api('A', 'GET', `/api/time/shifts?month=${YM}`);
  assert.deepEqual(r.data.shifts[0].flags, ['mock', 'start_far', 'end_far']);
  r = await api('W', 'POST', '/api/time/me/start', { site_id: C.site, ...FAR });
  r = await api('W', 'POST', '/api/time/me/stop', {});
  assert.equal(r.data.place.ok, null, 'no position at the end');
  r = await api('A', 'GET', `/api/time/shifts?month=${YM}`);
  assert.deepEqual(r.data.shifts[0].flags, ['start_far', 'end_unknown']);
  r = await api('A', 'PUT', '/api/time/settings', { enforce: 'block', radius: 120 });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.enforce, 'block');
  assert.equal((await api('A', 'PUT', '/api/time/settings', { radius: 5 })).status, 400);
  r = await api('W', 'POST', '/api/time/me/start', { site_id: C.site, ...FAR });
  assert.equal(r.status, 400);
  assert.match(r.data.error, /بعيد/);
  r = await api('W', 'POST', '/api/time/me/start', { site_id: C.site });
  assert.equal(r.status, 400);
  assert.match(r.data.error, /تحديد الموقع/);
  assert.equal((await api('W', 'POST', '/api/time/me/start', { qr: 'nope' })).status, 400);
  r = await api('W', 'GET', `/api/time/me/site/${C.qr}`);
  assert.equal(r.data.id, C.site);
  r = await api('W', 'POST', '/api/time/me/start', { qr: C.qr });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.deepEqual([r.data.place.ok, r.data.place.method], [1, 'qr']);
  r = await api('W', 'POST', '/api/time/me/stop', { qr: C.qr });
  assert.deepEqual([r.data.place.ok, r.data.place.method], [1, 'qr']);
  // only where the plan puts the worker
  await api('A', 'PUT', '/api/time/settings', { enforce: 'flag', anySite: false });
  r = await api('W', 'GET', '/api/time/me');
  assert.equal(r.data.sites.length, 1);
  assert.equal((await api('W', 'POST', '/api/time/me/start', { site_id: C.site2, ...NEAR })).status, 403);
  await api('A', 'PUT', '/api/time/settings', { anySite: true });
});

test('the office corrects with a reason; breaks follow the length; a forgotten shift is closed by itself', async () => {
  // seven hours typed by the office: 30 minutes of break go off (more than six hours)
  let r = await api('A', 'POST', '/api/time/shifts', { employee_id: C.emp, site_id: C.site, start: `${TODAY}T00:00`, end: `${TODAY}T00:10` });
  assert.equal(r.status, 400, 'a reason is needed');
  const yesterday = new Date(Date.parse(`${TODAY}T00:00:00Z`) - 86400_000).toISOString().slice(0, 10);
  r = await api('A', 'POST', '/api/time/shifts', { employee_id: C.emp, site_id: C.site, start: `${yesterday}T08:00`, end: `${yesterday}T15:00`, reason: 'Telefon war leer' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  C.manual = r.data.id;
  assert.equal(r.data.break_min, 30);
  assert.equal(r.data.minutes, 390);
  assert.deepEqual(r.data.flags, ['manual', 'edited']);
  assert.equal((await api('A', 'POST', '/api/time/shifts', { employee_id: C.emp, start: `${yesterday}T15:00`, end: `${yesterday}T08:00`, reason: 'falsch' })).status, 400);
  // shorter: the break follows; then the break by hand
  r = await api('A', 'PUT', `/api/time/shifts/${C.manual}`, { end: `${yesterday}T13:00`, reason: 'früher gegangen' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.deepEqual([r.data.break_min, r.data.minutes], [0, 300]);
  r = await api('A', 'PUT', `/api/time/shifts/${C.manual}`, { break_min: 15, reason: 'Pause gemacht' });
  assert.deepEqual([r.data.break_min, r.data.minutes], [15, 285]);
  assert.equal((await api('A', 'PUT', `/api/time/shifts/${C.manual}`, { break_min: 20 })).status, 400);
  r = await api('A', 'GET', `/api/time/shifts/${C.manual}`);
  assert.equal(r.data.edits.length, 3);
  assert.match(r.data.edits[0].change, /Pause 0 → 15/);
  assert.equal(r.data.edits[0].user_name, 'Chefin A');
  // nine and a half hours: 45 minutes
  r = await api('A', 'POST', '/api/time/shifts', { employee_id: C.emp, site_id: C.site2, start: `${yesterday}T16:00`, end: `${TODAY}T01:30`, reason: 'Sondereinsatz' });
  assert.equal(r.data.break_min, 45);
  assert.equal(r.data.minutes, 525);
  C.long = r.data.id;
  r = await api('A', 'DELETE', `/api/time/shifts/${C.long}`, { reason: 'doppelt' });
  assert.equal(r.status, 200);
  // a shift nobody ended, 20 hours old: closed at the last sign of the phone
  r = await api('W', 'POST', '/api/time/me/start', { site_id: C.site, ...NEAR });
  const open = r.data.open.id;
  inTenant(1, (d) => d.prepare('UPDATE shifts SET started_at = ?, last_ping_at = ? WHERE id = ?').run(ago(20 * 60), ago(17 * 60), open));
  r = await api('A', 'GET', '/api/time/now');
  assert.equal(r.data.working.length, 0);
  r = await api('A', 'GET', `/api/time/shifts/${open}`);
  assert.equal(r.data.status, 'auto');
  assert.ok(r.data.gross_min >= 179 && r.data.gross_min <= 181);
  assert.ok(r.data.flags.includes('auto'));
  // the office ends a running one
  r = await api('W', 'POST', '/api/time/me/start', { site_id: C.site, ...NEAR });
  r = await api('A', 'POST', `/api/time/shifts/${r.data.open.id}/stop`, { reason: 'vergessen' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.status, 'closed');
  r = await api('W', 'GET', '/api/time/me');
  assert.equal(r.data.open, null);
});

test('the month: the record, the pay list, the accountant\'s package and the worker\'s own hours', async () => {
  let r = await api('A', 'GET', `/api/time/shifts?month=${YM}`);
  assert.equal(r.status, 200);
  const total = r.data.total_minutes;
  assert.ok(total > 0);
  assert.equal(r.data.by_employee[0].name, 'Lea Schmidt');
  assert.ok(r.data.by_client.some((c) => c.name === 'Hotel Am Dom'));
  assert.ok(!r.data.shifts.some((s) => s.id === C.long), 'a deleted shift is gone from the list');
  r = await api('A', 'GET', `/api/time/shifts?month=${YM}&site=${C.site2}`);
  assert.equal(r.data.shifts.length, 0);
  const pdf = await api('A', 'GET', `/api/time/export.pdf?month=${YM}&employee=${C.emp}`, undefined, { raw: true });
  assert.equal(Buffer.from(await pdf.arrayBuffer()).subarray(0, 5).toString(), '%PDF-');
  r = await api('A', 'GET', `/api/time/export.csv?month=${YM}`);
  assert.match(r.data, /Lea Schmidt;Hotel Am Dom – Zimmer;Hotel Am Dom/);
  r = await api('A', 'GET', `/api/employees/month/${YM}`);
  const row = r.data.rows.find((x) => x.employee.id === C.emp);
  assert.equal(row.month.hours_tracked, true);
  assert.ok(Math.abs(row.month.hours * 60 - total) < 1, 'the pay list takes the clocked hours');
  // what the office types wins
  await api('A', 'PUT', `/api/employees/${C.emp}/month/${YM}`, { hours: 12 });
  r = await api('A', 'GET', `/api/employees/month/${YM}`);
  assert.equal(r.data.rows[0].month.hours, 12);
  assert.ok(r.data.rows[0].month.tracked_hours > 0);
  const zip = await api('A', 'GET', `/api/months/${YM}/export`, undefined, { raw: true });
  const names = await zipNames(zip);
  assert.ok(names.some((n) => n.endsWith(`09_Personal/Arbeitszeitnachweis_${YM}.pdf`)), names.join('\n'));
  assert.ok(names.some((n) => n.endsWith(`09_Personal/Arbeitszeitnachweis_${YM}.csv`)));
  r = await api('W', 'GET', `/api/time/me/month/${YM}`);
  assert.equal(r.status, 200);
  assert.equal(r.data.total_minutes, total);
  assert.ok(!JSON.stringify(r.data).includes('"lat"'));
  const notice = await api('A', 'GET', '/api/time/notice.pdf', undefined, { raw: true });
  assert.equal(notice.headers.get('content-type'), 'application/pdf');
});

test('from hours to an invoice: one line per site, each shift billed once', async () => {
  let r = await api('A', 'GET', `/api/time/billable?month=${YM}&client=${C.client}`);
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.lines.length, 1);
  assert.equal(r.data.lines[0].rate_cents, 2500);
  const hours = r.data.lines[0].hours;
  r = await api('A', 'POST', '/api/time/invoice', { client_id: C.client, month: YM });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const inv = (await api('A', 'GET', `/api/invoices/${r.data.id}`)).data;
  assert.equal(inv.status, 'draft');
  assert.equal(inv.items.length, 1);
  assert.equal(inv.items[0].qty, hours);
  assert.equal(inv.items[0].unit, 'Std.');
  assert.equal(inv.net_cents, Math.round(hours * 2500));
  assert.equal((await api('A', 'POST', '/api/time/invoice', { client_id: C.client, month: YM })).status, 400, 'nothing left to bill');
  r = await api('A', 'DELETE', `/api/time/shifts/${C.shift}`, { reason: 'test' });
  assert.equal(r.status, 400, 'a billed shift stays');
});

test('a team member needs the area; the accountant never sees where people were', async () => {
  let r = await api('A', 'POST', '/api/auth/users', { name: 'Objektleiter', email: 'leiter@a.test', password: 'Geheim-123', permissions: ['time'] });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  await api('M', 'POST', '/api/auth/login', { email: 'leiter@a.test', password: 'Geheim-123' });
  assert.equal((await api('M', 'GET', '/api/time/now')).status, 200);
  assert.equal((await api('M', 'GET', '/api/employees')).status, 403);
  assert.equal((await api('M', 'PUT', '/api/time/settings', { watch: false })).status, 403, 'settings stay with the owner');
  assert.equal((await api('M', 'POST', '/api/time/invoice', { client_id: C.client, month: YM })).status, 403);
  r = await api('A', 'POST', '/api/auth/users', { name: 'Büro', email: 'buero@a.test', password: 'Geheim-123' });
  await api('N', 'POST', '/api/auth/login', { email: 'buero@a.test', password: 'Geheim-123' });
  assert.equal((await api('N', 'GET', '/api/time/now')).status, 403);
  r = await api('A', 'POST', '/api/auth/accountants', { name: 'Kanzlei', email: 'stb@kanzlei.test' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const uid = sql("SELECT id FROM users WHERE email = 'stb@kanzlei.test'")[0].id;
  sql("UPDATE users SET password_hash = (SELECT password_hash FROM users WHERE email = 'chef@a.test') WHERE id = ?", uid);
  await api('S', 'POST', '/api/auth/login', { email: 'stb@kanzlei.test', password: 'Geheim-123' });
  assert.equal((await api('S', 'GET', '/api/time/now')).status, 403);
  assert.equal((await api('S', 'GET', `/api/time/shifts?month=${YM}`)).status, 403);
  assert.equal((await api('S', 'GET', `/api/employees/month/${YM}`)).status, 200, 'the hours for the payroll are theirs');
});

test('seats: the package includes some workers; taking the app away ends every login', async () => {
  let r = await api('A', 'POST', '/api/employees', { first_name: 'علي', last_name: 'حسن' });
  const e2 = r.data.id;
  r = await api('A', 'POST', `/api/employees/${e2}/access`);
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.match(r.data.login, /^w\d{6}$/, 'a neutral login for names in other alphabets');
  r = await api('A', 'POST', '/api/employees', { first_name: 'Jonas', last_name: 'Weber' });
  const e3 = r.data.id;
  r = await api('A', 'POST', `/api/employees/${e3}/access`);
  assert.equal(r.status, 400, 'two workers are included here');
  assert.match(r.data.error, /عدد العمال/);
  r = await api('A', 'GET', '/api/employees/access/seats');
  assert.deepEqual(r.data, { used: 2, limit: 2, enabled: true });
  // a fresh code for Lea: the old phone is out, the old code is dead
  r = await api('A', 'POST', `/api/employees/${C.emp}/access`);
  assert.equal(r.status, 200);
  assert.equal(r.data.login, C.login, 'the login name stays');
  assert.notEqual(r.data.code, C.code);
  assert.equal((await api('W', 'GET', '/api/time/me')).status, 401);
  r = await api('W', 'POST', '/api/auth/join', { code: r.data.code, password: '482915' });
  assert.equal(r.status, 200);
  assert.equal((await api('W', 'GET', '/api/time/me')).status, 200);
  // gone for good
  r = await api('A', 'DELETE', `/api/employees/${e2}/access`);
  assert.equal(r.status, 200);
  assert.equal(sql("SELECT COUNT(*) AS c FROM users WHERE role = 'worker'")[0].c, 1);
  // an employee who left cannot clock in any more
  await api('A', 'PUT', `/api/employees/${C.emp}`, { end_date: '2026-01-31' });
  r = await api('W', 'GET', '/api/time/me');
  assert.equal(r.status, 403);
  assert.match(r.data.error, /موقوف/);
  await api('A', 'PUT', `/api/employees/${C.emp}`, { end_date: '' });
  assert.equal((await api('W', 'GET', '/api/time/me')).status, 200);
  // an employee with clocked hours stays in the records
  r = await api('A', 'DELETE', `/api/employees/${C.emp}`);
  assert.equal(r.status, 400);
});

test('packages: what was bought opens the sections; the small one closes staff, cash book and working time', async () => {
  let r = await api('A', 'GET', '/api/billing/status');
  assert.equal(r.data.packages.list.length, 3);
  assert.deepEqual(r.data.packages.list.map((p) => p.month), ['19,99 €', '49,99 €', '99,99 €']);
  // the owner and one, three, six more people in the office
  assert.deepEqual(r.data.packages.list.map((p) => p.users), [2, 4, 7]);
  assert.equal(r.data.packages.worker.month, '3 €');
  assert.equal(r.data.packages.current, 'team');
  assert.equal(r.data.packages.bought, null);
  assert.equal(r.data.packages.workersActive, 1);
  // buying the small package while a worker has the app: first take the app away
  r = await api('A', 'POST', '/api/billing/checkout', { plan: 'start' });
  assert.equal(r.status, 400);
  assert.match(r.data.error, /عامل/);
  r = await api('A', 'POST', '/api/billing/checkout', { plan: 'team', interval: 'year', workers: 3 });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  let call = stripeCalls.filter((c) => c.url === '/v1/checkout/sessions').at(-1);
  assert.equal(call.body.get('line_items[0][price]'), 'price_team_y');
  assert.equal(call.body.get('line_items[1][price]'), 'price_worker_y');
  assert.equal(call.body.get('line_items[1][quantity]'), '3');
  // company B buys the small package
  r = await api('B', 'POST', '/api/billing/checkout', { plan: 'start' });
  call = stripeCalls.filter((c) => c.url === '/v1/checkout/sessions').at(-1);
  assert.equal(call.body.get('line_items[0][price]'), 'price_start');
  assert.equal(call.body.get('line_items[1][price]'), null);
  stripeState.subs.sub_b = subOf('sub_b', 'cus_2', 2, [{ price: 'price_start' }]);
  assert.equal((await signed({ id: 'evt_b1', object: 'event', type: 'customer.subscription.created', data: { object: stripeState.subs.sub_b } })).status, 200);
  r = await api('B', 'GET', '/api/auth/state');
  assert.equal(r.data.tenant.plan, 'start');
  // in every package: the contracts archive (a few AI documents a month), the accountant's package, a second user, the logbook
  assert.deepEqual(r.data.tenant.features, ['documents', 'export', 'team', 'trips']);
  assert.equal(r.data.tenant.maxUsers, 2);
  assert.equal(r.data.tenant.workerLimit, 0);
  for (const url of ['/api/cashbook', '/api/employees', '/api/time/sites', '/api/recurring', '/api/dunning', '/api/mail/messages', '/api/bank/statements']) {
    r = await api('B', 'GET', url);
    assert.equal(r.status, 403, url);
    assert.match(r.data.error, /باقتك/);
  }
  // what the small package does contain keeps working
  assert.equal((await api('B', 'GET', '/api/invoices')).status, 200);
  assert.equal((await api('B', 'GET', '/api/clients')).status, 200);
  assert.equal((await api('B', 'GET', '/api/mail/unread')).status, 200);
  assert.equal((await api('B', 'GET', `/api/months/${YM}`)).status, 200);
  // the accountant's package, the contracts archive and the logbook of trips are part of every package
  assert.equal((await api('B', 'GET', '/api/documents')).status, 200);
  assert.equal((await api('B', 'GET', '/api/trips')).status, 200);
  r = await api('B', 'GET', `/api/months/${YM}/export`, undefined, { raw: true });
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-type'), /zip/);
  await r.arrayBuffer();
  // receipts read by the AI belong to the bigger packages
  r = await api('B', 'POST', '/api/ai/receipt', {});
  assert.equal(r.status, 403);
  assert.match(r.data.error, /باقتك/);
  r = await api('B', 'POST', '/api/invoices', { kind: 'quote', items: [{ description: 'x', qty: 1, price: 10 }] });
  assert.equal(r.status, 200);
  r = await api('B', 'POST', '/api/invoices', { kind: 'order', items: [{ description: 'x', qty: 1, price: 10 }] });
  assert.equal(r.status, 403, 'order confirmations belong to the bigger packages');
  r = await api('B', 'POST', '/api/auth/users', { name: 'Eins', email: 'eins@b.test', password: 'Geheim-123' });
  assert.equal(r.status, 200, 'the owner and one more user in the small package');
  r = await api('B', 'POST', '/api/auth/users', { name: 'Zwei', email: 'zwei@b.test', password: 'Geheim-123' });
  assert.equal(r.status, 400, 'not a third one');
  // up to the middle one, paid by the year
  r = await api('B', 'POST', '/api/billing/plan', { plan: 'business', interval: 'year' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(stripeState.subs.sub_b.items.data.length, 1);
  assert.equal(stripeState.subs.sub_b.items.data[0].price.id, 'price_business_y');
  r = await api('B', 'GET', '/api/auth/state');
  assert.equal(r.data.tenant.plan, 'business');
  assert.ok(r.data.tenant.features.includes('cashbook') && !r.data.tenant.features.includes('time'));
  assert.equal((await api('B', 'GET', '/api/cashbook')).status, 200);
  assert.equal((await api('B', 'GET', '/api/time/sites')).status, 403);
  assert.equal((await api('B', 'POST', '/api/auth/users', { name: 'Zwei', email: 'zwei@b.test', password: 'Geheim-123' })).status, 200);
  // the big one with two workers more
  r = await api('B', 'POST', '/api/billing/plan', { plan: 'team', interval: 'month', workers: 2 });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.deepEqual(stripeState.subs.sub_b.items.data.map((i) => [i.price.id, i.quantity]), [['price_team', 1], ['price_worker', 2]]);
  r = await api('B', 'GET', '/api/billing/status');
  assert.deepEqual([r.data.packages.bought, r.data.packages.interval, r.data.packages.seats, r.data.workerLimit], ['team', 'month', 2, 4]);
  assert.equal((await api('B', 'GET', '/api/time/sites')).status, 200);
  // fewer workers again: the line of the seats goes
  r = await api('B', 'POST', '/api/billing/plan', { plan: 'team', workers: 0 });
  assert.equal(stripeState.subs.sub_b.items.data.length, 1);
  assert.equal((await api('B', 'GET', '/api/billing/status')).data.workerLimit, 2);
  assert.equal((await api('B', 'POST', '/api/billing/plan', { plan: 'team', workers: 9999 })).status, 400);
  // three people in the office now: the small package (two) is refused until one of them is removed
  r = await api('B', 'POST', '/api/billing/plan', { plan: 'start' });
  assert.equal(r.status, 400);
  assert.match(r.data.error, /مستخدمين/);
  // only the owner changes the package
  await api('Z', 'POST', '/api/auth/login', { email: 'zwei@b.test', password: 'Geheim-123' });
  assert.equal((await api('Z', 'POST', '/api/billing/plan', { plan: 'start' })).status, 403);
});

test('a worker of a company whose package has no working time cannot clock in', async () => {
  // company A subscribes to the middle package after taking the app away from its worker … then the worker's login is gone;
  // here: the subscription arrives from Stripe as "business" while the worker still has the app
  stripeState.subs.sub_a = subOf('sub_a', 'cus_1', 1, [{ price: 'price_business' }]);
  sql("UPDATE tenants SET stripe_customer_id = 'cus_1' WHERE id = 1");
  await signed({ id: 'evt_a1', object: 'event', type: 'customer.subscription.created', data: { object: stripeState.subs.sub_a } });
  let r = await api('W', 'GET', '/api/time/me');
  assert.equal(r.status, 403);
  assert.match(r.data.error, /باقتك/);
  r = await api('W', 'GET', '/api/auth/state');
  assert.deepEqual(r.data.tenant.features, []);
  // back on the big package
  stripeState.subs.sub_a = subOf('sub_a', 'cus_1', 1, [{ price: 'price_team' }]);
  await signed({ id: 'evt_a2', object: 'event', type: 'customer.subscription.updated', data: { object: stripeState.subs.sub_a } });
  assert.equal((await api('W', 'GET', '/api/time/me')).status, 200);
});
