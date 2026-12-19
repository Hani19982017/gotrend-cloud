// Translation check: `npm run i18n`
//
// Arabic is the source text (the first argument of tr('…') in the client, and the error texts of the server).
// German lives in client/src/lib/de.ts; every other language in client/src/locales/<lang>.json
// ({ "t": { "<arabic>": "<text>" | ["one", "other"] }, "p": [texts of lib/patterns.ts, same order] }).
// A language whose file has every text is listed in locales/index.json → "full"; the others fall back to English.
//
// Fails (exit 1) when the client uses a text without a German entry, or when a locale file breaks a placeholder.
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));
const deSrc = fs.readFileSync(path.join(root, 'client/src/lib/de.ts'), 'utf8');
const DE = vm.runInNewContext(`(${deSrc.slice(deSrc.indexOf('{', deSrc.indexOf('export const DE')), deSrc.lastIndexOf('};') + 1)})`);
const keys = Object.keys(DE);
const ph = (s) => (String(s).match(/\{[a-z0-9]+\}/g) || []).sort().join(' ');
let failed = false;

// 1. every text the screens use has a German entry
const lit = /\btr\(\s*(?:'((?:[^'\\]|\\.)*)'|"((?:[^"\\]|\\.)*)")/g;
const missing = new Map();
for (const f of walk(path.join(root, 'client/src')).filter((x) => /\.(ts|tsx)$/.test(x) && !x.endsWith('de.ts'))) {
  for (const m of fs.readFileSync(f, 'utf8').matchAll(lit)) {
    const k = (m[1] ?? m[2]).replace(/\\'/g, "'").replace(/\\"/g, '"').replace(/\\n/g, '\n');
    if (/[\u0600-\u06ff]/.test(k) && !(k in DE)) missing.set(k, path.relative(root, f));
  }
}
if (missing.size) {
  failed = true;
  console.log(`✗ ${missing.size} text(s) without German (client/src/lib/de.ts):`);
  for (const [k, f] of missing) console.log(`   ${f}: ${k}`);
} else console.log(`✓ German: ${keys.length} texts, nothing missing`);

// 2. the other languages
const dir = path.join(root, 'client/src/locales');
const full = JSON.parse(fs.readFileSync(path.join(dir, 'index.json'), 'utf8')).full;
const patterns = (fs.readFileSync(path.join(root, 'client/src/lib/patterns.ts'), 'utf8').match(/^\s*\[\//gm) || []).length;
for (const file of fs.readdirSync(dir).filter((f) => f.endsWith('.json') && f !== 'index.json').sort()) {
  const lang = file.replace('.json', '');
  const { t, p = [] } = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'));
  const problems = [];
  for (const [k, v] of Object.entries(t)) {
    if (!(k in DE)) { problems.push(`unknown text: ${k.slice(0, 50)}`); continue; }
    const ref = Array.isArray(DE[k]) ? DE[k][0] : DE[k];
    for (const form of Array.isArray(v) ? v : [v]) if (ph(form) !== ph(ref)) problems.push(`placeholders differ: ${k.slice(0, 50)}`);
    if (Array.isArray(DE[k]) !== Array.isArray(v)) problems.push(`singular / plural forms differ: ${k.slice(0, 50)}`);
  }
  const have = Object.keys(t).length;
  const complete = keys.every((k) => k in t) && p.length === patterns;
  if (full.includes(lang) && !complete) problems.push(`listed as complete, but ${keys.filter((k) => !(k in t)).length} text(s) or the server patterns are missing`);
  if (problems.length) failed = true;
  console.log(`${problems.length ? '✗' : '✓'} ${lang}: ${have}/${keys.length} texts${complete ? ' (complete)' : ' (rest reads in English)'}${problems.length ? `\n   ${problems.slice(0, 15).join('\n   ')}` : ''}`);
}
process.exit(failed ? 1 : 0);
