import fs from 'node:fs';
import { db, reenter, currentContext } from './db.js';
import { getSettings } from './settings.js';
import { localeFor, countryOf, currencyOf, zoneOf } from './countries.js';

/** Time zone of the platform itself (its daily jobs). Every company has its own: companyZone(). */
export const PLATFORM_ZONE = process.env.APP_TIMEZONE || 'Europe/Berlin';

export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

/**
 * Route handler wrapper. Body parsers like multer call `next` from stream events, which run outside the request's
 * async context — so the handler re-enters the company's context from the request before it touches the database.
 */
export const wrap = (fn) => (req, res, next) => {
  const run = () => {
    try {
      const r = fn(req, res, next);
      if (r && typeof r.catch === 'function') r.catch(next);
    } catch (e) {
      next(e);
    }
  };
  if (req.tenantCtx) reenter(req.tenantCtx, run);
  else run();
};

// Only these are shown in the browser; anything else (whatever a backup claims) is a download, never a web page
const INLINE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/heic', 'image/heif', 'application/pdf']);

/** Sends a stored file. `p` comes from storedPath() (null = unsafe name). A read error ends this answer, never the server. */
export function sendStoredFile(res, p, { mime, name, download = false }) {
  let st = null;
  try { st = p ? fs.statSync(p) : null; } catch { st = null; }
  if (!st?.isFile()) throw new HttpError(404, 'الملف مو موجود');
  const type = INLINE_TYPES.has(mime) ? mime : 'application/octet-stream';
  const inline = !download && type !== 'application/octet-stream';
  res.type(type);
  res.setHeader('Content-Length', st.size);
  res.setHeader('Cache-Control', 'private, max-age=86400');
  res.setHeader('Content-Disposition', `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(name || 'datei')}`);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  const stream = fs.createReadStream(p);
  stream.on('error', (e) => {
    console.error('[file]', e.message);
    res.destroy(e);
  });
  stream.pipe(res);
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const YM_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

export function isDate(s) {
  if (typeof s !== 'string' || !DATE_RE.test(s)) return false;
  const d = new Date(s + 'T00:00:00Z');
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}
export function assertDate(s, field = 'date') {
  if (!isDate(s)) throw new HttpError(400, `تاريخ غير صحيح: ${field}`);
  return s;
}
export function assertYm(s) {
  if (typeof s !== 'string' || !YM_RE.test(s)) throw new HttpError(400, 'شهر غير صحيح');
  return s;
}
export function monthRange(ym) {
  const [y, m] = ym.split('-').map(Number);
  const start = `${ym}-01`;
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return { start, end: `${ym}-${String(last).padStart(2, '0')}` };
}
const dayFormats = new Map();
/** Today ('YYYY-MM-DD') by the company's clock (outside a company: the platform's). */
export function todayLocal(tz = companyZone()) {
  let f = dayFormats.get(tz);
  if (!f) dayFormats.set(tz, (f = new Intl.DateTimeFormat('en-CA', { timeZone: tz })));
  return f.format(new Date());
}
export function addDays(date, days) {
  const d = new Date(date + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + Number(days || 0));
  return d.toISOString().slice(0, 10);
}

export function str(v, max = 500) {
  if (v === undefined || v === null) return '';
  return String(v).slice(0, max).trim();
}
export function toCents(v) {
  if (typeof v === 'number') return Math.round(v * 100);
  if (typeof v === 'string') {
    let s = v.trim().replace(/\s|€/g, '');
    if (s.includes(',') && s.includes('.')) s = s.replace(/\./g, '').replace(',', '.');
    else s = s.replace(',', '.');
    const n = Number(s);
    if (Number.isFinite(n)) return Math.round(n * 100);
  }
  return 0;
}
export function intOrNull(v) {
  const n = parseInt(v, 10);
  return Number.isFinite(n) ? n : null;
}

/** Country and currency of the company of this request (read once per request). */
export function moneyContext() {
  const c = currentContext();
  if (c && c.money) return c.money;
  let m = { country: 'DE', currency: 'EUR', tz: PLATFORM_ZONE };
  try {
    if (c) { const s = getSettings(); m = { country: countryOf(s), currency: currencyOf(s), tz: zoneOf(s) }; }
  } catch { /* no company database here */ }
  if (c) c.money = m;
  return m;
}
/** The company's time zone (reminders, "today"); outside a company the platform's. */
export const companyZone = () => moneyContext().tz || PLATFORM_ZONE;
// Narrow no-break spaces (French, Swiss numbers) are not in the PDF fonts: use the normal no-break space.
const nb = (s) => s.replace(/\u202f/g, '\u00a0');

/** Amount in the company's currency, written the way the language does it ("1.234,50 €", "€1,234.50", "1 234,50 kr."). */
export function fmtEur(cents, lang = 'de', money = moneyContext()) {
  const v = (cents || 0) / 100;
  // always cents, also for forints and crowns: the sums on the paper must add up
  return nb(new Intl.NumberFormat(localeFor(lang, money.country), { style: 'currency', currency: money.currency || 'EUR', minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(v));
}
/** A VAT rate in the language's style: "19 %", "21%", "8,1 %". */
export function fmtRate(rate, lang = 'de', money = moneyContext()) {
  return nb(new Intl.NumberFormat(localeFor(lang, money.country), { style: 'percent', maximumFractionDigits: 2 }).format((Number(rate) || 0) / 100));
}
/** A quantity in the language's style ("1,5", "1.5"). */
export function fmtQty(n, lang = 'de', money = moneyContext()) {
  return nb(new Intl.NumberFormat(localeFor(lang, money.country), { maximumFractionDigits: 3 }).format(n));
}
export function fmtNum(cents) {
  return new Intl.NumberFormat('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format((cents || 0) / 100);
}
export function fmtDate(iso, lang = 'de', money = moneyContext()) {
  if (!iso) return '';
  const [y, m, d] = iso.split('-');
  if (lang === 'de') return `${d}.${m}.${y}`;
  if (lang === 'en' && money.country === 'DE') return `${d}/${m}/${y}`;
  const dt = new Date(Date.UTC(Number(y), Number(m) - 1, Number(d)));
  if (Number.isNaN(dt.getTime())) return iso;
  const out = nb(new Intl.DateTimeFormat(localeFor(lang, money.country), { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'UTC' }).format(dt));
  return lang === 'bg' ? out.replace(/\s*г\.$/, '') : out; // "11.12.2026 г." → "11.12.2026"
}

export function audit(req, action, entity, entityId, details = '') {
  db.prepare('INSERT INTO audit_log (user_id, user_name, action, entity, entity_id, details) VALUES (?,?,?,?,?,?)')
    .run(req?.user?.id ?? null, req?.user?.name ?? null, action, entity, entityId ?? null,
      typeof details === 'string' ? details : JSON.stringify(details));
}

export function safeFileName(s, max = 60) {
  return String(s || '')
    .normalize('NFKD')
    .replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/Ä/g, 'Ae').replace(/Ö/g, 'Oe').replace(/Ü/g, 'Ue').replace(/ß/g, 'ss')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^\w\-.,؀-ۿ ]+/g, '')
    .replace(/\s+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^[_.]+|[_.]+$/g, '')
    .slice(0, max) || 'Beleg';
}

export function validIban(iban) {
  const s = String(iban || '').replace(/\s/g, '').toUpperCase();
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{10,30}$/.test(s)) return false;
  const r = s.slice(4) + s.slice(0, 4);
  let rem = 0;
  for (const ch of r) {
    const code = /[A-Z]/.test(ch) ? String(ch.charCodeAt(0) - 55) : ch;
    for (const c of code) rem = (rem * 10 + Number(c)) % 97;
  }
  return rem === 1;
}

/**
 * One cell. A text that starts like a formula (= + - @, as a supplier name could) gets a ' in front, so Excel shows it
 * as text instead of running it (CSV injection); numbers like "-12,50" stay numbers.
 */
export function csvEscape(v) {
  let s = String(v ?? '');
  if (/^[=+\-@\t\r]/.test(s) && !/^-?[\d.]*\d(,\d+)?$/.test(s)) s = `'${s}`;
  return /[;"\n\r\t]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
