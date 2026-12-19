import { todayLocal } from './util.js';
import { db, currentContext } from './db.js';
import { COUNTRIES, INVOICE_LANGS, countryInfo, countryName, mainLangOf, zonesOf } from './countries.js';
import { ALL_MAIL_KEYS, ALL_TEXT_KEYS, suffix } from './pdf/invoice-i18n.js';

export const DEFAULT_SETTINGS = {
  // Every company fills these in itself (sign-up pre-fills the name, owner and e-mail).
  company: {
    name: '',
    owner: '',
    street: '',
    zip: '',
    city: '',
    country: 'Deutschland',
    phone: '',
    email: '',
    website: '',
    vatId: '',
    taxNumber: '',
    bankName: '',
    accountHolder: '',
    iban: '',
    bic: '',
  },
  // A shop with a cash register gets the daily closing (Z report) and the register files for the accountant.
  register: {
    enabled: false,
    // "did you close the register today?" at closing time, Monday to Saturday (0 = Sunday)
    reminder: true,
    reminderAt: '20:00',
    days: [1, 2, 3, 4, 5, 6],
  },
  // Country the company works in (VAT rates, money, invoice wording) and the currency its books are kept in.
  region: {
    country: 'DE',
    currency: 'EUR',
    // the clock reminders ring by; '' = the country's usual zone (Spain and Portugal also have their islands)
    timezone: '',
  },
  tax: {
    // 'kleinunternehmer' = small business without VAT (Germany: § 19 UStG), 'standard' = normal VAT. Chosen at sign-up.
    mode: 'standard',
    defaultRate: 19,
    // First day with normal VAT (from then on receipts' VAT is deductible). '' = not switched yet.
    standardSince: '',
    // Year the business started (founding year: § 19 UStG limit 25.000 € in that year). '' = first year with data.
    startYear: '',
    // Legal basis printed on invoices without VAT; '' = the country's usual one (Germany: § 19 UStG).
    smallBusinessRef: '',
  },
  // Booking file for the accountant (DATEV, Germany): chart of accounts, the accountant's numbers, and other
  // standard accounts for the three expense folders when the usual ones do not fit ('' = the usual one).
  datev: {
    skr: '03', // 03 | 04
    consultant: '',
    client: '',
    accounts: { purchase: '', subscription: '', other: '' },
  },
  invoice: {
    template: 'modern', // modern | classic | minimal
    accentColor: '#0063f1',
    font: 'inter', // inter | manrope | serif
    logoPosition: 'left', // left | right | center
    logoSize: 150, // width in pt (max)
    hasLogo: false,
    showQr: true,
    showBank: true,
    paymentDays: 14,
    quoteValidDays: 30,
    defaultLanguage: 'de',
    introDe: 'Vielen Dank für Ihr Vertrauen. Hiermit stellen wir Ihnen folgende Leistungen in Rechnung:',
    outroDe: 'Bitte überweisen Sie den Rechnungsbetrag unter Angabe der Rechnungsnummer bis zum {due} auf das unten angegebene Konto.\nWir freuen uns auf die weitere Zusammenarbeit!',
    quoteIntroDe: 'Vielen Dank für Ihre Anfrage. Gerne unterbreiten wir Ihnen folgendes Angebot:',
    quoteOutroDe: 'Dieses Angebot ist gültig bis zum {valid}. Wir freuen uns auf Ihre Auftragserteilung!',
    introEn: 'Thank you for your trust. We hereby invoice the following services:',
    outroEn: 'Please transfer the invoice amount, quoting the invoice number, by {due} to the account below.\nWe look forward to continuing our cooperation!',
    quoteIntroEn: 'Thank you for your inquiry. We are pleased to offer the following:',
    quoteOutroEn: 'This offer is valid until {valid}. We look forward to your order!',
    footerNote: '',
    // delivery notes: with or without prices (most show quantities only)
    deliveryPrices: false,
  },
  numbering: {
    invoicePrefix: 'RE',
    quotePrefix: 'AN',
    stornoPrefix: 'ST',
    orderPrefix: 'AB',
    deliveryPrefix: 'LS',
    digits: 4,
  },
  // Payment reminders: level 1 = friendly reminder, 2 = first dunning letter, 3 = second dunning letter.
  // Fees in cents per level; default interest (Germany: § 288 BGB, base rate + 5 points for consumers, + 9 for
  // businesses) only on the last level; the 40 € flat fee for business customers (§ 288 Abs. 5 BGB) only when switched on.
  dunning: {
    fees: [0, 500, 500],
    interest: true,
    baseRate: 1.52, // Deutsche Bundesbank, from 1 July 2026; the company corrects it when it changes (1 January / 1 July)
    flatFee: false,
    deadlineDays: 10, // pay within … days of the letter
    waitDays: 7, // days after the due date (or the last letter) before the next level is suggested
  },
  units: ['Stk.', 'Std.', 'Pauschal', 'Monat', 'Tag'],
  // Working time (clocking in and out with the site check)
  time: {
    // metres around a site that still count as "at the site" (each site can have its own)
    radius: 150,
    // a start away from the site: 'flag' = allowed and marked red, 'block' = refused
    enforce: 'flag',
    // between start and end the phone tells whether the worker is still at the site (left, came back, no signal)
    watch: true,
    // breaks taken off by the length of the shift (German law: 30 minutes after 6 hours, 45 after 9); [] = none
    breaks: [{ after: 360, minutes: 30 }, { after: 540, minutes: 45 }],
    // time away from the site is taken off the paid time by itself
    deductAway: false,
    // a shift nobody ended is closed by the system after this many hours
    autoCloseHours: 14,
    // months after which the coordinates of start and end are erased (the times stay for the records)
    keepLocationMonths: 6,
    // a worker may start at every site (true) or only where the plan puts them that day (false)
    anySite: true,
    // what an hour costs the customer when a site has no price of its own (cents, for invoices from hours); 0 = none
    hourlyRate: 0,
  },
  // Texts of the e-mail that carries an invoice / quote. Placeholders: {greeting} {number} {date} {total} {due} {valid}
  // {client} {company} {sender} {related}. Language follows the document language.
  email: {
    invoiceSubjectDe: 'Rechnung {number} – {company}',
    invoiceBodyDe: '{greeting}\n\nanbei erhalten Sie unsere Rechnung {number} vom {date} über {total}.\nBitte überweisen Sie den Betrag unter Angabe der Rechnungsnummer bis zum {due} auf das in der Rechnung genannte Konto.\n\nBei Fragen sind wir gerne für Sie da.\n\nMit freundlichen Grüßen\n{sender}',
    quoteSubjectDe: 'Angebot {number} – {company}',
    quoteBodyDe: '{greeting}\n\nvielen Dank für Ihre Anfrage. Anbei erhalten Sie unser Angebot {number} über {total}.\nDas Angebot ist gültig bis zum {valid}.\n\nWir freuen uns auf Ihre Rückmeldung.\n\nMit freundlichen Grüßen\n{sender}',
    stornoSubjectDe: 'Stornorechnung {number} – {company}',
    stornoBodyDe: '{greeting}\n\nanbei erhalten Sie die Stornorechnung {number}. Sie storniert unsere Rechnung {related}.\n\nMit freundlichen Grüßen\n{sender}',
    invoiceSubjectEn: 'Invoice {number} – {company}',
    invoiceBodyEn: '{greeting}\n\nplease find attached our invoice {number} dated {date} for {total}.\nPlease transfer the amount by {due}, quoting the invoice number, to the account stated on the invoice.\n\nIf you have any questions, we are happy to help.\n\nKind regards\n{sender}',
    quoteSubjectEn: 'Quotation {number} – {company}',
    quoteBodyEn: '{greeting}\n\nthank you for your inquiry. Please find attached our quotation {number} for {total}.\nThe offer is valid until {valid}.\n\nWe look forward to hearing from you.\n\nKind regards\n{sender}',
    stornoSubjectEn: 'Cancellation invoice {number} – {company}',
    stornoBodyEn: '{greeting}\n\nplease find attached the cancellation invoice {number}, which cancels our invoice {related}.\n\nKind regards\n{sender}',
  },
};

// Texts every company can change, per invoice language (introDe, introNl, invoiceBodyFr, …).
export const EMAIL_TEMPLATE_KEYS = INVOICE_LANGS.flatMap((l) => ALL_MAIL_KEYS.map((k) => `${k}${suffix(l)}`));
export const INVOICE_TEXT_KEYS = INVOICE_LANGS.flatMap((l) => ALL_TEXT_KEYS.map((k) => `${k}${suffix(l)}`));

function deepMerge(base, over) {
  if (Array.isArray(base)) return Array.isArray(over) ? over : base;
  if (typeof base !== 'object' || base === null) return over === undefined ? base : over;
  const out = { ...base };
  for (const k of Object.keys(over || {})) {
    out[k] = k in base ? deepMerge(base[k], over[k]) : over[k];
  }
  return out;
}

export function getSettings() {
  const row = db.prepare("SELECT value FROM settings WHERE key = 'app'").get();
  const stored = row ? JSON.parse(row.value) : {};
  return deepMerge(DEFAULT_SETTINGS, stored);
}

export function saveSettings(partial) {
  const ctx = currentContext();
  if (ctx) delete ctx.money; // currency/country may change: read again on the next amount
  const merged = deepMerge(getSettings(), partial);
  db.prepare("INSERT INTO settings (key, value) VALUES ('app', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
    .run(JSON.stringify(merged));
  return merged;
}

/** First settings of a new company (from the sign-up form). */
export function seedSettings({ company, owner, email, taxMode, country, hasRegister, timezone }) {
  const code = COUNTRIES[country] ? country : 'DE';
  const info = countryInfo(code);
  const lang = mainLangOf(code);
  return saveSettings({
    company: {
      name: company || '', owner: owner || '', email: email || '', accountHolder: company || '',
      country: countryName(code, info.langs[0] || 'de'),
    },
    // the phone's own zone when it belongs to the country (Canary Islands, Azores), else the country's usual one
    region: { country: code, currency: info.currency, timezone: zonesOf(code).includes(timezone) ? timezone : zonesOf(code)[0] },
    tax: { mode: taxMode === 'kleinunternehmer' ? 'kleinunternehmer' : 'standard', defaultRate: info.rates[0] },
    invoice: { defaultLanguage: lang },
    register: { enabled: !!hasRegister, ...(hasRegister ? { since: todayLocal() } : {}) },
  });
}

/** Data taken over from the single-company app: it ran as Kleinunternehmer unless it saved something else. */
export function keepLegacySettings({ company, owner, email } = {}) {
  const row = db.prepare("SELECT 1 FROM settings WHERE key = 'app'").get();
  if (!row) {
    saveSettings({
      tax: { mode: 'kleinunternehmer' },
      company: { name: company || '', owner: owner || '', email: email || '', accountHolder: company || '' },
    });
  }
}
