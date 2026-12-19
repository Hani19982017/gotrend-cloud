import fs from 'node:fs';
import path from 'node:path';
import { Router } from 'express';
import { db, tx, invoicesDir, filesDir, storedPath, INVOICE_KINDS } from './db.js';
import { scheduleRefresh } from './reminders.js';
import { getSettings } from './settings.js';
import { normaliseItems, computeTotals } from './calc.js';
import { renderInvoicePdf } from './pdf/invoice.js';
import { textFor } from './pdf/invoice-i18n.js';
import { ratesOf, isInvoiceLang } from './countries.js';
import { HttpError, wrap, str, assertDate, isDate, addDays, todayLocal, audit, safeFileName } from './util.js';
import { assertFeature } from './plans.js';
import { buildInvoiceXml, eInvoiceProblems, toXRechnung } from './einvoice.js';

/** The reminders already written for an invoice (newest last). */
function dunningsOf(inv) {
  if (inv.kind !== 'invoice') return [];
  return db.prepare('SELECT id, level, letter_date, deadline, open_cents, fee_cents, interest_cents, flat_cents, sent_at, sent_to FROM dunnings WHERE invoice_id = ? ORDER BY id').all(inv.id);
}

export const invoicesRouter = Router();

// Invoice due dates feed the reminders: refresh the company's notification plan after every change.
invoicesRouter.use((req, res, next) => {
  if (req.method !== 'GET' && req.tenant) {
    const id = req.tenant.id;
    res.on('finish', () => { if (res.statusCode < 400) scheduleRefresh(id); });
  }
  next();
});

const KINDS = INVOICE_KINDS;
/** Documents that are no bill: no due date, no payment, never income (order confirmation, delivery note). */
const PAPER_KINDS = ['order', 'delivery'];
/** What a document can become, and what it becomes by default. */
const CONVERT = { quote: ['invoice', 'order'], order: ['invoice', 'delivery'], delivery: ['invoice'] };
const TREATMENTS = ['auto', 'reverse_charge', 'export'];

export function getLogo(settings = getSettings()) {
  if (!settings.invoice.hasLogo) return null;
  for (const ext of ['png', 'jpg']) {
    const p = path.join(filesDir(), `logo.${ext}`);
    if (fs.existsSync(p)) return fs.readFileSync(p);
  }
  return null;
}

export function parseInvoice(row) {
  if (!row) return null;
  return {
    ...row,
    items: JSON.parse(row.items || '[]'),
    client: JSON.parse(row.client_snapshot || '{}'),
    client_snapshot: undefined,
  };
}

function getRow(id) {
  const row = db.prepare('SELECT * FROM invoices WHERE id = ?').get(Number(id));
  if (!row) throw new HttpError(404, 'الفاتورة مو موجودة');
  return row;
}

export function clientSnapshot(clientId) {
  if (!clientId) return {};
  const c = db.prepare('SELECT * FROM clients WHERE id = ?').get(Number(clientId));
  if (!c) throw new HttpError(400, 'العميل مو موجود');
  return {
    id: c.id,
    customer_no: `K-${String(c.id).padStart(4, '0')}`,
    company: c.company,
    contact: c.contact,
    street: c.street,
    zip: c.zip,
    city: c.city,
    country: c.country,
    email: c.email,
    phone: c.phone,
    vat_id: c.vat_id,
    buyer_reference: c.buyer_reference || '',
  };
}

// Build a clean invoice record from request body (used for create, update and preview)
export function buildFromBody(body, existing, settings) {
  const kind = existing?.kind || (KINDS.includes(body.kind) ? body.kind : 'invoice');
  if (kind === 'storno' && !existing) throw new HttpError(400, 'نوع غير مسموح');
  const taxMode = settings.tax.mode;
  const issue_date = body.issue_date ? assertDate(body.issue_date, 'issue_date') : existing?.issue_date || todayLocal();
  const client_id = body.client_id ? Number(body.client_id) : null;
  const items = normaliseItems(body.items, taxMode, settings.tax.defaultRate, ratesOf(settings));
  const treatment = taxMode === 'standard' && TREATMENTS.includes(body.tax_treatment) ? body.tax_treatment : 'auto';
  const totals = computeTotals(items, taxMode, treatment);
  let due_date = body.due_date && isDate(body.due_date) ? body.due_date : null;
  if (PAPER_KINDS.includes(kind)) due_date = null;
  else if (!due_date) {
    const c = client_id ? db.prepare('SELECT payment_days FROM clients WHERE id = ?').get(client_id) : null;
    const days = kind === 'quote' ? settings.invoice.quoteValidDays : c?.payment_days ?? settings.invoice.paymentDays;
    due_date = addDays(issue_date, days);
  }
  return {
    kind,
    client_id,
    client: client_id ? clientSnapshot(client_id) : {},
    issue_date,
    service_from: body.service_from && isDate(body.service_from) ? body.service_from : null,
    service_to: body.service_to && isDate(body.service_to) ? body.service_to : null,
    due_date,
    language: isInvoiceLang(body.language) ? body.language : existing?.language || settings.invoice.defaultLanguage || 'de',
    tax_treatment: treatment,
    tax_mode: taxMode,
    title: str(body.title, 200),
    items,
    intro_text: str(body.intro_text, 3000),
    outro_text: str(body.outro_text, 3000),
    internal_note: str(body.internal_note, 3000),
    ...totals,
  };
}

function relatedOf(inv) {
  if (inv.kind !== 'storno' || !inv.related_id) return null;
  return db.prepare('SELECT number, issue_date FROM invoices WHERE id = ?').get(inv.related_id) || null;
}

async function renderFor(inv, { draft, xml } = {}) {
  const settings = getSettings();
  // For frozen invoices we must render with the tax mode they were issued with
  return renderInvoicePdf(inv, settings, getLogo(settings), { draft, related: relatedOf(inv), xml });
}

/**
 * The e-invoice data of an issued invoice or cancellation (never of a quote). null when something the standard
 * needs is missing (a tax number, the customer's name …): the invoice is then issued as a plain PDF, as before,
 * and the invoice page says what to fill in.
 */
function eInvoiceXml(inv, settings = getSettings()) {
  if (!['invoice', 'storno'].includes(inv.kind) || !inv.number) return null;
  if (eInvoiceProblems(inv, settings).length) return null;
  return buildInvoiceXml(inv, settings, { related: relatedOf(inv) });
}

function nextNumber(kind, year) {
  const settings = getSettings();
  const nb = settings.numbering;
  const prefix = { invoice: nb.invoicePrefix, quote: nb.quotePrefix, storno: nb.stornoPrefix, order: nb.orderPrefix || 'AB', delivery: nb.deliveryPrefix || 'LS' }[kind];
  const digits = Math.min(Math.max(Number(settings.numbering.digits) || 4, 3), 6);
  let row = db.prepare('SELECT next FROM counters WHERE kind = ? AND year = ?').get(kind, year);
  let n = row ? row.next : 1;
  // Never reuse an existing number (e.g. after prefix change back and forth)
  for (;;) {
    const number = `${prefix}-${year}-${String(n).padStart(digits, '0')}`;
    const exists = db.prepare('SELECT 1 FROM invoices WHERE number = ?').get(number);
    if (!exists) {
      db.prepare('INSERT INTO counters (kind, year, next) VALUES (?,?,?) ON CONFLICT(kind, year) DO UPDATE SET next = excluded.next')
        .run(kind, year, n + 1);
      return number;
    }
    n++;
  }
}

async function freezePdf(id) {
  const inv = parseInvoice(getRow(id));
  // The XML is frozen together with the PDF (inside it, and next to it for the XRechnung download).
  const xml = eInvoiceXml(inv);
  const buf = await renderFor(inv, { draft: false, xml });
  const file = `${inv.id}_${safeFileName(inv.number)}.pdf`;
  fs.writeFileSync(path.join(invoicesDir(), file), buf);
  let xmlFile = null;
  if (xml) {
    xmlFile = `${inv.id}_${safeFileName(inv.number)}.xml`;
    fs.writeFileSync(path.join(invoicesDir(), xmlFile), xml, 'utf8');
  }
  db.prepare('UPDATE invoices SET pdf_file = ?, xml_file = ? WHERE id = ?').run(file, xmlFile, inv.id);
  return file;
}

/** The frozen XML of an issued invoice, or null (issued before e-invoices existed, or data was missing then). */
export function getInvoiceXml(inv) {
  if (!inv.xml_file) return null;
  const p = storedPath(invoicesDir(), inv.xml_file);
  return p && fs.existsSync(p) && fs.statSync(p).isFile() ? fs.readFileSync(p, 'utf8') : null;
}

export async function getInvoicePdf(inv) {
  if (inv.number && inv.pdf_file) {
    const p = storedPath(invoicesDir(), inv.pdf_file);
    if (p && fs.existsSync(p) && fs.statSync(p).isFile()) return fs.readFileSync(p);
  }
  if (inv.number && !inv.pdf_file) {
    await freezePdf(inv.id);
    return getInvoicePdf(parseInvoice(getRow(inv.id)));
  }
  return renderFor(inv, { draft: inv.status === 'draft' });
}

export function invoicePdfName(inv) {
  const cl = inv.client?.company || inv.client?.contact || '';
  const base = inv.number || `Entwurf_${inv.id}`;
  return `${safeFileName(base)}${cl ? '_' + safeFileName(cl, 40) : ''}.pdf`;
}

export function insertInvoice(data, extra = {}) {
  const r = { ...data, ...extra };
  const info = db.prepare(`INSERT INTO invoices
    (kind, number, status, client_id, client_snapshot, issue_date, service_from, service_to, due_date, language, tax_treatment,
     title, items, intro_text, outro_text, internal_note, net_cents, tax_cents, total_cents, tax_mode, related_id, cancel_reason, issued_at)
    VALUES (@kind, @number, @status, @client_id, @client_snapshot, @issue_date, @service_from, @service_to, @due_date, @language, @tax_treatment,
     @title, @items, @intro_text, @outro_text, @internal_note, @net_cents, @tax_cents, @total_cents, @tax_mode, @related_id, @cancel_reason, @issued_at)`)
    .run({
      number: null,
      status: 'draft',
      related_id: null,
      cancel_reason: '',
      issued_at: null,
      ...r,
      client_snapshot: JSON.stringify(r.client || {}),
      items: JSON.stringify(r.items || []),
    });
  return Number(info.lastInsertRowid);
}

// ───────────── Routes ─────────────

invoicesRouter.get('/', (req, res) => {
  const where = [];
  const params = {};
  if (KINDS.includes(req.query.kind)) { where.push('kind = @kind'); params.kind = req.query.kind; }
  if (req.query.status) { where.push('status = @status'); params.status = String(req.query.status); }
  if (req.query.client_id) { where.push('client_id = @client_id'); params.client_id = Number(req.query.client_id); }
  if (req.query.year) { where.push("substr(issue_date,1,4) = @year"); params.year = String(req.query.year); }
  if (req.query.q) {
    where.push("(number LIKE @q OR title LIKE @q OR client_snapshot LIKE @q)");
    params.q = `%${String(req.query.q).slice(0, 80)}%`;
  }
  const rows = db.prepare(`SELECT id, kind, number, status, client_id, client_snapshot, issue_date, due_date, title, net_cents, tax_cents, total_cents,
      related_id, cancelled_by_id, converted_to_id, paid_date, created_at, updated_at
    FROM invoices ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
    ORDER BY (status = 'draft') DESC, issue_date DESC, id DESC LIMIT 1000`).all(params);
  res.json(rows.map((r) => ({ ...r, client: JSON.parse(r.client_snapshot || '{}'), client_snapshot: undefined })));
});

invoicesRouter.get('/:id', (req, res) => {
  const inv = parseInvoice(getRow(req.params.id));
  const related = inv.related_id ? db.prepare('SELECT id, kind, number, issue_date FROM invoices WHERE id = ?').get(inv.related_id) : null;
  const cancelledBy = inv.cancelled_by_id ? db.prepare('SELECT id, number, issue_date FROM invoices WHERE id = ?').get(inv.cancelled_by_id) : null;
  const convertedTo = inv.converted_to_id ? db.prepare('SELECT id, kind, number, status FROM invoices WHERE id = ?').get(inv.converted_to_id) : null;
  // every document made from this one (an order confirmation can have a delivery note and an invoice)
  const children = db.prepare('SELECT id, kind, number, status, issue_date FROM invoices WHERE related_id = ? AND kind != \'storno\' ORDER BY id').all(inv.id);
  res.json({ ...inv, related, cancelledBy, convertedTo, children, dunnings: dunningsOf(inv), einvoice: eInvoiceInfo(inv) });
});

/**
 * E-invoice state for the invoice page: is the issued PDF a ZUGFeRD invoice, can it go out as XRechnung, and for
 * a draft: what is still missing so it becomes one when it is issued.
 */
function eInvoiceInfo(inv) {
  if (!['invoice', 'storno'].includes(inv.kind)) return null;
  const settings = getSettings();
  if (inv.status === 'draft') return { ready: false, embedded: false, missing: eInvoiceProblems(inv, settings), xrechnung: false, xrechnungMissing: [] };
  const embedded = !!getInvoiceXml(inv);
  const xrMissing = embedded ? eInvoiceProblems(inv, settings, { xrechnung: true }) : [];
  return { ready: embedded, embedded, missing: [], xrechnung: embedded && xrMissing.length === 0, xrechnungMissing: xrMissing };
}

/** The XML alone: ?profile=xrechnung for public authorities and portals, otherwise the EN 16931 file from the PDF. */
invoicesRouter.get('/:id/xml', wrap((req, res) => {
  const inv = parseInvoice(getRow(req.params.id));
  const xml = getInvoiceXml(inv);
  if (!xml) throw new HttpError(404, 'هالفاتورة ما إلها ملف إلكتروني (صدرت قبل هالميزة أو كانت بيانات ناقصة). صحّحها بفاتورة جديدة لتطلع إلكترونية');
  const xr = req.query.profile === 'xrechnung';
  if (xr) {
    const missing = eInvoiceProblems(inv, getSettings(), { xrechnung: true });
    if (missing.length) throw new HttpError(400, 'ناقصة بيانات لملف XRechnung. شوف شو ناقص بصفحة الفاتورة');
  }
  const body = xr ? toXRechnung(xml, { buyerReference: inv.client?.buyer_reference || inv.client?.customer_no || 'n/a' }) : xml;
  res.type('application/xml');
  res.setHeader('Content-Disposition', `attachment; filename="${safeFileName(inv.number)}${xr ? '_xrechnung' : ''}.xml"`);
  res.setHeader('Cache-Control', 'private, no-store');
  audit(req, 'einvoice_xml', inv.kind, inv.id, xr ? 'xrechnung' : 'en16931');
  res.send(body);
}));

invoicesRouter.post('/', wrap((req, res) => {
  const settings = getSettings();
  const data = buildFromBody(req.body, null, settings);
  if (data.kind === 'storno') throw new HttpError(400, 'نوع غير مسموح');
  if (PAPER_KINDS.includes(data.kind)) assertFeature(req, 'paperdocs');
  const id = insertInvoice(data);
  audit(req, 'create', data.kind, id);
  res.json({ id });
}));

invoicesRouter.put('/:id', wrap((req, res) => {
  const row = getRow(req.params.id);
  if (row.status !== 'draft') {
    // Only the internal note may change after issuing (GoBD)
    if (req.body.internal_note !== undefined) {
      db.prepare("UPDATE invoices SET internal_note = ?, updated_at = datetime('now') WHERE id = ?").run(str(req.body.internal_note, 3000), row.id);
      return res.json({ ok: true });
    }
    throw new HttpError(400, 'ما فيك تعدّل فاتورة صادرة. استعمل "تصحيح الفاتورة"');
  }
  const settings = getSettings();
  const d = buildFromBody(req.body, row, settings);
  db.prepare(`UPDATE invoices SET client_id=@client_id, client_snapshot=@client_snapshot, issue_date=@issue_date, service_from=@service_from,
      service_to=@service_to, due_date=@due_date, language=@language, tax_treatment=@tax_treatment, tax_mode=@tax_mode, title=@title, items=@items,
      intro_text=@intro_text, outro_text=@outro_text, internal_note=@internal_note, net_cents=@net_cents, tax_cents=@tax_cents,
      total_cents=@total_cents, updated_at=datetime('now') WHERE id=@id`)
    .run({ ...d, client_snapshot: JSON.stringify(d.client), items: JSON.stringify(d.items), id: row.id });
  audit(req, 'update', row.kind, row.id);
  res.json({ ok: true });
}));

invoicesRouter.delete('/:id', wrap((req, res) => {
  const row = getRow(req.params.id);
  if (row.status !== 'draft') throw new HttpError(400, 'ما فيك تحذف فاتورة صادرة. فيك تلغيها بفاتورة إلغاء');
  db.prepare('DELETE FROM invoices WHERE id = ?').run(row.id);
  audit(req, 'delete', row.kind, row.id, 'draft');
  res.json({ ok: true });
}));

// Live preview from unsaved form data
invoicesRouter.post('/preview', wrap(async (req, res) => {
  const settings = getSettings();
  const base = req.body.id ? db.prepare('SELECT * FROM invoices WHERE id = ?').get(Number(req.body.id)) : null;
  const data = buildFromBody(req.body, base && base.status === 'draft' ? base : null, settings);
  if (!data.client_id && req.body.client) data.client = req.body.client;
  const buf = await renderInvoicePdf({ ...data, number: null, status: 'draft' }, settings, getLogo(settings), { draft: true });
  res.type('application/pdf').send(buf);
}));

invoicesRouter.get('/:id/pdf', wrap(async (req, res) => {
  const inv = parseInvoice(getRow(req.params.id));
  const buf = await getInvoicePdf(inv);
  res.type('application/pdf');
  res.setHeader('Content-Disposition', `${req.query.download ? 'attachment' : 'inline'}; filename="${invoicePdfName(inv)}"`);
  res.setHeader('Cache-Control', 'private, no-store');
  res.send(buf);
}));

/**
 * Issues a draft: the next number, the customer's data and the tax rules of today frozen into it, the PDF (and for
 * invoices the e-invoice data) written once. Also used by recurring invoices (req = null: the server itself).
 */
export async function issueDraft(id, req = null) {
  const row = getRow(id);
  if (row.status !== 'draft') throw new HttpError(400, 'هي الفاتورة صادرة من قبل');
  const items = JSON.parse(row.items);
  if (!row.client_id) throw new HttpError(400, 'اختار العميل أول');
  if (!items.length) throw new HttpError(400, 'ضيف بند واحد على الأقل');
  if (row.kind === 'invoice' && row.total_cents <= 0) throw new HttpError(400, 'مبلغ الفاتورة لازم يكون أكبر من صفر');
  const settings = getSettings();
  tx(() => {
    const number = nextNumber(row.kind, Number(row.issue_date.slice(0, 4)));
    // Recalculate with the current tax mode and freeze client data at issue time
    const fresh = normaliseItems(items, settings.tax.mode, settings.tax.defaultRate, ratesOf(settings));
    const treatment = settings.tax.mode === 'standard' ? row.tax_treatment : 'auto';
    const totals = computeTotals(fresh, settings.tax.mode, treatment);
    db.prepare(`UPDATE invoices SET number = ?, status = 'issued', client_snapshot = ?, tax_mode = ?, tax_treatment = ?, items = ?,
        net_cents = ?, tax_cents = ?, total_cents = ?, issued_at = datetime('now'), updated_at = datetime('now') WHERE id = ?`)
      .run(number, JSON.stringify(clientSnapshot(row.client_id)), settings.tax.mode, treatment, JSON.stringify(fresh),
        totals.net_cents, totals.tax_cents, totals.total_cents, row.id);
    audit(req, 'issue', row.kind, row.id, number);
  });
  await freezePdf(row.id);
  return parseInvoice(getRow(row.id));
}

invoicesRouter.post('/:id/issue', wrap(async (req, res) => {
  res.json(await issueDraft(req.params.id, req));
}));

invoicesRouter.post('/:id/paid', wrap((req, res) => {
  const row = getRow(req.params.id);
  if (row.kind !== 'invoice') throw new HttpError(400, 'بس الفواتير بتندفع');
  if (!['issued', 'paid'].includes(row.status)) throw new HttpError(400, 'لازم تكون الفاتورة صادرة');
  if (req.body.paid === false) {
    db.prepare("UPDATE invoices SET status = 'issued', paid_date = NULL, updated_at = datetime('now') WHERE id = ?").run(row.id);
    audit(req, 'unpaid', 'invoice', row.id);
  } else {
    const date = req.body.date && isDate(req.body.date) ? req.body.date : todayLocal();
    db.prepare("UPDATE invoices SET status = 'paid', paid_date = ?, updated_at = datetime('now') WHERE id = ?").run(date, row.id);
    audit(req, 'paid', 'invoice', row.id, date);
  }
  res.json({ ok: true });
}));

function createStorno(req, row, reason) {
  const items = JSON.parse(row.items).map((it) => ({ ...it, price_cents: -it.price_cents, total_cents: -it.total_cents }));
  const date = req.body.date && isDate(req.body.date) ? req.body.date : todayLocal();
  const number = nextNumber('storno', Number(date.slice(0, 4)));
  const id = insertInvoice({
    kind: 'storno',
    number,
    status: 'issued',
    client_id: row.client_id,
    client: JSON.parse(row.client_snapshot),
    issue_date: date,
    service_from: row.service_from,
    service_to: row.service_to,
    due_date: null,
    language: row.language,
    tax_treatment: row.tax_treatment,
    tax_mode: row.tax_mode,
    title: row.title,
    items,
    intro_text: '',
    outro_text: '',
    internal_note: '',
    net_cents: -row.net_cents,
    tax_cents: -row.tax_cents,
    total_cents: -row.total_cents,
    related_id: row.id,
    cancel_reason: reason,
    issued_at: new Date().toISOString(),
  });
  db.prepare("UPDATE invoices SET status = 'cancelled', cancelled_by_id = ?, cancel_reason = ?, updated_at = datetime('now') WHERE id = ?")
    .run(id, reason, row.id);
  audit(req, 'cancel', 'invoice', row.id, { storno: number, reason });
  return id;
}

invoicesRouter.post('/:id/cancel', wrap(async (req, res) => {
  const row = getRow(req.params.id);
  const reason = str(req.body.reason, 300);
  if (row.kind === 'quote') {
    if (row.status === 'draft') throw new HttpError(400, 'احذف المسودة بدل الإلغاء');
    db.prepare("UPDATE invoices SET status = 'declined', cancel_reason = ?, updated_at = datetime('now') WHERE id = ?").run(reason, row.id);
    audit(req, 'decline', 'quote', row.id, reason);
    return res.json({ ok: true });
  }
  // an order confirmation or delivery note is no bill: it is marked cancelled, nothing is booked against it
  if (PAPER_KINDS.includes(row.kind)) {
    if (row.status === 'draft') throw new HttpError(400, 'احذف المسودة بدل الإلغاء');
    if (row.status === 'cancelled') throw new HttpError(400, 'هالمستند ملغى من قبل');
    db.prepare("UPDATE invoices SET status = 'cancelled', cancel_reason = ?, updated_at = datetime('now') WHERE id = ?").run(reason, row.id);
    audit(req, 'cancel', row.kind, row.id, reason);
    return res.json({ ok: true });
  }
  if (row.kind !== 'invoice' || !['issued', 'paid'].includes(row.status)) throw new HttpError(400, 'ما فيك تلغي هي الفاتورة');
  if (!reason) throw new HttpError(400, 'اكتب سبب الإلغاء');
  const stornoId = tx(() => createStorno(req, row, reason));
  await freezePdf(stornoId);
  res.json({ stornoId });
}));

// Correct an issued invoice: cancel with storno and create an editable copy
invoicesRouter.post('/:id/correct', wrap(async (req, res) => {
  const row = getRow(req.params.id);
  if (row.kind !== 'invoice' || !['issued', 'paid'].includes(row.status)) throw new HttpError(400, 'ما فيك تصحح هي الفاتورة');
  const reason = str(req.body.reason, 300) || 'Rechnungskorrektur';
  let stornoId;
  let newId;
  tx(() => {
    stornoId = createStorno(req, row, reason);
    newId = insertInvoice({
      kind: 'invoice',
      client_id: row.client_id,
      client: JSON.parse(row.client_snapshot),
      issue_date: todayLocal(),
      service_from: row.service_from,
      service_to: row.service_to,
      due_date: null,
      language: row.language,
      tax_treatment: row.tax_treatment,
      tax_mode: row.tax_mode,
      title: row.title,
      items: JSON.parse(row.items),
      intro_text: row.intro_text,
      outro_text: row.outro_text,
      internal_note: `Korrektur von ${row.number}`,
      net_cents: row.net_cents,
      tax_cents: row.tax_cents,
      total_cents: row.total_cents,
      related_id: row.id,
    });
    const settings = getSettings();
    const c = row.client_id ? db.prepare('SELECT payment_days FROM clients WHERE id = ?').get(row.client_id) : null;
    db.prepare('UPDATE invoices SET due_date = ? WHERE id = ?').run(addDays(todayLocal(), c?.payment_days ?? settings.invoice.paymentDays), newId);
    audit(req, 'correct', 'invoice', row.id, { newId });
  });
  await freezePdf(stornoId);
  res.json({ stornoId, newId });
}));

invoicesRouter.post('/:id/quote-status', wrap((req, res) => {
  const row = getRow(req.params.id);
  if (row.kind !== 'quote' || row.status === 'draft') throw new HttpError(400, 'غير مسموح');
  const status = ['issued', 'accepted', 'declined'].includes(req.body.status) ? req.body.status : null;
  if (!status) throw new HttpError(400, 'حالة غير صحيحة');
  db.prepare("UPDATE invoices SET status = ?, updated_at = datetime('now') WHERE id = ?").run(status, row.id);
  audit(req, 'quote_status', 'quote', row.id, status);
  res.json({ ok: true });
}));

// Quote → order confirmation / invoice, order confirmation → delivery note / invoice, delivery note → invoice;
// or duplicate anything into a new draft
const FROM_NOTE = { quote: 'Angebot', order: 'Auftragsbestätigung', delivery: 'Lieferschein' };
const TEXT_BASE = { invoice: ['intro', 'outro'], quote: ['quoteIntro', 'quoteOutro'], order: ['orderIntro', 'orderOutro'], delivery: ['deliveryIntro', 'deliveryOutro'] };
function copyToDraft(req, row, kind) {
  // order confirmations and delivery notes belong to the bigger packages
  if (PAPER_KINDS.includes(kind)) assertFeature(req, 'paperdocs');
  const settings = getSettings();
  const issue = todayLocal();
  const items = JSON.parse(row.items).map((it) => ({ ...it, price_cents: Math.abs(it.price_cents), total_cents: Math.abs(it.total_cents) }));
  const totals = computeTotals(items, settings.tax.mode, row.tax_treatment);
  const c = row.client_id ? db.prepare('SELECT payment_days FROM clients WHERE id = ?').get(row.client_id) : null;
  const days = kind === 'quote' ? settings.invoice.quoteValidDays : c?.payment_days ?? settings.invoice.paymentDays;
  const converted = row.kind !== kind && !!CONVERT[row.kind]?.includes(kind);
  const [introKey, outroKey] = TEXT_BASE[kind] || TEXT_BASE.invoice;
  return insertInvoice({
    kind,
    client_id: row.client_id,
    client: row.client_id ? clientSnapshot(row.client_id) : JSON.parse(row.client_snapshot),
    issue_date: issue,
    // a delivery note and the invoice after it keep the delivery date of the order
    service_from: converted ? row.service_from : null,
    service_to: converted ? row.service_to : null,
    due_date: PAPER_KINDS.includes(kind) ? null : addDays(issue, days),
    language: row.language,
    tax_treatment: row.tax_treatment,
    tax_mode: settings.tax.mode,
    title: row.title,
    items,
    intro_text: converted ? textFor(settings.invoice, introKey, row.language) : row.intro_text,
    outro_text: converted ? textFor(settings.invoice, outroKey, row.language) : row.outro_text,
    internal_note: converted ? `Aus ${FROM_NOTE[row.kind]} ${row.number || ''}`.trim() : '',
    ...totals,
    related_id: converted ? row.id : null,
  });
}

invoicesRouter.post('/:id/convert', wrap((req, res) => {
  const row = getRow(req.params.id);
  const targets = CONVERT[row.kind];
  if (!targets) throw new HttpError(400, 'بس عرض السعر بيتحوّل لفاتورة');
  const to = targets.includes(req.body?.to) ? req.body.to : 'invoice';
  if (row.status === 'draft' && row.kind !== 'quote') throw new HttpError(400, 'أصدر المستند أول، بعدين حوّله');
  if (['cancelled', 'declined'].includes(row.status)) throw new HttpError(400, 'هالمستند ملغى');
  const id = tx(() => {
    const newId = copyToDraft(req, row, to);
    db.prepare("UPDATE invoices SET converted_to_id = ?, status = CASE WHEN kind = 'quote' AND status IN ('issued','draft') THEN 'accepted' ELSE status END, updated_at = datetime('now') WHERE id = ?")
      .run(newId, row.id);
    audit(req, 'convert', row.kind, row.id, { [to]: newId });
    return newId;
  });
  res.json({ id });
}));

invoicesRouter.post('/:id/duplicate', wrap((req, res) => {
  const row = getRow(req.params.id);
  const kind = row.kind === 'storno' ? 'invoice' : row.kind;
  const id = copyToDraft(req, row, kind);
  audit(req, 'duplicate', kind, id, { from: row.id });
  res.json({ id });
}));
