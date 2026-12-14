// A plain list on paper for the accountant: the cash book of a month, the staff's hours of a month.
// Company in the head, one table that runs over as many pages as it needs, sums at the end, page numbers.
import PDFDocument from 'pdfkit';
import { registerFonts, pdfToBuffer, safeHex, tint } from './common.js';

const PAGE = { w: 595.28, h: 841.89 };
const M = { l: 40, r: 40, t: 40, b: 50 };
const W = PAGE.w - M.l - M.r;

/**
 * @param {object} o
 *   title, subtitle, company (settings.company), accent (hex),
 *   columns: [{ label, w (share of the width), align }], rows: [[cell, …]], strong: Set of row indexes in bold,
 *   totals: [[label, value]], notes: [string]
 */
export function renderTablePdf(o) {
  const doc = new PDFDocument({ size: 'A4', margins: { top: M.t, bottom: 10, left: M.l, right: M.r }, bufferPages: true, info: { Title: o.title, Author: o.company?.name || '', Creator: 'NIVO SMART' } });
  registerFonts(doc, 'inter');
  const accent = safeHex(o.accent);
  const dark = '#111827';
  const mid = '#4b5563';
  const line = '#e5e7eb';
  const text = (s, x, y, opt = {}) => {
    doc.font(opt.font || 'R').fontSize(opt.size || 8.5).fillColor(opt.color || dark);
    doc.text(String(s ?? ''), x, y, { width: opt.width, align: opt.align || 'left', lineBreak: opt.lineBreak !== false, lineGap: 1 });
    return doc.y;
  };
  const totalShare = o.columns.reduce((a, c) => a + c.w, 0);
  const cols = [];
  let x = M.l;
  for (const c of o.columns) {
    const w = (c.w / totalShare) * W;
    cols.push({ ...c, x, w });
    x += w;
  }
  const head = () => {
    let y = M.t;
    text(o.company?.name || '', M.l, y, { font: 'B', size: 11 });
    const addr = [o.company?.street, `${o.company?.zip || ''} ${o.company?.city || ''}`.trim(), o.company?.taxNumber && `St.-Nr. ${o.company.taxNumber}`].filter(Boolean).join(' · ');
    text(addr, M.l, y + 14, { size: 7.5, color: mid, width: W });
    y += 34;
    text(o.title, M.l, y, { font: 'B', size: 15, color: accent, width: W });
    y = doc.y + 1;
    if (o.subtitle) { text(o.subtitle, M.l, y, { size: 8.5, color: mid, width: W }); y = doc.y; }
    return y + 10;
  };
  const tableHead = (y) => {
    doc.save().rect(M.l, y, W, 18).fill(tint(accent, 0.88)).restore();
    for (const c of cols) text(c.label, c.x + 3, y + 5, { font: 'M', size: 7.2, width: c.w - 6, align: c.align, lineBreak: false });
    return y + 21;
  };
  let y = tableHead(head());
  const bottom = PAGE.h - M.b - 14;
  o.rows.forEach((r, i) => {
    const strong = o.strong?.has(i);
    let h = 0;
    for (const [ci, c] of cols.entries()) {
      doc.font(strong ? 'M' : 'R').fontSize(7.8);
      h = Math.max(h, doc.heightOfString(String(r[ci] ?? ''), { width: c.w - 6, lineGap: 1 }));
    }
    h += 6;
    if (y + h > bottom) {
      doc.addPage();
      y = tableHead(M.t);
    }
    if (i % 2 === 1) doc.save().rect(M.l, y - 2, W, h).fill('#f9fafb').restore();
    for (const [ci, c] of cols.entries()) text(r[ci], c.x + 3, y + 1, { size: 7.8, font: strong ? 'M' : 'R', width: c.w - 6, align: c.align });
    y += h;
    doc.save().moveTo(M.l, y - 2).lineTo(M.l + W, y - 2).lineWidth(0.4).strokeColor(line).stroke().restore();
  });
  if (!o.rows.length) {
    text(o.empty || '—', M.l, y + 4, { size: 8.5, color: mid });
    y = doc.y + 4;
  }
  if (o.totals?.length) {
    if (y + o.totals.length * 14 + 20 > bottom) { doc.addPage(); y = M.t; }
    y += 10;
    for (const [k, v] of o.totals) {
      text(k, M.l + W - 260, y, { size: 8.8, color: mid, width: 160 });
      text(v, M.l + W - 100, y, { size: 8.8, font: 'B', width: 100, align: 'right' });
      y += 14;
    }
  }
  for (const n of o.notes || []) {
    if (y + 30 > bottom) { doc.addPage(); y = M.t; }
    y += 6;
    y = text(n, M.l, y, { size: 7.6, color: mid, width: W });
  }
  const range = doc.bufferedPageRange();
  for (let i = 0; i < range.count; i++) {
    doc.switchToPage(range.start + i);
    doc.page.margins.bottom = 0;
    text(`${o.title} · ${o.footer || ''}`.replace(/ · $/, ''), M.l, PAGE.h - 30, { size: 6.8, color: mid, width: W - 80, lineBreak: false });
    text(`${i + 1} / ${range.count}`, M.l + W - 80, PAGE.h - 30, { size: 6.8, color: mid, width: 80, align: 'right', lineBreak: false });
  }
  return pdfToBuffer(doc);
}
