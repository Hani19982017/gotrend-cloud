// The languages the app's screens speak: Arabic (the source), the 24 official languages of the EU, Turkish and
// Ukrainian. The texts themselves live in the client (client/src/locales); the server only remembers each person's
// choice (users.lang) so e-mails and notifications can follow it.
export const UI_LANGS = [
  'ar', 'de', 'en', 'tr', 'fr', 'es', 'it', 'pt', 'nl', 'pl', 'ro', 'bg', 'el', 'cs', 'sk', 'hu', 'hr', 'sl',
  'da', 'sv', 'fi', 'et', 'lv', 'lt', 'mt', 'ga', 'uk',
];

export const isUiLang = (v) => UI_LANGS.includes(v);
export const cleanLang = (v, fallback = 'ar') => (isUiLang(v) ? v : fallback);

/**
 * Which of the three languages the server writes itself (e-mails, notifications) a person gets:
 * Arabic and German as chosen, everybody else English.
 */
export const serverLang = (v) => (v === 'ar' || v === 'de' ? v : 'en');
