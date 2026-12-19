// Recurring invoices: written once (customer, items, every month / quarter / half year / year), then the server
// issues each one on its date with the next number, puts the billed period on it and — when the company's mailbox
// is connected and the customer has an e-mail address — sends it. The company gets a notification either way.
import { Router } from 'express';
import { db, tx, runInTenant, tenantExistsOnDisk } from './db.js';
import { pdb, accessOf } from './platform.js';
import { hasFeature } from './plans.js';
import { getSettings } from './settings.js';
import { normaliseItems, computeTotals } from './calc.js';
import { ratesOf, isInvoiceLang } from './countries.js';
import { buildFromBody, insertInvoice, issueDraft, getInvoicePdf, invoicePdfName, parseInvoice } from './invoices.js';
import { invoiceMailDefaults } from './mail-routes.js';
import { sendMail, mailConfigured } from './mail.js';
import { pushToTenant } from './notify.js';
import { scheduleRefresh } from './reminders.js';
import { textFor } from './pdf/invoice-i18n.js';
import { HttpError, wrap, str, assertDate, todayLocal, addDays, audit, fmtEur } from './util.js';

export const recurringRouter = Router();

export const INTERVALS = { monthly: 1, quarterly: 3, halfyearly: 6, yearly: 12 };
const TREATMENTS = ['auto', 'reverse_charge', 'export'];
const MAX_CATCH_UP = 3; // after a long pause (server off, subscription locked) at most this many invoices at once

/** `months` months after `date`, on the template's own day of the month (31 → 30 → 28 → 31 never drifts). */
export function addMonths(date, months, anchorDay) {
  const [y, m, d] = date.split('-').map(Number);
  const total = y * 12 + (m - 1) + months;
  const ny = Math.floor(total / 12);
  const nm = (total % 12) + 1;
  const last = new Date(Date.UTC(ny, nm, 0)).getUTCDate();
  return `${ny}-${String(nm).padStart(2, '0')}-${String(Math.min(anchorDay || d, last)).padStart(2, '0')}`;
}

function getTemplate(id) {
  const r = db.prepare('SELECT * FROM recurring_invoices WHERE id = ?').get(Number(id));
  if (!r) throw new HttpError(404, 'الفاتورة الدورية مو موجودة');
  return r;
}

function present(r) {
  const items = JSON.parse(r.items || '[]');
  const settings = getSettings();
  const totals = computeTotals(items, settings.tax.mode, r.tax_treatment);
  const client = r.client_id ? db.prepare('SELECT id, company, contact, email FROM clients WHERE id = ?').get(r.client_id) : null;
  const last = r.last_invoice_id ? db.prepare('SELECT id, number, issue_date, status FROM invoices WHERE id = ?').get(r.last_invoice_id) : null;
  return { ...r, items, client, last, total_cents: totals.total_cents, net_cents: totals.net_cents, active: !!r.active, auto_send: !!r.auto_send, service_period: !!r.service_period };
}

/** A clean template from the form (or from an invoice that becomes recurring). */
function fromBody(body, existing) {
  const settings = getSettings();
  const client_id = Number(body.client_id ?? existing?.client_id) || null;
  if (!client_id || !db.prepare('SELECT 1 FROM clients WHERE id = ?').get(client_id)) throw new HttpError(400, 'اختار العميل أول');
  const items = normaliseItems(body.items ?? JSON.parse(existing?.items || '[]'), settings.tax.mode, settings.tax.defaultRate, ratesOf(settings));
  if (!items.length) throw new HttpError(400, 'ضيف بند واحد على الأقل');
  const treatment = settings.tax.mode === 'standard' && TREATMENTS.includes(body.tax_treatment) ? body.tax_treatment : existing?.tax_treatment || 'auto';
  if (computeTotals(items, settings.tax.mode, treatment).total_cents <= 0) throw new HttpError(400, 'مبلغ الفاتورة لازم يكون أكبر من صفر');
  const interval = INTERVALS[body.interval] ? body.interval : existing?.interval || 'monthly';
  const next = body.next_date !== undefined ? assertDate(body.next_date, 'next_date') : existing?.next_date || todayLocal();
  if (!existing && next < todayLocal()) throw new HttpError(400, 'أول فاتورة لازم تكون اليوم أو بعدين');
  const end = body.end_date ? assertDate(body.end_date, 'end_date') : body.end_date === undefined ? existing?.end_date || null : null;
  if (end && end < next) throw new HttpError(400, 'تاريخ النهاية قبل أول فاتورة');
  const pick = (k, max) => (body[k] !== undefined ? str(body[k], max) : existing?.[k] ?? '');
  return {
    client_id,
    title: pick('title', 200),
    items: JSON.stringify(items),
    intro_text: pick('intro_text', 3000),
    outro_text: pick('outro_text', 3000),
    language: isInvoiceLang(body.language) ? body.language : existing?.language || settings.invoice.defaultLanguage || 'de',
    tax_treatment: treatment,
    interval,
    next_date: next,
    anchor_day: Number(next.slice(8, 10)),
    end_date: end,
    service_period: body.service_period === undefined ? existing?.service_period ?? 1 : body.service_period ? 1 : 0,
    auto_send: body.auto_send === undefined ? existing?.auto_send ?? 1 : body.auto_send ? 1 : 0,
    active: body.active === undefined ? existing?.active ?? 1 : body.active ? 1 : 0,
  };
}

/**
 * Issues the invoice of the template's next date (and moves the date on). Returns { invoice, sent, error }.
 * `req` is null when the server does it by itself.
 */
export async function runTemplate(id, req = null) {
  const t = getTemplate(id);
  const settings = getSettings();
  const months = INTERVALS[t.interval] || 1;
  const periodFrom = t.next_date;
  const periodTo = addDays(addMonths(t.next_date, months, t.anchor_day), -1);
  const today = todayLocal();
  const body = {
    kind: 'invoice',
    client_id: t.client_id,
    issue_date: today,
    service_from: t.service_period ? periodFrom : null,
    service_to: t.service_period ? periodTo : null,
    language: t.language,
    tax_treatment: t.tax_treatment,
    title: t.title,
    items: JSON.parse(t.items),
    intro_text: t.intro_text || textFor(settings.invoice, 'intro', t.language),
    outro_text: t.outro_text || textFor(settings.invoice, 'outro', t.language),
    internal_note: 'Wiederkehrende Rechnung',
  };
  if (!t.client_id) throw new HttpError(400, 'العميل انحذف من الفاتورة الدورية');
  const data = buildFromBody(body, null, settings);
  const invId = tx(() => {
    const newId = insertInvoice(data);
    db.prepare('UPDATE invoices SET recurring_id = ? WHERE id = ?').run(t.id, newId);
    // the date moves on before anything can fail later on: the same period is never billed twice
    const next = addMonths(t.next_date, months, t.anchor_day);
    const ended = t.end_date && next > t.end_date;
    db.prepare(`UPDATE recurring_invoices SET next_date = ?, active = ?, last_invoice_id = ?, last_run_at = datetime('now'), last_error = '',
      runs = runs + 1, updated_at = datetime('now') WHERE id = ?`).run(next, ended ? 0 : t.active, newId, t.id);
    return newId;
  });
  let inv;
  try {
    inv = await issueDraft(invId, req);
  } catch (e) {
    // the draft stays for the company to fix (a missing address, a deleted customer …)
    db.prepare('UPDATE recurring_invoices SET last_error = ? WHERE id = ?').run(str(e.message, 300), t.id);
    return { invoiceId: invId, issued: false, sent: false, error: e.message };
  }
  audit(req, 'recurring_issue', 'invoice', inv.id, { recurring: t.id, number: inv.number });
  let sent = false;
  let error = null;
  if (t.auto_send && mailConfigured() && inv.client?.email) {
    try {
      const m = invoiceMailDefaults(inv);
      const pdf = await getInvoicePdf(inv);
      const r = await sendMail({ to: [inv.client.email], cc: [], subject: m.subject, text: m.text, attachments: [{ filename: invoicePdfName(inv), content: pdf, contentType: 'application/pdf' }] });
      db.prepare('INSERT INTO invoice_emails (invoice_id, to_addr, cc_addr, subject, message_id, saved_to_sent, user_name) VALUES (?,?,?,?,?,?,?)')
        .run(inv.id, inv.client.email, '', m.subject, r.messageId, r.savedToSent ? 1 : 0, req?.user?.name ?? 'NIVO SMART');
      sent = true;
    } catch (e) {
      error = e.message || 'mail';
      db.prepare('UPDATE recurring_invoices SET last_error = ? WHERE id = ?').run(str(`E-Mail: ${error}`, 300), t.id);
    }
  }
  return { invoiceId: inv.id, number: inv.number, total_cents: inv.total_cents, client: inv.client, issued: true, sent, error };
}

/** Every template of the current company that is due today (or was missed): issued one after the other. */
export async function runDueTemplates(today = todayLocal()) {
  const out = [];
  for (let round = 0; round < MAX_CATCH_UP; round++) {
    const due = db.prepare('SELECT id FROM recurring_invoices WHERE active = 1 AND next_date <= ? AND (end_date IS NULL OR next_date <= end_date) ORDER BY next_date, id').all(today);
    if (!due.length) break;
    for (const { id } of due) {
      try { out.push({ template: id, ...(await runTemplate(id)) }); } catch (e) { out.push({ template: id, issued: false, error: e.message }); }
    }
  }
  return out;
}

/** The daily round over all companies that may work (trial or paid): their recurring invoices of the day. */
export async function runRecurringAll() {
  const tenants = pdb.prepare("SELECT * FROM tenants WHERE status = 'active' AND deleted_at IS NULL").all();
  let n = 0;
  for (const t of tenants) {
    if (accessOf(t).state === 'locked' || !hasFeature(t, 'recurring') || !tenantExistsOnDisk(t.id)) continue;
    try {
      const results = await runInTenant(t.id, async () => {
        const has = db.prepare('SELECT 1 FROM recurring_invoices WHERE active = 1 AND next_date <= ? LIMIT 1').get(todayLocal());
        const list = has ? await runDueTemplates() : [];
        // amounts in the company's currency (only known inside the company)
        return list.map((r) => ({ ...r, amount: r.issued ? fmtEur(r.total_cents || 0) : '' }));
      });
      for (const r of results) {
        n++;
        const who = r.client?.company || r.client?.contact || '';
        const title = r.issued ? `فاتورة دورية صدرت · ${r.number}` : 'فاتورة دورية ما صدرت · Serienrechnung';
        const body = r.issued
          ? `${who} · ${r.amount}${r.sent ? ' · انبعتت بالإيميل ✓' : ' · ابعتها من صفحة الفاتورة'}`
          : `${r.error || ''}`.slice(0, 200);
        await pushToTenant(t.id, { title, body, url: r.invoiceId ? `/invoices/${r.invoiceId}` : '/recurring', tag: `rec:${r.template}:${r.invoiceId || 'x'}` }, { permission: 'invoices' }).catch(() => 0);
      }
      if (results.length) scheduleRefresh(t.id);
    } catch (e) {
      console.error('[recurring]', t.id, e.message);
    }
    await new Promise((r) => setImmediate(r));
  }
  return n;
}

// ───────────── Routes ─────────────

recurringRouter.get('/recurring', (_req, res) => {
  res.json(db.prepare('SELECT * FROM recurring_invoices ORDER BY active DESC, next_date, id').all().map(present));
});

recurringRouter.get('/recurring/:id', (req, res) => res.json(present(getTemplate(req.params.id))));

recurringRouter.post('/recurring', wrap((req, res) => {
  const t = fromBody(req.body || {}, null);
  const info = db.prepare(`INSERT INTO recurring_invoices (client_id, title, items, intro_text, outro_text, language, tax_treatment, interval, next_date,
      anchor_day, end_date, service_period, auto_send, active)
    VALUES (@client_id, @title, @items, @intro_text, @outro_text, @language, @tax_treatment, @interval, @next_date, @anchor_day, @end_date,
      @service_period, @auto_send, @active)`).run(t);
  const id = Number(info.lastInsertRowid);
  audit(req, 'create', 'recurring', id);
  res.json(present(getTemplate(id)));
}));

/** An issued invoice becomes the model of a recurring one (next date: one period after it). */
recurringRouter.post('/recurring/from-invoice/:id', wrap((req, res) => {
  const row = db.prepare("SELECT * FROM invoices WHERE id = ? AND kind = 'invoice'").get(Number(req.params.id));
  if (!row) throw new HttpError(404, 'الفاتورة مو موجودة');
  const inv = parseInvoice(row);
  const interval = INTERVALS[req.body?.interval] ? req.body.interval : 'monthly';
  let next = addMonths(inv.issue_date, INTERVALS[interval]);
  if (next < todayLocal()) next = todayLocal();
  const t = fromBody({
    client_id: inv.client_id, items: inv.items, title: inv.title, intro_text: inv.intro_text, outro_text: inv.outro_text,
    language: inv.language, tax_treatment: inv.tax_treatment, interval, next_date: req.body?.next_date || next,
    service_period: !!(inv.service_from && inv.service_to),
  }, null);
  const info = db.prepare(`INSERT INTO recurring_invoices (client_id, title, items, intro_text, outro_text, language, tax_treatment, interval, next_date,
      anchor_day, end_date, service_period, auto_send, active)
    VALUES (@client_id, @title, @items, @intro_text, @outro_text, @language, @tax_treatment, @interval, @next_date, @anchor_day, @end_date,
      @service_period, @auto_send, @active)`).run(t);
  const id = Number(info.lastInsertRowid);
  audit(req, 'create', 'recurring', id, { from: inv.id });
  res.json(present(getTemplate(id)));
}));

recurringRouter.put('/recurring/:id', wrap((req, res) => {
  const old = getTemplate(req.params.id);
  const t = fromBody(req.body || {}, old);
  db.prepare(`UPDATE recurring_invoices SET client_id=@client_id, title=@title, items=@items, intro_text=@intro_text, outro_text=@outro_text,
      language=@language, tax_treatment=@tax_treatment, interval=@interval, next_date=@next_date, anchor_day=@anchor_day, end_date=@end_date,
      service_period=@service_period, auto_send=@auto_send, active=@active, last_error='', updated_at=datetime('now') WHERE id=@id`).run({ ...t, id: old.id });
  audit(req, 'update', 'recurring', old.id);
  res.json(present(getTemplate(old.id)));
}));

recurringRouter.delete('/recurring/:id', wrap((req, res) => {
  const t = getTemplate(req.params.id);
  db.prepare('DELETE FROM recurring_invoices WHERE id = ?').run(t.id);
  audit(req, 'delete', 'recurring', t.id);
  res.json({ ok: true });
}));

/** Issue the next one now (instead of waiting for its date); the date moves on as usual. */
recurringRouter.post('/recurring/:id/run', wrap(async (req, res) => {
  const t = getTemplate(req.params.id);
  if (!t.active) throw new HttpError(400, 'الفاتورة الدورية موقّفة');
  const r = await runTemplate(t.id, req);
  scheduleRefresh(req.tenant.id);
  res.json({ ...r, template: present(getTemplate(t.id)) });
}));
