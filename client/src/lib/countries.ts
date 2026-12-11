// Countries the app works in (EU + Switzerland, Liechtenstein) and the 24 EU languages invoices can be written in.
// Rates and currencies come from the server (settings.meta); here only what the sign-up page needs before login.
import { lang } from './i18n';

export const COUNTRY_CODES = ['DE', 'AT', 'CH', 'NL', 'BE', 'LU', 'FR', 'IT', 'ES', 'PT', 'IE', 'MT', 'CY', 'GR', 'DK', 'SE', 'FI',
  'EE', 'LV', 'LT', 'PL', 'CZ', 'SK', 'HU', 'SI', 'HR', 'RO', 'BG', 'LI'];

export const INVOICE_LANGS = ['de', 'en', 'bg', 'cs', 'da', 'el', 'es', 'et', 'fi', 'fr', 'ga', 'hr', 'hu', 'it', 'lt', 'lv', 'mt', 'nl', 'pl', 'pt', 'ro', 'sk', 'sl', 'sv'];

const regionNames = (() => { try { return new Intl.DisplayNames([lang], { type: 'region' }); } catch { return null; } })();
const langNames = (() => { try { return new Intl.DisplayNames([lang], { type: 'language' }); } catch { return null; } })();

/** "هولندا" / "Niederlande" */
export const countryName = (code: string) => regionNames?.of(code) || code;

/** The language in the app's language plus in itself: "الهولندية · Nederlands" */
export function langName(code: string) {
  const own = (() => { try { return new Intl.DisplayNames([code], { type: 'language' }).of(code) || code; } catch { return code; } })();
  const local = langNames?.of(code) || code;
  const cap = own.charAt(0).toLocaleUpperCase(code) + own.slice(1);
  return local === own ? cap : `${local} · ${cap}`;
}

/** Countries sorted by their name in the app's language (Germany first). */
export const sortedCountries = () => ['DE', ...COUNTRY_CODES.filter((c) => c !== 'DE').sort((a, b) => countryName(a).localeCompare(countryName(b), lang))];
/** Languages sorted by name, German and English first. */
export const sortedLangs = (langs: string[] = INVOICE_LANGS) => [
  ...langs.filter((l) => l === 'de' || l === 'en'),
  ...langs.filter((l) => l !== 'de' && l !== 'en').sort((a, b) => langName(a).localeCompare(langName(b), lang)),
];

const TZ: Record<string, string> = {
  'Europe/Berlin': 'DE', 'Europe/Vienna': 'AT', 'Europe/Zurich': 'CH', 'Europe/Amsterdam': 'NL', 'Europe/Brussels': 'BE', 'Europe/Luxembourg': 'LU',
  'Europe/Paris': 'FR', 'Europe/Rome': 'IT', 'Europe/Madrid': 'ES', 'Atlantic/Canary': 'ES', 'Europe/Lisbon': 'PT', 'Atlantic/Madeira': 'PT',
  'Atlantic/Azores': 'PT', 'Europe/Dublin': 'IE', 'Europe/Malta': 'MT', 'Asia/Nicosia': 'CY', 'Asia/Famagusta': 'CY', 'Europe/Athens': 'GR',
  'Europe/Copenhagen': 'DK', 'Europe/Stockholm': 'SE', 'Europe/Helsinki': 'FI', 'Europe/Tallinn': 'EE', 'Europe/Riga': 'LV', 'Europe/Vilnius': 'LT',
  'Europe/Warsaw': 'PL', 'Europe/Prague': 'CZ', 'Europe/Bratislava': 'SK', 'Europe/Budapest': 'HU', 'Europe/Ljubljana': 'SI', 'Europe/Zagreb': 'HR',
  'Europe/Bucharest': 'RO', 'Europe/Sofia': 'BG', 'Europe/Vaduz': 'LI', 'Europe/Busingen': 'DE',
};
/** The country the phone is set to (time zone), for the sign-up form; Germany when unknown. */
export function guessCountry() {
  try { return TZ[Intl.DateTimeFormat().resolvedOptions().timeZone] || 'DE'; } catch { return 'DE'; }
}
