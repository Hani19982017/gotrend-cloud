// Team members see only what the company's owner allows. The owner always sees everything.
// One list of areas (the same names the app shows as switches), one table of which request needs which area,
// and the folders of receipts that belong to an area. Checked on the server for every request; the app hides what
// a member may not open, but never decides it.
import { HttpError } from './util.js';
import { logSecurity } from './security-log.js';

/**
 * receipts  – receipts and expenses (purchases, fixed costs, other, bank statements), their files, the trash
 * invoices  – invoices, quotes, cancellations and sending them
 * clients   – the customer list with what each customer bought
 * income    – other income and the cash register's daily closings
 * finance   – totals, profit, VAT, reports, loans
 * export    – the accountant's package and the booking file
 * documents – contracts and letters (smart archive, AI)
 * reminders – reminders and appointments
 * mail      – the company's mailbox
 * settings  – company data, tax, invoice design, mailbox connection
 * cashbook  – the cash book (cash in and out, closing the day)
 * employees – the staff: their files, payslips, hours and absences (salaries: sensitive)
 * time      – working time: who works where, the sites, the plan, the time sheets (sensitive: where people were)
 * trips     – the logbook of trips: the company's cars and every trip (who drove where and when)
 */
export const PERMISSIONS = ['receipts', 'invoices', 'clients', 'income', 'finance', 'export', 'documents', 'reminders', 'mail', 'settings', 'cashbook', 'employees', 'time', 'trips'];
/** What a new team member starts with when the owner changes nothing: day-to-day work, no figures. */
export const DEFAULT_MEMBER_PERMISSIONS = ['receipts', 'invoices', 'clients', 'documents', 'reminders', 'cashbook', 'trips'];
/**
 * The accountant reads and downloads everything the books are made of: never the mailbox, the contracts archive,
 * the reminders or the settings, and never changes anything (see permissionGuard).
 */
export const ACCOUNTANT_PERMISSIONS = ['receipts', 'invoices', 'clients', 'income', 'finance', 'export', 'cashbook', 'employees', 'trips'];

export const FOLDER_PERMISSION = {
  purchase: 'receipts', subscription: 'receipts', other: 'receipts', bank: 'receipts',
  income: 'income', register: 'income',
  loan: 'finance',
};

/** A list from the app or the database → known areas only, each once. */
export function cleanPermissions(input) {
  let list = input;
  if (typeof list === 'string') { try { list = JSON.parse(list); } catch { list = []; } }
  if (!Array.isArray(list)) return [];
  return PERMISSIONS.filter((p) => list.includes(p));
}

/**
 * The areas of a user row of the platform database. Owners: all. Members created before permissions existed
 * (permissions IS NULL) keep what they had: all areas.
 */
export function permissionsOf(user) {
  if (!user) return [];
  // a worker only clocks in and out and sees their own hours: no area of the company at all
  if (user.role === 'worker') return [];
  if (user.role === 'accountant') return [...ACCOUNTANT_PERMISSIONS];
  if (user.role === 'owner' || user.permissions === null || user.permissions === undefined) return [...PERMISSIONS];
  return cleanPermissions(user.permissions);
}

export const isOwner = (req) => req.user?.role === 'owner';
export const isAccountant = (req) => req.user?.role === 'accountant';
export const isWorker = (req) => req.user?.role === 'worker';
export const can = (req, perm) => isOwner(req) || !!req.user?.perms?.has(perm);
export const canAny = (req, ...perms) => perms.some((p) => can(req, p));
export const canFolder = (req, folder) => can(req, FOLDER_PERMISSION[folder] || 'receipts');
/** The receipt folders this person may see. */
export const allowedFolders = (req) => Object.keys(FOLDER_PERMISSION).filter((f) => canFolder(req, f));

const DENIED = 'ما عندك صلاحية لهالقسم. اطلبها من صاحب الحساب';
export const denied = () => new HttpError(403, DENIED);
export function assertCan(req, ...perms) {
  if (!canAny(req, ...perms)) throw denied();
}
export function assertFolder(req, folder) {
  if (!canFolder(req, folder)) throw denied();
}
export function assertOwner(req) {
  if (!isOwner(req)) throw new HttpError(403, 'بس صاحب الحساب فيه يعمل هالشي');
}

const OWNER = Symbol('owner');
const OPEN = Symbol('open'); // every member; the route itself narrows the answer (folders, lists)
const any = (...p) => ({ any: p });
const all = (...p) => ({ all: p });

/**
 * Which area a request needs: [method or '*', path below /api, rule]. The first match counts.
 * Paths not listed here are open to every member of the company (account, push, billing status, AI usage …);
 * owner-only actions there are checked by their own routes.
 */
const RULES = [
  ['*', /^\/invoices(\/|$)/, 'invoices'],
  ['*', /^\/recurring(\/|$)/, 'invoices'],
  ['*', /^\/dunning(\/|$)/, 'invoices'],
  ['*', /^\/cashbook(\/|$)/, 'cashbook'],
  ['*', /^\/employees(\/|$)/, 'employees'],
  ['*', /^\/time(\/|$)/, 'time'],
  ['*', /^\/trips(\/|$)/, 'trips'],
  ['*', /^\/einvoice(\/|$)/, 'receipts'],
  // bank lines show the money that came in: the figures area
  ['*', /^\/bank(\/|$)/, 'finance'],
  ['*', /^\/reports(\/|$)/, 'finance'],
  ['*', /^\/ustva(\/|$)/, 'finance'],
  ['*', /^\/loans$/, 'finance'],
  ['*', /^\/months\/[^/]+\/(export|summary\.pdf|documents|datev)(\/|$)/, 'export'],
  ['*', /^\/datev(\/|$)/, 'export'],
  ['*', /^\/periods(\/|$)/, 'export'],
  ['*', /^\/backup(\/|$)/, OWNER],
  ['*', /^\/audit$/, OWNER],
  ['*', /^\/documents(\/|$)/, 'documents'],
  ['*', /^\/ai\/zbon$/, 'income'],
  ['*', /^\/ai\/(translate|translation|chat|reply)$/, 'documents'],
  ['*', /^\/ai\/receipt$/, 'receipts'],
  ['*', /^\/reminders\/upcoming$/, OPEN],
  ['*', /^\/reminders(\/|$)/, 'reminders'],
  ['*', /^\/mail\/unread$/, OPEN],
  ['*', /^\/mail\/(settings|providers|detect|test|test-send|oauth)(\/|$)/, 'settings'],
  ['*', /^\/mail\/attachment-to-entry$/, all('mail', 'receipts')],
  ['*', /^\/mail(\/|$)/, 'mail'],
  // writing an invoice needs the customer list and a new customer now and then
  ['GET', /^\/clients(\/|$)/, any('clients', 'invoices')],
  ['POST', /^\/clients$/, any('clients', 'invoices')],
  ['*', /^\/clients(\/|$)/, 'clients'],
  // every screen needs the company's settings (currency, VAT rates, units) and its logo; changing them is an area
  ['GET', /^\/settings(\/logo)?$/, OPEN],
  ['*', /^\/settings(\/|$)/, 'settings'],
  ['*', /^\/subscriptions(\/|$)/, 'receipts'],
  ['*', /^\/vendors$/, any('receipts', 'income', 'finance')],
  // receipts: the route checks the folder of each receipt
  ['*', /^\/(entries|files|trash)(\/|$)/, any('receipts', 'income', 'finance')],
  ['GET', /^\/months\/[^/]+$/, OPEN],
  ['GET', /^\/overview$/, OPEN],
  ['*', /^\/months\/[^/]+\/(done|note)$/, any('receipts', 'export')],
];

export function ruleFor(method, path) {
  for (const [m, re, rule] of RULES) {
    if ((m === '*' || m === method) && re.test(path)) return rule;
  }
  return OPEN;
}

// What an accountant may still send: logging out and the phone's notification switch (everything else only reads)
const ACCOUNTANT_WRITES = [/^\/push\/(subscribe|unsubscribe)$/];
const READ_ONLY = 'المحاسب بيقدر يشوف وينزّل بس، ما بيقدر يغيّر شي';
// A worker's login reaches their own clock and nothing else of the company
const WORKER_PATHS = [/^\/time\/me(\/|$)/, /^\/trips\/me(\/|$)/, /^\/push\/(key|subscribe|unsubscribe)$/];

/** Express middleware under /api, after the user and the company are known. */
export function permissionGuard(req, _res, next) {
  if (!req.user) return next();
  if (isWorker(req)) {
    if (WORKER_PATHS.some((re) => re.test(req.path))) return next();
    logSecurity('denied', { email: req.user.email, ip: req.ip, userId: req.user.id, tenantId: req.user.tenantId, detail: `worker ${req.method} ${req.path}`.slice(0, 200) });
    return next(denied());
  }
  // the clock of a worker belongs to workers (an owner has no employee file to clock in with)
  if (/^\/(time|trips)\/me(\/|$)/.test(req.path)) return next(denied());
  if (isOwner(req)) return next();
  if (isAccountant(req) && !['GET', 'HEAD'].includes(req.method) && !ACCOUNTANT_WRITES.some((re) => re.test(req.path))) {
    logSecurity('denied', { email: req.user.email, ip: req.ip, userId: req.user.id, tenantId: req.user.tenantId, detail: `accountant ${req.method} ${req.path}`.slice(0, 200) });
    return next(new HttpError(403, READ_ONLY));
  }
  const rule = ruleFor(req.method, req.path);
  if (rule === OPEN) return next();
  if (rule === OWNER) return next(new HttpError(403, 'بس صاحب الحساب فيه يعمل هالشي'));
  const ok = typeof rule === 'string' ? can(req, rule) : rule.any ? canAny(req, ...rule.any) : rule.all.every((p) => can(req, p));
  if (!ok) logSecurity('denied', { email: req.user.email, ip: req.ip, userId: req.user.id, tenantId: req.user.tenantId, detail: `${req.method} ${req.path}`.slice(0, 200) });
  next(ok ? undefined : denied());
}

/** Which area a line of the notification plan belongs to (by its key, see reminders.js). */
export function permissionOfScheduleKey(key) {
  const k = String(key || '');
  if (k.startsWith('inv')) return 'invoices';
  if (k.startsWith('doc-')) return 'documents';
  if (k.startsWith('loan:')) return 'finance';
  if (k.startsWith('reg:')) return 'income';
  if (k.startsWith('emp')) return 'employees';
  if (k.startsWith('time')) return 'time';
  if (k.startsWith('cash')) return 'cashbook';
  if (k.startsWith('rec:')) return 'invoices';
  return 'reminders';
}
