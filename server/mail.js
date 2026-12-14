// The company's mailbox inside the app: read via IMAP (everything stays on the mail server — webmail and app show the same),
// send via SMTP and store a copy in "Sent". "Delete" moves to the mailbox trash, never deletes for good.
import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import net from 'node:net';
import { ImapFlow } from 'imapflow';
import { simpleParser } from 'mailparser';
import nodemailer from 'nodemailer';
import MailComposer from 'nodemailer/lib/mail-composer';
import sanitizeHtml from 'sanitize-html';
import { db, currentTenantId } from './db.js';
import { encrypt, decrypt } from './secret.js';
import { getSettings } from './settings.js';
import { microsoftAccessToken, forgetMicrosoftToken } from './mail-oauth.js';
import {
  folderRole, ROLE_ORDER, pageRange, parseMailSettings, mailboxReady, validEmail, validHost, validPort, withSignature,
} from './mail-rules.js';

export class MailError extends Error {
  /** code: notConfigured | auth | reconnect | network | notFound | tooLarge | invalid | send */
  constructor(code, message = code) {
    super(message);
    this.code = code;
  }
}

const MAX_MESSAGE_BYTES = 40 * 1024 * 1024;

export function loadMailSettings() {
  const row = db.prepare("SELECT value FROM settings WHERE key = 'mail'").get();
  let raw = {};
  try { raw = row ? JSON.parse(row.value) : {}; } catch { raw = {}; }
  const s = parseMailSettings(raw);
  if (!s.user) s.user = String(getSettings().company.email || '').trim().toLowerCase();
  return s;
}

// ───────────── Which mail servers may be reached ─────────────
// Every customer types in their own IMAP/SMTP server. The server must be a public one on a mail port: never an
// address inside our own network. The name is resolved once and the connection goes to exactly that address
// (with the name for TLS), so a DNS answer cannot change between the check and the connection.
const IMAP_PORTS = [993, 143];
const SMTP_PORTS = [465, 587, 25, 2525];
function privateIp(ip) {
  const v = ip.replace(/^::ffff:/i, '');
  if (net.isIPv4(v)) {
    const [a, b] = v.split('.').map(Number);
    return a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254)
      || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 198 && (b === 18 || b === 19)) || a >= 224;
  }
  const l = v.toLowerCase();
  return l === '::1' || l === '::' || l.startsWith('fc') || l.startsWith('fd') || l.startsWith('fe8') || l.startsWith('fe9')
    || l.startsWith('fea') || l.startsWith('feb') || l.startsWith('ff');
}
export async function resolveMailServer(host, port, kind) {
  // Tests and local development talk to a mail server on this machine
  if (process.env.MAIL_ALLOW_PRIVATE === '1') return { address: host, servername: host };
  const ports = kind === 'imap' ? IMAP_PORTS : SMTP_PORTS;
  if (!ports.includes(Number(port))) throw new MailError('network', `port ${port} not allowed`);
  let list;
  try {
    list = await dns.lookup(host, { all: true });
  } catch {
    throw new MailError('network', 'host not found');
  }
  const ok = list.find((a) => !privateIp(a.address));
  if (!ok || list.some((a) => privateIp(a.address))) throw new MailError('network', 'host not allowed');
  return { address: ok.address, servername: host };
}

function active() {
  const s = loadMailSettings();
  if (!mailboxReady(s)) throw new MailError('notConfigured');
  if (s.oauth === 'microsoft') return { ...s, password: '' };
  try {
    return { ...s, password: decrypt(s.password) };
  } catch {
    throw new MailError('notConfigured');
  }
}

/** How to log in: the mailbox password, or for a Microsoft mailbox a fresh access token (XOAUTH2). */
async function loginOf(s) {
  if (s.oauth !== 'microsoft') return { imap: { user: s.user, pass: s.password }, smtp: { user: s.user, pass: s.password } };
  let token;
  try {
    token = await microsoftAccessToken(currentTenantId(), s);
  } catch (e) {
    // the owner took the permission back, changed the password at Microsoft, or 90 days without use: sign in again
    if (e?.oauth) throw new MailError('reconnect', String(e.oauth));
    throw new MailError('network', String(e?.message || 'token'));
  }
  return { imap: { user: s.user, accessToken: token }, smtp: { type: 'OAuth2', user: s.user, accessToken: token } };
}

export const mailConfigured = () => {
  try { return mailboxReady(loadMailSettings()); } catch { return false; }
};

/** What the settings page may see (never the password). */
export function publicMailSettings() {
  const s = loadMailSettings();
  return {
    configured: mailboxReady(s),
    user: s.user, imapHost: s.imapHost, imapPort: s.imapPort, smtpHost: s.smtpHost, smtpPort: s.smtpPort,
    fromName: s.fromName, signature: s.signature, hasPassword: Boolean(s.password), oauth: s.oauth || null,
  };
}

/** Save; empty password keeps the old one (same address); disconnect removes the access (mailbox itself stays). */
export function saveMailSettings(input) {
  const before = loadMailSettings();
  if (input.disconnect) {
    const next = { fromName: before.fromName, signature: before.signature };
    db.prepare("INSERT INTO settings (key, value) VALUES ('mail', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(JSON.stringify(next));
    forgetUnread();
    forgetMicrosoftToken(currentTenantId());
    return { ok: true };
  }
  const imapHost = String(input.imapHost || '').trim().toLowerCase();
  const smtpHost = String(input.smtpHost || '').trim().toLowerCase();
  const imapPort = Number(input.imapPort);
  const smtpPort = Number(input.smtpPort);
  const user = String(input.user || '').trim().toLowerCase();
  if (!validEmail(user)) return { problem: 'user' };
  if (!validHost(imapHost)) return { problem: 'imapHost' };
  if (!validHost(smtpHost)) return { problem: 'smtpHost' };
  if (!validPort(imapPort) || !validPort(smtpPort)) return { problem: 'port' };
  const typed = String(input.password || '');
  // a mailbox connected through Microsoft's sign-in keeps that access when only name or signature change
  const keepOauth = !typed && before.oauth === 'microsoft' && before.user === user && before.refresh;
  const password = typed ? encrypt(typed.slice(0, 300)) : before.user === user ? before.password : '';
  if (!password && !keepOauth) return { problem: 'password' };
  if (!keepOauth) forgetMicrosoftToken(currentTenantId());
  const next = {
    imapHost, imapPort, smtpHost, smtpPort, user, password,
    ...(keepOauth ? { oauth: 'microsoft', refresh: before.refresh, imapHost: before.imapHost, imapPort: before.imapPort, smtpHost: before.smtpHost, smtpPort: before.smtpPort } : {}),
    fromName: String(input.fromName ?? before.fromName ?? '').trim().slice(0, 80),
    signature: String(input.signature ?? before.signature ?? '').replace(/\r\n?/g, '\n').slice(0, 2000),
  };
  db.prepare("INSERT INTO settings (key, value) VALUES ('mail', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(JSON.stringify(next));
  forgetUnread();
  return { ok: true, passwordChanged: Boolean(typed) };
}

function classify(e) {
  if (e instanceof MailError) return e;
  const msg = `${e?.message ?? ''} ${e?.responseText ?? ''}`.trim();
  if (e?.authenticationFailed || e?.code === 'EAUTH' || e?.responseCode === 535 || /auth|login failed|credentials|password/i.test(msg)) {
    return new MailError('auth', msg.slice(0, 200));
  }
  return new MailError('network', msg.slice(0, 200) || 'error');
}

/** One IMAP connection per operation (simple and robust; most providers need ~0.5–1 s to log in). */
async function withImap(fn, settings) {
  const s = settings ?? active();
  const target = await resolveMailServer(s.imapHost, s.imapPort, 'imap');
  const login = await loginOf(s);
  const c = new ImapFlow({
    host: target.address, servername: target.servername, port: s.imapPort, secure: s.imapPort === 993, auth: login.imap,
    tls: { servername: target.servername },
    logger: false, disableAutoIdle: true, socketTimeout: 60_000, greetingTimeout: 15_000, connectionTimeout: 15_000,
    clientInfo: { name: 'NIVO SMART', version: '2' },
  });
  c.on('error', () => { /* the running call reports the error itself */ });
  try { await c.connect(); } catch (e) { throw classify(e); }
  try {
    return await fn(c);
  } catch (e) {
    throw classify(e);
  } finally {
    try { await c.logout(); } catch { c.close(); }
  }
}

// ───────────── Folders ─────────────
async function folders(c) {
  const list = await c.list({ statusQuery: { messages: true, unseen: true } });
  return list
    .filter((f) => !f.flags.has('\\Noselect') && !f.flags.has('\\NonExistent'))
    .map((f) => ({ path: f.path, name: f.name, role: folderRole(f.path, f.specialUse), unseen: f.status?.unseen ?? 0, total: f.status?.messages ?? 0 }))
    .sort((a, b) => ROLE_ORDER[a.role] - ROLE_ORDER[b.role] || a.path.localeCompare(b.path));
}

export const listFolders = () => withImap((c) => folders(c));

// ───────────── List ─────────────
const addr = (list) => (list ?? [])
  .map((a) => ({ name: String(a.name ?? '').trim(), address: String(a.address ?? '').trim().toLowerCase() }))
  .filter((a) => a.name || a.address);

function hasAttachment(n) {
  if (!n) return false;
  if (n.childNodes?.length) return n.childNodes.some(hasAttachment);
  if (n.disposition === 'attachment') return true;
  const named = Boolean(n.dispositionParameters?.filename || n.parameters?.name);
  return named && !/^text\/(plain|html)$/i.test(n.type) && n.disposition !== 'inline';
}

function toItem(m) {
  const flags = m.flags ?? new Set();
  const d = m.envelope?.date ?? m.internalDate;
  return {
    uid: m.uid, seen: flags.has('\\Seen'), flagged: flags.has('\\Flagged'), answered: flags.has('\\Answered'),
    from: addr(m.envelope?.from), to: addr(m.envelope?.to), subject: String(m.envelope?.subject ?? '').trim(),
    date: d ? new Date(d).toISOString() : '', size: m.size ?? 0, attachment: hasAttachment(m.bodyStructure),
  };
}

export async function listMessages(p, o = {}) {
  const size = o.size ?? 40;
  const page = Math.max(1, Number(o.page) || 1);
  const q = String(o.q ?? '').trim().slice(0, 100);
  return withImap(async (c) => {
    const all = await folders(c);
    const folder = all.find((f) => f.path === p);
    if (!folder) throw new MailError('notFound');
    const lock = await c.getMailboxLock(p, { readOnly: true });
    try {
      const query = { uid: true, envelope: true, flags: true, bodyStructure: true, size: true, internalDate: true };
      let items = [];
      let total = 0;
      if (q) {
        const found = (await c.search({ or: [{ subject: q }, { from: q }, { to: q }, { body: q }] }, { uid: true })) || [];
        const uids = [...found].sort((a, b) => b - a);
        total = uids.length;
        const slice = uids.slice((page - 1) * size, page * size);
        if (slice.length) for await (const m of c.fetch(slice.join(','), query, { uid: true })) items.push(toItem(m));
        items.sort((a, b) => b.uid - a.uid);
      } else {
        const exists = c.mailbox ? c.mailbox.exists : 0;
        total = exists;
        const r = pageRange(exists, page, size);
        if (r) for await (const m of c.fetch(`${r.from}:${r.to}`, query)) items.push(toItem(m));
        items = items.sort((a, b) => (b.date || '').localeCompare(a.date || '') || b.uid - a.uid);
      }
      return { folders: all, folder, items, total, page, pages: Math.max(1, Math.ceil(total / size)) };
    } finally {
      lock.release();
    }
  });
}

// ───────────── Message ─────────────
const parsedAddr = (a) => (Array.isArray(a) ? a : a ? [a] : []).flatMap((x) => addr(x.value.map((v) => ({ name: v.name, address: v.address }))));

/** HTML of received mails: formatting only, no scripts/forms; images only when embedded (cid/data) — tracking pixels blocked. */
export function sanitizeEmailHtml(html, cid) {
  let blocked = 0;
  const out = sanitizeHtml(html, {
    allowedTags: [
      ...sanitizeHtml.defaults.allowedTags, 'img', 'style', 'font', 'center', 'span', 'div', 'u', 's', 'small', 'big', 'sub', 'sup',
      'table', 'thead', 'tbody', 'tfoot', 'tr', 'td', 'th', 'colgroup', 'col', 'caption', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'hr', 'br',
    ],
    allowVulnerableTags: true, // <style>: safe inside a sandboxed iframe without scripts and with our CSP
    allowedAttributes: {
      '*': ['style', 'align', 'valign', 'width', 'height', 'bgcolor', 'color', 'border', 'cellpadding', 'cellspacing', 'dir', 'lang', 'title', 'colspan', 'rowspan', 'face', 'size', 'class'],
      a: ['href', 'name', 'target', 'rel'],
      img: ['src', 'alt', 'width', 'height', 'style'],
    },
    allowedSchemes: ['http', 'https', 'mailto', 'tel'],
    allowedSchemesByTag: { img: ['data'] },
    allowProtocolRelative: false,
    transformTags: {
      a: (_tag, attribs) => ({ tagName: 'a', attribs: { ...attribs, target: '_blank', rel: 'noopener noreferrer nofollow' } }),
      img: (_tag, attribs) => {
        const src = String(attribs.src ?? '').trim();
        if (/^cid:/i.test(src)) {
          const d = cid.get(src.slice(4).replace(/^<|>$/g, '').toLowerCase());
          if (d) return { tagName: 'img', attribs: { ...attribs, src: d } };
        } else if (/^data:image\/(png|jpe?g|gif|webp);/i.test(src)) {
          return { tagName: 'img', attribs };
        }
        blocked++;
        return { tagName: 'span', attribs: {}, text: attribs.alt ? `[${String(attribs.alt).slice(0, 80)}]` : '' };
      },
    },
  });
  return { html: out, blocked };
}

export function htmlToPlain(html) {
  const marked = String(html).replace(/<(br|\/p|\/div|\/tr|\/h[1-6]|\/li|\/table|\/blockquote)\b[^>]*>/gi, '\n');
  const text = sanitizeHtml(marked, { allowedTags: [], allowedAttributes: {}, nonTextTags: ['style', 'script', 'textarea', 'option', 'noscript', 'head', 'title'] });
  return text
    .replace(/&nbsp;| /g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&#x27;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n))).replace(/&amp;/g, '&')
    .replace(/[ \t]+\n/g, '\n').replace(/\n[ \t]+/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

async function parseMessage(c, uid) {
  const meta = await c.fetchOne(String(uid), { uid: true, flags: true, size: true }, { uid: true });
  if (!meta) throw new MailError('notFound');
  if ((meta.size ?? 0) > MAX_MESSAGE_BYTES) throw new MailError('tooLarge');
  const dl = await c.download(String(uid), undefined, { uid: true });
  if (!dl?.content) throw new MailError('notFound');
  const parsed = await simpleParser(dl.content, { skipImageLinks: true, skipTextLinks: true });
  return { meta, parsed };
}

/** Read a message (opening marks it read, like in webmail). */
export async function readMessage(p, uid, { markSeen = true } = {}) {
  return withImap(async (c) => {
    const lock = await c.getMailboxLock(p);
    try {
      const { meta, parsed } = await parseMessage(c, uid);
      if (markSeen && !meta.flags?.has('\\Seen')) await c.messageFlagsAdd(String(uid), ['\\Seen'], { uid: true });
      const atts = parsed.attachments ?? [];
      const cid = new Map();
      for (const a of atts) {
        if (a.cid && /^image\/(png|jpe?g|gif|webp)$/i.test(a.contentType) && a.size <= 2 * 1024 * 1024) {
          cid.set(a.cid.replace(/^<|>$/g, '').toLowerCase(), `data:${a.contentType};base64,${a.content.toString('base64')}`);
        }
      }
      const rawHtml = typeof parsed.html === 'string' ? parsed.html : '';
      const clean = rawHtml ? sanitizeEmailHtml(rawHtml, cid) : null;
      const usedCids = new Set([...rawHtml.matchAll(/cid:([^"'\s)>]+)/gi)].map((m) => m[1].toLowerCase()));
      forgetUnread();
      return {
        folder: p, uid, subject: String(parsed.subject ?? '').trim(), from: parsedAddr(parsed.from), to: parsedAddr(parsed.to), cc: parsedAddr(parsed.cc),
        replyTo: parsedAddr(parsed.replyTo), date: parsed.date ? parsed.date.toISOString() : '', messageId: parsed.messageId ?? '',
        references: (Array.isArray(parsed.references) ? parsed.references : parsed.references ? [parsed.references] : []).slice(-20),
        text: (String(parsed.text ?? '').trim() ? parsed.text : rawHtml ? htmlToPlain(rawHtml) : '').slice(0, 500_000),
        html: clean ? clean.html : null, blockedImages: clean?.blocked ?? 0,
        attachments: atts
          .map((a, index) => ({ index, filename: a.filename ?? '', contentType: a.contentType, size: a.size, cid: a.cid ? a.cid.replace(/^<|>$/g, '').toLowerCase() : '' }))
          .filter((a) => !(a.cid && usedCids.has(a.cid)))
          .map(({ cid: _c, ...a }) => a),
        seen: true, flagged: Boolean(meta.flags?.has('\\Flagged')), answered: Boolean(meta.flags?.has('\\Answered')),
      };
    } finally {
      lock.release();
    }
  });
}

export async function readAttachment(p, uid, index) {
  return withImap(async (c) => {
    const lock = await c.getMailboxLock(p, { readOnly: true });
    try {
      const { parsed } = await parseMessage(c, uid);
      const a = parsed.attachments?.[index];
      if (!a) throw new MailError('notFound');
      return { filename: a.filename ?? '', contentType: a.contentType || 'application/octet-stream', content: a.content };
    } finally {
      lock.release();
    }
  });
}

/** Original message data for reply / forward (headers + text + attachments for forwarding). */
export async function originalFor(p, uid, { withAttachments = false } = {}) {
  return withImap(async (c) => {
    const lock = await c.getMailboxLock(p, { readOnly: true });
    try {
      const { parsed } = await parseMessage(c, uid);
      const rawHtml = typeof parsed.html === 'string' ? parsed.html : '';
      return {
        subject: String(parsed.subject ?? '').trim(),
        from: parsedAddr(parsed.from), to: parsedAddr(parsed.to), cc: parsedAddr(parsed.cc), replyTo: parsedAddr(parsed.replyTo),
        date: parsed.date ? parsed.date.toISOString() : '', messageId: parsed.messageId ?? '',
        references: (Array.isArray(parsed.references) ? parsed.references : parsed.references ? [parsed.references] : []).slice(-20),
        text: String(parsed.text ?? '').trim() ? parsed.text : rawHtml ? htmlToPlain(rawHtml) : '',
        attachments: withAttachments ? (parsed.attachments ?? []).map((a) => ({ filename: a.filename ?? 'anhang', content: a.content, contentType: a.contentType })) : [],
      };
    } finally {
      lock.release();
    }
  });
}

export async function setFlags(p, uid, f) {
  return withImap(async (c) => {
    const lock = await c.getMailboxLock(p);
    try {
      const add = [];
      const remove = [];
      if (f.seen !== undefined) (f.seen ? add : remove).push('\\Seen');
      if (f.flagged !== undefined) (f.flagged ? add : remove).push('\\Flagged');
      if (add.length) await c.messageFlagsAdd(String(uid), add, { uid: true });
      if (remove.length) await c.messageFlagsRemove(String(uid), remove, { uid: true });
      forgetUnread();
    } finally {
      lock.release();
    }
  });
}

/** "Delete" = move to the trash folder of the mailbox (never for good). */
export async function moveToTrash(p, uid) {
  const r = await withImap(async (c) => {
    const trash = (await folders(c)).find((f) => f.role === 'trash');
    if (!trash) throw new MailError('notFound', 'trash');
    if (trash.path === p) return { moved: false };
    const lock = await c.getMailboxLock(p);
    try {
      const res = await c.messageMove(String(uid), trash.path, { uid: true });
      return { moved: Boolean(res) };
    } finally {
      lock.release();
    }
  });
  forgetUnread();
  return r;
}

// ───────────── Send ─────────────
/**
 * Sends via SMTP, then stores a copy in "Sent" (same Message-ID; no duplicate if the server files it itself).
 * input: { to: string[], cc: string[], bcc?: string[], subject, text, attachments: [{filename, content, contentType}], inReplyTo?, references?, answered? }
 */
export async function sendMail(input) {
  const s = active();
  if (!input.to?.length) throw new MailError('invalid', 'to');
  const company = getSettings().company;
  const domain = s.user.split('@')[1] || 'go-trend.local';
  const messageId = `<${crypto.randomUUID()}@${domain}>`;
  const options = {
    from: { name: s.fromName || company.name || 'NIVO SMART', address: s.user },
    to: input.to, cc: input.cc?.length ? input.cc : undefined, bcc: input.bcc?.length ? input.bcc : undefined,
    subject: input.subject, text: withSignature(input.text, input.signature === false ? '' : s.signature),
    attachments: (input.attachments || []).map((a) => ({ filename: a.filename, content: a.content, contentType: a.contentType })),
    messageId, date: new Date(),
    ...(input.inReplyTo ? { inReplyTo: input.inReplyTo, references: [...(input.references ?? []), input.inReplyTo].slice(-20) } : {}),
  };
  const smtpTarget = await resolveMailServer(s.smtpHost, s.smtpPort, 'smtp');
  const transport = nodemailer.createTransport({
    host: smtpTarget.address, port: s.smtpPort, secure: s.smtpPort === 465, auth: (await loginOf(s)).smtp,
    requireTLS: s.smtpPort !== 465 && process.env.MAIL_ALLOW_PRIVATE !== '1', // 587: STARTTLS before the password
    tls: { servername: smtpTarget.servername }, name: undefined,
    connectionTimeout: 20_000, greetingTimeout: 15_000, socketTimeout: 60_000,
  });
  try {
    await transport.sendMail(options);
  } catch (e) {
    const m = classify(e);
    throw m.code === 'auth' ? m : new MailError('send', m.message);
  }

  let savedToSent = false;
  try {
    const { bcc: _hidden, ...visible } = options; // never store Bcc in the copy
    const raw = await new MailComposer(visible).compile().build();
    savedToSent = await withImap(async (c) => {
      const sent = (await folders(c)).find((f) => f.role === 'sent');
      if (!sent) return false;
      await new Promise((r) => setTimeout(r, 1200));
      const lock = await c.getMailboxLock(sent.path);
      try {
        const found = await c.search({ header: { 'message-id': messageId } }, { uid: true });
        if (found && found.length) return true;
        await c.append(sent.path, raw, ['\\Seen']);
        return true;
      } finally {
        lock.release();
      }
    }, s);
  } catch {
    savedToSent = false;
  }
  if (input.answered) {
    try {
      await withImap(async (c) => {
        const lock = await c.getMailboxLock(input.answered.folder);
        try { await c.messageFlagsAdd(String(input.answered.uid), ['\\Answered'], { uid: true }); } finally { lock.release(); }
      }, s);
    } catch { /* only a marker */ }
  }
  return { messageId, savedToSent };
}

/** Check the access: IMAP login + SMTP login (sends nothing). */
export async function testMailbox() {
  try {
    const s = active();
    const st = await withImap((c) => c.status('INBOX', { messages: true, unseen: true }), s);
    const smtpTarget = await resolveMailServer(s.smtpHost, s.smtpPort, 'smtp');
    const transport = nodemailer.createTransport({
      host: smtpTarget.address, port: s.smtpPort, secure: s.smtpPort === 465, auth: (await loginOf(s)).smtp,
      requireTLS: s.smtpPort !== 465 && process.env.MAIL_ALLOW_PRIVATE !== '1',
      tls: { servername: smtpTarget.servername },
      connectionTimeout: 20_000, greetingTimeout: 15_000,
    });
    try {
      await transport.verify();
    } catch (e) {
      const m = classify(e);
      return { ok: false, code: m.code === 'auth' ? 'smtpAuth' : 'smtp', message: m.message };
    }
    return { ok: true, total: st?.messages ?? 0, unseen: st?.unseen ?? 0 };
  } catch (e) {
    const m = classify(e);
    return { ok: false, code: m.code, message: m.message };
  }
}

// ───────────── Unread count (badge in the menu) ─────────────
// One cache per company: every company has its own mailbox.
const unreadCache = new Map(); // tenant id → { at, value, busy }
function unreadOf() {
  const id = currentTenantId();
  let u = unreadCache.get(id);
  if (!u) {
    if (unreadCache.size > 5000) unreadCache.clear();
    u = { at: 0, value: null, busy: null };
    unreadCache.set(id, u);
  }
  return u;
}
function forgetUnread() { unreadOf().at = 0; }

/** Unread in the inbox — asked at most every 60 s; null = not set up / not reachable. */
export async function inboxUnread() {
  const unread = unreadOf();
  if (Date.now() - unread.at < 60_000) return unread.value;
  if (!unread.busy) {
    unread.busy = (async () => {
      try {
        if (!mailConfigured()) { unread.value = null; return; }
        const st = await withImap((x) => x.status('INBOX', { unseen: true }));
        unread.value = st ? st.unseen ?? 0 : null;
      } catch {
        unread.value = null;
      } finally {
        unread.at = Date.now();
        unread.busy = null;
      }
    })();
  }
  await unread.busy;
  return unread.value;
}
