// Booking file for the accountant in DATEV format ("EXTF Buchungsstapel", the format DATEV Kanzlei-Rechnungswesen and
// DATEV Unternehmen online read): every issued invoice and every receipt of a period as a booking line with its
// account in the standard chart of accounts (SKR03 or SKR04), VAT included. Germany only.
//
// What is in the file: the invoice book (outgoing invoices and cancellations, income entered by hand, the cash
// register's daily closings) and the receipt book (purchases and running costs). What is not: payments (the accountant
// books them from the bank statement, which is in the month's folder), loans and bank statements.
// The file is a proposal: nothing is locked ("Festschreibung" 0), the accountant can change every account on import.
//
// Format: header line (version 700, category 21, format version 13), a line with the 125 column names, then one line
// per booking; Windows-1252, semicolons, CR LF, decimal comma, amounts always positive with S/H for the side.
import { Router } from 'express';
import { getSettings } from './settings.js';
import { countryOf } from './countries.js';
import { computeTotals } from './calc.js';
import { invoicesBetween, entriesBetween, expenseVatLines, vatLinesOf, registerOf, standardSince, EXPENSE_FOLDERS } from './ledger.js';
import { countryCode } from './einvoice.js';
import { HttpError, wrap, assertYm, monthRange, audit, isDate } from './util.js';

export const datevRouter = Router();

// ───────────── Accounts ─────────────
/** The accounts used, per chart of accounts. Every one of them can be changed by the accountant on import. */
export const DATEV_ACCOUNTS = {
  '03': {
    cash: 1000, transit: 1360, receivable: 1410, payable: 1610,
    rev19: 8400, rev7: 8300, rev0: 8200, small: 8195, small2026: 8192, euService: 8336, thirdCountry: 8338, domestic13b: 8337,
    goods19: 3400, goods7: 3300, goods0: 3200, expense: 4900,
    rcEu: 3123, rcOther: 3125, rcEuNoVat: 3143, rcOtherNoVat: 3145,
  },
  '04': {
    cash: 1600, transit: 1460, receivable: 1210, payable: 3310,
    rev19: 4400, rev7: 4300, rev0: 4200, small: 4185, small2026: 4184, euService: 4336, thirdCountry: 4338, domestic13b: 4337,
    goods19: 5400, goods7: 5300, goods0: 5200, expense: 6300,
    rcEu: 5923, rcOther: 5925, rcEuNoVat: 5943, rcOtherNoVat: 5945,
  },
};
/** Accounts that carry their VAT themselves ("Automatikkonten"): a tax key next to them would be an error. */
const AUTOMATIC = {
  '03': [[3100, 3159], [3300, 3349], [3400, 3449], [8300, 8349], [8400, 8449]],
  '04': [[5300, 5349], [5400, 5449], [5900, 5959], [4300, 4349], [4400, 4449]],
};
const isAutomatic = (skr, account) => (AUTOMATIC[skr] || []).some(([a, b]) => Number(account) >= a && Number(account) <= b);
/** Tax keys for accounts without their own VAT: input VAT 19 % = 9, 7 % = 8. */
const INPUT_KEY = { 19: '9', 7: '8' };

export const datevSettings = (settings = getSettings()) => {
  const d = settings.datev || {};
  return {
    skr: d.skr === '04' ? '04' : '03',
    consultant: /^\d{4,7}$/.test(String(d.consultant || '')) ? String(d.consultant) : '',
    client: /^\d{1,5}$/.test(String(d.client || '')) ? String(d.client) : '',
    accounts: Object.fromEntries(EXPENSE_FOLDERS.map((f) => [f, /^\d{4}$/.test(String(d.accounts?.[f] || '')) ? String(d.accounts[f]) : ''])),
  };
};

// ───────────── Text and numbers as DATEV wants them ─────────────
const CP1252 = { '€': 0x80, '‚': 0x82, 'ƒ': 0x83, '„': 0x84, '…': 0x85, '†': 0x86, '‡': 0x87, 'ˆ': 0x88, '‰': 0x89, 'Š': 0x8a, '‹': 0x8b, 'Œ': 0x8c, 'Ž': 0x8e,
  '‘': 0x91, '’': 0x92, '“': 0x93, '”': 0x94, '•': 0x95, '–': 0x96, '—': 0x97, '˜': 0x98, '™': 0x99, 'š': 0x9a, '›': 0x9b, 'œ': 0x9c, 'ž': 0x9e, 'Ÿ': 0x9f };
const encodable = (ch) => {
  const c = ch.codePointAt(0);
  return (c >= 0x20 && c < 0x7f) || (c >= 0xa0 && c <= 0xff) || CP1252[ch] !== undefined;
};
/**
 * Text that fits into Windows-1252: letters with accents the code page lacks lose the accent (č → c), anything else
 * it cannot hold (Arabic, emoji) is left out. Line breaks and tabs become spaces.
 */
export function ansiText(v, max = 60) {
  let out = '';
  for (const ch of String(v ?? '').normalize('NFC').replace(/[\r\n\t]+/g, ' ')) {
    if (encodable(ch)) { out += ch; continue; }
    const base = ch.normalize('NFD').replace(/[̀-ͯ]/g, '');
    if (base && base !== ch && [...base].every(encodable)) out += base;
  }
  return out.replace(/\s+/g, ' ').trim().slice(0, max).trim();
}
/** The bytes of a text in Windows-1252 (the text has been through ansiText, or is plain ASCII). */
export function encodeAnsi(text) {
  const bytes = [];
  for (const ch of text) {
    const c = ch.codePointAt(0);
    if (c === 0x0d || c === 0x0a || (c >= 0x20 && c < 0x7f) || (c >= 0xa0 && c <= 0xff)) bytes.push(c);
    else if (CP1252[ch] !== undefined) bytes.push(CP1252[ch]);
    else bytes.push(0x3f);
  }
  return Buffer.from(bytes);
}
const q = (v, max) => `"${ansiText(v, max).replace(/"/g, '""')}"`;
/** 123456 → 1234,56 (never negative: the side says which way) */
const amount = (cents) => `${Math.floor(Math.abs(cents) / 100)},${String(Math.abs(cents) % 100).padStart(2, '0')}`;
const ddmm = (iso) => `${iso.slice(8, 10)}${iso.slice(5, 7)}`;
const ymd = (iso) => iso.replace(/-/g, '');
/** Document number as DATEV takes it: letters, digits and $ & % * + - / (36 at most). */
export const belegfeld = (v) => String(v ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^A-Za-z0-9$&%*+\-/]/g, '').slice(0, 36);

export const DATEV_COLUMNS = [
  'Umsatz (ohne Soll/Haben-Kz)', 'Soll/Haben-Kennzeichen', 'WKZ Umsatz', 'Kurs', 'Basis-Umsatz', 'WKZ Basis-Umsatz', 'Konto', 'Gegenkonto (ohne BU-Schlüssel)',
  'BU-Schlüssel', 'Belegdatum', 'Belegfeld 1', 'Belegfeld 2', 'Skonto', 'Buchungstext', 'Postensperre', 'Diverse Adressnummer', 'Geschäftspartnerbank',
  'Sachverhalt', 'Zinssperre', 'Beleglink',
  ...Array.from({ length: 8 }, (_, i) => [`Beleginfo - Art ${i + 1}`, `Beleginfo - Inhalt ${i + 1}`]).flat(),
  'KOST1 - Kostenstelle', 'KOST2 - Kostenstelle', 'Kost-Menge', 'EU-Land u. UStID (Bestimmung)', 'EU-Steuersatz (Bestimmung)', 'Abw. Versteuerungsart',
  'Sachverhalt L+L', 'Funktionsergänzung L+L', 'BU 49 Hauptfunktionstyp', 'BU 49 Hauptfunktionsnummer', 'BU 49 Funktionsergänzung',
  ...Array.from({ length: 20 }, (_, i) => [`Zusatzinformation - Art ${i + 1}`, `Zusatzinformation- Inhalt ${i + 1}`]).flat(),
  'Stück', 'Gewicht', 'Zahlweise', 'Forderungsart', 'Veranlagungsjahr', 'Zugeordnete Fälligkeit', 'Skontotyp', 'Auftragsnummer', 'Buchungstyp',
  'USt-Schlüssel (Anzahlungen)', 'EU-Land (Anzahlungen)', 'Sachverhalt L+L (Anzahlungen)', 'EU-Steuersatz (Anzahlungen)', 'Erlöskonto (Anzahlungen)',
  'Herkunft-Kz', 'Buchungs GUID', 'KOST-Datum', 'SEPA-Mandatsreferenz', 'Skontosperre', 'Gesellschaftername', 'Beteiligtennummer', 'Identifikationsnummer',
  'Zeichnernummer', 'Postensperre bis', 'Bezeichnung SoBil-Sachverhalt', 'Kennzeichen SoBil-Buchung', 'Festschreibung', 'Leistungsdatum',
  'Datum Zuord. Steuerperiode', 'Fälligkeit', 'Generalumkehr (GU)', 'Steuersatz', 'Land', 'Abrechnungsreferenz', 'BVV-Position',
  'EU-Land u. UStID (Ursprung)', 'EU-Steuersatz (Ursprung)', 'Abw. Skontokonto',
];
/** Columns that hold text (written in quotes, also when empty); the others are numbers, accounts and dates. */
const TEXT_COLUMNS = new Set([2, 3, 6, 9, 11, 12, 14, 16, 20, ...Array.from({ length: 16 }, (_, i) => 21 + i), 37, 38, 40, 42,
  ...Array.from({ length: 40 }, (_, i) => 48 + i), 91, 95, 96, 98, 102, 103, 105, 107, 109, 110, 112, 118, 120, 121, 123]);

function line(b) {
  const cells = Array.from({ length: DATEV_COLUMNS.length }, (_, i) => (TEXT_COLUMNS.has(i + 1) ? '""' : ''));
  cells[0] = amount(b.cents);
  cells[1] = `"${b.side}"`;
  cells[6] = String(b.account);
  cells[7] = String(b.contra);
  cells[8] = `"${b.key || ''}"`;
  cells[9] = ddmm(b.date);
  cells[10] = `"${belegfeld(b.doc)}"`;
  cells[13] = q(b.text, 60);
  if (b.euVatId) cells[39] = q(b.euVatId.replace(/[^A-Za-z0-9]/g, '').toUpperCase(), 15);
  cells[113] = '0';
  return cells.join(';');
}

// ───────────── The bookings of a period ─────────────

/** Bookings of one issued invoice or cancellation: receivable against the revenue account of each VAT rate. */
function invoiceBookings(inv, A, home) {
  const text = [inv.client?.company || inv.client?.contact, inv.title].filter(Boolean).join(' ') || (inv.kind === 'storno' ? 'Stornorechnung' : 'Rechnung');
  const base = { date: inv.issue_date, doc: inv.number, text, account: A.receivable };
  const parts = [];
  const treatment = inv.tax_treatment || 'auto';
  if (inv.tax_mode !== 'standard') {
    parts.push({ contra: inv.issue_date >= '2026-01-01' ? A.small2026 : A.small, cents: inv.total_cents });
  } else if (treatment === 'reverse_charge') {
    const abroad = countryCode(inv.client?.country, home) !== home;
    parts.push({ contra: abroad ? A.euService : A.domestic13b, cents: inv.total_cents, euVatId: abroad ? inv.client?.vat_id : '' });
  } else if (treatment === 'export') {
    parts.push({ contra: A.thirdCountry, cents: inv.total_cents });
  } else {
    const t = computeTotals(inv.items, inv.tax_mode, treatment);
    let rest = inv.total_cents;
    for (const l of t.taxLines) {
      const gross = l.base_cents + l.tax_cents;
      rest -= gross;
      parts.push({ contra: l.rate === 19 ? A.rev19 : l.rate === 7 ? A.rev7 : A.rev0, cents: gross, note: [19, 7].includes(l.rate) ? '' : ` USt ${l.rate} %` });
    }
    if (rest) parts.push({ contra: A.rev0, cents: rest });
  }
  return parts.filter((p) => p.cents).map((p) => ({ ...base, ...p, text: `${text}${p.note || ''}`, side: p.cents >= 0 ? 'S' : 'H' }));
}

/** Bookings of one receipt: the expense account of each VAT rate against payables (or the cash box). */
function expenseBookings(e, A, skr, own, deductible, currency) {
  if (!e.amount_cents) return [];
  const text = [e.vendor, e.description].filter(Boolean).join(' ') || 'Beleg';
  const base = { date: e.date, doc: e.doc_number, text, account: e.payment_method === 'cash' ? A.cash : A.payable, side: 'H' };
  // services from abroad where the company owes the VAT itself (§ 13b UStG): accounts that book both sides of it
  if (e.reverse_charge === 'eu' || e.reverse_charge === 'non_eu') {
    const eu = e.reverse_charge === 'eu';
    const contra = deductible ? (eu ? A.rcEu : A.rcOther) : (eu ? A.rcEuNoVat : A.rcOtherNoVat);
    return [{ ...base, contra, cents: e.amount_cents }];
  }
  const goods = e.folder === 'purchase';
  const chosen = e.account || own[e.folder] || '';
  const accountFor = (rate) => {
    if (chosen) return { contra: chosen, key: rate && !isAutomatic(skr, chosen) ? INPUT_KEY[rate] || '' : '' };
    if (goods) return { contra: rate === 19 ? A.goods19 : rate === 7 ? A.goods7 : A.goods0, key: '' };
    return { contra: A.expense, key: rate ? INPUT_KEY[rate] || '' : '' };
  };
  const out = [];
  let rest = e.amount_cents;
  if (deductible) {
    for (const l of expenseVatLines(e, currency)) {
      if (!INPUT_KEY[l.rate]) continue; // a rate Germany does not have: booked without VAT, the accountant decides
      const gross = l.base_cents + l.tax_cents;
      rest -= gross;
      out.push({ ...base, ...accountFor(l.rate), cents: gross });
    }
  }
  if (rest > 0) out.push({ ...base, ...accountFor(0), cents: rest });
  return out;
}

/** Bookings of income that is not one of our invoices: entered by hand, or a day's closing of the cash register. */
function incomeBookings(e, A, charged) {
  if (!e.amount_cents) return [];
  const r = registerOf(e);
  if (r?.kind === 'file') return [];
  const isRegister = e.folder === 'register';
  const text = isRegister ? `Tageseinnahmen Kasse ${e.description || ''}` : [e.vendor, e.description].filter(Boolean).join(' ') || 'Einnahme';
  const account = isRegister || e.payment_method === 'cash' ? A.cash : A.receivable;
  const base = { date: e.date, doc: e.doc_number, text, account, side: 'S' };
  const out = [];
  let rest = e.amount_cents;
  if (charged) {
    for (const l of vatLinesOf(e)) {
      if (![19, 7].includes(l.rate) || !l.gross_cents) continue;
      rest -= l.gross_cents;
      out.push({ ...base, contra: l.rate === 19 ? A.rev19 : A.rev7, cents: l.gross_cents });
    }
    if (rest > 0) out.push({ ...base, contra: A.rev0, cents: rest });
  } else {
    out.push({ ...base, contra: e.date >= '2026-01-01' ? A.small2026 : A.small, cents: rest });
  }
  // what was paid by card (or otherwise without cash) leaves the cash box again, on its way to the bank
  const noCash = isRegister ? (Number(r?.card_cents) || 0) + (Number(r?.other_cents) || 0) : 0;
  if (noCash > 0) out.push({ date: e.date, doc: e.doc_number, text: `Kartenzahlungen Kasse ${e.description || ''}`, account: A.transit, contra: A.cash, side: 'S', cents: Math.min(noCash, e.amount_cents) });
  return out;
}

/**
 * The booking file of a period (dates inside one calendar year).
 * Returns { buffer (Windows-1252), name, count, accounts: the accounts used, skipped: what was left out and why }.
 */
export function buildDatev(start, end, { settings = getSettings(), invoices = invoicesBetween(start, end), entries = entriesBetween(start, end), now = new Date() } = {}) {
  if (countryOf(settings) !== 'DE') throw new HttpError(400, 'ملف DATEV للشركات بألمانيا بس');
  if (!isDate(start) || !isDate(end) || start > end || start.slice(0, 4) !== end.slice(0, 4)) throw new HttpError(400, 'الفترة لازم تكون ضمن سنة وحدة');
  const cfg = datevSettings(settings);
  const A = DATEV_ACCOUNTS[cfg.skr];
  const since = standardSince(settings);
  const currency = settings.region?.currency || 'EUR';
  const bookings = [];
  for (const inv of invoices) bookings.push(...invoiceBookings(inv, A, 'DE'));
  let loans = 0;
  let payroll = 0;
  for (const e of entries) {
    // salaries booked from a payslip: the payroll office books them (with the social security), not this file
    if (e.payroll) { payroll++; continue; }
    const taxed = since !== null && e.date >= since;
    if (EXPENSE_FOLDERS.includes(e.folder)) bookings.push(...expenseBookings(e, A, cfg.skr, cfg.accounts, taxed, currency));
    else if (e.folder === 'income' || e.folder === 'register') bookings.push(...incomeBookings(e, A, taxed));
    else if (e.folder === 'loan') loans++;
  }
  bookings.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));

  const stamp = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}${String(now.getHours()).padStart(2, '0')}${String(now.getMinutes()).padStart(2, '0')}${String(now.getSeconds()).padStart(2, '0')}${String(now.getMilliseconds()).padStart(3, '0')}`;
  const label = start.slice(0, 7) === end.slice(0, 7) ? start.slice(0, 7) : `${start.slice(0, 7)}_${end.slice(0, 7)}`;
  const header = [
    '"EXTF"', 700, 21, '"Buchungsstapel"', 13, stamp, '', '"RE"', '""', '""',
    cfg.consultant || 1001, cfg.client || 1, `${start.slice(0, 4)}0101`, 4, ymd(start), ymd(end),
    q(`NIVO SMART ${label}`, 30), '""', 1, 0, 0, `"${/^[A-Z]{3}$/.test(currency) ? currency : 'EUR'}"`, '', '""', '', '', `"${cfg.skr}"`, '', '', '""', '""',
  ].join(';');
  const text = [header, DATEV_COLUMNS.join(';'), ...bookings.map(line)].join('\r\n') + '\r\n';
  const used = [...new Set(bookings.flatMap((b) => [String(b.account), String(b.contra)]))].sort();
  return {
    buffer: encodeAnsi(text),
    name: `EXTF_Buchungsstapel_${label}.csv`,
    count: bookings.length,
    bookings,
    skr: cfg.skr,
    accounts: used,
    numbers: { consultant: !!cfg.consultant, client: !!cfg.client },
    skipped: { loans, payroll },
  };
}

/** A page of plain words for the accountant that goes next to the file into the month's folder. */
export function datevReadme(result, settings = getSettings()) {
  const A = DATEV_ACCOUNTS[result.skr];
  const lines = [
    'DATEV-Buchungsstapel (EXTF, Format 700 / Buchungsstapel 13)',
    '============================================================',
    '',
    `Datei: ${result.name}`,
    `Buchungszeilen: ${result.count}`,
    `Kontenrahmen: SKR${result.skr}, Sachkontenlänge 4, Wirtschaftsjahr = Kalenderjahr`,
    result.numbers.consultant && result.numbers.client ? '' : 'Berater- und Mandantennummer sind nicht hinterlegt (Platzhalter 1001 / 1) – bitte beim Import zuordnen.',
    '',
    'Die Datei ist ein Buchungsvorschlag aus der Vorerfassung (NIVO SMART). Nichts ist festgeschrieben;',
    'bitte vor der Verarbeitung prüfen und Konten bei Bedarf anpassen.',
    '',
    'Enthalten',
    `- Ausgangsrechnungen und Stornorechnungen: Forderungen ${A.receivable} an Erlöse (${A.rev19} = 19 %, ${A.rev7} = 7 %, ${A.rev0} = ohne USt,`,
    `  ${A.small2026} = Kleinunternehmer ab 2026 / ${A.small} bis 2025, ${A.euService} = sonstige Leistung EU (§ 13b, mit USt-IdNr. des Kunden),`,
    `  ${A.domestic13b} = § 13b Inland, ${A.thirdCountry} = Drittland, nicht steuerbar). Warenlieferungen ins Ausland bitte umkontieren.`,
    `- Eingangsbelege: Aufwand an Verbindlichkeiten ${A.payable} (Barzahlung: Kasse ${A.cash}).`,
    `  Einkäufe: ${A.goods19} / ${A.goods7} / ${A.goods0}; laufende Kosten und Sonstiges: ${A.expense} mit BU-Schlüssel 9 (19 %) bzw. 8 (7 %).`,
    `  Leistungen aus dem Ausland nach § 13b: ${A.rcEu} (EU) / ${A.rcOther} (Drittland); ohne Vorsteuerabzug ${A.rcEuNoVat} / ${A.rcOtherNoVat}.`,
    `- Kasse: Tageseinnahmen ${A.cash} an Erlöse, Kartenzahlungen ${A.transit} (Geldtransit) an ${A.cash}.`,
    '- Beträge brutto; Belegfeld 1 = Rechnungsnummer (bei Eingangsbelegen die Nummer des Lieferanten, soweit erfasst).',
    '',
    'Nicht enthalten',
    '- Zahlungen (Bank, PayPal, Karte): bitte wie gewohnt vom Kontoauszug buchen, die Auszüge liegen im Ordner 05_Kontoauszug.',
    '- Darlehen (Ordner 06_Darlehen) und Privatvorgänge.',
    result.skipped.loans ? `  In diesem Zeitraum: ${result.skipped.loans} Darlehensbuchung(en), siehe Buchungsliste.` : '',
    '- Löhne und Gehälter aus den Lohnabrechnungen (Ordner 09_Personal): bitte aus der Lohnbuchhaltung buchen.',
    result.skipped.payroll ? `  In diesem Zeitraum: ${result.skipped.payroll} Lohnabrechnung(en), siehe Buchungsliste.` : '',
    '',
    `Unternehmen: ${settings.company?.name || ''}${settings.company?.taxNumber ? ` · Steuernummer ${settings.company.taxNumber}` : ''}`,
    '',
  ];
  return lines.filter((l, i, a) => !(l === '' && a[i - 1] === '')).join('\r\n');
}

// ───────────── API ─────────────
const send = (res, r) => {
  res.setHeader('Content-Type', 'text/csv; charset=windows-1252');
  res.setHeader('Content-Disposition', `attachment; filename="${r.name}"`);
  res.setHeader('Cache-Control', 'no-store');
  res.send(r.buffer);
};

/** What the file of a period would hold (for the page: number of lines, accounts, what is missing in the settings). */
datevRouter.get('/datev/info', wrap((req, res) => {
  const settings = getSettings();
  const cfg = datevSettings(settings);
  if (countryOf(settings) !== 'DE') return res.json({ available: false });
  const out = { available: true, ...cfg, defaults: Object.fromEntries(Object.entries(DATEV_ACCOUNTS).map(([k, a]) => [k, { purchase: `${a.goods19} / ${a.goods7}`, subscription: String(a.expense), other: String(a.expense) }])) };
  if (/^\d{4}-\d{2}$/.test(String(req.query.ym || ''))) {
    const { start, end } = monthRange(assertYm(req.query.ym));
    out.count = buildDatev(start, end, { settings }).count;
  }
  res.json(out);
}));

datevRouter.get('/months/:ym/datev', wrap((req, res) => {
  const ym = assertYm(req.params.ym);
  const { start, end } = monthRange(ym);
  const r = buildDatev(start, end);
  if (!r.count) throw new HttpError(400, 'ما في فواتير ولا وصولات بهالشهر');
  audit(req, 'export', 'datev', null, ym);
  send(res, r);
}));

/** Several months at once (a quarter, a whole year): ?from=2026-10&to=2026-12 */
datevRouter.get('/datev', wrap((req, res) => {
  const from = assertYm(String(req.query.from || ''));
  const to = assertYm(String(req.query.to || req.query.from || ''));
  const r = buildDatev(monthRange(from).start, monthRange(to).end);
  if (!r.count) throw new HttpError(400, 'ما في فواتير ولا وصولات بهالفترة');
  audit(req, 'export', 'datev', null, `${from}..${to}`);
  send(res, r);
}));
