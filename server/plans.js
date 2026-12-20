// The three packages. Each one opens a fixed set of sections; a company without a package yet (the free days, or a
// server that sells one price only) has everything. Checked here for every request — the app hides what a package
// does not contain, but never decides it.
//
//   start    – invoices and quotes (with e-invoices), receipts (photo, upload), customers, reminders, reports, the
//              accountant's package (month, quarter, year) and the accountant's free login, the logbook of trips,
//              a few documents a month read by the AI, the owner and one more user
//   business – + receipts read by the AI, the contracts archive without a monthly number, order confirmations and
//              delivery notes, payment reminders, recurring invoices, the cash book, bank statements, the VAT return,
//              the company mailbox, the owner and three more users
//   team     – + staff, working time with the site check, the board of who is working where, workers logging the
//              trips of company cars from their phone, the owner and six more users
import { HttpError } from './util.js';

export const PLANS = ['start', 'business', 'team'];
const RANK = { start: 0, business: 1, team: 2 };

/** A section → the smallest package that contains it. Sections not listed here are in every package. */
export const FEATURE_PLAN = {
  // in every package (listed so the app keeps getting them in its list of sections)
  documents: 'start',
  export: 'start',
  team: 'start',
  trips: 'start',
  paperdocs: 'business',
  dunning: 'business',
  recurring: 'business',
  cashbook: 'business',
  bank: 'business',
  vat: 'business',
  mail: 'business',
  receiptai: 'business',
  employees: 'team',
  time: 'team',
};
export const FEATURES = Object.keys(FEATURE_PLAN);

const env = (k) => String(process.env[k] || '').trim();

/** The prices at Stripe: one per package and interval, and one per extra worker (a seat). */
export function priceIds() {
  return {
    start: { month: env('STRIPE_PRICE_START'), year: env('STRIPE_PRICE_START_YEAR') },
    business: { month: env('STRIPE_PRICE_BUSINESS'), year: env('STRIPE_PRICE_BUSINESS_YEAR') },
    team: { month: env('STRIPE_PRICE_TEAM'), year: env('STRIPE_PRICE_TEAM_YEAR') },
    worker: { month: env('STRIPE_PRICE_WORKER'), year: env('STRIPE_PRICE_WORKER_YEAR') },
  };
}

/** Packages are sold when all three monthly prices are set. Otherwise the server sells one price and everything. */
export function plansEnabled() {
  const p = priceIds();
  return Boolean(env('STRIPE_SECRET_KEY') && p.start.month && p.business.month && p.team.month);
}
/**
 * The three packages are SHOWN (website, subscription page) even before the prices exist at Stripe, so that
 * visitors see the offer from day one; nothing can be bought until plansEnabled(). SHOW_PACKAGES=0 goes back
 * to the one price.
 */
export const plansShown = () => plansEnabled() || env('SHOW_PACKAGES') !== '0';
/** Yearly prices and the seat price as shown: what is sold, or all of them while nothing is sold yet. */
export const yearlyShown = () => (plansEnabled() ? yearlyEnabled() : plansShown());
export const seatShown = (interval = 'month') => (plansEnabled() ? workerSeatsSold(interval) : plansShown());
export function yearlyEnabled() {
  const p = priceIds();
  return plansEnabled() && Boolean(p.start.year && p.business.year && p.team.year);
}
export const workerSeatsSold = (interval = 'month') => plansEnabled() && Boolean(priceIds().worker[interval === 'year' ? 'year' : 'month']);

/** Workers (people who only clock in and out) that the team package includes. */
export const includedWorkers = () => Math.max(0, Number(process.env.INCLUDED_WORKERS || 10));

/**
 * What the customer reads (the real amounts live at Stripe). All amounts are net; VAT is added at checkout.
 * `year` is what one year costs, `yearMonth` the same broken down to a month (what the price list shows).
 */
export function planLabels() {
  return {
    start: { month: env('PRICE_START_LABEL') || '19,99 €', year: env('PRICE_START_YEAR_LABEL') || '179,88 €', yearMonth: env('PRICE_START_YEAR_MONTH_LABEL') || '14,99 €' },
    business: { month: env('PRICE_BUSINESS_LABEL') || '49,99 €', year: env('PRICE_BUSINESS_YEAR_LABEL') || '479,88 €', yearMonth: env('PRICE_BUSINESS_YEAR_MONTH_LABEL') || '39,99 €' },
    team: { month: env('PRICE_TEAM_LABEL') || '99,99 €', year: env('PRICE_TEAM_YEAR_LABEL') || '999,90 €', yearMonth: env('PRICE_TEAM_YEAR_MONTH_LABEL') || '83,33 €' },
    worker: { month: env('PRICE_WORKER_LABEL') || '3 €', year: env('PRICE_WORKER_YEAR_LABEL') || '30 €' },
  };
}

const PAID = ['active', 'trialing', 'past_due'];

/**
 * The package that counts right now. Free days and servers without packages: everything. A running subscription:
 * what was bought (a subscription from before packages existed bought everything).
 */
export function planOf(tenant) {
  if (!tenant || !plansEnabled()) return 'team';
  if (PAID.includes(tenant.sub_status)) return PLANS.includes(tenant.plan) ? tenant.plan : 'team';
  return 'team';
}

export const planHas = (plan, feature) => !FEATURE_PLAN[feature] || RANK[FEATURE_PLAN[feature]] <= RANK[plan];
export const hasFeature = (tenant, feature) => planHas(planOf(tenant), feature);
export const featuresOf = (tenant) => FEATURES.filter((f) => hasFeature(tenant, f));

const NOT_IN_PLAN = 'هالقسم مو ضمن باقتك الحالية';
export function assertFeature(req, feature) {
  if (!hasFeature(req.tenant, feature)) throw new HttpError(403, NOT_IN_PLAN);
}

const USERS_DEFAULT = { start: 2, business: 4, team: 7 };
/** Office users of a package, the owner included (accountants and workers are not counted): 2, 4 and 7. */
export function usersOfPlan(plan) {
  const own = Number(env(`MAX_USERS_${String(plan).toUpperCase()}`));
  return Math.max(1, Number.isFinite(own) && own > 0 ? Math.floor(own) : USERS_DEFAULT[plan] || USERS_DEFAULT.team);
}
export function maxUsers(tenant) {
  // a server that sells one price only keeps its own number
  if (!plansEnabled()) return Math.max(1, Number(process.env.MAX_USERS_PER_COMPANY || 3));
  return usersOfPlan(planOf(tenant));
}

/**
 * Documents a month the AI works on (reads, translates, answers about, writes a reply to) in the smallest package.
 * null = no number of its own (the monthly token allowance of every company still applies).
 */
export function aiDocLimit(tenant) {
  if (planOf(tenant) !== 'start') return null;
  const n = Number(env('AI_DOCS_START') || 5);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : 5;
}

/** How many workers may have a login: the included ones plus the seats bought. */
export function workerLimit(tenant) {
  if (!plansEnabled()) return Math.max(0, Number(process.env.MAX_WORKERS || 200));
  if (!hasFeature(tenant, 'time')) return 0;
  // the free days come with the included workers; seats are bought with the package
  return includedWorkers() + Math.max(0, Number(tenant.worker_seats || 0));
}

// Which request belongs to which section: [path below /api, feature]. The first match counts; null = always open.
const RULES = [
  [/^\/documents(\/|$)/, 'documents'],
  [/^\/ai\/(translate|translation|chat|reply)$/, 'documents'],
  [/^\/ai\/receipt$/, 'receiptai'],
  [/^\/trips(\/|$)/, 'trips'],
  [/^\/dunning(\/|$)/, 'dunning'],
  [/^\/recurring(\/|$)/, 'recurring'],
  [/^\/cashbook(\/|$)/, 'cashbook'],
  [/^\/bank(\/|$)/, 'bank'],
  [/^\/ustva(\/|$)/, 'vat'],
  [/^\/months\/[^/]+\/(export|summary\.pdf|documents|datev)(\/|$)/, 'export'],
  [/^\/datev(\/|$)/, 'export'],
  // the little number on the menu asks here on every page: no mailbox, no number
  [/^\/mail\/unread$/, null],
  [/^\/mail(\/|$)/, 'mail'],
  [/^\/employees(\/|$)/, 'employees'],
  [/^\/time(\/|$)/, 'time'],
];

export function featureOfPath(path) {
  for (const [re, feature] of RULES) if (re.test(path)) return feature;
  return null;
}

/** Express middleware under /api, after the company is known and after the pages that always work (billing). */
export function planGuard(req, _res, next) {
  const feature = featureOfPath(req.path);
  if (feature && !hasFeature(req.tenant, feature)) return next(new HttpError(403, NOT_IN_PLAN));
  next();
}
