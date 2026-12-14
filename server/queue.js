// A waiting line for heavy work: the accountant's package, backups, report PDFs, restoring a backup.
// The server answers every company from one process, so a big export must never hold up everybody else:
//  - one heavy job per company at a time, a few on the whole server (HEAVY_CONCURRENCY, default 2)
//  - the others wait their turn in order; a line that is too long or a wait that is too long answers "busy, try again"
//  - long loops inside a job hand the processor back between steps (`breathe`), so normal requests keep being answered
import { HttpError } from './util.js';

const MAX_RUNNING = Math.max(1, Number(process.env.HEAVY_CONCURRENCY || 2));
const MAX_WAITING = Math.max(1, Number(process.env.HEAVY_QUEUE || 30));
const MAX_WAITING_PER_TENANT = 3;
const MAX_WAIT_MS = Math.max(1000, Number(process.env.HEAVY_WAIT_SECONDS || 90) * 1000);

let running = 0;
const runningTenants = new Set();
/** [{ tenant, resolve, reject, timer }] in the order they arrived */
const waiting = [];

const BUSY = 'الخادم مشغول بعملية كبيرة هلق. جرّب بعد دقيقة';

function startNext() {
  for (let i = 0; i < waiting.length && running < MAX_RUNNING; i++) {
    const w = waiting[i];
    if (runningTenants.has(w.tenant)) continue;
    waiting.splice(i, 1);
    i--;
    clearTimeout(w.timer);
    running++;
    runningTenants.add(w.tenant);
    w.resolve();
  }
}

function release(tenant) {
  running = Math.max(0, running - 1);
  runningTenants.delete(tenant);
  startNext();
}

/** Waits for a free place. Returns the function that gives the place back (safe to call more than once). */
export function acquireHeavy(tenant) {
  const key = tenant ?? 'platform';
  if (waiting.length >= MAX_WAITING || waiting.filter((w) => w.tenant === key).length >= MAX_WAITING_PER_TENANT) {
    return Promise.reject(new HttpError(503, BUSY));
  }
  return new Promise((resolve, reject) => {
    let done = false;
    const give = () => { if (!done) { done = true; release(key); } };
    const w = { tenant: key, resolve: () => resolve(give), reject, timer: null };
    w.timer = setTimeout(() => {
      const i = waiting.indexOf(w);
      if (i >= 0) waiting.splice(i, 1);
      reject(new HttpError(503, BUSY));
    }, MAX_WAIT_MS);
    w.timer.unref?.();
    waiting.push(w);
    startNext();
  });
}

/** Runs fn in the line (jobs outside a request). */
export async function runHeavy(tenant, fn) {
  const give = await acquireHeavy(tenant);
  try {
    return await fn();
  } finally {
    give();
  }
}

/**
 * Express middleware: the request waits for its turn, and gives the place back when its answer is finished
 * (also when the browser goes away in between).
 */
export function heavy() {
  return (req, res, next) => {
    acquireHeavy(req.tenant?.id).then((give) => {
      res.on('finish', give);
      res.on('close', give);
      next();
    }, next);
  };
}

/** Hands the processor back to waiting requests for a moment (between the steps of a long loop). */
export const breathe = () => new Promise((r) => setImmediate(r));

export const heavyState = () => ({ running, waiting: waiting.length, max: MAX_RUNNING });
