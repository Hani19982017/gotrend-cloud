export type Folder = 'purchase' | 'subscription' | 'other' | 'income' | 'bank' | 'loan' | 'register';
export type PaymentMethod = 'card' | 'bank' | 'cash' | 'paypal' | 'other';
export type InvoiceKind = 'invoice' | 'quote' | 'storno' | 'order' | 'delivery';
export type InvoiceStatus = 'draft' | 'issued' | 'paid' | 'cancelled' | 'accepted' | 'declined';

export interface FileInfo {
  id: number;
  entry_id: number;
  original_name: string;
  mime: string;
  size: number;
  created_at: string;
}

export interface Entry {
  id: number;
  folder: Folder;
  date: string;
  vendor: string;
  description: string;
  amount_cents: number;
  payment_method: PaymentMethod;
  notes: string;
  subscription_id: number | null;
  vat_rate: number | null;
  due_date: string | null;
  loan_kind: 'received' | 'repaid' | null;
  related_id: number | null;
  /** cash register: { kind: 'day', cash_cents, card_cents, other_cents, vat: [{rate, gross_cents}] } or { kind: 'file' } */
  register_json?: string | null;
  /** the supplier's invoice number */
  doc_number?: string;
  /** booking account for the accountant's file, when the folder's usual one does not fit */
  account?: string | null;
  /** what was read from a supplier's e-invoice (JSON): number, seller, VAT per rate, payment */
  einvoice_json?: string | null;
  /** a service from abroad without VAT on the invoice, the company owes the VAT itself: supplier in the EU / outside */
  reverse_charge?: 'eu' | 'non_eu' | null;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
  files: FileInfo[];
}

/** An e-invoice as the server read it (POST /einvoice/read, and stored with the receipt). */
export interface EInvoiceData {
  syntax: 'CII' | 'UBL'; number: string; issueDate: string; dueDate: string; currency: string; creditNote: boolean;
  seller: { name: string; street: string; zip: string; city: string; country: string; vatId: string; taxNumber: string; email: string };
  net_cents: number; tax_cents: number; total_cents: number;
  taxes: { category: string; rate: number; base_cents: number; tax_cents: number }[];
  lines: { name: string; qty: number; unit: string; price_cents: number; net_cents: number; rate: number }[];
  payment: { iban: string; bic: string; holder: string; reference: string; terms: string };
}

export interface Loan {
  id: number;
  lender: string;
  date: string;
  amount_cents: number;
  repaid_cents: number;
  remaining_cents: number;
  due_date: string | null;
  notes: string;
  description: string;
  last_repayment: string | null;
}

export interface VatLine { rate: number; base_cents: number; tax_cents: number }

export interface Totals {
  income_cents: number;
  income_invoices_cents: number;
  income_manual_cents: number;
  /** cash register closings of the period: sales, cash, card, number of days */
  register_cents?: number; register_cash_cents?: number; register_card_cents?: number; register_days?: number;
  income_net_cents: number;
  expenses_cents: number;
  expenses_net_cents: number;
  purchase_cents: number;
  subscription_cents: number;
  other_cents: number;
  profit_cents: number;
  vat_out_cents: number;
  vat_in_cents: number;
  vat_payable_cents: number;
  vat_in_not_deductible_cents: number;
  loan_received_cents: number;
  loan_repaid_cents: number;
}

export interface Client {
  id: number;
  company: string;
  contact: string;
  street: string;
  zip: string;
  city: string;
  country: string;
  email: string;
  phone: string;
  vat_id: string;
  /** routing number of a public authority for e-invoices (Leitweg-ID) */
  buyer_reference?: string;
  payment_days: number | null;
  language: InvoiceLang;
  notes: string;
  archived: number;
  invoice_count?: number;
  revenue_cents?: number;
  open_cents?: number;
  last_invoice?: string | null;
}

export interface ClientSnapshot {
  id?: number;
  customer_no?: string;
  company?: string;
  contact?: string;
  street?: string;
  zip?: string;
  city?: string;
  country?: string;
  email?: string;
  vat_id?: string;
  buyer_reference?: string;
}

export interface InvoiceItem {
  id: string;
  description: string;
  qty: number;
  unit: string;
  price_cents: number;
  tax_rate: number;
  total_cents: number;
}

export interface InvoiceListItem {
  id: number;
  kind: InvoiceKind;
  number: string | null;
  status: InvoiceStatus;
  client_id: number | null;
  client: ClientSnapshot;
  issue_date: string;
  due_date: string | null;
  title: string;
  net_cents: number;
  tax_cents: number;
  total_cents: number;
  related_id: number | null;
  cancelled_by_id: number | null;
  converted_to_id: number | null;
  paid_date: string | null;
}

export interface Invoice extends InvoiceListItem {
  service_from: string | null;
  service_to: string | null;
  language: InvoiceLang;
  tax_treatment: 'auto' | 'reverse_charge' | 'export';
  tax_mode: 'kleinunternehmer' | 'standard';
  items: InvoiceItem[];
  intro_text: string;
  outro_text: string;
  internal_note: string;
  cancel_reason: string;
  issued_at: string | null;
  pdf_file?: string | null;
  related: { id: number; kind: InvoiceKind; number: string | null; issue_date: string } | null;
  cancelledBy: { id: number; number: string; issue_date: string } | null;
  convertedTo: { id: number; kind?: InvoiceKind; number: string | null; status: InvoiceStatus } | null;
  /** documents made from this one (order confirmation → delivery note → invoice) */
  children?: { id: number; kind: InvoiceKind; number: string | null; status: InvoiceStatus; issue_date: string }[];
  /** payment reminders written for this invoice */
  dunnings?: DunningLetter[];
  recurring_id?: number | null;
  /** e-invoice (invoices and cancellations): data inside the PDF, XRechnung possible, what is missing for each */
  einvoice?: { ready: boolean; embedded: boolean; missing: string[]; xrechnung: boolean; xrechnungMissing: string[] } | null;
}

export interface Subscription {
  id: number;
  name: string;
  vendor: string;
  amount_cents: number;
  payment_method: PaymentMethod;
  folder: 'subscription' | 'other';
  interval: 'monthly' | 'quarterly' | 'yearly';
  start_ym: string;
  end_ym: string | null;
  active: number;
  notes: string;
}

export interface MonthData {
  ym: string;
  done_at: string | null;
  exported_at: string | null;
  note: string;
  monthEnd: string;
  taxMode: 'kleinunternehmer' | 'standard';
  invoices: (InvoiceListItem & { internal_note?: string })[];
  entries: Record<Folder, Entry[]>;
  subscriptions: (Subscription & { entry_id: number | null; has_file: boolean })[];
  loans: Loan[];
  totals: Totals;
  vat: { out: VatLine[]; in: VatLine[] };
  checks: {
    drafts: number; missingFiles: number; missingSubs: number; bankStatement: boolean;
    /** lines read from uploaded bank statement files, and outgoing ones without a receipt */
    bank?: { lines: number; missing: number };
    /** a shop with a register: working days without a closing (up to yesterday), Z reports missing, the month's file */
    register: { enabled: boolean; active: boolean; closings: number; missingZ: number; file: boolean; missingDays: string[] } | null;
    /** loans received without their contract */
    loanContracts: number;
  };
  openInvoices: { id: number; number: string; client: ClientSnapshot; issue_date: string; due_date: string; total_cents: number; overdue: boolean }[];
  /** a team member: what the owner did not open for them */
  hidden?: { folders: Folder[]; totals: boolean; invoices: boolean; export: boolean };
}

export interface PeriodTotals {
  income_cents: number; income_net_cents: number; expenses_cents: number; expenses_net_cents: number; profit_cents: number; vat_out_cents: number; vat_in_cents: number;
}

export interface Report {
  year: number;
  month: number | null;
  start: string;
  end: string;
  today: string;
  taxMode: 'kleinunternehmer' | 'standard';
  standardSince: string | null;
  totals: Totals;
  vat: { out: VatLine[]; in: VatLine[] };
  series: (PeriodTotals & { month: number; future: boolean })[];
  compare: (PeriodTotals & { key: 'prev' | 'lastYear' | 'prevYear'; year: number; month: number | null })[];
  clients: { name: string; cents: number; count: number }[];
  vendors: { name: string; cents: number; count: number }[];
  categories: { folder: 'purchase' | 'subscription' | 'other'; cents: number; count: number }[];
  receivables: { count: number; cents: number; overdue: number; overdue_cents: number };
  /** Germany's § 19 UStG check; null for companies in other countries */
  kleinunternehmer: {
    mode: string; year: number; next_year: number; current_cents: number; previous_year: number; previous_cents: number;
    limit_25k_cents: number; limit_100k_cents: number; start_year: number | null; start_year_auto: boolean;
    founding: boolean; beforeStart: boolean; status: 'ok' | 'warn' | 'next' | 'over'; reason: 'founding' | 'previous' | 'current' | 'next' | null;
  } | null;
  loans: { list: Loan[]; open_cents: number };
  counts: { invoices: number; stornos: number; entries: number };
}

export interface MailSettingsInfo {
  configured: boolean; user: string; imapHost: string; imapPort: number; smtpHost: string; smtpPort: number;
  fromName: string; signature: string; hasPassword: boolean;
  /** connected with the owner's sign-in at Microsoft instead of a password */
  oauth?: 'microsoft' | null;
}
/** GET /mail/detect: the provider behind an address and its servers (provider null = only a guess). */
export interface MailDetect {
  provider: { id: string; name: string; login: 'normal' | 'app' | 'enable' | 'mailpw' | 'oauth'; help: string; viaMx: boolean } | null;
  imapHost: string; imapPort: number; smtpHost: string; smtpPort: number; guessed: boolean;
}
export interface MailAddress { name: string; address: string }
export interface MailFolder { path: string; name: string; role: 'inbox' | 'sent' | 'drafts' | 'junk' | 'trash' | 'archive' | 'other'; unseen: number; total: number }
export interface MailListItem { uid: number; seen: boolean; flagged: boolean; answered: boolean; from: MailAddress[]; to: MailAddress[]; subject: string; date: string; size: number; attachment: boolean }
export interface MailList { folders: MailFolder[]; folder: MailFolder; items: MailListItem[]; total: number; page: number; pages: number }
export interface MailMessage {
  folder: string; uid: number; subject: string; from: MailAddress[]; to: MailAddress[]; cc: MailAddress[]; replyTo: MailAddress[];
  date: string; messageId: string; text: string; html: string | null; blockedImages: number;
  attachments: { index: number; filename: string; contentType: string; size: number }[];
  seen: boolean; flagged: boolean; answered: boolean;
}

/** One of the 24 official EU languages (invoice language). */
export type InvoiceLang = string;

export interface Settings {
  company: {
    name: string; owner: string; street: string; zip: string; city: string; country: string; phone: string; email: string;
    website: string; vatId: string; taxNumber: string; bankName: string; accountHolder: string; iban: string; bic: string;
  };
  /** timezone: the clock reminders ring by ('' = the country's usual one) */
  region: { country: string; currency: string; timezone?: string };
  /** shop with a cash register; reminder at reminderAt ('HH:MM') on the given weekdays (0 = Sunday) */
  register: { enabled: boolean; reminder: boolean; reminderAt: string; days: number[] };
  tax: { mode: 'kleinunternehmer' | 'standard'; defaultRate: number; standardSince: string; startYear: number | ''; smallBusinessRef: string };
  /** booking file for the accountant (Germany): chart of accounts, the accountant's numbers, own standard accounts */
  datev?: { skr: '03' | '04'; consultant: string; client: string; accounts: { purchase: string; subscription: string; other: string } };
  email: Record<string, string>;
  /** What the app needs to know about the company's country (from the server). */
  meta: {
    country: string; currency: string; rates: number[]; langs: InvoiceLang[]; countryLangs: string[];
    vatExample: string; idLabel: string; smallRef: string; notRegistered: boolean;
    /** the company's clock and the clocks its country has */
    timezone: string; zones: string[];
    countries: Record<string, { currency: string; rates: number[]; lang: InvoiceLang; vatExample: string; idLabel: string; smallRef: string; notRegistered: boolean; zones: string[] }>;
    currencies: string[];
  };
  invoice: {
    template: 'modern' | 'classic' | 'minimal';
    accentColor: string;
    font: 'inter' | 'manrope' | 'serif';
    logoPosition: 'left' | 'right' | 'center';
    logoSize: number;
    hasLogo: boolean;
    showQr: boolean;
    showBank: boolean;
    paymentDays: number;
    quoteValidDays: number;
    defaultLanguage: InvoiceLang;
    footerNote: string;
    /** intro/outro/quoteIntro/quoteOutro + language: introDe, introNl, … (all 24 languages, filled by the server) */
    [text: string]: string | number | boolean;
  };
  numbering: { invoicePrefix: string; quotePrefix: string; stornoPrefix: string; orderPrefix: string; deliveryPrefix: string; digits: number };
  units: string[];
  counters: { invoice: number; quote: number; storno: number; order: number; delivery: number };
  /** payment reminders: fees per level in cents, default interest, base rate, the 40 € flat fee, days */
  dunning: { fees: number[]; interest: boolean; baseRate: number; flatFee: boolean; deadlineDays: number; waitDays: number };
  counterYear: number;
}

export interface User {
  id: number;
  name: string;
  email: string;
  role?: 'owner' | 'member' | 'accountant';
  isAdmin?: boolean;
  /** the accountant: reads and downloads, changes nothing */
  readOnly?: boolean;
  /** the accountant's client companies and the one open now */
  companies?: { id: number; name: string }[];
  companyId?: number;
  /** In ADMIN_EMAILS, but the address is not confirmed yet (admin rights only after the e-mail link). */
  adminPending?: boolean;
  /** areas of the app this person may use (the owner: all of them) */
  permissions?: Permission[];
  /** signed up, but the link in the confirmation e-mail was not opened yet */
  needsVerify?: boolean;
  /** logs in with a code from an authenticator app as second step */
  twoFactor?: boolean;
}

export type Permission = 'receipts' | 'invoices' | 'clients' | 'income' | 'finance' | 'export' | 'documents' | 'reminders' | 'mail' | 'settings' | 'cashbook' | 'employees';

export interface TeamUser {
  id: number; name: string; email: string; role: 'owner' | 'member'; permissions: Permission[]; twoFactor: boolean; lang?: string; created_at?: string;
}
export interface Accountant { id: number; name: string; email: string; last_login_at: string | null; created_at: string; accepted: boolean }
export interface TeamInfo { max: number; areas: Permission[]; defaults: Permission[]; users: TeamUser[]; accountants: Accountant[]; maxAccountants: number }

export interface DunningLetter {
  id: number; level: 1 | 2 | 3; letter_date: string; deadline: string; open_cents: number; fee_cents: number; interest_cents: number; flat_cents: number;
  sent_at: string | null; sent_to: string;
}
export interface DunningState {
  overdueDays: number; lastLevel: number; lastDate: string | null; lastDeadline: string | null; lastSent: boolean;
  nextLevel: 1 | 2 | 3 | null; nextAt: string | null; ready: boolean; letters: number;
}
export interface DunningPlan {
  level: 1 | 2 | 3; business: boolean; letter_date: string; deadline: string; invoice_cents: number; earlier_fees_cents: number; fee_cents: number;
  flat_cents: number; interest_cents: number; interest_rate: number; interest_days: number; open_cents: number; title: string; intro: string; outro: string; lang: 'de' | 'en';
}

export interface RecurringInvoice {
  id: number; client_id: number | null; client: { id: number; company: string; contact: string; email: string } | null; title: string; items: InvoiceItem[];
  intro_text: string; outro_text: string; language: InvoiceLang; tax_treatment: 'auto' | 'reverse_charge' | 'export';
  interval: 'monthly' | 'quarterly' | 'halfyearly' | 'yearly'; next_date: string; end_date: string | null; service_period: boolean; auto_send: boolean; active: boolean;
  last: { id: number; number: string | null; issue_date: string; status: InvoiceStatus } | null; last_error: string; runs: number; total_cents: number; net_cents: number;
}

export interface CashLine {
  id: number; number: number; date: string; kind: 'opening' | 'in' | 'out' | 'reversal'; amount_cents: number; description: string; counterparty: string;
  category: string; category_label: string; vat_rate: number | null; receipt_no: string; reverses_id: number | null; reversed_by_id: number | null; reason: string;
  user_name: string | null; balance_cents: number;
}
export interface CashMonth {
  ym: string; opening_cents: number; closing_cents: number; in_cents: number; out_cents: number; lines: CashLine[];
  days: { date: string; closing_cents: number; counted_cents: number | null; closed_at: string; user_name: string | null }[];
  closedUntil: string | null; balance_cents: number; started: boolean; categories: { in: string[]; out: string[] };
}

export type Employment = 'fulltime' | 'parttime' | 'minijob' | 'student' | 'trainee' | 'other';
export interface EmployeeFile {
  id: number; employee_id: number; kind: 'contract' | 'payslip' | 'sick_note' | 'certificate' | 'other'; ym: string | null; title: string; original_name: string;
  mime: string; size: number; gross_cents: number | null; net_cents: number | null; employer_cost_cents: number | null; entry_id: number | null; ai_status: string; created_at: string;
}
export interface EmployeeMonth { employee_id: number; ym: string; hours: number | null; overtime: number | null; vacation_days: number | null; sick_days: number | null; bonus_cents: number | null; notes: string }
export interface Employee {
  id: number; first_name: string; last_name: string; name: string; position: string; employment: Employment; employment_label: string;
  start_date: string | null; probation_end: string | null; end_date: string | null; weekly_hours: number | null; salary_cents: number | null; hourly_cents: number | null;
  vacation_days: number | null; tax_class: string; tax_id: string; social_security_no: string; health_insurance: string; birth_date: string | null;
  email: string; phone: string; address: string; iban: string; notes: string; status: 'active' | 'left' | 'upcoming';
  vacation: { year: string; entitled: number; taken: number; left: number } | null; lastPayslip: string | null;
  files?: EmployeeFile[]; months?: EmployeeMonth[];
}

export type Access = 'trial' | 'active' | 'grace' | 'locked';

export interface TenantInfo {
  id: number;
  name: string;
  access: Access;
  reason: 'trial_over' | 'payment' | 'archived' | 'missing' | null;
  trialEndsAt: string;
  trialDaysLeft: number;
  subStatus: string;
  currentPeriodEnd: string | null;
  cancelAtPeriodEnd: boolean;
  status: string;
  /** the owner accepted the data-processing agreement in its current version */
  avvAccepted?: boolean;
}

export interface Operator {
  name: string;
  address: string;
  email: string;
  phone: string;
  representative: string;
  register: string;
  vatId: string;
}

export interface AuthState {
  user: User | null;
  tenant: TenantInfo | null;
  flags: {
    signup: boolean; billing: boolean; ai: boolean; pushKey: string; appName: string; supportEmail: string; price: string; operator?: Operator;
    emailVerification?: boolean; maxUsers?: number; microsoftMail?: boolean; avvVersion?: string;
  };
}

export type ReminderKind = 'appointment' | 'payment' | 'contract' | 'tax' | 'other';

export interface Reminder {
  id: number;
  title: string;
  notes: string;
  kind: ReminderKind;
  due_at: string;
  remind_before_min: number;
  repeat: 'none' | 'weekly' | 'monthly' | 'yearly';
  document_id: number | null;
  doc_title?: string | null;
  source: string;
  done_at: string | null;
}

export interface UpcomingItem {
  key: string;
  kind: ReminderKind | 'invoice';
  title: string;
  body: string;
  at: string;
  notifyAt: string;
  url: string;
  overdue: boolean;
  ref: { type: 'reminder' | 'invoice' | 'document' | 'entry'; id: number };
}

export type DocType = 'contract' | 'bill' | 'letter' | 'receipt' | 'other';

export interface SmartDoc {
  id: number;
  doc_type: DocType;
  category: string;
  title: string;
  counterparty: string;
  reference: string;
  start_date: string | null;
  end_date: string | null;
  notice_days: number | null;
  cancel_by: string | null;
  auto_renews: number | null;
  amount_cents: number | null;
  billing_interval: string | null;
  payment_due: string | null;
  status: 'active' | 'paid' | 'cancelled' | 'ended';
  ai_status: 'none' | 'pending' | 'done' | 'failed';
  original_name: string;
  mime: string | null;
  size: number;
  notes?: string;
  summary_ar?: string;
  summary_de?: string;
  important_dates?: { date: string; what: string }[];
  hasFile?: boolean;
  created_at: string;
}
