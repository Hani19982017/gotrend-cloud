// Every customer company (tenant) has its own SQLite database and its own folders:
//   DATA_DIR/tenants/<id>/gotrend.db, files/, invoices/, backups/
// The current tenant of a request lives in an AsyncLocalStorage. `db` and the folder helpers always point to that
// tenant, so the accounting code stays the same and one company can never read another company's data.
import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';
import { AsyncLocalStorage } from 'node:async_hooks';

export const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(process.cwd(), 'data'));
export const TENANTS_DIR = path.join(DATA_DIR, 'tenants');
export const ARCHIVE_DIR = path.join(DATA_DIR, 'archive');
export const TMP_DIR = path.join(DATA_DIR, 'tmp');

for (const d of [DATA_DIR, TENANTS_DIR, ARCHIVE_DIR, TMP_DIR]) fs.mkdirSync(d, { recursive: true });

/** Folders an entry can live in. 'loan' = Darlehen/Finanzierung (zählt weder als Einnahme noch als Ausgabe). */
// register = the shop's cash register: daily closings (Z report) and the register's own export files for the accountant
export const ENTRY_FOLDERS = ['purchase', 'subscription', 'other', 'income', 'bank', 'loan', 'register'];

const ENTRIES_TABLE = (name) => `
CREATE TABLE IF NOT EXISTS ${name} (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  folder TEXT NOT NULL CHECK (folder IN (${ENTRY_FOLDERS.map((f) => `'${f}'`).join(',')})),
  date TEXT NOT NULL,
  vendor TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT '',
  amount_cents INTEGER NOT NULL DEFAULT 0,
  payment_method TEXT NOT NULL DEFAULT 'card',
  notes TEXT NOT NULL DEFAULT '',
  subscription_id INTEGER REFERENCES subscriptions(id) ON DELETE SET NULL,
  vat_rate INTEGER,
  due_date TEXT,
  loan_kind TEXT,
  related_id INTEGER REFERENCES entries(id) ON DELETE SET NULL,
  register_json TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  deleted_at TEXT,
  doc_number TEXT NOT NULL DEFAULT '',
  account TEXT,
  einvoice_json TEXT,
  reverse_charge TEXT
);`;

// Documents written to customers: invoices, quotes, cancellations, order confirmations, delivery notes
export const INVOICE_KINDS = ['invoice', 'quote', 'storno', 'order', 'delivery'];
const INVOICES_TABLE = (name) => `
CREATE TABLE IF NOT EXISTS ${name} (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL CHECK (kind IN (${INVOICE_KINDS.map((k) => `'${k}'`).join(',')})),
  number TEXT UNIQUE,
  status TEXT NOT NULL,
  client_id INTEGER REFERENCES clients(id) ON DELETE SET NULL,
  client_snapshot TEXT NOT NULL DEFAULT '{}',
  issue_date TEXT NOT NULL,
  service_from TEXT,
  service_to TEXT,
  due_date TEXT,
  language TEXT NOT NULL DEFAULT 'de',
  tax_treatment TEXT NOT NULL DEFAULT 'auto',
  title TEXT NOT NULL DEFAULT '',
  items TEXT NOT NULL DEFAULT '[]',
  intro_text TEXT NOT NULL DEFAULT '',
  outro_text TEXT NOT NULL DEFAULT '',
  internal_note TEXT NOT NULL DEFAULT '',
  net_cents INTEGER NOT NULL DEFAULT 0,
  tax_cents INTEGER NOT NULL DEFAULT 0,
  total_cents INTEGER NOT NULL DEFAULT 0,
  tax_mode TEXT NOT NULL DEFAULT 'kleinunternehmer',
  related_id INTEGER REFERENCES invoices(id),
  cancelled_by_id INTEGER REFERENCES invoices(id),
  converted_to_id INTEGER REFERENCES invoices(id),
  cancel_reason TEXT NOT NULL DEFAULT '',
  paid_date TEXT,
  pdf_file TEXT,
  issued_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  xml_file TEXT
);`;

// Lines of uploaded bank statements (bank.js)
const BANK_SCHEMA = `
CREATE TABLE IF NOT EXISTS bank_transactions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  booking_date TEXT NOT NULL,
  value_date TEXT,
  amount_cents INTEGER NOT NULL,
  currency TEXT NOT NULL DEFAULT 'EUR',
  counterparty TEXT NOT NULL DEFAULT '',
  iban TEXT NOT NULL DEFAULT '',
  purpose TEXT NOT NULL DEFAULT '',
  reference TEXT NOT NULL DEFAULT '',
  account_iban TEXT NOT NULL DEFAULT '',
  hash TEXT NOT NULL UNIQUE,
  source TEXT NOT NULL DEFAULT '',
  statement_entry_id INTEGER REFERENCES entries(id) ON DELETE SET NULL,
  invoice_id INTEGER REFERENCES invoices(id) ON DELETE SET NULL,
  entry_id INTEGER REFERENCES entries(id) ON DELETE SET NULL,
  matched_by TEXT,
  ignored INTEGER NOT NULL DEFAULT 0,
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS bank_tx_date ON bank_transactions(booking_date);
`;

// Added with the business features: payment reminders, recurring invoices, cash book, staff
const BUSINESS_SCHEMA = `
-- Payment reminders and dunning letters of an invoice (level 1 = reminder, 2 = first dunning, 3 = second dunning)
CREATE TABLE IF NOT EXISTS dunnings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  invoice_id INTEGER NOT NULL REFERENCES invoices(id),
  level INTEGER NOT NULL CHECK (level IN (1,2,3)),
  letter_date TEXT NOT NULL,
  deadline TEXT NOT NULL,
  open_cents INTEGER NOT NULL,
  fee_cents INTEGER NOT NULL DEFAULT 0,
  interest_cents INTEGER NOT NULL DEFAULT 0,
  flat_cents INTEGER NOT NULL DEFAULT 0,
  interest_rate REAL NOT NULL DEFAULT 0,
  interest_days INTEGER NOT NULL DEFAULT 0,
  business INTEGER NOT NULL DEFAULT 0,
  language TEXT NOT NULL DEFAULT 'de',
  intro_text TEXT NOT NULL DEFAULT '',
  outro_text TEXT NOT NULL DEFAULT '',
  pdf_file TEXT,
  sent_at TEXT,
  sent_to TEXT NOT NULL DEFAULT '',
  user_name TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_dunnings_invoice ON dunnings(invoice_id);
-- Invoices that repeat (subscription, rent, maintenance): written once, issued and sent on their date by the server
CREATE TABLE IF NOT EXISTS recurring_invoices (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  client_id INTEGER REFERENCES clients(id) ON DELETE SET NULL,
  title TEXT NOT NULL DEFAULT '',
  items TEXT NOT NULL DEFAULT '[]',
  intro_text TEXT NOT NULL DEFAULT '',
  outro_text TEXT NOT NULL DEFAULT '',
  language TEXT NOT NULL DEFAULT 'de',
  tax_treatment TEXT NOT NULL DEFAULT 'auto',
  interval TEXT NOT NULL DEFAULT 'monthly',
  next_date TEXT NOT NULL,
  anchor_day INTEGER,
  end_date TEXT,
  service_period INTEGER NOT NULL DEFAULT 1,
  auto_send INTEGER NOT NULL DEFAULT 1,
  active INTEGER NOT NULL DEFAULT 1,
  last_invoice_id INTEGER REFERENCES invoices(id) ON DELETE SET NULL,
  last_run_at TEXT,
  last_error TEXT NOT NULL DEFAULT '',
  runs INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
-- The cash book: every euro of cash in and out, numbered without gaps, never changed afterwards (a mistake is
-- undone by a counter-entry). A closed day takes no new lines.
CREATE TABLE IF NOT EXISTS cash_entries (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  number INTEGER NOT NULL UNIQUE,
  date TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('opening','in','out','reversal')),
  amount_cents INTEGER NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  counterparty TEXT NOT NULL DEFAULT '',
  category TEXT NOT NULL DEFAULT 'other',
  vat_rate REAL,
  receipt_no TEXT NOT NULL DEFAULT '',
  entry_id INTEGER REFERENCES entries(id) ON DELETE SET NULL,
  reverses_id INTEGER REFERENCES cash_entries(id),
  reversed_by_id INTEGER REFERENCES cash_entries(id),
  reason TEXT NOT NULL DEFAULT '',
  user_name TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_cash_date ON cash_entries(date);
CREATE TABLE IF NOT EXISTS cash_days (
  date TEXT PRIMARY KEY,
  closing_cents INTEGER NOT NULL,
  counted_cents INTEGER,
  closed_at TEXT NOT NULL DEFAULT (datetime('now')),
  user_name TEXT
);
-- Staff: the employee file, their papers (contract, payslips, sick notes) and each month's hours and absences
CREATE TABLE IF NOT EXISTS employees (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  first_name TEXT NOT NULL DEFAULT '',
  last_name TEXT NOT NULL DEFAULT '',
  position TEXT NOT NULL DEFAULT '',
  employment TEXT NOT NULL DEFAULT 'fulltime',
  start_date TEXT,
  probation_end TEXT,
  end_date TEXT,
  weekly_hours REAL,
  salary_cents INTEGER,
  hourly_cents INTEGER,
  vacation_days REAL,
  tax_class TEXT NOT NULL DEFAULT '',
  tax_id TEXT NOT NULL DEFAULT '',
  social_security_no TEXT NOT NULL DEFAULT '',
  health_insurance TEXT NOT NULL DEFAULT '',
  birth_date TEXT,
  email TEXT NOT NULL DEFAULT '',
  phone TEXT NOT NULL DEFAULT '',
  address TEXT NOT NULL DEFAULT '',
  iban TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  deleted_at TEXT
);
CREATE TABLE IF NOT EXISTS employee_files (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  employee_id INTEGER NOT NULL REFERENCES employees(id),
  kind TEXT NOT NULL DEFAULT 'other' CHECK (kind IN ('contract','payslip','sick_note','certificate','other')),
  ym TEXT,
  title TEXT NOT NULL DEFAULT '',
  original_name TEXT NOT NULL DEFAULT '',
  stored_name TEXT NOT NULL,
  mime TEXT NOT NULL,
  size INTEGER NOT NULL DEFAULT 0,
  sha256 TEXT NOT NULL DEFAULT '',
  gross_cents INTEGER,
  net_cents INTEGER,
  employer_cost_cents INTEGER,
  entry_id INTEGER REFERENCES entries(id) ON DELETE SET NULL,
  ai_status TEXT NOT NULL DEFAULT 'none',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  deleted_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_employee_files_emp ON employee_files(employee_id);
CREATE TABLE IF NOT EXISTS employee_months (
  employee_id INTEGER NOT NULL REFERENCES employees(id),
  ym TEXT NOT NULL,
  hours REAL,
  overtime REAL,
  vacation_days REAL,
  sick_days REAL,
  bonus_cents INTEGER,
  notes TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (employee_id, ym)
);
`;

// Working time: the places people work at (sites of a customer), who is planned where, and every shift with the
// moment and place it was started and ended. Between start and end only two things are kept: when the worker left
// the site and came back, and when the phone sent no signal — never where the worker went.
const TIME_SCHEMA = `
CREATE TABLE IF NOT EXISTS sites (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  client_id INTEGER REFERENCES clients(id) ON DELETE SET NULL,
  name TEXT NOT NULL,
  street TEXT NOT NULL DEFAULT '',
  zip TEXT NOT NULL DEFAULT '',
  city TEXT NOT NULL DEFAULT '',
  lat REAL,
  lng REAL,
  radius_m INTEGER NOT NULL DEFAULT 150,
  qr_token TEXT NOT NULL,
  rate_cents INTEGER,
  notes TEXT NOT NULL DEFAULT '',
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  deleted_at TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_sites_qr ON sites(qr_token);
CREATE TABLE IF NOT EXISTS assignments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  employee_id INTEGER NOT NULL REFERENCES employees(id),
  site_id INTEGER NOT NULL REFERENCES sites(id),
  kind TEXT NOT NULL DEFAULT 'weekly' CHECK (kind IN ('weekly','once')),
  weekdays TEXT NOT NULL DEFAULT '',
  date TEXT,
  start_time TEXT NOT NULL,
  end_time TEXT NOT NULL,
  valid_from TEXT,
  valid_to TEXT,
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  deleted_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_assignments_employee ON assignments(employee_id);
CREATE TABLE IF NOT EXISTS shifts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  employee_id INTEGER NOT NULL REFERENCES employees(id),
  site_id INTEGER REFERENCES sites(id),
  assignment_id INTEGER,
  day TEXT NOT NULL,
  started_at TEXT NOT NULL,
  ended_at TEXT,
  start_lat REAL, start_lng REAL, start_acc REAL, start_dist INTEGER, start_ok INTEGER,
  start_method TEXT NOT NULL DEFAULT 'gps',
  end_lat REAL, end_lng REAL, end_acc REAL, end_dist INTEGER, end_ok INTEGER,
  end_method TEXT,
  break_min INTEGER NOT NULL DEFAULT 0,
  away_min INTEGER NOT NULL DEFAULT 0,
  gap_min INTEGER NOT NULL DEFAULT 0,
  deduct_min INTEGER NOT NULL DEFAULT 0,
  minutes INTEGER,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','closed','auto')),
  monitor TEXT NOT NULL DEFAULT 'none',
  last_ping_at TEXT,
  inside INTEGER,
  ping_token TEXT,
  source TEXT NOT NULL DEFAULT 'worker',
  note TEXT NOT NULL DEFAULT '',
  edited_at TEXT,
  invoice_id INTEGER,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  deleted_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_shifts_day ON shifts(day);
CREATE INDEX IF NOT EXISTS idx_shifts_employee ON shifts(employee_id, day);
CREATE INDEX IF NOT EXISTS idx_shifts_open ON shifts(status) WHERE status = 'open';
CREATE INDEX IF NOT EXISTS idx_shifts_ping ON shifts(ping_token) WHERE ping_token IS NOT NULL;
CREATE TABLE IF NOT EXISTS shift_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  shift_id INTEGER NOT NULL REFERENCES shifts(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('left','returned','gap')),
  at TEXT NOT NULL,
  until TEXT
);
CREATE INDEX IF NOT EXISTS idx_shift_events_shift ON shift_events(shift_id);
CREATE TABLE IF NOT EXISTS shift_edits (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  shift_id INTEGER NOT NULL REFERENCES shifts(id) ON DELETE CASCADE,
  at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  user_name TEXT NOT NULL DEFAULT '',
  change TEXT NOT NULL,
  reason TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_shift_edits_shift ON shift_edits(shift_id);
`;

// The logbook of trips: cars, trips, and every later change of a trip (nothing is ever deleted)
const TRIPS_SCHEMA = `
CREATE TABLE IF NOT EXISTS vehicles (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  plate TEXT NOT NULL,
  name TEXT NOT NULL DEFAULT '',
  kind TEXT NOT NULL DEFAULT 'company' CHECK (kind IN ('company','private')),
  private_use INTEGER NOT NULL DEFAULT 0,
  worker_use INTEGER NOT NULL DEFAULT 1,
  ordered INTEGER NOT NULL DEFAULT 0,
  rate_cents INTEGER NOT NULL DEFAULT 30,
  start_km INTEGER NOT NULL DEFAULT 0,
  notes TEXT NOT NULL DEFAULT '',
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  deleted_at TEXT
);
CREATE TABLE IF NOT EXISTS trips (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  vehicle_id INTEGER NOT NULL REFERENCES vehicles(id),
  kind TEXT NOT NULL DEFAULT 'business' CHECK (kind IN ('business','private','commute')),
  driver_kind TEXT NOT NULL DEFAULT 'owner' CHECK (driver_kind IN ('owner','employee','other')),
  employee_id INTEGER,
  driver_name TEXT NOT NULL DEFAULT '',
  driver_address TEXT NOT NULL DEFAULT '',
  day TEXT NOT NULL,
  start_time TEXT NOT NULL,
  end_day TEXT,
  end_time TEXT,
  start_km INTEGER NOT NULL,
  end_km INTEGER,
  from_place TEXT NOT NULL DEFAULT '',
  to_place TEXT NOT NULL DEFAULT '',
  purpose TEXT NOT NULL DEFAULT '',
  partner TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'done' CHECK (status IN ('open','done','void')),
  source TEXT NOT NULL DEFAULT 'office' CHECK (source IN ('office','worker')),
  created_by TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  confirmed_at TEXT,
  void_reason TEXT,
  voided_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_trips_day ON trips(day);
CREATE INDEX IF NOT EXISTS idx_trips_vehicle ON trips(vehicle_id, day);
CREATE INDEX IF NOT EXISTS idx_trips_open ON trips(status) WHERE status = 'open';
CREATE TABLE IF NOT EXISTS trip_edits (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  trip_id INTEGER NOT NULL REFERENCES trips(id),
  at TEXT NOT NULL,
  user_name TEXT NOT NULL DEFAULT '',
  change TEXT NOT NULL,
  reason TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_trip_edits_trip ON trip_edits(trip_id);
`;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  password_hash TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  expires_at TEXT NOT NULL,
  user_agent TEXT
);
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS counters (
  kind TEXT NOT NULL,
  year INTEGER NOT NULL,
  next INTEGER NOT NULL,
  PRIMARY KEY (kind, year)
);
CREATE TABLE IF NOT EXISTS clients (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  company TEXT NOT NULL DEFAULT '',
  contact TEXT NOT NULL DEFAULT '',
  street TEXT NOT NULL DEFAULT '',
  zip TEXT NOT NULL DEFAULT '',
  city TEXT NOT NULL DEFAULT '',
  country TEXT NOT NULL DEFAULT 'Deutschland',
  email TEXT NOT NULL DEFAULT '',
  phone TEXT NOT NULL DEFAULT '',
  vat_id TEXT NOT NULL DEFAULT '',
  payment_days INTEGER,
  language TEXT NOT NULL DEFAULT 'de',
  notes TEXT NOT NULL DEFAULT '',
  archived INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  buyer_reference TEXT NOT NULL DEFAULT ''
);
${INVOICES_TABLE('invoices')}
CREATE INDEX IF NOT EXISTS idx_invoices_date ON invoices(issue_date);
CREATE TABLE IF NOT EXISTS subscriptions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  vendor TEXT NOT NULL DEFAULT '',
  amount_cents INTEGER NOT NULL DEFAULT 0,
  payment_method TEXT NOT NULL DEFAULT 'card',
  folder TEXT NOT NULL DEFAULT 'subscription',
  interval TEXT NOT NULL DEFAULT 'monthly',
  start_ym TEXT NOT NULL,
  end_ym TEXT,
  active INTEGER NOT NULL DEFAULT 1,
  notes TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
${ENTRIES_TABLE('entries')}
CREATE INDEX IF NOT EXISTS idx_entries_date ON entries(date);
CREATE TABLE IF NOT EXISTS files (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  entry_id INTEGER NOT NULL REFERENCES entries(id) ON DELETE CASCADE,
  original_name TEXT NOT NULL,
  stored_name TEXT NOT NULL,
  mime TEXT NOT NULL,
  size INTEGER NOT NULL,
  sha256 TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_files_entry ON files(entry_id);
CREATE INDEX IF NOT EXISTS idx_files_sha ON files(sha256);
CREATE TABLE IF NOT EXISTS months (
  ym TEXT PRIMARY KEY,
  done_at TEXT,
  exported_at TEXT,
  note TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS audit_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL DEFAULT (datetime('now')),
  user_id INTEGER,
  user_name TEXT,
  action TEXT NOT NULL,
  entity TEXT NOT NULL,
  entity_id INTEGER,
  details TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS invoice_emails (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  invoice_id INTEGER NOT NULL REFERENCES invoices(id),
  to_addr TEXT NOT NULL,
  cc_addr TEXT NOT NULL DEFAULT '',
  subject TEXT NOT NULL DEFAULT '',
  message_id TEXT NOT NULL DEFAULT '',
  saved_to_sent INTEGER NOT NULL DEFAULT 0,
  user_name TEXT,
  sent_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_invoice_emails_inv ON invoice_emails(invoice_id);
-- Smart archive: contracts, bills and letters that the AI read (or the user typed in)
CREATE TABLE IF NOT EXISTS documents (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  doc_type TEXT NOT NULL DEFAULT 'other',
  category TEXT NOT NULL DEFAULT 'other',
  title TEXT NOT NULL DEFAULT '',
  counterparty TEXT NOT NULL DEFAULT '',
  reference TEXT NOT NULL DEFAULT '',
  start_date TEXT,
  end_date TEXT,
  notice_days INTEGER,
  cancel_by TEXT,
  auto_renews INTEGER,
  amount_cents INTEGER,
  billing_interval TEXT,
  payment_due TEXT,
  summary TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'active',
  ai_status TEXT NOT NULL DEFAULT 'none',
  ai_json TEXT,
  original_name TEXT NOT NULL DEFAULT '',
  stored_name TEXT,
  mime TEXT,
  size INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  deleted_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_documents_type ON documents(doc_type);
-- Reminders: appointments, payments, contract deadlines. due_at is the company's local time 'YYYY-MM-DDTHH:MM'.
CREATE TABLE IF NOT EXISTS reminders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  notes TEXT NOT NULL DEFAULT '',
  kind TEXT NOT NULL DEFAULT 'other',
  due_at TEXT NOT NULL,
  remind_before_min INTEGER NOT NULL DEFAULT 0,
  repeat TEXT NOT NULL DEFAULT 'none',
  document_id INTEGER REFERENCES documents(id) ON DELETE SET NULL,
  source TEXT NOT NULL DEFAULT 'manual',
  done_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  deleted_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_reminders_due ON reminders(due_at);
-- AI translations are kept, so the same document is never paid for twice
CREATE TABLE IF NOT EXISTS translations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  source_type TEXT NOT NULL,
  source_id INTEGER NOT NULL,
  lang TEXT NOT NULL,
  text TEXT NOT NULL,
  truncated INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (source_type, source_id, lang)
);
-- documents the AI worked on in a month (the smallest package has a number of them a month)
CREATE TABLE IF NOT EXISTS ai_docs (
  ym TEXT NOT NULL,
  source_type TEXT NOT NULL,
  source_id INTEGER NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (ym, source_type, source_id)
);
`;

function tableSql(d, name) {
  return d.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?").get(name)?.sql || '';
}

/** Copy of the database file before a schema change (kept in backups/, never in the daily rotation). */
function safetyCopy(d, label) {
  try {
    d.pragma('wal_checkpoint(TRUNCATE)');
    const file = d.name;
    if (!file || file === ':memory:' || !fs.existsSync(file)) return;
    const dir = path.join(path.dirname(file), 'backups');
    fs.mkdirSync(dir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    fs.copyFileSync(file, path.join(dir, `sicherheit_${label}_${stamp}.db`));
  } catch (e) {
    console.error('[db] safety copy failed', e);
  }
}

/**
 * Entries got new folders and columns (Darlehen, MwSt.-Satz, Fälligkeit). SQLite cannot change a CHECK constraint,
 * so the table is rebuilt the documented way: foreign keys off, copy, drop, rename, check, foreign keys on.
 */
function upgradeEntries(d) {
  const sql = tableSql(d, 'entries');
  if (!sql || sql.includes("'loan'")) return;
  safetyCopy(d, 'vor_update');
  const before = d.prepare('SELECT COUNT(*) AS c FROM entries').get().c;
  const filesBefore = d.prepare('SELECT COUNT(*) AS c FROM files').get().c;
  d.pragma('foreign_keys = OFF');
  try {
    d.transaction(() => {
      d.exec('DROP TABLE IF EXISTS entries_new');
      d.exec(ENTRIES_TABLE('entries_new'));
      d.exec(`INSERT INTO entries_new (id, folder, date, vendor, description, amount_cents, payment_method, notes, subscription_id, created_at, updated_at, deleted_at)
        SELECT id, folder, date, vendor, description, amount_cents, payment_method, notes, subscription_id, created_at, updated_at, deleted_at FROM entries`);
      d.exec('DROP TABLE entries');
      d.exec('ALTER TABLE entries_new RENAME TO entries');
      d.exec('CREATE INDEX IF NOT EXISTS idx_entries_date ON entries(date)');
      const after = d.prepare('SELECT COUNT(*) AS c FROM entries').get().c;
      const filesAfter = d.prepare('SELECT COUNT(*) AS c FROM files').get().c;
      if (after !== before || filesAfter !== filesBefore) throw new Error(`entries upgrade count mismatch ${before}/${after} ${filesBefore}/${filesAfter}`);
      const broken = [...d.pragma('foreign_key_check(entries)'), ...d.pragma('foreign_key_check(files)')];
      if (broken.length) throw new Error(`entries upgrade foreign key check failed: ${JSON.stringify(broken.slice(0, 3))}`);
    })();
  } finally {
    d.pragma('foreign_keys = ON');
  }
  console.log(`[db] entries upgraded (${before} rows)`);
}

/**
 * The cash register folder (daily closings, register files) and its column. Same documented rebuild as above;
 * every column the old table has is carried over.
 */
function upgradeEntriesForRegister(d) {
  const sql = tableSql(d, 'entries');
  if (!sql || sql.includes("'register'")) return;
  safetyCopy(d, 'vor_kasse');
  const before = d.prepare('SELECT COUNT(*) AS c FROM entries').get().c;
  const filesBefore = d.prepare('SELECT COUNT(*) AS c FROM files').get().c;
  d.pragma('foreign_keys = OFF');
  try {
    d.transaction(() => {
      d.exec('DROP TABLE IF EXISTS entries_new');
      d.exec(ENTRIES_TABLE('entries_new'));
      const newCols = new Set(d.pragma('table_info(entries_new)').map((c) => c.name));
      const cols = d.pragma('table_info(entries)').map((c) => c.name).filter((c) => newCols.has(c)).join(', ');
      d.exec(`INSERT INTO entries_new (${cols}) SELECT ${cols} FROM entries`);
      d.exec('DROP TABLE entries');
      d.exec('ALTER TABLE entries_new RENAME TO entries');
      d.exec('CREATE INDEX IF NOT EXISTS idx_entries_date ON entries(date)');
      const after = d.prepare('SELECT COUNT(*) AS c FROM entries').get().c;
      const filesAfter = d.prepare('SELECT COUNT(*) AS c FROM files').get().c;
      if (after !== before || filesAfter !== filesBefore) throw new Error(`entries register upgrade count mismatch ${before}/${after} ${filesBefore}/${filesAfter}`);
      const broken = [...d.pragma('foreign_key_check(entries)'), ...d.pragma('foreign_key_check(files)')];
      if (broken.length) throw new Error(`entries register upgrade foreign key check failed: ${JSON.stringify(broken.slice(0, 3))}`);
    })();
  } finally {
    d.pragma('foreign_keys = ON');
  }
  console.log(`[db] entries upgraded for the cash register (${before} rows)`);
}

/**
 * Order confirmations and delivery notes are documents of the invoices table (own numbers, own PDFs, never income).
 * Same documented rebuild as for entries: the CHECK of `kind` cannot be changed in place.
 */
function upgradeInvoicesForDocs(d) {
  const sql = tableSql(d, 'invoices');
  if (!sql || sql.includes("'delivery'")) return;
  safetyCopy(d, 'vor_lieferschein');
  const count = (t) => d.prepare(`SELECT COUNT(*) AS c FROM ${t}`).get().c;
  const before = count('invoices');
  const mailsBefore = count('invoice_emails');
  d.pragma('foreign_keys = OFF');
  try {
    d.transaction(() => {
      d.exec('DROP TABLE IF EXISTS invoices_new');
      d.exec(INVOICES_TABLE('invoices_new'));
      const newCols = new Set(d.pragma('table_info(invoices_new)').map((c) => c.name));
      const cols = d.pragma('table_info(invoices)').map((c) => c.name).filter((c) => newCols.has(c)).join(', ');
      d.exec(`INSERT INTO invoices_new (${cols}) SELECT ${cols} FROM invoices`);
      d.exec('DROP TABLE invoices');
      d.exec('ALTER TABLE invoices_new RENAME TO invoices');
      d.exec('CREATE INDEX IF NOT EXISTS idx_invoices_date ON invoices(issue_date)');
      if (count('invoices') !== before || count('invoice_emails') !== mailsBefore) throw new Error('invoices upgrade count mismatch');
      const broken = [...d.pragma('foreign_key_check(invoices)'), ...d.pragma('foreign_key_check(invoice_emails)')];
      if (broken.length) throw new Error(`invoices upgrade foreign key check failed: ${JSON.stringify(broken.slice(0, 3))}`);
    })();
  } finally {
    d.pragma('foreign_keys = ON');
  }
  console.log(`[db] invoices upgraded for order confirmations and delivery notes (${before} rows)`);
}

/**
 * Columns added later (plain ALTER TABLE, nothing is rebuilt):
 *  clients.buyer_reference – routing number of a public authority for e-invoices (Leitweg-ID)
 *  invoices.xml_file       – the e-invoice data frozen next to the PDF
 *  entries.doc_number      – the supplier's invoice number (booking file: document field)
 *  entries.account         – booking account chosen for this receipt (otherwise the folder's standard account)
 *  entries.einvoice_json   – what was read from a supplier's e-invoice (XML)
 *  entries.reverse_charge  – a service from abroad without VAT on the invoice, for which the company owes the VAT itself
 *                            (§ 13b UStG): 'eu' = supplier in another EU country, 'non_eu' = supplier outside the EU
 */
function addColumns(d) {
  const has = (table, col) => d.pragma(`table_info(${table})`).some((c) => c.name === col);
  const add = (table, col, def) => { if (!has(table, col)) d.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${def}`); };
  add('clients', 'buyer_reference', "TEXT NOT NULL DEFAULT ''");
  add('invoices', 'xml_file', 'TEXT');
  add('entries', 'doc_number', "TEXT NOT NULL DEFAULT ''");
  add('entries', 'account', 'TEXT');
  add('entries', 'einvoice_json', 'TEXT');
  add('entries', 'reverse_charge', 'TEXT');
  // invoices made by a recurring invoice, and the delivery date printed on order confirmations and delivery notes
  add('invoices', 'recurring_id', 'INTEGER');
  // a booked salary (from a payslip): counts as an expense, the accountant's payroll books it, not the booking file
  add('entries', 'payroll', 'INTEGER NOT NULL DEFAULT 0');
}

/** Columns of tables that are created after the first schema (staff): run once those tables exist. */
function addLateColumns(d) {
  const has = (table, col) => d.pragma(`table_info(${table})`).some((c) => c.name === col);
  const add = (table, col, def) => { if (!has(table, col)) d.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${def}`); };
  // the worker read the notice about working time and the site check (which version, when)
  add('employees', 'privacy_ack_at', 'TEXT');
  add('employees', 'privacy_ack_version', 'TEXT');
}

/** Creates missing tables and upgrades old databases. Safe to run on every open and after a restore. */
export function migrate(d) {
  d.exec(SCHEMA);
  upgradeEntries(d);
  upgradeEntriesForRegister(d);
  d.exec(SCHEMA); // indexes of rebuilt tables
  upgradeInvoicesForDocs(d);
  addColumns(d);
  d.exec(BANK_SCHEMA);
  d.exec(BUSINESS_SCHEMA);
  d.exec(TIME_SCHEMA);
  d.exec(TRIPS_SCHEMA);
  addLateColumns(d);
  return d;
}

// ───────────── Tenant context ─────────────

const als = new AsyncLocalStorage();

export function tenantPaths(id) {
  const n = Number(id);
  if (!Number.isInteger(n) || n < 1) throw new Error(`invalid tenant id ${id}`);
  const dir = path.join(TENANTS_DIR, String(n));
  return {
    id: n,
    dir,
    dbPath: path.join(dir, 'gotrend.db'),
    filesDir: path.join(dir, 'files'),
    invoicesDir: path.join(dir, 'invoices'),
    backupsDir: path.join(dir, 'backups'),
  };
}

export const tenantExistsOnDisk = (id) => fs.existsSync(tenantPaths(id).dbPath);

/**
 * A file name that came out of a database, as a path inside `dir`. Anything that is not a plain file name (a folder
 * part, '..', a hidden file) gives null: a doctored backup must never reach outside the company's own folder.
 */
export function storedPath(dir, name) {
  if (typeof name !== 'string' || !name || name.length > 255 || name.startsWith('.') || /[/\\\0]/.test(name)) return null;
  const base = path.resolve(dir);
  const p = path.resolve(base, name);
  return path.dirname(p) === base ? p : null;
}
export const isSafeStoredName = (name) => storedPath('/', name) !== null;

/** Error for a company that is being archived, restored or deleted right now. */
export class TenantUnavailable extends Error {
  constructor() {
    super('عم نجهّز الحساب، جرّب بعد دقيقة');
    this.status = 503;
  }
}

// platform.js decides which companies may be opened (only active ones). Without this check, a timer or a late
// request could open, and so re-create, the database of a company that is being archived or was deleted.
let openGate = () => true;
export function setOpenGate(fn) {
  openGate = fn;
}

const MAX_OPEN = Number(process.env.MAX_OPEN_DBS || 300);
/** id → { db, paths, users, lastUsed } (users = requests/jobs that hold it right now) */
const pool = new Map();

function openFile(file) {
  const d = new Database(file);
  d.pragma('journal_mode = WAL');
  d.pragma('foreign_keys = ON');
  d.pragma('busy_timeout = 5000');
  // A restored backup is a file from the customer: its schema must not be able to call functions with side effects.
  d.pragma('trusted_schema = OFF');
  return migrate(d);
}

function evictIdle() {
  if (pool.size <= MAX_OPEN) return;
  const idle = [...pool.entries()].filter(([, e]) => e.users === 0).sort((a, b) => a[1].lastUsed - b[1].lastUsed);
  for (const [id, e] of idle.slice(0, pool.size - MAX_OPEN)) {
    try { e.db.close(); } catch { /* ignore */ }
    pool.delete(id);
  }
}

function acquire(id) {
  if (!openGate(id)) throw new TenantUnavailable();
  let e = pool.get(id);
  if (!e || !e.db.open) {
    const paths = tenantPaths(id);
    for (const d of [paths.dir, paths.filesDir, paths.invoicesDir, paths.backupsDir]) fs.mkdirSync(d, { recursive: true });
    e = { db: openFile(paths.dbPath), paths, users: 0, lastUsed: Date.now() };
    pool.set(id, e);
    evictIdle();
  }
  e.users += 1;
  e.lastUsed = Date.now();
  return e;
}

function release(e) {
  e.users = Math.max(0, e.users - 1);
  e.lastUsed = Date.now();
}

/** Runs fn with the tenant's database and folders as the current ones (sync or async). */
export function runInTenant(id, fn) {
  const e = acquire(Number(id));
  const ctx = { id: e.paths.id, entry: e };
  let result;
  try {
    result = als.run(ctx, fn);
  } catch (err) {
    release(e);
    throw err;
  }
  if (result && typeof result.then === 'function') return result.finally(() => release(e));
  release(e);
  return result;
}

/** Same as runInTenant, for a context object that already exists (re-entering after a stream callback). */
export function reenter(ctx, fn) {
  return als.run(ctx, fn);
}

/** Express middleware: keeps the tenant's database open for the whole request and makes it the current one. */
export function tenantMiddleware(req, res, next) {
  if (!req.tenant) return next();
  const e = acquire(req.tenant.id);
  const ctx = { id: e.paths.id, entry: e };
  req.tenantCtx = ctx;
  let done = false;
  const finish = () => { if (!done) { done = true; release(e); } };
  res.on('finish', finish);
  res.on('close', finish);
  als.run(ctx, () => next());
}

export function currentTenantId() {
  return als.getStore()?.id ?? null;
}

/** The request's own context object (null outside a company); small per-request caches live on it. */
export function currentContext() {
  return als.getStore() || null;
}

function ctx() {
  const c = als.getStore();
  if (!c) throw new Error('no tenant context');
  return c;
}

/** The current tenant's database (a stand-in object, so modules can keep `import { db }`). */
export const db = new Proxy({}, {
  get(_t, prop) {
    const real = ctx().entry.db;
    const v = real[prop];
    return typeof v === 'function' ? v.bind(real) : v;
  },
});

export const filesDir = () => ctx().entry.paths.filesDir;
export const invoicesDir = () => ctx().entry.paths.invoicesDir;
export const backupsDir = () => ctx().entry.paths.backupsDir;
export const dbPath = () => ctx().entry.paths.dbPath;
export const tenantDir = () => ctx().entry.paths.dir;

/** Closes the current tenant's connection, lets `swap` replace the database file, then opens it again. */
export function reopenDb(swap) {
  const e = ctx().entry;
  try { e.db.pragma('wal_checkpoint(TRUNCATE)'); } catch { /* ignore */ }
  e.db.close();
  try {
    swap();
  } finally {
    for (const ext of ['-wal', '-shm']) fs.rmSync(e.paths.dbPath + ext, { force: true });
    e.db = openFile(e.paths.dbPath);
  }
  return e.db;
}

/** Closes a tenant's database if it is open and not in use (before archiving or deleting it). */
export function closeTenantDb(id) {
  const e = pool.get(Number(id));
  if (!e) return true;
  if (e.users > 0) return false;
  try { e.db.pragma('wal_checkpoint(TRUNCATE)'); } catch { /* ignore */ }
  try { e.db.close(); } catch { /* ignore */ }
  pool.delete(Number(id));
  return true;
}

export function openTenantCount() {
  return pool.size;
}

export function tx(fn) {
  return db.transaction(fn)();
}
