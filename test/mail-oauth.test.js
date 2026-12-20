// Microsoft mailboxes are connected with the owner's sign-in at Microsoft (OAuth 2 with PKCE) instead of a password.
// Microsoft itself is played by a small server here. Run: npm test
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const PORT = 3994;
const MS_PORT = 3995;
const BASE = `http://localhost:${PORT}`;
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'gt-oauth-'));
let proc;
let microsoft;
const seen = []; // what "Microsoft" was asked
let refreshCount = 0;

const jars = {};
async function api(who, method, url, body, { raw = false } = {}) {
  const h = { 'x-gt': '1', cookie: jars[who] || '' };
  let payload;
  if (body !== undefined) { h['content-type'] = 'application/json'; payload = JSON.stringify(body); }
  const res = await fetch(BASE + url, { method, headers: h, body: payload, redirect: 'manual' });
  const sc = res.headers.get('set-cookie');
  if (sc) jars[who] = sc.split(';')[0];
  if (raw) return res;
  const data = res.headers.get('content-type')?.includes('json') ? await res.json() : await res.text();
  return { status: res.status, data };
}
const jwt = (claims) => `${Buffer.from('{"alg":"none"}').toString('base64url')}.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.x`;

before(async () => {
  microsoft = http.createServer((req, res) => {
    let body = '';
    req.on('data', (d) => { body += d; });
    req.on('end', () => {
      const p = Object.fromEntries(new URLSearchParams(body));
      seen.push(p);
      res.setHeader('content-type', 'application/json');
      if (p.client_id !== 'app-id' || p.client_secret !== 'app-secret') { res.statusCode = 401; return res.end('{"error":"invalid_client"}'); }
      if (p.grant_type === 'authorization_code' && p.code === 'good') {
        return res.end(JSON.stringify({ access_token: 'AT1', refresh_token: 'RT1', expires_in: 3600, id_token: jwt({ email: 'Chef@Firma-Outlook.de', tid: 'aaaaaaaa-1111-2222-3333-444444444444' }) }));
      }
      if (p.grant_type === 'authorization_code' && p.code === 'private') {
        return res.end(JSON.stringify({ access_token: 'AT9', refresh_token: 'RT9', expires_in: 3600, id_token: jwt({ preferred_username: 'lina@outlook.com', tid: '9188040d-6c67-4c5b-b112-36a304b66dad' }) }));
      }
      if (p.grant_type === 'authorization_code' && p.code === 'no-refresh') return res.end(JSON.stringify({ access_token: 'AT', expires_in: 3600, id_token: jwt({ email: 'x@y.de' }) }));
      if (p.grant_type === 'refresh_token' && p.refresh_token === 'RT1') { refreshCount++; return res.end(JSON.stringify({ access_token: 'AT2', refresh_token: 'RT2', expires_in: 3600 })); }
      res.statusCode = 400;
      res.end('{"error":"invalid_grant"}');
    });
  });
  await new Promise((r) => microsoft.listen(MS_PORT, r));
  proc = spawn(process.execPath, ['server/index.js'], {
    env: { ...process.env, PORT: String(PORT), DATA_DIR: DATA, NO_JOBS: '1', API_RATE_LIMIT: '100000', AUTH_RATE_LIMIT: '500', APP_URL: BASE,
      MS_CLIENT_ID: 'app-id', MS_CLIENT_SECRET: 'app-secret', MS_TOKEN_URL: `http://localhost:${MS_PORT}/token`, MS_AUTH_URL: 'https://login.example.test/authorize' },
    stdio: 'pipe',
  });
  proc.stderr.on('data', (d) => process.stderr.write(d));
  for (let i = 0; i < 300; i++) {
    try { const r = await fetch(`${BASE}/api/health`); if (r.ok) return; } catch { /* wait */ }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('server did not start');
});
after(() => {
  proc?.kill();
  microsoft?.close();
  fs.rmSync(DATA, { recursive: true, force: true });
});

const start = async (who, email) => {
  const r = await api(who, 'POST', '/api/mail/oauth/microsoft/start', email ? { email } : {});
  assert.equal(r.status, 200, JSON.stringify(r.data));
  return new URL(r.data.url);
};

test('sign in at Microsoft: the mailbox is connected without a password ever being typed here', async () => {
  let r = await api('A', 'POST', '/api/auth/signup', { company: 'Firma A', name: 'Chef A', email: 'a@firma.test', password: 'geheim123', acceptTerms: true, business: true });
  assert.equal(r.status, 200);
  r = await api('A', 'GET', '/api/auth/state');
  assert.equal(r.data.flags.microsoftMail, true);
  const url = await start('A', 'chef@firma-outlook.de');
  assert.equal(url.origin + url.pathname, 'https://login.example.test/authorize');
  const q = Object.fromEntries(url.searchParams);
  assert.equal(q.client_id, 'app-id');
  assert.equal(q.response_type, 'code');
  assert.equal(q.redirect_uri, `${BASE}/api/oauth/microsoft/callback`);
  assert.equal(q.code_challenge_method, 'S256');
  assert.equal(q.login_hint, 'chef@firma-outlook.de');
  for (const s of ['https://outlook.office.com/IMAP.AccessAsUser.All', 'https://outlook.office.com/SMTP.Send', 'offline_access', 'openid', 'email']) assert.ok(q.scope.split(' ').includes(s), s);
  assert.ok(!url.toString().includes('app-secret'), 'the secret never goes to the browser');

  // Microsoft sends the browser back — a browser without a session (the phone app opens the system browser)
  let res = await fetch(`${BASE}/api/oauth/microsoft/callback?code=good&state=${q.state}`);
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /text\/html/);
  assert.match(await res.text(), /chef@firma-outlook\.de/);
  // the code was exchanged with the app's secret and the PKCE proof that matches the challenge of step 1
  const ask = seen.at(-1);
  assert.equal(ask.grant_type, 'authorization_code');
  assert.equal(ask.redirect_uri, q.redirect_uri);
  assert.equal(crypto.createHash('sha256').update(ask.code_verifier).digest('base64url'), q.code_challenge);

  r = await api('A', 'GET', '/api/mail/settings');
  assert.equal(r.data.configured, true);
  assert.equal(r.data.oauth, 'microsoft');
  assert.equal(r.data.user, 'chef@firma-outlook.de');
  assert.deepEqual([r.data.imapHost, r.data.imapPort, r.data.smtpHost, r.data.smtpPort], ['outlook.office365.com', 993, 'smtp.office365.com', 587]);
  assert.equal(r.data.hasPassword, false);
  assert.ok(!JSON.stringify(r.data).includes('RT1') && r.data.refresh === undefined, 'tokens never leave the server');
  // on disk the refresh token is encrypted
  const dbFile = path.join(DATA, 'tenants', '1', 'gotrend.db');
  assert.ok(!fs.readFileSync(dbFile).includes('RT1'));
});

test('the one-time code of step 1: used once, bound to its company, short-lived', async () => {
  const url = await start('A');
  const state = url.searchParams.get('state');
  // the owner said no at Microsoft: nothing changes, the code is spent
  let res = await fetch(`${BASE}/api/oauth/microsoft/callback?error=access_denied&state=${state}`);
  assert.equal(res.status, 400);
  res = await fetch(`${BASE}/api/oauth/microsoft/callback?code=good&state=${state}`);
  assert.equal(res.status, 400, 'a state works once');
  res = await fetch(`${BASE}/api/oauth/microsoft/callback?code=good&state=${'x'.repeat(43)}`);
  assert.equal(res.status, 400, 'an invented state is refused');
  res = await fetch(`${BASE}/api/oauth/microsoft/callback?code=good`);
  assert.equal(res.status, 400);
  // a second start by the same person retires the first
  const first = (await start('A')).searchParams.get('state');
  const second = (await start('A')).searchParams.get('state');
  assert.notEqual(first, second);
  res = await fetch(`${BASE}/api/oauth/microsoft/callback?code=good&state=${first}`);
  assert.equal(res.status, 400);
  // Microsoft refuses the code, or gives no lasting access: nothing is stored
  res = await fetch(`${BASE}/api/oauth/microsoft/callback?code=bad&state=${second}`);
  assert.equal(res.status, 400);
  const third = (await start('A')).searchParams.get('state');
  res = await fetch(`${BASE}/api/oauth/microsoft/callback?code=no-refresh&state=${third}`);
  assert.equal(res.status, 400);
  let r = await api('A', 'GET', '/api/mail/settings');
  assert.equal(r.data.user, 'chef@firma-outlook.de', 'the working connection is untouched');

  // another company: its own state connects its own mailbox (a private Outlook address uses Outlook's own SMTP server)
  r = await api('B', 'POST', '/api/auth/signup', { company: 'Firma B', name: 'Lina', email: 'b@firma.test', password: 'geheim123', acceptTerms: true, business: true });
  const sb = (await start('B')).searchParams.get('state');
  res = await fetch(`${BASE}/api/oauth/microsoft/callback?code=private&state=${sb}`);
  assert.equal(res.status, 200);
  r = await api('B', 'GET', '/api/mail/settings');
  assert.deepEqual([r.data.user, r.data.smtpHost, r.data.oauth], ['lina@outlook.com', 'smtp-mail.outlook.com', 'microsoft']);
  r = await api('A', 'GET', '/api/mail/settings');
  assert.equal(r.data.user, 'chef@firma-outlook.de');
  // not logged in: no start
  r = await api('nobody', 'POST', '/api/mail/oauth/microsoft/start', {});
  assert.equal(r.status, 401);
});

test('name and signature can change without a new sign-in; disconnecting removes the access', async () => {
  let r = await api('A', 'PUT', '/api/mail/settings', { user: 'chef@firma-outlook.de', imapHost: 'outlook.office365.com', imapPort: 993, smtpHost: 'smtp.office365.com', smtpPort: 587, fromName: 'Firma A', signature: 'Grüße' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.oauth, 'microsoft');
  assert.equal(r.data.fromName, 'Firma A');
  // the connection test could not reach Microsoft's mail servers from here; it reports that, it does not crash
  assert.equal(r.data.test.ok, false);
  r = await api('A', 'PUT', '/api/mail/settings', { disconnect: true });
  assert.equal(r.status, 200);
  assert.equal(r.data.configured, false);
  assert.equal(r.data.oauth, null);
  assert.equal(r.data.fromName, 'Firma A', 'name and signature stay');
});

test('access tokens: fetched from the refresh token, kept until they end, a new refresh token replaces the old one', async () => {
  process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'gt-oauth-unit-'));
  process.env.MS_CLIENT_ID = 'app-id';
  process.env.MS_CLIENT_SECRET = 'app-secret';
  process.env.MS_TOKEN_URL = `http://localhost:${MS_PORT}/token`;
  const { microsoftAccessToken, forgetMicrosoftToken, microsoftServers } = await import('../server/mail-oauth.js');
  const { encrypt, decrypt } = await import('../server/secret.js');
  const { runInTenant, db } = await import('../server/db.js');
  const { pdb } = await import('../server/platform.js');
  const id = Number(pdb.prepare("INSERT INTO tenants (name, trial_ends_at) VALUES ('T', '2099-01-01T00:00:00.000Z')").run().lastInsertRowid);
  await runInTenant(id, async () => {
    const stored = { ...microsoftServers(false), user: 'chef@firma.de', password: '', oauth: 'microsoft', refresh: encrypt('RT1') };
    db.prepare("INSERT INTO settings (key, value) VALUES ('mail', ?)").run(JSON.stringify(stored));
    assert.equal(await microsoftAccessToken(id, stored), 'AT2');
    assert.equal(await microsoftAccessToken(id, stored), 'AT2');
    assert.equal(refreshCount, 1, 'asked Microsoft once, then from memory');
    const now = JSON.parse(db.prepare("SELECT value FROM settings WHERE key = 'mail'").get().value);
    assert.equal(decrypt(now.refresh), 'RT2', 'Microsoft rotated the refresh token');
    // the permission was taken back at Microsoft: the mailbox asks to be connected again
    forgetMicrosoftToken(id);
    await assert.rejects(() => microsoftAccessToken(id, { ...stored, refresh: encrypt('revoked') }), (e) => e.oauth === 'invalid_grant');
  });
});
