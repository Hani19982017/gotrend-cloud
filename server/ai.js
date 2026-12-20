// AI with Claude (Anthropic API): reads contracts, bills and letters, translates documents, answers questions about
// them. Every call is metered per company (platform table ai_usage) and limited per month and per day, so one
// customer can never cost more than planned. Documents are sent to Anthropic only for the request; the API does not
// train on them (commercial terms) — say so in the privacy policy.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import multer from 'multer';
import { fileTypeFromFile } from 'file-type';
import { Router } from 'express';
import { db, filesDir, currentTenantId, storedPath, TMP_DIR } from './db.js';
import { recordAiUsage, aiUsageThisMonth, aiRequestsToday } from './platform.js';
import { imageForAi } from './compress.js';
import { HttpError, wrap, str, todayLocal, moneyContext } from './util.js';
import { countryName, ratesOf } from './countries.js';
import { getSettings } from './settings.js';
import { aiDocLimit } from './plans.js';

export const aiEnabled = () => Boolean(process.env.ANTHROPIC_API_KEY);
export const MODEL = process.env.AI_MODEL || 'claude-haiku-5-5';
export const MODEL_TRANSLATE = process.env.AI_MODEL_TRANSLATE || MODEL;
const MONTHLY_TOKENS = Number(process.env.AI_MONTHLY_TOKEN_LIMIT || 3_000_000);
const DAILY_REQUESTS = Number(process.env.AI_DAILY_REQUEST_LIMIT || 80);
const MAX_FILE = 10 * 1024 * 1024;

/** USD per million tokens [input, output] for prompts under 100k tokens (Anthropic price list, Dec 2026). */
const PRICES = {
  'claude-haiku-5-5': [0.10, 0.50],
  'claude-sonnet-5-5': [2, 10],
  'claude-opus-5-5': [4, 20],
};
const costMicro = (model, inTok, outTok) => {
  const [pi, po] = PRICES[model] || PRICES['claude-sonnet-5-5'];
  return Math.round(inTok * pi + outTok * po);
};

export const LANGS = {
  ar: 'Arabic', de: 'German', en: 'English', tr: 'Turkish', fr: 'French', ru: 'Russian', uk: 'Ukrainian', fa: 'Persian', ku: 'Kurdish (Kurmanji)', es: 'Spanish', it: 'Italian', pl: 'Polish', ro: 'Romanian',
  // every language the app itself speaks
  pt: 'Portuguese', nl: 'Dutch', bg: 'Bulgarian', el: 'Greek', cs: 'Czech', sk: 'Slovak', hu: 'Hungarian', hr: 'Croatian', sl: 'Slovenian', da: 'Danish', sv: 'Swedish', fi: 'Finnish', et: 'Estonian', lv: 'Latvian', lt: 'Lithuanian', mt: 'Maltese', ga: 'Irish',
};

// ───────────── Transport (swappable in tests) ─────────────

async function anthropicTransport(body) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 120_000);
  try {
    const res = await fetch(`${(process.env.ANTHROPIC_BASE_URL || 'https://api.anthropic.com').replace(/\/+$/, '')}/v1/messages`, {
      method: 'POST',
      signal: ctrl.signal,
      headers: {
        'content-type': 'application/json',
        'x-api-key': process.env.ANTHROPIC_API_KEY,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify(body),
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error(json?.error?.message || `HTTP ${res.status}`);
      err.status = res.status;
      throw err;
    }
    return json;
  } finally {
    clearTimeout(timer);
  }
}
let transport = anthropicTransport;
export function setAiTransport(fn) { transport = fn || anthropicTransport; }

// Requests of a company that are running right now. They count against the limits before they finish, so many
// requests sent at the same moment cannot all slip through.
const running = new Map();
const MAX_PARALLEL = Number(process.env.AI_MAX_PARALLEL || 2);

function checkLimits(tenantId) {
  if (!aiEnabled()) throw new HttpError(503, 'الذكاء الاصطناعي مو مفعّل على الخادم لسا');
  const now = running.get(tenantId) || 0;
  if (now >= MAX_PARALLEL) throw new HttpError(429, 'في طلب ذكاء اصطناعي شغال هلق. استنى يخلص وجرّب كمان مرة');
  const u = aiUsageThisMonth(tenantId);
  if (u.input + u.output >= MONTHLY_TOKENS) throw new HttpError(429, 'خلص رصيد الذكاء الاصطناعي لهالشهر. بيرجع أول الشهر الجاي');
  if (aiRequestsToday(tenantId) + now >= DAILY_REQUESTS) throw new HttpError(429, 'وصلت لحد طلبات الذكاء الاصطناعي لليوم. جرّب بكرة');
}

async function callClaude({ feature, model, req, ...body }) {
  const tenantId = currentTenantId();
  checkLimits(tenantId);
  running.set(tenantId, (running.get(tenantId) || 0) + 1);
  let json;
  try {
    json = await transport({ model, ...body });
  } catch (e) {
    console.error('[ai]', feature, e.status || '', e.message);
    if (e.status === 401 || e.status === 403) throw new HttpError(503, 'مفتاح الذكاء الاصطناعي على الخادم مو صحيح');
    if (e.status === 429 || e.status === 529 || e.status === 503) throw new HttpError(503, 'الذكاء الاصطناعي مشغول هلق، جرّب بعد دقيقة');
    if (e.status === 400 || e.status === 413) throw new HttpError(400, 'ما قدر الذكاء الاصطناعي يقرا هالملف (كبير كتير أو مو واضح)');
    throw new HttpError(502, 'ما رد الذكاء الاصطناعي، جرّب مرة تانية');
  } finally {
    const n = (running.get(tenantId) || 1) - 1;
    if (n > 0) running.set(tenantId, n); else running.delete(tenantId);
  }
  const usage = json.usage || {};
  const inTok = (usage.input_tokens || 0) + (usage.cache_creation_input_tokens || 0) + Math.round((usage.cache_read_input_tokens || 0) * 0.1);
  const outTok = usage.output_tokens || 0;
  recordAiUsage({ tenantId, userId: req?.user?.id, feature, model, inputTokens: inTok, outputTokens: outTok, costMicroUsd: costMicro(model, inTok, outTok) });
  return json;
}

// ───────────── The smallest package: a few documents a month ─────────────
// A document counts once, however often it is read, translated, asked about or answered. It is counted when the
// first request about it worked, so a failed try costs nothing.
const ym = () => todayLocal().slice(0, 7);
export function aiDocsUsed() {
  return db.prepare('SELECT COUNT(*) AS c FROM ai_docs WHERE ym = ?').get(ym()).c;
}
/** Runs `fn` (one AI request about a document or a receipt file) inside the package's monthly number of documents. */
export async function withAiDoc(req, source, id, fn) {
  const limit = aiDocLimit(req.tenant);
  if (limit === null) return fn();
  const key = [ym(), source === 'file' ? 'file' : 'document', Number(id)];
  const known = db.prepare('SELECT 1 FROM ai_docs WHERE ym = ? AND source_type = ? AND source_id = ?').get(...key);
  if (!known && aiDocsUsed() >= limit) {
    throw new HttpError(403, `باقتك فيها ${limit} مستندات بالشهر للذكاء الاصطناعي، وخلصوا لهالشهر. بباقة الأعمال ما في عدد محدد`);
  }
  const out = await fn();
  if (!known) db.prepare('INSERT OR IGNORE INTO ai_docs (ym, source_type, source_id) VALUES (?,?,?)').run(...key);
  return out;
}

// ───────────── The document as the model sees it ─────────────

/** A stored file (by its name in the company's folder) → one content block for the API. */
export async function fileBlock(storedName, mime) {
  const p = storedPath(filesDir(), storedName);
  const st = p && fs.existsSync(p) ? fs.statSync(p) : null;
  if (!st?.isFile()) throw new HttpError(404, 'الملف مو موجود');
  const size = st.size;
  if (size > MAX_FILE) throw new HttpError(400, 'الملف كبير كتير للذكاء الاصطناعي (الحد ١٠ ميغا)');
  const buf = fs.readFileSync(p);
  if (mime === 'application/pdf') {
    return { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: buf.toString('base64') } };
  }
  if (['image/jpeg', 'image/png', 'image/webp'].includes(mime)) {
    const jpg = await imageForAi(buf);
    return { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: jpg.toString('base64') } };
  }
  throw new HttpError(400, 'هالنوع من الملفات ما بيقراه الذكاء الاصطناعي. حوّله لصورة JPG أو PDF');
}

/** A document or a receipt file of the current company → { storedName, mime, name }. */
export function sourceFile(source, id) {
  if (source === 'document') {
    const d = db.prepare('SELECT stored_name, mime, original_name, title FROM documents WHERE id = ? AND deleted_at IS NULL').get(Number(id));
    if (!d || !d.stored_name) throw new HttpError(404, 'المستند مو موجود');
    return { storedName: d.stored_name, mime: d.mime, name: d.title || d.original_name };
  }
  if (source === 'file') {
    const f = db.prepare('SELECT stored_name, mime, original_name FROM files WHERE id = ?').get(Number(id));
    if (!f) throw new HttpError(404, 'الملف مو موجود');
    return { storedName: f.stored_name, mime: f.mime, name: f.original_name };
  }
  throw new HttpError(400, 'طلب غير صحيح');
}

// ───────────── 1. Reading a contract / bill / letter ─────────────

const DOC_TYPES = ['contract', 'bill', 'letter', 'receipt', 'other'];
const CATEGORIES = ['electricity', 'gas', 'water', 'internet', 'phone', 'insurance', 'car', 'leasing', 'rent', 'lawyer', 'tax', 'bank', 'software', 'health', 'other'];
const nullableDate = { type: ['string', 'null'], description: 'YYYY-MM-DD or null if not in the document' };

const ANALYZE_TOOL = {
  name: 'save_document',
  description: 'Save what the document says, for the reminder list of a small company.',
  input_schema: {
    type: 'object',
    properties: {
      doc_type: { type: 'string', enum: DOC_TYPES, description: 'contract = running agreement (Vertrag); bill = invoice/request to pay; letter = other letter (authority, tax office, lawyer…); receipt = already paid' },
      category: { type: 'string', enum: CATEGORIES },
      title: { type: 'string', description: 'Short name in German, e.g. "Stromvertrag Vattenfall" or "Kfz-Versicherung HUK"' },
      counterparty: { type: 'string', description: 'The company or authority on the other side' },
      reference: { type: 'string', description: 'Contract, customer or invoice number, else empty' },
      start_date: nullableDate,
      end_date: { ...nullableDate, description: 'End of the current contract term (Vertragsende / Laufzeitende), YYYY-MM-DD' },
      notice_period_days: { type: ['integer', 'null'], description: 'Kündigungsfrist in days (3 Monate = 90, 1 Monat = 30, 6 Wochen = 42)' },
      cancel_by: { ...nullableDate, description: 'Last day the cancellation must arrive, if stated or clearly derivable from end_date and the notice period' },
      auto_renews: { type: ['boolean', 'null'], description: 'Does it renew automatically if not cancelled?' },
      renewal_months: { type: ['integer', 'null'] },
      amount: { type: ['number', 'null'], description: "Amount in the company's currency: the regular fee for a contract, the amount to pay for a bill" },
      billing_interval: { type: ['string', 'null'], enum: ['monthly', 'quarterly', 'yearly', 'once', null] },
      payment_due: { ...nullableDate, description: 'For bills and letters asking for money: the date to pay by' },
      summary_ar: { type: 'string', description: '2–4 short, plain sentences in Arabic: what this is, the amounts and dates that matter, and what the owner has to do and by when' },
      summary_de: { type: 'string', description: 'The same in German' },
      summary_en: { type: 'string', description: 'The same in English' },
      important_dates: {
        type: 'array',
        items: { type: 'object', properties: { date: { type: 'string' }, what: { type: 'string', description: 'in Arabic' } }, required: ['date', 'what'] },
      },
    },
    required: ['doc_type', 'category', 'title', 'counterparty', 'summary_ar', 'summary_de', 'summary_en'],
  },
};

const isoDate = (v) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`)) ? v : null);

/** Cleans what the model returned: wrong types become null, nothing outside the schema survives. */
export function cleanAnalysis(x = {}) {
  const amount = typeof x.amount === 'number' && Number.isFinite(x.amount) && Math.abs(x.amount) < 1e9 ? Math.round(Math.abs(x.amount) * 100) : null;
  const notice = Number.isInteger(x.notice_period_days) && x.notice_period_days >= 0 && x.notice_period_days < 3650 ? x.notice_period_days : null;
  let cancelBy = isoDate(x.cancel_by);
  const end = isoDate(x.end_date);
  if (!cancelBy && end && notice !== null) {
    const d = new Date(`${end}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() - notice);
    cancelBy = d.toISOString().slice(0, 10);
  }
  return {
    doc_type: DOC_TYPES.includes(x.doc_type) ? x.doc_type : 'other',
    category: CATEGORIES.includes(x.category) ? x.category : 'other',
    title: str(x.title, 150),
    counterparty: str(x.counterparty, 150),
    reference: str(x.reference, 100),
    start_date: isoDate(x.start_date),
    end_date: end,
    notice_days: notice,
    cancel_by: cancelBy,
    auto_renews: typeof x.auto_renews === 'boolean' ? (x.auto_renews ? 1 : 0) : null,
    amount_cents: amount,
    billing_interval: ['monthly', 'quarterly', 'yearly', 'once'].includes(x.billing_interval) ? x.billing_interval : null,
    payment_due: isoDate(x.payment_due),
    summary_ar: str(x.summary_ar, 1500),
    summary_de: str(x.summary_de, 1500),
    summary_en: str(x.summary_en, 1500),
    important_dates: Array.isArray(x.important_dates)
      ? x.important_dates.filter((d) => isoDate(d?.date)).slice(0, 12).map((d) => ({ date: d.date, what: str(d.what, 200) }))
      : [],
  };
}

/** "a small company in the Netherlands (amounts in EUR)": the company's own country, for the prompts. */
function whereAbout() {
  const m = moneyContext();
  return { place: countryName(m.country, 'en'), currency: m.currency };
}

export async function analyzeFile(block, req) {
  const { place, currency } = whereAbout();
  const json = await callClaude({
    feature: 'analyze',
    model: MODEL,
    req,
    max_tokens: 1500,
    system: `You read business documents for the owner of a small company in ${place} who speaks Arabic. Today is ${todayLocal()}. `
      + `Give amounts in ${currency} as written in the document. `
      + 'Fill the tool with what the document actually says. Never guess a date or an amount: use null when it is not in the document. '
      + 'Dates are YYYY-MM-DD. If the contract renews automatically and the stated term already ended, give the end of the current renewed term when the renewal length is stated.',
    tools: [ANALYZE_TOOL],
    tool_choice: { type: 'tool', name: 'save_document' },
    messages: [{ role: 'user', content: [block, { type: 'text', text: 'Read this document and save it with the tool.' }] }],
  });
  const use = (json.content || []).find((c) => c.type === 'tool_use' && c.name === 'save_document');
  if (!use) throw new HttpError(502, 'ما قدر الذكاء الاصطناعي يفهم المستند');
  return cleanAnalysis(use.input);
}

// ───────────── 2. Translation and 3. questions about a document ─────────────

export async function translateFile(block, lang, req) {
  const json = await callClaude({
    feature: 'translate',
    model: MODEL_TRANSLATE,
    req,
    max_tokens: 16000,
    system: `Translate the whole document into ${LANGS[lang]}. Translate everything, do not summarise or leave anything out. `
      + 'Keep the layout as Markdown (headings, lists, tables). Keep names, addresses, numbers, amounts, dates, IBANs and reference numbers exactly as they are. '
      + `Output only the translation. If a passage cannot be read, write [unleserlich] translated into ${LANGS[lang]}.`,
    messages: [{ role: 'user', content: [block, { type: 'text', text: `Translate this document into ${LANGS[lang]}.` }] }],
  });
  const text = (json.content || []).filter((c) => c.type === 'text').map((c) => c.text).join('\n').trim();
  if (!text) throw new HttpError(502, 'ما رجعت ترجمة، جرّب مرة تانية');
  return { text, truncated: json.stop_reason === 'max_tokens' };
}

export async function askAboutFile(block, history, req) {
  const messages = [];
  // Last 12 turns, starting with a question, the same role never twice in a row
  let turns = history.slice(-12);
  while (turns.length && turns[0].role !== 'user') turns = turns.slice(1);
  turns = turns.reduce((acc, m) => {
    const last = acc[acc.length - 1];
    if (last && last.role === m.role) last.content = `${last.content}\n\n${m.content}`;
    else acc.push({ ...m });
    return acc;
  }, []);
  if (!turns.length) throw new HttpError(400, 'اكتب سؤالك');
  turns.forEach((m, i) => {
    const content = i === 0
      ? [{ ...block, cache_control: { type: 'ephemeral' } }, { type: 'text', text: m.content }]
      : m.content;
    messages.push({ role: m.role, content });
  });
  const { place } = whereAbout();
  const json = await callClaude({
    feature: 'chat',
    model: MODEL,
    req,
    max_tokens: 1500,
    system: `You help the owner of a small company in ${place} understand the attached document. Today is ${todayLocal()}. `
      + 'Answer in the language of the question (usually Arabic or German), short and concrete: amounts, dates, what to do. '
      + 'If asked, translate parts of the document. If something depends on tax or law and you are not sure, say so and suggest asking a tax adviser or a lawyer there.',
    messages,
  });
  const text = (json.content || []).filter((c) => c.type === 'text').map((c) => c.text).join('\n').trim();
  return text || '…';
}

// ───────────── API ─────────────

// ───────────── Cash register: the day's closing (Z report) read from a photo or PDF ─────────────
const ZBON_TOOL = {
  name: 'save_closing',
  description: "Save the figures of a shop cash register's end-of-day report (Z report, Z-Bon, Tagesabschluss, Kassenbericht).",
  input_schema: {
    type: 'object',
    properties: {
      date: { ...nullableDate, description: 'Business day of the report, YYYY-MM-DD, or null' },
      total: { type: ['number', 'null'], description: 'Gross sales of the day after cancellations and refunds' },
      cash: { type: ['number', 'null'], description: 'Of that, paid in cash' },
      card: { type: ['number', 'null'], description: 'Of that, paid by card (EC/debit, credit card, phone)' },
      other: { type: ['number', 'null'], description: 'Of that, paid in any other way (voucher, on account …)' },
      vat: {
        type: 'array',
        description: 'Gross sales per VAT rate as printed on the report (empty if the report shows none)',
        items: { type: 'object', properties: { rate: { type: 'number' }, gross: { type: 'number' } }, required: ['rate', 'gross'] },
      },
      report_number: { type: ['string', 'null'], description: 'Z number of the report if printed' },
    },
    required: ['date', 'total', 'cash', 'card', 'vat'],
  },
};

/** Numbers the model returned, made safe: money ≥ 0 with cents, rates of the company's country, a real date. */
export function cleanClosing(raw, rates) {
  const money = (v) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 && v < 1e9 ? Math.round(v * 100) / 100 : null);
  const date = typeof raw?.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(raw.date) && !Number.isNaN(Date.parse(raw.date)) ? raw.date : null;
  const vat = (Array.isArray(raw?.vat) ? raw.vat : [])
    .map((l) => ({ rate: Number(l?.rate), gross: money(l?.gross) }))
    .filter((l) => l.gross && rates.includes(l.rate));
  let cash = money(raw?.cash);
  let card = money(raw?.card);
  const other = money(raw?.other);
  const total = money(raw?.total);
  // only a total printed: count it as cash, the owner sees it and can change it
  if (total && cash === null && card === null) cash = total;
  return { date, total, cash, card, other, vat, report_number: typeof raw?.report_number === 'string' ? raw.report_number.slice(0, 40) : null };
}

const zbonUpload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => { fs.mkdirSync(TMP_DIR, { recursive: true }); cb(null, TMP_DIR); },
    filename: (_req, _file, cb) => cb(null, `zbon_${Date.now()}_${crypto.randomBytes(6).toString('hex')}.tmp`),
  }),
  limits: { fileSize: MAX_FILE, files: 1 },
});

export async function readClosing(block, req) {
  const m = moneyContext();
  const rates = ratesOf(getSettings());
  const json = await callClaude({
    feature: 'zbon',
    model: MODEL,
    req,
    max_tokens: 600,
    system: `You read the end-of-day report of a shop's cash register in ${countryName(m.country, 'en')}; amounts are in ${m.currency}. `
      + `The VAT rates there are ${rates.join(', ')} %. Take the numbers exactly as printed; never guess: use null or an empty list when something is not on the report. `
      + 'Sales are gross (with VAT). Do not count cash put into or taken out of the drawer as sales.',
    tools: [ZBON_TOOL],
    tool_choice: { type: 'tool', name: 'save_closing' },
    messages: [{ role: 'user', content: [block, { type: 'text', text: "Read this register report and save the day's figures with the tool." }] }],
  });
  const use = (json.content || []).find((c) => c.type === 'tool_use' && c.name === 'save_closing');
  if (!use) throw new HttpError(502, 'ما قدر الذكاء الاصطناعي يقرا التقرير');
  return cleanClosing(use.input, rates);
}

// ───────────── 5. A payslip (Lohnabrechnung / Gehaltsabrechnung) ─────────────
const PAYSLIP_TOOL = {
  name: 'save_payslip',
  description: 'Save the figures of a payslip for the employer.',
  input_schema: {
    type: 'object',
    properties: {
      month: { type: ['string', 'null'], description: 'The month the pay is for, YYYY-MM (Abrechnungsmonat), null if not printed' },
      employee: { type: 'string', description: 'Name of the employee as printed' },
      gross: { type: ['number', 'null'], description: 'Gross pay of the month (Gesamtbrutto / Bruttoentgelt)' },
      net: { type: ['number', 'null'], description: 'Amount paid out (Auszahlungsbetrag / Überweisung), else net pay (Nettoentgelt)' },
      employer_cost: { type: ['number', 'null'], description: "Total cost for the employer (Gesamtkosten Arbeitgeber / AG-Belastung / Arbeitgeberanteile plus gross), null if not printed" },
    },
    required: ['employee'],
  },
};
const money = (v) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 && v < 1e7 ? Math.round(v * 100) : null);

/** Cleans what the model read from a payslip: amounts in cents or null, the month as YYYY-MM or null. */
export function cleanPayslip(x = {}) {
  const ym = typeof x.month === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(x.month) ? x.month : null;
  const gross = money(x.gross);
  let cost = money(x.employer_cost);
  if (cost !== null && gross !== null && cost < gross) cost = null; // a part only (employer's share), not the total
  return { ym, employee: str(x.employee, 120), gross_cents: gross, net_cents: money(x.net), employer_cost_cents: cost };
}

export async function readPayslip(block, req) {
  const m = moneyContext();
  const json = await callClaude({
    feature: 'payslip',
    model: MODEL,
    req,
    max_tokens: 400,
    system: `You read a payslip of an employee of a small company in ${countryName(m.country, 'en')}; amounts are in ${m.currency}. `
      + 'Take the numbers exactly as printed. Never guess: use null when a figure is not on the payslip.',
    tools: [PAYSLIP_TOOL],
    tool_choice: { type: 'tool', name: 'save_payslip' },
    messages: [{ role: 'user', content: [block, { type: 'text', text: 'Read this payslip and save its figures with the tool.' }] }],
  });
  const use = (json.content || []).find((c) => c.type === 'tool_use' && c.name === 'save_payslip');
  if (!use) throw new HttpError(502, 'ما قدر الذكاء الاصطناعي يقرا ورقة الراتب');
  return cleanPayslip(use.input);
}

// ───────────── 6. A receipt (till slip, petrol receipt, supplier invoice) ─────────────
const RECEIPT_TOOL = {
  name: 'save_receipt',
  description: 'Save what a purchase receipt or a supplier invoice says, for the books of the company that paid it.',
  input_schema: {
    type: 'object',
    properties: {
      is_receipt: { type: 'boolean', description: 'false when the picture or file is not a receipt, bill or invoice at all' },
      vendor: { type: 'string', description: 'Shop or supplier as printed: the name only, no address, no legal form details' },
      date: { type: ['string', 'null'], description: 'Date of the receipt or invoice, YYYY-MM-DD, null if not printed' },
      doc_number: { type: ['string', 'null'], description: 'Invoice or receipt number as printed (Rechnungsnummer, Beleg-Nr., Bon-Nr.), null if none' },
      total: { type: ['number', 'null'], description: 'Total paid including VAT (Gesamtbetrag, Summe, zu zahlen), null if it cannot be read' },
      vat_lines: {
        type: 'array',
        description: 'One line per VAT rate printed on the receipt. Empty when no VAT is printed.',
        items: {
          type: 'object',
          properties: {
            rate: { type: 'number', description: 'VAT rate in percent, e.g. 19 or 7' },
            vat: { type: ['number', 'null'], description: 'VAT amount of this rate' },
            gross: { type: ['number', 'null'], description: 'Gross amount of this rate' },
          },
          required: ['rate'],
        },
      },
      description: { type: 'string', description: 'What was bought, two to five words in the language of the receipt (e.g. "Büromaterial", "Diesel", "Reinigungsmittel")' },
      payment: { type: ['string', 'null'], enum: ['cash', 'card', 'bank', 'paypal', null], description: 'How it was paid when the receipt says so: cash (bar), card (EC, Kreditkarte, girocard), bank (Überweisung, Lastschrift), paypal' },
    },
    required: ['is_receipt', 'vendor'],
  },
};

/** Cleans what the model read from a receipt. One VAT rate → that rate; several → null and the split as a note. */
export function cleanReceipt(x = {}, rates = []) {
  if (x.is_receipt === false) return { is_receipt: false };
  const date = typeof x.date === 'string' && /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(x.date) && x.date <= todayLocal() ? x.date : null;
  const lines = (Array.isArray(x.vat_lines) ? x.vat_lines : [])
    .map((l) => ({ rate: Number(l?.rate), vat_cents: money(l?.vat), gross_cents: money(l?.gross) }))
    .filter((l) => Number.isFinite(l.rate) && l.rate >= 0 && l.rate <= 30 && (l.vat_cents === null || l.vat_cents > 0 || l.rate === 0));
  const distinct = [...new Set(lines.map((l) => l.rate))];
  const one = distinct.length === 1 && rates.includes(distinct[0]) ? distinct[0] : null;
  const split = distinct.length > 1
    ? lines.map((l) => `${String(l.rate).replace('.', ',')} %: ${l.vat_cents === null ? '?' : (l.vat_cents / 100).toFixed(2).replace('.', ',')}${l.gross_cents === null ? '' : ` (${(l.gross_cents / 100).toFixed(2).replace('.', ',')})`}`).join(' · ')
    : '';
  return {
    is_receipt: true,
    vendor: str(x.vendor, 120),
    date,
    doc_number: str(x.doc_number, 60),
    amount_cents: money(x.total),
    vat_rate: one,
    vat_split: split,
    description: str(x.description, 120),
    payment_method: ['cash', 'card', 'bank', 'paypal'].includes(x.payment) ? x.payment : null,
  };
}

export async function readReceipt(block, req) {
  const m = moneyContext();
  const rates = ratesOf(getSettings());
  const json = await callClaude({
    feature: 'receipt',
    model: MODEL,
    req,
    max_tokens: 500,
    system: `You read a purchase receipt or supplier invoice of a small company in ${countryName(m.country, 'en')}; amounts are in ${m.currency}. Today is ${todayLocal()}. `
      + `The usual VAT rates there are ${rates.join(' %, ')} %. `
      + 'Take everything exactly as printed. Never guess: use null when something is not on the receipt or cannot be read.',
    tools: [RECEIPT_TOOL],
    tool_choice: { type: 'tool', name: 'save_receipt' },
    messages: [{ role: 'user', content: [block, { type: 'text', text: 'Read this receipt and save it with the tool.' }] }],
  });
  const use = (json.content || []).find((c) => c.type === 'tool_use' && c.name === 'save_receipt');
  if (!use) throw new HttpError(502, 'ما قدر الذكاء الاصطناعي يقرا الإيصال');
  return cleanReceipt(use.input, rates);
}

// ───────────── 7. A professional answer to a letter, a bill or a fine, in the company's name ─────────────
const REPLY_TOOL = {
  name: 'save_reply',
  description: 'Save the e-mail the company sends in answer to the attached document.',
  input_schema: {
    type: 'object',
    properties: {
      subject: { type: 'string', description: 'Subject line with the reference of the document (Aktenzeichen, Kundennummer, Rechnungsnummer) when it has one' },
      body: { type: 'string', description: 'The whole e-mail as plain text: greeting, text, closing, signature. No Markdown.' },
      to_name: { type: ['string', 'null'], description: 'Who it goes to (the sender of the document), as printed' },
      to_email: { type: ['string', 'null'], description: 'E-mail address of the sender if one is printed in the document, else null' },
      explanation: { type: 'string', description: 'For the owner, in the language named in the instructions: what this e-mail says, in three to six short sentences, and what the owner must fill in or check before sending' },
    },
    required: ['subject', 'body', 'explanation'],
  },
};

export function cleanReply(x = {}) {
  const email = typeof x.to_email === 'string' && /^[^\s@<>"]+@[^\s@<>"]+\.[a-z]{2,}$/i.test(x.to_email.trim()) ? x.to_email.trim().slice(0, 200) : '';
  const body = typeof x.body === 'string' ? x.body.replace(/\r\n/g, '\n').trim().slice(0, 12000) : '';
  return { subject: str(x.subject, 200), body, to_name: str(x.to_name, 160), to_email: email, explanation: typeof x.explanation === 'string' ? x.explanation.trim().slice(0, 3000) : '' };
}

const OWNER_LANG = { ar: 'Arabic', de: 'German', en: 'English', tr: 'Turkish' };

/** `goal`: what the owner wants to say, in their own words and language. `lang`: the language the e-mail is written in. */
export async function writeReply(block, { goal, lang, ownerLang }, req) {
  const { place } = whereAbout();
  const c = getSettings().company || {};
  const signature = [c.owner, c.name, [c.street, [c.zip, c.city].filter(Boolean).join(' ')].filter(Boolean).join(', '), c.phone, c.email].filter(Boolean).join('\n');
  const json = await callClaude({
    feature: 'reply',
    model: MODEL,
    req,
    max_tokens: 2500,
    system: `You write a business e-mail for a small company in ${place} that answers the attached document. Today is ${todayLocal()}. `
      + `Write the e-mail in ${LANGS[lang]}: formal, polite, short and concrete, the way a careful office would write it there. `
      + 'Quote the reference numbers, dates, amounts and names exactly as they are in the document. '
      + 'Say only what the owner asked for. Never invent facts, reasons, dates or amounts; where the owner has to add something, put it in square brackets like [Datum]. '
      + 'Do not admit a fault and do not give up a right unless the owner asked for exactly that. Do not threaten. Do not cite laws or paragraphs unless the owner named them. '
      + `End with this signature exactly:\n${signature || '[Name, Firma]'}\n`
      + `Write the explanation for the owner in ${OWNER_LANG[ownerLang] || 'Arabic'}. If the document names a deadline for an answer, an objection or a payment, name that date in the explanation.`,
    tools: [REPLY_TOOL],
    tool_choice: { type: 'tool', name: 'save_reply' },
    messages: [{ role: 'user', content: [block, { type: 'text', text: `What the owner wants to say (in their own words):\n${goal}` }] }],
  });
  const use = (json.content || []).find((c2) => c2.type === 'tool_use' && c2.name === 'save_reply');
  const r = use ? cleanReply(use.input) : null;
  if (!r || !r.body) throw new HttpError(502, 'ما قدر الذكاء الاصطناعي يكتب الرد، جرّب مرة تانية');
  return r;
}

export const aiRouter = Router();

/** A receipt that is being entered (not stored yet): the AI reads it and the form fills itself in. */
aiRouter.post('/ai/receipt', zbonUpload.single('file'), wrap(async (req, res) => {
  const tmp = req.file?.path;
  try {
    if (!tmp) throw new HttpError(400, 'صوّر الإيصال أو ارفعه');
    const type = await fileTypeFromFile(tmp).catch(() => null);
    let block;
    if (type?.mime === 'application/pdf') {
      block = { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: fs.readFileSync(tmp).toString('base64') } };
    } else if (['image/jpeg', 'image/png', 'image/webp'].includes(type?.mime)) {
      block = { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: (await imageForAi(fs.readFileSync(tmp))).toString('base64') } };
    } else {
      throw new HttpError(400, 'الذكاء الاصطناعي بيقرا صور أو PDF بس');
    }
    res.json(await readReceipt(block, req));
  } finally {
    if (tmp && path.dirname(path.resolve(tmp)) === path.resolve(TMP_DIR)) fs.rmSync(tmp, { force: true });
  }
}));

/** The answer to a document, written in the company's name. Nothing is sent: the owner reads, changes and sends it. */
aiRouter.post('/ai/reply', wrap(async (req, res) => {
  const source = req.body?.source === 'file' ? 'file' : 'document';
  const id = Number(req.body?.id);
  const goal = typeof req.body?.goal === 'string' ? req.body.goal.trim().slice(0, 1500) : '';
  if (goal.length < 3) throw new HttpError(400, 'اكتب بكلمتين شو بدك تقول بالرد');
  const lang = LANGS[req.body?.lang] ? req.body.lang : 'de';
  const ownerLang = OWNER_LANG[req.body?.ownerLang] ? req.body.ownerLang : 'ar';
  const f = sourceFile(source, id);
  const block = await fileBlock(f.storedName, f.mime);
  const r = await withAiDoc(req, source, id, () => writeReply(block, { goal, lang, ownerLang }, req));
  res.json(r);
}));


aiRouter.post('/ai/zbon', zbonUpload.single('file'), wrap(async (req, res) => {
  const tmp = req.file?.path;
  try {
    if (!tmp) throw new HttpError(400, 'صوّر تقرير آخر النهار أو ارفعه PDF');
    const type = await fileTypeFromFile(tmp).catch(() => null);
    let block;
    if (type?.mime === 'application/pdf') {
      block = { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: fs.readFileSync(tmp).toString('base64') } };
    } else if (['image/jpeg', 'image/png', 'image/webp'].includes(type?.mime)) {
      block = { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: (await imageForAi(fs.readFileSync(tmp))).toString('base64') } };
    } else {
      throw new HttpError(400, 'الذكاء الاصطناعي بيقرا صور أو PDF بس');
    }
    res.json(await readClosing(block, req));
  } finally {
    if (tmp && path.dirname(path.resolve(tmp)) === path.resolve(TMP_DIR)) fs.rmSync(tmp, { force: true });
  }
}));

aiRouter.get('/ai/usage', (req, res) => {
  const u = aiUsageThisMonth(req.tenant.id);
  res.json({
    enabled: aiEnabled(),
    tokensUsed: u.input + u.output,
    tokensLimit: MONTHLY_TOKENS,
    requests: u.requests,
    requestsToday: aiRequestsToday(req.tenant.id),
    dailyLimit: DAILY_REQUESTS,
    languages: Object.keys(LANGS),
    docsLimit: aiDocLimit(req.tenant),
    docsUsed: aiDocLimit(req.tenant) === null ? null : aiDocsUsed(),
  });
});

aiRouter.get('/ai/translation', wrap((req, res) => {
  const source = req.query.source === 'file' ? 'file' : 'document';
  const lang = LANGS[req.query.lang] ? req.query.lang : 'ar';
  const row = db.prepare('SELECT text, truncated, created_at FROM translations WHERE source_type = ? AND source_id = ? AND lang = ?')
    .get(source, Number(req.query.id), lang);
  res.json(row ? { ...row, truncated: !!row.truncated } : null);
}));

aiRouter.post('/ai/translate', wrap(async (req, res) => {
  const source = req.body?.source === 'file' ? 'file' : 'document';
  const id = Number(req.body?.id);
  const lang = LANGS[req.body?.lang] ? req.body.lang : null;
  if (!lang) throw new HttpError(400, 'اختار لغة الترجمة');
  const cached = db.prepare('SELECT text, truncated FROM translations WHERE source_type = ? AND source_id = ? AND lang = ?').get(source, id, lang);
  if (cached && !req.body?.again) return res.json({ text: cached.text, truncated: !!cached.truncated, cached: true });
  const f = sourceFile(source, id);
  const block = await fileBlock(f.storedName, f.mime);
  const t = await withAiDoc(req, source, id, () => translateFile(block, lang, req));
  db.prepare(`INSERT INTO translations (source_type, source_id, lang, text, truncated) VALUES (?,?,?,?,?)
    ON CONFLICT(source_type, source_id, lang) DO UPDATE SET text = excluded.text, truncated = excluded.truncated, created_at = datetime('now')`)
    .run(source, id, lang, t.text, t.truncated ? 1 : 0);
  res.json({ ...t, cached: false });
}));

aiRouter.post('/ai/chat', wrap(async (req, res) => {
  const source = req.body?.source === 'file' ? 'file' : 'document';
  const history = Array.isArray(req.body?.messages) ? req.body.messages : [];
  const clean = history
    .filter((m) => (m?.role === 'user' || m?.role === 'assistant') && typeof m.content === 'string' && m.content.trim())
    .map((m) => ({ role: m.role, content: m.content.slice(0, 4000) }));
  if (!clean.length || clean[clean.length - 1].role !== 'user') throw new HttpError(400, 'اكتب سؤالك');
  const f = sourceFile(source, req.body?.id);
  const block = await fileBlock(f.storedName, f.mime);
  res.json({ answer: await withAiDoc(req, source, req.body?.id, () => askAboutFile(block, clean, req)) });
}));
