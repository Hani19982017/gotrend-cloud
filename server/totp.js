// Two-step login with an authenticator app (Google Authenticator, Microsoft Authenticator, 1Password …):
// time-based one-time codes, RFC 6238 (HMAC-SHA1, 30 seconds, 6 digits). No library needed.
import crypto from 'node:crypto';

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
export const STEP_SECONDS = 30;
export const DIGITS = 6;

export function base32Encode(buf) {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += ALPHABET[(value << (5 - bits)) & 31];
  return out;
}

export function base32Decode(text) {
  const clean = String(text || '').toUpperCase().replace(/[^A-Z2-7]/g, '');
  let bits = 0;
  let value = 0;
  const out = [];
  for (const ch of clean) {
    value = (value << 5) | ALPHABET.indexOf(ch);
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

/** A new secret (160 bits, as the apps expect), written in base32. */
export const newSecret = () => base32Encode(crypto.randomBytes(20));

export const stepOf = (ms = Date.now()) => Math.floor(ms / 1000 / STEP_SECONDS);

/** The code of one 30-second step. */
export function codeAt(secret, step) {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const h = crypto.createHmac('sha1', base32Decode(secret)).update(counter).digest();
  const o = h[h.length - 1] & 15;
  const n = ((h[o] & 127) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3];
  return String(n % 10 ** DIGITS).padStart(DIGITS, '0');
}

/**
 * Checks a typed code: the current step and one before and after (clocks of phones differ a little).
 * Returns the step that matched, or null. `lastStep`: a step that was used already never counts again.
 */
export function verifyCode(secret, typed, { now = Date.now(), lastStep = null, window = 1 } = {}) {
  const code = String(typed || '').replace(/\s/g, '');
  if (!/^\d{6}$/.test(code) || !secret) return null;
  const current = stepOf(now);
  for (let d = -window; d <= window; d++) {
    const step = current + d;
    if (lastStep !== null && lastStep !== undefined && step <= lastStep) continue;
    const expected = codeAt(secret, step);
    if (crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(code))) return step;
  }
  return null;
}

/** What the QR code holds: the apps read the account's name, the secret and the service from it. */
export function otpauthUrl({ secret, account, issuer }) {
  const label = `${encodeURIComponent(issuer)}:${encodeURIComponent(account)}`;
  return `otpauth://totp/${label}?secret=${secret}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=${DIGITS}&period=${STEP_SECONDS}`;
}

/** Ten one-time codes for the day the phone is lost: 'xxxx-xxxx' (easy to read out and type). */
export function newRecoveryCodes(n = 10) {
  const chars = 'abcdefghjkmnpqrstuvwxyz23456789';
  const one = () => {
    const b = crypto.randomBytes(8);
    let s = '';
    for (let i = 0; i < 8; i++) s += chars[b[i] % chars.length];
    return `${s.slice(0, 4)}-${s.slice(4)}`;
  };
  return Array.from({ length: n }, one);
}

export const normalizeRecovery = (typed) => String(typed || '').toLowerCase().replace(/[^a-z0-9]/g, '');
export const hashRecovery = (code) => crypto.createHash('sha256').update(`nivo-recovery:${normalizeRecovery(code)}`).digest('hex');
