import type { Folder, PaymentMethod, InvoiceStatus, InvoiceKind } from './types';
import { lang, tr, dateLocale } from './i18n';

/** Month names in the UI language (Levantine Arabic names or German). */
export const MONTHS_AR = [tr('كانون الثاني'), tr('شباط'), tr('آذار'), tr('نيسان'), tr('أيار'), tr('حزيران'), tr('تموز'), tr('آب'), tr('أيلول'), tr('تشرين الأول'), tr('تشرين الثاني'), tr('كانون الأول')];

// Amounts are shown in the company's currency (EUR, CHF, DKK, …). The last one is remembered on the phone so the
// first screen after opening the app does not flash euros for a Danish company.
const CUR_KEY = 'gt-currency';
let currency = (() => { try { return localStorage.getItem(CUR_KEY) || 'EUR'; } catch { return 'EUR'; } })();
const makeFmt = (c: string) => {
  try { return new Intl.NumberFormat('de-DE', { style: 'currency', currency: c, minimumFractionDigits: 2, maximumFractionDigits: 2 }); }
  catch { return new Intl.NumberFormat('de-DE', { style: 'currency', currency: 'EUR' }); }
};
let eur = makeFmt(currency);
export function setCurrency(c: string | null | undefined) {
  if (!c || c === currency) return;
  currency = c;
  eur = makeFmt(c);
  try { localStorage.setItem(CUR_KEY, c); } catch { /* private mode */ }
}
export const currentCurrency = () => currency;
/** "€", "CHF", "kr.", "zł" … for labels next to amount fields */
export function currencySymbol(c = currency) {
  try {
    return new Intl.NumberFormat('de-DE', { style: 'currency', currency: c }).formatToParts(1).find((p) => p.type === 'currency')?.value || c;
  } catch { return c; }
}
export const fmtEur = (cents: number | null | undefined) => eur.format((cents || 0) / 100);
/** A VAT rate as people write it: "19 %", "8,1 %" */
// wrapped in invisible left-to-right marks, so "21 %" does not turn into "% 21" inside Arabic text
export const fmtRate = (r: number) => `\u2066${String(r).replace('.', ',')} %\u2069`;
export const fmtDate = (iso?: string | null) => {
  if (!iso) return '';
  const [y, m, d] = iso.slice(0, 10).split('-');
  return `${d}.${m}.${y}`;
};
export const fmtDayMonth = (iso?: string | null) => {
  if (!iso) return '';
  const [, m, d] = iso.slice(0, 10).split('-');
  if (lang === 'ar') return `${Number(d)} ${MONTHS_AR[Number(m) - 1]}`;
  if (lang === 'de') return `${Number(d)}. ${MONTHS_AR[Number(m) - 1]}`;
  // every other language orders day and month its own way
  try { return new Intl.DateTimeFormat(dateLocale, { day: 'numeric', month: 'long', timeZone: 'UTC' }).format(new Date(Date.UTC(2024, Number(m) - 1, Number(d), 12))); } catch { return `${Number(d)} ${MONTHS_AR[Number(m) - 1]}`; }
};

// The company's clock (from its country): "today" and the times of reminders follow it, not the phone's own zone.
let zone = 'Europe/Berlin';
export function setTimeZone(tz: string | null | undefined) {
  if (!tz || tz === zone) return;
  try {
    new Intl.DateTimeFormat('en', { timeZone: tz });
    zone = tz;
  } catch { /* zone unknown to this browser: keep the last one */ }
}
export const timeZone = () => zone;
/** The phone's or computer's own time zone ('' when the browser does not say). */
export function deviceZone() {
  try { return Intl.DateTimeFormat().resolvedOptions().timeZone || ''; } catch { return ''; }
}
export function todayIso() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: zone }).format(new Date());
}
/** A moment saved in UTC ('2026-12-11 19:05:00' or ISO) as date and time by the company's clock. */
export function fmtDateTime(utc: string) {
  const d = new Date(/[zZ]|[+-]\d\d:?\d\d$/.test(utc) ? utc : utc.replace(' ', 'T') + 'Z');
  if (Number.isNaN(d.getTime())) return utc;
  return new Intl.DateTimeFormat('de-DE', { timeZone: zone, day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }).format(d);
}
/** The time now by a zone's clock ("20:15"). */
export function timeNowIn(tz = zone) {
  try {
    return new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date());
  } catch {
    return '';
  }
}
/** Places for the countries with two clocks (islands); other countries just show their name. */
export function zoneLabel(tz: string) {
  const names: Record<string, string> = {
    'Europe/Madrid': tr('البر الإسباني (مدريد)'),
    'Atlantic/Canary': tr('جزر الكناري'),
    'Europe/Lisbon': tr('البر البرتغالي وماديرا (لشبونة)'),
    'Atlantic/Azores': tr('جزر الأزور'),
  };
  return names[tz] || tz.split('/').pop()!.replace(/_/g, ' ');
}
export function currentYm() {
  return todayIso().slice(0, 7);
}
export function shiftYm(ym: string, delta: number) {
  const [y, m] = ym.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1 + delta, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}
export function ymLabel(ym: string) {
  const [y, m] = ym.split('-').map(Number);
  return `${MONTHS_AR[m - 1]} ${y}`;
}
export function ymRange(ym: string) {
  const [y, m] = ym.split('-').map(Number);
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return { start: `${ym}-01`, end: `${ym}-${String(last).padStart(2, '0')}` };
}
/** Default date for a new entry: today if inside the viewed month, otherwise the 1st. */
export function defaultDateFor(ym?: string | null) {
  const t = todayIso();
  if (!ym || t.startsWith(ym)) return t;
  return ymRange(ym).end < t ? ymRange(ym).end : `${ym}-01`;
}

export function parseAmount(v: string): number | null {
  // spaces and any currency sign or code (€, CHF, kr., zł, Kč, Ft …) are not part of the number
  let s = (v || '').trim().replace(/[^\d٠-٩٫,.\-]/g, '');
  if (!s) return null;
  // Arabic-Indic digits → Latin
  s = s.replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d))).replace(/٫/g, ',');
  if (s.includes(',') && s.includes('.')) s = s.replace(/\./g, '').replace(',', '.');
  else s = s.replace(',', '.');
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}
export const centsToInput = (c: number) => (c ? (c / 100).toFixed(2).replace('.', ',') : '');

export const FOLDERS: { key: Folder; label: string; short: string; hint: string }[] = [
  { key: 'purchase', label: tr('المشتريات'), short: tr('مشتريات'), hint: tr('كل شي اشتريتو بالبطاقة أو كاش') },
  { key: 'subscription', label: tr('الاشتراكات والمصاريف الثابتة'), short: tr('اشتراك'), hint: tr('كلاود، برامج، إيجار، هاتف') },
  { key: 'other', label: tr('مصاريف تانية'), short: tr('مصروف آخر'), hint: tr('بنزين، سفر، مطاعم عمل') },
  { key: 'income', label: tr('دخل من فاتورة خارجية'), short: tr('دخل خارجي'), hint: tr('فاتورة عملتها برا البرنامج') },
  { key: 'bank', label: tr('كشف حساب البنك'), short: tr('كشف بنك'), hint: tr('كشف الحساب الشهري') },
  { key: 'loan', label: tr('قروض وتمويل'), short: tr('قرض'), hint: tr('مصاري استلفتها للشركة أو رجّعتها — مو دخل ولا مصروف') },
  { key: 'register', label: tr('الكاسة'), short: tr('الكاسة'), hint: tr('إقفال الكاسة كل يوم وملفات الكاسة للمحاسب') },
];

/** VAT contained in a gross amount (119,00 € at 19 % → 19,00 €) */
export const vatPart = (grossCents: number, rate: number | null | undefined) => (rate ? Math.round((grossCents * rate) / (100 + rate)) : 0);
export const folderLabel = (f: Folder) => FOLDERS.find((x) => x.key === f)?.label || f;

export const METHODS: { key: PaymentMethod; label: string }[] = [
  { key: 'card', label: tr('بطاقة') },
  { key: 'bank', label: tr('تحويل') },
  { key: 'cash', label: tr('كاش') },
  { key: 'paypal', label: 'PayPal' },
  { key: 'other', label: tr('غير') },
];
export const methodLabel = (m: PaymentMethod) => METHODS.find((x) => x.key === m)?.label || m;

export const KIND_LABEL: Record<InvoiceKind, string> = { invoice: tr('فاتورة'), quote: tr('عرض سعر'), storno: tr('فاتورة إلغاء'), order: tr('تأكيد طلبية'), delivery: tr('إشعار تسليم') };

export function statusInfo(kind: InvoiceKind, status: InvoiceStatus, overdue = false): { label: string; tone: 'gray' | 'blue' | 'green' | 'red' | 'amber' | 'violet' } {
  if (status === 'draft') return { label: tr('مسودة'), tone: 'gray' };
  if (kind === 'storno') return { label: tr('إلغاء|storno'), tone: 'violet' };
  if (kind === 'quote') {
    if (status === 'accepted') return { label: tr('مقبول'), tone: 'green' };
    if (status === 'declined') return { label: tr('مرفوض'), tone: 'red' };
    return { label: tr('مُرسل'), tone: 'blue' };
  }
  if (kind === 'order' || kind === 'delivery') {
    if (status === 'cancelled') return { label: tr('ملغى'), tone: 'red' };
    return { label: kind === 'order' ? tr('مؤكّد') : tr('تسلّم'), tone: 'green' };
  }
  if (status === 'paid') return { label: tr('مدفوعة'), tone: 'green' };
  if (status === 'cancelled') return { label: tr('ملغاة'), tone: 'red' };
  if (overdue) return { label: tr('متأخرة'), tone: 'amber' };
  return { label: tr('بانتظار الدفع'), tone: 'blue' };
}

export const clientName = (c?: { company?: string; contact?: string } | null) => c?.company || c?.contact || '—';

export function fileSize(n: number) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}
