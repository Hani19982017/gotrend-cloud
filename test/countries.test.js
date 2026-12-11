// Countries and invoice languages without the server: every language complete, every letter in the PDF fonts,
// VAT rates, money and dates as each country writes them. Run: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as fontkit from 'fontkit';

process.env.DATA_DIR ||= fs.mkdtempSync(path.join(os.tmpdir(), 'gt-countries-'));
const { COUNTRIES, CURRENCIES, INVOICE_LANGS, cleanVatId, formatVatId, localeFor, mainLangOf, namesOf } = await import('../server/countries.js');
const { I18N, TEXT_KEYS, MAIL_KEYS, textFor, greetingFor } = await import('../server/pdf/invoice-i18n.js');
const { fmtEur, fmtRate, fmtDate } = await import('../server/util.js');
const { DEFAULT_SETTINGS } = await import('../server/settings.js');
const { renderInvoicePdf } = await import('../server/pdf/invoice.js');
const { normaliseItems, computeTotals } = await import('../server/calc.js');

const shape = (o) => Object.fromEntries(Object.entries(o).filter(([k]) => !['units', 'notRegistered'].includes(k))
  .map(([k, v]) => [k, typeof v === 'object' ? shape(v) : typeof v]));

test('every EU language has every invoice word, note, text and e-mail', () => {
  assert.equal(INVOICE_LANGS.length, 24);
  const want = shape(I18N.de);
  for (const l of INVOICE_LANGS) {
    assert.ok(I18N[l], `language ${l} missing`);
    assert.deepEqual(shape(I18N[l]), want, `language ${l} has other keys`);
    const t = I18N[l];
    for (const k of TEXT_KEYS) assert.ok(t.texts[k]?.trim(), `${l}.${k}`);
    assert.match(t.texts.outro, /\{due\}/, `${l} outro needs {due}`);
    assert.match(t.texts.quoteOutro, /\{valid\}/, `${l} quoteOutro needs {valid}`);
    for (const k of MAIL_KEYS) {
      assert.match(t.texts[k], /\{number\}/, `${l}.${k} needs {number}`);
      if (k.endsWith('Body')) assert.match(t.texts[k], /^\{greeting\}[\s\S]*\{sender\}$/, `${l}.${k} greeting … sender`);
    }
    assert.match(t.texts.invoiceBody, /\{total\}/);
    assert.match(t.texts.invoiceBody, /\{due\}/);
    assert.match(t.texts.stornoBody, /\{related\}/);
    // notes: small business with and without a legal reference, reverse charge and abroad, for any country
    assert.ok(t.small('§ X').includes('§ X') && t.small(''), `${l} small`);
    assert.ok(t.reverseCharge('NL') && t.export('NL'), `${l} notes`);
    assert.ok(t.vatOn('21%', '100,00 €').includes('21%') && t.vatOn('21%', '100,00 €').includes('100,00 €'));
    assert.ok(greetingFor(l, 'Anna').includes('Anna') && greetingFor(l, ''));
  }
  // Germany keeps its long-standing wording
  assert.equal(I18N.de.small('§ 19 UStG'), 'Gemäß § 19 UStG wird keine Umsatzsteuer berechnet.');
  assert.match(I18N.de.reverseCharge('DE'), /§ 13b UStG/);
  assert.doesNotMatch(I18N.de.reverseCharge('AT'), /§ 13b/);
  // a company's own text wins, an empty one falls back to the standard text of that language
  assert.equal(textFor({ introNl: 'Eigen tekst' }, 'intro', 'nl'), 'Eigen tekst');
  assert.equal(textFor({ introNl: '  ' }, 'intro', 'nl'), I18N.nl.texts.intro);
});

test('the PDF fonts have every letter of every language (Greek, Cyrillic, Baltic, Maltese …)', () => {
  const chars = new Set();
  const walk = (v) => {
    if (typeof v === 'string') for (const c of v) chars.add(c);
    else if (typeof v === 'function') { walk(v('X', 'Y', undefined)); walk(v('§ 1', 'DE')); walk(v('')); }
    else if (v && typeof v === 'object') Object.values(v).forEach(walk);
  };
  walk(I18N);
  for (const c of Object.values(COUNTRIES)) { walk(c.idLabel || ''); walk(c.smallRef || ''); }
  chars.delete('\n');
  for (const name of ['Inter', 'Manrope', 'SourceSerif4']) {
    for (const w of ['400', '600', '700']) {
      const font = fontkit.openSync(path.join('server/fonts', `${name}-${w}.ttf`));
      const missing = [...chars].filter((c) => !font.hasGlyphForCodePoint(c.codePointAt(0)));
      assert.deepEqual(missing, [], `${name}-${w} lacks ${missing.join(' ')}`);
    }
  }
});

test('countries: rates, currencies, languages and VAT numbers', () => {
  for (const [code, c] of Object.entries(COUNTRIES)) {
    assert.ok(CURRENCIES.includes(c.currency), code);
    assert.ok(c.rates.includes(0), `${code} has 0 %`);
    assert.deepEqual([...c.rates].sort((a, b) => b - a), c.rates, `${code} standard rate first`);
    assert.ok(c.langs.every((l) => INVOICE_LANGS.includes(l)), code);
    assert.ok(INVOICE_LANGS.includes(mainLangOf(code)));
    assert.equal(formatVatId(cleanVatId(c.vatExample)), code === 'CH' ? 'CHE-123.456.789 MWST' : cleanVatId(c.vatExample), code);
  }
  assert.deepEqual(COUNTRIES.DE.rates, [19, 7, 0]);
  assert.deepEqual(COUNTRIES.NL.rates, [21, 9, 0]);
  assert.equal(COUNTRIES.DK.currency, 'DKK');
  assert.equal(COUNTRIES.BG.currency, 'EUR'); // euro since 1 January 2026
  assert.throws(() => cleanVatId('DE12'), /vat-de|vat/);
  assert.throws(() => cleanVatId('1'), /vat/);
  assert.equal(cleanVatId('nl 1234.56789 b01'), 'NL123456789B01');
  assert.equal(localeFor('de', 'CH'), 'de-CH');
  assert.equal(localeFor('pl', 'DE'), 'pl-PL');
  assert.ok(namesOf('NL').has('niederlande') && namesOf('NL').has('nederland') && namesOf('DE').has('deutschland'));
});

test('money, rates and dates as each country writes them', () => {
  const de = { country: 'DE', currency: 'EUR' };
  assert.equal(fmtEur(123456, 'de', de), '1.234,56 €');
  assert.equal(fmtEur(123456, 'en', de), '€1,234.56');
  assert.equal(fmtEur(123456, 'da', { country: 'DK', currency: 'DKK' }), '1.234,56 kr.');
  assert.match(fmtEur(123456, 'de', { country: 'CH', currency: 'CHF' }), /^CHF\s1['’]234\.56$/);
  assert.equal(fmtEur(1250, 'hu', { country: 'HU', currency: 'HUF' }), '12,50 Ft'); // cents stay, sums add up
  assert.equal(fmtRate(19, 'de', de), '19 %');
  assert.equal(fmtRate(25.5, 'fi', { country: 'FI', currency: 'EUR' }), '25,5 %');
  assert.equal(fmtDate('2026-12-11', 'de', de), '11.12.2026');
  assert.equal(fmtDate('2026-12-11', 'en', de), '11/12/2026');
  assert.equal(fmtDate('2026-12-11', 'nl', { country: 'NL', currency: 'EUR' }), '11-12-2026');
  assert.equal(fmtDate('2026-12-11', 'bg', { country: 'BG', currency: 'EUR' }), '11.12.2026');
  assert.ok(!/ /.test(fmtEur(123456, 'fr', { country: 'FR', currency: 'EUR' })), 'no narrow spaces (not in the fonts)');
});

test('items use the rates of the company’s country', () => {
  const items = normaliseItems([{ description: 'A', qty: 1, price: 100, tax_rate: 21 }, { description: 'B', qty: 1, price: 50, tax_rate: 19 }], 'standard', 21, [21, 9, 0]);
  assert.deepEqual(items.map((i) => i.tax_rate), [21, 21]); // 19 % does not exist in the Netherlands
  const t = computeTotals(normaliseItems([{ description: 'C', qty: 2, price: 10, tax_rate: 8.1 }], 'standard', 8.1, [8.1, 3.8, 2.6, 0]), 'standard');
  assert.equal(t.tax_cents, 162);
  assert.equal(t.total_cents, 2162);
});

test('an invoice PDF comes out in every language', async () => {
  for (const lang of INVOICE_LANGS) {
    const code = Object.keys(COUNTRIES).find((c) => COUNTRIES[c].langs[0] === lang) || 'IE';
    const s = structuredClone(DEFAULT_SETTINGS);
    s.region = { country: code, currency: COUNTRIES[code].currency };
    Object.assign(s.company, { name: 'Firma', street: 'Weg 1', zip: '1000', city: 'Stadt', iban: 'DE89370400440532013000', bic: 'COBADEFFXXX', vatId: 'DE123456789' });
    const rate = COUNTRIES[code].rates[0];
    const inv = {
      id: 1, kind: 'invoice', number: 'RE-2026-0001', language: lang, tax_mode: 'standard', tax_treatment: 'auto', issue_date: '2026-12-11', due_date: '2026-12-25',
      client: { company: 'Kunde', country: 'Deutschland' }, intro_text: I18N[lang].texts.intro, outro_text: I18N[lang].texts.outro,
      items: [{ description: 'Arbeit', qty: 1.5, unit: 'Std.', price_cents: 10000, tax_rate: rate, total_cents: 15000 }],
    };
    const pdf = await renderInvoicePdf(inv, s, null, {});
    assert.ok(pdf.length > 3000 && pdf.subarray(0, 5).toString() === '%PDF-', lang);
  }
});

test('an existing company database gets the cash register folder without losing anything', async () => {
  const { default: Database } = await import('better-sqlite3');
  const { migrate } = await import('../server/db.js');
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'gt-mig-')), 'gotrend.db');
  const d = new Database(file);
  // the entries table as it was before the register existed
  d.exec(`CREATE TABLE entries (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    folder TEXT NOT NULL CHECK (folder IN ('purchase','subscription','other','income','bank','loan')),
    date TEXT NOT NULL, vendor TEXT NOT NULL DEFAULT '', description TEXT NOT NULL DEFAULT '', amount_cents INTEGER NOT NULL DEFAULT 0,
    payment_method TEXT NOT NULL DEFAULT 'card', notes TEXT NOT NULL DEFAULT '', subscription_id INTEGER, vat_rate INTEGER, due_date TEXT,
    loan_kind TEXT, related_id INTEGER REFERENCES entries(id) ON DELETE SET NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now')), deleted_at TEXT)`);
  d.prepare("INSERT INTO entries (folder, date, vendor, amount_cents, vat_rate, loan_kind, due_date) VALUES ('loan', '2026-01-05', 'Bank', 500000, NULL, 'received', '2027-01-05')").run();
  d.prepare("INSERT INTO entries (folder, date, vendor, amount_cents, vat_rate) VALUES ('purchase', '2026-01-06', 'Metro', 11900, 19)").run();
  migrate(d);
  assert.match(d.prepare("SELECT sql FROM sqlite_master WHERE name = 'entries'").get().sql, /'register'/);
  const rows = d.prepare('SELECT folder, vendor, amount_cents, vat_rate, loan_kind, due_date, register_json FROM entries ORDER BY id').all();
  assert.deepEqual(rows, [
    { folder: 'loan', vendor: 'Bank', amount_cents: 500000, vat_rate: null, loan_kind: 'received', due_date: '2027-01-05', register_json: null },
    { folder: 'purchase', vendor: 'Metro', amount_cents: 11900, vat_rate: 19, loan_kind: null, due_date: null, register_json: null },
  ]);
  d.prepare("INSERT INTO entries (folder, date, amount_cents, register_json) VALUES ('register', '2026-01-07', 1000, '{\"kind\":\"day\"}')").run();
  migrate(d); // again: nothing happens the second time
  assert.equal(d.prepare('SELECT COUNT(*) c FROM entries').get().c, 3);
  d.close();
});
