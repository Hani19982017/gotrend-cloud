// Small helpers for the working-time screens: hours and clock times that read the same in every language.
import { dateLocale, lang } from './i18n';
import { MONTHS_AR } from './format';

// (isolated left-to-right, so "3:45" does not flip inside an Arabic sentence)
const ltr = (s: string) => `\u2066${s}\u2069`;

/** Minutes as hours:minutes — 225 → 3:45. */
export const hm = (min: number | null | undefined) => {
  const m = Math.max(0, Math.round(min || 0));
  return ltr(`${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}`);
};

/** The clock time of a local date-time string (2026-12-19T07:30 → 07:30). */
export const clock = (local: string | null | undefined) => (local ? ltr(local.slice(11, 16)) : '—');
export const span = (from: string, to: string) => ltr(`${from}–${to}`);

/** Weekday and day of a date: "Sa., 19.12." in the app's language. */
export function dayLabel(iso: string, long = false) {
  const d = new Date(`${iso}T12:00:00`);
  if (Number.isNaN(d.getTime())) return iso;
  if (lang === 'ar') {
    // Arabic as the rest of the app writes it: the months people here say, the day and month in Latin digits
    const weekday = new Intl.DateTimeFormat(dateLocale, { weekday: 'long' }).format(d);
    return long ? `${weekday}، ${d.getDate()} ${MONTHS_AR[d.getMonth()]}` : `${weekday} ${ltr(`${String(d.getDate()).padStart(2, '0')}.${String(d.getMonth() + 1).padStart(2, '0')}.`)}`;
  }
  return new Intl.DateTimeFormat(dateLocale, long ? { weekday: 'long', day: 'numeric', month: 'long' } : { weekday: 'short', day: '2-digit', month: '2-digit' }).format(d);
}

/** The name of a weekday, 1 = Monday … 7 = Sunday. */
export function weekdayName(n: number, style: 'short' | 'long' = 'short') {
  // 2024-01-01 was a Monday
  return new Intl.DateTimeFormat(dateLocale, { weekday: style }).format(new Date(Date.UTC(2024, 0, n, 12)));
}

export const addDaysIso = (iso: string, n: number) => {
  const d = new Date(`${iso}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

/** Monday of the week a date is in. */
export const mondayOf = (iso: string) => {
  const d = new Date(`${iso}T12:00:00Z`);
  return addDaysIso(iso, -((d.getUTCDay() + 6) % 7));
};

/** "ab 12 Min." style distance: metres below a kilometre, else kilometres. */
export const metres = (m: number | null | undefined) => (m == null ? '—' : m < 1000 ? ltr(`${m} m`) : ltr(`${(m / 1000).toFixed(1).replace('.', ',')} km`));
