// E-mail rules without network or database (used by mail.js and mail-routes.js, tested in test/features.test.js).
// The mailbox itself lives on the mail server (IMAP): webmail and this app always show the same state.

import { greetingFor } from './pdf/invoice-i18n.js';

/** Used only until a company enters its own address (then the provider is detected, see providerFor). */
export const MAIL_DEFAULTS = { imapHost: 'imap.hostinger.com', imapPort: 993, smtpHost: 'smtp.hostinger.com', smtpPort: 465 };

/**
 * Known mail providers. `domains`: addresses of the provider itself (x@gmail.com). `mx`: the provider's mail servers,
 * to recognise a company domain hosted there (x@firma.de with MX at Google, IONOS, …). `login` says which password
 * works: 'normal' (the mailbox password), 'app' (an app password, normal one refused), 'enable' (IMAP must be switched
 * on in the provider's settings first), 'mailpw' (T-Online's separate e-mail password), 'oauth' (no password login at
 * all any more: Microsoft). `sameAsMx`: the IMAP/SMTP server is the MX host itself (all-inkl, netcup).
 */
export const MAIL_PROVIDERS = [
  { id: 'gmail', name: 'Gmail', domains: ['gmail.com', 'googlemail.com'], mx: ['google.com', 'googlemail.com'], imapHost: 'imap.gmail.com', imapPort: 993, smtpHost: 'smtp.gmail.com', smtpPort: 465, login: 'app', help: 'https://myaccount.google.com/apppasswords' },
  { id: 'microsoft', name: 'Outlook / Hotmail / Microsoft 365', domains: ['outlook.com', 'outlook.de', 'hotmail.com', 'hotmail.de', 'hotmail.co.uk', 'live.com', 'live.de', 'msn.com'], mx: ['outlook.com'], imapHost: 'outlook.office365.com', imapPort: 993, smtpHost: 'smtp-mail.outlook.com', smtpPort: 587, login: 'oauth' },
  { id: 'gmx', name: 'GMX', domains: ['gmx.de', 'gmx.net', 'gmx.at', 'gmx.ch', 'gmx.com'], mx: ['gmx.net'], imapHost: 'imap.gmx.net', imapPort: 993, smtpHost: 'mail.gmx.net', smtpPort: 587, login: 'enable', help: 'https://www.gmx.net/' },
  { id: 'webde', name: 'WEB.DE', domains: ['web.de'], mx: ['web.de'], imapHost: 'imap.web.de', imapPort: 993, smtpHost: 'smtp.web.de', smtpPort: 587, login: 'enable', help: 'https://web.de/' },
  { id: 'tonline', name: 'T-Online', domains: ['t-online.de', 'magenta.de'], mx: ['t-online.de'], imapHost: 'secureimap.t-online.de', imapPort: 993, smtpHost: 'securesmtp.t-online.de', smtpPort: 465, login: 'mailpw', help: 'https://email.t-online.de/' },
  { id: 'ionos', name: 'IONOS', domains: ['ionos.de', 'online.de'], mx: ['ionos.de', 'ionos.com', 'kundenserver.de', 'perfora.net'], imapHost: 'imap.ionos.de', imapPort: 993, smtpHost: 'smtp.ionos.de', smtpPort: 465, login: 'normal' },
  { id: 'strato', name: 'STRATO', domains: ['strato.de'], mx: ['rzone.de', 'strato.de'], imapHost: 'imap.strato.de', imapPort: 993, smtpHost: 'smtp.strato.de', smtpPort: 465, login: 'normal' },
  { id: 'hostinger', name: 'Hostinger', domains: [], mx: ['hostinger.com', 'hostinger.de'], imapHost: 'imap.hostinger.com', imapPort: 993, smtpHost: 'smtp.hostinger.com', smtpPort: 465, login: 'normal', help: 'https://hpanel.hostinger.com/' },
  { id: 'yahoo', name: 'Yahoo', domains: ['yahoo.com', 'yahoo.de', 'ymail.com', 'rocketmail.com'], mx: ['yahoodns.net'], imapHost: 'imap.mail.yahoo.com', imapPort: 993, smtpHost: 'smtp.mail.yahoo.com', smtpPort: 465, login: 'app', help: 'https://login.yahoo.com/account/security' },
  { id: 'icloud', name: 'iCloud', domains: ['icloud.com', 'me.com', 'mac.com'], mx: ['icloud.com'], imapHost: 'imap.mail.me.com', imapPort: 993, smtpHost: 'smtp.mail.me.com', smtpPort: 587, login: 'app', help: 'https://account.apple.com' },
  { id: 'zoho', name: 'Zoho Mail', domains: ['zoho.eu', 'zohomail.eu'], mx: ['zoho.eu'], imapHost: 'imap.zoho.eu', imapPort: 993, smtpHost: 'smtp.zoho.eu', smtpPort: 465, login: 'app' },
  { id: 'zoho-com', name: 'Zoho Mail', domains: ['zoho.com', 'zohomail.com'], mx: ['zoho.com', 'zohomail.com'], imapHost: 'imap.zoho.com', imapPort: 993, smtpHost: 'smtp.zoho.com', smtpPort: 465, login: 'app' },
  { id: 'mailboxorg', name: 'mailbox.org', domains: ['mailbox.org'], mx: ['mailbox.org'], imapHost: 'imap.mailbox.org', imapPort: 993, smtpHost: 'smtp.mailbox.org', smtpPort: 465, login: 'normal' },
  { id: 'posteo', name: 'Posteo', domains: ['posteo.de', 'posteo.net'], mx: ['posteo.de'], imapHost: 'posteo.de', imapPort: 993, smtpHost: 'posteo.de', smtpPort: 465, login: 'normal' },
  { id: 'hetzner', name: 'Hetzner', domains: [], mx: ['your-server.de'], imapHost: 'mail.your-server.de', imapPort: 993, smtpHost: 'mail.your-server.de', smtpPort: 465, login: 'normal' },
  { id: 'allinkl', name: 'ALL-INKL', domains: [], mx: ['kasserver.com'], sameAsMx: true, imapPort: 993, smtpPort: 465, login: 'normal' },
  { id: 'netcup', name: 'netcup', domains: [], mx: ['netcup.net'], sameAsMx: true, imapPort: 993, smtpPort: 465, login: 'normal' },
];

const endsWithDomain = (host, d) => host === d || host.endsWith(`.${d}`);

/**
 * Server settings for an address: from its own domain, else from the domain's MX hosts (given by the caller, who
 * did the DNS lookup), else a guess (imap./smtp. + domain) that the user should check.
 */
export function providerFor(email, mxHosts = []) {
  const domain = String(email || '').trim().toLowerCase().split('@')[1] || '';
  const pick = (p, mxHost) => ({
    // viaMx: a company domain hosted by the provider (e.g. Google Workspace), not the provider's own addresses
    provider: { id: p.id, name: p.name, login: p.login, help: p.help || '', viaMx: !!mxHost },
    imapHost: p.sameAsMx ? mxHost : p.imapHost, imapPort: p.imapPort,
    smtpHost: p.sameAsMx ? mxHost : p.smtpHost, smtpPort: p.smtpPort, guessed: false,
  });
  const byDomain = MAIL_PROVIDERS.find((p) => p.domains.includes(domain));
  if (byDomain) return pick(byDomain);
  for (const raw of mxHosts) {
    const mx = String(raw || '').toLowerCase().replace(/\.$/, '');
    const p = MAIL_PROVIDERS.find((x) => x.mx.some((d) => endsWithDomain(mx, d)));
    if (p && (!p.sameAsMx || validHost(mx))) return pick(p, mx);
  }
  if (!validHost(domain)) return null;
  return { provider: null, imapHost: `imap.${domain}`, imapPort: 993, smtpHost: `smtp.${domain}`, smtpPort: 465, guessed: true };
}

/** Domains whose provider is known without asking the DNS. */
export const knownMailDomain = (domain) => MAIL_PROVIDERS.some((p) => p.domains.includes(String(domain || '').toLowerCase()));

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
    // a Microsoft mailbox is opened with the owner's sign-in at Microsoft instead of a password (mail-oauth.js)
    oauth: o.oauth === 'microsoft' ? 'microsoft' : '', refresh: typeof o.refresh === 'string' ? o.refresh : '',
  };
}

export const mailboxReady = (s) => Boolean(s.user && (s.password || (s.oauth === 'microsoft' && s.refresh)) && validHost(s.imapHost) && validHost(s.smtpHost));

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
  return greetingFor(lang, contact); // in the invoice's language (all 24 EU languages)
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
