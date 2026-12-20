import dns from 'node:dns/promises';
import { Router } from 'express';
import multer from 'multer';
import { db, tx } from './db.js';
import { getSettings } from './settings.js';
import {
  MailError, publicMailSettings, saveMailSettings, testMailbox, listFolders, listMessages, readMessage, readAttachment,
  originalFor, setFlags, moveToTrash, sendMail, inboxUnread, mailConfigured,
} from './mail.js';
import {
  parseAddressList, replySubject, forwardSubject, quoteText, forwardText, safeFilename, inlineSafe, fillTemplate, greeting,
  providerFor, knownMailDomain, validEmail, MAIL_PROVIDERS,
} from './mail-rules.js';
import { isInvoiceLang } from './countries.js';
import { textFor } from './pdf/invoice-i18n.js';
import { getInvoicePdf, invoicePdfName, parseInvoice } from './invoices.js';
import { storeBufferFile, getEntry } from './routes.js';
import { ENTRY_FOLDERS } from './db.js';
import { HttpError, wrap, str, audit, fmtEur, fmtDate, todayLocal, assertDate, toCents, companyZone } from './util.js';
import { can, assertFolder } from './permissions.js';
import { readEInvoiceFile, importEInvoice } from './einvoice-import.js';

export const mailRouter = Router();

const MESSAGES = {
  notConfigured: 'الإيميل مو مربوط لسا. اربطه من الإعدادات ← الإيميل',
  auth: 'الإيميل أو كلمة السر غلط. Gmail و Yahoo و iCloud بدهم «كلمة سر للتطبيقات» مش كلمة السر العادية',
  reconnect: 'انتهى ربط الإيميل مع مايكروسوفت. اربطه من جديد من الإعدادات ← الإيميل',
  network: 'ما قدرت اتصل بخادم الإيميل. جرّب بعد شوي',
  notFound: 'الرسالة مو موجودة (يمكن انحذفت أو انتقلت)',
  tooLarge: 'الرسالة كبيرة كتير',
  invalid: 'عنوان الإيميل مو صحيح',
  send: 'ما انبعت الإيميل. جرّب مرة تانية',
};

function mailError(e) {
  if (e instanceof MailError) return new HttpError(e.code === 'notFound' ? 404 : e.code === 'notConfigured' ? 409 : 502, MESSAGES[e.code] || MESSAGES.network);
  return e;
}
const mw = (fn) => wrap(async (req, res, next) => {
  try {
    await fn(req, res, next);
  } catch (e) {
    throw mailError(e);
  }
});

const folderOf = (q) => {
  const f = str(q, 300);
  if (!f) throw new HttpError(400, 'مجلد غير صحيح');
  return f;
};
const uidOf = (q) => {
  const n = Number(q);
  if (!Number.isInteger(n) || n < 1) throw new HttpError(400, 'رسالة غير صحيحة');
  return n;
};

// ───────────── Settings ─────────────
mailRouter.get('/mail/settings', (_req, res) => res.json(publicMailSettings()));

/** The providers to pick from in the app (fixed servers), in the order shown; anything else is found from the address. */
const PICKABLE = ['gmail', 'hostinger', 'microsoft', 'icloud', 'yahoo', 'gmx', 'webde', 'tonline', 'ionos', 'strato'];
mailRouter.get('/mail/providers', (_req, res) => {
  res.json(PICKABLE.map((id) => MAIL_PROVIDERS.find((p) => p.id === id)).filter(Boolean).map((p) => ({
    id: p.id, name: p.name, login: p.login, help: p.help || '', domains: p.domains,
    imapHost: p.imapHost, imapPort: p.imapPort, smtpHost: p.smtpHost, smtpPort: p.smtpPort,
  })));
});

/** Which provider is behind an address, and its IMAP/SMTP servers (Gmail, GMX, IONOS, a company domain at Google…). */
mailRouter.get('/mail/detect', mw(async (req, res) => {
  const email = str(req.query.email, 254).toLowerCase();
  if (!validEmail(email)) throw new HttpError(400, 'عنوان الإيميل مو صحيح');
  const domain = email.split('@')[1];
  let mx = [];
  if (!knownMailDomain(domain)) {
    mx = await Promise.race([
      dns.resolveMx(domain).then((r) => r.sort((a, b) => a.priority - b.priority).map((x) => x.exchange)).catch(() => []),
      new Promise((resolve) => { setTimeout(() => resolve([]), 3000).unref(); }),
    ]);
  }
  const found = providerFor(email, mx);
  if (!found) throw new HttpError(400, 'عنوان الإيميل مو صحيح');
  res.json(found);
}));

mailRouter.put('/mail/settings', mw(async (req, res) => {
  const b = req.body || {};
  const r = saveMailSettings({
    disconnect: !!b.disconnect, user: b.user, password: b.password, imapHost: b.imapHost, imapPort: Number(b.imapPort),
    smtpHost: b.smtpHost, smtpPort: Number(b.smtpPort), fromName: b.fromName, signature: b.signature,
  });
  if (r.problem) {
    const msg = { user: 'عنوان الإيميل مو صحيح', imapHost: 'خادم IMAP مو صحيح', smtpHost: 'خادم SMTP مو صحيح', port: 'رقم المنفذ مو صحيح', password: 'اكتب كلمة السر' }[r.problem];
    throw new HttpError(400, msg);
  }
  audit(req, b.disconnect ? 'mail_disconnect' : 'mail_settings', 'settings', null, { user: b.user, passwordChanged: !!r.passwordChanged });
  if (b.disconnect) return res.json({ ok: true, ...publicMailSettings() });
  const test = await testMailbox();
  res.json({ ok: true, test, ...publicMailSettings() });
}));

mailRouter.post('/mail/test', mw(async (_req, res) => res.json(await testMailbox())));

mailRouter.post('/mail/test-send', mw(async (req, res) => {
  const s = publicMailSettings();
  const company = getSettings().company;
  const r = await sendMail({
    to: [s.user], cc: [], subject: `Test – ${company.name}`,
    text: 'Diese Test-E-Mail wurde aus NIVO SMART gesendet. Der Versand funktioniert.\n\nهاد إيميل تجربة من برنامج المحاسبة. الإرسال شغال.',
    attachments: [],
  });
  audit(req, 'mail_test_send', 'mail', null, { to: s.user, savedToSent: r.savedToSent });
  res.json({ ok: true, ...r });
}));

// ───────────── Mailbox ─────────────
mailRouter.get('/mail/unread', wrap(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  // team members without the mailbox: no number (the menu asks on every page)
  res.json({ count: can(req, 'mail') ? await inboxUnread() : null });
}));

mailRouter.get('/mail/folders', mw(async (_req, res) => res.json(await listFolders())));

mailRouter.get('/mail/messages', mw(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json(await listMessages(folderOf(req.query.folder || 'INBOX'), { page: Number(req.query.page) || 1, q: req.query.q }));
}));

mailRouter.get('/mail/message', mw(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json(await readMessage(folderOf(req.query.folder), uidOf(req.query.uid)));
}));

mailRouter.get('/mail/attachment', mw(async (req, res) => {
  const a = await readAttachment(folderOf(req.query.folder), uidOf(req.query.uid), Number(req.query.index) || 0);
  const name = safeFilename(a.filename);
  const inline = req.query.view === '1' && inlineSafe(a.contentType);
  res.setHeader('Content-Type', inline ? a.contentType : 'application/octet-stream');
  res.setHeader('Content-Disposition', `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(name)}`);
  res.setHeader('Content-Security-Policy', 'sandbox; default-src none');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'private, no-store');
  res.send(a.content);
}));

mailRouter.post('/mail/flags', mw(async (req, res) => {
  await setFlags(folderOf(req.body.folder), uidOf(req.body.uid), { seen: req.body.seen === undefined ? undefined : !!req.body.seen });
  res.json({ ok: true });
}));

mailRouter.post('/mail/trash', mw(async (req, res) => {
  const r = await moveToTrash(folderOf(req.body.folder), uidOf(req.body.uid));
  audit(req, 'mail_trash', 'mail', null, `${req.body.folder}#${req.body.uid}`);
  res.json(r);
}));

/** Prefill for reply / reply all / forward (computed on the server from the original message). */
mailRouter.get('/mail/draft', mw(async (req, res) => {
  const mode = ['reply', 'replyAll', 'forward'].includes(req.query.mode) ? req.query.mode : 'reply';
  const folder = folderOf(req.query.folder);
  const uid = uidOf(req.query.uid);
  const o = await originalFor(folder, uid, { withAttachments: mode === 'forward' });
  const me = publicMailSettings().user;
  const fmtAddr = (list) => list.map((a) => (a.name ? `${a.name} <${a.address}>` : a.address)).join(', ');
  const date = o.date ? new Intl.DateTimeFormat('de-DE', { timeZone: companyZone(), dateStyle: 'medium', timeStyle: 'short' }).format(new Date(o.date)) : '';
  if (mode === 'forward') {
    return res.json({
      to: '', cc: '', subject: forwardSubject(o.subject),
      text: forwardText({ from: fmtAddr(o.from), to: fmtAddr(o.to), date, subject: o.subject, text: o.text }),
      attachments: o.attachments.map((a, index) => ({ index, filename: a.filename, size: a.content.length })),
    });
  }
  const replyTo = o.replyTo.length ? o.replyTo : o.from;
  const to = replyTo.map((a) => a.address).filter((a) => a && a !== me);
  const cc = mode === 'replyAll' ? [...o.to, ...o.cc].map((a) => a.address).filter((a) => a && a !== me && !to.includes(a)) : [];
  res.json({ to: to.join(', '), cc: [...new Set(cc)].join(', '), subject: replySubject(o.subject), text: quoteText(o.text, fmtAddr(o.from), date), attachments: [] });
}));

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 20 * 1024 * 1024, files: 10 } });

mailRouter.post('/mail/send', upload.array('files', 10), mw(async (req, res) => {
  const b = req.body || {};
  const to = parseAddressList(b.to);
  const cc = parseAddressList(b.cc || '');
  if (!to.ok.length || to.bad.length || cc.bad.length) throw new HttpError(400, `عنوان الإيميل مو صحيح: ${[...to.bad, ...cc.bad].join(', ') || '—'}`);
  const subject = str(b.subject, 250);
  if (!subject) throw new HttpError(400, 'اكتب موضوع الإيميل');
  const text = String(b.text ?? '').replace(/\r\n?/g, '\n').slice(0, 200_000);
  const attachments = (req.files || []).map((f) => ({ filename: safeFilename(f.originalname), content: f.buffer, contentType: f.mimetype }));
  let inReplyTo;
  let references;
  let answered;
  if (b.replyFolder && b.replyUid) {
    const o = await originalFor(folderOf(b.replyFolder), uidOf(b.replyUid));
    inReplyTo = o.messageId || undefined;
    references = o.references;
    answered = { folder: b.replyFolder, uid: Number(b.replyUid) };
  }
  if (b.forwardFolder && b.forwardUid) {
    const keep = String(b.forwardKeep || '').split(',').map(Number).filter((n) => Number.isInteger(n) && n >= 0);
    const o = await originalFor(folderOf(b.forwardFolder), uidOf(b.forwardUid), { withAttachments: true });
    for (const i of keep) if (o.attachments[i]) attachments.push({ ...o.attachments[i], filename: safeFilename(o.attachments[i].filename) });
  }
  const total = attachments.reduce((s, a) => s + a.content.length, 0);
  if (total > 20 * 1024 * 1024) throw new HttpError(413, 'المرفقات كبيرة كتير (الحد ٢٠ ميغا)');
  // a text that already ends with its own signature (an answer the AI wrote in the company's name) is sent as it is
  const r = await sendMail({ to: to.ok, cc: cc.ok, subject, text, attachments, inReplyTo, references, answered, ...(b.noSignature === '1' ? { signature: false } : {}) });
  audit(req, 'mail_send', 'mail', null, { to: to.ok, cc: cc.ok, subject: subject.slice(0, 120), attachments: attachments.map((a) => a.filename), savedToSent: r.savedToSent });
  res.json({ ok: true, ...r });
}));

/** Saves an e-mail attachment (invoice/receipt PDF or photo) as a new entry of the month. */
mailRouter.post('/mail/attachment-to-entry', mw(async (req, res) => {
  const b = req.body || {};
  const folder = ENTRY_FOLDERS.includes(b.entryFolder) ? b.entryFolder : 'purchase';
  assertFolder(req, folder);
  const date = b.date ? assertDate(b.date) : todayLocal();
  const a = await readAttachment(folderOf(b.folder), uidOf(b.uid), Number(b.index) || 0);
  // An e-invoice in the mail (XRechnung XML or a ZUGFeRD PDF): supplier, number, amounts and VAT come from its data;
  // what the person typed in the form wins.
  const einvoice = await readEInvoiceFile(a.content).catch(() => null);
  if (einvoice) {
    const r = await importEInvoice(a.content, safeFilename(a.filename, 'rechnung'), {
      folder, read: einvoice,
      fields: { vendor: str(b.vendor, 150), description: str(b.description, 500), amount_cents: b.amount ? Math.abs(toCents(b.amount)) : undefined, date: b.date ? date : undefined, notes: str(b.notes, 2000) },
    });
    audit(req, 'create', 'entry', r.entry.id, { from: 'mail', folder, file: a.filename, einvoice: r.einvoice.number });
    return res.json({ entry: r.entry, einvoice: true });
  }
  const id = tx(() => Number(db.prepare(`INSERT INTO entries (folder, date, vendor, description, amount_cents, payment_method, notes, loan_kind)
    VALUES (?, ?, ?, ?, ?, 'bank', ?, ?)`).run(folder, date, str(b.vendor, 150), str(b.description, 500), Math.abs(toCents(b.amount || 0)), str(b.notes, 2000),
    folder === 'loan' ? 'received' : null).lastInsertRowid));
  try {
    await storeBufferFile(id, a.content, safeFilename(a.filename, 'beleg'));
  } catch (e) {
    db.prepare('DELETE FROM entries WHERE id = ?').run(id);
    throw e;
  }
  audit(req, 'create', 'entry', id, { from: 'mail', folder, file: a.filename });
  res.json({ entry: getEntry(id) });
}));

// ───────────── Invoices by e-mail ─────────────
export function invoiceMailDefaults(inv) {
  const settings = getSettings();
  const kind = ['quote', 'storno', 'order', 'delivery'].includes(inv.kind) ? inv.kind : 'invoice';
  const tpl = settings.email || {};
  let related = '';
  if (inv.related_id) related = db.prepare('SELECT number FROM invoices WHERE id = ?').get(inv.related_id)?.number || '';
  const l = isInvoiceLang(inv.language) ? inv.language : 'de';
  const vars = {
    greeting: greeting(l, inv.client?.contact),
    number: inv.number || '',
    date: fmtDate(inv.issue_date, l),
    total: fmtEur(Math.abs(inv.total_cents), l),
    due: fmtDate(inv.due_date, l),
    valid: fmtDate(inv.due_date, l),
    client: inv.client?.company || inv.client?.contact || '',
    company: settings.company.name,
    sender: publicMailSettings().fromName || settings.company.name,
    related,
  };
  return {
    to: inv.client?.email || '',
    subject: fillTemplate(textFor(tpl, `${kind}Subject`, l), vars),
    text: fillTemplate(textFor(tpl, `${kind}Body`, l), vars),
    attachment: invoicePdfName(inv),
    configured: mailConfigured(),
  };
}

mailRouter.get('/invoices/:id/email', wrap((req, res) => {
  const row = db.prepare('SELECT * FROM invoices WHERE id = ?').get(Number(req.params.id));
  if (!row) throw new HttpError(404, 'الفاتورة مو موجودة');
  const inv = parseInvoice(row);
  const history = db.prepare('SELECT to_addr, cc_addr, subject, sent_at, saved_to_sent, user_name FROM invoice_emails WHERE invoice_id = ? ORDER BY id DESC').all(inv.id);
  res.json({ ...invoiceMailDefaults(inv), history });
}));

mailRouter.post('/invoices/:id/email', mw(async (req, res) => {
  const row = db.prepare('SELECT * FROM invoices WHERE id = ?').get(Number(req.params.id));
  if (!row) throw new HttpError(404, 'الفاتورة مو موجودة');
  if (row.status === 'draft' || !row.number) throw new HttpError(400, 'لازم تصدر الفاتورة أول، بعدين بتنبعت');
  const inv = parseInvoice(row);
  const b = req.body || {};
  const to = parseAddressList(b.to);
  const cc = parseAddressList(b.cc || '');
  if (!to.ok.length || to.bad.length || cc.bad.length) throw new HttpError(400, `عنوان الإيميل مو صحيح: ${[...to.bad, ...cc.bad].join(', ') || '—'}`);
  const subject = str(b.subject, 250);
  if (!subject) throw new HttpError(400, 'اكتب موضوع الإيميل');
  const text = String(b.text ?? '').replace(/\r\n?/g, '\n').slice(0, 50_000);
  if (!text.trim()) throw new HttpError(400, 'اكتب نص الإيميل');
  const pdf = await getInvoicePdf(inv);
  const r = await sendMail({ to: to.ok, cc: cc.ok, subject, text, attachments: [{ filename: invoicePdfName(inv), content: pdf, contentType: 'application/pdf' }] });
  db.prepare('INSERT INTO invoice_emails (invoice_id, to_addr, cc_addr, subject, message_id, saved_to_sent, user_name) VALUES (?,?,?,?,?,?,?)')
    .run(inv.id, to.ok.join(', '), cc.ok.join(', '), subject, r.messageId, r.savedToSent ? 1 : 0, req.user?.name ?? null);
  audit(req, 'email', inv.kind, inv.id, { to: to.ok, cc: cc.ok, savedToSent: r.savedToSent });
  res.json({ ok: true, ...r });
}));
