import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from './db.js';

// Key for secrets stored in the database (e-mail password). It lives on the server disk only,
// never in the database and never in a backup ZIP — after a restore on a new server the password is entered again.
const KEY_FILE = path.join(DATA_DIR, '.secret-key');
let key = null;

function getKey() {
  if (key) return key;
  if (process.env.APP_SECRET) {
    key = crypto.createHash('sha256').update(`gotrend:${process.env.APP_SECRET}`).digest();
    return key;
  }
  if (!fs.existsSync(KEY_FILE)) {
    fs.writeFileSync(KEY_FILE, crypto.randomBytes(32).toString('base64'), { mode: 0o600 });
  }
  key = Buffer.from(fs.readFileSync(KEY_FILE, 'utf8').trim(), 'base64');
  if (key.length !== 32) throw new Error('invalid secret key file');
  return key;
}

export function encrypt(plain) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', getKey(), iv);
  const data = Buffer.concat([c.update(String(plain), 'utf8'), c.final()]);
  return `v1:${Buffer.concat([iv, c.getAuthTag(), data]).toString('base64')}`;
}

export function decrypt(token) {
  const s = String(token || '');
  if (!s.startsWith('v1:')) throw new Error('not encrypted');
  const raw = Buffer.from(s.slice(3), 'base64');
  const d = crypto.createDecipheriv('aes-256-gcm', getKey(), raw.subarray(0, 12));
  d.setAuthTag(raw.subarray(12, 28));
  return Buffer.concat([d.update(raw.subarray(28)), d.final()]).toString('utf8');
}
