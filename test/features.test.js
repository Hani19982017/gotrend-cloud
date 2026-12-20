// Feature tests (November 2026): upgrade of an old database, loans, VAT, reports, notes for the accountant,
// monthly documents, restoring a backup and the company mailbox. Run: npm test
// The mailbox part needs the fake mail servers (dev only): npm install --no-save imapkit@5.2.0 smtp-server@3.21.3
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import JSZip from 'jszip';

const PORT = 3998;
const BASE = `http://localhost:${PORT}`;
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'gt-feat-'));
const IMAP_PORT = 21143;
const SMTP_PORT = 21025;
const MAIL_USER = 'info@go-trend.test';
const MAIL_PASS = 'app-pass-7f3k';
let proc;
let cookie = '';
let imap;
let smtp;
const received = [];

async function api(method, url, body, { raw = false, form = null, headers = {}, bytes = null } = {}) {
  const h = { 'x-gt': '1', cookie, ...headers };
  let payload;
  if (form) payload = form;
  else if (bytes) { h['content-type'] = 'application/octet-stream'; payload = bytes; }
  else if (body !== undefined) { h['content-type'] = 'application/json'; payload = JSON.stringify(body); }
  const res = await fetch(BASE + url, { method, headers: h, body: payload });
  const sc = res.headers.get('set-cookie');
  if (sc) cookie = sc.split(';')[0];
  if (raw) return res;
  const data = res.headers.get('content-type')?.includes('json') ? await res.json() : await res.text();
  return { status: res.status, data };
}

async function entry(fields, files = []) {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.append(k, String(v));
  for (const f of files) fd.append('files', new Blob([f.data], { type: f.type }), f.name);
  const r = await api('POST', '/api/entries', undefined, { form: fd });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  return r.data.entry;
}

const zipOf = async (res) => JSZip.loadAsync(Buffer.from(await res.arrayBuffer()));
const fileNames = (zip) => Object.keys(zip.files).filter((n) => !zip.files[n].dir).sort();
const firstOfThisMonth = () => new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Berlin' }).slice(0, 8) + '01';

const JPEG = Buffer.from('/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=', 'base64');
const PDF = Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj 2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj 3 0 obj<</Type/Page/MediaBox[0 0 3 3]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF');

/** A database as the app wrote it before the update (no loans, no VAT rate, no due date on entries). */
function createOldDatabase() {
  fs.mkdirSync(path.join(DATA, 'files'), { recursive: true });
  const d = new Database(path.join(DATA, 'gotrend.db'));
  d.pragma('journal_mode = WAL');
  d.exec(`
CREATE TABLE subscriptions (
  id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, vendor TEXT NOT NULL DEFAULT '', amount_cents INTEGER NOT NULL DEFAULT 0,
  payment_method TEXT NOT NULL DEFAULT 'card', folder TEXT NOT NULL DEFAULT 'subscription', interval TEXT NOT NULL DEFAULT 'monthly',
  start_ym TEXT NOT NULL, end_ym TEXT, active INTEGER NOT NULL DEFAULT 1, notes TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE entries (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  folder TEXT NOT NULL CHECK (folder IN ('purchase','subscription','other','income','bank')),
  date TEXT NOT NULL, vendor TEXT NOT NULL DEFAULT '', description TEXT NOT NULL DEFAULT '', amount_cents INTEGER NOT NULL DEFAULT 0,
  payment_method TEXT NOT NULL DEFAULT 'card', notes TEXT NOT NULL DEFAULT '',
  subscription_id INTEGER REFERENCES subscriptions(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now')), deleted_at TEXT
);
CREATE INDEX idx_entries_date ON entries(date);
CREATE TABLE files (
  id INTEGER PRIMARY KEY AUTOINCREMENT, entry_id INTEGER NOT NULL REFERENCES entries(id) ON DELETE CASCADE,
  original_name TEXT NOT NULL, stored_name TEXT NOT NULL, mime TEXT NOT NULL, size INTEGER NOT NULL, sha256 TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE months (ym TEXT PRIMARY KEY, done_at TEXT, exported_at TEXT, note TEXT NOT NULL DEFAULT '');`);
  d.prepare("INSERT INTO subscriptions (name, vendor, amount_cents, start_ym) VALUES ('Canva', 'Canva', 1199, '2026-01')").run();
  d.prepare(`INSERT INTO entries (folder, date, vendor, description, amount_cents, payment_method, notes, subscription_id)
    VALUES ('purchase', '2026-09-03', 'Saturn', 'Kamera', 59900, 'card', 'für Kundenshooting', NULL),
           ('subscription', '2026-09-01', 'Canva', 'Canva Pro', 1199, 'card', '', 1)`).run();
  const sha = crypto.createHash('sha256').update(JPEG).digest('hex');
  d.prepare("INSERT INTO files (entry_id, original_name, stored_name, mime, size, sha256) VALUES (1, 'kamera.jpg', 'old-file-1.jpg', 'image/jpeg', ?, ?)").run(JPEG.length, sha);
  fs.writeFileSync(path.join(DATA, 'files', 'old-file-1.jpg'), JPEG);
  d.close();
}

const mailLibs = await Promise.all([import('imapkit'), import('smtp-server')]).catch(() => null);

before(async () => {
  createOldDatabase();
  proc = spawn(process.execPath, ['server/index.js'], { env: { ...process.env, PORT: String(PORT), DATA_DIR: DATA, LEGACY_IMPORT_EMAIL: 'hani@go-trend.test', LEGACY_IMPORT_COMPANY: 'Go Trend Marketing Agency', LEGACY_IMPORT_NAME: 'Hani', MAIL_ALLOW_PRIVATE: '1', NO_JOBS: '1', API_RATE_LIMIT: '100000' }, stdio: 'pipe' });
  proc.stderr.on('data', (d) => process.stderr.write(d));
  if (mailLibs) {
    const [{ default: imapkit }, { SMTPServer }] = mailLibs;
    const crlf = (s) => s.replace(/\r?\n/g, '\r\n');
    imap = imapkit({
      plugins: ['ID', 'IDLE', 'MOVE', 'SPECIAL-USE', 'UIDPLUS', 'ENABLE', 'LITERALPLUS', 'UNSELECT', 'NAMESPACE'],
      users: { [MAIL_USER]: { password: MAIL_PASS } },
      storage: {
        INBOX: {
          messages: [{
            raw: crlf(`From: "Lena Wolf" <lena@kunde.test>\nTo: ${MAIL_USER}\nSubject: Anfrage Kampagne\nMessage-ID: <q1@kunde.test>\nContent-Type: text/html; charset=utf-8\n\n<p>Hallo <b>Go Trend</b></p><img src="https://tracker.test/p.gif"><script>alert(1)</script><a href="https://x.test" onclick="evil()">Link</a>\n`),
            flags: [], internaldate: '16-Nov-2026 10:00:00 +0100',
          }],
        },
        '': { separator: '/', folders: { Sent: { 'special-use': '\\Sent' }, Trash: { 'special-use': '\\Trash' } } },
      },
    });
    await new Promise((r) => imap.listen(IMAP_PORT, '127.0.0.1', r));
    smtp = new SMTPServer({
      secure: false,
      disabledCommands: ['STARTTLS'],
      onAuth(a, _s, cb) { if (a.username === MAIL_USER && a.password === MAIL_PASS) cb(null, { user: MAIL_USER }); else cb(new Error('Invalid username or password')); },
      onData(stream, s, cb) {
        const c = [];
        stream.on('data', (d) => c.push(d));
        stream.on('end', () => { received.push({ to: s.envelope.rcptTo.map((x) => x.address), raw: Buffer.concat(c).toString('utf8') }); cb(); });
      },
    });
    await new Promise((r) => smtp.listen(SMTP_PORT, '127.0.0.1', r));
  }
  for (let i = 0; i < 300; i++) {
    try { const r = await fetch(`${BASE}/api/health`); if (r.ok) return; } catch { /* wait */ }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('server did not start');
});

after(async () => {
  proc.kill();
  if (imap) await new Promise((r) => imap.close(() => r()));
  if (smtp) await new Promise((r) => smtp.close(() => r()));
  fs.rmSync(DATA, { recursive: true, force: true });
});

const T1 = path.join(DATA, 'tenants', '1');

test('old single-company data becomes the company of LEGACY_IMPORT_EMAIL and is upgraded: entries and receipts stay, a safety copy is kept', async () => {
  // nobody can claim it by signing up with the address: the server created that account itself at start
  let r = await api('POST', '/api/auth/signup', { company: 'Fremd', name: 'Fremd', email: 'hani@go-trend.test', password: 'geheim123', acceptTerms: true, business: true });
  assert.equal(r.status, 400);
  r = await api('POST', '/api/auth/login', { email: 'hani@go-trend.test', password: 'geheim123' });
  assert.equal(r.status, 401, 'no password is known until the owner sets one');
  // the owner sets the password through the e-mail link ("forgot password"; the token is put in directly here)
  const token = crypto.randomBytes(16).toString('hex');
  const p = new Database(path.join(DATA, 'platform.db'));
  p.prepare("INSERT INTO password_resets (token_hash, user_id, expires_at) VALUES (?, (SELECT id FROM users WHERE email = 'hani@go-trend.test'), ?)")
    .run(crypto.createHash('sha256').update(token).digest('hex'), new Date(Date.now() + 3600_000).toISOString());
  p.close();
  r = await api('POST', '/api/auth/reset', { token, password: 'geheim123' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  r = await api('GET', '/api/entries?ym=2026-09');
  assert.equal(r.data.length, 2);
  const cam = r.data.find((e) => e.vendor === 'Saturn');
  assert.equal(cam.amount_cents, 59900);
  assert.equal(cam.notes, 'für Kundenshooting');
  assert.equal(cam.files[0].original_name, 'kamera.jpg');
  assert.equal(r.data.find((e) => e.vendor === 'Canva').subscription_id, 1);
  const file = await api('GET', `/api/files/${cam.files[0].id}`, undefined, { raw: true });
  assert.equal(file.status, 200);
  assert.deepEqual(Buffer.from(await file.arrayBuffer()), JPEG);
  assert.ok(fs.readdirSync(path.join(T1, 'backups')).some((f) => f.startsWith('sicherheit_vor_update_')), 'safety copy before the upgrade');

  const d = new Database(path.join(T1, 'gotrend.db'), { readonly: true });
  try {
    const sql = d.prepare("SELECT sql FROM sqlite_master WHERE name = 'entries'").get().sql;
    assert.ok(sql.includes("'loan'"));
    const cols = d.prepare('PRAGMA table_info(entries)').all().map((c) => c.name);
    for (const c of ['vat_rate', 'due_date', 'loan_kind', 'related_id']) assert.ok(cols.includes(c), c);
    assert.deepEqual(d.pragma('foreign_key_check'), []);
    const fileSql = d.prepare("SELECT sql FROM sqlite_master WHERE name = 'files'").get().sql;
    assert.match(fileSql, /REFERENCES entries\(id\) ON DELETE CASCADE/);
  } finally {
    d.close();
  }
});

let loanId;
test('loans are financing: listed with due date, never income or expense', async () => {
  const loan = await entry({ folder: 'loan', loan_kind: 'received', date: '2026-09-10', vendor: 'Bruder', amount: '2.000,00', due_date: '2027-06-30', notes: 'Rückzahlung in 3 Raten', payment_method: 'bank', vat_rate: 19 },
    [{ data: PDF, type: 'application/pdf', name: 'Darlehensvertrag.pdf' }]);
  loanId = loan.id;
  assert.equal(loan.folder, 'loan');
  assert.equal(loan.loan_kind, 'received');
  assert.equal(loan.due_date, '2027-06-30');
  assert.equal(loan.vat_rate, null, 'no VAT on loans');
  const back = await entry({ folder: 'loan', loan_kind: 'repaid', date: '2026-09-25', vendor: 'Bruder', amount: '500', related_id: loanId, due_date: '2030-01-01' });
  assert.equal(back.related_id, loanId);
  assert.equal(back.due_date, null, 'repayments have no due date');

  let r = await api('GET', '/api/months/2026-09');
  assert.equal(r.data.totals.income_cents, 0);
  assert.equal(r.data.totals.expenses_cents, 59900 + 1199);
  assert.equal(r.data.totals.profit_cents, -(59900 + 1199));
  assert.equal(r.data.totals.loan_received_cents, 200000);
  assert.equal(r.data.totals.loan_repaid_cents, 50000);
  assert.equal(r.data.entries.loan.length, 2);
  assert.equal(r.data.checks.missingFiles, 1, 'only the Canva receipt is missing — loans never count as missing');
  assert.equal(r.data.loans.length, 1);
  assert.equal(r.data.loans[0].remaining_cents, 150000);

  r = await api('GET', '/api/loans');
  assert.equal(r.data.length, 1);
  assert.deepEqual({ lender: r.data[0].lender, remaining: r.data[0].remaining_cents, due: r.data[0].due_date, last: r.data[0].last_repayment },
    { lender: 'Bruder', remaining: 150000, due: '2027-06-30', last: '2026-09-25' });

  // A repayment can only point to a received loan
  const wrong = await entry({ folder: 'loan', loan_kind: 'repaid', date: '2026-09-26', vendor: 'X', amount: '1', related_id: back.id });
  assert.equal(wrong.related_id, null);
  await api('DELETE', `/api/entries/${wrong.id}`);
});

let clientId;
let invId;
test('VAT: Kleinunternehmer cannot deduct; from the start date VAT is charged and deducted', async () => {
  await entry({ folder: 'purchase', date: '2026-09-12', vendor: 'Adobe', amount: '119,00', vat_rate: 19, payment_method: 'card' });
  let r = await api('GET', '/api/reports?year=2026&month=9');
  assert.equal(r.status, 200);
  assert.equal(r.data.taxMode, 'kleinunternehmer');
  assert.equal(r.data.totals.vat_in_cents, 0);
  assert.equal(r.data.totals.vat_in_not_deductible_cents, 1900);
  assert.equal(r.data.totals.vat_payable_cents, 0);
  assert.equal(r.data.totals.expenses_net_cents, 59900 + 1199 + 11900, 'Kleinunternehmer: gross is the cost');
  assert.equal(r.data.series.length, 12);
  assert.equal(r.data.kleinunternehmer.status, 'ok');

  // Company VAT ID / tax number
  r = await api('PUT', '/api/settings', { company: { vatId: 'DE12345' } });
  assert.equal(r.status, 400);
  r = await api('PUT', '/api/settings', { company: { vatId: 'de 123 456 789', taxNumber: '319/5123/4567' } });
  assert.equal(r.status, 200);
  assert.equal(r.data.company.vatId, 'DE123456789');
  assert.equal(r.data.company.taxNumber, '319/5123/4567');

  // Switching to VAT always keeps a start date (default: 1st of this month), so old receipts never become deductible
  r = await api('PUT', '/api/settings', { tax: { mode: 'standard' } });
  assert.equal(r.data.tax.standardSince, firstOfThisMonth());
  r = await api('PUT', '/api/settings', { tax: { standardSince: '' } });
  assert.equal(r.data.tax.standardSince, firstOfThisMonth());
  r = await api('PUT', '/api/settings', { tax: { mode: 'standard', standardSince: '2026-10-01' } });
  assert.equal(r.data.tax.standardSince, '2026-10-01');

  r = await api('POST', '/api/clients', { company: 'Wolf Media GmbH', contact: 'Lena Wolf', email: 'lena@kunde.test', street: 'Hauptstr. 1', zip: '10115', city: 'Berlin', payment_days: 14 });
  clientId = r.data.id;
  r = await api('POST', '/api/invoices', { kind: 'invoice', client_id: clientId, issue_date: '2026-10-05', internal_note: 'Kunde zahlt in 2 Raten', items: [{ description: 'Kampagne', qty: 1, price: 1000, tax_rate: 19 }] });
  invId = r.data.id;
  r = await api('POST', `/api/invoices/${invId}/issue`);
  assert.equal(r.data.total_cents, 119000);
  await entry({ folder: 'purchase', date: '2026-10-07', vendor: 'Apple', amount: '238,00', vat_rate: 19, notes: 'Laptop für Mitarbeiter' },
    [{ data: JPEG, type: 'image/jpeg', name: 'laptop.jpg' }]);

  r = await api('GET', '/api/reports?year=2026&month=10');
  const t = r.data.totals;
  assert.deepEqual({ out: t.vat_out_cents, in: t.vat_in_cents, pay: t.vat_payable_cents }, { out: 19000, in: 3800, pay: 15200 });
  assert.deepEqual({ inc: t.income_net_cents, exp: t.expenses_net_cents, profit: t.profit_cents }, { inc: 100000, exp: 20000, profit: 80000 });
  assert.deepEqual(r.data.vat.out, [{ rate: 19, base_cents: 100000, tax_cents: 19000 }]);
  assert.deepEqual(r.data.vat.in, [{ rate: 19, base_cents: 20000, tax_cents: 3800 }]);
  assert.equal(r.data.standardSince, '2026-10-01');
  assert.equal(r.data.compare.find((c) => c.key === 'prev').expenses_cents, 59900 + 1199 + 11900);

  r = await api('GET', '/api/reports?year=2026&month=9');
  assert.equal(r.data.totals.vat_in_cents, 0, 'September is before the start date');
  assert.equal(r.data.totals.vat_in_not_deductible_cents, 1900);

  r = await api('GET', '/api/reports?year=2026');
  assert.equal(r.data.month, null);
  assert.equal(r.data.series[9].income_cents, 119000);
  assert.equal(r.data.totals.income_cents, 119000);
  assert.equal(r.data.loans.open_cents, 150000);
  assert.equal(r.data.clients[0].name, 'Wolf Media GmbH');

  for (const q of ['year=2026&month=10', 'year=2026']) {
    const pdf = await api('GET', `/api/reports/pdf?${q}`, undefined, { raw: true });
    assert.equal(pdf.status, 200);
    assert.match(pdf.headers.get('content-type'), /pdf/);
    assert.equal(Buffer.from(await pdf.arrayBuffer()).subarray(0, 4).toString(), '%PDF');
  }
  r = await api('GET', '/api/reports?year=1999');
  assert.equal(r.status, 400);
});

test('notes for the accountant appear in the monthly export (CSV + summary), loans in their own folder', async () => {
  const note = 'Darlehen 2.000 € von meinem Bruder, Rückzahlung bis 30.06.2027';
  let r = await api('PUT', '/api/months/2026-10/note', { note });
  assert.equal(r.status, 200);
  r = await api('GET', '/api/months/2026-10');
  assert.equal(r.data.note, note);

  let res = await api('GET', '/api/months/2026-10/export', undefined, { raw: true });
  assert.equal(res.status, 200);
  let zip = await zipOf(res);
  let root = 'NIVO_Buchhaltung_2026-10/';
  const csv = await zip.file(`${root}00_Buchungsliste_2026-10.csv`).async('string');
  const header = csv.split(/\r?\n/)[0];
  for (const col of ['Netto', 'USt-Satz', 'USt', 'Notiz für die Steuerberatung']) assert.ok(header.includes(col), col);
  for (const text of ['Laptop für Mitarbeiter', 'Kunde zahlt in 2 Raten', 'Hinweis zum Monat', note]) assert.ok(csv.includes(text), text);
  assert.ok(fileNames(zip).includes(`${root}00_Monatsuebersicht_2026-10.pdf`));

  res = await api('GET', '/api/months/2026-09/export', undefined, { raw: true });
  zip = await zipOf(res);
  root = 'NIVO_Buchhaltung_2026-09/';
  assert.ok(fileNames(zip).some((n) => n.startsWith(`${root}06_Darlehen/2026-09-10_Bruder_2.000,00EUR`)), fileNames(zip).join('\n'));
  const csv9 = await zip.file(`${root}00_Buchungsliste_2026-09.csv`).async('string');
  assert.ok(csv9.includes('Rückzahlung in 3 Raten'));
  assert.ok(csv9.includes('Bruder'));
});

test('monthly documents: only the uploaded receipts and invoice PDFs, no lists', async () => {
  let res = await api('GET', '/api/months/2026-10/documents', undefined, { raw: true });
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-disposition'), /NIVO_Belege_2026-10\.zip/);
  let names = fileNames(await zipOf(res));
  assert.ok(names.some((n) => n.startsWith('NIVO_Belege_2026-10/01_Ausgangsrechnungen/RE-2026-0001')), names.join('\n'));
  assert.ok(names.some((n) => n.startsWith('NIVO_Belege_2026-10/02_Einkaeufe/2026-10-07_Apple')), names.join('\n'));
  assert.ok(!names.some((n) => /\.csv$|Monatsuebersicht/.test(n)));

  res = await api('GET', '/api/months/2026-10/documents?invoices=0', undefined, { raw: true });
  names = fileNames(await zipOf(res));
  assert.ok(!names.some((n) => n.includes('Ausgangsrechnungen')));
  assert.equal(names.length, 1);

  res = await api('GET', '/api/months/2026-03/documents', undefined, { raw: true });
  names = fileNames(await zipOf(res));
  assert.deepEqual(names, ['NIVO_Belege_2026-03/LEER.txt']);
});

test('backup → changes → restore: the old state comes back, login and new password stay', async () => {
  const backup = Buffer.from(await (await api('GET', '/api/backup', undefined, { raw: true })).arrayBuffer());
  const before = (await api('GET', '/api/entries?ym=2026-10')).data;
  const camFileId = (await api('GET', '/api/entries?ym=2026-09')).data.find((e) => e.vendor === 'Saturn').files[0].id;

  await entry({ folder: 'other', date: '2026-10-20', vendor: 'Nach Sicherung', amount: '10' });
  await api('PUT', '/api/months/2026-10/note', { note: 'geändert' });
  let r = await api('POST', '/api/auth/password', { current: 'geheim123', password: 'neues-geheim-1' });
  assert.equal(r.status, 200);

  // Pieces must arrive in order
  const bad = crypto.randomUUID();
  r = await api('POST', `/api/backup/restore/upload?id=${bad}&part=1`, undefined, { bytes: backup.subarray(0, 10) });
  assert.equal(r.status, 400);
  // Not a backup at all
  const junk = crypto.randomUUID();
  await api('POST', `/api/backup/restore/upload?id=${junk}&part=0`, undefined, { bytes: Buffer.from('kein zip') });
  r = await api('POST', '/api/backup/restore/inspect', { id: junk });
  assert.equal(r.status, 400);

  const id = crypto.randomUUID();
  const half = Math.floor(backup.length / 2);
  r = await api('POST', `/api/backup/restore/upload?id=${id}&part=0`, undefined, { bytes: backup.subarray(0, half) });
  assert.equal(r.status, 200);
  r = await api('POST', `/api/backup/restore/upload?id=${id}&part=1`, undefined, { bytes: backup.subarray(half) });
  assert.equal(r.data.size, backup.length);
  r = await api('POST', '/api/backup/restore/inspect', { id });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const totalBefore = (await api('GET', '/api/entries?ym=2026-09')).data.length + before.length;
  assert.equal(r.data.backup.missingFiles, 0);
  assert.equal(r.data.backup.invoices, 1);
  assert.equal(r.data.current.entries, r.data.backup.entries + 1);
  assert.equal(r.data.backup.entries, totalBefore);

  r = await api('POST', '/api/backup/restore/apply', { id });
  assert.equal(r.status, 400, 'needs the confirmation');
  r = await api('POST', '/api/backup/restore/apply', { id, confirm: 'restore' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.match(r.data.safety, /^sicherheit_vor_wiederherstellung_/);
  assert.ok(fs.existsSync(path.join(T1, 'backups', r.data.safety)));

  r = await api('GET', '/api/entries?ym=2026-10');
  assert.equal(r.status, 200, 'still logged in');
  assert.deepEqual(r.data.map((e) => e.vendor).sort(), before.map((e) => e.vendor).sort());
  assert.equal((await api('GET', '/api/months/2026-10')).data.note, 'Darlehen 2.000 € von meinem Bruder, Rückzahlung bis 30.06.2027');
  const file = await api('GET', `/api/files/${camFileId}`, undefined, { raw: true });
  assert.equal(file.status, 200);
  const audit = (await api('GET', '/api/audit')).data.map((a) => a.action);
  assert.ok(audit.includes('backup_restore'));

  await api('POST', '/api/auth/logout');
  cookie = '';
  r = await api('POST', '/api/auth/login', { email: 'hani@go-trend.test', password: 'geheim123' });
  assert.equal(r.status, 401, 'the password from the backup does not come back');
  r = await api('POST', '/api/auth/login', { email: 'hani@go-trend.test', password: 'neues-geheim-1' });
  assert.equal(r.status, 200);
});

test('invoice e-mail text comes from the editable template', async () => {
  let r = await api('GET', `/api/invoices/${invId}/email`);
  assert.equal(r.data.to, 'lena@kunde.test');
  assert.match(r.data.subject, /^Rechnung RE-2026-0001 – /);
  assert.ok(r.data.text.startsWith('Guten Tag Lena Wolf,'), r.data.text);
  assert.ok(r.data.text.replace(/\u00a0/g, ' ').includes('1.190,00 €'));
  assert.ok(r.data.text.includes('19.10.2026'), 'due date = 14 days');
  assert.equal(r.data.configured, false);
  r = await api('PUT', '/api/settings', { email: { invoiceSubjectDe: 'Ihre Rechnung {number}', invoiceBodyDe: '{greeting}\n\nRechnung {number} über {total}.\n\n{sender}' } });
  assert.equal(r.status, 200);
  r = await api('GET', `/api/invoices/${invId}/email`);
  assert.equal(r.data.subject, 'Ihre Rechnung RE-2026-0001');
  assert.equal(r.data.text.replace(/\u00a0/g, ' ').split('\n')[2], 'Rechnung RE-2026-0001 über 1.190,00 €.');
  r = await api('PUT', '/api/settings', { email: { invoiceSubjectDe: '', invoiceBodyDe: '' } });
  assert.match(r.data.email.invoiceSubjectDe, /^Rechnung \{number\}/, 'empty = default text again');
  r = await api('POST', `/api/invoices/${invId}/email`, { to: 'lena@kunde.test', subject: 'x', text: 'y' });
  assert.equal(r.status, 409, 'mailbox not connected yet');
});

test('company mailbox: connect, read safely, send the invoice with PDF, copy in Sent, trash', { skip: !mailLibs && 'imapkit / smtp-server not installed' }, async () => {
  const base = { user: MAIL_USER, imapHost: '127.0.0.1', imapPort: IMAP_PORT, smtpHost: '127.0.0.1', smtpPort: SMTP_PORT, fromName: 'Go Trend', signature: 'Go Trend Marketing\nwww.go-trend.test' };
  let r = await api('PUT', '/api/mail/settings', { ...base, password: 'falsch' });
  assert.equal(r.status, 200);
  assert.deepEqual({ ok: r.data.test.ok, code: r.data.test.code }, { ok: false, code: 'auth' });
  r = await api('PUT', '/api/mail/settings', { ...base, password: MAIL_PASS });
  assert.equal(r.data.test.ok, true, JSON.stringify(r.data.test));
  r = await api('PUT', '/api/mail/settings', { ...base, password: '' });
  assert.equal(r.data.test.ok, true, 'empty password keeps the saved one');
  r = await api('GET', '/api/mail/settings');
  assert.equal(r.data.configured, true);
  assert.equal(r.data.hasPassword, true);
  assert.ok(!JSON.stringify(r.data).includes(MAIL_PASS));
  const d = new Database(path.join(T1, 'gotrend.db'), { readonly: true });
  const stored = d.prepare("SELECT value FROM settings WHERE key = 'mail'").get().value;
  d.close();
  assert.ok(!stored.includes(MAIL_PASS), 'password is stored encrypted');
  assert.ok(!JSON.stringify((await api('GET', '/api/audit')).data).includes(MAIL_PASS), 'never in the log');
  assert.equal((await api('GET', '/api/mail/unread')).data.count, 1);

  r = await api('GET', '/api/mail/messages?folder=INBOX');
  assert.equal(r.data.items.length, 1);
  const uid = r.data.items[0].uid;
  r = await api('GET', `/api/mail/message?folder=INBOX&uid=${uid}`);
  assert.ok(r.data.html.includes('<b>Go Trend</b>'));
  assert.doesNotMatch(r.data.html, /<script|onclick|tracker\.test/);
  assert.equal(r.data.blockedImages, 1);

  r = await api('GET', `/api/invoices/${invId}/email`);
  const send = await api('POST', `/api/invoices/${invId}/email`, { to: r.data.to, cc: '', subject: r.data.subject, text: r.data.text });
  assert.equal(send.status, 200, JSON.stringify(send.data));
  assert.equal(send.data.savedToSent, true);
  const mail = received.at(-1);
  assert.deepEqual(mail.to, ['lena@kunde.test']);
  assert.match(mail.raw, /Content-Type: application\/pdf/);
  assert.match(mail.raw, /RE-2026-0001/);
  assert.match(mail.raw, /Go Trend Marketing/, 'signature');
  assert.equal((await api('GET', `/api/invoices/${invId}/email`)).data.history.length, 1);

  r = await api('GET', `/api/mail/draft?mode=reply&folder=INBOX&uid=${uid}`);
  assert.equal(r.data.to, 'lena@kunde.test');
  assert.equal(r.data.subject, 'Re: Anfrage Kampagne');
  const fd = new FormData();
  for (const [k, v] of Object.entries({ to: r.data.to, subject: r.data.subject, text: `Danke!${r.data.text}`, replyFolder: 'INBOX', replyUid: String(uid) })) fd.append(k, v);
  fd.append('files', new Blob([PDF], { type: 'application/pdf' }), 'Angebot.pdf');
  r = await api('POST', '/api/mail/send', undefined, { form: fd });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.match(received.at(-1).raw, /In-Reply-To: <q1@kunde\.test>/);
  r = await api('GET', '/api/mail/messages?folder=Sent');
  const sent = r.data.items.map((m) => m.subject);
  assert.equal(sent.length, 2, 'copies in Sent');
  assert.ok(sent.includes('Re: Anfrage Kampagne'));
  assert.ok(sent.some((x) => x.startsWith('Rechnung RE-2026-0001')));

  // a payment reminder goes out from the company's mailbox with the letter and the invoice attached
  const past = (n) => new Date(Date.now() - n * 86400_000).toISOString().slice(0, 10);
  r = await api('POST', '/api/invoices', { client_id: clientId, issue_date: past(40), due_date: past(30), items: [{ description: 'Beratung', qty: 2, price: 150 }] });
  const late = r.data.id;
  const lateNo = (await api('POST', `/api/invoices/${late}/issue`)).data.number;
  r = await api('GET', `/api/dunning/invoice/${late}`);
  assert.equal(r.data.mailReady, true);
  r = await api('POST', `/api/dunning/invoice/${late}`, { level: 1, send: true, ...r.data.mail });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.deepEqual(r.data.sent.to, ['lena@kunde.test']);
  assert.ok(r.data.dunning.sent_at, 'marked as sent');
  const dmail = received.at(-1).raw;
  assert.match(dmail, /Zahlungserinnerung/);
  assert.equal((dmail.match(/Content-Type: application\/pdf/g) || []).length, 2, 'the letter and the invoice');
  assert.ok(dmail.includes(lateNo));
  // a recurring invoice with automatic sending: issued and sent in one go
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Berlin' }).format(new Date());
  r = await api('POST', '/api/recurring', { client_id: clientId, interval: 'monthly', next_date: today, auto_send: true, items: [{ description: 'Social Media Betreuung', qty: 1, price: 300 }] });
  r = await api('POST', `/api/recurring/${r.data.id}/run`);
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.sent, true, JSON.stringify(r.data));
  assert.match(received.at(-1).raw, new RegExp(r.data.number));
  assert.equal((await api('GET', `/api/invoices/${r.data.invoiceId}/email`)).data.history.length, 1);

  r = await api('POST', '/api/mail/trash', { folder: 'INBOX', uid });
  assert.equal(r.status, 200);
  assert.equal((await api('GET', '/api/mail/messages?folder=INBOX')).data.items.length, 0);
  r = await api('PUT', '/api/mail/settings', { disconnect: true });
  assert.equal(r.data.configured, false);
});

test('small-business limits (§ 19 UStG): founding year 25.000 €, later 25.000 € last year + 100.000 € this year', async () => {
  // Data starts in 2026 → 2026 counts as the founding year
  let r = await api('GET', '/api/reports?year=2026');
  let k = r.data.kleinunternehmer;
  assert.deepEqual({ founding: k.founding, start: k.start_year, auto: k.start_year_auto, status: k.status }, { founding: true, start: 2026, auto: true, status: 'ok' });

  // A large order crosses 25.000 € in the founding year → VAT from that invoice on
  r = await api('POST', '/api/invoices', { kind: 'invoice', client_id: clientId, issue_date: '2026-11-20', items: [{ description: 'Jahresvertrag', qty: 1, price: 30000, tax_rate: 0 }] });
  const big = r.data.id;
  await api('POST', `/api/invoices/${big}/issue`);
  r = await api('GET', '/api/reports?year=2026');
  k = r.data.kleinunternehmer;
  assert.deepEqual({ status: k.status, reason: k.reason }, { status: 'over', reason: 'founding' });

  // Business already existed in 2025 (no sales then): 2026 is fine, but from 1 January 2027 VAT is needed
  r = await api('PUT', '/api/settings', { tax: { startYear: '2025' } });
  assert.equal(r.data.tax.startYear, 2025);
  r = await api('GET', '/api/reports?year=2026');
  k = r.data.kleinunternehmer;
  assert.deepEqual({ founding: k.founding, status: k.status, reason: k.reason, prev: k.previous_cents }, { founding: false, status: 'next', reason: 'next', prev: 0 });
  r = await api('GET', '/api/reports?year=2027');
  k = r.data.kleinunternehmer;
  assert.deepEqual({ status: k.status, reason: k.reason, prevYear: k.previous_year }, { status: 'over', reason: 'previous', prevYear: 2026 });
  r = await api('GET', '/api/reports?year=2024');
  assert.equal(r.data.kleinunternehmer.beforeStart, true);
  const pdf = await api('GET', '/api/reports/pdf?year=2026', undefined, { raw: true });
  assert.equal(pdf.status, 200);

  r = await api('PUT', '/api/settings', { tax: { startYear: '20x6' } });
  assert.equal(r.status, 400);
  r = await api('PUT', '/api/settings', { tax: { startYear: '' } });
  assert.equal(r.data.tax.startYear, '');
  await api('POST', `/api/invoices/${big}/cancel`, { reason: 'Test', date: '2026-11-21' });
});
