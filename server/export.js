import fs from 'node:fs';
import path from 'node:path';
import { Router } from 'express';
import { ZipArchive } from 'archiver';
import PDFDocument from 'pdfkit';
import { db, filesDir, invoicesDir, backupsDir, TMP_DIR, storedPath } from './db.js';
import { getSettings } from './settings.js';
import { monthData } from './routes.js';
import { getInvoicePdf, parseInvoice } from './invoices.js';
import { registerFonts, pdfToBuffer, safeHex } from './pdf/common.js';
import { HttpError, csvEscape, wrap, assertYm, monthRange, fmtEur, fmtNum, fmtDate, safeFileName, audit, todayLocal, moneyContext } from './util.js';
import { vatPart, registerOf, vatLinesOf, expenseVatLines } from './ledger.js';
import { countryOf, currencyOf, countryInfo, countryName, smallRefOf, formatVatId } from './countries.js';
import { heavy, breathe } from './queue.js';
import { buildDatev, datevReadme } from './datev.js';
import { bankCsv } from './bank.js';
import { cashCsv, cashPdf } from './cashbook.js';
import { staffCsv, staffPdf, payslipsOf } from './employees.js';
import { trackedHours, timesheetCsv, timesheetPdf } from './time.js';
import { tripsOfMonth, tripsCsv, tripsPdf } from './trips.js';
import { buildReport, reportPdf } from './reports.js';

export const exportRouter = Router();

const MONTHS_DE = ['Januar', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember'];
const FOLDER_DIRS = {
  invoices: '01_Ausgangsrechnungen',
  income: '01_Ausgangsrechnungen',
  purchase: '02_Einkaeufe',
  subscription: '03_Abonnements_Fixkosten',
  other: '04_Sonstige_Ausgaben',
  bank: '05_Kontoauszug',
  loan: '06_Darlehen',
  register: '07_Kasse',
};
const FOLDER_LABEL = {
  income: 'Einnahme (extern)',
  purchase: 'Einkauf',
  subscription: 'Abo / Fixkosten',
  other: 'Sonstige Ausgabe',
  bank: 'Kontoauszug',
  loan: 'Darlehen',
  register: 'Kasse – Tagesabschluss',
};
/** A register entry is a day's closing (Z report) or one of the register's own export files. */
const registerLabel = (e) => (registerOf(e)?.kind === 'file' ? 'Kasse – Export' : 'Kasse – Tagesabschluss');
const artOf = (folder, e) => (folder === 'loan' ? loanLabel(e) : folder === 'register' ? registerLabel(e) : FOLDER_LABEL[folder]);
const loanLabel = (e) => (e.loan_kind === 'repaid' ? 'Darlehen – Rückzahlung' : 'Darlehen – erhalten');
const METHOD_DE = { card: 'Karte', bank: 'Überweisung', cash: 'Bar', paypal: 'PayPal', other: 'Sonstige' };

export function monthLabel(ym) {
  const [y, m] = ym.split('-').map(Number);
  return `${MONTHS_DE[m - 1]} ${y}`;
}

function extOf(mime, name = '') {
  const known = {
    'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/heic': 'heic', 'image/heif': 'heif', 'application/pdf': 'pdf',
    // files of the cash register
    'text/csv': 'csv', 'text/plain': 'txt', 'text/tab-separated-values': 'tsv', 'application/json': 'json', 'application/xml': 'xml',
    'application/zip': 'zip', 'application/x-zip-compressed': 'zip', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx',
    'application/x-cfb': 'xls', 'application/vnd.ms-excel': 'xls', 'application/vnd.oasis.opendocument.spreadsheet': 'ods',
  }[mime];
  if (known) return known;
  const own = /\.([a-z0-9]{1,5})$/i.exec(name)?.[1];
  return own ? own.toLowerCase() : 'bin';
}

// Decide file names for every entry file so CSV, PDF and ZIP agree
function planFiles(data) {
  const plan = [];
  const used = new Set();
  const unique = (dir, name) => {
    let candidate = name;
    let i = 2;
    while (used.has(`${dir}/${candidate}`)) {
      candidate = name.replace(/(\.[a-z0-9]+)$/i, `_${i}$1`);
      i++;
    }
    used.add(`${dir}/${candidate}`);
    return candidate;
  };
  for (const inv of data.invoices) {
    const cl = inv.client?.company || inv.client?.contact || '';
    const name = unique(FOLDER_DIRS.invoices, `${safeFileName(inv.number)}_${safeFileName(cl, 40)}.pdf`);
    plan.push({ type: 'invoice', id: inv.id, dir: FOLDER_DIRS.invoices, name });
    inv.zipName = name;
  }
  const cur = moneyContext().currency;
  for (const folder of ['income', 'purchase', 'subscription', 'other', 'bank', 'loan', 'register']) {
    for (const e of data.entries[folder] || []) {
      e.zipNames = [];
      const amount = e.amount_cents ? `_${fmtNum(e.amount_cents)}${cur}` : '';
      const label = folder === 'register' ? (registerOf(e)?.kind === 'file' ? 'Kasse_Export' : 'Z-Bon') : FOLDER_LABEL[folder];
      const base = `${e.date}_${safeFileName(e.vendor || label, 40)}${amount}`;
      e.files.forEach((f, idx) => {
        const suffix = e.files.length > 1 ? `_Teil${idx + 1}` : '';
        const name = unique(FOLDER_DIRS[folder], `${base}${suffix}.${extOf(f.mime, f.original_name)}`);
        plan.push({ type: 'file', id: f.id, dir: FOLDER_DIRS[folder], name });
        e.zipNames.push(name);
      });
    }
  }
  return plan;
}


function buildCsv(data) {
  const head = ['Datum', 'Belegnummer', 'Art', 'Geschäftspartner', 'Beschreibung', 'Netto', 'USt-Satz', 'USt', 'Einnahme (brutto)', 'Ausgabe (brutto)',
    'Zahlungsart', 'Status', 'Datei', 'Notiz für die Steuerberatung', 'Darlehen (erfolgsneutral)'];
  const rows = [head];
  for (const inv of data.invoices) {
    const kind = inv.kind === 'storno' ? 'Stornorechnung' : 'Ausgangsrechnung';
    const status = inv.kind === 'storno' ? 'Storno' : inv.status === 'paid' ? `Bezahlt ${fmtDate(inv.paid_date)}` : inv.status === 'cancelled' ? 'Storniert' : 'Offen';
    rows.push([fmtDate(inv.issue_date), inv.number, kind, inv.client?.company || inv.client?.contact || '', inv.title || '',
      fmtNum(inv.net_cents), inv.tax_cents ? '' : '0 %', fmtNum(inv.tax_cents), fmtNum(inv.total_cents), '', 'Überweisung', status, inv.zipName, inv.internal_note || '']);
  }
  for (const e of data.entries.register || []) {
    // one line per VAT rate of a day's closing, so the accountant can book it as it is
    const r = registerOf(e);
    const pay = r?.kind === 'file' ? '' : [r?.cash_cents ? `Bar ${fmtNum(r.cash_cents)}` : '', r?.card_cents ? `Karte ${fmtNum(r.card_cents)}` : '', r?.other_cents ? `Sonstige ${fmtNum(r.other_cents)}` : ''].filter(Boolean).join(' · ');
    const lines = vatLinesOf(e);
    const files = (e.zipNames || []).join(', ');
    const status = r?.kind === 'file' ? 'Export der Kasse' : e.files.length ? 'Z-Bon vorhanden' : 'Z-BON FEHLT';
    if (!lines.length) {
      rows.push([fmtDate(e.date), '', registerLabel(e), e.vendor, [e.description, pay].filter(Boolean).join(' – '), '', '', '', e.amount_cents ? fmtNum(e.amount_cents) : '', '', pay ? 'Bar/Karte' : '', status, files, e.notes || '']);
    }
    for (const l of lines) {
      const vat = vatPart(l.gross_cents, l.rate);
      rows.push([fmtDate(e.date), '', registerLabel(e), e.vendor, [e.description, pay].filter(Boolean).join(' – '),
        fmtNum(l.gross_cents - vat), `${l.rate} %`, fmtNum(vat), fmtNum(l.gross_cents), '', 'Bar/Karte', status, files, e.notes || '']);
    }
  }
  for (const folder of ['income', 'purchase', 'subscription', 'other', 'bank', 'loan']) {
    for (const e of data.entries[folder] || []) {
      const isIncome = folder === 'income';
      const isBank = folder === 'bank';
      const isLoan = folder === 'loan';
      const rate = Number(e.vat_rate) || 0;
      const vat = rate ? vatPart(e.amount_cents, rate) : 0;
      const art = isLoan ? loanLabel(e) : FOLDER_LABEL[folder];
      const desc = [e.description, isLoan && e.due_date ? `Rückzahlung bis ${fmtDate(e.due_date)}` : ''].filter(Boolean).join(' – ');
      // an e-invoice with several VAT rates: one line per rate with the invoice's own amounts (and one for the rest without VAT)
      const perRate = !isIncome && !isBank && !isLoan ? expenseVatLines(e, moneyContext().currency) : [];
      if (perRate.length > 1) {
        const status = e.files.length ? 'Beleg vorhanden' : 'BELEG FEHLT';
        let rest = e.amount_cents;
        for (const l of perRate) {
          rest -= l.base_cents + l.tax_cents;
          rows.push([fmtDate(e.date), e.doc_number || '', art, e.vendor, desc, fmtNum(l.base_cents), `${l.rate} %`, fmtNum(l.tax_cents), '', fmtNum(l.base_cents + l.tax_cents),
            METHOD_DE[e.payment_method] || '', status, (e.zipNames || []).join(', '), e.notes || '', '']);
        }
        if (rest > 0) rows.push([fmtDate(e.date), e.doc_number || '', art, e.vendor, desc, fmtNum(rest), '0 %', fmtNum(0), '', fmtNum(rest), METHOD_DE[e.payment_method] || '', status, (e.zipNames || []).join(', '), '', '']);
        continue;
      }
      rows.push([fmtDate(e.date), e.doc_number || '', art, e.vendor, desc,
        rate ? fmtNum(e.amount_cents - vat) : '', e.vat_rate === null || e.vat_rate === undefined ? '' : `${rate} %`, rate ? fmtNum(vat) : '',
        isIncome ? fmtNum(e.amount_cents) : '', !isIncome && !isBank && !isLoan ? fmtNum(e.amount_cents) : '',
        isBank ? '' : METHOD_DE[e.payment_method] || '',
        isLoan ? (e.files.length ? 'Beleg vorhanden' : e.loan_kind === 'repaid' ? '' : 'VERTRAG FEHLT') : isBank ? (e.files.length ? 'Beleg vorhanden' : '') : e.files.length ? 'Beleg vorhanden' : 'BELEG FEHLT',
        (e.zipNames || []).join(', '), e.notes || '',
        isLoan ? `${e.loan_kind === 'repaid' ? '-' : ''}${fmtNum(e.amount_cents)}` : '']);
    }
  }
  rows.push([]);
  rows.push(['', '', 'Summe Einnahmen', '', '', '', '', '', fmtNum(data.totals.income_cents), '', '', '', '', '']);
  rows.push(['', '', 'Summe Ausgaben', '', '', '', '', '', '', fmtNum(data.totals.expenses_cents), '', '', '', '']);
  if (data.totals.loan_received_cents || data.totals.loan_repaid_cents) {
    rows.push(['', '', 'Darlehen erhalten (keine Einnahme)', '', '', '', '', '', '', '', '', '', '', '', fmtNum(data.totals.loan_received_cents)]);
    rows.push(['', '', 'Darlehen zurückgezahlt (keine Ausgabe)', '', '', '', '', '', '', '', '', '', '', '', `-${fmtNum(data.totals.loan_repaid_cents)}`]);
  }
  if (data.note) rows.push(['', '', 'Hinweis zum Monat', '', data.note, '', '', '', '', '', '', '', '', '']);
  // every line as wide as the head (spreadsheets and DATEV imports like even columns)
  return '\ufeff' + rows.map((r) => (r.length ? [...r, ...Array(Math.max(0, head.length - r.length)).fill('')] : r).map(csvEscape).join(';')).join('\r\n');
}

async function buildSummaryPdf(data, settings) {
  const doc = new PDFDocument({ size: 'A4', margins: { top: 50, bottom: 40, left: 50, right: 50 }, bufferPages: true,
    info: { Title: `Monatsübersicht ${monthLabel(data.ym)}`, Author: settings.company.name } });
  registerFonts(doc, 'inter');
  const accent = safeHex(settings.invoice.accentColor);
  const W = 595.28 - 100;
  const dark = '#111827';
  const mid = '#6b7280';
  let y = 50;
  const text = (s, x, yy, o = {}) => {
    doc.font(o.font || 'R').fontSize(o.size || 9).fillColor(o.color || dark).text(String(s ?? ''), x, yy, { width: o.width, align: o.align || 'left', lineBreak: o.lineBreak ?? true });
  };
  const ensure = (h) => { if (y + h > 790) { doc.addPage(); y = 50; } };

  text(settings.company.name, 50, y, { font: 'B', size: 11, color: accent });
  text(`Erstellt am ${fmtDate(todayLocal())}`, 50, y, { size: 8, color: mid, width: W, align: 'right' });
  y += 22;
  text(`Buchhaltungsunterlagen ${monthLabel(data.ym)}`, 50, y, { font: 'B', size: 18 });
  y += 28;
  const c = settings.company;
  text([c.owner && `Inhaberin/Inhaber: ${c.owner}`, [c.street, [c.zip, c.city].filter(Boolean).join(' ')].filter(Boolean).join(', '), c.vatId && `USt-IdNr.: ${formatVatId(c.vatId)}`, c.taxNumber && `${countryInfo(countryOf(settings)).idLabel || 'Steuernr.'}: ${c.taxNumber}`,
    settings.tax.mode === 'kleinunternehmer' ? `Besteuerung: Kleinunternehmer${smallRefOf(settings) ? ` (${smallRefOf(settings)})` : ''}` : 'Besteuerung: Regelbesteuerung',
    `Land: ${countryName(countryOf(settings), 'de')} · Währung: ${currencyOf(settings)}`].filter(Boolean).join('\n'), 50, y, { size: 8.5, color: mid, width: W });
  y = doc.y + 16;

  // Totals boxes
  const gross = settings.tax.mode !== 'kleinunternehmer';
  const boxes = [
    [gross ? 'Einnahmen (brutto)' : 'Einnahmen', data.totals.income_cents],
    [gross ? 'Ausgaben (brutto)' : 'Ausgaben', data.totals.expenses_cents],
    [gross ? 'Ergebnis netto (vorläufig)' : 'Ergebnis (vorläufig)', data.totals.profit_cents],
  ];
  const bw = (W - 20) / 3;
  boxes.forEach(([label, cents], i) => {
    const x = 50 + i * (bw + 10);
    doc.save().roundedRect(x, y, bw, 52, 6).fill(i === 2 ? accent : '#f3f4f6').restore();
    text(label, x + 12, y + 10, { size: 8.5, color: i === 2 ? '#ffffff' : mid, width: bw - 24 });
    text(fmtEur(cents), x + 12, y + 25, { font: 'B', size: 14, color: i === 2 ? '#ffffff' : dark, width: bw - 24 });
  });
  y += 70;

  // What is in this package: every folder with its entries and files, the empty ones too (nothing hidden)
  {
    const reg = data.entries.register || [];
    const showRegister = !!data.checks.register || reg.length > 0;
    const count = (list) => [list.length, list.reduce((s, e) => s + e.files.length, 0)];
    const rows = [
      ['01_Ausgangsrechnungen', 'Ausgangsrechnungen und Einnahmen ohne Rechnung', data.invoices.length + data.entries.income.length, data.invoices.length + data.entries.income.reduce((s, e) => s + e.files.length, 0)],
      ['02_Einkaeufe', 'Einkäufe (Waren, Material)', ...count(data.entries.purchase)],
      ['03_Abonnements_Fixkosten', 'Abos, Miete, Versicherungen, Telefon …', ...count(data.entries.subscription)],
      ['04_Sonstige_Ausgaben', 'Sonstige Ausgaben', ...count(data.entries.other)],
      ['05_Kontoauszug', 'Kontoauszüge', ...count(data.entries.bank)],
      ['06_Darlehen', 'Darlehen erhalten / zurückgezahlt', ...count(data.entries.loan || [])],
      ...(showRegister ? [['07_Kasse', 'Kasse: Tagesabschlüsse (Z-Bons) und Exporte der Kasse', ...count(reg)]] : []),
    ];
    const cols = [{ w: 150 }, { w: W - 150 - 140 }, { w: 70, a: 'right' }, { w: 70, a: 'right' }];
    ensure(40 + rows.length * 15);
    text('Inhalt dieses Pakets', 50, y, { font: 'B', size: 11.5 });
    y += 18;
    const head = ['Ordner', 'Inhalt', 'Einträge', 'Dateien'];
    doc.save().rect(50, y - 2, W, 15).fill('#f3f4f6').restore();
    let x = 50;
    head.forEach((h, i) => { text(h, x + 4, y + 1, { font: 'B', size: 8, color: mid, width: cols[i].w - 8, align: cols[i].a }); x += cols[i].w; });
    y += 16;
    for (const r of rows) {
      const h = Math.max(14, doc.font('R').fontSize(8.3).heightOfString(r[1], { width: cols[1].w - 8 }) + 4);
      ensure(h);
      x = 50;
      r.forEach((v, i) => { text(i >= 2 ? (v ? String(v) : '–') : v, x + 4, y, { size: 8.3, width: cols[i].w - 8, align: cols[i].a, font: i === 0 ? 'B' : 'R', color: i >= 2 && !v ? mid : dark }); x += cols[i].w; });
      y += h;
    }
    text('Dazu: 00_Monatsuebersicht (diese Übersicht) und 00_Buchungsliste (alle Buchungen als CSV, für DATEV und Excel).', 50, y + 2, { size: 7.8, color: mid, width: W });
    y = doc.y + 14;
  }

  // Notes for the accountant: month note + every note written on a receipt, invoice or loan of this month
  const noteLines = [];
  if (data.note && data.note.trim()) noteLines.push({ head: 'Hinweis zum Monat', body: data.note.trim() });
  for (const inv of data.invoices) {
    if (inv.internal_note && inv.internal_note.trim()) noteLines.push({ head: `${fmtDate(inv.issue_date)} · ${inv.number} · ${inv.client?.company || inv.client?.contact || ''} · ${fmtEur(inv.total_cents)}`, body: inv.internal_note.trim() });
  }
  for (const folder of ['income', 'purchase', 'subscription', 'other', 'bank', 'loan', 'register']) {
    for (const e of data.entries[folder] || []) {
      if (!e.notes || !e.notes.trim()) continue;
      const art = artOf(folder, e);
      const due = folder === 'loan' && e.due_date ? ` · Rückzahlung bis ${fmtDate(e.due_date)}` : '';
      noteLines.push({ head: `${fmtDate(e.date)} · ${art} · ${e.vendor || ''}${e.amount_cents ? ` · ${fmtEur(e.amount_cents)}` : ''}${due}`, body: e.notes.trim() });
    }
  }
  if (noteLines.length) {
    const inner = W - 28;
    ensure(60);
    text('Hinweise & Notizen für die Steuerberatung', 50, y, { font: 'B', size: 11.5, color: '#02112d' });
    y += 19;
    for (const n of noteLines) {
      const h = doc.font('B').fontSize(8.2).heightOfString(n.head, { width: inner }) + doc.font('R').fontSize(8.8).heightOfString(n.body, { width: inner }) + 14;
      ensure(h + 4);
      doc.save().roundedRect(50, y, W, h, 5).fill('#eef5ff').restore();
      doc.save().rect(50, y, 3.5, h).fill(accent).restore();
      text(n.head, 62, y + 6, { font: 'B', size: 8.2, color: '#0050c8', width: inner });
      text(n.body, 62, doc.y + 1, { size: 8.8, color: dark, width: inner });
      y += h + 5;
    }
    y += 10;
  }

  const missing = [];
  for (const f of ['purchase', 'subscription', 'other', 'income']) for (const e of data.entries[f]) if (!e.files.length) missing.push(e);
  const missSubs = data.subscriptions.filter((s) => !s.entry_id);
  const missingZ = (data.entries.register || []).filter((e) => registerOf(e)?.kind !== 'file' && e.amount_cents > 0 && !e.files.length);
  const regCheck = data.checks.register;
  const loanNoContract = (data.entries.loan || []).filter((e) => e.loan_kind === 'received' && !e.files.length);
  const shortDate = (d) => `${d.slice(8, 10)}.${d.slice(5, 7)}.`;
  const regGaps = regCheck?.enabled ? regCheck.missingDays : [];
  const regFileMissing = regCheck?.enabled && regCheck.active && !regCheck.file;
  const bankMissing = data.checks.bank?.missing || 0;
  if (missing.length || missSubs.length || missingZ.length || !data.checks.bankStatement || regGaps.length || regFileMissing || loanNoContract.length || bankMissing) {
    const lines = [];
    if (!data.checks.bankStatement) lines.push('• Kontoauszug für diesen Monat fehlt noch.');
    if (bankMissing) lines.push(`• Kontoauszug: ${bankMissing} Abbuchung${bankMissing === 1 ? '' : 'en'} ohne Beleg (Liste: 05_Kontoauszug/Kontoumsaetze_…csv).`);
    for (const e of missing) lines.push(`• Beleg fehlt: ${fmtDate(e.date)} ${e.vendor || ''} ${fmtEur(e.amount_cents)}`);
    for (const s of missSubs) lines.push(`• Abo ohne Beleg: ${s.name} (${fmtEur(s.amount_cents)})`);
    for (const e of missingZ) lines.push(`• Z-Bon fehlt: Tagesabschluss ${fmtDate(e.date)} ${fmtEur(e.amount_cents)}`);
    if (regGaps.length) lines.push(`• Kasse: kein Tagesabschluss an ${regGaps.length} Arbeitstag${regGaps.length === 1 ? '' : 'en'} (${regGaps.map(shortDate).join(', ')}).`);
    if (regFileMissing) lines.push('• Kasse: der Export der Kasse für den Monat (Journal / DSFinV-K) fehlt noch.');
    for (const e of loanNoContract) lines.push(`• Darlehensvertrag fehlt: ${fmtDate(e.date)} ${e.vendor || ''} ${fmtEur(e.amount_cents)}`);
    const h = lines.reduce((sum, l) => sum + doc.font('R').fontSize(8.5).heightOfString(l, { width: W - 24 }), 0) + 30;
    ensure(h);
    doc.save().roundedRect(50, y, W, h, 6).fill('#fef3c7').restore();
    text('Hinweise', 62, y + 9, { font: 'B', size: 9, color: '#92400e' });
    text(lines.join('\n'), 62, y + 23, { size: 8.5, color: '#78350f', width: W - 24 });
    y += h + 14;
  }

  const section = (title, rows, cols, sumLabel, sumCents) => {
    ensure(60);
    text(title, 50, y, { font: 'B', size: 11.5 });
    y += 18;
    let x = 50;
    doc.save().rect(50, y - 3, W, 16).fill('#f3f4f6').restore();
    for (const col of cols) { text(col.h, x + 4, y, { font: 'M', size: 7.8, color: mid, width: col.w - 8, align: col.a }); x += col.w; }
    y += 17;
    if (!rows.length) { text('Keine Einträge', 54, y, { size: 8.5, color: mid }); y += 16; }
    for (const r of rows) {
      doc.font('R').fontSize(8.3);
      const h = Math.max(...cols.map((col, i) => doc.heightOfString(String(r[i] ?? ''), { width: col.w - 8 }))) + 6;
      ensure(h);
      x = 50;
      cols.forEach((col, i) => { text(r[i], x + 4, y, { size: 8.3, width: col.w - 8, align: col.a, color: String(r[i]).includes('FEHLT') ? '#b91c1c' : dark }); x += col.w; });
      y += h;
      doc.save().moveTo(50, y - 2).lineTo(50 + W, y - 2).lineWidth(0.4).strokeColor('#e5e7eb').stroke().restore();
    }
    if (sumLabel) {
      text(sumLabel, 50, y + 2, { font: 'B', size: 9, width: W - 110 });
      text(fmtEur(sumCents), 50 + W - 110, y + 2, { font: 'B', size: 9, width: 106, align: 'right' });
      y += 18;
    }
    y += 12;
  };

  const invCols = [{ h: 'Datum', w: 60 }, { h: 'Nummer', w: 82 }, { h: 'Kunde', w: 150 }, { h: 'Status', w: 93 }, { h: 'Betrag', w: W - 385, a: 'right' }];
  const invRows = data.invoices.map((i) => [fmtDate(i.issue_date), i.number, [i.client?.company || i.client?.contact || '', i.internal_note ? `Notiz: ${i.internal_note}` : ''].filter(Boolean).join('\n'),
    i.kind === 'storno' ? 'Stornorechnung' : i.status === 'paid' ? 'Bezahlt' : i.status === 'cancelled' ? 'Storniert' : 'Offen', fmtEur(i.total_cents)]);
  for (const e of data.entries.income) invRows.push([fmtDate(e.date), 'extern', e.vendor, e.files.length ? 'Beleg anbei' : 'BELEG FEHLT', fmtEur(e.amount_cents)]);
  for (const e of data.entries.register || []) {
    if (registerOf(e)?.kind === 'file') continue;
    invRows.push([fmtDate(e.date), 'Kasse', 'Tagesabschluss', e.files.length ? 'Z-Bon anbei' : 'Z-BON FEHLT', fmtEur(e.amount_cents)]);
  }
  section('Einnahmen – Ausgangsrechnungen und Kasse', invRows, invCols, 'Summe Einnahmen', data.totals.income_cents);

  const reg = data.entries.register || [];
  if (!reg.length && data.checks.register?.enabled) {
    section('Kasse – Tagesabschlüsse und Exporte der Kasse', [['–', '', '', 'In diesem Monat ist kein Tagesabschluss erfasst.', '', '']],
      [{ h: 'Datum', w: 60 }, { h: 'Bar', w: 75, a: 'right' }, { h: 'Karte', w: 75, a: 'right' }, { h: 'Hinweis', w: 150 }, { h: 'Datei', w: 60 }, { h: 'Umsatz', w: W - 420, a: 'right' }]);
  }
  if (reg.length) {
    const rCols = [{ h: 'Datum', w: 60 }, { h: 'Bar', w: 75, a: 'right' }, { h: 'Karte', w: 75, a: 'right' }, { h: 'USt-Aufteilung (brutto)', w: 150 }, { h: 'Datei', w: 60 }, { h: 'Umsatz', w: W - 420, a: 'right' }];
    const rRows = reg.map((e) => {
      const r = registerOf(e) || {};
      if (r.kind === 'file') return [fmtDate(e.date), '', '', [e.description || 'Export der Kasse', e.notes ? `Notiz: ${e.notes}` : ''].filter(Boolean).join('\n'), `${e.files.length} Datei${e.files.length === 1 ? '' : 'en'}`, ''];
      const split = vatLinesOf(e).map((l) => `${l.rate} %: ${fmtEur(l.gross_cents)}`).join('\n');
      return [fmtDate(e.date), fmtEur(r.cash_cents || 0), fmtEur(r.card_cents || 0), [split, e.notes ? `Notiz: ${e.notes}` : ''].filter(Boolean).join('\n'),
        e.files.length ? 'Z-Bon' : 'FEHLT', fmtEur(e.amount_cents)];
    });
    section('Kasse – Tagesabschlüsse und Exporte der Kasse', rRows, rCols, 'Summe Kasse', data.totals.register_cents || 0);
  }

  const eCols = [{ h: 'Datum', w: 60 }, { h: 'Lieferant', w: 120 }, { h: 'Beschreibung', w: 140 }, { h: 'Zahlung', w: 65 }, { h: 'Beleg', w: 45 }, { h: 'Betrag', w: W - 430, a: 'right' }];
  const descOf = (e) => [e.description, e.vat_rate ? `enth. ${e.vat_rate} % USt: ${fmtEur(vatPart(e.amount_cents, e.vat_rate))}` : '', e.notes ? `Notiz: ${e.notes}` : ''].filter(Boolean).join('\n');
  const eRows = (list) => list.map((e) => [fmtDate(e.date), e.vendor, descOf(e), METHOD_DE[e.payment_method] || '', e.files.length ? `${e.files.length} Datei${e.files.length > 1 ? 'en' : ''}` : 'FEHLT', fmtEur(e.amount_cents)]);
  section('Ausgaben – Einkäufe', eRows(data.entries.purchase), eCols, 'Summe Einkäufe', data.totals.purchase_cents);
  section('Ausgaben – Abonnements & Fixkosten', eRows(data.entries.subscription), eCols, 'Summe Abonnements', data.totals.subscription_cents);
  section('Ausgaben – Sonstige', eRows(data.entries.other), eCols, 'Summe Sonstige', data.totals.other_cents);
  section('Kontoauszug', data.entries.bank.map((e) => [fmtDate(e.date), e.vendor || 'Kontoauszug', descOf(e), '', e.files.length ? 'anbei' : 'FEHLT', '']), eCols);

  const loansInMonth = data.entries.loan || [];
  if (loansInMonth.length || (data.loans || []).length) {
    const lCols = [{ h: 'Datum', w: 60 }, { h: 'Darlehensgeber', w: 115 }, { h: 'Art / Fälligkeit', w: 150 }, { h: 'Beleg', w: 50 }, { h: 'Betrag', w: W - 375, a: 'right' }];
    const lRows = loansInMonth.map((e) => [fmtDate(e.date), e.vendor, [loanLabel(e), e.due_date ? `Rückzahlung bis ${fmtDate(e.due_date)}` : '', e.description, e.notes ? `Notiz: ${e.notes}` : ''].filter(Boolean).join('\n'),
      e.files.length ? 'anbei' : '–', fmtEur(e.amount_cents)]);
    section('Darlehen & Finanzierung (keine Einnahme / keine Ausgabe)', lRows, lCols);
    const open = (data.loans || []).filter((l) => l.remaining_cents > 0);
    if (open.length) {
      section(`Offene Darlehen am ${fmtDate(data.monthEnd)}`, open.map((l) => [fmtDate(l.date), l.lender, [`erhalten ${fmtEur(l.amount_cents)}, zurück ${fmtEur(l.repaid_cents)}`,
        l.due_date ? `fällig ${fmtDate(l.due_date)}` : 'ohne Fälligkeit', l.notes ? `Notiz: ${l.notes}` : ''].filter(Boolean).join('\n'), '', fmtEur(l.remaining_cents)]), lCols,
      'Offen gesamt', open.reduce((sum, l) => sum + l.remaining_cents, 0));
    }
  }

  const t = data.totals;
  if (t.vat_out_cents || t.vat_in_cents || t.vat_in_not_deductible_cents) {
    const vCols = [{ h: 'Umsatzsteuer', w: W - 110 }, { h: 'Betrag', w: 110, a: 'right' }];
    const vRows = [
      ...(data.vat?.out || []).map((l) => [`Umsatzsteuer ${l.rate} % auf ${fmtEur(l.base_cents)}`, fmtEur(l.tax_cents)]),
      ...(data.vat?.in || []).map((l) => [`Vorsteuer ${l.rate} % aus Belegen`, fmtEur(l.tax_cents)]),
    ];
    if (t.vat_out_cents || t.vat_in_cents) vRows.push([t.vat_payable_cents >= 0 ? 'Zahllast (vorläufig)' : 'Erstattung (vorläufig)', fmtEur(Math.abs(t.vat_payable_cents))]);
    if (t.vat_in_not_deductible_cents) vRows.push(['In Ausgaben enthaltene USt (Kleinunternehmer, nicht abziehbar)', fmtEur(t.vat_in_not_deductible_cents)]);
    section('Umsatzsteuer (Übersicht)', vRows, vCols);
  }

  const range = doc.bufferedPageRange();
  for (let i = 0; i < range.count; i++) {
    doc.switchToPage(range.start + i);
    doc.page.margins.bottom = 0;
    doc.font('R').fontSize(7).fillColor(mid).text(`${settings.company.name} · ${monthLabel(data.ym)} · Seite ${i + 1} von ${range.count}`, 50, 815, { width: W, align: 'center', lineBreak: false });
  }
  return pdfToBuffer(doc);
}

/**
 * Everything of one month that goes into the accountant's package, built before a single byte is sent (so an error
 * can still be answered as JSON). `withDatev`: the month's own booking file (a longer period gets one file for all).
 */
async function monthParts(ym, settings, { withDatev = true } = {}) {
  const data = monthData(ym);
  const plan = planFiles(data);
  const summary = await buildSummaryPdf(data, settings);
  const csv = buildCsv(data);
  let datev = null;
  if (withDatev && countryOf(settings) === 'DE') {
    const { start, end } = monthRange(ym);
    datev = buildDatev(start, end, { settings });
  }
  const invoicePdfs = {};
  for (const item of plan.filter((p) => p.type === 'invoice')) {
    const inv = parseInvoice(db.prepare('SELECT * FROM invoices WHERE id = ?').get(item.id));
    invoicePdfs[item.id] = await getInvoicePdf(inv);
    await breathe(); // other requests get their turn between two invoices
  }
  const cash = cashCsv(ym);
  const cashPdfBuf = cash ? await cashPdf(ym) : null;
  const staff = staffCsv(ym);
  const staffPdfBuf = staff ? await staffPdf(ym) : null;
  // the record of the working time clocked with the app (start, end and length of every day)
  const clocked = trackedHours(ym).size > 0;
  const timePdfBuf = clocked ? await timesheetPdf(ym) : null;
  const timeCsvText = clocked ? timesheetCsv(ym) : null;
  // the logbook of the company's cars (trips of the month)
  const trips = tripsOfMonth(ym).length > 0;
  const tripsPdfBuf = trips ? await tripsPdf(ym) : null;
  const tripsCsvText = trips ? tripsCsv(ym) : null;
  return { ym, data, plan, summary, csv, datev, invoicePdfs, cash, cashPdfBuf, staff, staffPdfBuf, clocked, timePdfBuf, timeCsvText, trips, tripsPdfBuf, tripsCsvText, bankLines: bankCsv(ym) };
}

/** Writes one month into the zip below `root`. */
function appendMonth(zip, root, m, settings) {
  const { ym, data, plan } = m;
  zip.append(m.summary, { name: `${root}/00_Monatsuebersicht_${ym}.pdf` });
  zip.append(m.csv, { name: `${root}/00_Buchungsliste_${ym}.csv` });
  if (m.bankLines) zip.append(Buffer.from(m.bankLines, 'utf8'), { name: `${root}/05_Kontoauszug/Kontoumsaetze_${ym}.csv` });
  // Germany: the same bookings as a DATEV file the accountant can import, with a page that says what is in it
  if (m.datev?.count) {
    zip.append(m.datev.buffer, { name: `${root}/00_DATEV/${m.datev.name}` });
    zip.append(Buffer.from(`\ufeff${datevReadme(m.datev, settings)}`, 'utf8'), { name: `${root}/00_DATEV/LIESMICH.txt` });
  }
  // the cash book of the month (PDF and CSV), when the company keeps one
  if (m.cash) {
    zip.append(Buffer.from(m.cash, 'utf8'), { name: `${root}/08_Kassenbuch/Kassenbuch_${ym}.csv` });
    zip.append(m.cashPdfBuf, { name: `${root}/08_Kassenbuch/Kassenbuch_${ym}.pdf` });
  }
  // staff: hours and absences for the payroll, and the month's payslips
  if (m.staff) {
    zip.append(Buffer.from(m.staff, 'utf8'), { name: `${root}/09_Personal/Stundenliste_${ym}.csv` });
    zip.append(m.staffPdfBuf, { name: `${root}/09_Personal/Stundenliste_${ym}.pdf` });
    const seen = new Set();
    for (const f of payslipsOf(ym)) {
      const p = storedPath(filesDir(), f.stored_name);
      if (!p || !fs.existsSync(p)) continue;
      let name = `Lohnabrechnung_${safeFileName(`${f.last_name}_${f.first_name}`, 40)}_${ym}.${extOf(f.mime, f.original_name)}`;
      for (let i = 2; seen.has(name); i++) name = name.replace(/(_\d+)?(\.[a-z0-9]+)$/i, `_${i}$2`);
      seen.add(name);
      zip.file(p, { name: `${root}/09_Personal/${name}` });
    }
  }
  if (m.clocked) {
    zip.append(m.timePdfBuf, { name: `${root}/09_Personal/Arbeitszeitnachweis_${ym}.pdf` });
    zip.append(Buffer.from(m.timeCsvText, 'utf8'), { name: `${root}/09_Personal/Arbeitszeitnachweis_${ym}.csv` });
  }
  if (m.trips) {
    zip.append(m.tripsPdfBuf, { name: `${root}/10_Fahrtenbuch/Fahrtenbuch_${ym}.pdf` });
    zip.append(Buffer.from(m.tripsCsvText, 'utf8'), { name: `${root}/10_Fahrtenbuch/Fahrtenbuch_${ym}.csv` });
  }
  // the whole structure, also folders without files this month (the accountant sees nothing is missing)
  const dirs = ['01_Ausgangsrechnungen', '02_Einkaeufe', '03_Abonnements_Fixkosten', '04_Sonstige_Ausgaben', '05_Kontoauszug', '06_Darlehen'];
  if (data.checks.register || (data.entries.register || []).length) dirs.push('07_Kasse');
  for (const d of dirs) if (!plan.some((p) => p.dir === d)) zip.append(null, { name: `${root}/${d}/`, type: 'directory' });
  for (const item of plan) {
    if (item.type === 'invoice') {
      zip.append(m.invoicePdfs[item.id], { name: `${root}/${item.dir}/${item.name}` });
    } else {
      const f = db.prepare('SELECT stored_name FROM files WHERE id = ?').get(item.id);
      const p = f && storedPath(filesDir(), f.stored_name);
      if (p && fs.existsSync(p) && fs.statSync(p).isFile()) zip.file(p, { name: `${root}/${item.dir}/${item.name}` });
    }
  }
}

function startZip(res, root) {
  res.setHeader('Content-Type', 'application/zip');
  res.setHeader('Content-Disposition', `attachment; filename="${root}.zip"`);
  res.setHeader('Cache-Control', 'no-store');
  const zip = new ZipArchive({ zlib: { level: 6 } });
  zip.on('error', (e) => { console.error(e); res.destroy(e); });
  zip.pipe(res);
  return zip;
}

exportRouter.get('/months/:ym/export', heavy(), wrap(async (req, res) => {
  const ym = assertYm(req.params.ym);
  const settings = getSettings();
  const m = await monthParts(ym, settings);
  const root = `NIVO_Buchhaltung_${ym}`;
  const zip = startZip(res, root);
  appendMonth(zip, root, m, settings);
  await zip.finalize();
  db.prepare("INSERT INTO months (ym, exported_at) VALUES (?, datetime('now')) ON CONFLICT(ym) DO UPDATE SET exported_at = excluded.exported_at").run(ym);
  audit(req, 'export', 'month', null, ym);
}));

// ───────────── A longer period for the accountant: a quarter or a whole year (up to twelve months) ─────────────

/** The months from..to (both YYYY-MM, at most twelve, not in the future beyond the current month). */
export function monthsBetween(from, to) {
  assertYm(from);
  assertYm(to);
  if (from > to) throw new HttpError(400, 'الفترة مو صحيحة');
  const out = [];
  let [y, mo] = from.split('-').map(Number);
  while (out.length < 13) {
    const ym = `${y}-${String(mo).padStart(2, '0')}`;
    if (ym > to) break;
    out.push(ym);
    mo += 1;
    if (mo > 12) { mo = 1; y += 1; }
  }
  if (out.length > 12) throw new HttpError(400, 'أكتر شي ١٢ شهر بملف واحد');
  return out;
}

/** "2026-Q1", "2026" or "2026-02_bis_2026-05": how the package of a period is called. */
export function periodLabel(months) {
  const [first] = months;
  const last = months[months.length - 1];
  const y = first.slice(0, 4);
  const m1 = Number(first.slice(5));
  if (months.length === 12 && m1 === 1) return y;
  if (months.length === 3 && (m1 - 1) % 3 === 0 && last.slice(0, 4) === y) return `${y}-Q${(m1 - 1) / 3 + 1}`;
  return months.length === 1 ? first : `${first}_bis_${last}`;
}

/** One line per month and a line of sums: what came in, what went out, VAT both ways, the result. */
function periodOverviewCsv(parts, label) {
  const head = ['Monat', 'Einnahmen (brutto)', 'Einnahmen (netto)', 'Ausgaben (brutto)', 'Ausgaben (netto)', 'Umsatzsteuer', 'Vorsteuer', 'Ergebnis', 'Belege ohne Datei'];
  const keys = ['income_cents', 'income_net_cents', 'expenses_cents', 'expenses_net_cents', 'vat_out_cents', 'vat_in_cents', 'profit_cents'];
  const sum = Object.fromEntries(keys.map((k) => [k, 0]));
  const rows = [[`Zeitraum ${label}`], [], head];
  for (const m of parts) {
    const t = m.data.totals;
    for (const k of keys) sum[k] += Number(t[k] || 0);
    rows.push([monthLabel(m.ym), ...keys.map((k) => fmtNum(Number(t[k] || 0))), String(m.data.checks.missingFiles || 0)]);
  }
  rows.push(['Summe', ...keys.map((k) => fmtNum(sum[k])), String(parts.reduce((a, m) => a + (m.data.checks.missingFiles || 0), 0))]);
  return '\ufeff' + rows.map((r) => r.map(csvEscape).join(';')).join('\r\n');
}

/** The booking lists of all months in one file: the head once, then every month under its name. */
function periodBookingsCsv(parts) {
  const out = [];
  parts.forEach((m, i) => {
    const lines = m.csv.replace(/^\ufeff/, '').split('\r\n');
    if (i === 0) out.push(lines[0]);
    out.push(csvEscape(`— ${monthLabel(m.ym)} —`));
    out.push(...lines.slice(1));
  });
  return '\ufeff' + out.join('\r\n');
}

exportRouter.get('/periods/export', heavy(), wrap(async (req, res) => {
  const months = monthsBetween(String(req.query.from || ''), String(req.query.to || ''));
  const settings = getSettings();
  const label = periodLabel(months);
  const root = `NIVO_Buchhaltung_${label}`;
  const parts = [];
  for (const ym of months) {
    parts.push(await monthParts(ym, settings, { withDatev: false }));
    await breathe();
  }
  // Germany: one booking file for the whole period
  let datev = null;
  if (countryOf(settings) === 'DE') {
    const { start } = monthRange(months[0]);
    const { end } = monthRange(months[months.length - 1]);
    datev = buildDatev(start, end, { settings });
  }
  // a whole calendar year: the year's report on top
  const wholeYear = months.length === 12 && months[0].endsWith('-01');
  const yearReport = wholeYear ? await reportPdf(buildReport({ year: Number(months[0].slice(0, 4)), month: null }), settings) : null;

  const zip = startZip(res, root);
  zip.append(Buffer.from(periodOverviewCsv(parts, label), 'utf8'), { name: `${root}/00_Uebersicht_${label}.csv` });
  zip.append(Buffer.from(periodBookingsCsv(parts), 'utf8'), { name: `${root}/00_Buchungsliste_${label}.csv` });
  if (yearReport) zip.append(yearReport, { name: `${root}/00_Jahresbericht_${label}.pdf` });
  if (datev?.count) {
    zip.append(datev.buffer, { name: `${root}/00_DATEV/${datev.name}` });
    zip.append(Buffer.from(`\ufeff${datevReadme(datev, settings)}`, 'utf8'), { name: `${root}/00_DATEV/LIESMICH.txt` });
  }
  for (const m of parts) appendMonth(zip, `${root}/${m.ym}_${MONTHS_DE[Number(m.ym.slice(5)) - 1]}`, m, settings);
  await zip.finalize();
  const mark = db.prepare("INSERT INTO months (ym, exported_at) VALUES (?, datetime('now')) ON CONFLICT(ym) DO UPDATE SET exported_at = excluded.exported_at");
  for (const ym of months) mark.run(ym);
  audit(req, 'export', 'period', null, label);
}));

exportRouter.get('/months/:ym/summary.pdf', heavy(), wrap(async (req, res) => {
  const ym = assertYm(req.params.ym);
  const data = monthData(ym);
  planFiles(data);
  const buf = await buildSummaryPdf(data, getSettings());
  res.type('application/pdf').setHeader('Content-Disposition', `inline; filename="Monatsuebersicht_${ym}.pdf"`);
  res.send(buf);
}));

/** Only the documents of a month (photos/PDFs of receipts, external invoices, bank statement, loans + our invoice PDFs). */
exportRouter.get('/months/:ym/documents', heavy(), wrap(async (req, res) => {
  const ym = assertYm(req.params.ym);
  const data = monthData(ym);
  const plan = planFiles(data).filter((p) => p.type === 'file' || req.query.invoices !== '0');
  const root = `NIVO_Belege_${ym}`;
  const invoicePdfs = {};
  for (const item of plan.filter((p) => p.type === 'invoice')) {
    const inv = parseInvoice(db.prepare('SELECT * FROM invoices WHERE id = ?').get(item.id));
    invoicePdfs[item.id] = await getInvoicePdf(inv);
    await breathe(); // other requests get their turn between two invoices
  }
  res.setHeader('Content-Type', 'application/zip');
  res.setHeader('Content-Disposition', `attachment; filename="${root}.zip"`);
  res.setHeader('Cache-Control', 'no-store');
  const zip = new ZipArchive({ zlib: { level: 6 } });
  zip.on('error', (e) => { console.error(e); res.destroy(e); });
  zip.pipe(res);
  let count = 0;
  for (const item of plan) {
    if (item.type === 'invoice') {
      zip.append(invoicePdfs[item.id], { name: `${root}/${item.dir}/${item.name}` });
      count++;
    } else {
      const f = db.prepare('SELECT stored_name FROM files WHERE id = ?').get(item.id);
      const p = f && storedPath(filesDir(), f.stored_name);
      if (p && fs.existsSync(p) && fs.statSync(p).isFile()) { zip.file(p, { name: `${root}/${item.dir}/${item.name}` }); count++; }
    }
  }
  if (!count) zip.append(`Keine Belege im ${monthLabel(ym)}.\n`, { name: `${root}/LEER.txt` });
  await zip.finalize();
  audit(req, 'documents_download', 'month', null, ym);
}));

// ───────────── Backups ─────────────
export async function snapshotDb(target) {
  await db.backup(target);
}

/** Daily copy of the current company's database (stored files never change, so they are not copied). */
export async function runDailyBackup(keep = Number(process.env.BACKUP_KEEP_DAYS || 14)) {
  const dir = backupsDir();
  const name = `gotrend_${todayLocal()}.db`;
  const target = path.join(dir, name);
  if (!fs.existsSync(target)) await snapshotDb(target);
  const files = fs.readdirSync(dir);
  const daily = files.filter((f) => /^gotrend_\d{4}-\d{2}-\d{2}\.db$/.test(f)).sort();
  for (const old of daily.slice(0, Math.max(0, daily.length - keep))) fs.rmSync(path.join(dir, old), { force: true });
  const safety = files.filter((f) => /^sicherheit_.*\.db$/.test(f)).sort();
  for (const old of safety.slice(0, Math.max(0, safety.length - 5))) fs.rmSync(path.join(dir, old), { force: true });
}

exportRouter.get('/backup', heavy(), wrap(async (req, res) => {
  const tmp = path.join(TMP_DIR, `export_${Date.now()}_${Math.random().toString(36).slice(2)}.db`);
  await snapshotDb(tmp);
  const name = `NIVO_Sicherung_${todayLocal()}`;
  res.setHeader('Content-Type', 'application/zip');
  res.setHeader('Content-Disposition', `attachment; filename="${name}.zip"`);
  const zip = new ZipArchive({ zlib: { level: 6 } });
  zip.on('error', (e) => res.destroy(e));
  res.on('close', () => fs.rmSync(tmp, { force: true }));
  zip.pipe(res);
  zip.file(tmp, { name: `${name}/nivo.db` });
  zip.directory(filesDir(), `${name}/files`, (e) => (/\.(upload|tmp|logo)$/.test(e.name) ? false : e));
  zip.directory(invoicesDir(), `${name}/invoices`);
  zip.append('Wiederherstellen: In der App unter Einstellungen → Datensicherung → „Aus Sicherung wiederherstellen“ diese ZIP-Datei auswählen.\n', { name: `${name}/LIESMICH.txt` });
  await zip.finalize();
  audit(req, 'backup_download', 'system', null);
}));
