/**
 * The app's languages.
 *
 * The Arabic source text is the key: `tr('حفظ')` returns the Arabic text in Arabic mode and the translation from
 * the language's dictionary otherwise. Missing translations fall back to Arabic, so nothing ever renders empty.
 *
 * Placeholders: `tr('{0} مصروف بدون إيصال', [n])`. An entry may be a list of forms picked by the first placeholder:
 * `[singular, plural]`, or `[one, few, many]` for languages that count that way (Polish, Czech, Ukrainian …).
 *
 * Dictionaries are loaded on demand: German from `de.ts`, every other language from `locales/<lang>.json`
 * (`{ t: { arabic: text }, p: [texts of patterns.ts, same order] }`). `initI18n()` loads the one that is needed
 * BEFORE the rest of the app is imported (see main.tsx), because many label lists are built when their module loads.
 *
 * Switching stores the choice and reloads the page, which keeps those lists consistent without extra wiring.
 */
import manifest from '../locales/index.json';
import { PATTERNS } from './patterns';

export const ALL_LANGS = [
  { value: 'ar', label: 'العربية' },
  { value: 'de', label: 'Deutsch' },
  { value: 'en', label: 'English' },
  { value: 'tr', label: 'Türkçe' },
  { value: 'fr', label: 'Français' },
  { value: 'es', label: 'Español' },
  { value: 'it', label: 'Italiano' },
  { value: 'pt', label: 'Português' },
  { value: 'nl', label: 'Nederlands' },
  { value: 'pl', label: 'Polski' },
  { value: 'ro', label: 'Română' },
  { value: 'bg', label: 'Български' },
  { value: 'el', label: 'Ελληνικά' },
  { value: 'uk', label: 'Українська' },
  { value: 'cs', label: 'Čeština' },
  { value: 'sk', label: 'Slovenčina' },
  { value: 'hu', label: 'Magyar' },
  { value: 'hr', label: 'Hrvatski' },
  { value: 'sl', label: 'Slovenščina' },
  { value: 'da', label: 'Dansk' },
  { value: 'sv', label: 'Svenska' },
  { value: 'fi', label: 'Suomi' },
  { value: 'et', label: 'Eesti' },
  { value: 'lv', label: 'Latviešu' },
  { value: 'lt', label: 'Lietuvių' },
  { value: 'mt', label: 'Malti' },
  { value: 'ga', label: 'Gaeilge' },
] as const;

export type Lang = (typeof ALL_LANGS)[number]['value'];
type Entry = string | string[];
type Dict = Record<string, Entry>;
type LocaleFile = { t: Dict; p: string[] };

// One file per language; only languages whose file exists are offered (Arabic is the source, German lives in de.ts)
const files = import.meta.glob<{ default: LocaleFile }>(['../locales/*.json', '!../locales/index.json']);
const hasFile = (l: string) => `../locales/${l}.json` in files;
export const LANGS: { value: Lang; label: string }[] = ALL_LANGS.filter((l) => l.value === 'ar' || l.value === 'de' || hasFile(l.value)).map((l) => ({ value: l.value, label: l.label }));
const isLang = (v: unknown): v is Lang => LANGS.some((l) => l.value === v);
/** Is the whole app written in this language? (The others have the worker's app and the login; the rest reads in English.) */
export const isFullLang = (l: string) => l === 'ar' || l === 'de' || (manifest.full as string[]).includes(l);

const KEY = 'gt-lang';

function stored(): Lang | null {
  try {
    const v = localStorage.getItem(KEY);
    return isLang(v) ? v : null;
  } catch {
    return null; // storage blocked
  }
}

/** The language the phone or browser is set to, when the app speaks it. */
function deviceLang(): Lang | null {
  try {
    for (const raw of navigator.languages?.length ? navigator.languages : [navigator.language]) {
      const short = String(raw || '').toLowerCase().split('-')[0];
      if (isLang(short)) return short;
    }
  } catch { /* no navigator */ }
  return null;
}

/** True until somebody picked a language on this device (the first screen asks). */
export const langChosen = () => stored() !== null;

export let lang: Lang = stored() ?? deviceLang() ?? (isLang('en') ? 'en' : 'de');
export let isRtl = lang === 'ar';
/** BCP-47 locale for Intl formatting of UI text (numbers/money stay German-formatted). */
export let uiLocale = 'ar';
/** The same for dates and times: Arabic words with the digits everybody here types (0-9). */
export let dateLocale = 'ar-u-nu-latn';

let dict: Dict = {};
let patternTexts: string[] = [];

function apply(next: Lang) {
  lang = next;
  isRtl = lang === 'ar';
  uiLocale = lang === 'ar' ? 'ar' : lang === 'de' ? 'de-DE' : lang;
  dateLocale = lang === 'ar' ? 'ar-u-nu-latn' : uiLocale;
  if (typeof document !== 'undefined') {
    document.documentElement.lang = lang;
    document.documentElement.dir = isRtl ? 'rtl' : 'ltr';
  }
}
apply(lang);

async function load(l: Lang): Promise<boolean> {
  if (l === 'ar') { dict = {}; patternTexts = []; return true; }
  try {
    if (l === 'de') {
      dict = (await import('./de')).DE;
      patternTexts = PATTERNS.map((p) => p[1]);
    } else {
      const m = (await files[`../locales/${l}.json`]()).default;
      if (l === 'en' || !hasFile('en')) {
        dict = m.t;
        patternTexts = m.p || [];
      } else {
        // A language that is not written out in full yet (the worker's app and the login are, the office is not):
        // everything it lacks reads in English, never in a mix with Arabic.
        const en = (await files['../locales/en.json']()).default;
        dict = { ...en.t, ...m.t };
        patternTexts = m.p?.length ? m.p : en.p || [];
      }
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * Called once before the app starts. A device without a choice of its own takes the language of the account that
 * is signed in on it (somebody who used the app before languages could be picked, or a second phone).
 */
export async function initI18n(): Promise<void> {
  if (!langChosen()) {
    try {
      const r = await fetch('/api/auth/state', { credentials: 'same-origin', headers: { 'x-gt': '1' } });
      const account = r.ok ? (await r.json())?.user?.lang : null;
      if (isLang(account)) {
        try { localStorage.setItem(KEY, account); } catch { /* ignore */ }
        apply(account);
      }
    } catch { /* offline: the device's language */ }
  }
  if (!(await load(lang))) {
    // the dictionary did not arrive (flaky connection): German, else Arabic — never half a language
    apply('de');
    if (!(await load('de'))) apply('ar');
  }
}

/** Stores the choice, tells the server (signed in: e-mails and notifications follow it) and reloads the page. */
export function setLang(next: Lang, { remember = true } = {}) {
  if (!isLang(next)) return;
  const same = next === lang && langChosen();
  try { localStorage.setItem(KEY, next); } catch { /* ignore */ }
  if (same) return;
  const go = () => window.location.reload();
  if (!remember) return go();
  fetch('/api/auth/lang', { method: 'POST', credentials: 'same-origin', headers: { 'x-gt': '1', 'content-type': 'application/json' }, body: JSON.stringify({ lang: next }) })
    .catch(() => null).finally(go);
}

type Params = (string | number | null | undefined)[];

function fill(s: string, params?: Params) {
  if (!params) return s;
  return s.replace(/\{(\d+)\}/g, (_, i) => String(params[Number(i)] ?? ''));
}

let plural: Intl.PluralRules | null = null;
function pick(forms: string[], n: number) {
  if (forms.length <= 2) return (n === 1 ? forms[0] : forms[1]) ?? forms[0];
  try { plural ??= new Intl.PluralRules(lang); } catch { /* unknown locale: singular / plural */ }
  const cat = plural?.select(n) ?? (n === 1 ? 'one' : 'other');
  if (cat === 'one') return forms[0];
  if (cat === 'few' || cat === 'two') return forms[1];
  return forms[forms.length - 1];
}

/**
 * `tr('إلغاء|storno')` — text after `|` is a context marker for words that need different translations
 * (Abbrechen vs. Storno). It is never shown in Arabic.
 */
export function tr(ar: string, params?: Params): string {
  if (lang === 'ar') return fill(ar.split('|')[0], params);
  const hit = dict[ar];
  if (hit === undefined) {
    if (import.meta.env.DEV) console.warn(`[i18n] missing ${lang} text:`, ar);
    return fill(ar.split('|')[0], params);
  }
  if (Array.isArray(hit)) return fill(pick(hit, Number(params?.[0])), params);
  return fill(hit, params);
}

/** Translates free text coming from the server (error messages), including dynamic ones. */
export function tServer(msg: string): string {
  if (lang === 'ar' || !msg) return msg;
  if (dict[msg] !== undefined) return tr(msg);
  for (let i = 0; i < PATTERNS.length; i++) {
    const m = PATTERNS[i][0].exec(msg);
    const out = patternTexts[i];
    if (m && out) return out.replace(/\$(\d)/g, (_, n) => m[Number(n)] ?? '');
  }
  return msg;
}
