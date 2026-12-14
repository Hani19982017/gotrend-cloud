import PDFDocument from 'pdfkit';
import QRCode from 'qrcode';
import { registerFonts, tint, safeHex, pdfToBuffer, DEFAULT_FONT_FILE } from './common.js';
import { FACTURX_XMP } from '../einvoice.js';
import { computeTotals } from '../calc.js';
import { fmtEur, fmtDate, fmtRate, fmtQty } from '../util.js';
import { i18n } from './invoice-i18n.js';
import { withDocWords } from './docs-i18n.js';
import { isInvoiceLang, countryOf, currencyOf, countryInfo, countryName, namesOf, smallRefOf, formatVatId } from '../countries.js';

const PAGE = { w: 595.28, h: 841.89 };
const M = { l: 56.7, r: 50 }; // DIN 5008: 20 mm left
const CONTENT_W = PAGE.w - M.l - M.r;
const FOOTER_TOP = PAGE.h - 92;
const BOTTOM_LIMIT = FOOTER_TOP - 18;

function epcPayload({ bic, name, iban, cents, ref }) {
  return [
    'BCD', '002', '1', 'SCT',
    (bic || '').replace(/\s/g, ''),
    (name || '').slice(0, 70),
    (iban || '').replace(/\s/g, '').toUpperCase(),
    `EUR${(cents / 100).toFixed(2)}`,
    '', '',
    (ref || '').slice(0, 140),
  ].join('\n');
}


/**
 * @param {object} inv  invoice row with parsed `items` and `client` (snapshot)
 * @param {object} settings
 * @param {Buffer|null} logo
 * @param {object} [opts] { draft: boolean, related: {number, issue_date}, xml: string, dunning: {...} }
 *   dunning: a payment reminder for the invoice `inv` (see dunning.js): { title, metaRows, items, openLabel, intro, outro }.
 *   xml: the invoice as EN 16931 data (einvoice.js). With it the PDF becomes a ZUGFeRD / Factur-X e-invoice:
 *   an archive PDF (PDF/A-3) that carries the XML inside as "factur-x.xml".
 */
export async function renderInvoicePdf(inv, settings, logo, opts = {}) {
  const lang = isInvoiceLang(inv.language) ? inv.language : 'de';
  const t = withDocWords(i18n(lang), lang);
  // The company's country decides money, number style and the legal notes; the invoice language the words.
  const home = countryOf(settings);
  const country = countryInfo(home);
  const money = { country: home, currency: currencyOf(settings) };
  const eur = (c) => fmtEur(c, lang, money);
  const date = (d) => fmtDate(d, lang, money);
  const vatWord = country.vatWord?.[lang];
  const homeNames = namesOf(home);
  const isHome = (c) => homeNames.has(String(c || '').trim().toLowerCase());
  const dun = opts.dunning || null;
  const kind = dun ? 'dunning' : inv.kind || 'invoice';
  const design = settings.invoice;
  // a delivery note shows what is delivered; prices only when the company wants them on it
  const noPrices = kind === 'delivery' && !design.deliveryPrices;
  const company = settings.company;
  const accent = safeHex(design.accentColor);
  const template = ['modern', 'classic', 'minimal'].includes(design.template) ? design.template : 'modern';
  const taxMode = inv.tax_mode || settings.tax.mode;
  const treatment = taxMode === 'standard' ? inv.tax_treatment || 'auto' : 'auto';
  const showVatCol = taxMode === 'standard' && treatment === 'auto' && !dun && !noPrices;
  const totals = dun ? { net_cents: 0, tax_cents: 0, taxLines: [], total_cents: dun.items.reduce((a, it) => a + it.total_cents, 0) }
    : computeTotals(inv.items, taxMode, treatment);
  const docTitle = dun ? dun.title : t[kind];
  const client = inv.client || {};
  const dark = '#111827';
  const mid = '#4b5563';
  const light = '#9ca3af';
  const line = '#e5e7eb';

  const einvoice = !opts.draft && typeof opts.xml === 'string' && opts.xml.length > 0;
  // the PDF library writes title and author into the file's XML description as they are: no & < > there
  const plain = (v) => (einvoice ? String(v || '').replace(/&/g, '+').replace(/[<>]/g, '') : v);
  const doc = new PDFDocument({
    size: 'A4',
    margins: { top: 40, bottom: 20, left: M.l, right: M.r },
    bufferPages: true,
    // archive format with every font inside the file (the standard for hybrid e-invoices)
    ...(einvoice ? { pdfVersion: '1.7', subset: 'PDF/A-3b', tagged: false, font: DEFAULT_FONT_FILE } : {}),
    info: {
      Title: plain(dun ? `${dun.title} ${inv.number || ''}`.trim() : `${t[kind]} ${inv.number || ''}`.trim()),
      Author: plain(company.name),
      Creator: 'NIVO SMART',
      ...(einvoice ? { Subject: 'ZUGFeRD / Factur-X (EN 16931)' } : {}),
    },
  });
  registerFonts(doc, design.font);
  if (einvoice) {
    const now = new Date();
    doc.appendXML(FACTURX_XMP);
    doc.file(Buffer.from(opts.xml, 'utf8'), {
      name: 'factur-x.xml', type: 'text/xml', description: 'Factur-X/ZUGFeRD invoice (EN 16931)', relationship: 'Alternative',
      creationDate: now, modifiedDate: now,
    });
  }

  const text = (s, x, y, o = {}) => {
    doc.font(o.font || 'R').fontSize(o.size || 9).fillColor(o.color || dark);
    doc.text(String(s ?? ''), x, y, { width: o.width, align: o.align || 'left', lineGap: o.lineGap ?? 1.5, lineBreak: o.lineBreak, characterSpacing: o.cs || 0 });
    return doc.y;
  };
  // one line only: long words in some languages get slightly smaller letters instead of a second line
  const fitSize = (s, width, size, font = 'R', min = 6.2) => {
    let z = size;
    doc.font(font).fontSize(z);
    while (z > min && doc.widthOfString(String(s ?? '')) > width) { z -= 0.2; doc.fontSize(z); }
    return z;
  };
  const height = (s, width, o = {}) => {
    doc.font(o.font || 'R').fontSize(o.size || 9);
    return doc.heightOfString(String(s ?? ''), { width, lineGap: o.lineGap ?? 1.5 });
  };
  const hline = (y, x1 = M.l, x2 = PAGE.w - M.r, color = line, w = 0.7) => {
    doc.save().moveTo(x1, y).lineTo(x2, y).lineWidth(w).strokeColor(color).stroke().restore();
  };

  // ───────────── Header ─────────────
  let headerBottom = 120;
  if (template === 'modern') {
    doc.save().rect(0, 0, PAGE.w, 8).fill(accent).restore();
  }
  const logoW = Math.max(60, Math.min(Number(design.logoSize) || 150, 240));
  const logoH = 70;
  const pos = design.logoPosition || 'left';
  const companyLines = [
    company.name,
    company.owner ? `${t.owner} ${company.owner}` : '',
    company.street,
    `${company.zip} ${company.city}`.trim(),
    // own country: left out when the invoice is in a language of that country, otherwise named in the invoice language
    company.country && !isHome(company.country) ? company.country : country.langs.includes(lang) ? '' : countryName(home, lang),
  ].filter(Boolean);
  const contactLines = [company.phone && `${t.tel} ${company.phone}`, company.email, company.website].filter(Boolean);

  const drawCompanyBlock = (x, y, align, width = 200) => {
    let yy = text(companyLines[0], x, y, { font: 'B', size: 10.5, width, align });
    yy = text(companyLines.slice(1).join('\n'), x, yy + 1, { size: 8.3, color: mid, width, align });
    text(contactLines.join('\n'), x, yy + 4, { size: 8.3, color: mid, width, align });
    return doc.y;
  };

  const top = 34;
  if (logo) {
    let lx = M.l;
    if (pos === 'right') lx = PAGE.w - M.r - logoW;
    if (pos === 'center') lx = (PAGE.w - logoW) / 2;
    try {
      doc.image(logo, lx, top, { fit: [logoW, logoH], align: pos === 'right' ? 'right' : pos === 'center' ? 'center' : 'left', valign: 'top' });
    } catch {
      /* ignore broken logo */
    }
    if (pos === 'center') {
      headerBottom = Math.max(headerBottom, top + logoH + 8);
    } else {
      const bx = pos === 'right' ? M.l : PAGE.w - M.r - 200;
      const by = drawCompanyBlock(bx, top, pos === 'right' ? 'left' : 'right');
      headerBottom = Math.max(headerBottom, by + 6);
    }
  } else {
    // No logo: company name as wordmark left, contact right
    text(company.name, M.l, top + 4, { font: 'B', size: 17, color: template === 'minimal' ? dark : accent, width: 280 });
    const by = drawCompanyBlock(PAGE.w - M.r - 200, top, 'right');
    headerBottom = Math.max(headerBottom, by + 6);
  }

  // ───────────── Address window (DIN 5008 B) + meta ─────────────
  const addrTop = Math.max(127, headerBottom + 4);
  const sender = [company.name, company.street, `${company.zip} ${company.city}`].filter(Boolean).join(' · ');
  text(sender, M.l, addrTop, { size: 6.8, color: light, width: 240, lineBreak: false });
  hline(addrTop + 10, M.l, M.l + 240, line, 0.5);
  const clientLines = [
    client.company,
    client.contact && client.contact !== client.company ? client.contact : '',
    client.street,
    `${client.zip || ''} ${client.city || ''}`.trim(),
    client.country && !isHome(client.country) ? client.country : '',
  ].filter(Boolean);
  text(clientLines.join('\n') || '—', M.l, addrTop + 16, { size: 10, width: 240, lineGap: 2 });
  const addrBottom = doc.y;

  // Meta table on the right
  const metaRows = [];
  if (dun) metaRows.push(...dun.metaRows);
  else {
  metaRows.push([t.number[kind], inv.number || t.draftNo]);
  metaRows.push([t.date[kind], date(inv.issue_date)]);
  }
  if (kind === 'order' || kind === 'delivery') {
    // the delivery date: the service period if one is set, a delivery note otherwise its own date
    if (inv.service_from && inv.service_to && inv.service_from !== inv.service_to) metaRows.push([t.service, `${date(inv.service_from)} – ${date(inv.service_to)}`]);
    else if (inv.service_from || inv.service_to) metaRows.push([t.deliveryDate, date(inv.service_from || inv.service_to)]);
    else if (kind === 'delivery') metaRows.push([t.deliveryDate, date(inv.issue_date)]);
  } else if (kind !== 'storno' && kind !== 'dunning') {
    if (inv.service_from && inv.service_to && inv.service_from !== inv.service_to) {
      metaRows.push([t.service, `${date(inv.service_from)} – ${date(inv.service_to)}`]);
    } else if (inv.service_from || inv.service_to) {
      metaRows.push([t.serviceDate, date(inv.service_from || inv.service_to)]);
    } else if (kind === 'invoice') {
      metaRows.push([t.serviceDate, date(inv.issue_date)]);
    }
  }
  if (kind === 'invoice' && inv.due_date) metaRows.push([t.due, date(inv.due_date)]);
  if (kind === 'quote' && inv.due_date) metaRows.push([t.valid, date(inv.due_date)]);
  if (client.customer_no) metaRows.push([t.customerNo, client.customer_no]);
  if (client.vat_id && !dun) metaRows.push([t.customerVat, client.vat_id]);

  const metaW = 210;
  const metaX = PAGE.w - M.r - metaW;
  let my = addrTop + 2;
  if (template === 'modern') {
    const boxH = metaRows.length * 15 + 14;
    doc.save().roundedRect(metaX - 10, my - 6, metaW + 10, boxH, 6).fill(tint(accent, 0.93)).restore();
  }
  for (const [k, v] of metaRows) {
    const ks = fitSize(k, 95, 8.3);
    text(k, metaX, my + (8.3 - ks) / 2, { size: ks, color: mid, width: 95, lineBreak: false });
    const vs = fitSize(v, metaW - 100, 8.6, 'M');
    text(v, metaX + 95, my + (8.6 - vs) / 2, { size: vs, font: 'M', width: metaW - 100, align: 'right', lineBreak: false });
    my += 15;
  }

  // ───────────── Title ─────────────
  let y = Math.max(addrBottom, my) + 30;
  const titleText = dun ? docTitle : `${t[kind]}${inv.number ? ' ' + inv.number : ''}`;
  text(titleText, M.l, y, { font: 'B', size: template === 'minimal' ? 18 : 20, color: template === 'classic' ? dark : accent, width: CONTENT_W });
  y = doc.y + 3;
  if (inv.title) {
    text(inv.title, M.l, y, { font: 'M', size: 10.5, width: CONTENT_W });
    y = doc.y;
  }
  if (kind === 'storno' && opts.related) {
    text(t.stornoRef(opts.related.number, date(opts.related.issue_date)), M.l, y + 2, { font: 'M', size: 9.5, color: mid, width: CONTENT_W });
    y = doc.y;
    if (inv.cancel_reason) {
      text(`${t.reason}: ${inv.cancel_reason}`, M.l, y + 2, { size: 9, color: mid, width: CONTENT_W });
      y = doc.y;
    }
  }
  y += 12;

  const fill = (s) => String(s || '')
    .replace(/\{due\}/g, date(inv.due_date))
    .replace(/\{valid\}/g, date(inv.due_date))
    .replace(/\{number\}/g, inv.number || '');

  const intro = dun ? dun.intro : kind === 'storno' ? t.stornoText : fill(inv.intro_text);
  if (intro) {
    text(intro, M.l, y, { size: 9.3, width: CONTENT_W, lineGap: 2.5, color: '#1f2937' });
    y = doc.y + 14;
  }

  // ───────────── Items table ─────────────
  const rows = dun ? dun.items : inv.items;
  const cols = dun ? [
    { key: 'pos', w: 28, align: 'left' },
    { key: 'desc', w: 0, align: 'left' },
    { key: 'amount', w: 96, align: 'right' },
  ] : noPrices ? [
    { key: 'pos', w: 28, align: 'left' },
    { key: 'desc', w: 0, align: 'left' },
    { key: 'qty', w: 110, align: 'right' },
  ] : [
    { key: 'pos', w: 28, align: 'left' },
    { key: 'desc', w: 0, align: 'left' },
    { key: 'qty', w: 74, align: 'right' },
    { key: 'price', w: 76, align: 'right' },
    ...(showVatCol ? [{ key: 'vat', w: inv.items.some((it) => !Number.isInteger(Number(it.tax_rate))) ? 48 : 38, align: 'right' }] : []), // 25,5 % needs room
    { key: 'amount', w: 80, align: 'right' },
  ];
  const fixed = cols.reduce((s, c) => s + c.w, 0);
  cols.find((c) => c.key === 'desc').w = CONTENT_W - fixed;
  let cx = M.l;
  for (const c of cols) { c.x = cx; cx += c.w; }
  const PADX = 6;

  const drawTableHeader = () => {
    const hH = 22;
    if (template === 'modern') {
      doc.save().roundedRect(M.l, y, CONTENT_W, hH, 4).fill(accent).restore();
    } else if (template === 'classic') {
      doc.save().rect(M.l, y, CONTENT_W, hH).fill('#f3f4f6').restore();
      hline(y, M.l, PAGE.w - M.r, dark, 0.9);
      hline(y + hH, M.l, PAGE.w - M.r, dark, 0.6);
    } else {
      hline(y + hH, M.l, PAGE.w - M.r, dark, 0.8);
    }
    const hc = template === 'modern' ? '#ffffff' : template === 'minimal' ? mid : dark;
    for (const c of cols) {
      const label = c.key === 'vat' && vatWord ? vatWord : t[c.key];
      // some languages have long column titles: make the letters smaller instead of breaking the line
      let size = 7.8;
      doc.font('M').fontSize(size);
      while (size > 5.6 && doc.widthOfString(label, { characterSpacing: template === 'minimal' ? 0.3 : 0 }) > c.w - PADX * 2) { size -= 0.2; doc.fontSize(size); }
      text(label, c.x + PADX, y + 7 + (7.8 - size) / 2, { font: 'M', size, color: hc, width: c.w - PADX * 2, align: c.align, cs: template === 'minimal' ? 0.3 : 0, lineBreak: false });
    }
    y += hH + 4;
  };

  const newPage = () => {
    doc.addPage();
    text(`${docTitle} ${inv.number || ''}`.trim(), M.l, 34, { size: 8, color: light, width: CONTENT_W });
    y = 56;
  };

  drawTableHeader();
  rows.forEach((it, idx) => {
    const lines = String(it.description || '').split('\n');
    const first = lines[0] || '';
    const rest = lines.slice(1).join('\n');
    const dW = cols.find((c) => c.key === 'desc').w - PADX * 2;
    const rowH = height(first, dW, { font: 'M', size: 9 }) + (rest ? height(rest, dW, { size: 8.3 }) + 2 : 0) + 12;
    if (y + rowH > BOTTOM_LIMIT) {
      newPage();
      drawTableHeader();
    }
    if (template === 'modern' && idx % 2 === 1) {
      doc.save().rect(M.l, y - 2, CONTENT_W, rowH).fill('#f9fafb').restore();
    }
    const unit = t.units[it.unit] || it.unit || '';
    const vals = {
      pos: String(idx + 1),
      qty: it.qty === undefined ? '' : `${fmtQty(it.qty, lang, money)}${unit ? ' ' + unit : ''}`,
      price: eur(it.price_cents),
      vat: fmtRate(it.tax_rate, lang, money),
      amount: eur(it.total_cents),
    };
    for (const c of cols) {
      if (c.key === 'desc') {
        text(first, c.x + PADX, y + 4, { font: 'M', size: 9, width: dW });
        if (rest) text(rest, c.x + PADX, doc.y + 1, { size: 8.3, color: mid, width: dW });
      } else {
        text(vals[c.key], c.x + PADX, y + 4, { size: 9, width: c.w - PADX * 2, align: c.align, font: c.key === 'amount' ? 'M' : 'R' });
      }
    }
    y += rowH;
    if (template !== 'modern') hline(y - 2, M.l, PAGE.w - M.r, line, 0.6);
  });

  // ───────────── Totals ─────────────
  const totW = 250;
  const totX = PAGE.w - M.r - totW;
  const totRows = [];
  const showTotals = !noPrices;
  if (dun) {
    /* a reminder has one line: what is open */
  } else if (showVatCol) {
    totRows.push([t.subtotal, eur(totals.net_cents)]);
    for (const tl of totals.taxLines) totRows.push([t.vatOn(fmtRate(tl.rate, lang, money), eur(tl.base_cents), vatWord), eur(tl.tax_cents)]);
  } else if (taxMode === 'standard') {
    totRows.push([t.subtotal, eur(totals.net_cents)]);
    totRows.push([`${vatWord || t.vat} ${fmtRate(0, lang, money)}`, eur(0)]);
  }
  const needed = showTotals ? totRows.length * 16 + 40 : 0;
  if (y + needed > BOTTOM_LIMIT) newPage();
  if (showTotals) {
  y += 8;
  for (const [k, v] of totRows) {
    text(k, totX, y, { size: 8.8, color: mid, width: totW - 90 });
    text(v, totX + totW - 100, y, { size: 8.8, width: 94, align: 'right' });
    y += 16;
  }
  const grandLabel = dun ? dun.openLabel : taxMode === 'standard' ? (treatment === 'auto' ? t.totalGross : t.netTotal) : t.total;
  y += 2;
  if (template === 'modern') {
    doc.save().roundedRect(totX - 8, y - 6, totW + 8, 30, 5).fill(accent).restore();
    text(grandLabel, totX, y + 3, { font: 'B', size: 10, color: '#ffffff', width: totW - 100 });
    text(eur(totals.total_cents), totX + totW - 110, y + 2, { font: 'B', size: 12, color: '#ffffff', width: 104, align: 'right' });
    y += 34;
  } else {
    hline(y - 4, totX, PAGE.w - M.r, dark, template === 'classic' ? 0.9 : 0.6);
    text(grandLabel, totX, y + 3, { font: 'B', size: 10, width: totW - 100 });
    text(eur(totals.total_cents), totX + totW - 110, y + 1, { font: 'B', size: 12, color: template === 'minimal' ? accent : dark, width: 104, align: 'right' });
    y += 22;
    if (template === 'classic') {
      hline(y, totX, PAGE.w - M.r, dark, 0.9);
      hline(y + 2.2, totX, PAGE.w - M.r, dark, 0.9);
    }
    y += 10;
  }
  } else {
    y += 10;
  }

  // Tax note (none on a reminder, none on a delivery note without prices)
  let taxNote = '';
  if (dun || noPrices) taxNote = '';
  else if (taxMode === 'kleinunternehmer') taxNote = country.notRegistered && t.notRegistered ? t.notRegistered : t.small(smallRefOf(settings), home);
  else if (treatment === 'reverse_charge') taxNote = t.reverseCharge(home);
  else if (treatment === 'export') taxNote = t.export(home);
  if (taxNote) {
    const h = height(taxNote, CONTENT_W, { size: 8.6 });
    if (y + h > BOTTOM_LIMIT) newPage();
    text(taxNote, M.l, y + 4, { size: 8.6, color: mid, width: CONTENT_W });
    y = doc.y + 6;
  }

  // Outro
  const outro = dun ? dun.outro : kind === 'storno' ? '' : fill(inv.outro_text);
  if (outro) {
    const h = height(outro, CONTENT_W, { size: 9.3, lineGap: 2.5 });
    if (y + h + 10 > BOTTOM_LIMIT) newPage();
    text(outro, M.l, y + 10, { size: 9.3, width: CONTENT_W, lineGap: 2.5, color: '#1f2937' });
    y = doc.y + 6;
  }

  // ───────────── Delivery note: the customer signs for the goods ─────────────
  if (kind === 'delivery') {
    const boxH = 70;
    if (y + boxH + 20 > BOTTOM_LIMIT) newPage();
    y += 22;
    text(t.received, M.l, y, { size: 9.3, color: '#1f2937', width: CONTENT_W });
    const sy = y + 46;
    hline(sy, M.l, M.l + 220, dark, 0.7);
    text(t.signature, M.l, sy + 4, { size: 8, color: mid, width: 220 });
    y = sy + 20;
  }

  // ───────────── Payment box ─────────────
  const wantsPayment = (kind === 'invoice' || kind === 'dunning') && design.showBank && company.iban && totals.total_cents > 0;
  if (wantsPayment) {
    const boxH = 92;
    if (y + boxH + 14 > BOTTOM_LIMIT) newPage();
    y += 14;
    const showQr = design.showQr && money.currency === 'EUR'; // the bank QR code (EPC) only carries euros
    doc.save().roundedRect(M.l, y, CONTENT_W, boxH, 6).fill(template === 'modern' ? tint(accent, 0.94) : '#f9fafb').restore();
    if (template !== 'modern') doc.save().roundedRect(M.l, y, CONTENT_W, boxH, 6).lineWidth(0.6).strokeColor(line).stroke().restore();
    text(t.payTitle, M.l + 14, y + 12, { font: 'B', size: 9.5, color: template === 'classic' ? dark : accent });
    const rows = [
      [t.bank, company.bankName],
      [t.iban, (company.iban || '').replace(/\s/g, '').replace(/(.{4})/g, '$1 ').trim()],
      [t.bic, company.bic],
      [t.ref, inv.number || '—'],
    ].filter((r) => r[1]);
    let ry = y + 28;
    for (const [k, v] of rows) {
      const ks = fitSize(k, 88, 8.3);
      text(k, M.l + 14, ry + (8.3 - ks) / 2, { size: ks, color: mid, width: 90, lineBreak: false });
      text(v, M.l + 104, ry, { size: 8.6, font: k === t.iban || k === t.ref ? 'M' : 'R', width: 260 });
      ry += 12;
    }
    if (showQr) {
      try {
        const payload = epcPayload({ bic: company.bic, name: company.accountHolder || company.name, iban: company.iban, cents: totals.total_cents, ref: inv.number || '' });
        const png = await QRCode.toBuffer(payload, { errorCorrectionLevel: 'M', margin: 1, width: 360, color: { dark: '#111111', light: '#ffffff' } });
        const qs = 70;
        const qx = PAGE.w - M.r - qs - 14;
        doc.image(png, qx, y + 8, { width: qs, height: qs });
        text(t.scan, qx - 10, y + 8 + qs + 2, { size: 6.8, color: mid, width: qs + 20, align: 'center' });
      } catch {
        /* skip QR */
      }
    }
    y += boxH;
  }

  // ───────────── Footer on every page + watermark ─────────────
  const range = doc.bufferedPageRange();
  const total = range.count;
  const footerCols = [
    [company.name, company.owner ? `${t.owner} ${company.owner}` : '', company.street, `${company.zip} ${company.city}`].filter(Boolean),
    [company.phone && `${t.tel} ${company.phone}`, company.email, company.website].filter(Boolean),
    [company.bankName, company.iban && `IBAN ${(company.iban || '').replace(/\s/g, '').replace(/(.{4})/g, '$1 ').trim()}`, company.bic && `BIC ${company.bic}`].filter(Boolean),
    [company.vatId && `${t.vatId} ${formatVatId(company.vatId)}`, company.taxNumber && `${country.idLabel || t.taxNo} ${company.taxNumber}`, design.footerNote].filter(Boolean),
  ];
  const colWs = [0.25, 0.25, 0.31, 0.19].map((f) => f * CONTENT_W);
  for (let i = 0; i < total; i++) {
    doc.switchToPage(range.start + i);
    doc.page.margins.bottom = 0;
    if (opts.draft) {
      doc.save();
      doc.rotate(-35, { origin: [PAGE.w / 2, PAGE.h / 2] });
      doc.font('B').fontSize(96).fillColor('#000000').fillOpacity(0.045);
      doc.text(t.draft, 0, PAGE.h / 2 - 50, { width: PAGE.w, align: 'center', lineBreak: false });
      doc.restore();
      doc.fillOpacity(1);
    }
    hline(FOOTER_TOP, M.l, PAGE.w - M.r, template === 'modern' ? tint(accent, 0.6) : line, 0.7);
    let fx = M.l;
    footerCols.forEach((lines, ci) => {
      doc.font('R').fontSize(6.9).fillColor(mid);
      doc.text(lines.join('\n'), fx, FOOTER_TOP + 8, { width: colWs[ci] - 6, lineGap: 1.2, lineBreak: true, height: 50, ellipsis: true });
      fx += colWs[ci];
    });
    doc.font('R').fontSize(6.9).fillColor(light);
    doc.text(t.page(i + 1, total), M.l, PAGE.h - 26, { width: CONTENT_W, align: 'right', lineBreak: false });
    if (template === 'modern') doc.save().rect(0, PAGE.h - 6, PAGE.w, 6).fill(accent).restore();
  }

  return pdfToBuffer(doc);
}
