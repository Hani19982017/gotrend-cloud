// Bank statements as files (server/bank.js): CSV of German banks, CAMT.053 XML, MT940, a ZIP of statements;
// duplicates, invoices marked paid from the purpose, receipts linked, "receipt missing", the accountant's package,
// and what a team member may see. Run: npm test
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';

process.env.DATA_DIR ||= fs.mkdtempSync(path.join(os.tmpdir(), 'gt-bank-unit-'));
process.env.NO_JOBS = '1';
const { parseAmount, parseDate, parseCsv, parseCamt, parseMt940, readStatement } = await import('../server/bank.js');

const PORT = 3992;
const BASE = `http://localhost:${PORT}`;
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'gt-bank-'));
let proc;
const jars = {};
async function api(who, method, url, body, { form = null, raw = false } = {}) {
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
const upload = (who, content, name) => {
  const f = new FormData();
  f.append('file', new Blob([content]), name);
  return api(who, 'POST', '/api/bank/import', undefined, { form: f });
};

before(async () => {
  proc = spawn(process.execPath, ['server/index.js'], { env: { ...process.env, PORT: String(PORT), DATA_DIR: DATA, NO_JOBS: '1', API_RATE_LIMIT: '100000', AUTH_RATE_LIMIT: '500' }, stdio: 'pipe' });
  proc.stderr.on('data', (d) => process.stderr.write(d));
  for (let i = 0; i < 300; i++) {
    try { const r = await fetch(`${BASE}/api/health`); if (r.ok) return; } catch { /* wait */ }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('server did not start');
});
after(() => { proc?.kill(); fs.rmSync(DATA, { recursive: true, force: true }); });

test('amounts and dates as banks write them', () => {
  assert.equal(parseAmount('1.234,56'), 123456);
  assert.equal(parseAmount('-1.234,56'), -123456);
  assert.equal(parseAmount('1,234.56'), 123456);
  assert.equal(parseAmount('-12.5'), -1250);
  assert.equal(parseAmount('49,90 €'), 4990);
  assert.equal(parseAmount('1.234'), 123400, 'a dot with three digits after it is a thousands separator');
  assert.equal(parseAmount('12,50-'), -1250);
  assert.equal(parseAmount('abc'), null);
  assert.equal(parseDate('31.12.2026'), '2026-12-31');
  assert.equal(parseDate('01.02.26'), '2026-02-01');
  assert.equal(parseDate('2026-12-31'), '2026-12-31');
  assert.equal(parseDate('31.02.2026'), null);
});

test('CSV: Sparkasse layout (account lines above the header, Windows-1252, semicolons)', async () => {
  const text = [
    '"Umsätze Girokonto";"Zeitraum: 01.12.2026 - 31.12.2026"',
    '"Kontostand vom 31.12.2026:";"2.500,00 €"',
    '',
    '"Auftragskonto";"Buchungstag";"Valutadatum";"Buchungstext";"Verwendungszweck";"Beguenstigter/Zahlungspflichtiger";"Kontonummer/IBAN";"BIC (SWIFT-Code)";"Betrag";"Waehrung";"Info"',
    '"DE02120300000000202051";"03.12.26";"03.12.26";"GUTSCHR. UEBERW.";"Rechnung RE-2026-0001 Danke";"Müller GmbH";"DE89370400440532013000";"COBADEFFXXX";"1.190,00";"EUR";"Umsatz gebucht"',
    '"DE02120300000000202051";"05.12.26";"05.12.26";"KARTENZAHLUNG";"Baumarkt Essen";"OBI Essen";"";"";"-49,90";"EUR";"Umsatz gebucht"',
  ].join('\r\n');
  const buf = Buffer.from(text, 'latin1');
  const r = await readStatement(buf, 'sparkasse.csv');
  assert.equal(r.format, 'CSV');
  assert.equal(r.lines.length, 2);
  assert.deepEqual([r.lines[0].booking_date, r.lines[0].amount_cents, r.lines[0].counterparty, r.lines[0].iban], ['2026-12-03', 119000, 'Müller GmbH', 'DE89370400440532013000']);
  assert.equal(r.lines[1].amount_cents, -4990);
  assert.match(r.lines[0].purpose, /RE-2026-0001/);
});

test('CSV: separate debit/credit columns and commas (English export)', () => {
  const lines = parseCsv('Date,Payee,Description,Debit,Credit\n2026-12-01,Shop Ltd,"Order, 12",12.50,\n2026-12-02,Client,Payment,,100.00\n');
  assert.deepEqual(lines.map((l) => l.amount_cents), [-1250, 10000]);
  assert.equal(lines[0].purpose, 'Order, 12');
});

test('CAMT.053 and MT940', () => {
  const camt = `<?xml version="1.0" encoding="UTF-8"?>
<Document xmlns="urn:iso:std:iso:20022:tech:xsd:camt.053.001.08"><BkToCstmrStmt><Stmt><Acct><Id><IBAN>DE02120300000000202051</IBAN></Id></Acct>
<Ntry><Amt Ccy="EUR">250.00</Amt><CdtDbtInd>CRDT</CdtDbtInd><Sts><Cd>BOOK</Cd></Sts><BookgDt><Dt>2026-12-10</Dt></BookgDt><ValDt><Dt>2026-12-10</Dt></ValDt>
<NtryDtls><TxDtls><Refs><EndToEndId>E2E-1</EndToEndId></Refs><RltdPties><Dbtr><Nm>Kunde AG</Nm></Dbtr><DbtrAcct><Id><IBAN>DE89370400440532013000</IBAN></Id></DbtrAcct></RltdPties>
<RmtInf><Ustrd>RE-2026-0002</Ustrd></RmtInf></TxDtls></NtryDtls></Ntry>
<Ntry><Amt Ccy="EUR">19.99</Amt><CdtDbtInd>DBIT</CdtDbtInd><Sts><Cd>PDNG</Cd></Sts><BookgDt><Dt>2026-12-11</Dt></BookgDt></Ntry>
</Stmt></BkToCstmrStmt></Document>`;
  const c = parseCamt(camt);
  assert.equal(c.length, 1, 'pending lines are left out');
  assert.deepEqual([c[0].amount_cents, c[0].counterparty, c[0].purpose, c[0].reference, c[0].account_iban], [25000, 'Kunde AG', 'RE-2026-0002', 'E2E-1', 'DE02120300000000202051']);
  assert.throws(() => parseCamt('<?xml version="1.0"?><!DOCTYPE x [<!ENTITY a "b">]><Document/>'));

  const mt = [':20:STARTUMSE', ':25:12030000/0000202051', ':28C:00001/001', ':60F:C261201EUR1000,00',
    ':61:2612151215DR42,50NMSCNONREF', ':86:105?00SEPA-LASTSCHRIFT?20EREF+ABC123?21SVWZ+Strom Dezember?32Stadtwerke Essen?31DE11111111111111111111',
    ':62F:C261215EUR957,50', '-'].join('\r\n');
  const m = parseMt940(mt);
  assert.equal(m.length, 1);
  assert.deepEqual([m[0].booking_date, m[0].amount_cents, m[0].counterparty, m[0].iban], ['2026-12-15', -4250, 'Stadtwerke Essen', 'DE11111111111111111111']);
  assert.match(m[0].purpose, /Strom Dezember/);
});

test('a PDF statement is refused with a hint, rubbish is refused', async () => {
  await assert.rejects(readStatement(Buffer.from('%PDF-1.4 x'), 'k.pdf'), /PDF/);
  await assert.rejects(readStatement(Buffer.from('hello world'), 'x.txt'));
});

// ── through the API ──
const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Berlin' }).format(new Date());
const ym = today.slice(0, 7);
const de = (d) => d.split('-').reverse().join('.');
let invoice;
let other;

test('upload: invoice with its number in the purpose is paid, a receipt is linked, the rest is "missing"', async () => {
  let r = await api('A', 'POST', '/api/auth/signup', { company: 'Bank Test GmbH', name: 'Bea', email: 'bea@bank.test', password: 'geheim123', acceptTerms: true, business: true, taxMode: 'standard', country: 'DE' });
  assert.equal(r.status, 200);
  const c = await api('A', 'POST', '/api/clients', { company: 'Müller GmbH', street: 'Weg 1', zip: '45879', city: 'Gelsenkirchen' });
  const issue = async (price) => {
    const d = await api('A', 'POST', '/api/invoices', { client_id: c.data.id, items: [{ description: 'Arbeit', qty: 1, price, tax_rate: 19 }] });
    return (await api('A', 'POST', `/api/invoices/${d.data.id}/issue`)).data;
  };
  invoice = await issue(1000); // 1.190,00
  other = await issue(500); // 595,00
  r = await api('A', 'POST', '/api/entries', { folder: 'purchase', date: today, vendor: 'OBI Essen', amount: '49.90', vat_rate: 19 });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const receiptId = r.data.entry.id;

  const csv = [
    'Buchungstag;Valutadatum;Beguenstigter/Zahlungspflichtiger;Verwendungszweck;IBAN;Betrag;Waehrung',
    `${de(today)};${de(today)};Müller GmbH;Rechnung ${invoice.number};DE89370400440532013000;1.190,00;EUR`,
    `${de(today)};${de(today)};OBI Essen;Kartenzahlung;;-49,90;EUR`,
    `${de(today)};${de(today)};Tankstelle;Tanken;;-60,00;EUR`,
    `${de(today)};${de(today)};Müller GmbH;Danke;DE89370400440532013000;595,00;EUR`,
    '',
  ].join('\n');
  r = await upload('A', csv, 'umsaetze.csv');
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.added, 4);
  assert.deepEqual(r.data.invoicesPaid, [invoice.number]);
  assert.equal(r.data.receiptsLinked, 1);

  r = await api('A', 'GET', `/api/invoices/${invoice.id}`);
  assert.equal(r.data.status, 'paid');
  assert.equal(r.data.paid_date, today);

  r = await api('A', 'GET', `/api/bank?month=${ym}`);
  const byParty = Object.fromEntries(r.data.transactions.map((t) => [`${t.counterparty}${t.amount_cents}`, t]));
  assert.equal(byParty['Müller GmbH119000'].status, 'invoice');
  assert.equal(byParty['OBI Essen-4990'].status, 'receipt');
  assert.equal(byParty['OBI Essen-4990'].entry.id, receiptId);
  assert.equal(byParty['Tankstelle-6000'].status, 'missing');
  const open = byParty['Müller GmbH59500'];
  assert.equal(open.status, 'open', 'no number in the purpose: suggested, not marked by itself');
  assert.equal(open.suggestion.number, other.number);
  assert.equal(r.data.totals.missing, 1);

  // the same file again: nothing twice
  r = await upload('A', csv, 'umsaetze.csv');
  assert.equal(r.data.added, 0);
  assert.equal(r.data.duplicates, 4);

  // the suggestion confirmed by hand; the fuel marked as "no receipt needed"
  r = await api('A', 'POST', `/api/bank/${open.id}/link`, { invoice_id: other.id });
  assert.equal(r.status, 200);
  r = await api('A', 'GET', `/api/invoices/${other.id}`);
  assert.equal(r.data.status, 'paid');
  r = await api('A', 'POST', `/api/bank/${byParty['Tankstelle-6000'].id}/link`, { ignore: true, note: 'privat' });
  assert.equal(r.status, 200);
  r = await api('A', 'POST', `/api/bank/${byParty['Tankstelle-6000'].id}/link`, { invoice_id: other.id });
  assert.equal(r.status, 400, 'outgoing money is never an invoice payment');

  // the month: bank statement counts as there
  r = await api('A', 'GET', `/api/months/${ym}`);
  assert.equal(r.data.checks.bankStatement, true);
  assert.equal(r.data.checks.bank.lines, 4);
  assert.equal(r.data.checks.bank.missing, 0);
});

test('ZIP of CAMT files, and the accountant package carries the bank lines', async () => {
  const xml = (amt, d, name) => `<?xml version="1.0"?><Document xmlns="urn:iso:std:iso:20022:tech:xsd:camt.053.001.02"><BkToCstmrStmt><Stmt><Acct><Id><IBAN>DE02120300000000202051</IBAN></Id></Acct><Ntry><Amt Ccy="EUR">${amt}</Amt><CdtDbtInd>DBIT</CdtDbtInd><BookgDt><Dt>${d}</Dt></BookgDt><NtryDtls><TxDtls><RltdPties><Cdtr><Nm>${name}</Nm></Cdtr></RltdPties><RmtInf><Ustrd>Abo</Ustrd></RmtInf></TxDtls></NtryDtls></Ntry></Stmt></BkToCstmrStmt></Document>`;
  const zip = makeZip([['a.xml', xml('9.99', today, 'Netflix')], ['b.xml', xml('15.00', today, 'Spotify')], ['readme.pdf', 'x']]);
  let r = await upload('A', zip, 'camt.zip');
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.added, 2);
  r = await api('A', 'GET', `/api/months/${ym}/export`, undefined, { raw: true });
  assert.equal(r.status, 200);
  const buf = Buffer.from(await r.arrayBuffer());
  assert.ok(buf.includes(Buffer.from(`05_Kontoauszug/Kontoumsaetze_${ym}.csv`)), 'the bank lines are in the package');
});

test('a member without the figures area sees no bank lines; a wrong statement can be taken back', async () => {
  let r = await api('A', 'POST', '/api/auth/users', { name: 'Tom', email: 'tom@bank.test', password: 'geheim123', permissions: ['receipts'] });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  r = await api('T', 'POST', '/api/auth/login', { email: 'tom@bank.test', password: 'geheim123' });
  r = await api('T', 'GET', `/api/bank?month=${ym}`);
  assert.equal(r.status, 403);
  r = await upload('T', 'Buchungstag;Betrag\n01.12.2026;1,00\n', 'x.csv');
  assert.equal(r.status, 403);

  r = await upload('A', `Buchungstag;Name;Betrag\n${de(today)};Falsch;-1,00\n`, 'falsch.csv');
  assert.equal(r.data.added, 1);
  r = await api('A', 'DELETE', `/api/bank/statement/${r.data.entryId}`);
  assert.equal(r.status, 200);
  assert.equal(r.data.removed, 1);
  r = await api('A', 'GET', `/api/bank?month=${ym}`);
  assert.ok(!r.data.transactions.some((t) => t.counterparty === 'Falsch'));
});

/** A minimal ZIP (deflate) for the test. */
function makeZip(files) {
  const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc32 = (b) => { let c = 0xffffffff; for (const x of b) c = crcTable[(c ^ x) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const locals = []; const centrals = []; let offset = 0;
  for (const [name, content] of files) {
    const data = Buffer.from(content); const comp = zlib.deflateRawSync(data); const n = Buffer.from(name);
    const h = Buffer.alloc(30); h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(20, 4); h.writeUInt16LE(8, 8); h.writeUInt32LE(crc32(data), 14); h.writeUInt32LE(comp.length, 18); h.writeUInt32LE(data.length, 22); h.writeUInt16LE(n.length, 26);
    locals.push(h, n, comp);
    const c = Buffer.alloc(46); c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt16LE(8, 10); c.writeUInt32LE(crc32(data), 16); c.writeUInt32LE(comp.length, 20); c.writeUInt32LE(data.length, 24); c.writeUInt16LE(n.length, 28); c.writeUInt32LE(offset, 42);
    centrals.push(c, n);
    offset += 30 + n.length + comp.length;
  }
  const cd = Buffer.concat(centrals);
  const end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10); end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}
