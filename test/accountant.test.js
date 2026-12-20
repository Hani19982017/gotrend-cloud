// For the accountant (Germany): the booking file in DATEV format (EXTF Buchungsstapel) and the figures of the
// advance VAT return by the numbers of the official form. Run: npm test
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.DATA_DIR ||= fs.mkdtempSync(path.join(os.tmpdir(), 'gt-acc-unit-'));

const PORT = 3993;
const BASE = `http://localhost:${PORT}`;
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'gt-acc-'));
let proc;

const jars = {};
async function api(who, method, url, body, { raw = false, form = null } = {}) {
  const h = { 'x-gt': '1', cookie: jars[who] || '' };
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
const entry = (who, fields) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) f.append(k, typeof v === 'object' ? JSON.stringify(v) : String(v));
  return api(who, 'POST', '/api/entries', undefined, { form: f });
};
/** One line of the file → its cells (text cells without their quotes) */
function cells(line) {
  const out = [];
  let cur = '';
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quoted) {
      if (c === '"' && line[i + 1] === '"') { cur += '"'; i++; } else if (c === '"') quoted = false; else cur += c;
    } else if (c === '"') quoted = true;
    else if (c === ';') { out.push(cur); cur = ''; } else cur += c;
  }
  out.push(cur);
  return out;
}
const cents = (s) => Math.round(Number(s.replace(',', '.')) * 100);
/** Windows-1252 bytes → text */
const fromAnsi = (buf) => new TextDecoder('windows-1252').decode(buf);

const now = new Date();
const TODAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Berlin' }).format(now);
const YM = TODAY.slice(0, 7);
const YEAR = TODAY.slice(0, 4);
const DDMM = `${TODAY.slice(8, 10)}${TODAY.slice(5, 7)}`;
const SMALL = Number(YEAR) >= 2026 ? '8192' : '8195';

before(async () => {
  proc = spawn(process.execPath, ['server/index.js'], { env: { ...process.env, PORT: String(PORT), DATA_DIR: DATA, NO_JOBS: '1', API_RATE_LIMIT: '100000', AUTH_RATE_LIMIT: '500' }, stdio: 'pipe' });
  proc.stderr.on('data', (d) => process.stderr.write(d));
  for (let i = 0; i < 300; i++) {
    try { const r = await fetch(`${BASE}/api/health`); if (r.ok) return; } catch { /* wait */ }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('server did not start');
});
after(() => {
  proc?.kill();
  fs.rmSync(DATA, { recursive: true, force: true });
});

let numbers = {};
let lines = [];

test('a month with everything in it: invoices, a cancellation, receipts, the cash register', async () => {
  let r = await api('S', 'POST', '/api/auth/signup', { company: 'Müller & Söhne GmbH', name: 'Max Müller', email: 'max@mueller.test', password: 'geheim123', acceptTerms: true, business: true, taxMode: 'standard', country: 'DE', hasRegister: true });
  assert.equal(r.status, 200);
  r = await api('S', 'PUT', '/api/settings', { company: { name: 'Müller & Söhne GmbH', street: 'Hauptstr. 1', zip: '45879', city: 'Gelsenkirchen', taxNumber: '319/5912/3456', vatId: 'DE123456789' }, tax: { mode: 'standard', standardSince: `${YEAR}-01-01` } });
  assert.equal(r.status, 200, JSON.stringify(r.data));

  const client = async (c) => (await api('S', 'POST', '/api/clients', c)).data.id;
  const issue = async (body) => {
    const d = await api('S', 'POST', '/api/invoices', body);
    assert.equal(d.status, 200, JSON.stringify(d.data));
    const i = await api('S', 'POST', `/api/invoices/${d.data.id}/issue`);
    assert.equal(i.status, 200, JSON.stringify(i.data));
    return { id: d.data.id, number: i.data.number };
  };
  const de = await client({ company: 'Bäckerei Groß „Zum Brot“', city: 'Essen', zip: '45127', street: 'Markt 1', country: 'Deutschland' });
  const nl = await client({ company: 'Voorbeeld BV', city: 'Amsterdam', zip: '1011', street: 'Straat 1', country: 'Niederlande', vat_id: 'NL123456789B01' });
  const us = await client({ company: 'Example Inc.', city: 'New York', zip: '10001', street: '1 Main St', country: 'USA' });
  // 1.000 € at 19 % + 200 € at 7 % + 50 € without VAT
  numbers.mixed = (await issue({ client_id: de, title: 'Webseite', items: [{ description: 'Design', qty: 1, price: 1000, tax_rate: 19 }, { description: 'Buch', qty: 2, price: 100, tax_rate: 7 }, { description: 'Porto', qty: 1, price: 50, tax_rate: 0 }] })).number;
  numbers.eu = (await issue({ client_id: nl, tax_treatment: 'reverse_charge', items: [{ description: 'Kampagne', qty: 1, price: 1800 }] })).number;
  numbers.us = (await issue({ client_id: us, tax_treatment: 'export', items: [{ description: 'Consulting', qty: 10, price: 120 }] })).number;
  const wrong = await issue({ client_id: de, items: [{ description: 'Falsch', qty: 1, price: 300, tax_rate: 19 }] });
  numbers.wrong = wrong.number;
  r = await api('S', 'POST', `/api/invoices/${wrong.id}/cancel`, { reason: 'Fehler' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  r = await api('S', 'GET', `/api/invoices/${r.data.stornoId}`);
  numbers.storno = r.data.number;

  // receipts
  assert.equal((await entry('S', { folder: 'purchase', date: TODAY, vendor: 'Großhandel Öztürk', description: 'Ware', amount: '119', vat_rate: 19, payment_method: 'cash', doc_number: 'R 2026/77#a' })).status, 200);
  assert.equal((await entry('S', { folder: 'purchase', date: TODAY, vendor: 'Bücher AG', amount: '107', vat_rate: 7, payment_method: 'bank' })).status, 200);
  assert.equal((await entry('S', { folder: 'subscription', date: TODAY, vendor: 'Telekom', description: 'Mobilfunk', amount: '59,50', vat_rate: 19, payment_method: 'bank' })).status, 200);
  assert.equal((await entry('S', { folder: 'other', date: TODAY, vendor: 'Versicherung', amount: '80', vat_rate: 0, payment_method: 'bank' })).status, 200);
  // a service from Ireland without VAT on the invoice: the company owes the VAT itself (§ 13b)
  r = await entry('S', { folder: 'other', date: TODAY, vendor: 'Meta Platforms Ireland', description: 'Werbung', amount: '500', vat_rate: 19, reverse_charge: 'eu', payment_method: 'card' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.entry.reverse_charge, 'eu');
  assert.equal(r.data.entry.vat_rate, null, 'no VAT inside such a receipt');
  assert.equal((await entry('S', { folder: 'subscription', date: TODAY, vendor: 'OpenAI LLC', description: 'Software', amount: '100', reverse_charge: 'non_eu', payment_method: 'card' })).status, 200);
  // a name the file's code page cannot hold, and an account of its own
  assert.equal((await entry('S', { folder: 'other', date: TODAY, vendor: 'مكتبة النور', description: 'Bürobedarf «Stifte» 5 €', amount: '23,80', vat_rate: 19, payment_method: 'bank', account: '4930' })).status, 200);
  // a loan and a bank statement are not part of the booking file
  assert.equal((await entry('S', { folder: 'loan', date: TODAY, vendor: 'Bank', amount: '5000', loan_kind: 'received' })).status, 200);
  // the cash register: 1.190 € (800 cash, 390 card), of it 107 € at 7 %
  r = await entry('S', { folder: 'register', date: TODAY, register: { cash: '800', card: '390', vat: [{ rate: 7, gross: '107' }] } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  // income from elsewhere, paid in cash
  assert.equal((await entry('S', { folder: 'income', date: TODAY, vendor: 'Flohmarkt', amount: '238', vat_rate: 19, payment_method: 'cash' })).status, 200);
});

test('the booking file: DATEV header, 125 columns, Windows-1252, one line per VAT rate', async () => {
  let r = await api('S', 'GET', `/api/datev/info?ym=${YM}`);
  assert.equal(r.data.available, true);
  assert.equal(r.data.skr, '03');
  assert.equal(r.data.count, 18);
  const res = await api('S', 'GET', `/api/months/${YM}/datev`, undefined, { raw: true });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-disposition'), `attachment; filename="EXTF_Buchungsstapel_${YM}.csv"`);
  const buf = Buffer.from(await res.arrayBuffer());
  const text = fromAnsi(buf);
  assert.ok(!buf.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf])), 'no UTF-8 mark');
  assert.ok(text.endsWith('\r\n') && !/[^\r]\n/.test(text), 'Windows line ends');
  const rows = text.trimEnd().split('\r\n');
  // header: format 700, category 21 "Buchungsstapel" version 13, consultant / client placeholders, year start, account length 4,
  // period, name, booking type 1, not locked, EUR, chart of accounts 03
  const lastDay = new Date(Date.UTC(Number(YEAR), Number(YM.slice(5)), 0)).getUTCDate();
  const head = new RegExp(`^"EXTF";700;21;"Buchungsstapel";13;\\d{17};;"RE";"";"";1001;1;${YEAR}0101;4;${YM.replace('-', '')}01;${YM.replace('-', '')}${lastDay};"NIVO SMART ${YM}";"";1;0;0;"EUR";;"";;;"03";;;"";""$`);
  assert.match(rows[0], head);
  assert.equal(rows[0].split(';').length, 31);
  const cols = rows[1].split(';');
  assert.equal(cols.length, 125);
  assert.deepEqual([cols[0], cols[1], cols[6], cols[7], cols[8], cols[9], cols[10], cols[13], cols[113], cols[124]],
    ['Umsatz (ohne Soll/Haben-Kz)', 'Soll/Haben-Kennzeichen', 'Konto', 'Gegenkonto (ohne BU-Schlüssel)', 'BU-Schlüssel', 'Belegdatum', 'Belegfeld 1', 'Buchungstext', 'Festschreibung', 'Abw. Skontokonto']);
  lines = rows.slice(2).map(cells);
  assert.equal(lines.length, 18);
  for (const [i, l] of lines.entries()) {
    assert.equal(l.length, 125, `line ${i + 3} has 125 cells`);
    assert.match(l[0], /^\d+,\d{2}$/, 'amount: positive, decimal comma');
    assert.ok(cents(l[0]) > 0);
    assert.match(l[1], /^[SH]$/);
    assert.match(l[6], /^\d{4}$/);
    assert.match(l[7], /^\d{4}$/);
    assert.match(l[8], /^(|8|9)$/);
    assert.equal(l[9], DDMM, 'document date as day and month');
    assert.match(l[10], /^[A-Za-z0-9$&%*+\-/]{0,36}$/, 'document number in DATEV characters');
    assert.ok(l[13].length <= 60);
    assert.equal(l[113], '0', 'nothing locked');
    // raw line: text cells in quotes, numbers without
    const rawLine = rows[i + 2];
    assert.match(rawLine, /^\d+,\d{2};"[SH]";"";;;"";\d{4};\d{4};"(8|9)?";\d{4};"[^"]*";"";;"/);
  }
});

test('the booking file: every invoice and receipt on its accounts (SKR03)', async () => {
  const find = (pred) => lines.filter(pred).map((l) => ({ cents: cents(l[0]), side: l[1], account: l[6], contra: l[7], key: l[8], doc: l[10], text: l[13], eu: l[39] }));
  // invoice with three VAT situations: receivable 1410 against 8400 / 8300 / 8200, gross per rate
  const mixed = find((l) => l[10] === numbers.mixed.replace(/[^A-Za-z0-9$&%*+\-/]/g, ''));
  assert.deepEqual(mixed.map((b) => [b.cents, b.side, b.account, b.contra, b.key]), [[119000, 'S', '1410', '8400', ''], [21400, 'S', '1410', '8300', ''], [5000, 'S', '1410', '8200', '']]);
  assert.match(mixed[0].text, /^Bäckerei Groß „Zum Brot“ Webseite$/, 'umlauts and typographic quotes survive the code page');
  // EU customer, reverse charge: 8336 with the customer's VAT number for the recapitulative statement
  const eu = find((l) => l[7] === '8336');
  assert.deepEqual(eu.map((b) => [b.cents, b.side, b.account, b.eu]), [[180000, 'S', '1410', 'NL123456789B01']]);
  // customer outside the EU: 8338
  assert.deepEqual(find((l) => l[7] === '8338').map((b) => [b.cents, b.side]), [[120000, 'S']]);
  // the wrong invoice and its cancellation: same accounts, other side
  const wrong = find((l) => l[0] === '357,00');
  assert.deepEqual(wrong.map((b) => [b.side, b.account, b.contra]).sort(), [['H', '1410', '8400'], ['S', '1410', '8400']]);
  assert.ok(wrong.some((b) => b.side === 'H' && b.doc === numbers.storno.replace(/[^A-Za-z0-9$&%*+\-/]/g, '')));

  // purchases: goods accounts that carry their VAT themselves, cash → cash box, otherwise payables
  assert.deepEqual(find((l) => l[7] === '3400').map((b) => [b.cents, b.side, b.account, b.key, b.doc]), [[11900, 'H', '1000', '', 'R2026/77a']]);
  assert.deepEqual(find((l) => l[7] === '3300').map((b) => [b.cents, b.side, b.account, b.key]), [[10700, 'H', '1610', '']]);
  // running costs: 4900 with tax key 9 (19 %), without a key when the receipt has no VAT
  const costs = find((l) => l[7] === '4900');
  assert.deepEqual(costs.map((b) => [b.cents, b.account, b.key]).sort((a, b) => a[0] - b[0]), [[5950, '1610', '9'], [8000, '1610', '']]);
  // services from abroad: accounts that book the VAT owed and the input VAT together, on the net amount
  assert.deepEqual(find((l) => l[7] === '3123').map((b) => [b.cents, b.side, b.account, b.key]), [[50000, 'H', '1610', '']]);
  assert.deepEqual(find((l) => l[7] === '3125').map((b) => [b.cents, b.key]), [[10000, '']]);
  // the receipt's own account, tax key added; the Arabic name is left out, the rest of the text stays
  const own = find((l) => l[7] === '4930');
  assert.deepEqual(own.map((b) => [b.cents, b.key, b.text]), [[2380, '9', 'Bürobedarf «Stifte» 5 €']]);
  // cash register: the day's takings into the cash box per rate, card payments on their way to the bank
  const till = find((l) => l[13].startsWith('Tageseinnahmen'));
  assert.deepEqual(till.map((b) => [b.cents, b.side, b.account, b.contra]).sort((a, b) => a[0] - b[0]), [[10700, 'S', '1000', '8300'], [108300, 'S', '1000', '8400']]);
  assert.deepEqual(find((l) => l[6] === '1360').map((b) => [b.cents, b.side, b.contra]), [[39000, 'S', '1000']]);
  // income from elsewhere in cash
  assert.deepEqual(find((l) => l[13].startsWith('Flohmarkt')).map((b) => [b.cents, b.side, b.account, b.contra]), [[23800, 'S', '1000', '8400']]);
  // no loan, no bank account anywhere
  assert.equal(lines.filter((l) => ['1200', '1705', '0630'].includes(l[6]) || ['1200', '1705', '0630'].includes(l[7])).length, 0);
  // receivables: everything invoiced minus the cancellation
  const receivable = lines.filter((l) => l[6] === '1410').reduce((s, l) => s + (l[1] === 'S' ? 1 : -1) * cents(l[0]), 0);
  const inv = await api('S', 'GET', '/api/invoices');
  const total = inv.data.filter((i) => ['invoice', 'storno'].includes(i.kind) && i.status !== 'draft').reduce((s, i) => s + i.total_cents, 0);
  assert.equal(receivable, total);
});

test('the accountant\'s numbers and chart of accounts: settings, SKR04, several months, the month\'s folder', async () => {
  let r = await api('S', 'PUT', '/api/settings', { datev: { consultant: '12' } });
  assert.equal(r.status, 400);
  r = await api('S', 'PUT', '/api/settings', { datev: { skr: '07' } });
  assert.equal(r.status, 400);
  r = await api('S', 'PUT', '/api/settings', { datev: { accounts: { other: '49' } } });
  assert.equal(r.status, 400);
  r = await api('S', 'PUT', '/api/settings', { datev: { skr: '04', consultant: '29098', client: '55003', accounts: { subscription: '6805' } } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.deepEqual(r.data.datev, { skr: '04', consultant: '29098', client: '55003', accounts: { purchase: '', subscription: '6805', other: '' } });
  let res = await api('S', 'GET', `/api/datev?from=${YEAR}-01&to=${YEAR}-12`, undefined, { raw: true });
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-disposition'), new RegExp(`EXTF_Buchungsstapel_${YEAR}-01_${YEAR}-12\\.csv`));
  const rows = fromAnsi(Buffer.from(await res.arrayBuffer())).trimEnd().split('\r\n');
  assert.match(rows[0], new RegExp(`;29098;55003;${YEAR}0101;4;${YEAR}0101;${YEAR}1231;"NIVO SMART ${YEAR}-01_${YEAR}-12";"";1;0;0;"EUR";;"";;;"04";`));
  const l = rows.slice(2).map(cells);
  const accounts = new Set(l.flatMap((x) => [x[6], x[7]]));
  for (const a of ['1210', '4400', '4300', '4200', '4336', '4338', '3310', '1600', '5400', '5300', '6300', '5923', '5925', '1460', '6805', '4930']) assert.ok(accounts.has(a), `SKR04 account ${a}`);
  for (const a of ['1410', '8400', '1610', '1000', '4900', '3123']) assert.ok(!accounts.has(a), `no SKR03 account ${a}`);
  // the folder's own standard account from the settings, with the tax key
  assert.deepEqual(l.filter((x) => x[7] === '6805').map((x) => [x[0], x[8]]), [['59,50', '9']]);
  // not across two years
  r = await api('S', 'GET', `/api/datev?from=${Number(YEAR) - 1}-12&to=${YEAR}-01`);
  assert.equal(r.status, 400);
  r = await api('S', 'GET', `/api/months/${Number(YEAR) - 1}-01/datev`);
  assert.equal(r.status, 400, 'an empty month has no file');
  // the month's folder for the accountant carries the file and a page that explains it
  res = await api('S', 'GET', `/api/months/${YM}/export`, undefined, { raw: true });
  assert.equal(res.status, 200);
  const zip = Buffer.from(await res.arrayBuffer()).toString('latin1');
  assert.ok(zip.includes(`00_DATEV/EXTF_Buchungsstapel_${YM}.csv`));
  assert.ok(zip.includes('00_DATEV/LIESMICH.txt'));
  // a team member without the export area gets neither
  r = await api('S', 'POST', '/api/auth/users', { name: 'Mit Arbeiter', email: 'mit@mueller.test', password: 'geheim123', permissions: ['receipts'] });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  r = await api('M', 'POST', '/api/auth/login', { email: 'mit@mueller.test', password: 'geheim123' });
  assert.equal(r.status, 200);
  assert.equal((await api('M', 'GET', `/api/months/${YM}/datev`)).status, 403);
  assert.equal((await api('M', 'GET', `/api/datev/info`)).status, 403);
  assert.equal((await api('M', 'GET', `/api/ustva?year=${YEAR}&month=${Number(YM.slice(5))}`)).status, 403);
});

test('the advance VAT return: the numbers of the form add up to what is left to pay', async () => {
  const r = await api('S', 'GET', `/api/ustva?year=${YEAR}&month=${Number(YM.slice(5))}`);
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.mode, 'standard');
  const kz = Object.fromEntries(r.data.lines.map((l) => [l.kz, l]));
  // 19 %: invoice 1.000 (the wrong invoice and its cancellation cancel out) + register 1.083 gross = 910,08 net + cash income 200 net
  assert.equal(kz['81'].base_cents, 211000);
  assert.equal(kz['81'].tax_cents, 40090);
  // 7 %: invoice 200 + register 100
  assert.equal(kz['86'].base_cents, 30000);
  assert.equal(kz['86'].tax_cents, 2100);
  // services to the EU customer and to the customer outside the EU: declared, no tax
  assert.equal(kz['21'].base_cents, 180000);
  assert.equal(kz['45'].base_cents, 120000);
  assert.equal(kz['21'].tax_cents, undefined);
  // services from abroad: tax owed (47, 85) and deducted again (67)
  assert.deepEqual([kz['46'].taxKz, kz['46'].base_cents, kz['46'].tax_cents], ['47', 50000, 9500]);
  assert.deepEqual([kz['84'].taxKz, kz['84'].base_cents, kz['84'].tax_cents], ['85', 10000, 1900]);
  assert.equal(kz['67'].tax_cents, 11400);
  // input VAT of the receipts: 19,00 + 7,00 + 9,50 + 3,80
  assert.equal(kz['66'].tax_cents, 3930);
  assert.equal(kz['83'].tax_cents, 40090 + 2100 + 9500 + 1900 - 3930 - 11400);
  assert.equal(r.data.payable_cents, kz['83'].tax_cents);
  assert.equal(kz['83'].label, 'Verbleibende Umsatzsteuer-Vorauszahlung');
  // the 50 € without VAT on an invoice: the program does not guess where it belongs
  assert.deepEqual(r.data.open, [{ key: 'zero', cents: 5000 }]);
  assert.equal(r.data.hints.euCustomers, true);
  // the quarter holds the same month
  const q = await api('S', 'GET', `/api/ustva?year=${YEAR}&quarter=${Math.ceil(Number(YM.slice(5)) / 3)}`);
  assert.equal(q.data.payable_cents, r.data.payable_cents);
  assert.match(q.data.period.label, /Quartal/);
  // an empty month: nothing to pay, nothing to declare
  const e = await api('S', 'GET', `/api/ustva?year=${Number(YEAR) - 1}&month=1`);
  assert.deepEqual(e.data.lines.map((l) => [l.kz, l.tax_cents]), [['83', 0]]);
  assert.equal(e.data.empty, true);
});

test('a small business: its own revenue account, no VAT anywhere, VAT on services from abroad is a cost', async () => {
  let r = await api('K', 'POST', '/api/auth/signup', { company: 'Klein Design', name: 'Lina Klein', email: 'lina@klein.test', password: 'geheim123', acceptTerms: true, business: true, taxMode: 'kleinunternehmer', country: 'DE' });
  assert.equal(r.status, 200);
  r = await api('K', 'POST', '/api/clients', { company: 'Kunde' });
  r = await api('K', 'POST', '/api/invoices', { client_id: r.data.id, items: [{ description: 'Logo', qty: 1, price: 350 }] });
  await api('K', 'POST', `/api/invoices/${r.data.id}/issue`);
  await entry('K', { folder: 'purchase', date: TODAY, vendor: 'Laden', amount: '119', vat_rate: 19, payment_method: 'bank' });
  await entry('K', { folder: 'other', date: TODAY, vendor: 'Meta Platforms Ireland', amount: '100', reverse_charge: 'eu', payment_method: 'card' });
  const res = await api('K', 'GET', `/api/months/${YM}/datev`, undefined, { raw: true });
  const l = fromAnsi(Buffer.from(await res.arrayBuffer())).trimEnd().split('\r\n').slice(2).map(cells);
  assert.deepEqual(l.map((x) => [x[0], x[1], x[6], x[7], x[8]]).sort((a, b) => cents(a[0]) - cents(b[0])),
    [['100,00', 'H', '1610', '3143', ''], ['119,00', 'H', '1610', '3200', ''], ['350,00', 'S', '1410', SMALL, '']]);
  r = await api('K', 'GET', `/api/ustva?year=${YEAR}&month=${Number(YM.slice(5))}`);
  assert.equal(r.data.mode, 'small');
  const kz = Object.fromEntries(r.data.lines.map((x) => [x.kz, x]));
  assert.equal(kz['81'], undefined);
  assert.equal(kz['66'], undefined, 'no input VAT for a small business');
  assert.deepEqual([kz['46'].base_cents, kz['46'].tax_cents], [10000, 1900]);
  assert.equal(kz['67'], undefined, 'and none to deduct for the service from abroad');
  assert.equal(kz['83'].tax_cents, 1900);
  assert.equal(r.data.hints.reverseChargeNotDeductible_cents, 1900);
  assert.deepEqual(r.data.open, [{ key: 'small', cents: 35000 }]);
});

test('other countries have no DATEV file and no German VAT return', async () => {
  let r = await api('A', 'POST', '/api/auth/signup', { company: 'Wien GmbH', name: 'Anna', email: 'anna@wien.test', password: 'geheim123', acceptTerms: true, business: true, country: 'AT' });
  assert.equal(r.status, 200);
  assert.deepEqual((await api('A', 'GET', '/api/datev/info')).data, { available: false });
  assert.equal((await api('A', 'GET', `/api/months/${YM}/datev`)).status, 400);
  assert.equal((await api('A', 'GET', '/api/ustva')).status, 400);
  const res = await api('A', 'GET', `/api/months/${YM}/export`, undefined, { raw: true });
  assert.equal(res.status, 200);
  assert.ok(!Buffer.from(await res.arrayBuffer()).toString('latin1').includes('00_DATEV'));
});

test('text and numbers as the format wants them', async () => {
  const { ansiText, encodeAnsi, belegfeld, DATEV_COLUMNS, buildDatev } = await import('../server/datev.js');
  assert.equal(DATEV_COLUMNS.length, 125);
  assert.equal(new Set(DATEV_COLUMNS).size, 125);
  assert.equal(ansiText('Müller  &\nSöhne\t„GmbH“ – 5 €'), 'Müller & Söhne „GmbH“ – 5 €');
  assert.equal(ansiText('Čapek Łódź Ştefan'), 'Capek ódz Stefan', 'accents the code page lacks are dropped, letters it lacks are left out');
  assert.equal(ansiText('شركة النور Berlin 😀'), 'Berlin');
  assert.equal(ansiText('x'.repeat(100), 60).length, 60);
  assert.deepEqual([...encodeAnsi('aä€ß„“–')], [0x61, 0xe4, 0x80, 0xdf, 0x84, 0x93, 0x96]);
  assert.deepEqual([...encodeAnsi('ب')], [0x3f]);
  assert.equal(belegfeld('RE-2026-0001'), 'RE-2026-0001');
  assert.equal(belegfeld('Rechnung Nr. 12/ä_#7'), 'RechnungNr12/a7');
  assert.equal(belegfeld('x'.repeat(50)).length, 36);
  // the pure builder: amounts in cents never lose a cent, a quote inside a text is doubled
  const settings = { region: { country: 'DE', currency: 'EUR' }, tax: { mode: 'standard', standardSince: '2020-01-01' }, company: {}, datev: {} };
  const r = buildDatev('2026-03-01', '2026-03-31', { settings, invoices: [], now: new Date(2026, 2, 31, 9, 5, 7, 42),
    entries: [{ id: 1, folder: 'other', date: '2026-03-09', vendor: 'A "B" C', description: '', amount_cents: 5, vat_rate: 19, payment_method: 'bank', doc_number: '', files: [] },
      { id: 2, folder: 'other', date: '2026-03-01', vendor: 'Null', description: '', amount_cents: 0, vat_rate: 19, payment_method: 'bank', doc_number: '', files: [] }] });
  const rows = r.buffer.toString('latin1').trimEnd().split('\r\n');
  assert.equal(r.count, 1, 'a receipt without an amount is not a booking');
  assert.match(rows[0], /^"EXTF";700;21;"Buchungsstapel";13;20260331090507042;/);
  assert.match(rows[2], /^0,05;"H";"";;;"";1610;4900;"9";0903;"";"";;"A ""B"" C";/);
  assert.throws(() => buildDatev('2026-12-01', '2027-01-31', { settings, invoices: [], entries: [] }));
  assert.throws(() => buildDatev('2026-03-01', '2026-03-31', { settings: { ...settings, region: { country: 'AT' } }, invoices: [], entries: [] }));
});
