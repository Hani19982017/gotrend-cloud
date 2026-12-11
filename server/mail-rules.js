// E-mail rules without network or database (used by mail.js and mail-routes.js, tested in test/features.test.js).
// The mailbox itself lives on the mail server (IMAP): webmail and this app always show the same state.

/** Go Trend's mailbox is at Hostinger (MX mx1/mx2.hostinger.com): IMAP 993 and SMTP 465, both SSL/TLS. */
export const MAIL_DEFAULTS = { imapHost: 'imap.hostinger.com', imapPort: 993, smtpHost: 'smtp.hostinger.com', smtpPort: 465 };

const HOST = /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;
export const validHost = (h) => HOST.test(String(h || '').trim().toLowerCase());
export const validPort = (p) => Number.isInteger(p) && p > 0 && p < 65536;
const EMAIL = /^[^\s@<>(),;:"[\]]+@[^\s@<>(),;:"[\]]+\.[^\s@<>(),;:"[\]]{2,}$/;
export const validEmail = (e) => typeof e === 'string' && e.length <= 254 && EMAIL.test(e);

/** Stored mail settings → always a complete object (never throws). */
export function parseMailSettings(raw) {
  const o = raw && typeof raw === 'object' ? raw : {};
  const str = (k, max = 200) => (typeof o[k] === 'string' ? o[k].trim().slice(0, max) : '');
  const num = (k, d) => (validPort(o[k]) ? o[k] : d);
  const host = (k, d) => { const h = str(k).toLowerCase(); return validHost(h) ? h : d; };
  return {
    imapHost: host('imapHost', MAIL_DEFAULTS.imapHost), imapPort: num('imapPort', MAIL_DEFAULTS.imapPort),
    smtpHost: host('smtpHost', MAIL_DEFAULTS.smtpHost), smtpPort: num('smtpPort', MAIL_DEFAULTS.smtpPort),
    user: str('user').toLowerCase(), password: typeof o.password === 'string' ? o.password : '',
    fromName: str('fromName', 80), signature: typeof o.signature === 'string' ? o.signature.slice(0, 2000) : '',
  };
}

export const mailboxReady = (s) => Boolean(s.user && s.password && validHost(s.imapHost) && validHost(s.smtpHost));

/** "a@x.de, B <b@y.de>; c@z.de" → addresses (lower case, unique); invalid parts are reported. */
export function parseAddressList(input, max = 20) {
  const ok = [];
  const bad = [];
  for (const part of String(input || '').split(/[,;\n]+/)) {
    const p = part.trim();
    if (!p) continue;
    const m = p.match(/<([^<>]+)>\s*$/);
    const a = (m ? m[1] : p).trim().toLowerCase();
    if (validEmail(a)) { if (!ok.includes(a)) ok.push(a); } else bad.push(p.slice(0, 80));
  }
  if (ok.length > max) bad.push(...ok.splice(max));
  return { ok, bad };
}

const RE_PREFIX = /^\s*((re|aw|antw|wg|fw|fwd|tr)\s*(\[\d+\])?\s*:\s*)+/i;
export const replySubject = (s) => `Re: ${String(s || '').replace(RE_PREFIX, '').trim() || '(ohne Betreff)'}`.slice(0, 250);
export const forwardSubject = (s) => `Fwd: ${String(s || '').replace(RE_PREFIX, '').trim() || '(ohne Betreff)'}`.slice(0, 250);

/** Reply: original text quoted with "> ", above it "Am … schrieb …:" */
export function quoteText(text, from, date) {
  const body = String(text || '').replace(/\r\n/g, '\n').replace(/^(?:[ \t]*\n)+/, '').trimEnd().split('\n').slice(0, 400)
    .map((l) => (l.startsWith('>') ? `>${l}` : `> ${l}`)).join('\n');
  return `\n\n\nAm ${date} schrieb ${from}:\n${body}\n`;
}

export function forwardText(o) {
  return `\n\n\n---------- Weitergeleitete Nachricht ----------\nVon: ${o.from}\nDatum: ${o.date}\nBetreff: ${o.subject}\nAn: ${o.to}\n\n${String(o.text || '').replace(/\r\n/g, '\n').trimEnd()}\n`;
}

/** File name for download headers: no paths, no control characters */
export function safeFilename(name, fallback = 'anhang') {
  const base = String(name ?? '').split(/[\\/]/).pop() ?? '';
  const clean = base.replace(/[\u0000-\u001f\u007f"<>|:*?]/g, '').trim().slice(0, 150);
  return clean || fallback;
}

/** Only real images may be shown inline (never SVG/HTML: scripts on our origin); everything else is a download. */
export const inlineSafe = (mime) => /^image\/(png|jpe?g|gif|webp)$/i.test(String(mime || ''));

/** Folder role from IMAP special-use flag first, then common names. */
export function folderRole(p, specialUse) {
  const su = String(specialUse || '').toLowerCase();
  if (String(p).toUpperCase() === 'INBOX') return 'inbox';
  if (su === '\\sent') return 'sent';
  if (su === '\\drafts') return 'drafts';
  if (su === '\\junk') return 'junk';
  if (su === '\\trash') return 'trash';
  if (su === '\\archive') return 'archive';
  const n = (String(p).split(/[./]/).pop() ?? p).toLowerCase();
  if (['sent', 'sent items', 'sent messages', 'gesendet', 'gesendete objekte', 'gesendete elemente'].includes(n)) return 'sent';
  if (['drafts', 'draft', 'entwürfe', 'entwurf'].includes(n)) return 'drafts';
  if (['junk', 'spam', 'junk e-mail'].includes(n)) return 'junk';
  if (['trash', 'deleted', 'deleted items', 'deleted messages', 'papierkorb', 'gelöschte elemente', 'bin'].includes(n)) return 'trash';
  if (['archive', 'archiv'].includes(n)) return 'archive';
  return 'other';
}
export const ROLE_ORDER = { inbox: 0, sent: 1, drafts: 2, archive: 3, junk: 4, trash: 5, other: 6 };

/** Page in a folder: newest first, `size` per page → sequence numbers (1 = oldest). */
export function pageRange(exists, page, size = 50) {
  if (exists <= 0) return null;
  const p = Math.max(1, Math.floor(page));
  const to = exists - (p - 1) * size;
  if (to < 1) return null;
  return { from: Math.max(1, to - size + 1), to };
}

/** Fills {placeholders} of an e-mail template; unknown placeholders stay visible, blank lines are limited to one. */
export function fillTemplate(template, vars) {
  return String(template || '')
    .replace(/\{(\w+)\}/g, (m, k) => (Object.prototype.hasOwnProperty.call(vars, k) ? String(vars[k] ?? '') : m))
    .replace(/[ \t]+$/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function greeting(lang, contact) {
  const c = String(contact || '').trim();
  if (lang === 'en') return c ? `Dear ${c},` : 'Dear Sir or Madam,';
  return c ? `Guten Tag ${c},` : 'Sehr geehrte Damen und Herren,';
}

/** Appends the plain-text signature above a quoted original (reply/forward), otherwise at the end. */
export function withSignature(text, signature) {
  const sig = String(signature || '').trim();
  if (!sig) return text;
  const t = String(text || '').replace(/\r\n/g, '\n');
  const m = /\n\n\nAm [^\n]* schrieb [^\n]*:\n|\n\n\n---------- Weitergeleitete Nachricht ----------\n/.exec(t);
  const i = m ? m.index : t.length;
  const head = t.slice(0, i).replace(/\s+$/, '');
  if (head.includes(sig)) return t;
  return `${head}\n\n-- \n${sig}\n${t.slice(i)}`;
}
