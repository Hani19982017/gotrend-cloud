// The app attacked from the outside, the way a scanner or a curious customer would try it: no login, forged requests
// from another site, guessing passwords, peeking into another company, path tricks, oversized and disguised files,
// injected text, hidden files on the server, error messages that say too much. The server runs as on the live
// system (NODE_ENV=production). Run: npm test
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const PORT = 3991;
const BASE = `http://localhost:${PORT}`;
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'gt-attack-'));
const OUTBOX = path.join(DATA, 'outbox.jsonl');
let proc;
const jars = {};
async function api(who, method, url, body, { form = null, raw = false, headers = {}, noGt = false } = {}) {
  const h = { cookie: jars[who] || '', ...headers };
  if (!noGt) h['x-gt'] = '1';
  let payload;
  if (form) payload = form;
  else if (typeof body === 'string') { h['content-type'] = 'application/json'; payload = body; }
  else if (body !== undefined) { h['content-type'] = 'application/json'; payload = JSON.stringify(body); }
  const res = await fetch(BASE + url, { method, headers: h, body: payload, redirect: 'manual' });
  const sc = res.headers.get('set-cookie');
  if (sc && who) jars[who] = sc.split(';')[0];
  if (raw) return res;
  const text = await res.text();
  let data = text;
  try { data = JSON.parse(text); } catch { /* text */ }
  return { status: res.status, data, headers: res.headers, text };
}
const PDF = Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj 2 0 obj<</Type/Pages/Kids[]/Count 0>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n');

before(async () => {
  proc = spawn(process.execPath, ['server/index.js'], {
    env: { ...process.env, PORT: String(PORT), DATA_DIR: DATA, NO_JOBS: '1', NODE_ENV: 'production', API_RATE_LIMIT: '100000', AUTH_RATE_LIMIT: '1000',
      MAIL_OUTBOX_FILE: OUTBOX, REQUIRE_EMAIL_VERIFICATION: '0', APP_URL: BASE },
    stdio: 'pipe',
  });
  proc.stderr.on('data', (d) => { if (!/\[security\]|ValidationError/.test(String(d))) process.stderr.write(d); });
  for (let i = 0; i < 300; i++) {
    try { const r = await fetch(`${BASE}/api/health`); if (r.ok) return; } catch { /* wait */ }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('server did not start');
});
after(() => { proc?.kill(); fs.rmSync(DATA, { recursive: true, force: true }); });

let A = {};
let B = {};
test('two companies to attack each other', async () => {
  let r = await api('A', 'POST', '/api/auth/signup', { company: 'Alpha GmbH', name: 'Anna', email: 'anna@alpha.test', password: 'Geheim-123', acceptTerms: true, business: true, country: 'DE', role: 'admin', tenant_id: 999, isAdmin: true });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  r = await api('A', 'GET', '/api/auth/state');
  assert.equal(r.data.user.role, 'owner', 'a role in the sign-up form is ignored');
  assert.equal(r.data.user.isAdmin, false, 'nobody becomes admin by asking');
  r = await api('B', 'POST', '/api/auth/signup', { company: 'Beta GmbH', name: 'Ben', email: 'ben@beta.test', password: 'Geheim-123', acceptTerms: true, business: true, country: 'DE' });
  assert.equal(r.status, 200);

  const f = new FormData();
  f.append('files', new Blob([PDF], { type: 'application/pdf' }), 'beleg.pdf');
  f.append('folder', 'purchase'); f.append('date', '2026-12-01'); f.append('vendor', '<img src=x onerror=alert(1)>'); f.append('amount', '10');
  r = await api('A', 'POST', '/api/entries', undefined, { form: f });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  A.entry = r.data.entry.id; A.file = r.data.entry.files[0].id;
  r = await api('A', 'POST', '/api/clients', { company: 'Kunde "><script>alert(1)</script>', street: 'Weg 1', zip: '1', city: 'X' });
  A.client = r.data.id;
  r = await api('A', 'POST', '/api/invoices', { client_id: A.client, items: [{ description: '=HYPERLINK("http://evil")', qty: 1, price: 100 }] });
  A.invoice = r.data.id;
  r = await api('A', 'POST', `/api/invoices/${A.invoice}/issue`);
  assert.equal(r.status, 200, 'injected text does not break the invoice PDF');
  r = await api('A', 'POST', '/api/bank/import', undefined, { form: (() => { const x = new FormData(); x.append('file', new Blob(['Buchungstag;Name;Betrag\n01.12.2026;Shop;-10,00\n']), 'k.csv'); return x; })() });
  A.bankLine = (await api('A', 'GET', '/api/bank?month=2026-12')).data.transactions[0].id;
});

test('1 · without a login nothing is open', async () => {
  const routes = [['GET', '/api/months/2026-12'], ['GET', '/api/entries'], ['GET', `/api/files/${A.file}`], ['GET', '/api/invoices'], ['GET', '/api/clients'],
    ['GET', '/api/settings'], ['GET', '/api/bank?month=2026-12'], ['GET', '/api/admin/overview'], ['GET', '/api/admin/security'], ['GET', '/api/backup/download'],
    ['GET', '/api/months/2026-12/export'], ['GET', '/api/reports/year?year=2026'], ['POST', '/api/entries'], ['POST', '/api/bank/import'], ['DELETE', `/api/entries/${A.entry}`],
    ['GET', '/api/auth/users'], ['GET', '/api/audit'], ['GET', '/api/documents'], ['GET', '/api/mail/settings']];
  for (const [m, u] of routes) {
    const r = await api(null, m, u);
    assert.equal(r.status, 401, `${m} ${u} → ${r.status}`);
  }
});

test('16 · a form on another website cannot act for the logged-in person (CSRF), and no other site may read answers (CORS)', async () => {
  let r = await api('A', 'POST', '/api/clients', { company: 'Fremd', street: 'x', zip: '1', city: 'x' }, { noGt: true, headers: { origin: 'https://evil.example' } });
  assert.equal(r.status, 403);
  r = await api('A', 'DELETE', `/api/entries/${A.entry}`, undefined, { noGt: true });
  assert.equal(r.status, 403);
  const pre = await fetch(`${BASE}/api/months/2026-12`, { method: 'OPTIONS', headers: { origin: 'https://evil.example', 'access-control-request-method': 'GET', 'access-control-request-headers': 'x-gt' } });
  assert.equal(pre.headers.get('access-control-allow-origin'), null);
  r = await api('A', 'GET', '/api/months/2026-12', undefined, { headers: { origin: 'https://evil.example' } });
  assert.equal(r.headers.get('access-control-allow-origin'), null);
  assert.equal(r.headers.get('access-control-allow-credentials'), null);
});

test('14 · 15 · 20 · security headers, the session cookie, no traces of the technology', async () => {
  for (const u of ['/', '/login', '/api/health']) {
    const r = await api(null, 'GET', u);
    const h = r.headers;
    assert.match(h.get('content-security-policy') || '', /default-src 'self'/, u);
    assert.match(h.get('content-security-policy') || '', /script-src 'self'(;|$)/, `${u}: no inline scripts`);
    assert.match(h.get('content-security-policy') || '', /frame-ancestors '(self|none)'/, `${u}: no other site may frame it (clickjacking)`);
    assert.match(h.get('strict-transport-security') || '', /max-age=\d{7,}/, u);
    assert.equal(h.get('x-content-type-options'), 'nosniff');
    assert.ok(h.get('x-frame-options'), u);
    assert.ok(h.get('referrer-policy'), u);
    assert.ok(h.get('permissions-policy'), `${u}: no microphone, location, payment API for scripts`);
    assert.equal(h.get('x-powered-by'), null);
  }
  const login = await api('C', 'POST', '/api/auth/login', { email: 'anna@alpha.test', password: 'Geheim-123' });
  const cookie = login.headers.get('set-cookie');
  assert.match(cookie, /HttpOnly/);
  assert.match(cookie, /SameSite=Lax/);
  assert.match(cookie, /Secure/, 'on the live server the cookie only travels encrypted');
  // malformed JSON: a short answer, no stack trace or file paths
  const bad = await api('A', 'POST', '/api/clients', '{"company": ');
  assert.equal(bad.status, 400);
  assert.doesNotMatch(bad.text, /at \w+ \(|node_modules|\/server\/|SyntaxError/);
});

test('23 · 2 · 11 · no hidden files, sources, keys or source maps are served', async () => {
  for (const u of ['/.env', '/.env.production', '/package.json', '/package-lock.json', '/render.yaml', '/server/index.js', '/server/auth.js', '/data/platform.db',
    '/client/src/App.tsx', '/.git/config', '/.git/HEAD', '/backup.zip', '/docs/LAUNCH.md', '/test/attack.test.js', '/node_modules/express/package.json']) {
    const r = await api(null, 'GET', u);
    assert.ok(r.status === 404 || /<div id="root">/.test(r.text), `${u} → ${r.status}`);
    assert.doesNotMatch(r.text, /"dependencies"|APP_SECRET|STRIPE_SECRET|SQLite format|import express|\[core\]/, u);
  }
  const html = await api(null, 'GET', '/login');
  const scripts = [...html.text.matchAll(/src="(\/assets\/[^"]+\.js)"/g)].map((m) => m[1]);
  assert.ok(scripts.length);
  for (const s of scripts) {
    const js = await api(null, 'GET', s);
    assert.doesNotMatch(js.text, /sk_(live|test)_|sk-ant-|whsec_|SMTP_PASS|APP_SECRET|ANTHROPIC_API_KEY/, `${s}: no keys in the browser code`);
    assert.doesNotMatch(js.text, /sourceMappingURL/, `${s}: no source map`);
    assert.equal((await api(null, 'GET', `${s}.map`)).text.includes('"sources"'), false);
  }
});

test('1 · 8 · guessing passwords: the account locks, failed logins are logged, wrong addresses take as long as wrong passwords', async () => {
  for (let i = 0; i < 8; i++) {
    const r = await api(null, 'POST', '/api/auth/login', { email: 'ben@beta.test', password: `falsch${i}` }, { headers: { 'x-forwarded-for': `10.0.0.${i}` } });
    assert.equal(r.status, 401);
  }
  let r = await api(null, 'POST', '/api/auth/login', { email: 'ben@beta.test', password: 'Geheim-123' });
  assert.equal(r.status, 429, 'locked even with the right password, from any address');
  // the owner gets back in with a new password from the e-mail link; the link works once and only half an hour
  r = await api(null, 'POST', '/api/auth/forgot', { email: 'ben@beta.test' });
  assert.equal(r.status, 200);
  const mail = fs.readFileSync(OUTBOX, 'utf8').trim().split('\n').map((l) => JSON.parse(l)).reverse().find((m) => m.to === 'ben@beta.test');
  assert.match(mail.text, /30 Minuten/);
  const token = decodeURIComponent(mail.text.match(/reset\?token=([^\s]+)/)[1]);
  r = await api('B2', 'POST', '/api/auth/reset', { token, password: 'Neu-Geheim-456' });
  assert.equal(r.status, 200);
  r = await api('B3', 'POST', '/api/auth/reset', { token, password: 'Nochmal-789' });
  assert.equal(r.status, 400, 'a reset link works once');
  r = await api('B', 'POST', '/api/auth/login', { email: 'ben@beta.test', password: 'Neu-Geheim-456' });
  assert.equal(r.status, 200, 'after the reset the lock is lifted');

  // timing: an unknown address costs the same as a wrong password (no guessing which addresses have accounts)
  const time = async (email) => { const t = performance.now(); await api(null, 'POST', '/api/auth/login', { email, password: 'x-falsch' }); return performance.now() - t; };
  const known = []; const unknown = [];
  for (let i = 0; i < 3; i++) { known.push(await time('anna@alpha.test')); unknown.push(await time(`niemand${i}@nirgends.test`)); }
  const med = (a) => a.sort((x, y) => x - y)[1];
  assert.ok(med(unknown) > med(known) * 0.5, `unknown ${med(unknown).toFixed(0)} ms vs known ${med(known).toFixed(0)} ms`);
  assert.equal((await api(null, 'POST', '/api/auth/login', { email: 'niemand@nirgends.test', password: 'x' })).data.error, (await api(null, 'POST', '/api/auth/login', { email: 'anna@alpha.test', password: 'x' })).data.error, 'the same answer');
});

test('9 · 8 · admin pages: closed to customers, and the attempt is recorded', async () => {
  let r = await api('A', 'GET', '/api/admin/overview');
  assert.equal(r.status, 403);
  r = await api('A', 'POST', '/api/admin/tenants/1/extend', {});
  assert.equal(r.status, 403);
});

test('3 · company B cannot see or change anything of company A, whatever id it tries', async () => {
  for (const [m, u, body] of [['GET', `/api/entries/${A.entry}`], ['GET', `/api/files/${A.file}`], ['GET', `/api/invoices/${A.invoice}`], ['GET', `/api/clients/${A.client}`],
    ['PUT', `/api/clients/${A.client}`, { company: 'gehackt' }], ['DELETE', `/api/entries/${A.entry}`], ['POST', `/api/invoices/${A.invoice}/paid`, {}],
    ['POST', `/api/bank/${A.bankLine}/link`, { ignore: true }], ['GET', `/api/bank/${A.bankLine}/candidates`]]) {
    const r = await api('B', m, u, body);
    assert.ok([403, 404].includes(r.status), `${m} ${u} → ${r.status}`);
  }
  const r = await api('A', 'GET', `/api/entries/${A.entry}`);
  assert.equal(r.status, 200, 'A still has everything');
  assert.equal(r.data.vendor, '<img src=x onerror=alert(1)>', 'text is stored as text (React shows it as text, never as HTML)');
});

test('10 · 6 · path tricks, SQL tricks and absurd input', async () => {
  for (const u of ['/api/files/..%2f..%2fplatform.db', '/api/files/1%00', `/api/files/${A.file}/%2e%2e/%2e%2e/etc/passwd`, '/api/months/..%2F..%2F', '/api/months/2026-13']) {
    const r = await api('A', 'GET', u);
    assert.ok([400, 404].includes(r.status), `${u} → ${r.status}`);
  }
  let r = await api('A', 'GET', `/api/entries?q=${encodeURIComponent("' OR 1=1; DROP TABLE entries; --")}`);
  assert.equal(r.status, 200);
  assert.equal(r.data.length ?? r.data.entries?.length ?? 0, 0, 'the text is searched for, not run');
  r = await api('A', 'GET', `/api/clients?q=${encodeURIComponent('%" UNION SELECT * FROM users --')}`);
  assert.equal(r.status, 200);
  r = await api('A', 'GET', `/api/entries/${A.entry}`);
  assert.equal(r.status, 200, 'still there');
  r = await api('A', 'POST', '/api/entries', { folder: 'purchase', date: 'gestern', vendor: 'x', amount: '10' });
  assert.equal(r.status, 400, 'dates are checked on the server');
  r = await api('A', 'POST', '/api/entries', { folder: 'hacker', date: '2026-12-01', vendor: 'x', amount: '10' });
  assert.ok(r.status === 400 || r.data.entry?.folder === 'purchase', 'unknown folders are refused');
  r = await api('A', 'POST', '/api/entries', { folder: 'purchase', date: '2026-12-01', vendor: 'x'.repeat(100000), amount: '1e30' });
  assert.ok(r.status === 400 || (r.status === 200 && r.data.entry.vendor.length <= 300), 'long text is cut, absurd amounts refused');
  r = await api('A', 'POST', '/api/clients', JSON.stringify({ company: 'x', street: 'x', zip: '1', city: 'x', big: 'y'.repeat(3 * 1024 * 1024) }));
  assert.equal(r.status, 413, 'requests over 2 MB are refused');
  r = await api('A', 'PUT', '/api/settings', { __proto__: { isAdmin: true }, constructor: { prototype: { isAdmin: true } } });
  r = await api('A', 'GET', '/api/auth/state');
  assert.equal(r.data.user.isAdmin, false, 'no prototype pollution');
});

test('18 · uploads: only what is allowed, only as big as allowed — a disguised page is refused', async () => {
  const send = (buf, name, folder = 'purchase') => { const f = new FormData(); f.append('files', new Blob([buf]), name); f.append('folder', folder); f.append('date', '2026-12-02'); f.append('vendor', 'x'); f.append('amount', '1'); return api('A', 'POST', '/api/entries', undefined, { form: f }); };
  let r = await send(Buffer.from('<html><script>alert(document.cookie)</script></html>'), 'rechnung.pdf');
  assert.equal(r.status, 400, 'an HTML page named .pdf is refused (the content counts, not the name)');
  r = await send(Buffer.from('MZ\x90\x00\x03\x00\x00\x00'), 'tool.exe');
  assert.equal(r.status, 400);
  r = await send(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>'), 'logo.svg');
  assert.equal(r.status, 400, 'SVG (can carry scripts) is refused');
  r = await send(Buffer.concat([PDF, Buffer.alloc(26 * 1024 * 1024)]), 'riesig.pdf');
  assert.equal(r.status, 413);
  r = await send(PDF, '../../../../etc/passwd.pdf');
  assert.equal(r.status, 200);
  const stored = r.data.entry.files[0];
  const res = await api('A', 'GET', `/api/files/${stored.id}`, undefined, { raw: true });
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-disposition'), /filename\*=UTF-8''/);
  assert.ok(!fs.existsSync('/etc/passwd.pdf'));
  // the logo: PNG or JPG only
  const logo = new FormData(); logo.append('logo', new Blob(['<svg xmlns="http://www.w3.org/2000/svg"/>']), 'logo.png');
  r = await api('A', 'POST', '/api/settings/logo', undefined, { form: logo });
  assert.equal(r.status, 400);
});

test('19 · the price is decided by the server', async () => {
  const r = await api('A', 'POST', '/api/billing/checkout', { price: 1, priceId: 'price_cheap', amount: 1 });
  // without Stripe keys checkout is off; with keys the server only ever uses STRIPE_PRICE_ID (see billing.js)
  assert.ok([400, 403, 503].includes(r.status), `checkout → ${r.status}`);
  const src = fs.readFileSync('server/billing.js', 'utf8');
  assert.match(src, /price: process\.env\.STRIPE_PRICE_ID/);
  assert.doesNotMatch(src, /req\.body\.(price|amount|priceId)/);
});

test('8 · the admin sees what happened', async () => {
  // make Anna an admin for a moment is not possible from outside — read the log straight from the database
  const { default: Database } = await import('better-sqlite3');
  const pdb = new Database(path.join(DATA, 'platform.db'), { readonly: true });
  const kinds = new Set(pdb.prepare('SELECT kind FROM security_events').all().map((r) => r.kind));
  pdb.close();
  for (const k of ['login_failed', 'login_blocked', 'reset_requested', 'password_reset', 'admin_denied']) assert.ok(kinds.has(k), `logged: ${k}`);
});
