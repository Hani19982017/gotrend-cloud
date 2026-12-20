// The logbook of trips, the accountant's package for a quarter and a year, and the new AI pieces (receipts read by
// the AI, a professional answer to a document, the monthly number of AI documents of the smallest package).
// Run: npm test
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import yauzl from 'yauzl';

const PORT = 3997;
const AI_PORT = 4117;
const BASE = `http://localhost:${PORT}`;
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'gt-trips-'));
let proc;
let fakeAi;
const aiCalls = [];
const jars = {};

async function api(who, method, url, body, { raw = false, form } = {}) {
  const h = { 'x-gt': '1', cookie: jars[who] || '' };
  let payload;
  if (form) payload = form;
  else if (body !== undefined) { h['content-type'] = 'application/json'; payload = JSON.stringify(body); }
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
const YEAR = TODAY.slice(0, 4);
const platformDb = () => new Database(path.join(DATA, 'platform.db'));
function sql(q, ...args) { const d = platformDb(); try { return /^\s*select/i.test(q) ? d.prepare(q).all(...args) : d.prepare(q).run(...args); } finally { d.close(); } }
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
// a one-page PDF, enough for the upload checks
const PDF = Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n');

before(async () => {
  fakeAi = http.createServer(async (req, res) => {
    const body = JSON.parse(await readBody(req));
    aiCalls.push(body);
    res.setHeader('content-type', 'application/json');
    const usage = { input_tokens: 3000, output_tokens: 400 };
    const tool = body.tools?.[0]?.name;
    const use = (name, input) => res.end(JSON.stringify({ content: [{ type: 'tool_use', name, id: 'tu_1', input }], stop_reason: 'tool_use', usage }));
    if (tool === 'save_receipt') {
      if (JSON.stringify(body.messages).length < 0) return use('save_receipt', { is_receipt: false, vendor: '' });
      return use('save_receipt', { is_receipt: true, vendor: 'Bauhaus', date: TODAY, doc_number: 'R-77', total: 59.5, vat_lines: [{ rate: 19, vat: 9.5, gross: 59.5 }], description: 'Werkzeug', payment: 'card', extra: 'x' });
    }
    if (tool === 'save_reply') {
      return use('save_reply', { subject: 'Einspruch – Aktenzeichen 12/345', body: 'Sehr geehrte Damen und Herren,\n\nhiermit lege ich Einspruch ein.\n\nMit freundlichen Grüßen\nChefin A', to_name: 'Stadt Essen', to_email: 'bussgeld@essen.example', explanation: 'هاد اعتراض على المخالفة.' });
    }
    if (tool === 'save_document') {
      return use('save_document', { doc_type: 'letter', category: 'other', title: 'Bußgeldbescheid', counterparty: 'Stadt Essen', reference: '12/345', summary_ar: 'مخالفة سرعة.', summary_de: 'Bußgeld.', important_dates: [] });
    }
    if (String(body.system).startsWith('Translate')) return res.end(JSON.stringify({ content: [{ type: 'text', text: 'ترجمة' }], stop_reason: 'end_turn', usage }));
    return res.end(JSON.stringify({ content: [{ type: 'text', text: 'جواب' }], stop_reason: 'end_turn', usage }));
  });
  await new Promise((r) => fakeAi.listen(AI_PORT, '127.0.0.1', r));
  proc = spawn(process.execPath, ['server/index.js'], {
    env: {
      ...process.env, PORT: String(PORT), DATA_DIR: DATA, NO_JOBS: '1', APP_URL: BASE, API_RATE_LIMIT: '100000', AUTH_RATE_LIMIT: '1000', ACCOUNT_RATE_LIMIT: '1000',
      REQUIRE_EMAIL_VERIFICATION: '0', ANTHROPIC_API_KEY: 'test-key', ANTHROPIC_BASE_URL: `http://127.0.0.1:${AI_PORT}`,
      // the three packages are sold (nothing is bought through Stripe here: the tests set what a company bought)
      STRIPE_SECRET_KEY: 'sk_test_fake', STRIPE_PRICE_START: 'price_start', STRIPE_PRICE_BUSINESS: 'price_business', STRIPE_PRICE_TEAM: 'price_team',
      AI_DOCS_START: '2',
    },
    stdio: 'pipe',
  });
  proc.stderr.on('data', (d) => { if (!/\[security\]|ValidationError|\[push\]|\[ai\]/.test(String(d))) process.stderr.write(d); });
  for (let i = 0; i < 300; i++) {
    try { const r = await fetch(`${BASE}/api/health`); if (r.ok) return; } catch { /* wait */ }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('server did not start');
});
after(() => { proc?.kill(); fakeAi?.close(); fs.rmSync(DATA, { recursive: true, force: true }); });

const C = {};
const buy = (tenantId, plan) => sql("UPDATE tenants SET sub_status = 'active', plan = ? WHERE id = ?", plan, tenantId);

test('cars: plate and odometer; a car with trips keeps its plate; another company sees nothing', async () => {
  let r = await api('A', 'POST', '/api/auth/signup', { company: 'Flink Transporte', name: 'Chefin A', email: 'chef@a.test', password: 'Geheim-123', acceptTerms: true, business: true, country: 'DE', lang: 'ar' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  r = await api('B', 'POST', '/api/auth/signup', { company: 'Beta UG', name: 'Chef B', email: 'chef@b.test', password: 'Geheim-123', acceptTerms: true, business: true, country: 'DE' });
  assert.equal(r.status, 200);
  await api('A', 'PUT', '/api/settings', { company: { owner: 'Aylin Flink', street: 'Hauptstr. 1', zip: '45879', city: 'Gelsenkirchen' } });
  assert.equal((await api('A', 'POST', '/api/trips/vehicles', { plate: 'x' })).status, 400);
  r = await api('A', 'POST', '/api/trips/vehicles', { plate: 'ge ab 1234', name: 'Sprinter', start_km: '45.200' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  C.van = r.data.id;
  assert.equal(r.data.plate, 'GE AB 1234');
  assert.equal(r.data.last_km, 45200);
  assert.equal(r.data.kind, 'company');
  assert.equal(r.data.private_use, false);
  assert.equal((await api('A', 'POST', '/api/trips/vehicles', { plate: 'GE AB 1234' })).status, 400, 'a plate once');
  // the owner's own car for business trips: a flat amount per kilometre, business trips only
  r = await api('A', 'POST', '/api/trips/vehicles', { plate: 'GE XY 99', kind: 'private', start_km: 1000, private_use: true, worker_use: true });
  C.own = r.data.id;
  assert.deepEqual([r.data.kind, r.data.private_use, r.data.worker_use, r.data.rate_cents], ['private', false, false, 30]);
  // a company car that is also driven privately
  r = await api('A', 'POST', '/api/trips/vehicles', { plate: 'GE CH 1', name: 'Chef-Auto', start_km: 20000, private_use: true });
  C.boss = r.data.id;
  assert.equal(r.data.private_use, true);
  assert.equal((await api('B', 'GET', '/api/trips/vehicles')).data.length, 0);
  assert.equal((await api('B', 'PUT', `/api/trips/vehicles/${C.van}`, { name: 'x' })).status, 404);
});

test('a trip needs what the tax office asks for; private trips keep kilometres only', async () => {
  const base = { vehicle_id: C.van, day: TODAY, start_time: '00:01', end_time: '00:02', start_km: 45200, end_km: 45235, from_place: 'Büro', to_place: 'Essen, Kunde Müller', purpose: 'Lieferung', partner: 'Müller GmbH' };
  assert.equal((await api('A', 'POST', '/api/trips', { ...base, to_place: '' })).status, 400, 'destination');
  assert.equal((await api('A', 'POST', '/api/trips', { ...base, purpose: '' })).status, 400, 'purpose');
  assert.equal((await api('A', 'POST', '/api/trips', { ...base, end_km: 45100 })).status, 400, 'odometer backwards');
  assert.equal((await api('A', 'POST', '/api/trips', { ...base, day: '2999-01-01' })).status, 400, 'future');
  assert.equal((await api('A', 'POST', '/api/trips', { ...base, end_time: '00:00' })).status, 400, 'ends before it starts');
  assert.equal((await api('A', 'POST', '/api/trips', { ...base, driver_kind: 'other' })).status, 400, 'a driver by name');
  let r = await api('A', 'POST', '/api/trips', base);
  assert.equal(r.status, 200, JSON.stringify(r.data));
  C.trip = r.data.id;
  assert.deepEqual([r.data.km, r.data.kind, r.data.driver_name, r.data.status, r.data.late, r.data.gap_km], [35, 'business', 'Aylin Flink', 'done', false, 0]);
  // this car is never driven privately: a "private" trip is refused its kind and stays a business trip with all fields
  r = await api('A', 'POST', '/api/trips', { ...base, kind: 'private', start_km: 45240, end_km: 45250, start_time: '00:03', end_time: '00:04' });
  assert.equal(r.data.kind, 'business');
  assert.equal(r.data.gap_km, 5, '5 km nobody wrote down');
  // the boss's car: private kilometres without where and why
  r = await api('A', 'POST', '/api/trips', { vehicle_id: C.boss, kind: 'private', day: TODAY, start_time: '00:01', end_time: '00:02', start_km: 20000, end_km: 20040, to_place: 'geheim', purpose: 'geheim', partner: 'geheim' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.deepEqual([r.data.kind, r.data.to_place, r.data.purpose, r.data.partner], ['private', '', '', '']);
  r = await api('A', 'POST', '/api/trips', { vehicle_id: C.boss, kind: 'commute', day: TODAY, start_time: '00:03', end_time: '00:04', start_km: 20040, end_km: 20052 });
  assert.equal(r.data.purpose, 'Wohnung – Betrieb');
  // the owner's own car
  r = await api('A', 'POST', '/api/trips', { vehicle_id: C.own, day: TODAY, start_time: '00:01', end_time: '00:02', start_km: 1000, end_km: 1100, to_place: 'Köln', purpose: 'Messe' });
  assert.equal(r.status, 200);
  r = await api('A', 'GET', `/api/trips?ym=${YM}`);
  assert.equal(r.data.trips.length, 5);
  assert.deepEqual(r.data.totals, { business_km: 35 + 10 + 100, private_km: 40, commute_km: 12, trips: 5 });
  assert.equal((await api('A', 'GET', `/api/trips?ym=${YM}&vehicle=${C.van}`)).data.trips.length, 2);
  assert.equal((await api('B', 'GET', `/api/trips?ym=${YM}`)).data.trips.length, 0);
});

test('nothing is deleted: a change needs a reason and is kept, a wrong trip is cancelled and stays', async () => {
  let r = await api('A', 'PUT', `/api/trips/${C.trip}`, { end_km: 45236 });
  assert.equal(r.status, 400);
  assert.match(r.data.error, /سبب/);
  r = await api('A', 'PUT', `/api/trips/${C.trip}`, { end_km: 45236, purpose: 'Lieferung Paletten', reason: 'Tippfehler beim Kilometerstand' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.deepEqual([r.data.km, r.data.edits], [36, 1]);
  r = await api('A', 'GET', `/api/trips/${C.trip}/edits`);
  assert.equal(r.data.length, 1);
  assert.equal(r.data[0].reason, 'Tippfehler beim Kilometerstand');
  assert.deepEqual(r.data[0].change.map((c) => [c.field, c.from, c.to]), [['end_km', 45235, 45236], ['purpose', 'Lieferung', 'Lieferung Paletten']]);
  assert.equal((await api('A', 'DELETE', `/api/trips/${C.trip}`)).status, 404, 'there is no delete');
  assert.equal((await api('A', 'POST', `/api/trips/${C.trip}/void`, {})).status, 400);
  r = await api('A', 'POST', `/api/trips/${C.trip}/void`, { reason: 'doppelt eingetragen' });
  assert.equal(r.data.status, 'void');
  assert.equal((await api('A', 'PUT', `/api/trips/${C.trip}`, { end_km: 1, reason: 'nochmal' })).status, 400);
  r = await api('A', 'GET', `/api/trips?ym=${YM}`);
  assert.equal(r.data.trips.length, 5, 'the cancelled trip stays in the book');
  assert.equal(r.data.totals.business_km, 10 + 100, 'but does not count');
  // a car with trips keeps plate and first odometer; it cannot be deleted, only switched off
  assert.equal((await api('A', 'PUT', `/api/trips/vehicles/${C.van}`, { plate: 'GE ZZ 1' })).status, 400);
  assert.equal((await api('A', 'DELETE', `/api/trips/vehicles/${C.van}`)).status, 400);
  assert.equal((await api('A', 'PUT', `/api/trips/vehicles/${C.van}`, { name: 'Sprinter weiß' })).data.name, 'Sprinter weiß');
  // the book on paper
  r = await api('A', 'GET', `/api/trips/export.pdf?ym=${YM}`, undefined, { raw: true });
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-type'), /pdf/);
  assert.equal(Buffer.from(await r.arrayBuffer()).subarray(0, 5).toString(), '%PDF-');
  r = await api('A', 'GET', `/api/trips/export.csv?ym=${YM}&vehicle=${C.van}`);
  assert.match(r.data, /GE AB 1234/);
  assert.match(r.data, /storniert/);
  assert.match(r.data, /doppelt eingetragen/);
  assert.doesNotMatch(r.data, /GE CH 1/);
  r = await api('A', 'GET', `/api/trips/summary?year=${YEAR}`);
  const own = r.data.vehicles.find((v) => v.vehicle_id === C.own);
  assert.equal(own.allowance_cents, 100 * 30, '100 km × 0,30 €');
  const boss = r.data.vehicles.find((v) => v.vehicle_id === C.boss);
  assert.deepEqual([boss.private_km, boss.commute_km, boss.business_share], [40, 12, 0]);
});

test('a worker starts and ends a trip from the phone; an ordered car asks for the driver\'s address', async () => {
  let r = await api('A', 'POST', '/api/employees', { first_name: 'Emre', last_name: 'Kaya', employment: 'fulltime', start_date: '2026-01-01' });
  C.emp = r.data.id;
  r = await api('A', 'POST', `/api/employees/${C.emp}/access`);
  assert.equal(r.status, 200, JSON.stringify(r.data));
  r = await api('W', 'POST', '/api/auth/join', { code: r.data.code, password: '482915' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  r = await api('W', 'GET', '/api/trips/me');
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.enabled, true);
  assert.deepEqual(r.data.vehicles.map((v) => v.plate), ['GE AB 1234', 'GE CH 1'], 'company cars only, not the owner\'s own');
  assert.equal(r.data.vehicles[0].last_km, 45250);
  // the books of the company stay closed to the worker
  assert.equal((await api('W', 'GET', `/api/trips?ym=${YM}`)).status, 403);
  assert.equal((await api('W', 'POST', '/api/trips/vehicles', { plate: 'X 1' })).status, 403);
  assert.equal((await api('A', 'GET', '/api/trips/me')).status, 403, 'the owner has no driver login');
  assert.equal((await api('W', 'POST', '/api/trips/me/start', { vehicle_id: C.own, start_km: 1100 })).status, 400, 'not the owner\'s own car');
  assert.equal((await api('W', 'POST', '/api/trips/me/stop', { end_km: 1 })).status, 400, 'nothing runs');
  r = await api('W', 'POST', '/api/trips/me/start', { vehicle_id: C.van, start_km: 45250, from_place: 'Lager' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.open.plate, 'GE AB 1234');
  assert.equal((await api('W', 'POST', '/api/trips/me/start', { vehicle_id: C.boss, start_km: 20052 })).status, 400, 'one trip at a time');
  // the office sees the running trip and cannot write another one into the same car meanwhile
  r = await api('A', 'GET', `/api/trips?ym=${YM}`);
  assert.equal(r.data.open.length, 1);
  assert.equal(r.data.open[0].driver_name, 'Emre Kaya');
  assert.equal((await api('A', 'POST', '/api/trips', { vehicle_id: C.van, day: TODAY, start_time: '00:05', end_time: '00:06', start_km: 45250, end_km: 45260, to_place: 'x', purpose: 'y' })).status, 400);
  assert.equal((await api('W', 'POST', '/api/trips/me/stop', { end_km: 45200, to_place: 'Essen', purpose: 'Lieferung' })).status, 400);
  assert.equal((await api('W', 'POST', '/api/trips/me/stop', { end_km: 45300, to_place: '', purpose: 'Lieferung' })).status, 400);
  r = await api('W', 'POST', '/api/trips/me/stop', { end_km: 45300, to_place: 'Essen, Baustelle Nord', purpose: 'Material liefern', partner: 'Bau AG' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.deepEqual([r.data.done.km, r.data.done.status, r.data.done.from_place], [50, 'done', 'Lager']);
  r = await api('A', 'GET', `/api/trips?ym=${YM}&vehicle=${C.van}`);
  const t = r.data.trips.at(-1);
  assert.deepEqual([t.driver_kind, t.driver_name, t.source, t.km, t.kind], ['employee', 'Emre Kaya', 'worker', 50, 'business']);
  // an authority ordered a logbook for the van: the driver's address belongs to every trip
  await api('A', 'PUT', `/api/trips/vehicles/${C.van}`, { ordered: true });
  r = await api('W', 'POST', '/api/trips/me/start', { vehicle_id: C.van, start_km: 45300 });
  assert.equal(r.status, 400);
  assert.match(r.data.error, /عنوان/);
  r = await api('W', 'POST', '/api/trips/me/start', { vehicle_id: C.van, start_km: 45300, driver_address: 'Ringstr. 5, 45879 Gelsenkirchen' });
  assert.equal(r.status, 200);
  // the driver forgot to end it: the office ends the trip
  r = await api('A', 'POST', `/api/trips/${r.data.open.id}/finish`, { end_km: 45320, to_place: 'Büro', purpose: 'Rückfahrt' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.deepEqual([r.data.status, r.data.km, r.data.driver_address], ['done', 20, 'Ringstr. 5, 45879 Gelsenkirchen']);
  assert.equal((await api('W', 'GET', '/api/trips/me')).data.open, null);
});

test('who may see the logbook: the area of a team member, the accountant reads only', async () => {
  let r = await api('A', 'POST', '/api/auth/users', { name: 'Büro', email: 'buero@a.test', password: 'Geheim-123', permissions: ['receipts'] });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  await api('M', 'POST', '/api/auth/login', { email: 'buero@a.test', password: 'Geheim-123' });
  assert.equal((await api('M', 'GET', `/api/trips?ym=${YM}`)).status, 403);
  await api('A', 'PUT', `/api/auth/users/${r.data.id}`, { permissions: ['receipts', 'trips'] });
  assert.equal((await api('M', 'GET', `/api/trips?ym=${YM}`)).status, 200);
});

test('the accountant\'s package: a month, a quarter, a year — with the logbook inside', async () => {
  let r = await api('A', 'GET', `/api/months/${YM}/export`, undefined, { raw: true });
  assert.equal(r.status, 200);
  let names = await zipNames(r);
  assert.ok(names.includes(`NIVO_Buchhaltung_${YM}/10_Fahrtenbuch/Fahrtenbuch_${YM}.pdf`), names.join('\n'));
  assert.ok(names.includes(`NIVO_Buchhaltung_${YM}/10_Fahrtenbuch/Fahrtenbuch_${YM}.csv`));
  assert.ok(names.includes(`NIVO_Buchhaltung_${YM}/00_Monatsuebersicht_${YM}.pdf`));
  // the quarter of today
  const q = Math.floor((Number(YM.slice(5)) - 1) / 3);
  const from = `${YEAR}-${String(q * 3 + 1).padStart(2, '0')}`;
  const to = `${YEAR}-${String(q * 3 + 3).padStart(2, '0')}`;
  r = await api('A', 'GET', `/api/periods/export?from=${from}&to=${to}`, undefined, { raw: true });
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-disposition'), new RegExp(`NIVO_Buchhaltung_${YEAR}-Q${q + 1}\\.zip`));
  names = await zipNames(r);
  const root = `NIVO_Buchhaltung_${YEAR}-Q${q + 1}`;
  assert.ok(names.includes(`${root}/00_Uebersicht_${YEAR}-Q${q + 1}.csv`), names.slice(0, 12).join('\n'));
  assert.ok(names.includes(`${root}/00_Buchungsliste_${YEAR}-Q${q + 1}.csv`));
  assert.equal(names.filter((n) => /\/00_Monatsuebersicht_\d{4}-\d{2}\.pdf$/.test(n)).length, 3, 'three months, each in its folder');
  assert.ok(names.some((n) => n.startsWith(`${root}/${YM}_`) && n.endsWith(`10_Fahrtenbuch/Fahrtenbuch_${YM}.pdf`)));
  // the whole year, with the year's report on top
  r = await api('A', 'GET', `/api/periods/export?from=${YEAR}-01&to=${YEAR}-12`, undefined, { raw: true });
  assert.equal(r.status, 200);
  names = await zipNames(r);
  assert.ok(names.includes(`NIVO_Buchhaltung_${YEAR}/00_Jahresbericht_${YEAR}.pdf`));
  assert.equal(names.filter((n) => /\/00_Monatsuebersicht_\d{4}-\d{2}\.pdf$/.test(n)).length, 12);
  assert.equal((await api('A', 'GET', `/api/periods/export?from=${YEAR}-05&to=${YEAR}-02`)).status, 400);
  assert.equal((await api('A', 'GET', `/api/periods/export?from=2020-01&to=2021-06`)).status, 400, 'twelve months at most');
  assert.equal((await api('A', 'GET', '/api/periods/export?from=x&to=y')).status, 400);
  assert.equal((await api('W', 'GET', `/api/periods/export?from=${from}&to=${to}`)).status, 403, 'not for a worker');
  // every package has it: also the smallest one
  buy(2, 'start');
  r = await api('B', 'GET', `/api/periods/export?from=${from}&to=${to}`, undefined, { raw: true });
  assert.equal(r.status, 200);
  await r.arrayBuffer();
});

test('receipts read by the AI: the form gets vendor, date, amount and VAT; only in the bigger packages', async () => {
  const fd = () => { const f = new FormData(); f.append('file', new Blob([PDF], { type: 'application/pdf' }), 'bon.pdf'); return f; };
  let r = await api('A', 'POST', '/api/ai/receipt', undefined, { form: fd() });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.deepEqual(r.data, { is_receipt: true, vendor: 'Bauhaus', date: TODAY, doc_number: 'R-77', amount_cents: 5950, vat_rate: 19, vat_split: '', description: 'Werkzeug', payment_method: 'card' });
  assert.equal(aiCalls.at(-1).tools[0].name, 'save_receipt');
  assert.equal(aiCalls.at(-1).messages[0].content[0].type, 'document');
  assert.equal((await api('A', 'POST', '/api/ai/receipt', {})).status, 400, 'no file');
  // company B bought the small package
  r = await api('B', 'POST', '/api/ai/receipt', undefined, { form: fd() });
  assert.equal(r.status, 403);
  assert.match(r.data.error, /باقتك/);
  // a member without the receipts area may not use it
  await api('A', 'PUT', `/api/auth/users/${(await api('A', 'GET', '/api/auth/users')).data.users.find((u) => u.email === 'buero@a.test').id}`, { permissions: ['trips'] });
  assert.equal((await api('M', 'POST', '/api/ai/receipt', undefined, { form: fd() })).status, 403);
});

test('a professional answer in the company\'s name; the small package has a number of AI documents a month', async () => {
  const upload = async (who) => {
    const f = new FormData();
    f.append('file', new Blob([PDF], { type: 'application/pdf' }), 'Bescheid.pdf');
    f.append('analyze', '1');
    return api(who, 'POST', '/api/documents', undefined, { form: f });
  };
  let r = await upload('A');
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const doc = r.data.document.id;
  assert.equal((await api('A', 'POST', '/api/ai/reply', { source: 'document', id: doc, goal: 'x' })).status, 400, 'say what to write');
  r = await api('A', 'POST', '/api/ai/reply', { source: 'document', id: doc, goal: 'بدي أعترض على المخالفة', lang: 'de', ownerLang: 'ar' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.deepEqual(Object.keys(r.data).sort(), ['body', 'explanation', 'subject', 'to_email', 'to_name']);
  assert.match(r.data.body, /Einspruch/);
  assert.equal(r.data.to_email, 'bussgeld@essen.example');
  const sent = aiCalls.at(-1);
  assert.match(sent.system, /German/);
  assert.match(sent.system, /Aylin Flink/, 'the company signs');
  assert.match(sent.system, /Arabic/);
  assert.match(JSON.stringify(sent.messages), /بدي أعترض/);
  assert.equal((await api('B', 'POST', '/api/ai/reply', { source: 'document', id: doc, goal: 'بدي أعترض' })).status, 404, 'another company\'s document');
  r = await api('A', 'GET', '/api/ai/usage');
  assert.deepEqual([r.data.docsLimit, r.data.docsUsed], [null, null], 'no number during the free days');

  // company B (small package, two documents a month in this test)
  r = await api('B', 'GET', '/api/ai/usage');
  assert.deepEqual([r.data.docsLimit, r.data.docsUsed], [2, 0]);
  const d1 = (await upload('B')).data.document.id;
  // the same document again and again counts once
  assert.equal((await api('B', 'POST', '/api/ai/translate', { source: 'document', id: d1, lang: 'ar' })).status, 200);
  assert.equal((await api('B', 'POST', '/api/ai/chat', { source: 'document', id: d1, messages: [{ role: 'user', content: 'شو هاد؟' }] })).status, 200);
  assert.equal((await api('B', 'POST', '/api/ai/reply', { source: 'document', id: d1, goal: 'بدي مهلة أطول' })).status, 200);
  assert.equal((await api('B', 'GET', '/api/ai/usage')).data.docsUsed, 1);
  const up2 = await upload('B');
  assert.equal(up2.data.aiError, null);
  assert.equal((await api('B', 'GET', '/api/ai/usage')).data.docsUsed, 2);
  // the third one is stored, but the AI does not read it any more this month
  const up3 = await upload('B');
  assert.equal(up3.status, 200);
  assert.match(up3.data.aiError, /مستندات/);
  const d3 = up3.data.document.id;
  r = await api('B', 'POST', '/api/ai/translate', { source: 'document', id: d3, lang: 'ar' });
  assert.equal(r.status, 403);
  assert.match(r.data.error, /باقة الأعمال/);
  assert.equal((await api('B', 'POST', '/api/ai/reply', { source: 'document', id: d3, goal: 'بدي أعترض' })).status, 403);
  assert.equal((await api('B', 'POST', '/api/ai/chat', { source: 'document', id: d1, messages: [{ role: 'user', content: 'وكمان؟' }] })).status, 200, 'the two of this month keep working');
  // the bigger package has no number
  buy(2, 'business');
  assert.equal((await api('B', 'POST', '/api/ai/translate', { source: 'document', id: d3, lang: 'ar' })).status, 200);
  assert.equal((await api('B', 'GET', '/api/ai/usage')).data.docsLimit, null);
});
