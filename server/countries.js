// The country a company works in decides its VAT rates, its currency, the languages its invoices are usually written
// in and a few local names (tax numbers, the small-business rule). Every company picks its country; Germany stays the
// default, so companies made before this existed keep working exactly as before.
//
// VAT rates: European Commission list "VAT rates applied in the EU" (europa.eu, last checked 13 July 2026), plus
// Austria's 4.9 % on basic foods from 1 July 2026; Switzerland and Liechtenstein 8.1 / 3.8 / 2.6 %.
// The first rate is the standard rate. 0 % is in every list (exempt and zero-rated sales, receipts without VAT).
//
// smallRef: legal basis of the small-business VAT exemption, printed on invoices without VAT (each company can change it).
// idLabel: what the second company number on invoices is called there (Germany/Austria: the language's "tax number").
// vatWord: name of VAT where it differs from the language's usual word (Switzerland: MWST).

export const COUNTRIES = {
  DE: { currency: 'EUR', rates: [19, 7, 0], langs: ['de'], vatExample: 'DE123456789', smallRef: '§ 19 UStG' },
  AT: { currency: 'EUR', rates: [20, 13, 10, 4.9, 0], langs: ['de'], vatExample: 'ATU12345678', smallRef: '§ 6 Abs. 1 Z 27 UStG' },
  BE: { currency: 'EUR', rates: [21, 12, 6, 0], langs: ['nl', 'fr', 'de'], vatExample: 'BE0123456789', smallRef: 'art. 56bis WBTW / Code TVA', idLabel: 'KBO/BCE' },
  BG: { currency: 'EUR', rates: [20, 9, 0], langs: ['bg'], vatExample: 'BG123456789', idLabel: 'ЕИК' },
  CY: { currency: 'EUR', rates: [19, 9, 5, 3, 0], langs: ['el', 'en'], vatExample: 'CY12345678X', idLabel: 'Reg. No.' },
  CZ: { currency: 'CZK', rates: [21, 12, 0], langs: ['cs'], vatExample: 'CZ12345678', idLabel: 'IČO' },
  DK: { currency: 'DKK', rates: [25, 0], langs: ['da'], vatExample: 'DK12345678', idLabel: 'CVR' },
  EE: { currency: 'EUR', rates: [24, 13, 9, 0], langs: ['et'], vatExample: 'EE123456789', idLabel: 'Reg. kood' },
  ES: { currency: 'EUR', rates: [21, 10, 4, 0], langs: ['es'], vatExample: 'ESX1234567X', idLabel: 'NIF' },
  FI: { currency: 'EUR', rates: [25.5, 13.5, 10, 0], langs: ['fi', 'sv'], vatExample: 'FI12345678', idLabel: 'Y-tunnus' },
  FR: { currency: 'EUR', rates: [20, 10, 5.5, 2.1, 0], langs: ['fr'], vatExample: 'FR12345678901', smallRef: 'art. 293 B du CGI', idLabel: 'SIRET' },
  GR: { currency: 'EUR', rates: [24, 17, 13, 6, 4, 0], langs: ['el'], vatExample: 'EL123456789', idLabel: 'ΓΕΜΗ' },
  HR: { currency: 'EUR', rates: [25, 13, 5, 0], langs: ['hr'], vatExample: 'HR12345678901', smallRef: 'čl. 90. st. 1. Zakona o PDV-u', idLabel: 'OIB' },
  HU: { currency: 'HUF', rates: [27, 18, 5, 0], langs: ['hu'], vatExample: 'HU12345678', idLabel: 'Adószám' },
  IE: { currency: 'EUR', rates: [23, 13.5, 9, 4.8, 0], langs: ['en', 'ga'], vatExample: 'IE1234567X', idLabel: 'CRO' },
  IT: { currency: 'EUR', rates: [22, 10, 5, 4, 0], langs: ['it'], vatExample: 'IT12345678901', smallRef: 'art. 1, c. 54–89, L. 190/2014', idLabel: 'C.F.' },
  LT: { currency: 'EUR', rates: [21, 12, 5, 0], langs: ['lt'], vatExample: 'LT123456789', idLabel: 'Įm. kodas' },
  LU: { currency: 'EUR', rates: [17, 14, 8, 3, 0], langs: ['fr', 'de'], vatExample: 'LU12345678', smallRef: 'art. 57 LTVA', idLabel: 'RCS' },
  LV: { currency: 'EUR', rates: [21, 12, 5, 0], langs: ['lv'], vatExample: 'LV12345678901', idLabel: 'Reģ. Nr.' },
  MT: { currency: 'EUR', rates: [18, 12, 7, 5, 0], langs: ['en', 'mt'], vatExample: 'MT12345678', smallRef: 'Art. 11, VAT Act', idLabel: 'Reg. No.' },
  NL: { currency: 'EUR', rates: [21, 9, 0], langs: ['nl'], vatExample: 'NL123456789B01', smallRef: 'KOR, art. 25 Wet OB 1968', idLabel: 'KvK' },
  PL: { currency: 'PLN', rates: [23, 8, 5, 0], langs: ['pl'], vatExample: 'PL1234567890', smallRef: 'art. 113 ust. 1 ustawy o VAT', idLabel: 'REGON' },
  PT: { currency: 'EUR', rates: [23, 13, 6, 0], langs: ['pt'], vatExample: 'PT123456789', smallRef: 'art. 53.º do CIVA', idLabel: 'NIF' },
  RO: { currency: 'RON', rates: [21, 11, 0], langs: ['ro'], vatExample: 'RO1234567', smallRef: 'art. 310 din Codul fiscal', idLabel: 'Nr. Reg. Com.' },
  SE: { currency: 'SEK', rates: [25, 12, 6, 0], langs: ['sv'], vatExample: 'SE123456789001', idLabel: 'Org.nr' },
  SI: { currency: 'EUR', rates: [22, 9.5, 5, 0], langs: ['sl'], vatExample: 'SI12345678', smallRef: '1. točke 94. člena ZDDV-1', idLabel: 'Matična št.' },
  SK: { currency: 'EUR', rates: [23, 19, 5, 0], langs: ['sk'], vatExample: 'SK1234567890', idLabel: 'IČO' },
  CH: { currency: 'CHF', rates: [8.1, 3.8, 2.6, 0], langs: ['de', 'fr', 'it'], vatExample: 'CHE-123.456.789 MWST', idLabel: 'UID', vatWord: { de: 'MWST', fr: 'TVA', it: 'IVA' }, notRegistered: true },
  LI: { currency: 'CHF', rates: [8.1, 3.8, 2.6, 0], langs: ['de'], vatExample: '12345', idLabel: 'UID', vatWord: { de: 'MWST' }, notRegistered: true },
};

export const COUNTRY_CODES = Object.keys(COUNTRIES);
/** The member states of the EU (Switzerland and Liechtenstein are countries of the program, but not of the EU). */
export const EU_COUNTRIES = COUNTRY_CODES.filter((c) => !['CH', 'LI'].includes(c));

// Time zones: reminders and "today" follow the company's own clock. The first zone is the country's usual one;
// only Spain (Canary Islands, an hour behind Madrid) and Portugal (Azores, an hour behind Lisbon) have a second one
// (Madeira keeps Lisbon's time).
export const ZONES = {
  DE: ['Europe/Berlin'], AT: ['Europe/Vienna'], BE: ['Europe/Brussels'], BG: ['Europe/Sofia'], CY: ['Asia/Nicosia'],
  CZ: ['Europe/Prague'], DK: ['Europe/Copenhagen'], EE: ['Europe/Tallinn'], ES: ['Europe/Madrid', 'Atlantic/Canary'],
  FI: ['Europe/Helsinki'], FR: ['Europe/Paris'], GR: ['Europe/Athens'], HR: ['Europe/Zagreb'], HU: ['Europe/Budapest'],
  IE: ['Europe/Dublin'], IT: ['Europe/Rome'], LT: ['Europe/Vilnius'], LU: ['Europe/Luxembourg'], LV: ['Europe/Riga'],
  MT: ['Europe/Malta'], NL: ['Europe/Amsterdam'], PL: ['Europe/Warsaw'], PT: ['Europe/Lisbon', 'Atlantic/Azores'],
  RO: ['Europe/Bucharest'], SE: ['Europe/Stockholm'], SI: ['Europe/Ljubljana'], SK: ['Europe/Bratislava'],
  CH: ['Europe/Zurich'], LI: ['Europe/Vaduz'],
};
export const zonesOf = (code) => ZONES[code] || ZONES.DE;
/** The company's time zone: the one it picked if it belongs to its country, otherwise the country's usual one. */
export const zoneOf = (settings) => {
  const zones = zonesOf(countryOf(settings));
  return zones.includes(settings?.region?.timezone) ? settings.region.timezone : zones[0];
};
export const CURRENCIES = ['EUR', 'CHF', 'CZK', 'DKK', 'HUF', 'PLN', 'RON', 'SEK'];

/** The 24 official EU languages: every one can be an invoice language. */
export const INVOICE_LANGS = ['de', 'en', 'bg', 'cs', 'da', 'el', 'es', 'et', 'fi', 'fr', 'ga', 'hr', 'hu', 'it', 'lt', 'lv', 'mt', 'nl', 'pl', 'pt', 'ro', 'sk', 'sl', 'sv'];
export const isInvoiceLang = (l) => INVOICE_LANGS.includes(l);

export const countryInfo = (code) => COUNTRIES[code] || COUNTRIES.DE;
/** The company's country code from its settings (DE when not set). */
export const countryOf = (settings) => (COUNTRIES[settings?.region?.country] ? settings.region.country : 'DE');
export const currencyOf = (settings) => (CURRENCIES.includes(settings?.region?.currency) ? settings.region.currency : countryInfo(countryOf(settings)).currency);
export const ratesOf = (settings) => countryInfo(countryOf(settings)).rates;
export const standardRateOf = (settings) => ratesOf(settings)[0];
/** The language new invoices start in, for a country. */
export const mainLangOf = (code) => countryInfo(code).langs.find(isInvoiceLang) || 'en';
/** Legal basis printed with "no VAT" (small business): the company's own text, otherwise the country's. */
export const smallRefOf = (settings) => {
  const own = String(settings?.tax?.smallBusinessRef ?? '').trim();
  return own || countryInfo(countryOf(settings)).smallRef || '';
};

// Number/date style: the language as it is written in the company's country when it is spoken there
// (German in Switzerland: 1’234.50; French in Belgium), otherwise the language's home style.
const HOME = {
  de: 'de-DE', en: 'en-IE', bg: 'bg-BG', cs: 'cs-CZ', da: 'da-DK', el: 'el-GR', es: 'es-ES', et: 'et-EE', fi: 'fi-FI', fr: 'fr-FR',
  ga: 'ga-IE', hr: 'hr-HR', hu: 'hu-HU', it: 'it-IT', lt: 'lt-LT', lv: 'lv-LV', mt: 'mt-MT', nl: 'nl-NL', pl: 'pl-PL', pt: 'pt-PT',
  ro: 'ro-RO', sk: 'sk-SK', sl: 'sl-SI', sv: 'sv-SE',
};
export function localeFor(lang, country = 'DE') {
  const l = HOME[lang] ? lang : 'de';
  return COUNTRIES[country] && countryInfo(country).langs.includes(l) ? `${l}-${country}` : HOME[l];
}

/** Country name in a language ("Niederlande", "Netherlands", "هولندا"). */
export function countryName(code, lang = 'en') {
  try {
    return new Intl.DisplayNames([lang], { type: 'region' }).of(code) || code;
  } catch {
    return code;
  }
}

/** Names a country is commonly written with (to tell if a typed address country is the company's own). */
export function namesOf(code) {
  const out = new Set([code.toLowerCase()]);
  for (const l of ['de', 'en', 'ar', 'fr', ...countryInfo(code).langs]) out.add(countryName(code, l).toLowerCase());
  if (code === 'DE') out.add('deutschland').add('germany');
  if (code === 'GR') out.add('el');
  return out;
}

/** A company's own VAT number, cleaned up; throws a message the user understands when it cannot be one. */
export function cleanVatId(raw) {
  const v = String(raw || '').replace(/[\s.-]/g, '').toUpperCase();
  if (!v) return '';
  if (/^CHE\d{9}(MWST|TVA|IVA)?$/.test(v) || /^\d{5}$/.test(v)) return v; // Switzerland, Liechtenstein
  if (!/^[A-Z]{2}[0-9A-Z+*]{2,13}$/.test(v)) throw new Error('vat');
  if (v.startsWith('DE') && !/^DE\d{9}$/.test(v)) throw new Error('vat-de');
  return v;
}

/** How a VAT number is printed (Swiss numbers have their own dots and dashes). */
export function formatVatId(v) {
  const m = /^CHE(\d{3})(\d{3})(\d{3})(MWST|TVA|IVA)?$/.exec(String(v || ''));
  return m ? `CHE-${m[1]}.${m[2]}.${m[3]}${m[4] ? ' ' + m[4] : ''}` : String(v || '');
}
