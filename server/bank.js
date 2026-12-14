// Bank statements as files: the customer downloads the statement from their online banking and uploads it here.
// No connection to the bank, no bank password, no contract with a data provider.
// Understood formats (what German banks offer for download):
//  - CAMT.053 / CAMT.052 (XML, ISO 20022) — also several of them in one ZIP, as many banks deliver them
//  - MT940 (SWIFT text)
//  - CSV in the usual layouts (Sparkasse, Volksbank, Deutsche Bank, Commerzbank, DKB, ING, N26, Postbank, PayPal …):
//    columns are found by their names, separator and character set are detected
// A PDF statement is still kept as before (folder 05_Kontoauszug), it is just not read.
// Every line becomes a bank transaction of the company. Incoming money is matched to open invoices (the invoice
// number in the purpose, or an exact amount of one single open invoice of that customer); an invoice is only marked
// as paid by itself when its number is in the purpose. Outgoing money is matched to receipts of the same amount
// near the date; what is left shows as "receipt missing" — exactly what the accountant asks for every month.
import fs from 'node:fs';
import crypto from 'node:crypto';
import { Router } from 'express';
import multer from 'multer';
import yauzl from 'yauzl';
import { XMLParser } from 'fast-xml-parser';
import path from 'node:path';
import { db, tx, TMP_DIR, filesDir } from './db.js';
import { assertCan, can } from './permissions.js';
import { HttpError, wrap, str, audit, isDate, assertYm, monthRange, addDays, csvEscape } from './util.js';

const MAX_FILE = 10 * 1024 * 1024;
const MAX_ROWS = 5000;
const MAX_ZIP_ENTRIES = 60;
const MAX_UNZIPPED = 40 * 1024 * 1024;


// ───────────── small helpers ─────────────
const clean = (s, max = 500) => String(s ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
const cleanIban = (s) => String(s ?? '').replace(/\s+/g, '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 34);

/** "1.234,56" · "-1234.56" · "1,234.56" · "12,5" → cents (sign kept). null when it is not a number. */
export function parseAmount(raw) {
  let s = String(raw ?? '').trim().replace(/[€\s ]|EUR/gi, '');
  if (!s) return null;
  let neg = false;
  if (/^\(.*\)$/.test(s)) { neg = true; s = s.slice(1, -1); }
  if (s.endsWith('-')) { neg = true; s = s.slice(0, -1); }
  if (s.startsWith('-')) { neg = !neg; s = s.slice(1); } else if (s.startsWith('+')) s = s.slice(1);
  if (!/^[\d.,']+$/.test(s)) return null;
  const lastComma = s.lastIndexOf(',');
  const lastDot = s.lastIndexOf('.');
  let intPart = s;
  let frac = '';
  const dec = lastComma > lastDot ? ',' : lastDot > lastComma ? '.' : null;
  if (dec) {
    const at = s.lastIndexOf(dec);
    const after = s.slice(at + 1);
    // a single separator followed by exactly three digits is a thousands separator ("1.234"), not decimals
    const onlyOne = s.split(dec).length === 2 && !s.includes(dec === ',' ? '.' : ',');
    if (onlyOne && after.length === 3 && dec === '.') { intPart = s; frac = ''; } else { intPart = s.slice(0, at); frac = after; }
  }
  intPart = intPart.replace(/[.,']/g, '');
  if (!/^\d*$/.test(intPart) || !/^\d*$/.test(frac) || frac.length > 3) return null;
  const cents = Number(intPart || '0') * 100 + Math.round(Number(`0.${frac || '0'}`) * 100);
  if (!Number.isFinite(cents) || cents > 1e13) return null;
  return neg ? -cents : cents;
}

/** "31.12.2026" · "31.12.26" · "2026-12-31" · "12/31/2026" (only when unambiguous) → "2026-12-31" or null */
export function parseDate(raw) {
  const s = String(raw ?? '').trim();
  let m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  let y; let mo; let d;
  if (m) [, y, mo, d] = m;
  else if ((m = s.match(/^(\d{1,2})\.(\d{1,2})\.(\d{2,4})$/))) [, d, mo, y] = m;
  else if ((m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/))) { [, mo, d, y] = m; if (Number(mo) > 12) [mo, d] = [d, mo]; }
  else return null;
  if (String(y).length === 2) y = `20${y}`;
  const iso = `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  return isDate(iso) ? iso : null;
}

/** Bytes → text: UTF-8 when it is valid UTF-8, otherwise Windows-1252 (what most German banks still write). */
function decodeText(buf) {
  let b = buf;
  if (b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf) b = b.subarray(3);
  if (b[0] === 0xff && b[1] === 0xfe) return new TextDecoder('utf-16le').decode(b.subarray(2));
  try { return new TextDecoder('utf-8', { fatal: true }).decode(b); } catch { return new TextDecoder('windows-1252').decode(b); }
}

// ───────────── CAMT (XML) ─────────────
const camtParser = new XMLParser({
  ignoreAttributes: false, attributeNamePrefix: '@', removeNSPrefix: true, parseTagValue: false, trimValues: true,
  processEntities: false, isArray: (name) => ['Stmt', 'Rpt', 'Ntry', 'NtryDtls', 'TxDtls', 'Ustrd'].includes(name),
});
const pick = (o, ...keys) => keys.reduce((v, k) => (v == null ? v : v[k]), o);
const textOf = (v) => (v == null ? '' : typeof v === 'object' ? String(v['#text'] ?? '') : String(v));

export function parseCamt(xml) {
  if (/<!DOCTYPE|<!ENTITY/i.test(xml)) throw new HttpError(400, 'ملف XML مو مسموح');
  const doc = camtParser.parse(xml)?.Document;
  const root = doc?.BkToCstmrStmt || doc?.BkToCstmrAcctRpt;
  if (!root) return null;
  const out = [];
  for (const st of [...(root.Stmt || []), ...(root.Rpt || [])]) {
    const account = cleanIban(pick(st, 'Acct', 'Id', 'IBAN'));
    for (const n of st.Ntry || []) {
      const status = textOf(pick(n, 'Sts', 'Cd') ?? n.Sts);
      if (status && !/BOOK/i.test(status)) continue; // only booked lines, not pending ones
      const amt = n.Amt;
      const base = parseAmount(textOf(amt));
      if (base == null) continue;
      const debit = textOf(n.CdtDbtInd) === 'DBIT';
      const reversal = String(textOf(n.RvslInd)).toLowerCase() === 'true';
      const sign = (debit ? -1 : 1) * (reversal ? -1 : 1);
      const booking = parseDate(textOf(pick(n, 'BookgDt', 'Dt')) || textOf(pick(n, 'BookgDt', 'DtTm')));
      if (!booking) continue;
      const value = parseDate(textOf(pick(n, 'ValDt', 'Dt')) || textOf(pick(n, 'ValDt', 'DtTm')));
      const txs = (n.NtryDtls || []).flatMap((d) => d.TxDtls || []);
      // a batch with several details and their own amounts becomes several lines; otherwise one line for the entry
      const details = txs.length > 1 && txs.every((t) => pick(t, 'Amt') || pick(t, 'AmtDtls', 'TxAmt', 'Amt')) ? txs : [txs[0] || {}];
      for (const t of details) {
        const own = details.length > 1 ? parseAmount(textOf(pick(t, 'Amt') || pick(t, 'AmtDtls', 'TxAmt', 'Amt'))) : null;
        const party = debit ? pick(t, 'RltdPties', 'Cdtr') : pick(t, 'RltdPties', 'Dbtr');
        const partyName = textOf(pick(party, 'Nm') ?? pick(party, 'Pty', 'Nm'));
        const partyIban = cleanIban(pick(t, 'RltdPties', debit ? 'CdtrAcct' : 'DbtrAcct', 'Id', 'IBAN'));
        const ustrd = (pick(t, 'RmtInf', 'Ustrd') || []).map(textOf).join(' ');
        const strd = textOf(pick(t, 'RmtInf', 'Strd', 'CdtrRefInf', 'Ref'));
        const info = textOf(n.AddtlNtryInf);
        out.push({
          booking_date: booking, value_date: value, amount_cents: sign * Math.abs(own ?? base), currency: clean(amt?.['@Ccy'] || 'EUR', 3) || 'EUR',
          counterparty: clean(partyName, 140), iban: partyIban, purpose: clean([ustrd, strd].filter(Boolean).join(' ') || info, 500),
          reference: clean(textOf(pick(t, 'Refs', 'EndToEndId')).replace(/^NOTPROVIDED$/i, '') || textOf(n.AcctSvcrRef), 80), account_iban: account,
        });
      }
    }
  }
  return out;
}

// ───────────── MT940 ─────────────
export function parseMt940(text) {
  if (!/:20:/.test(text) || !/:61:/.test(text)) return null;
  const out = [];
  let account = '';
  let currency = 'EUR';
  const lines = text.replace(/\r/g, '').split('\n');
  // join continuation lines to their tag
  const tags = [];
  for (const line of lines) {
    const m = line.match(/^:(\d{2}[A-Z]?):(.*)$/);
    if (m) tags.push([m[1], m[2]]);
    else if (tags.length && line && line !== '-') tags[tags.length - 1][1] += `\n${line}`;
  }
  let current = null;
  const flush = () => { if (current) out.push(current); current = null; };
  for (const [tag, value] of tags) {
    if (tag === '25') { const v = value.split('/').pop(); account = cleanIban(v); }
    else if (tag === '60F' || tag === '60M') { const m = value.match(/^[CD]\d{6}([A-Z]{3})/); if (m) currency = m[1]; }
    else if (tag === '61') {
      flush();
      const m = value.match(/^(\d{2})(\d{2})(\d{2})(\d{4})?(R?[CD])([A-Z])?([\d,]+)/);
      if (!m) continue;
      const [, yy, mm, dd, entry, mark, , amount] = m;
      const value_date = parseDate(`20${yy}-${mm}-${dd}`);
      let booking = value_date;
      if (entry) {
        // the booking date has no year: the one closest to the value date
        const cand = [-1, 0, 1].map((k) => `${Number(`20${yy}`) + k}-${entry.slice(0, 2)}-${entry.slice(2)}`).filter(isDate);
        cand.sort((a, b) => Math.abs(Date.parse(a) - Date.parse(value_date)) - Math.abs(Date.parse(b) - Date.parse(value_date)));
        booking = cand[0] || value_date;
      }
      const cents = parseAmount(amount);
      if (!booking || cents == null) continue;
      const sign = (mark.endsWith('D') ? -1 : 1) * (mark.startsWith('R') ? -1 : 1);
      const ref = (value.split('\n')[0].match(/(?:NONREF|\/\/)?([A-Z0-9]{4})(.*)$/) || [])[2] || '';
      current = { booking_date: booking, value_date, amount_cents: sign * Math.abs(cents), currency, counterparty: '', iban: '', purpose: '', reference: clean(ref.replace(/^NONREF/, ''), 80), account_iban: account };
    } else if (tag === '86' && current) {
      const v = value.replace(/\n/g, '');
      if (/^\d{3}\?/.test(v) || /\?\d{2}/.test(v)) {
        const sep = v[3] === '?' ? '?' : v.match(/\?(?=\d{2})/) ? '?' : '?';
        const parts = {};
        for (const p of v.split(sep).slice(1)) { const k = p.slice(0, 2); parts[k] = (parts[k] || '') + p.slice(2); }
        const purpose = ['20', '21', '22', '23', '24', '25', '26', '27', '28', '29', '60', '61', '62', '63'].map((k) => parts[k] || '').join('');
        current.purpose = clean(purpose.replace(/^(EREF|KREF|MREF|CRED|DEBT|SVWZ|ABWA|ABWE)\+/g, ' ').replace(/(EREF|KREF|MREF|CRED|DEBT|ABWA|ABWE)\+\S*/g, ' ').replace(/SVWZ\+/g, ''), 500);
        current.counterparty = clean(`${parts['32'] || ''}${parts['33'] || ''}`, 140);
        current.iban = cleanIban(parts['31']);
        const eref = purpose.match(/EREF\+(\S+)/);
        if (eref && !current.reference) current.reference = clean(eref[1], 80);
      } else current.purpose = clean(v, 500);
    } else if (tag === '62F' || tag === '62M') flush();
  }
  flush();
  return out;
}

// ───────────── CSV ─────────────
function splitCsv(text, sep) {
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else quoted = false; } else cell += ch;
    } else if (ch === '"' && cell === '') quoted = true;
    else if (ch === sep) { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(cell); rows.push(row); row = []; cell = '';
      if (rows.length > MAX_ROWS + 50) break;
    } else cell += ch;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.some((c) => c.trim() !== ''));
}

const norm = (h) => String(h).toLowerCase().replace(/[^a-zäöüß0-9]/g, '');
const COLS = {
  date: ['buchungstag', 'buchungsdatum', 'buchung', 'datum', 'bookingdate', 'date', 'transaktionsdatum', 'tag'],
  value: ['valutadatum', 'valuta', 'wertstellung', 'wertstellungsdatum', 'valuedate'],
  amount: ['betrag', 'betrageur', 'betragineur', 'umsatz', 'umsatzineur', 'umsatzeur', 'amount', 'amounteur', 'brutto', 'betragwährung'],
  debit: ['soll', 'sollbetrag', 'ausgang', 'belastung', 'debit', 'lastschrift'],
  credit: ['haben', 'habenbetrag', 'eingang', 'gutschrift', 'credit'],
  sign: ['sollhaben', 'sh', 'kennung', 'debitcredit'],
  currency: ['währung', 'waehrung', 'currency', 'wahrung'],
  party: ['beguenstigterzahlungspflichtiger', 'begünstigterzahlungspflichtiger', 'namezahlungsbeteiligter', 'zahlungsempfängerin', 'zahlungsempfaengerin',
    'auftraggeberempfänger', 'auftraggeberempfaenger', 'empfänger', 'empfaenger', 'auftraggeber', 'zahlungspflichtiger', 'begünstigter', 'beguenstigter',
    'name', 'payee', 'counterparty', 'partner', 'gegenpartei', 'zahlungsbeteiligter', 'empfängerauftraggeber'],
  iban: ['ibanzahlungsbeteiligter', 'kontonummeriban', 'iban', 'kontonummer', 'gegenkonto', 'ibanbegünstigterzahlungspflichtiger', 'kontoiban'],
  purpose: ['verwendungszweck', 'buchungsdetails', 'zweck', 'purpose', 'reference', 'beschreibung', 'description', 'buchungsinformation', 'text', 'details'],
  kind: ['buchungstext', 'umsatzart', 'transaktionstyp', 'typ', 'type', 'vorgang'],
  ref: ['endtoendreferenz', 'endtoendid', 'eref', 'kundenreferenz', 'referenz', 'transaktionscode', 'transaktionsid'],
  account: ['auftragskonto', 'ibanauftragskonto', 'eigenekonto', 'konto'],
};
function findColumn(header, names, used) {
  const h = header.map(norm);
  for (const n of names) { const i = h.findIndex((x, k) => x === n && !used.has(k)); if (i >= 0) return i; }
  for (const n of names) { if (n.length < 5) continue; const i = h.findIndex((x, k) => x.startsWith(n) && !used.has(k)); if (i >= 0) return i; }
  return -1;
}

export function parseCsv(text) {
  const firstLines = text.split(/\r?\n/).slice(0, 40).join('\n');
  const sep = [';', ',', '\t'].map((s) => [s, (firstLines.match(new RegExp(s === '\t' ? '\t' : `\\${s}`, 'g')) || []).length]).sort((a, b) => b[1] - a[1])[0][0];
  const rows = splitCsv(text, sep);
  // the header is the first row (of the first 30, banks put account data above it) that names a date and an amount
  let hi = -1;
  for (let i = 0; i < Math.min(rows.length, 30); i++) {
    const used = new Set();
    if (findColumn(rows[i], COLS.date, used) >= 0 && (findColumn(rows[i], COLS.amount, used) >= 0 || findColumn(rows[i], COLS.debit, used) >= 0)) { hi = i; break; }
  }
  if (hi < 0) return null;
  const header = rows[hi];
  const used = new Set();
  const col = {};
  for (const key of ['value', 'date', 'debit', 'credit', 'amount', 'sign', 'currency', 'iban', 'party', 'purpose', 'kind', 'ref', 'account']) {
    col[key] = findColumn(header, COLS[key], used);
    if (col[key] >= 0) used.add(col[key]);
  }
  const out = [];
  for (const r of rows.slice(hi + 1)) {
    if (out.length >= MAX_ROWS) break;
    const get = (k) => (col[k] >= 0 ? String(r[col[k]] ?? '').trim() : '');
    const booking = parseDate(get('date')) || parseDate(get('value'));
    if (!booking) continue;
    let cents = col.amount >= 0 ? parseAmount(get('amount')) : null;
    if (cents == null && (col.debit >= 0 || col.credit >= 0)) {
      const d = parseAmount(get('debit'));
      const c = parseAmount(get('credit'));
      if (d) cents = -Math.abs(d); else if (c) cents = Math.abs(c);
    }
    if (cents == null || cents === 0) continue;
    const s = get('sign').toUpperCase();
    if (/^(S|D|DEBIT|SOLL)$/.test(s)) cents = -Math.abs(cents);
    else if (/^(H|C|CREDIT|HABEN)$/.test(s)) cents = Math.abs(cents);
    const kind = get('kind');
    out.push({
      booking_date: booking, value_date: parseDate(get('value')), amount_cents: cents, currency: clean(get('currency') || 'EUR', 3).toUpperCase() || 'EUR',
      counterparty: clean(get('party'), 140), iban: cleanIban(get('iban')).length >= 15 ? cleanIban(get('iban')) : '',
      purpose: clean(get('purpose') || kind, 500), reference: clean(get('ref'), 80), account_iban: cleanIban(get('account')).length >= 15 ? cleanIban(get('account')) : '',
    });
  }
  return out;
}

// ───────────── file → lines ─────────────
function unzip(buffer) {
  return new Promise((resolve, reject) => {
    yauzl.fromBuffer(buffer, { lazyEntries: true, validateEntrySizes: true }, (err, zip) => {
      if (err) return reject(new HttpError(400, 'ملف ZIP تالف'));
      const files = [];
      let total = 0;
      let count = 0;
      zip.on('error', () => reject(new HttpError(400, 'ملف ZIP تالف')));
      zip.on('end', () => resolve(files));
      zip.on('entry', (e) => {
        count += 1;
        if (count > MAX_ZIP_ENTRIES) { zip.close(); return reject(new HttpError(400, 'ملف ZIP فيه ملفات كتير')); }
        if (/\/$/.test(e.fileName) || !/\.(xml|sta|mt940|txt|csv)$/i.test(e.fileName)) return zip.readEntry();
        total += e.uncompressedSize;
        if (total > MAX_UNZIPPED) { zip.close(); return reject(new HttpError(400, 'ملف ZIP كبير كتير')); }
        zip.openReadStream(e, (er, stream) => {
          if (er) return reject(new HttpError(400, 'ملف ZIP تالف'));
          const chunks = [];
          let size = 0;
          stream.on('data', (c) => { size += c.length; if (size > MAX_UNZIPPED) { stream.destroy(); reject(new HttpError(400, 'ملف ZIP كبير كتير')); } else chunks.push(c); });
          stream.on('end', () => { files.push({ name: e.fileName, buffer: Buffer.concat(chunks) }); zip.readEntry(); });
          stream.on('error', () => reject(new HttpError(400, 'ملف ZIP تالف')));
        });
      });
      zip.readEntry();
    });
  });
}

const NOT_READABLE = 'ما قدرنا نقرا هالملف كـكشف حساب. نزّل الكشف من البنك بصيغة CSV أو CAMT أو MT940';

/** One file (or a ZIP of statements) → { format, lines }. Throws when nothing in it is a statement. */
export async function readStatement(buffer, name = '') {
  if (buffer[0] === 0x50 && buffer[1] === 0x4b) {
    const parts = await unzip(buffer);
    const lines = [];
    const formats = new Set();
    for (const p of parts) {
      try { const r = await readStatement(p.buffer, p.name); lines.push(...r.lines); formats.add(r.format); } catch { /* not a statement */ }
      if (lines.length > MAX_ROWS) throw new HttpError(400, `الكشف فيه أكتر من ${MAX_ROWS} حركة. نزّلو على فترات أقصر`);
    }
    if (!lines.length) throw new HttpError(400, NOT_READABLE);
    return { format: [...formats].join('+'), lines };
  }
  if (buffer[0] === 0x25 && buffer[1] === 0x50 && buffer[2] === 0x44 && buffer[3] === 0x46) {
    throw new HttpError(400, 'هاد كشف PDF، والبرنامج ما بيقدر يقرا أرقامو. ارفعو كإيصال بمجلد كشف الحساب، أو نزّل من البنك ملف CSV أو CAMT');
  }
  const text = decodeText(buffer);
  let lines = null;
  let format = '';
  if (/^\s*<\?xml|<Document[\s>]/.test(text.slice(0, 2000))) { lines = parseCamt(text); format = 'CAMT'; }
  else if (/(^|\n):20:/.test(text) && /:61:/.test(text)) { lines = parseMt940(text); format = 'MT940'; }
  else { lines = parseCsv(text); format = 'CSV'; }
  if (!lines || !lines.length) throw new HttpError(400, NOT_READABLE);
  if (lines.length > MAX_ROWS) throw new HttpError(400, `الكشف فيه أكتر من ${MAX_ROWS} حركة. نزّلو على فترات أقصر`);
  return { format, lines, name };
}

/** The same bank line uploaded twice (or in two overlapping statements) is stored once. */
function hashOf(l, n) {
  return crypto.createHash('sha256').update([l.account_iban, l.booking_date, l.amount_cents, l.iban, l.counterparty.toLowerCase(), l.purpose.toLowerCase(), l.reference, n].join('|')).digest('hex');
}

// ───────────── matching ─────────────
const invoiceNumbersIn = (purpose) => {
  const up = String(purpose || '').toUpperCase().replace(/\s+/g, '');
  return (n) => n && up.includes(String(n).toUpperCase().replace(/\s+/g, ''));
};

function openInvoices() {
  return db.prepare(`SELECT id, number, total_cents, client_snapshot, issue_date AS invoice_date, due_date FROM invoices
    WHERE kind = 'invoice' AND status = 'issued'`).all().map((r) => {
    let client = {};
    try { client = JSON.parse(r.client_snapshot || '{}'); } catch { /* ignore */ }
    return { ...r, client: client.name || client.company || '' };
  });
}
const sameName = (a, b) => {
  const w = (s) => String(s || '').toLowerCase().replace(/gmbh|ug|e\.?k\.?|ohg|kg|ag|haftungsbeschränkt|&|co\.?/g, ' ').split(/[^a-zäöüß0-9]+/).filter((x) => x.length > 2);
  const A = w(a); const B = new Set(w(b));
  return A.length > 0 && A.some((x) => B.has(x));
};

/** The best invoice for incoming money: { invoice, sure } or null. */
export function matchInvoice(line, invoices) {
  if (line.amount_cents <= 0) return null;
  const has = invoiceNumbersIn(line.purpose + ' ' + line.reference);
  const byNumber = invoices.filter((i) => has(i.number));
  if (byNumber.length === 1) return { invoice: byNumber[0], sure: byNumber[0].total_cents === line.amount_cents };
  const sameAmount = invoices.filter((i) => i.total_cents === line.amount_cents);
  const named = sameAmount.filter((i) => sameName(i.client, line.counterparty));
  if (named.length === 1) return { invoice: named[0], sure: false };
  if (sameAmount.length === 1 && !line.counterparty) return { invoice: sameAmount[0], sure: false };
  return null;
}

/** A receipt of the same amount within 10 days that is not linked to another bank line yet. */
export function matchEntry(line) {
  if (line.amount_cents >= 0) return null;
  const amount = Math.abs(line.amount_cents);
  const from = addDays(line.booking_date, -10);
  const to = addDays(line.booking_date, 10);
  const rows = db.prepare(`SELECT e.id, e.vendor, e.date FROM entries e WHERE e.deleted_at IS NULL AND e.folder IN ('purchase','subscription','other')
    AND e.amount_cents = ? AND e.date BETWEEN ? AND ? AND NOT EXISTS (SELECT 1 FROM bank_transactions b WHERE b.entry_id = e.id)
    ORDER BY abs(julianday(e.date) - julianday(?))`).all(amount, from, to, line.booking_date);
  if (!rows.length) return null;
  const named = rows.find((r) => sameName(r.vendor, line.counterparty));
  return named || (rows.length === 1 ? rows[0] : null);
}

/**
 * Stores the lines (duplicates skipped) and matches them. Invoices whose number is in the purpose and whose amount
 * is the same are marked paid on the booking date. Returns counts for the screen.
 */
export function importLines(lines, { source = '', statementEntryId = null, req = null } = {}) {
  const result = { added: 0, duplicates: 0, invoicesPaid: [], receiptsLinked: 0, from: null, to: null };
  tx(() => {
    const seen = new Map();
    const invoices = openInvoices();
    const ins = db.prepare(`INSERT OR IGNORE INTO bank_transactions (booking_date, value_date, amount_cents, currency, counterparty, iban, purpose, reference, account_iban, hash, source, statement_entry_id)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`);
    for (const l of lines) {
      const key = [l.account_iban, l.booking_date, l.amount_cents, l.iban, l.counterparty, l.purpose, l.reference].join('|');
      const n = seen.get(key) || 0; // two equal lines in one file (two equal coffees on one day) are both real
      seen.set(key, n + 1);
      const info = ins.run(l.booking_date, l.value_date || null, l.amount_cents, l.currency || 'EUR', l.counterparty, l.iban, l.purpose, l.reference, l.account_iban, hashOf(l, n), source, statementEntryId);
      if (!info.changes) { result.duplicates += 1; continue; }
      result.added += 1;
      if (!result.from || l.booking_date < result.from) result.from = l.booking_date;
      if (!result.to || l.booking_date > result.to) result.to = l.booking_date;
      const id = Number(info.lastInsertRowid);
      const inv = matchInvoice(l, invoices);
      if (inv?.sure) {
        db.prepare("UPDATE bank_transactions SET invoice_id = ?, matched_by = 'auto' WHERE id = ?").run(inv.invoice.id, id);
        db.prepare("UPDATE invoices SET status = 'paid', paid_date = ?, updated_at = datetime('now') WHERE id = ? AND status = 'issued'").run(l.booking_date, inv.invoice.id);
        if (req) audit(req, 'paid', 'invoice', inv.invoice.id, { date: l.booking_date, from: 'bank' });
        result.invoicesPaid.push(inv.invoice.number);
        invoices.splice(invoices.indexOf(inv.invoice), 1);
        continue;
      }
      const entry = matchEntry(l);
      if (entry) {
        db.prepare("UPDATE bank_transactions SET entry_id = ?, matched_by = 'auto' WHERE id = ?").run(entry.id, id);
        result.receiptsLinked += 1;
      }
    }
  });
  return result;
}

// ───────────── what the screens and the export need ─────────────
function rowOut(r, invoices) {
  let suggestion = null;
  if (!r.invoice_id && !r.entry_id && !r.ignored && r.amount_cents > 0) {
    const m = matchInvoice(r, invoices);
    if (m) suggestion = { type: 'invoice', id: m.invoice.id, number: m.invoice.number, client: m.invoice.client, total_cents: m.invoice.total_cents };
  }
  const status = r.ignored ? 'ignored' : r.invoice_id ? 'invoice' : r.entry_id ? 'receipt' : r.amount_cents < 0 ? 'missing' : 'open';
  return {
    id: r.id, booking_date: r.booking_date, value_date: r.value_date, amount_cents: r.amount_cents, currency: r.currency,
    counterparty: r.counterparty, iban: r.iban, purpose: r.purpose, status, matched_by: r.matched_by, note: r.note,
    invoice: r.invoice_id ? { id: r.invoice_id, number: r.inv_number } : null,
    entry: r.entry_id ? { id: r.entry_id, vendor: r.entry_vendor, date: r.entry_date, folder: r.entry_folder } : null,
    suggestion,
  };
}

export function bankMonth(ym) {
  const { start, end } = monthRange(ym);
  const rows = db.prepare(`SELECT b.*, i.number AS inv_number, e.vendor AS entry_vendor, e.date AS entry_date, e.folder AS entry_folder
    FROM bank_transactions b LEFT JOIN invoices i ON i.id = b.invoice_id LEFT JOIN entries e ON e.id = b.entry_id AND e.deleted_at IS NULL
    WHERE b.booking_date BETWEEN ? AND ? ORDER BY b.booking_date, b.id`).all(start, end);
  const invoices = openInvoices();
  const list = rows.map((r) => rowOut(r.entry_vendor === null && r.entry_id ? { ...r, entry_id: null } : r, invoices));
  const sum = (f) => list.filter(f).reduce((s, x) => s + x.amount_cents, 0);
  return {
    month: ym,
    transactions: list,
    totals: {
      count: list.length, in_cents: sum((x) => x.amount_cents > 0), out_cents: sum((x) => x.amount_cents < 0),
      missing: list.filter((x) => x.status === 'missing').length, open: list.filter((x) => x.status === 'open').length,
    },
  };
}

/** For the month's checklist and the accountant: are there bank lines, and how many expenses have no receipt. */
export function bankCheck(ym) {
  const { start, end } = monthRange(ym);
  const r = db.prepare(`SELECT count(*) AS n, sum(CASE WHEN amount_cents < 0 AND entry_id IS NULL AND invoice_id IS NULL AND ignored = 0 THEN 1 ELSE 0 END) AS missing
    FROM bank_transactions WHERE booking_date BETWEEN ? AND ?`).get(start, end);
  return { lines: r.n || 0, missing: r.missing || 0 };
}

/** CSV of the month's bank lines for the accountant's package (05_Kontoauszug/Kontoumsaetze.csv). */
export function bankCsv(ym) {
  const data = bankMonth(ym);
  if (!data.transactions.length) return null;
  const q = csvEscape;
  const eur = (c) => (c / 100).toFixed(2).replace('.', ',');
  const STATUS = { invoice: 'Rechnung bezahlt', receipt: 'Beleg zugeordnet', missing: 'BELEG FEHLT', open: 'offen', ignored: 'ohne Beleg (bestätigt)' };
  const head = ['Buchungstag', 'Valuta', 'Betrag', 'Währung', 'Name', 'IBAN', 'Verwendungszweck', 'Zuordnung', 'Rechnung / Beleg', 'Notiz'];
  const lines = data.transactions.map((t) => [t.booking_date.split('-').reverse().join('.'), t.value_date ? t.value_date.split('-').reverse().join('.') : '', eur(t.amount_cents), t.currency,
    t.counterparty, t.iban, t.purpose, STATUS[t.status], t.invoice ? t.invoice.number : t.entry ? `${t.entry.vendor} (${t.entry.date.split('-').reverse().join('.')})` : '', t.note]);
  return '﻿' + [head, ...lines].map((r) => r.map(q).join(';')).join('\r\n') + '\r\n';
}

/** Keeps the original statement next to its receipt. Text and ZIP files are only ever offered as downloads. */
function storeStatementFile(entryId, buffer, originalName) {
  const zip = buffer[0] === 0x50 && buffer[1] === 0x4b;
  const head = buffer.subarray(0, 300).toString('latin1');
  const [ext, mime] = zip ? ['zip', 'application/zip'] : /<\?xml|<Document/.test(head) ? ['xml', 'application/xml'] : /:20:/.test(head) ? ['sta', 'text/plain'] : ['csv', 'text/csv'];
  const stored = `${Date.now()}_${crypto.randomBytes(8).toString('hex')}.${ext}`;
  fs.writeFileSync(path.join(filesDir(), stored), buffer);
  const sha = crypto.createHash('sha256').update(buffer).digest('hex');
  db.prepare('INSERT INTO files (entry_id, original_name, stored_name, mime, size, sha256) VALUES (?,?,?,?,?,?)')
    .run(entryId, str(originalName, 200) || `kontoauszug.${ext}`, stored, mime, buffer.length, sha);
}

// ───────────── API ─────────────
export const bankRouter = Router();

const upload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, TMP_DIR),
    filename: (_req, _file, cb) => cb(null, `bank_${Date.now()}_${crypto.randomBytes(8).toString('hex')}.upload`),
  }),
  limits: { fileSize: MAX_FILE, files: 1 },
  defParamCharset: 'utf8',
});

/** Upload a statement file. The original is kept (CSV/XML/TXT files are stored as text in folder 05_Kontoauszug). */
bankRouter.post('/bank/import', upload.single('file'), wrap(async (req, res) => {
  try {
    if (!req.file) throw new HttpError(400, 'ما في ملف');
    const buffer = fs.readFileSync(req.file.path);
    const { format, lines } = await readStatement(buffer, req.file.originalname);
    // the original statement as a receipt in the bank folder (dated on its last day), so the accountant has it
    const last = lines.reduce((m, l) => (l.booking_date > m ? l.booking_date : m), lines[0].booking_date);
    const first = lines.reduce((m, l) => (l.booking_date < m ? l.booking_date : m), lines[0].booking_date);
    const fmt = (d) => d.split('-').reverse().join('.');
    const entryId = Number(db.prepare(`INSERT INTO entries (folder, date, vendor, description, amount_cents, payment_method, notes)
      VALUES ('bank', ?, ?, ?, 0, 'bank', '')`).run(last, 'Kontoauszug', str(`${format}: ${fmt(first)} – ${fmt(last)} (${lines.length})`, 500)).lastInsertRowid);
    storeStatementFile(entryId, buffer, req.file.originalname);
    const r = importLines(lines, { source: format, statementEntryId: entryId, req });
    audit(req, 'create', 'bank', entryId, { format, added: r.added, duplicates: r.duplicates, paid: r.invoicesPaid.length });
    res.json({ format, lines: lines.length, ...r, entryId });
  } finally {
    if (req.file) fs.rmSync(req.file.path, { force: true });
  }
}));

bankRouter.get('/bank', wrap((req, res) => {
  const ym = String(req.query.month || '');
  assertYm(ym);
  const data = bankMonth(ym);
  // a member without access to the figures sees the lines, but not which invoices were paid
  if (!can(req, 'invoices')) for (const t of data.transactions) { t.invoice = t.invoice ? { id: null, number: '' } : null; t.suggestion = null; }
  res.json(data);
}));

/** What can be linked to a line: open invoices (incoming) or receipts without bank line (outgoing). */
bankRouter.get('/bank/:id/candidates', wrap((req, res) => {
  const row = db.prepare('SELECT * FROM bank_transactions WHERE id = ?').get(Number(req.params.id));
  if (!row) throw new HttpError(404, 'غير موجود');
  if (row.amount_cents > 0) {
    assertCan(req, 'invoices');
    const list = openInvoices().sort((a, b) => Math.abs(a.total_cents - row.amount_cents) - Math.abs(b.total_cents - row.amount_cents)).slice(0, 30)
      .map((i) => ({ id: i.id, number: i.number, client: i.client, total_cents: i.total_cents, date: i.invoice_date }));
    return res.json({ type: 'invoice', list });
  }
  const list = db.prepare(`SELECT e.id, e.vendor, e.date, e.amount_cents, e.folder FROM entries e WHERE e.deleted_at IS NULL AND e.folder IN ('purchase','subscription','other')
    AND e.date BETWEEN ? AND ? AND NOT EXISTS (SELECT 1 FROM bank_transactions b WHERE b.entry_id = e.id AND b.id != ?)
    ORDER BY abs(e.amount_cents - ?), abs(julianday(e.date) - julianday(?)) LIMIT 30`)
    .all(addDays(row.booking_date, -45), addDays(row.booking_date, 45), row.id, Math.abs(row.amount_cents), row.booking_date);
  res.json({ type: 'receipt', list });
}));

/** Link a line: { invoice_id } (marks the invoice paid on the booking date), { entry_id }, { ignore: true, note }, or { clear: true }. */
bankRouter.post('/bank/:id/link', wrap((req, res) => {
  const row = db.prepare('SELECT * FROM bank_transactions WHERE id = ?').get(Number(req.params.id));
  if (!row) throw new HttpError(404, 'غير موجود');
  const b = req.body || {};
  tx(() => {
    if (b.clear) {
      db.prepare("UPDATE bank_transactions SET invoice_id = NULL, entry_id = NULL, ignored = 0, matched_by = NULL, note = '' WHERE id = ?").run(row.id);
      audit(req, 'update', 'bank', row.id, 'clear');
      return;
    }
    if (b.invoice_id) {
      assertCan(req, 'invoices');
      if (row.amount_cents <= 0) throw new HttpError(400, 'هي حركة طالعة، ما بتنربط بفاتورة');
      const inv = db.prepare('SELECT id, status, kind FROM invoices WHERE id = ?').get(Number(b.invoice_id));
      if (!inv || inv.kind !== 'invoice' || !['issued', 'paid'].includes(inv.status)) throw new HttpError(400, 'الفاتورة لازم تكون صادرة');
      db.prepare("UPDATE bank_transactions SET invoice_id = ?, entry_id = NULL, ignored = 0, matched_by = 'manual' WHERE id = ?").run(inv.id, row.id);
      db.prepare("UPDATE invoices SET status = 'paid', paid_date = ?, updated_at = datetime('now') WHERE id = ? AND status = 'issued'").run(row.booking_date, inv.id);
      audit(req, 'paid', 'invoice', inv.id, { date: row.booking_date, from: 'bank' });
      return;
    }
    if (b.entry_id) {
      if (row.amount_cents >= 0) throw new HttpError(400, 'هي حركة داخلة، ما بتنربط بإيصال مصروف');
      const e = db.prepare("SELECT id FROM entries WHERE id = ? AND deleted_at IS NULL AND folder IN ('purchase','subscription','other')").get(Number(b.entry_id));
      if (!e) throw new HttpError(400, 'الإيصال مو موجود');
      db.prepare("UPDATE bank_transactions SET entry_id = NULL WHERE entry_id = ? AND id != ?").run(e.id, row.id);
      db.prepare("UPDATE bank_transactions SET entry_id = ?, invoice_id = NULL, ignored = 0, matched_by = 'manual' WHERE id = ?").run(e.id, row.id);
      audit(req, 'update', 'bank', row.id, { entry: e.id });
      return;
    }
    if (b.ignore) {
      db.prepare("UPDATE bank_transactions SET ignored = 1, invoice_id = NULL, entry_id = NULL, matched_by = 'manual', note = ? WHERE id = ?").run(str(b.note, 200), row.id);
      audit(req, 'update', 'bank', row.id, 'ignore');
      return;
    }
    throw new HttpError(400, 'شو بدك تربط؟');
  });
  res.json({ ok: true });
}));

/** Removes all lines of one uploaded statement (wrong file). The statement's receipt goes to the trash. */
bankRouter.delete('/bank/statement/:entryId', wrap((req, res) => {
  const id = Number(req.params.entryId);
  const n = db.prepare('SELECT count(*) AS n FROM bank_transactions WHERE statement_entry_id = ?').get(id).n;
  if (!n) throw new HttpError(404, 'غير موجود');
  tx(() => {
    db.prepare('DELETE FROM bank_transactions WHERE statement_entry_id = ?').run(id);
    db.prepare("UPDATE entries SET deleted_at = datetime('now') WHERE id = ? AND folder = 'bank'").run(id);
  });
  audit(req, 'delete', 'bank', id, { lines: n });
  res.json({ ok: true, removed: n });
}));
