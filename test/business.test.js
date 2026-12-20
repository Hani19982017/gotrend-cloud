// The business features: the accountant's free read-only login, order confirmations and delivery notes, payment
// reminders (three levels, fees, default interest), recurring invoices, the cash book and the staff (payslips,
// hours, the payroll list) — each also in the accountant's month package. Run: npm test
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import yauzl from 'yauzl';

process.env.DATA_DIR ||= fs.mkdtempSync(path.join(os.tmpdir(), 'gt-biz-unit-'));

const PORT = 3994;
const BASE = `http://localhost:${PORT}`;
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'gt-biz-'));
const OUTBOX = path.join(DATA, 'outbox.jsonl');
let proc;
const jars = {};
async function api(who, method, url, body, { form = null, raw = false } = {}) {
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
const PDF = Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj 2 0 obj<</Type/Pages/Kids[]/Count 0>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n');
const TODAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Berlin' }).format(new Date());
const YM = TODAY.slice(0, 7);
const YEAR = TODAY.slice(0, 4);
const addDays = (d, n) => { const x = new Date(`${d}T00:00:00Z`); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
const outbox = () => (fs.existsSync(OUTBOX) ? fs.readFileSync(OUTBOX, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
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

before(async () => {
  proc = spawn(process.execPath, ['server/index.js'], {
    env: { ...process.env, PORT: String(PORT), DATA_DIR: DATA, NO_JOBS: '1', API_RATE_LIMIT: '100000', AUTH_RATE_LIMIT: '1000', ACCOUNT_RATE_LIMIT: '1000',
      MAIL_OUTBOX_FILE: OUTBOX, REQUIRE_EMAIL_VERIFICATION: '0', APP_URL: BASE, ANTHROPIC_API_KEY: '' },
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

const C = {};
test('two companies, a customer each', async () => {
  for (const [who, company] of [['A', 'Alpha GmbH'], ['B', 'Beta UG']]) {
    const r = await api(who, 'POST', '/api/auth/signup', { company, name: `Chef ${who}`, email: `chef@${who.toLowerCase()}.test`, password: 'Geheim-123', acceptTerms: true, business: true, country: 'DE' });
    assert.equal(r.status, 200, JSON.stringify(r.data));
  }
  let r = await api('A', 'PUT', '/api/settings', { company: { street: 'Hauptstr. 1', zip: '45879', city: 'Gelsenkirchen', iban: 'DE89370400440532013000', bankName: 'Testbank', taxNumber: '123/456/78901' } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  r = await api('A', 'POST', '/api/clients', { company: 'Kunde GmbH', contact: 'Max Muster', street: 'Weg 2', zip: '10115', city: 'Berlin', email: 'max@kunde.test' });
  C.client = r.data.id;
  r = await api('B', 'POST', '/api/clients', { company: 'Betakunde', street: 'Weg 3', zip: '1', city: 'X' });
  C.clientB = r.data.id;
});

// ───────────── 1. The accountant ─────────────
test('accountant: invited by e-mail, sets a password, reads everything, changes nothing', async () => {
  let r = await api('A', 'POST', '/api/auth/accountants', { name: 'Kanzlei Weber', email: 'stb@weber.test' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.accountants.length, 1);
  assert.equal(r.data.accountants[0].accepted, false);
  const mail = outbox().find((m) => m.to === 'stb@weber.test');
  assert.ok(mail, 'invitation e-mail sent');
  const token = /token=([^&\s]+)&invite=1/.exec(mail.text)?.[1];
  assert.ok(token, 'the invitation carries a password link');
  // not one of the three users of the company
  r = await api('A', 'GET', '/api/auth/users');
  assert.equal(r.data.users.length, 1, 'the accountant is not listed as a team member');
  assert.equal(r.data.accountants.length, 1);

  r = await api('STB', 'POST', '/api/auth/reset', { token: decodeURIComponent(token), password: 'Steuer-2026!' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  r = await api('STB', 'GET', '/api/auth/state');
  assert.equal(r.data.user.role, 'accountant');
  assert.equal(r.data.user.readOnly, true);
  assert.deepEqual(r.data.user.companies.map((c) => c.name), ['Alpha GmbH']);
  assert.ok(r.data.user.permissions.includes('export') && r.data.user.permissions.includes('employees'));
  assert.ok(!r.data.user.permissions.includes('mail') && !r.data.user.permissions.includes('settings'));

  // reads the books
  for (const url of ['/api/invoices', `/api/months/${YM}`, '/api/clients', `/api/cashbook?month=${YM}`, '/api/employees', `/api/months/${YM}/summary.pdf`]) {
    r = await api('STB', 'GET', url);
    assert.equal(r.status, 200, `${url}: ${JSON.stringify(r.data).slice(0, 200)}`);
  }
  // never writes, never the mailbox, the archive or the owner's pages
  const f = new FormData();
  f.append('folder', 'purchase'); f.append('date', TODAY); f.append('vendor', 'X'); f.append('amount', '10');
  r = await api('STB', 'POST', '/api/entries', undefined, { form: f });
  assert.equal(r.status, 403);
  for (const [m, url, body] of [['POST', '/api/invoices', { client_id: C.client, items: [{ description: 'x', qty: 1, price: 1 }] }], ['PUT', '/api/settings', { company: { name: 'X' } }],
    ['POST', '/api/cashbook', { kind: 'in', amount: 5 }], ['POST', '/api/employees', { first_name: 'X' }], ['DELETE', `/api/clients/${C.client}`]]) {
    r = await api('STB', m, url, body);
    assert.equal(r.status, 403, `${m} ${url}`);
  }
  for (const url of ['/api/mail/folders', '/api/documents', '/api/reminders', '/api/auth/users', '/api/backup']) {
    r = await api('STB', 'GET', url);
    assert.equal(r.status, 403, url);
  }
  r = await api('STB', 'GET', '/api/billing/status');
  assert.equal(r.data.isOwner, false);
});

test('accountant: one login for several client companies, access taken away cleanly', async () => {
  let r = await api('B', 'POST', '/api/auth/accountants', { name: 'Kanzlei Weber', email: 'STB@weber.test' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const last = outbox().filter((m) => m.to === 'stb@weber.test').pop();
  assert.ok(!/token=/.test(last.text), 'an existing accountant gets a note, no new password link');
  r = await api('STB', 'GET', '/api/auth/state');
  assert.equal(r.data.user.companies.length, 2);
  const beta = r.data.user.companies.find((c) => c.name === 'Beta UG');
  r = await api('STB', 'POST', '/api/auth/switch-company', { tenantId: beta.id });
  assert.equal(r.status, 200);
  r = await api('STB', 'GET', '/api/clients');
  assert.deepEqual(r.data.map((c) => c.company), ['Betakunde'], 'sees the company that is open');
  r = await api('STB', 'POST', '/api/auth/switch-company', { tenantId: 999 });
  assert.equal(r.status, 404, 'no company that is not one of theirs');
  // a normal account cannot be made an accountant
  r = await api('A', 'POST', '/api/auth/accountants', { name: 'Chef B', email: 'chef@b.test' });
  assert.equal(r.status, 400);
  // Beta takes the access away: the accountant is back in Alpha
  const id = (await api('B', 'GET', '/api/auth/users')).data.accountants[0].id;
  r = await api('B', 'DELETE', `/api/auth/accountants/${id}`);
  assert.equal(r.status, 200);
  r = await api('STB', 'GET', '/api/auth/state');
  assert.deepEqual(r.data.user.companies.map((c) => c.name), ['Alpha GmbH']);
  assert.equal(r.data.tenant.name, 'Alpha GmbH');
  r = await api('STB', 'GET', '/api/clients');
  assert.deepEqual(r.data.map((c) => c.company), ['Kunde GmbH']);
});

// ───────────── 2. Order confirmation and delivery note ─────────────
test('quote → order confirmation → delivery note → invoice, none of them income', async () => {
  let r = await api('A', 'POST', '/api/invoices', { kind: 'quote', client_id: C.client, issue_date: TODAY, items: [{ description: 'Regal', qty: 3, price: 100, unit: 'Stk.' }] });
  r = await api('A', 'POST', `/api/invoices/${r.data.id}/issue`);
  const quote = r.data;
  r = await api('A', 'POST', `/api/invoices/${quote.id}/convert`, { to: 'order' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  let order = (await api('A', 'GET', `/api/invoices/${r.data.id}`)).data;
  assert.equal(order.kind, 'order');
  assert.equal(order.due_date, null, 'an order confirmation has no due date');
  assert.match(order.intro_text, /Auftrag/);
  await api('A', 'PUT', `/api/invoices/${order.id}`, { ...order, client_id: C.client, service_from: addDays(TODAY, 5), service_to: addDays(TODAY, 5) });
  r = await api('A', 'POST', `/api/invoices/${order.id}/issue`);
  assert.equal(r.status, 200, JSON.stringify(r.data));
  order = r.data;
  assert.equal(order.number, `AB-${YEAR}-0001`);
  assert.equal(order.total_cents, 35700);
  r = await api('A', 'POST', `/api/invoices/${order.id}/paid`, {});
  assert.equal(r.status, 400, 'an order confirmation is not paid');
  let pdf = await api('A', 'GET', `/api/invoices/${order.id}/pdf`, undefined, { raw: true });
  assert.equal(pdf.status, 200);
  assert.equal(Buffer.from(await pdf.arrayBuffer()).subarray(0, 4).toString(), '%PDF');
  assert.equal((await api('A', 'GET', `/api/invoices/${quote.id}`)).data.status, 'accepted');

  r = await api('A', 'POST', `/api/invoices/${order.id}/convert`, { to: 'delivery' });
  const delivery = (await api('A', 'POST', `/api/invoices/${r.data.id}/issue`)).data;
  assert.equal(delivery.kind, 'delivery');
  assert.equal(delivery.number, `LS-${YEAR}-0001`);
  assert.equal(delivery.service_from, addDays(TODAY, 5), 'the delivery date comes from the order');
  pdf = await api('A', 'GET', `/api/invoices/${delivery.id}/pdf`, undefined, { raw: true });
  assert.equal(Buffer.from(await pdf.arrayBuffer()).subarray(0, 4).toString(), '%PDF');
  r = await api('A', 'GET', `/api/invoices/${delivery.id}/email`);
  assert.match(r.data.subject, /^Lieferschein LS-/);

  r = await api('A', 'POST', `/api/invoices/${delivery.id}/convert`, { to: 'invoice' });
  const inv = (await api('A', 'GET', `/api/invoices/${r.data.id}`)).data;
  assert.equal(inv.kind, 'invoice');
  assert.equal(inv.related.number, delivery.number);
  assert.match(inv.internal_note, /Lieferschein/);
  order = (await api('A', 'GET', `/api/invoices/${order.id}`)).data;
  assert.deepEqual(order.children.map((c) => c.kind), ['delivery']);

  // the month counts no income from order confirmations or delivery notes
  const month = (await api('A', 'GET', `/api/months/${YM}`)).data;
  assert.equal(month.invoices.filter((i) => ['order', 'delivery'].includes(i.kind)).length, 0);
  // a cancelled order confirmation stays as it is (no cancellation invoice)
  r = await api('A', 'POST', `/api/invoices/${order.id}/cancel`, { reason: 'Kunde storniert' });
  assert.equal(r.status, 200);
  assert.equal((await api('A', 'GET', `/api/invoices/${order.id}`)).data.status, 'cancelled');
  r = await api('A', 'GET', '/api/invoices?kind=delivery');
  assert.equal(r.data.length, 1);
  r = await api('A', 'GET', '/api/settings');
  assert.equal(r.data.counters.order, 2);
});

// ───────────── 3. Payment reminders ─────────────
test('payment reminders: three levels, fees, default interest, the PDF kept', async () => {
  const issue = addDays(TODAY, -60);
  const due = addDays(TODAY, -45);
  let r = await api('A', 'POST', '/api/invoices', { client_id: C.client, issue_date: issue, due_date: due, items: [{ description: 'Beratung', qty: 10, price: 100 }] });
  const id = r.data.id;
  r = await api('A', 'POST', `/api/invoices/${id}/issue`);
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const total = r.data.total_cents;
  r = await api('A', 'GET', '/api/dunning');
  const row = r.data.invoices.find((x) => x.id === id);
  assert.ok(row?.ready, 'the first reminder is ready a week after the due date');
  assert.equal(row.nextLevel, 1);
  r = await api('A', 'GET', `/api/dunning/invoice/${id}`);
  assert.equal(r.data.letter.level, 1);
  assert.equal(r.data.letter.fee_cents, 0);
  assert.equal(r.data.letter.open_cents, total);
  assert.equal(r.data.mail.to, 'max@kunde.test');
  // the preview is a draft PDF
  let res = await api('A', 'POST', `/api/dunning/invoice/${id}/preview`, { level: 1 }, { raw: true });
  assert.equal(Buffer.from(await res.arrayBuffer()).subarray(0, 4).toString(), '%PDF');
  // no mailbox connected: sending right away is refused, nothing is written
  r = await api('A', 'POST', `/api/dunning/invoice/${id}`, { level: 1, send: true });
  assert.equal(r.status, 400);
  r = await api('A', 'POST', `/api/dunning/invoice/${id}`, { level: 1 });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const first = r.data.dunning;
  res = await api('A', 'GET', `/api/dunning/${first.id}/pdf`, undefined, { raw: true });
  assert.equal(res.status, 200);
  assert.equal(Buffer.from(await res.arrayBuffer()).subarray(0, 4).toString(), '%PDF');
  r = await api('A', 'POST', `/api/dunning/invoice/${id}`, { level: 1 });
  assert.equal(r.status, 400, 'the same level twice');
  r = await api('A', 'POST', `/api/dunning/${first.id}/sent`);
  assert.equal(r.status, 200);

  r = await api('A', 'POST', `/api/dunning/invoice/${id}`, { level: 2 });
  assert.equal(r.data.dunning.fee_cents, 500);
  assert.equal(r.data.dunning.open_cents, total + 500);
  // the last level: a business customer, base rate 1.52 + 9 points, from the due date to today
  r = await api('A', 'GET', `/api/dunning/invoice/${id}?level=3`);
  const days = 45;
  const expected = Math.round((total * 10.52 * days) / 36500);
  assert.equal(r.data.letter.interest_rate, 10.52);
  assert.equal(r.data.letter.interest_days, days);
  assert.equal(r.data.letter.interest_cents, expected);
  assert.equal(r.data.letter.open_cents, total + 500 + 500 + expected);
  r = await api('A', 'POST', `/api/dunning/invoice/${id}`, { level: 3, business: false });
  assert.equal(r.data.dunning.interest_rate, 6.52, 'a consumer: base rate + 5 points');
  r = await api('A', 'GET', `/api/invoices/${id}`);
  assert.deepEqual(r.data.dunnings.map((d) => d.level), [1, 2, 3]);
  r = await api('A', 'POST', `/api/dunning/invoice/${id}`, { level: 3 });
  assert.equal(r.status, 400, 'no fourth letter');
  // paid: off the list
  await api('A', 'POST', `/api/invoices/${id}/paid`, {});
  r = await api('A', 'GET', '/api/dunning');
  assert.ok(!r.data.invoices.some((x) => x.id === id));
  // settings: fees and the base rate are the company's to change
  r = await api('A', 'PUT', '/api/settings', { dunning: { fees: [0, 250, 750], baseRate: '1,27' } });
  assert.deepEqual(r.data.dunning.fees, [0, 250, 750]);
  assert.equal(r.data.dunning.baseRate, 1.27);
});

// ───────────── 4. Recurring invoices ─────────────
test('recurring invoice: issued with the next number and the billed period, the date moves on', async () => {
  let r = await api('A', 'POST', '/api/recurring', { client_id: C.client, title: 'Wartung', interval: 'monthly', next_date: TODAY, items: [{ description: 'Wartung monatlich', qty: 1, price: 49 }] });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const t = r.data;
  assert.equal(t.total_cents, 5831);
  r = await api('A', 'POST', `/api/recurring/${t.id}/run`);
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.issued, true);
  assert.equal(r.data.sent, false, 'no mailbox: issued, not sent');
  const inv = (await api('A', 'GET', `/api/invoices/${r.data.invoiceId}`)).data;
  assert.equal(inv.status, 'issued');
  assert.equal(inv.recurring_id, t.id);
  assert.equal(inv.service_from, TODAY);
  assert.ok(inv.service_to > TODAY);
  assert.ok(r.data.template.next_date > TODAY);
  assert.equal(r.data.template.last.number, inv.number);
  // past dates are refused for a new one, a stopped one does not run
  r = await api('A', 'POST', '/api/recurring', { client_id: C.client, interval: 'monthly', next_date: addDays(TODAY, -3), items: [{ description: 'x', qty: 1, price: 1 }] });
  assert.equal(r.status, 400);
  r = await api('A', 'PUT', `/api/recurring/${t.id}`, { active: false });
  assert.equal(r.data.active, false);
  r = await api('A', 'POST', `/api/recurring/${t.id}/run`);
  assert.equal(r.status, 400);
  // an issued invoice becomes recurring
  r = await api('A', 'POST', `/api/recurring/from-invoice/${inv.id}`, { interval: 'quarterly' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.interval, 'quarterly');
  r = await api('A', 'GET', '/api/recurring');
  assert.equal(r.data.length, 2);
});

test('recurring and staff dates: months keep their day, social security on the third-to-last bank day', async () => {
  const { addMonths } = await import('../server/recurring.js');
  assert.equal(addMonths('2026-01-31', 1, 31), '2026-02-28');
  assert.equal(addMonths('2026-02-28', 1, 31), '2026-03-31');
  assert.equal(addMonths('2026-11-30', 3, 30), '2027-02-28');
  const { socialSecurityDue } = await import('../server/reminders.js');
  assert.equal(socialSecurityDue('2026-12'), '2026-12-28'); // 31. and 24. are no bank days
  assert.equal(socialSecurityDue('2026-04'), '2026-04-28');
  assert.equal(socialSecurityDue('2027-03'), '2027-03-25'); // 31., 30. count; Easter Monday 29.3. does not
});

// ───────────── 5. The cash book ─────────────
test('cash book: never below zero, never changed, closed days stay closed', async () => {
  let r = await api('A', 'POST', '/api/cashbook', { kind: 'opening', date: TODAY, amount: '100' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.number, 1);
  r = await api('A', 'POST', '/api/cashbook', { kind: 'opening', date: TODAY, amount: '50' });
  assert.equal(r.status, 400, 'the opening balance once');
  r = await api('A', 'POST', '/api/cashbook', { kind: 'out', date: TODAY, amount: '30', category: 'purchase', description: 'Kaffee', receipt_no: 'B-1', vat_rate: 7 });
  assert.equal(r.status, 200);
  r = await api('A', 'POST', '/api/cashbook', { kind: 'out', date: TODAY, amount: '80', category: 'expense' });
  assert.equal(r.status, 400, 'only 70 € in the cash');
  r = await api('A', 'POST', '/api/cashbook', { kind: 'in', date: TODAY, amount: '250,50', category: 'sale' });
  const sale = r.data;
  r = await api('A', 'POST', '/api/cashbook', { kind: 'in', date: addDays(TODAY, 1), amount: '1' });
  assert.equal(r.status, 400, 'no future dates');
  r = await api('A', 'PUT', `/api/cashbook/${sale.id}`, { amount: 1 });
  assert.equal(r.status, 404, 'no way to change a line');
  r = await api('A', 'POST', `/api/cashbook/${sale.id}/reverse`, {});
  assert.equal(r.status, 400, 'a reason is needed');
  r = await api('A', 'POST', `/api/cashbook/${sale.id}/reverse`, { reason: 'Doppelt erfasst' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.amount_cents, -25050);
  r = await api('A', 'POST', `/api/cashbook/${sale.id}/reverse`, { reason: 'nochmal' });
  assert.equal(r.status, 400);
  r = await api('A', 'GET', `/api/cashbook?month=${YM}`);
  assert.equal(r.data.balance_cents, 7000);
  assert.deepEqual(r.data.lines.map((l) => l.number), [1, 2, 3, 4]);
  assert.equal(r.data.lines.at(-1).balance_cents, 7000);
  r = await api('A', 'POST', '/api/cashbook/close', { date: TODAY, counted: '69' });
  assert.equal(r.status, 400, 'counted cash must match');
  r = await api('A', 'POST', '/api/cashbook/close', { date: TODAY, counted: '70' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  r = await api('A', 'POST', '/api/cashbook', { kind: 'in', date: TODAY, amount: '5' });
  assert.equal(r.status, 400, 'a closed day takes nothing new');
  const csv = await api('A', 'GET', `/api/cashbook/export.csv?month=${YM}`);
  assert.match(csv.data, /Anfangsbestand/);
  assert.match(csv.data, /Doppelt erfasst/);
  const pdf = await api('A', 'GET', `/api/cashbook/export.pdf?month=${YM}`, undefined, { raw: true });
  assert.equal(Buffer.from(await pdf.arrayBuffer()).subarray(0, 4).toString(), '%PDF');
});

// ───────────── 6. Staff ─────────────
test('staff: employee file, payslip booked as the month\'s cost, hours for the accountant', async () => {
  let r = await api('A', 'POST', '/api/employees', { first_name: 'Lea', last_name: 'Schmidt', position: 'Verkauf', employment: 'parttime', start_date: `${YEAR}-01-01`,
    probation_end: addDays(TODAY, 10), weekly_hours: '20', salary: '1500', vacation_days: 24, tax_id: '12345678901' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const emp = r.data;
  assert.equal(emp.status, 'active');
  assert.equal(emp.vacation.entitled, 24);
  r = await api('A', 'POST', '/api/employees', { first_name: 'X', tax_id: '123' });
  assert.equal(r.status, 400, 'the tax id has 11 digits');

  const f = new FormData();
  f.append('file', new Blob([PDF], { type: 'application/pdf' }), 'Lohn.pdf');
  f.append('kind', 'payslip'); f.append('ym', YM); f.append('gross', '1500'); f.append('net', '1180,40'); f.append('employer_cost', '1812,50');
  r = await api('A', 'POST', `/api/employees/${emp.id}/files`, undefined, { form: f });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const slip = r.data.file;
  assert.equal(slip.employer_cost_cents, 181250);
  assert.ok(slip.entry_id, 'booked into the month');
  const month = (await api('A', 'GET', `/api/months/${YM}`)).data;
  const booked = month.entries.other.find((e) => e.id === slip.entry_id);
  assert.equal(booked.amount_cents, 181250);
  assert.match(booked.vendor, /Lea Schmidt/);
  // the booking file leaves salaries to the payroll office
  const datev = await api('A', 'GET', `/api/months/${YM}/datev`, undefined, { raw: true });
  const datevText = new TextDecoder('windows-1252').decode(await datev.arrayBuffer());
  assert.ok(!/Lohn: Lea/.test(datevText), 'no salary line in the DATEV file');
  // correcting the figures books again (one line, not two)
  r = await api('A', 'PUT', `/api/employees/files/${slip.id}`, { employer_cost: '1900' });
  const again = (await api('A', 'GET', `/api/months/${YM}`)).data.entries.other.filter((e) => /Lea Schmidt/.test(e.vendor));
  assert.equal(again.length, 1);
  assert.equal(again[0].amount_cents, 190000);

  r = await api('A', 'PUT', `/api/employees/${emp.id}/month/${YM}`, { hours: '86,5', overtime: '2', vacation_days: '3', sick_days: '1', bonus: '50', notes: 'Inventur' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  r = await api('A', 'GET', `/api/employees/month/${YM}`);
  assert.equal(r.data.rows[0].month.hours, 86.5);
  assert.equal(r.data.rows[0].payslip.id, slip.id);
  r = await api('A', 'GET', `/api/employees/${emp.id}`);
  assert.equal(r.data.vacation.taken, 3);
  assert.equal(r.data.vacation.left, 21);
  const csv = await api('A', 'GET', `/api/employees/month/${YM}/export.csv`);
  assert.match(csv.data, /Schmidt;Verkauf;Teilzeit/);
  assert.match(csv.data, /86,50/);
  r = await api('A', 'DELETE', `/api/employees/${emp.id}`);
  assert.equal(r.status, 400, 'papers are kept: set the last day instead');
  // the probation end is in the notification plan
  r = await api('A', 'GET', '/api/reminders/upcoming?days=60');
  assert.ok(r.data.some((i) => i.key.startsWith(`emp-prob:${emp.id}`)), JSON.stringify(r.data.map((i) => i.key)));
});

test('the accountant\'s month package carries the cash book and the staff', async () => {
  const res = await api('STB', 'GET', `/api/months/${YM}/export`, undefined, { raw: true });
  assert.equal(res.status, 200);
  const names = await zipNames(res);
  const root = `NIVO_Buchhaltung_${YM}`;
  for (const n of [`08_Kassenbuch/Kassenbuch_${YM}.pdf`, `08_Kassenbuch/Kassenbuch_${YM}.csv`, `09_Personal/Stundenliste_${YM}.pdf`, `09_Personal/Lohnabrechnung_Schmidt_Lea_${YM}.pdf`]) {
    assert.ok(names.includes(`${root}/${n}`), `${n} in ${names.join(', ')}`);
  }
});

test('team members: the staff area is closed unless the owner opens it', async () => {
  let r = await api('A', 'POST', '/api/auth/users', { name: 'Mia', email: 'mia@a.test', password: 'Geheim-123' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.ok(r.data.permissions.includes('cashbook') && !r.data.permissions.includes('employees'));
  r = await api('MIA', 'POST', '/api/auth/login', { email: 'mia@a.test', password: 'Geheim-123' });
  assert.equal(r.status, 200);
  r = await api('MIA', 'GET', '/api/employees');
  assert.equal(r.status, 403);
  r = await api('MIA', 'GET', `/api/cashbook?month=${YM}`);
  assert.equal(r.status, 200);
  r = await api('MIA', 'GET', '/api/dunning');
  assert.equal(r.status, 200, 'reminders belong to the invoices');
});

test('deleting a company: its accountant keeps the other companies', async () => {
  // Weber gets Beta again, then Beta deletes itself
  let r = await api('B', 'POST', '/api/auth/accountants', { name: 'Kanzlei Weber', email: 'stb@weber.test' });
  assert.equal(r.status, 200);
  const beta = (await api('STB', 'GET', '/api/auth/state')).data.user.companies.find((c) => c.name === 'Beta UG');
  await api('STB', 'POST', '/api/auth/switch-company', { tenantId: beta.id });
  r = await api('B', 'POST', '/api/auth/delete-account', { password: 'Geheim-123', confirm: 'حذف' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  r = await api('STB', 'GET', '/api/auth/state');
  assert.ok(r.data.user, 'still logged in');
  assert.deepEqual(r.data.user.companies.map((c) => c.name), ['Alpha GmbH']);
  assert.equal(r.data.tenant.name, 'Alpha GmbH');
});
