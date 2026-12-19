// The three packages. Each one opens a fixed set of sections; a company without a package yet (the free days, or a
// server that sells one price only) has everything. Checked here for every request — the app hides what a package
// does not contain, but never decides it.
//
//   start    – invoices and quotes (with e-invoices), receipts read by the AI, customers, reminders, the accountant
//   business – + order confirmations and delivery notes, payment reminders, recurring invoices, the cash book, bank
//              statements, the VAT return, the accountant's package, the company mailbox, the contracts archive,
//              three users
//   team     – + staff, working time with the site check, the board of who is working where
import { HttpError } from './util.js';

export const PLANS = ['start', 'business', 'team'];
const RANK = { start: 0, business: 1, team: 2 };

/** A section → the smallest package that contains it. Sections not listed here are in every package. */
export const FEATURE_PLAN = {
  documents: 'business',
  paperdocs: 'business',
  dunning: 'business',
  recurring: 'business',
  cashbook: 'business',
  bank: 'business',
  vat: 'business',
  export: 'business',
  mail: 'business',
  team: 'business',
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
export function yearlyEnabled() {
  const p = priceIds();
  return plansEnabled() && Boolean(p.start.year && p.business.year && p.team.year);
}
export const workerSeatsSold = (interval = 'month') => plansEnabled() && Boolean(priceIds().worker[interval === 'year' ? 'year' : 'month']);

/** Workers (people who only clock in and out) that the team package includes. */
export const includedWorkers = () => Math.max(0, Number(process.env.INCLUDED_WORKERS || 10));

/** What the customer reads (the real amounts live at Stripe). */
export function planLabels() {
  return {
    start: { month: env('PRICE_START_LABEL') || '19 €', year: env('PRICE_START_YEAR_LABEL') || '190 €' },
    business: { month: env('PRICE_BUSINESS_LABEL') || '49 €', year: env('PRICE_BUSINESS_YEAR_LABEL') || '490 €' },
    team: { month: env('PRICE_TEAM_LABEL') || '99 €', year: env('PRICE_TEAM_YEAR_LABEL') || '990 €' },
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

/** Office users (owner and team members; accountants and workers are not counted). */
export function maxUsers(tenant) {
  const most = Math.max(1, Number(process.env.MAX_USERS_PER_COMPANY || 3));
  return hasFeature(tenant, 'team') ? most : 1;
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
  [/^\/ai\/(translate|translation|chat)$/, 'documents'],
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
