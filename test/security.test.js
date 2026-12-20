// Tests of the account security and the team: confirming the e-mail address at sign-up, two-step login, how long a
// login lasts, what a team member may see, the data processing agreement, the request limit, the error log and
// the waiting line for heavy work. Run: npm test
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { codeAt, stepOf, verifyCode, newSecret, base32Encode, base32Decode, newRecoveryCodes, hashRecovery } from '../server/totp.js';

// modules imported into this process (rules without the server) get their own empty data folder
process.env.DATA_DIR ||= fs.mkdtempSync(path.join(os.tmpdir(), 'gt-sec-unit-'));

const PORT = 3993;
const BASE = `http://localhost:${PORT}`;
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'gt-sec-'));
const OUTBOX = path.join(DATA, 'outbox.jsonl');
let proc;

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
function sql(q, ...args) {
  const d = new Database(path.join(DATA, 'platform.db'));
  try { return q.trim().toUpperCase().startsWith('SELECT') ? d.prepare(q).all(...args) : d.prepare(q).run(...args); } finally { d.close(); }
}
const mails = () => (fs.existsSync(OUTBOX) ? fs.readFileSync(OUTBOX, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
const lastMailTo = (to) => mails().filter((m) => m.to === to).at(-1);
const PDF = Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj 2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj 3 0 obj<</Type/Page/MediaBox[0 0 3 3]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF');

async function start(port, env) {
  const p = spawn(process.execPath, ['server/index.js'], { env: { ...process.env, PORT: String(port), NO_JOBS: '1', ...env }, stdio: 'pipe' });
  p.stderr.on('data', (d) => { if (!String(d).includes('[test-error]')) process.stderr.write(d); });
  for (let i = 0; i < 300; i++) {
    try { const r = await fetch(`http://localhost:${port}/api/health`); if (r.ok) return p; } catch { /* wait */ }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('server did not start');
}

before(async () => {
  proc = await start(PORT, {
    DATA_DIR: DATA, APP_URL: BASE, MAIL_OUTBOX_FILE: OUTBOX, ADMIN_EMAILS: 'chef@nivo.test', AUTH_RATE_LIMIT: '500', ACCOUNT_RATE_LIMIT: '500',
    API_RATE_LIMIT: '100000', HEAVY_CONCURRENCY: '1', HEAVY_WAIT_SECONDS: '2',
  });
});
after(() => {
  proc?.kill();
  fs.rmSync(DATA, { recursive: true, force: true });
});

const signup = (who, email, extra = {}) => api(who, 'POST', '/api/auth/signup', { company: `Firma ${who}`, name: `Inhaber ${who}`, email, password: 'geheim123', acceptTerms: true, business: true, ...extra });

test('sign-up: the account opens only after the link in the e-mail', async () => {
  let r = await signup('A', 'anna@firma.test');
  assert.equal(r.status, 200);
  assert.equal(r.data.verify, true, 'a confirmation e-mail went out');
  r = await api('A', 'GET', '/api/auth/state');
  assert.equal(r.data.user.needsVerify, true);
  assert.equal(r.data.tenant.avvAccepted, true, 'the data processing agreement is accepted with the sign-up');
  r = await api('A', 'GET', '/api/settings');
  assert.equal(r.status, 403);
  assert.equal(r.data.error, 'verify_email', 'nothing of the app works before');
  r = await api('A', 'POST', '/api/clients', { company: 'X' });
  assert.equal(r.status, 403);

  const mail = lastMailTo('anna@firma.test');
  assert.ok(mail, 'the e-mail is in the outbox');
  const token = /verify\?token=([\w-]+)/.exec(mail.text)[1];
  // sending again too fast is refused; a wrong link does nothing
  r = await api('A', 'POST', '/api/auth/verify/resend');
  assert.equal(r.status, 429);
  r = await api('X', 'POST', '/api/auth/verify', { token: 'falsch' });
  assert.equal(r.status, 400);
  // the link is opened in another browser (no session): works
  r = await api('X', 'POST', '/api/auth/verify', { token });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.email, 'anna@firma.test');
  r = await api('X', 'POST', '/api/auth/verify', { token });
  assert.equal(r.status, 400, 'a link works once');
  r = await api('A', 'GET', '/api/auth/state');
  assert.equal(r.data.user.needsVerify, false);
  r = await api('A', 'GET', '/api/settings');
  assert.equal(r.status, 200);
});

test('sign-up with a wrong address: it can be corrected, the old link stops working', async () => {
  let r = await signup('B', 'tipfehler@firma.test');
  assert.equal(r.status, 200);
  const first = /verify\?token=([\w-]+)/.exec(lastMailTo('tipfehler@firma.test').text)[1];
  r = await api('B', 'POST', '/api/auth/verify/email', { email: 'richtig@firma.test', password: 'falsch' });
  assert.equal(r.status, 400, 'needs the password');
  r = await api('B', 'POST', '/api/auth/verify/email', { email: 'anna@firma.test', password: 'geheim123' });
  assert.equal(r.status, 400, 'not an address that is taken');
  r = await api('B', 'POST', '/api/auth/verify/email', { email: 'richtig@firma.test', password: 'geheim123' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  r = await api('X', 'POST', '/api/auth/verify', { token: first });
  assert.equal(r.status, 400, 'the link to the wrong address is dead');
  const second = /verify\?token=([\w-]+)/.exec(lastMailTo('richtig@firma.test').text)[1];
  r = await api('X', 'POST', '/api/auth/verify', { token: second });
  assert.equal(r.status, 200);
  r = await api('B', 'GET', '/api/auth/state');
  assert.equal(r.data.user.email, 'richtig@firma.test');
  assert.equal(r.data.user.needsVerify, false);
  // an unconfirmed address never gives admin rights
  r = await signup('C', 'chef@nivo.test');
  r = await api('C', 'GET', '/api/admin/overview');
  assert.equal(r.status, 403);
});

test('two-step login: codes from the authenticator app, recovery codes, switching off', async () => {
  let r = await api('A', 'GET', '/api/auth/2fa');
  assert.deepEqual(r.data, { enabled: false, since: null, recoveryLeft: 0 });
  r = await api('A', 'POST', '/api/auth/2fa/setup');
  assert.equal(r.status, 200);
  const { secret } = r.data;
  assert.match(secret, /^[A-Z2-7]{32}$/);
  assert.ok(r.data.qr.startsWith('data:image/png;base64,'));
  assert.ok(r.data.url.includes(`secret=${secret}`));
  // not on yet: a wrong code changes nothing, login still works with the password alone
  r = await api('A', 'POST', '/api/auth/2fa/enable', { code: '000000' });
  assert.equal(r.status, 400);
  r = await api('A2', 'POST', '/api/auth/login', { email: 'anna@firma.test', password: 'geheim123' });
  assert.equal(r.data.twoFactor, undefined);
  const enableStep = stepOf();
  r = await api('A', 'POST', '/api/auth/2fa/enable', { code: codeAt(secret, enableStep) });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const recovery = r.data.recoveryCodes;
  assert.equal(recovery.length, 10);
  r = await api('A2', 'GET', '/api/settings');
  assert.equal(r.status, 401, 'the other devices are signed out');

  // login now needs the code
  r = await api('A2', 'POST', '/api/auth/login', { email: 'anna@firma.test', password: 'geheim123' });
  assert.equal(r.status, 200);
  assert.equal(r.data.twoFactor, true);
  const { ticket } = r.data;
  r = await api('A2', 'GET', '/api/settings');
  assert.equal(r.status, 401, 'no session before the code');
  r = await api('A2', 'POST', '/api/auth/login/2fa', { ticket, code: '123456' });
  assert.equal(r.status, 401);
  // the code that switched it on was used: the same 30 seconds do not count twice
  r = await api('A2', 'POST', '/api/auth/login/2fa', { ticket, code: codeAt(secret, enableStep) });
  assert.equal(r.status, 401, 'a code works once');
  r = await api('A2', 'POST', '/api/auth/login/2fa', { ticket, code: codeAt(secret, enableStep + 1) });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  r = await api('A2', 'GET', '/api/auth/state');
  assert.equal(r.data.user.twoFactor, true);

  // a recovery code works once
  r = await api('A3', 'POST', '/api/auth/login', { email: 'anna@firma.test', password: 'geheim123' });
  let t = r.data.ticket;
  r = await api('A3', 'POST', '/api/auth/login/2fa', { ticket: t, code: recovery[0].toUpperCase() });
  assert.equal(r.status, 200);
  r = await api('A4', 'POST', '/api/auth/login', { email: 'anna@firma.test', password: 'geheim123' });
  t = r.data.ticket;
  r = await api('A4', 'POST', '/api/auth/login/2fa', { ticket: t, code: recovery[0] });
  assert.equal(r.status, 401);
  r = await api('A', 'GET', '/api/auth/2fa');
  assert.equal(r.data.recoveryLeft, 9);

  // five wrong codes end the try
  r = await api('A5', 'POST', '/api/auth/login', { email: 'anna@firma.test', password: 'geheim123' });
  t = r.data.ticket;
  for (let i = 0; i < 5; i++) await api('A5', 'POST', '/api/auth/login/2fa', { ticket: t, code: '111111' });
  r = await api('A5', 'POST', '/api/auth/login/2fa', { ticket: t, code: recovery[1] });
  assert.equal(r.status, 401, 'the ticket is used up');

  // a new password by e-mail does not get around the second step
  r = await api('X', 'POST', '/api/auth/forgot', { email: 'anna@firma.test' });
  const reset = /reset\?token=([\w-]+)/.exec(lastMailTo('anna@firma.test').text)[1];
  r = await api('R', 'POST', '/api/auth/reset', { token: reset, password: 'neuesgeheim1' });
  assert.equal(r.status, 200);
  assert.equal(r.data.login, true);
  r = await api('R', 'GET', '/api/settings');
  assert.equal(r.status, 401);

  // switching off needs the password and a code
  r = await api('A', 'POST', '/api/auth/login', { email: 'anna@firma.test', password: 'neuesgeheim1' });
  r = await api('A', 'POST', '/api/auth/login/2fa', { ticket: r.data.ticket, code: recovery[2] });
  assert.equal(r.status, 200);
  r = await api('A', 'POST', '/api/auth/2fa/disable', { password: 'falsch', code: recovery[3] });
  assert.equal(r.status, 400);
  r = await api('A', 'POST', '/api/auth/2fa/disable', { password: 'neuesgeheim1', code: recovery[3] });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  r = await api('A6', 'POST', '/api/auth/login', { email: 'anna@firma.test', password: 'neuesgeheim1' });
  assert.equal(r.data.twoFactor, undefined);
});

test('a login ends after two weeks without use and after a month at the latest', async () => {
  let r = await api('A', 'GET', '/api/settings');
  assert.equal(r.status, 200);
  const old = new Date(Date.now() - 15 * 86400_000).toISOString();
  sql("UPDATE sessions SET last_used_at = ? WHERE user_id = (SELECT id FROM users WHERE email = 'anna@firma.test')", old);
  r = await api('A', 'GET', '/api/settings');
  assert.equal(r.status, 401, 'not used for 15 days');
  r = await api('A', 'POST', '/api/auth/login', { email: 'anna@firma.test', password: 'neuesgeheim1' });
  assert.equal(r.status, 200);
  const s = sql("SELECT expires_at FROM sessions WHERE user_id = (SELECT id FROM users WHERE email = 'anna@firma.test') ORDER BY created_at DESC LIMIT 1")[0];
  const days = (Date.parse(s.expires_at) - Date.now()) / 86400_000;
  assert.ok(days > 29 && days <= 30, `30 days, got ${days}`);
});

test('team: the owner decides what each member sees — checked on the server', async () => {
  // a client, an invoice, receipts in several folders, a loan, a reminder, a document
  let r = await api('A', 'POST', '/api/clients', { company: 'Kunde GmbH', street: 'Weg 1', zip: '45879', city: 'Gelsenkirchen', notes: 'zahlt spät' });
  const clientId = r.data.id;
  r = await api('A', 'POST', '/api/invoices', { client_id: clientId, items: [{ description: 'Website', qty: 1, price: 1000 }] });
  const invoiceId = r.data.id;
  r = await api('A', 'POST', `/api/invoices/${invoiceId}/issue`);
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const today = new Date().toISOString().slice(0, 10);
  const ym = today.slice(0, 7);
  const form = () => { const f = new FormData(); f.append('files', new Blob([PDF], { type: 'application/pdf' }), 'beleg.pdf'); return f; };
  let f = form(); f.append('folder', 'purchase'); f.append('date', today); f.append('vendor', 'Baumarkt'); f.append('amount', '119');
  r = await api('A', 'POST', '/api/entries', undefined, { form: f });
  const purchaseId = r.data.entry.id;
  const purchaseFile = r.data.entry.files[0].id;
  f = form(); f.append('folder', 'income'); f.append('date', today); f.append('vendor', 'Barverkauf'); f.append('amount', '500');
  r = await api('A', 'POST', '/api/entries', undefined, { form: f });
  const incomeId = r.data.entry.id;
  const incomeFile = r.data.entry.files[0].id;
  r = await api('A', 'POST', '/api/entries', { folder: 'loan', date: today, vendor: 'Bank', amount: '5000', due_date: today });
  const loanId = r.data.entry.id;
  r = await api('A', 'POST', '/api/reminders', { title: 'Termin', due_at: `${today}T23:00` });
  assert.equal(r.status, 200);

  // the owner adds a member: two areas only
  r = await api('A', 'GET', '/api/auth/users');
  assert.equal(r.data.max, 3);
  assert.ok(r.data.areas.includes('finance'));
  r = await api('A', 'POST', '/api/auth/users', { name: 'Mona', email: 'mona@firma.test', password: 'geheim123', permissions: ['receipts', 'invoices', 'quatsch'] });
  assert.equal(r.status, 200);
  assert.deepEqual(r.data.permissions, ['receipts', 'invoices'], 'unknown areas are dropped');
  const monaId = r.data.id;
  r = await api('M', 'POST', '/api/auth/login', { email: 'mona@firma.test', password: 'geheim123' });
  assert.equal(r.status, 200);
  r = await api('M', 'GET', '/api/auth/state');
  assert.deepEqual(r.data.user.permissions, ['receipts', 'invoices']);
  assert.equal(r.data.user.needsVerify, false, 'the owner vouches for the member');

  // what she may: receipts and invoices
  r = await api('M', 'GET', '/api/settings');
  assert.equal(r.status, 200, 'the app needs the settings on every screen');
  r = await api('M', 'GET', `/api/entries/${purchaseId}`);
  assert.equal(r.status, 200);
  r = await api('M', 'GET', `/api/files/${purchaseFile}`, undefined, { raw: true });
  assert.equal(r.status, 200);
  r = await api('M', 'GET', `/api/invoices/${invoiceId}`);
  assert.equal(r.status, 200);
  r = await api('M', 'GET', '/api/clients');
  assert.equal(r.status, 200, 'needed to write invoices');
  assert.equal(r.data[0].company, 'Kunde GmbH');
  assert.equal(r.data[0].revenue_cents, undefined, 'but not what the customer bought');
  assert.equal(r.data[0].notes, undefined);
  r = await api('M', 'POST', '/api/clients', { company: 'Neukunde' });
  assert.equal(r.status, 200);
  r = await api('M', 'PUT', `/api/clients/${clientId}`, { company: 'Umbenannt' });
  assert.equal(r.status, 403);

  // what she may not: income, loans, figures, reports, export, backup, documents, reminders, mail, settings, audit, team
  for (const [method, url, body] of [
    ['GET', `/api/entries/${incomeId}`], ['GET', `/api/files/${incomeFile}`], ['GET', `/api/entries/${loanId}`],
    ['PUT', `/api/entries/${incomeId}`, { amount: '1' }], ['DELETE', `/api/entries/${loanId}`],
    ['PUT', `/api/entries/${purchaseId}`, { folder: 'income' }],
    ['POST', '/api/entries', { folder: 'income', date: today, amount: '5' }],
    ['GET', '/api/entries?folder=income'], ['GET', '/api/loans'],
    ['GET', `/api/reports?year=${today.slice(0, 4)}`], ['GET', `/api/reports/pdf?year=${today.slice(0, 4)}`],
    ['GET', `/api/months/${ym}/export`], ['GET', `/api/months/${ym}/summary.pdf`], ['GET', `/api/months/${ym}/documents`],
    ['GET', '/api/backup'], ['GET', '/api/backup/list'], ['GET', '/api/audit'],
    ['GET', '/api/documents'], ['GET', '/api/reminders'], ['POST', '/api/reminders', { title: 'x', due_at: `${today}T10:00` }],
    ['GET', '/api/mail/messages'], ['GET', '/api/mail/settings'], ['PUT', '/api/mail/settings', {}],
    ['PUT', '/api/settings', { company: { name: 'Gekapert' } }], ['DELETE', '/api/settings/logo'],
    ['GET', '/api/auth/users'], ['POST', '/api/auth/users', { name: 'Noch einer', email: 'n@firma.test', password: 'geheim123' }],
    ['PUT', `/api/auth/users/${monaId}`, { permissions: ['finance'] }],
    ['PUT', '/api/notifications/settings', { digest: false }],
  ]) {
    r = await api('M', method, url, body);
    assert.equal(r.status, 403, `${method} ${url} → ${r.status}`);
  }
  r = await api('M', 'GET', '/api/entries');
  assert.deepEqual(r.data.map((e) => e.folder), ['purchase'], 'lists hold only her folders');
  r = await api('M', 'GET', '/api/vendors');
  assert.deepEqual(r.data.map((v) => v.vendor), ['Baumarkt']);
  r = await api('M', 'GET', `/api/months/${ym}`);
  assert.equal(r.status, 200);
  assert.equal(r.data.totals.income_cents, 0, 'no figures');
  assert.equal(r.data.hidden.totals, true);
  assert.deepEqual(r.data.entries.income, []);
  assert.deepEqual(r.data.entries.loan, []);
  assert.equal(r.data.entries.purchase.length, 1);
  assert.equal(r.data.invoices.length, 1);
  assert.deepEqual(r.data.loans, []);
  r = await api('M', 'GET', `/api/overview?year=${today.slice(0, 4)}`);
  assert.ok(r.data.every((m) => m.income_cents === 0 && m.expenses_cents === 0));
  assert.equal(r.data.find((m) => m.ym === ym).entries, 1, 'only her folders are counted');
  r = await api('M', 'GET', '/api/reminders/upcoming?days=30');
  assert.ok(r.data.length >= 1 && r.data.every((i) => i.kind === 'invoice'), 'deadlines of her areas only (the invoice, not the loan or the appointment)');
  r = await api('M', 'GET', '/api/mail/unread');
  assert.deepEqual(r.data, { count: null });
  // the owner still sees everything
  r = await api('A', 'GET', `/api/months/${ym}`);
  assert.equal(r.data.hidden, undefined);
  assert.ok(r.data.totals.income_cents > 0);
  assert.equal(r.data.entries.income.length, 1);

  // the owner changes the areas: works at once, without a new login
  r = await api('A', 'PUT', `/api/auth/users/${monaId}`, { permissions: ['income', 'finance', 'reminders', 'export'] });
  assert.deepEqual(r.data.permissions, ['income', 'finance', 'export', 'reminders']);
  r = await api('M', 'GET', `/api/entries/${incomeId}`);
  assert.equal(r.status, 200);
  r = await api('M', 'GET', `/api/entries/${purchaseId}`);
  assert.equal(r.status, 403);
  r = await api('M', 'GET', `/api/invoices/${invoiceId}`);
  assert.equal(r.status, 403);
  r = await api('M', 'GET', `/api/reports?year=${today.slice(0, 4)}`);
  assert.equal(r.status, 200);
  r = await api('M', 'GET', `/api/months/${ym}/summary.pdf`, undefined, { raw: true });
  assert.equal(r.status, 200);
  r = await api('M', 'GET', '/api/backup');
  assert.equal(r.status, 403, 'the full backup stays with the owner');
  r = await api('M', 'GET', '/api/reminders/upcoming?days=30');
  assert.ok(r.data.some((i) => i.ref.type === 'reminder') && r.data.some((i) => i.ref.type === 'entry') && !r.data.some((i) => i.kind === 'invoice'));

  // a new password from the owner signs the member out; a third person fits, a fourth does not
  r = await api('A', 'PUT', `/api/auth/users/${monaId}`, { password: 'nochgeheimer1' });
  assert.equal(r.status, 200);
  r = await api('M', 'GET', '/api/settings');
  assert.equal(r.status, 401);
  r = await api('A', 'POST', '/api/auth/users', { name: 'Dritter', email: 'dritter@firma.test', password: 'geheim123' });
  assert.equal(r.status, 200);
  assert.deepEqual(r.data.permissions, ['receipts', 'invoices', 'clients', 'documents', 'reminders', 'cashbook', 'trips'], 'the everyday areas when nothing is chosen (the cash book and the logbook too, never the staff)');
  r = await api('A', 'POST', '/api/auth/users', { name: 'Vierter', email: 'vierter@firma.test', password: 'geheim123' });
  assert.equal(r.status, 400);
  // members cannot be edited across companies
  r = await api('B', 'PUT', `/api/auth/users/${monaId}`, { permissions: [] });
  assert.equal(r.status, 404);
});

test('push messages go only to people who may see that area', async () => {
  const { permissionOfScheduleKey, permissionsOf, ruleFor } = await import('../server/permissions.js');
  assert.equal(permissionOfScheduleKey('inv:3:2026-12-01'), 'invoices');
  assert.equal(permissionOfScheduleKey('inv7:3:2026-12-01'), 'invoices');
  assert.equal(permissionOfScheduleKey('doc-cancel30:1:2026-12-01'), 'documents');
  assert.equal(permissionOfScheduleKey('loan:1:2026-12-01'), 'finance');
  assert.equal(permissionOfScheduleKey('reg:2026-12-01:20:00'), 'income');
  assert.equal(permissionOfScheduleKey('r:1:2026-12-01T10:00:0'), 'reminders');
  const { PERMISSIONS } = await import('../server/permissions.js');
  assert.equal(permissionsOf({ role: 'owner', permissions: '[]' }).length, PERMISSIONS.length);
  assert.equal(permissionsOf({ role: 'member', permissions: null }).length, PERMISSIONS.length, 'members from before permissions existed keep everything');
  assert.equal(permissionOfScheduleKey('emp-prob:1:2026-12-01'), 'employees');
  assert.ok(!permissionsOf({ role: 'accountant', permissions: null }).includes('mail'), 'the accountant never gets the mailbox');
  assert.deepEqual(permissionsOf({ role: 'member', permissions: '["mail","x"]' }), ['mail']);
  assert.equal(typeof ruleFor('GET', '/invoices/5/pdf'), 'string');
});

test('data processing agreement: a company from before accepts it once', async () => {
  sql("UPDATE tenants SET avv_accepted_at = NULL, avv_version = NULL WHERE id = (SELECT tenant_id FROM users WHERE email = 'richtig@firma.test')");
  let r = await api('B', 'GET', '/api/auth/state');
  assert.equal(r.data.tenant.avvAccepted, false);
  r = await api('B', 'POST', '/api/auth/accept-avv', {});
  assert.equal(r.status, 400);
  r = await api('B', 'POST', '/api/auth/accept-avv', { accept: true });
  assert.equal(r.status, 200);
  r = await api('B', 'GET', '/api/auth/state');
  assert.equal(r.data.tenant.avvAccepted, true);
  const t = sql("SELECT avv_accepted_by, avv_version FROM tenants WHERE id = (SELECT tenant_id FROM users WHERE email = 'richtig@firma.test')")[0];
  assert.equal(t.avv_accepted_by, 'richtig@firma.test');
  assert.ok(t.avv_version);
});

test('the operator sees server errors and the health of the server', async () => {
  // confirm the admin's address (link from the e-mail) → admin rights
  const token = /verify\?token=([\w-]+)/.exec(lastMailTo('chef@nivo.test').text)[1];
  let r = await api('X', 'POST', '/api/auth/verify', { token });
  assert.equal(r.status, 200);
  r = await api('C', 'GET', '/api/admin/health');
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.ok, true);
  assert.ok(r.data.disk === null || r.data.disk.total > 0);
  assert.deepEqual(r.data.alertsTo, ['chef@nivo.test']);
  r = await api('A', 'GET', '/api/admin/errors');
  assert.equal(r.status, 403, 'customers never see this');

  r = await api('C', 'GET', '/api/admin/errors');
  assert.equal(r.status, 200);
  assert.ok(Array.isArray(r.data));

  // the admin can switch a customer's second step off (lost phone)
  r = await api('B', 'POST', '/api/auth/2fa/setup');
  r = await api('B', 'POST', '/api/auth/2fa/enable', { code: codeAt(r.data.secret, stepOf()) });
  assert.equal(r.status, 200);
  const tenantB = sql("SELECT tenant_id FROM users WHERE email = 'richtig@firma.test'")[0].tenant_id;
  r = await api('C', 'POST', `/api/admin/tenants/${tenantB}/reset-2fa`, {});
  assert.equal(r.status, 200);
  r = await api('B2', 'POST', '/api/auth/login', { email: 'richtig@firma.test', password: 'geheim123' });
  assert.equal(r.data.twoFactor, undefined);
});

test('authenticator codes: the standard test values (RFC 6238) and the rules around them', () => {
  // RFC 6238, appendix B (SHA-1, secret "12345678901234567890"), last six digits
  const secret = base32Encode(Buffer.from('12345678901234567890'));
  assert.equal(base32Decode(secret).toString(), '12345678901234567890');
  assert.equal(codeAt(secret, Math.floor(59 / 30)), '287082');
  assert.equal(codeAt(secret, Math.floor(1111111109 / 30)), '081804');
  assert.equal(codeAt(secret, Math.floor(1234567890 / 30)), '005924');
  assert.equal(codeAt(secret, Math.floor(20000000000 / 30)), '353130');
  const now = 1234567890 * 1000;
  assert.equal(verifyCode(secret, '005924', { now }), Math.floor(1234567890 / 30));
  assert.equal(verifyCode(secret, '005 924', { now }), Math.floor(1234567890 / 30), 'spaces are fine');
  assert.equal(verifyCode(secret, '005924', { now: now + 30_000 }), Math.floor(1234567890 / 30), 'one step late still counts');
  assert.equal(verifyCode(secret, '005924', { now: now + 90_000 }), null, 'too old');
  assert.equal(verifyCode(secret, '005924', { now, lastStep: Math.floor(1234567890 / 30) }), null, 'never twice');
  assert.equal(verifyCode(secret, 'abcdef', { now }), null);
  assert.equal(newSecret().length, 32);
  const codes = newRecoveryCodes();
  assert.equal(new Set(codes).size, 10);
  assert.match(codes[0], /^[a-z0-9]{4}-[a-z0-9]{4}$/);
  assert.equal(hashRecovery(codes[0]), hashRecovery(codes[0].toUpperCase().replace('-', ' ')));
});

test('the waiting line for heavy work: one at a time per company, the others wait or hear "busy"', async () => {
  process.env.HEAVY_CONCURRENCY = '1';
  process.env.HEAVY_WAIT_SECONDS = '1';
  const { acquireHeavy, runHeavy, heavyState } = await import(`../server/queue.js?t=${Date.now()}`);
  const order = [];
  const slow = (name, ms) => runHeavy(1, async () => { order.push(`${name}:start`); await new Promise((r) => setTimeout(r, ms)); order.push(`${name}:end`); });
  await Promise.all([slow('a', 60), slow('b', 20), slow('c', 10)]);
  assert.deepEqual(order, ['a:start', 'a:end', 'b:start', 'b:end', 'c:start', 'c:end'], 'in the order they came');
  // a place that is never given back: the next one gives up after the waiting time
  const give = await acquireHeavy(2);
  assert.equal(heavyState().running, 1);
  await assert.rejects(() => acquireHeavy(3), (e) => e.status === 503);
  give();
  give(); // twice does no harm
  assert.equal(heavyState().running, 0);
  await runHeavy(3, async () => order.push('after'));
  assert.equal(order.at(-1), 'after');
});

test('too many requests in a row are slowed down (per login), the health check never', async () => {
  const data2 = fs.mkdtempSync(path.join(os.tmpdir(), 'gt-rate-'));
  const p = await start(PORT + 1, { DATA_DIR: data2, API_RATE_LIMIT: '25', AUTH_RATE_LIMIT: '500' });
  try {
    const base = `http://localhost:${PORT + 1}`;
    let res = await fetch(`${base}/api/auth/signup`, { method: 'POST', headers: { 'x-gt': '1', 'content-type': 'application/json' }, body: JSON.stringify({ company: 'Schnell GmbH', name: 'Tester', email: 'schnell@firma.test', password: 'geheim123', acceptTerms: true, business: true }) });
    assert.equal(res.status, 200);
    const cookie = res.headers.get('set-cookie').split(';')[0];
    const codes = [];
    for (let i = 0; i < 40; i++) codes.push((await fetch(`${base}/api/settings`, { headers: { cookie, 'x-gt': '1' } })).status);
    assert.ok(codes.slice(0, 20).every((c) => c === 200), 'normal work is never stopped');
    assert.ok(codes.includes(429), 'the flood is');
    res = await fetch(`${base}/api/settings`, { headers: { cookie, 'x-gt': '1' } });
    assert.equal(res.status, 429);
    assert.match((await res.json()).error, /طلبات كتيرة/);
    for (let i = 0; i < 40; i++) assert.equal((await fetch(`${base}/api/health`)).status, 200);
  } finally {
    p.kill();
    fs.rmSync(data2, { recursive: true, force: true });
  }
});
