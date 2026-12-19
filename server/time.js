// Working time. Workers clock in and out on their phone; the moment and the place of the two taps are checked
// against the site they work at. Between the taps the phone only tells whether the worker is still at the site:
// "left" and "came back" are kept with their time, and stretches without any signal — never where the worker went,
// and nothing outside working time. The office sees who works where right now, plans who goes where, corrects
// shifts (always with a reason, the change is kept) and turns the hours into the pay list and into invoices.
import crypto from 'node:crypto';
import { Router } from 'express';
import PDFDocument from 'pdfkit';
import QRCode from 'qrcode';
import { db, tx, runInTenant } from './db.js';
import { getTenant, accessOf, pdb } from './platform.js';
import { hasFeature } from './plans.js';
import { getSettings, saveSettings } from './settings.js';
import { utcToLocal, localToUtcIso } from './reminders.js';
import { pushToTenantL, APP_URL, APP_NAME } from './notify.js';
import { buildFromBody, insertInvoice } from './invoices.js';
import { renderTablePdf } from './pdf/table.js';
import { registerFonts, pdfToBuffer, safeHex } from './pdf/common.js';
import { HttpError, wrap, str, assertDate, assertYm, monthRange, todayLocal, addDays, toCents, csvEscape, audit, isDate } from './util.js';

export const timeRouter = Router();

/** Version of the notice a worker reads before the first shift. A new text asks everybody again. */
export const TIME_NOTICE_VERSION = '2026-12';
/** Minutes without any sign of the phone during a shift that count as "no signal". */
const GAP_MINUTES = Math.max(5, Number(process.env.TIME_GAP_MINUTES || 15));
const MONTHS_DE = ['Januar', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember'];
const monthLabel = (ym) => `${MONTHS_DE[Number(ym.slice(5, 7)) - 1]} ${ym.slice(0, 4)}`;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const LOCAL_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/;

const cfg = () => getSettings().time;
const nowIso = () => new Date().toISOString();
const fullName = (e) => `${e.first_name || ''} ${e.last_name || ''}`.trim();
const hoursText = (min) => `${Math.floor(min / 60)}:${String(min % 60).padStart(2, '0')}`;
const hoursNum = (min) => Math.round((min / 60) * 100) / 100;
const fmtDe = (d) => `${d.slice(8, 10)}.${d.slice(5, 7)}.${d.slice(0, 4)}`;
/** 1 = Monday … 7 = Sunday */
const weekdayOf = (date) => new Date(`${date}T00:00:00Z`).getUTCDay() || 7;

/** Metres between two points on the earth. */
export function distance(lat1, lng1, lat2, lng2) {
  const R = 6371000;
  const rad = (x) => (x * Math.PI) / 180;
  const dLat = rad(lat2 - lat1);
  const dLng = rad(lng2 - lng1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(dLng / 2) ** 2;
  return Math.round(2 * R * Math.asin(Math.min(1, Math.sqrt(a))));
}

function positionOf(body) {
  const lat = Number(body?.lat);
  const lng = Number(body?.lng);
  if (body?.lat === undefined || body?.lat === null || body?.lat === '' || !Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  if (Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
  const acc = Number(body?.acc);
  // `mock`: the phone itself says this position comes from an app that fakes it
  return { lat, lng, acc: Number.isFinite(acc) && acc >= 0 ? Math.min(Math.round(acc), 100000) : null, mock: body?.mock === true };
}

/**
 * Was the tap at the site? The code hanging at the site proves it; otherwise the phone's position does, with what
 * the phone says about its own precision on top of the site's radius (inside buildings positions drift), at most
 * 100 m of it. ok: 1 = at the site, 0 = away, null = unknown (no position, or the site has none).
 */
function checkPlace(site, pos, qrOk) {
  const dist = site && site.lat !== null && site.lng !== null && pos ? distance(site.lat, site.lng, pos.lat, pos.lng) : null;
  if (qrOk) return { ok: 1, dist, method: 'qr' };
  // a position made up by an app does not prove anything
  if (pos?.mock) return { ok: 0, dist, method: 'mock' };
  if (dist === null) return { ok: null, dist: null, method: pos ? 'gps' : 'none' };
  return { ok: dist <= site.radius_m + Math.min(pos.acc ?? 0, 100) ? 1 : 0, dist, method: 'gps' };
}

function breakFor(grossMin, rules) {
  let b = 0;
  for (const r of rules || []) if (grossMin > Number(r.after)) b = Math.max(b, Number(r.minutes) || 0);
  return Math.min(b, grossMin);
}

/** Minutes of a shift up to `endIso`: all of it, away from the site, without signal, and the break by its length. */
function measure(shift, endIso, c = cfg()) {
  const start = Date.parse(shift.started_at);
  const end = Math.max(start, Date.parse(endIso));
  const gross = Math.round((end - start) / 60_000);
  let away = 0;
  let gap = 0;
  let leftAt = null;
  for (const e of db.prepare('SELECT kind, at, until FROM shift_events WHERE shift_id = ? ORDER BY at, id').all(shift.id)) {
    const at = Math.min(end, Math.max(start, Date.parse(e.at)));
    if (e.kind === 'left') leftAt ??= at;
    else if (e.kind === 'returned' && leftAt !== null) { away += at - leftAt; leftAt = null; }
    else if (e.kind === 'gap') gap += Math.max(0, Math.min(end, Date.parse(e.until || e.at)) - at);
  }
  if (leftAt !== null) away += end - leftAt;
  return { gross, away: Math.min(gross, Math.round(away / 60_000)), gap: Math.min(gross, Math.round(gap / 60_000)), brk: breakFor(gross, c.breaks) };
}

/** Ends a shift at `endIso` and works out the paid minutes: everything minus the break minus what is taken off. */
function closeShift(shift, endIso, { status = 'closed', end = {}, keepBreak = false, keepDeduct = false } = {}) {
  const c = cfg();
  const m = measure(shift, endIso, c);
  const brk = keepBreak ? Math.min(shift.break_min, m.gross) : m.brk;
  const deduct = keepDeduct ? Math.min(shift.deduct_min, m.gross) : c.deductAway ? m.away : 0;
  const minutes = Math.max(0, m.gross - brk - deduct);
  db.prepare(`UPDATE shifts SET ended_at = ?, status = ?, break_min = ?, away_min = ?, gap_min = ?, deduct_min = ?, minutes = ?,
    end_lat = ?, end_lng = ?, end_acc = ?, end_dist = ?, end_ok = ?, end_method = ? WHERE id = ?`)
    .run(new Date(Math.max(Date.parse(shift.started_at), Date.parse(endIso))).toISOString(), status, brk, m.away, m.gap, deduct, minutes,
      end.lat ?? null, end.lng ?? null, end.acc ?? null, end.dist ?? null, end.ok ?? null, end.method ?? null, shift.id);
  return db.prepare('SELECT * FROM shifts WHERE id = ?').get(shift.id);
}

/** After a correction: break, absence and paid minutes from the (new) start and end. */
function recompute(id, { keepBreak = true, keepDeduct = true } = {}) {
  const s = db.prepare('SELECT * FROM shifts WHERE id = ?').get(id);
  if (!s || !s.ended_at) return s;
  return closeShift(s, s.ended_at, { status: s.status, keepBreak, keepDeduct, end: { lat: s.end_lat, lng: s.end_lng, acc: s.end_acc, dist: s.end_dist, ok: s.end_ok, method: s.end_method } });
}

const SHIFT_SELECT = `SELECT s.*, e.first_name, e.last_name, si.name AS site_name, si.radius_m, si.client_id, c.company AS client_company, c.contact AS client_contact
  FROM shifts s JOIN employees e ON e.id = s.employee_id LEFT JOIN sites si ON si.id = s.site_id LEFT JOIN clients c ON c.id = si.client_id`;

/** What the phone last said while the shift is running. */
function liveState(s, c, now) {
  if (s.status !== 'open') return null;
  const last = Date.parse(s.last_ping_at || s.started_at);
  const silent = Math.round((now - last) / 60_000);
  let state = 'inside';
  if (!c.watch) state = 'off';
  else if (silent > GAP_MINUTES) state = 'nosignal';
  else if (s.inside === 0) state = 'outside';
  else if (s.inside === null || s.inside === undefined) state = s.start_ok === 1 ? 'inside' : 'unknown';
  return { state, silent, lastPing: s.last_ping_at };
}

function present(s, { c = cfg(), now = Date.now(), coords = true } = {}) {
  const running = s.status === 'open';
  const m = running ? measure(s, new Date(now).toISOString(), c) : null;
  const flags = [];
  if (s.source === 'manual') flags.push('manual');
  else {
    if (s.start_method === 'mock' || s.end_method === 'mock') flags.push('mock');
    if (s.start_ok === 0) flags.push('start_far');
    else if (s.start_ok === null) flags.push('start_unknown');
    if (!running && s.status !== 'auto') {
      if (s.end_ok === 0) flags.push('end_far');
      else if (s.end_ok === null) flags.push('end_unknown');
    }
  }
  if ((m ? m.away : s.away_min) > 0) flags.push('away');
  if ((m ? m.gap : s.gap_min) > 0) flags.push('gap');
  if (s.status === 'auto') flags.push('auto');
  if (s.edited_at) flags.push('edited');
  return {
    id: s.id,
    employee_id: s.employee_id,
    employee: fullName(s),
    site_id: s.site_id,
    site: s.site_name || '',
    client_id: s.client_id ?? null,
    client: s.client_company || s.client_contact || '',
    day: s.day,
    started_at: s.started_at,
    ended_at: s.ended_at,
    start_local: utcToLocal(Date.parse(s.started_at)),
    end_local: s.ended_at ? utcToLocal(Date.parse(s.ended_at)) : null,
    start: { ok: s.start_ok, dist: s.start_dist, method: s.start_method, ...(coords ? { lat: s.start_lat, lng: s.start_lng, acc: s.start_acc } : {}) },
    end: s.ended_at ? { ok: s.end_ok, dist: s.end_dist, method: s.end_method, ...(coords ? { lat: s.end_lat, lng: s.end_lng, acc: s.end_acc } : {}) } : null,
    gross_min: m ? m.gross : Math.round((Date.parse(s.ended_at) - Date.parse(s.started_at)) / 60_000),
    break_min: m ? m.brk : s.break_min,
    away_min: m ? m.away : s.away_min,
    gap_min: m ? m.gap : s.gap_min,
    deduct_min: s.deduct_min,
    minutes: m ? Math.max(0, m.gross - m.brk) : s.minutes ?? 0,
    status: s.status,
    monitor: s.monitor,
    live: liveState(s, c, now),
    source: s.source,
    note: s.note,
    flags,
    invoice_id: s.invoice_id ?? null,
    radius: s.radius_m ?? null,
  };
}

const eventsOf = (id) => db.prepare('SELECT kind, at, until FROM shift_events WHERE shift_id = ? ORDER BY at, id').all(id)
  .map((e) => ({ kind: e.kind, at: e.at, until: e.until, at_local: utcToLocal(Date.parse(e.at)), until_local: e.until ? utcToLocal(Date.parse(e.until)) : null }));

// ───────────── Sites ─────────────

function publicSite(s, { secret = false } = {}) {
  return {
    id: s.id, client_id: s.client_id, client: s.client_company || s.client_contact || '', name: s.name, street: s.street, zip: s.zip, city: s.city,
    address: [s.street, `${s.zip} ${s.city}`.trim()].filter(Boolean).join(', '),
    lat: s.lat, lng: s.lng, radius_m: s.radius_m, rate_cents: s.rate_cents, notes: s.notes, active: !!s.active,
    ...(secret ? { qr_link: `${APP_URL}/t/s/${s.qr_token}` } : {}),
  };
}
const SITE_SELECT = 'SELECT s.*, c.company AS client_company, c.contact AS client_contact FROM sites s LEFT JOIN clients c ON c.id = s.client_id';
function getSite(id) {
  const s = /^\d+$/.test(String(id)) ? db.prepare(`${SITE_SELECT} WHERE s.id = ? AND s.deleted_at IS NULL`).get(Number(id)) : null;
  if (!s) throw new HttpError(404, 'موقع الشغل مو موجود');
  return s;
}

function siteFromBody(b, old = {}) {
  const name = b.name !== undefined ? str(b.name, 120) : old.name || '';
  if (name.length < 2) throw new HttpError(400, 'اكتب اسم موقع الشغل');
  let client_id = b.client_id !== undefined ? (b.client_id ? Number(b.client_id) : null) : old.client_id ?? null;
  if (client_id && !db.prepare('SELECT 1 FROM clients WHERE id = ?').get(client_id)) client_id = null;
  const coord = (v, max) => {
    if (v === undefined) return undefined;
    if (v === null || v === '') return null;
    const n = Number(String(v).replace(',', '.'));
    if (!Number.isFinite(n) || Math.abs(n) > max) throw new HttpError(400, 'إحداثيات الموقع مو صحيحة');
    return Math.round(n * 1e6) / 1e6;
  };
  const lat = coord(b.lat, 90);
  const lng = coord(b.lng, 180);
  const hasLat = lat === undefined ? old.lat ?? null : lat;
  const hasLng = lng === undefined ? old.lng ?? null : lng;
  if ((hasLat === null) !== (hasLng === null)) throw new HttpError(400, 'إحداثيات الموقع مو صحيحة');
  let radius = b.radius_m !== undefined ? Math.round(Number(b.radius_m)) : old.radius_m ?? cfg().radius;
  if (!Number.isFinite(radius)) radius = cfg().radius;
  radius = Math.min(2000, Math.max(30, radius));
  const rate = b.rate !== undefined ? (b.rate === '' || b.rate === null ? null : Math.abs(toCents(b.rate))) : old.rate_cents ?? null;
  return {
    name, client_id, lat: hasLat, lng: hasLng, radius_m: radius, rate_cents: rate,
    street: b.street !== undefined ? str(b.street, 120) : old.street || '',
    zip: b.zip !== undefined ? str(b.zip, 12) : old.zip || '',
    city: b.city !== undefined ? str(b.city, 80) : old.city || '',
    notes: b.notes !== undefined ? str(b.notes, 1000) : old.notes || '',
    active: b.active !== undefined ? (b.active ? 1 : 0) : old.active ?? 1,
  };
}

timeRouter.get('/time/sites', (req, res) => {
  const rows = db.prepare(`${SITE_SELECT} WHERE s.deleted_at IS NULL ORDER BY s.active DESC, s.name COLLATE NOCASE`).all();
  res.json(rows.map((s) => publicSite(s)));
});

timeRouter.post('/time/sites', wrap((req, res) => {
  const d = siteFromBody(req.body || {});
  const info = db.prepare(`INSERT INTO sites (client_id, name, street, zip, city, lat, lng, radius_m, qr_token, rate_cents, notes, active)
    VALUES (@client_id, @name, @street, @zip, @city, @lat, @lng, @radius_m, @qr_token, @rate_cents, @notes, @active)`)
    .run({ ...d, qr_token: crypto.randomBytes(12).toString('base64url') });
  audit(req, 'create', 'site', Number(info.lastInsertRowid), d.name);
  res.json(publicSite(getSite(info.lastInsertRowid), { secret: true }));
}));

timeRouter.get('/time/sites/:id', wrap(async (req, res) => {
  const s = getSite(req.params.id);
  const out = publicSite(s, { secret: true });
  out.qr = await QRCode.toDataURL(out.qr_link, { errorCorrectionLevel: 'M', margin: 1, width: 440 });
  res.json(out);
}));

timeRouter.put('/time/sites/:id', wrap((req, res) => {
  const old = getSite(req.params.id);
  const d = siteFromBody(req.body || {}, old);
  db.prepare(`UPDATE sites SET client_id=@client_id, name=@name, street=@street, zip=@zip, city=@city, lat=@lat, lng=@lng, radius_m=@radius_m,
    rate_cents=@rate_cents, notes=@notes, active=@active, updated_at=datetime('now') WHERE id=@id`).run({ ...d, id: old.id });
  audit(req, 'update', 'site', old.id, d.name);
  res.json(publicSite(getSite(old.id), { secret: true }));
}));

/** A site with shifts stays in the records (switched off); one that was never used goes away. */
timeRouter.delete('/time/sites/:id', wrap((req, res) => {
  const s = getSite(req.params.id);
  tx(() => {
    db.prepare("UPDATE assignments SET deleted_at = datetime('now') WHERE site_id = ? AND deleted_at IS NULL").run(s.id);
    db.prepare("UPDATE sites SET deleted_at = datetime('now'), active = 0 WHERE id = ?").run(s.id);
  });
  audit(req, 'delete', 'site', s.id, s.name);
  res.json({ ok: true });
}));

/** The code that hangs at the site: one page to print. Scanning it proves the worker stands there. */
timeRouter.get('/time/sites/:id/qr.pdf', wrap(async (req, res) => {
  const s = getSite(req.params.id);
  const settings = getSettings();
  const png = await QRCode.toBuffer(`${APP_URL}/t/s/${s.qr_token}`, { errorCorrectionLevel: 'Q', margin: 2, width: 900 });
  const doc = new PDFDocument({ size: 'A4', margin: 50, info: { Title: `QR-Code ${s.name}`, Creator: APP_NAME } });
  registerFonts(doc, 'inter');
  const accent = safeHex(settings.invoice?.accentColor);
  const W = 595.28 - 100;
  doc.font('B').fontSize(13).fillColor('#4b5563').text(settings.company.name || '', 50, 60, { width: W, align: 'center' });
  doc.font('B').fontSize(30).fillColor(accent).text(s.name, 50, 95, { width: W, align: 'center' });
  const addr = [s.street, `${s.zip} ${s.city}`.trim()].filter(Boolean).join(', ');
  if (addr) doc.font('R').fontSize(12).fillColor('#4b5563').text(addr, 50, doc.y + 4, { width: W, align: 'center' });
  const size = 330;
  const top = Math.max(doc.y + 30, 220);
  doc.image(png, (595.28 - size) / 2, top, { width: size, height: size });
  let y = top + size + 30;
  doc.font('B').fontSize(20).fillColor('#111827').text('Arbeitsbeginn und Arbeitsende', 50, y, { width: W, align: 'center' });
  y = doc.y + 6;
  doc.font('R').fontSize(13).fillColor('#374151').text('Code mit der App scannen – beim Kommen und beim Gehen.', 50, y, { width: W, align: 'center' });
  doc.font('R').fontSize(11).fillColor('#6b7280').text('Scan this code with the app when you start and when you finish.', 50, doc.y + 6, { width: W, align: 'center' });
  doc.font('R').fontSize(8).fillColor('#9ca3af').text('Bitte nicht entfernen. Der Code gilt nur für diesen Einsatzort.', 50, 780, { width: W, align: 'center' });
  const buf = await pdfToBuffer(doc);
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `inline; filename="QR-${encodeURIComponent(s.name.replace(/[^\w\- ]+/g, '').trim() || 'Einsatzort')}.pdf"`);
  res.send(buf);
}));

// An address → its position. The search runs on the server (the browser never talks to the map service) and sends
// the site's address only. GEOCODE_URL=off switches it off; the position can always be set on the spot instead.
let lastGeocode = 0;
timeRouter.post('/time/geocode', wrap(async (req, res) => {
  const base = process.env.GEOCODE_URL === undefined ? 'https://nominatim.openstreetmap.org' : String(process.env.GEOCODE_URL).replace(/\/+$/, '');
  if (!base || base === 'off') throw new HttpError(404, 'البحث عن العنوان مو مفعّل. حدّد الموقع وأنت واقف فيه');
  const q = [str(req.body?.street, 120), `${str(req.body?.zip, 12)} ${str(req.body?.city, 80)}`.trim(), str(req.body?.country, 60)].filter(Boolean).join(', ');
  if (q.length < 5) throw new HttpError(400, 'اكتب العنوان أول');
  // the public service asks for one request per second at most
  const wait = lastGeocode + 1100 - Date.now();
  lastGeocode = Math.max(Date.now(), lastGeocode + 1100);
  if (wait > 0) await new Promise((r) => setTimeout(r, Math.min(wait, 5000)));
  let list;
  try {
    const r = await fetch(`${base}/search?format=jsonv2&limit=1&addressdetails=0&q=${encodeURIComponent(q)}`, {
      headers: { 'User-Agent': `${APP_NAME} (${process.env.SUPPORT_EMAIL || APP_URL})`, 'Accept-Language': 'de' },
      signal: AbortSignal.timeout(8000),
    });
    if (!r.ok) throw new Error(`status ${r.status}`);
    list = await r.json();
  } catch (e) {
    console.error('[geocode]', e.message);
    throw new HttpError(502, 'ما قدرنا نلاقي العنوان هلق. جرّب بعد شوي أو حدّد الموقع وأنت واقف فيه');
  }
  const hit = Array.isArray(list) ? list[0] : null;
  const lat = Number(hit?.lat);
  const lng = Number(hit?.lon);
  if (!hit || !Number.isFinite(lat) || !Number.isFinite(lng)) throw new HttpError(404, 'ما لقينا هالعنوان. تأكد منه أو حدّد الموقع وأنت واقف فيه');
  res.json({ lat: Math.round(lat * 1e6) / 1e6, lng: Math.round(lng * 1e6) / 1e6, label: str(hit.display_name, 200) });
}));

// ───────────── The plan: who works where on which days ─────────────

const ASSIGN_SELECT = `SELECT a.*, e.first_name, e.last_name, si.name AS site_name, si.street, si.zip, si.city, si.lat, si.lng, si.radius_m, si.active AS site_active
  FROM assignments a JOIN employees e ON e.id = a.employee_id JOIN sites si ON si.id = a.site_id
  WHERE a.deleted_at IS NULL AND e.deleted_at IS NULL AND si.deleted_at IS NULL`;

function presentAssignment(a) {
  return {
    id: a.id, employee_id: a.employee_id, employee: fullName(a), site_id: a.site_id, site: a.site_name,
    address: [a.street, `${a.zip} ${a.city}`.trim()].filter(Boolean).join(', '),
    kind: a.kind, weekdays: a.weekdays ? a.weekdays.split(',').map(Number) : [], date: a.date,
    start_time: a.start_time, end_time: a.end_time, valid_from: a.valid_from, valid_to: a.valid_to, note: a.note,
  };
}

/** The plan lines that fall on a day (optionally of one employee), earliest first. */
function assignmentsOn(date, employeeId = null) {
  const wd = String(weekdayOf(date));
  return db.prepare(`${ASSIGN_SELECT} ${employeeId ? 'AND a.employee_id = @emp' : ''} AND si.active = 1 AND (
      (a.kind = 'once' AND a.date = @date)
      OR (a.kind = 'weekly' AND (',' || a.weekdays || ',') LIKE '%,' || @wd || ',%'
          AND (a.valid_from IS NULL OR a.valid_from <= @date) AND (a.valid_to IS NULL OR a.valid_to >= @date)))
    ORDER BY a.start_time, a.id`).all({ date, wd, ...(employeeId ? { emp: employeeId } : {}) });
}

function assignmentFromBody(b, old = {}) {
  const employee_id = Number(b.employee_id ?? old.employee_id);
  const site_id = Number(b.site_id ?? old.site_id);
  if (!db.prepare('SELECT 1 FROM employees WHERE id = ? AND deleted_at IS NULL').get(employee_id)) throw new HttpError(400, 'اختار الموظف');
  if (!db.prepare('SELECT 1 FROM sites WHERE id = ? AND deleted_at IS NULL').get(site_id)) throw new HttpError(400, 'اختار موقع الشغل');
  const kind = (b.kind ?? old.kind) === 'once' ? 'once' : 'weekly';
  const start_time = str(b.start_time ?? old.start_time, 5);
  const end_time = str(b.end_time ?? old.end_time, 5);
  if (!TIME_RE.test(start_time) || !TIME_RE.test(end_time)) throw new HttpError(400, 'وقت البداية أو النهاية مو صحيح');
  if (start_time === end_time) throw new HttpError(400, 'وقت البداية والنهاية نفس الشي');
  let weekdays = '';
  let date = null;
  if (kind === 'weekly') {
    const raw = b.weekdays ?? (old.weekdays ? String(old.weekdays).split(',') : []);
    const days = [...new Set((Array.isArray(raw) ? raw : []).map(Number).filter((n) => n >= 1 && n <= 7))].sort();
    if (!days.length) throw new HttpError(400, 'اختار يوم واحد على الأقل');
    weekdays = days.join(',');
  } else {
    date = assertDate(String(b.date ?? old.date ?? ''), 'date');
  }
  const opt = (k) => { const v = b[k] !== undefined ? b[k] : old[k]; return v ? assertDate(String(v), k) : null; };
  const valid_from = kind === 'weekly' ? opt('valid_from') : null;
  const valid_to = kind === 'weekly' ? opt('valid_to') : null;
  if (valid_from && valid_to && valid_to < valid_from) throw new HttpError(400, 'تاريخ النهاية قبل البداية');
  return { employee_id, site_id, kind, weekdays, date, start_time, end_time, valid_from, valid_to, note: str(b.note ?? old.note, 300) };
}

timeRouter.get('/time/assignments', (req, res) => {
  res.json(db.prepare(`${ASSIGN_SELECT} ORDER BY e.last_name COLLATE NOCASE, e.first_name COLLATE NOCASE, a.start_time`).all().map(presentAssignment));
});

/** The plan of the days from..to (at most 31): each line on each of its days. */
timeRouter.get('/time/plan', wrap((req, res) => {
  const from = assertDate(String(req.query.from || todayLocal()), 'from');
  const to = req.query.to ? assertDate(String(req.query.to), 'to') : addDays(from, 6);
  const out = [];
  for (let d = from, i = 0; d <= to && i < 31; d = addDays(d, 1), i++) {
    out.push({ date: d, weekday: weekdayOf(d), items: assignmentsOn(d).map(presentAssignment) });
  }
  res.json(out);
}));

timeRouter.post('/time/assignments', wrap((req, res) => {
  const d = assignmentFromBody(req.body || {});
  const info = db.prepare(`INSERT INTO assignments (employee_id, site_id, kind, weekdays, date, start_time, end_time, valid_from, valid_to, note)
    VALUES (@employee_id, @site_id, @kind, @weekdays, @date, @start_time, @end_time, @valid_from, @valid_to, @note)`).run(d);
  audit(req, 'create', 'assignment', Number(info.lastInsertRowid));
  res.json(presentAssignment(db.prepare(`${ASSIGN_SELECT} AND a.id = ?`).get(Number(info.lastInsertRowid))));
}));

timeRouter.put('/time/assignments/:id', wrap((req, res) => {
  const old = db.prepare('SELECT * FROM assignments WHERE id = ? AND deleted_at IS NULL').get(Number(req.params.id) || 0);
  if (!old) throw new HttpError(404, 'غير موجود');
  const d = assignmentFromBody(req.body || {}, old);
  db.prepare(`UPDATE assignments SET employee_id=@employee_id, site_id=@site_id, kind=@kind, weekdays=@weekdays, date=@date, start_time=@start_time,
    end_time=@end_time, valid_from=@valid_from, valid_to=@valid_to, note=@note WHERE id=@id`).run({ ...d, id: old.id });
  res.json(presentAssignment(db.prepare(`${ASSIGN_SELECT} AND a.id = ?`).get(old.id)));
}));

timeRouter.delete('/time/assignments/:id', wrap((req, res) => {
  const r = db.prepare("UPDATE assignments SET deleted_at = datetime('now') WHERE id = ? AND deleted_at IS NULL").run(Number(req.params.id) || 0);
  if (!r.changes) throw new HttpError(404, 'غير موجود');
  res.json({ ok: true });
}));

// ───────────── Housekeeping ─────────────

/** Shifts nobody ended: closed at the last sign of the phone (or the planned end), and marked for the office. */
export function closeStaleShifts(now = Date.now()) {
  const c = cfg();
  const limit = Math.max(1, Number(c.autoCloseHours) || 14) * 3600_000;
  const open = db.prepare("SELECT * FROM shifts WHERE status = 'open' AND deleted_at IS NULL").all().filter((s) => now - Date.parse(s.started_at) > limit);
  for (const s of open) {
    let end = s.last_ping_at && s.last_ping_at > s.started_at ? s.last_ping_at : null;
    if (!end && s.assignment_id) {
      const a = db.prepare('SELECT start_time, end_time FROM assignments WHERE id = ?').get(s.assignment_id);
      if (a) {
        const day = a.end_time > a.start_time ? s.day : addDays(s.day, 1);
        const planned = localToUtcIso(`${day}T${a.end_time}`);
        if (planned > s.started_at) end = planned;
      }
    }
    closeShift(s, end || s.started_at, { status: 'auto' });
  }
  return open.length;
}

/** The coordinates of start and end are erased after the months the company set; the times stay. */
export function eraseOldPositions() {
  const months = Math.min(120, Math.max(1, Number(cfg().keepLocationMonths) || 6));
  const before = addDays(todayLocal(), -Math.round(months * 30.44));
  return db.prepare(`UPDATE shifts SET start_lat = NULL, start_lng = NULL, start_acc = NULL, end_lat = NULL, end_lng = NULL, end_acc = NULL
    WHERE day < ? AND (start_lat IS NOT NULL OR end_lat IS NOT NULL)`).run(before).changes;
}

// ───────────── The board: who is working where right now ─────────────

timeRouter.get('/time/now', wrap((req, res) => {
  closeStaleShifts();
  const c = cfg();
  const now = Date.now();
  const today = todayLocal();
  const nowLocal = utcToLocal(now);
  const open = db.prepare(`${SHIFT_SELECT} WHERE s.status = 'open' AND s.deleted_at IS NULL ORDER BY s.started_at`).all();
  const todays = db.prepare(`${SHIFT_SELECT} WHERE s.day = ? AND s.deleted_at IS NULL ORDER BY s.started_at`).all(today);
  const working = open.map((s) => ({ ...present(s, { c, now }), events: eventsOf(s.id) }));
  const plan = assignmentsOn(today).map((a) => {
    const mine = todays.filter((s) => s.employee_id === a.employee_id && s.site_id === a.site_id);
    const running = mine.find((s) => s.status === 'open');
    const startLocal = `${today}T${a.start_time}`;
    const endLocal = `${a.end_time > a.start_time ? today : addDays(today, 1)}T${a.end_time}`;
    let status = 'upcoming';
    if (running) status = 'working';
    else if (mine.length) status = 'done';
    else if (nowLocal > endLocal) status = 'missed';
    else if (Date.parse(localToUtcIso(nowLocal)) - Date.parse(localToUtcIso(startLocal)) > 10 * 60_000) status = 'late';
    return { ...presentAssignment(a), status, shift_id: (running || mine[0])?.id ?? null };
  });
  const done = todays.filter((s) => s.status !== 'open').map((s) => present(s, { c, now }));
  res.json({
    today, now: nowLocal, watch: !!c.watch,
    working, plan, done,
    counts: {
      working: working.length,
      outside: working.filter((w) => w.live?.state === 'outside').length,
      nosignal: working.filter((w) => w.live?.state === 'nosignal').length,
      late: plan.filter((p) => p.status === 'late' || p.status === 'missed').length,
      flagged: [...working, ...done].filter((s) => s.flags.some((f) => ['start_far', 'end_far', 'away', 'gap', 'auto'].includes(f))).length,
    },
  });
}));

/** The names the pickers of this section need (also for a team member who may not open the staff files or the customers). */
timeRouter.get('/time/options', (req, res) => {
  const today = todayLocal();
  const apps = new Set(pdb.prepare("SELECT employee_id FROM users WHERE tenant_id = ? AND role = 'worker' AND employee_id IS NOT NULL").all(req.tenant.id).map((r) => r.employee_id));
  res.json({
    employees: db.prepare('SELECT id, first_name, last_name FROM employees WHERE deleted_at IS NULL AND (end_date IS NULL OR end_date >= ?) ORDER BY last_name COLLATE NOCASE, first_name COLLATE NOCASE').all(today)
      .map((e) => ({ id: e.id, name: fullName(e), app: apps.has(e.id) })),
    clients: db.prepare('SELECT id, company, contact FROM clients WHERE archived = 0 ORDER BY company COLLATE NOCASE, contact COLLATE NOCASE').all()
      .map((c) => ({ id: c.id, name: c.company || c.contact || '—' })),
  });
});

// ───────────── The time sheet ─────────────

function listShifts({ from, to, employee, site, client }) {
  const where = ['s.deleted_at IS NULL', 's.day >= @from', 's.day <= @to'];
  const p = { from, to };
  if (employee) { where.push('s.employee_id = @employee'); p.employee = Number(employee); }
  if (site) { where.push('s.site_id = @site'); p.site = Number(site); }
  if (client) { where.push('si.client_id = @client'); p.client = Number(client); }
  return db.prepare(`${SHIFT_SELECT} WHERE ${where.join(' AND ')} ORDER BY s.day DESC, s.started_at DESC`).all(p);
}

timeRouter.get('/time/shifts', wrap((req, res) => {
  const ym = assertYm(String(req.query.month || todayLocal().slice(0, 7)));
  const { start, end } = monthRange(ym);
  const c = cfg();
  const now = Date.now();
  const rows = listShifts({ from: start, to: end, employee: req.query.employee, site: req.query.site, client: req.query.client }).map((s) => present(s, { c, now }));
  const sum = (key, rowsOf) => {
    const m = new Map();
    for (const r of rowsOf) {
      if (r.status === 'open') continue;
      const k = r[`${key}_id`] ?? 0;
      const o = m.get(k) || { id: k, name: r[key] || '—', minutes: 0, shifts: 0 };
      o.minutes += r.minutes;
      o.shifts += 1;
      m.set(k, o);
    }
    return [...m.values()].sort((a, b) => b.minutes - a.minutes);
  };
  res.json({
    month: ym, shifts: rows,
    total_minutes: rows.filter((r) => r.status !== 'open').reduce((a, r) => a + r.minutes, 0),
    by_employee: sum('employee', rows), by_site: sum('site', rows), by_client: sum('client', rows.filter((r) => r.client_id)),
  });
}));

function getShift(id) {
  const s = /^\d+$/.test(String(id)) ? db.prepare(`${SHIFT_SELECT} WHERE s.id = ? AND s.deleted_at IS NULL`).get(Number(id)) : null;
  if (!s) throw new HttpError(404, 'الدوام مو موجود');
  return s;
}

timeRouter.get('/time/shifts/:id', wrap((req, res) => {
  const s = getShift(req.params.id);
  res.json({
    ...present(s),
    events: eventsOf(s.id),
    edits: db.prepare('SELECT at, user_name, change, reason FROM shift_edits WHERE shift_id = ? ORDER BY id DESC').all(s.id),
    site_lat: null, site_lng: null,
    ...(s.site_id ? (({ lat, lng }) => ({ site_lat: lat, site_lng: lng }))(db.prepare('SELECT lat, lng FROM sites WHERE id = ?').get(s.site_id) || {}) : {}),
  });
}));

const reasonOf = (b) => {
  const reason = str(b?.reason, 300);
  if (reason.length < 3) throw new HttpError(400, 'اكتب سبب التعديل');
  return reason;
};
const logEdit = (req, id, change, reason) => {
  db.prepare('INSERT INTO shift_edits (shift_id, user_name, change, reason) VALUES (?,?,?,?)').run(id, str(req.user?.name, 80), str(change, 500), reason);
  db.prepare('UPDATE shifts SET edited_at = ? WHERE id = ?').run(nowIso(), id);
};
function localTime(v, which) {
  const s = String(v || '');
  if (!LOCAL_RE.test(s) || !isDate(s.slice(0, 10)) || !TIME_RE.test(s.slice(11))) throw new HttpError(400, which === 'end' ? 'وقت النهاية مو صحيح' : 'وقت البداية مو صحيح');
  return s;
}

/** A shift written by the office (the worker forgot the phone, the phone was empty …): always with the reason. */
timeRouter.post('/time/shifts', wrap((req, res) => {
  const b = req.body || {};
  const reason = reasonOf(b);
  const employee_id = Number(b.employee_id);
  if (!db.prepare('SELECT 1 FROM employees WHERE id = ? AND deleted_at IS NULL').get(employee_id)) throw new HttpError(400, 'اختار الموظف');
  const site_id = b.site_id ? Number(b.site_id) : null;
  if (site_id && !db.prepare('SELECT 1 FROM sites WHERE id = ? AND deleted_at IS NULL').get(site_id)) throw new HttpError(400, 'اختار موقع الشغل');
  const startLocal = localTime(b.start, 'start');
  const endLocal = localTime(b.end, 'end');
  const started = localToUtcIso(startLocal);
  const ended = localToUtcIso(endLocal);
  if (ended <= started) throw new HttpError(400, 'النهاية لازم تكون بعد البداية');
  if (Date.parse(ended) - Date.parse(started) > 24 * 3600_000) throw new HttpError(400, 'الدوام أطول من ٢٤ ساعة');
  if (started > nowIso()) throw new HttpError(400, 'ما فيك تسجّل دوام بالمستقبل');
  const id = tx(() => {
    const info = db.prepare(`INSERT INTO shifts (employee_id, site_id, day, started_at, start_method, source, status, note)
      VALUES (?,?,?,?, 'manual', 'manual', 'open', ?)`).run(employee_id, site_id, startLocal.slice(0, 10), started, str(b.note, 300));
    const sid = Number(info.lastInsertRowid);
    closeShift(db.prepare('SELECT * FROM shifts WHERE id = ?').get(sid), ended, { end: { method: 'manual' } });
    logEdit(req, sid, 'manuell erfasst', reason);
    return sid;
  });
  audit(req, 'create', 'shift', id, reason);
  res.json(present(getShift(id)));
}));

/** A correction: start, end, break, what is taken off, the site, a note. The old values stay in the change list. */
timeRouter.put('/time/shifts/:id', wrap((req, res) => {
  const s = getShift(req.params.id);
  const b = req.body || {};
  const reason = reasonOf(b);
  const changes = [];
  const set = {};
  if (b.start !== undefined) {
    const v = localToUtcIso(localTime(b.start, 'start'));
    if (v !== s.started_at) { changes.push(`Beginn ${utcToLocal(Date.parse(s.started_at)).replace('T', ' ')} → ${String(b.start).replace('T', ' ')}`); set.started_at = v; set.day = String(b.start).slice(0, 10); }
  }
  if (b.end !== undefined && s.status !== 'open') {
    const v = localToUtcIso(localTime(b.end, 'end'));
    if (v !== s.ended_at) { changes.push(`Ende ${utcToLocal(Date.parse(s.ended_at)).replace('T', ' ')} → ${String(b.end).replace('T', ' ')}`); set.ended_at = v; }
  }
  const started = set.started_at || s.started_at;
  const ended = set.ended_at || s.ended_at;
  if (ended && ended <= started) throw new HttpError(400, 'النهاية لازم تكون بعد البداية');
  if (ended && Date.parse(ended) - Date.parse(started) > 24 * 3600_000) throw new HttpError(400, 'الدوام أطول من ٢٤ ساعة');
  const minutesOf = (v, max) => {
    const n = Math.round(Number(v));
    if (!Number.isFinite(n) || n < 0 || n > max) throw new HttpError(400, 'عدد الدقايق مو صحيح');
    return n;
  };
  let keepBreak = true;
  if (b.break_min !== undefined && s.status !== 'open') {
    const v = minutesOf(b.break_min, 600);
    if (v !== s.break_min) { changes.push(`Pause ${s.break_min} → ${v} Min.`); set.break_min = v; }
  } else if (set.started_at || set.ended_at) keepBreak = false; // new length: the break follows the rule again
  if (b.deduct_min !== undefined && s.status !== 'open') {
    const v = minutesOf(b.deduct_min, 1440);
    if (v !== s.deduct_min) { changes.push(`Abzug ${s.deduct_min} → ${v} Min.`); set.deduct_min = v; }
  }
  if (b.site_id !== undefined) {
    const v = b.site_id ? Number(b.site_id) : null;
    if (v && !db.prepare('SELECT 1 FROM sites WHERE id = ? AND deleted_at IS NULL').get(v)) throw new HttpError(400, 'اختار موقع الشغل');
    if (v !== s.site_id) { changes.push(`Einsatzort ${s.site_name || '—'} → ${v ? db.prepare('SELECT name FROM sites WHERE id = ?').get(v).name : '—'}`); set.site_id = v; }
  }
  if (b.note !== undefined && str(b.note, 300) !== s.note) { set.note = str(b.note, 300); changes.push('Notiz geändert'); }
  if (!changes.length) return res.json(present(s));
  tx(() => {
    const keys = Object.keys(set);
    db.prepare(`UPDATE shifts SET ${keys.map((k) => `${k} = @${k}`).join(', ')} WHERE id = @id`).run({ ...set, id: s.id });
    recompute(s.id, { keepBreak, keepDeduct: true });
    logEdit(req, s.id, changes.join('; '), reason);
  });
  audit(req, 'update', 'shift', s.id, changes.join('; '));
  res.json(present(getShift(s.id)));
}));

/** The office ends a shift that is still running (the worker forgot to). */
timeRouter.post('/time/shifts/:id/stop', wrap((req, res) => {
  const s = getShift(req.params.id);
  if (s.status !== 'open') throw new HttpError(400, 'الدوام مخلّص من قبل');
  const reason = reasonOf(req.body);
  let end = nowIso();
  if (req.body?.end) {
    end = localToUtcIso(localTime(req.body.end, 'end'));
    if (end <= s.started_at || end > nowIso()) throw new HttpError(400, 'النهاية لازم تكون بعد البداية');
  }
  tx(() => {
    closeShift(s, end, { end: { method: 'manual' } });
    logEdit(req, s.id, `vom Büro beendet (${utcToLocal(Date.parse(end)).replace('T', ' ')})`, reason);
  });
  res.json(present(getShift(s.id)));
}));

/** Takes the time away from the site off the paid time (or gives it back with minutes: 0). */
timeRouter.post('/time/shifts/:id/deduct-away', wrap((req, res) => {
  const s = getShift(req.params.id);
  if (s.status === 'open') throw new HttpError(400, 'الدوام لسا شغّال');
  const off = req.body?.undo ? 0 : s.away_min;
  if (off === s.deduct_min) return res.json(present(s));
  tx(() => {
    db.prepare('UPDATE shifts SET deduct_min = ? WHERE id = ?').run(off, s.id);
    recompute(s.id);
    logEdit(req, s.id, `Abzug ${s.deduct_min} → ${off} Min.`, off ? 'Zeit außerhalb des Einsatzortes abgezogen' : 'Abzug zurückgenommen');
  });
  res.json(present(getShift(s.id)));
}));

timeRouter.delete('/time/shifts/:id', wrap((req, res) => {
  const s = getShift(req.params.id);
  const reason = reasonOf(req.body);
  if (s.invoice_id) throw new HttpError(400, 'هالدوام داخل بفاتورة، ما بينحذف');
  tx(() => {
    logEdit(req, s.id, 'gelöscht', reason);
    db.prepare("UPDATE shifts SET deleted_at = datetime('now') WHERE id = ?").run(s.id);
  });
  audit(req, 'delete', 'shift', s.id, reason);
  res.json({ ok: true });
}));

// ───────────── The record of the month (for the pay list, the accountant and an inspection) ─────────────

/** Paid hours of each employee in a month, from the shifts that are finished. */
export function trackedHours(ym) {
  const { start, end } = monthRange(ym);
  const m = new Map();
  for (const r of db.prepare("SELECT employee_id, SUM(minutes) AS min, COUNT(*) AS n FROM shifts WHERE deleted_at IS NULL AND status != 'open' AND day BETWEEN ? AND ? GROUP BY employee_id").all(start, end)) {
    m.set(r.employee_id, { hours: hoursNum(r.min || 0), minutes: r.min || 0, shifts: r.n });
  }
  return m;
}

const FLAG_DE = { mock: 'Standort vorgetäuscht', start_far: 'Beginn nicht am Einsatzort', start_unknown: 'Beginn ohne Standort', end_far: 'Ende nicht am Einsatzort', end_unknown: 'Ende ohne Standort', away: 'Einsatzort verlassen', gap: 'ohne Signal', auto: 'automatisch beendet', edited: 'korrigiert', manual: 'vom Büro erfasst' };

function sheetRows(ym, employeeId = null) {
  const { start, end } = monthRange(ym);
  return listShifts({ from: start, to: end, employee: employeeId }).filter((s) => s.status !== 'open').reverse().map((s) => present(s, { coords: false }));
}

/** The working-time record of a month (§ 17 MiLoG: start, end and length of each day), one employee or all. */
export async function timesheetPdf(ym, employeeId = null) {
  const settings = getSettings();
  const rows = sheetRows(ym, employeeId);
  const one = employeeId ? db.prepare('SELECT first_name, last_name FROM employees WHERE id = ?').get(Number(employeeId)) : null;
  const total = rows.reduce((a, r) => a + r.minutes, 0);
  return renderTablePdf({
    title: `Arbeitszeitnachweis ${monthLabel(ym)}`,
    subtitle: one ? fullName(one) : 'Alle Mitarbeiter',
    company: settings.company,
    accent: settings.invoice?.accentColor,
    columns: [
      { label: 'Datum', w: 9 },
      ...(one ? [] : [{ label: 'Mitarbeiter', w: 16 }]),
      { label: 'Einsatzort', w: one ? 24 : 18 },
      { label: 'Beginn', w: 7, align: 'right' },
      { label: 'Ende', w: 7, align: 'right' },
      { label: 'Pause', w: 7, align: 'right' },
      { label: 'Abzug', w: 7, align: 'right' },
      { label: 'Dauer', w: 8, align: 'right' },
      { label: 'Hinweise', w: 22 },
    ],
    rows: rows.map((r) => [
      fmtDe(r.day),
      ...(one ? [] : [r.employee]),
      r.site || '—',
      r.start_local.slice(11),
      `${r.end_local.slice(11)}${r.end_local.slice(0, 10) !== r.start_local.slice(0, 10) ? ' (+1)' : ''}`,
      r.break_min ? `${r.break_min} Min.` : '—',
      r.deduct_min ? `${r.deduct_min} Min.` : '—',
      hoursText(r.minutes),
      r.flags.map((f) => FLAG_DE[f]).filter(Boolean).join(', '),
    ]),
    totals: [['Einsätze', String(rows.length)], ['Arbeitszeit gesamt (Std.:Min.)', hoursText(total)], ['Arbeitszeit gesamt (Dezimalstunden)', hoursNum(total).toLocaleString('de-DE', { minimumFractionDigits: 2 })]],
    notes: ['Beginn, Ende und Dauer der täglichen Arbeitszeit (§ 17 MiLoG). Dauer = Ende − Beginn − Pause − Abzug. Korrekturen werden mit Grund und Zeitpunkt gespeichert.'],
    empty: 'Keine Einsätze in diesem Monat.',
  });
}

export function timesheetCsv(ym, employeeId = null) {
  const head = ['Datum', 'Mitarbeiter', 'Einsatzort', 'Kunde', 'Beginn', 'Ende', 'Pause (Min.)', 'Abzug (Min.)', 'Dauer (Min.)', 'Dauer (Std.)', 'Außerhalb (Min.)', 'Ohne Signal (Min.)', 'Hinweise'];
  const lines = sheetRows(ym, employeeId).map((r) => [
    fmtDe(r.day), r.employee, r.site, r.client, r.start_local.slice(11), r.end_local.slice(11), r.break_min, r.deduct_min, r.minutes,
    hoursNum(r.minutes).toLocaleString('de-DE', { minimumFractionDigits: 2 }), r.away_min, r.gap_min, r.flags.map((f) => FLAG_DE[f]).filter(Boolean).join(', '),
  ]);
  return `\uFEFF${[head, ...lines].map((l) => l.map(csvEscape).join(';')).join('\r\n')}\r\n`;
}

const employeeParam = (req) => (req.query.employee && /^\d+$/.test(String(req.query.employee)) ? Number(req.query.employee) : null);

timeRouter.get('/time/export.pdf', wrap(async (req, res) => {
  const ym = assertYm(String(req.query.month || ''));
  const buf = await timesheetPdf(ym, employeeParam(req));
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename="Arbeitszeitnachweis_${ym}.pdf"`);
  res.send(buf);
}));

timeRouter.get('/time/export.csv', wrap((req, res) => {
  const ym = assertYm(String(req.query.month || ''));
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="Arbeitszeitnachweis_${ym}.csv"`);
  res.send(timesheetCsv(ym, employeeParam(req)));
}));

// ───────────── From hours to an invoice ─────────────

/** The hours worked for a customer in a month, per site, that are not on an invoice yet. */
function billable(clientId, ym) {
  const { start, end } = monthRange(ym);
  const c = cfg();
  const rows = db.prepare(`SELECT si.id, si.name, si.rate_cents, SUM(s.minutes) AS min, COUNT(*) AS n FROM shifts s JOIN sites si ON si.id = s.site_id
    WHERE s.deleted_at IS NULL AND s.status != 'open' AND s.invoice_id IS NULL AND si.client_id = ? AND s.day BETWEEN ? AND ? GROUP BY si.id ORDER BY si.name COLLATE NOCASE`).all(clientId, start, end);
  return rows.map((r) => ({ site_id: r.id, site: r.name, minutes: r.min || 0, hours: hoursNum(r.min || 0), shifts: r.n, rate_cents: r.rate_cents ?? (Number(c.hourlyRate) || 0) }));
}

timeRouter.get('/time/billable', wrap((req, res) => {
  const ym = assertYm(String(req.query.month || ''));
  const clientId = Number(req.query.client) || 0;
  if (!db.prepare('SELECT 1 FROM clients WHERE id = ?').get(clientId)) throw new HttpError(404, 'العميل مو موجود');
  res.json({ month: ym, client_id: clientId, lines: billable(clientId, ym) });
}));

/** Writes the draft of an invoice: one line per site with the hours of the month. The shifts are marked as billed. */
timeRouter.post('/time/invoice', wrap((req, res) => {
  if (!req.user || !(req.user.role === 'owner' || req.user.perms?.has('invoices'))) throw new HttpError(403, 'ما عندك صلاحية لهالقسم. اطلبها من صاحب الحساب');
  const ym = assertYm(String(req.body?.month || ''));
  const clientId = Number(req.body?.client_id) || 0;
  if (!db.prepare('SELECT 1 FROM clients WHERE id = ?').get(clientId)) throw new HttpError(404, 'العميل مو موجود');
  const lines = billable(clientId, ym).filter((l) => l.minutes > 0);
  if (!lines.length) throw new HttpError(400, 'ما في ساعات لهالعميل بهالشهر لسا ما انحطت بفاتورة');
  const settings = getSettings();
  const { start, end } = monthRange(ym);
  const data = buildFromBody({
    kind: 'invoice',
    client_id: clientId,
    service_from: start,
    service_to: end,
    title: `Leistungen ${monthLabel(ym)}`,
    items: lines.map((l) => ({ description: `${l.site} – ${monthLabel(ym)} (${l.shifts} ${l.shifts === 1 ? 'Einsatz' : 'Einsätze'})`, qty: l.hours, unit: 'Std.', price_cents: l.rate_cents })),
    internal_note: `Aus der Zeiterfassung ${ym}`,
  }, null, settings);
  const id = tx(() => {
    const invId = insertInvoice(data);
    db.prepare(`UPDATE shifts SET invoice_id = ? WHERE deleted_at IS NULL AND status != 'open' AND invoice_id IS NULL AND day BETWEEN ? AND ?
      AND site_id IN (SELECT id FROM sites WHERE client_id = ?)`).run(invId, start, end, clientId);
    return invId;
  });
  audit(req, 'create', 'invoice', id, `Zeiterfassung ${ym}`);
  res.json({ id, missingRate: lines.some((l) => !l.rate_cents) });
}));

// ───────────── Settings and the papers for the employer ─────────────

timeRouter.get('/time/settings', (req, res) => res.json({ ...cfg(), noticeVersion: TIME_NOTICE_VERSION, gapMinutes: GAP_MINUTES, geocode: process.env.GEOCODE_URL !== 'off' }));

timeRouter.put('/time/settings', wrap((req, res) => {
  if (!req.user || !(req.user.role === 'owner' || req.user.perms?.has('settings'))) throw new HttpError(403, 'ما عندك صلاحية لهالقسم. اطلبها من صاحب الحساب');
  const b = req.body || {};
  const t = {};
  const int = (v, min, max, msg) => {
    const n = Math.round(Number(v));
    if (!Number.isFinite(n) || n < min || n > max) throw new HttpError(400, msg);
    return n;
  };
  if (b.radius !== undefined) t.radius = int(b.radius, 30, 2000, 'المسافة المسموحة لازم تكون بين ٣٠ و٢٠٠٠ متر');
  if (b.enforce !== undefined) t.enforce = b.enforce === 'block' ? 'block' : 'flag';
  if (b.watch !== undefined) t.watch = !!b.watch;
  if (b.deductAway !== undefined) t.deductAway = !!b.deductAway;
  if (b.anySite !== undefined) t.anySite = !!b.anySite;
  if (b.autoCloseHours !== undefined) t.autoCloseHours = int(b.autoCloseHours, 4, 24, 'عدد الساعات لازم يكون بين ٤ و٢٤');
  if (b.keepLocationMonths !== undefined) t.keepLocationMonths = int(b.keepLocationMonths, 1, 36, 'عدد الأشهر لازم يكون بين ١ و٣٦');
  if (b.hourlyRate !== undefined) t.hourlyRate = Math.abs(toCents(b.hourlyRate));
  if (b.breaks !== undefined) {
    if (!Array.isArray(b.breaks) || b.breaks.length > 4) throw new HttpError(400, 'قاعدة الاستراحة مو صحيحة');
    t.breaks = b.breaks.map((r) => ({ after: int(r?.after, 60, 1440, 'قاعدة الاستراحة مو صحيحة'), minutes: int(r?.minutes, 5, 240, 'قاعدة الاستراحة مو صحيحة') }))
      .sort((a, c) => a.after - c.after);
  }
  const saved = saveSettings({ time: t });
  audit(req, 'update', 'settings', null, 'time');
  res.json({ ...saved.time, noticeVersion: TIME_NOTICE_VERSION, gapMinutes: GAP_MINUTES, geocode: process.env.GEOCODE_URL !== 'off' });
}));

/**
 * For the employer, in German: the information sheet for employees (Art. 13 GDPR) and a clause for the contract.
 * A template — the company has it checked by its lawyer and adapts it to its business.
 */
timeRouter.get('/time/notice.pdf', wrap(async (req, res) => {
  const s = getSettings();
  const c = s.time;
  const co = s.company;
  const who = [co.name, co.street, `${co.zip} ${co.city}`.trim()].filter(Boolean).join(', ') || '[Name und Anschrift des Arbeitgebers]';
  const doc = new PDFDocument({ size: 'A4', margins: { top: 56, bottom: 56, left: 60, right: 60 }, info: { Title: 'Information zur Arbeitszeiterfassung', Creator: APP_NAME } });
  registerFonts(doc, 'inter');
  const accent = safeHex(s.invoice?.accentColor);
  const h1 = (t) => doc.font('B').fontSize(15).fillColor(accent).text(t, { lineGap: 2 }).moveDown(0.4);
  const h2 = (t) => doc.moveDown(0.5).font('B').fontSize(10.5).fillColor('#111827').text(t).moveDown(0.15);
  const p = (t) => doc.font('R').fontSize(9.5).fillColor('#1f2937').text(t, { lineGap: 2.2, align: 'left' }).moveDown(0.3);
  const li = (t) => doc.font('R').fontSize(9.5).fillColor('#1f2937').text(`•  ${t}`, { lineGap: 2.2, indent: 0, paragraphGap: 2 });
  doc.font('M').fontSize(8).fillColor('#b45309').text('MUSTER – vor Verwendung rechtlich prüfen lassen und an den Betrieb anpassen.', { align: 'right' }).moveDown(0.8);
  h1('Information für Beschäftigte: Arbeitszeiterfassung per App mit Standortprüfung');
  p('Information nach Art. 13 der Datenschutz-Grundverordnung (DSGVO).');
  h2('1. Verantwortlicher');
  p(who + (co.email ? `, ${co.email}` : ''));
  h2('2. Zwecke');
  li('Aufzeichnung von Beginn, Ende und Dauer der täglichen Arbeitszeit (§ 17 MiLoG, § 16 Abs. 2 ArbZG, § 3 ArbSchG).');
  li('Nachweis, dass die Arbeit am vereinbarten Einsatzort begonnen und beendet wurde.');
  li('Lohnabrechnung und Abrechnung der Leistung gegenüber dem Kunden.');
  h2('3. Rechtsgrundlagen');
  p('Art. 6 Abs. 1 lit. b DSGVO in Verbindung mit § 26 BDSG (Durchführung des Arbeitsverhältnisses), Art. 6 Abs. 1 lit. c DSGVO (gesetzliche Aufzeichnungspflichten) und Art. 6 Abs. 1 lit. f DSGVO (berechtigtes Interesse an einer verlässlichen Arbeitszeit- und Leistungsdokumentation an wechselnden Einsatzorten).');
  h2('4. Welche Daten verarbeitet werden');
  li('Beim Antippen von „Arbeitsbeginn“ und „Arbeitsende“: Zeitpunkt und der Standort des Telefons in diesem Moment (oder das Scannen des Codes am Einsatzort), der Abstand zum Einsatzort.');
  if (c.watch) {
    li('Während der laufenden Arbeitszeit: ausschließlich, ob sich das Telefon am Einsatzort befindet. Gespeichert werden nur die Zeitpunkte „Einsatzort verlassen“ und „zurück am Einsatzort“ sowie Zeiträume ohne Signal.');
    li('Es wird nicht gespeichert, wohin sich Beschäftigte bewegen. Es entsteht kein Bewegungsprofil.');
  } else {
    li('Während der laufenden Arbeitszeit wird kein Standort verarbeitet.');
  }
  li('Außerhalb der Arbeitszeit (vor „Arbeitsbeginn“, nach „Arbeitsende“) wird kein Standort erfasst.');
  li('Korrekturen durch das Büro werden mit Grund, Zeitpunkt und Bearbeiter gespeichert.');
  h2('5. Empfänger');
  p(`Das Büro des Arbeitgebers; für die Lohnabrechnung das Lohnbüro bzw. die Steuerberatung (nur die Arbeitszeiten, keine Standorte). Technischer Dienstleister (Auftragsverarbeiter nach Art. 28 DSGVO) ist der Betreiber der Software ${APP_NAME}; die Daten werden in einem Rechenzentrum in Deutschland gespeichert.`);
  h2('6. Speicherdauer');
  p(`Die Standortkoordinaten von Arbeitsbeginn und Arbeitsende werden nach ${c.keepLocationMonths} Monaten gelöscht. Die Arbeitszeiten selbst werden mindestens zwei Jahre (§ 17 Abs. 1 MiLoG) und im Übrigen nach den gesetzlichen Aufbewahrungsfristen für Lohnunterlagen aufbewahrt.`);
  h2('7. Ihre Rechte');
  p('Sie haben das Recht auf Auskunft, Berichtigung, Löschung, Einschränkung der Verarbeitung und Datenübertragbarkeit sowie das Recht, der Verarbeitung auf Grundlage von Art. 6 Abs. 1 lit. f DSGVO zu widersprechen (Art. 15–21 DSGVO). Sie können sich bei der zuständigen Datenschutz-Aufsichtsbehörde beschweren. Ihre eigenen Arbeitszeiten sehen Sie jederzeit in der App unter „Meine Stunden“.');
  h2('8. Hinweise');
  p('Die Standortprüfung erfolgt offen und nur wie hier beschrieben; eine heimliche Ortung findet nicht statt. Besteht ein Betriebsrat, wird die Zeiterfassung mit Standortprüfung nur auf Grundlage einer Betriebsvereinbarung eingesetzt (§ 87 Abs. 1 Nr. 6 BetrVG). Wer die App nicht auf dem eigenen Telefon nutzen möchte, kann die Arbeitszeit über den Code am Einsatzort oder ein vom Arbeitgeber gestelltes Gerät erfassen.');
  doc.addPage();
  doc.font('M').fontSize(8).fillColor('#b45309').text('MUSTER – vor Verwendung rechtlich prüfen lassen und an den Betrieb anpassen.', { align: 'right' }).moveDown(0.8);
  h1('Zusatzvereinbarung zum Arbeitsvertrag: Arbeitszeiterfassung');
  p(`zwischen ${who} (Arbeitgeber) und ____________________________________ (Arbeitnehmer/in)`);
  h2('§ 1 Arbeitszeiterfassung');
  p(`Die Arbeitszeit wird elektronisch über die App „${APP_NAME}“ erfasst. Der/die Arbeitnehmer/in erfasst Beginn und Ende der Arbeitszeit jeweils unmittelbar am Einsatzort.`);
  h2('§ 2 Standortprüfung');
  p(`Beim Erfassen von Arbeitsbeginn und Arbeitsende wird der Standort des Geräts mit dem Einsatzort abgeglichen.${c.watch ? ' Während der laufenden Arbeitszeit wird ausschließlich festgestellt, ob sich das Gerät am Einsatzort befindet; gespeichert werden nur die Zeitpunkte des Verlassens und der Rückkehr sowie Zeiträume ohne Signal.' : ''} Ein Bewegungsprofil wird nicht erstellt; außerhalb der Arbeitszeit findet keine Standortverarbeitung statt.`);
  h2('§ 3 Gerät');
  p('Der Arbeitgeber stellt auf Wunsch ein Gerät zur Verfügung. Nutzt der/die Arbeitnehmer/in freiwillig das eigene Telefon, entstehen ihm/ihr daraus keine Nachteile, wenn die Nutzung später beendet wird; in diesem Fall erfolgt die Erfassung über den Code am Einsatzort oder ein gestelltes Gerät.');
  h2('§ 4 Datenschutz');
  p('Die Information für Beschäftigte nach Art. 13 DSGVO (Seite 1) wurde ausgehändigt und ist Bestandteil dieser Vereinbarung.');
  doc.moveDown(2.5);
  doc.font('R').fontSize(9.5).fillColor('#1f2937').text('_______________________________                    _______________________________');
  doc.text('Ort, Datum, Arbeitgeber                                              Ort, Datum, Arbeitnehmer/in');
  const buf = await pdfToBuffer(doc);
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', 'attachment; filename="Mitarbeiterinformation_Zeiterfassung.pdf"');
  res.send(buf);
}));

// ───────────── The worker's own clock ─────────────

const SUSPENDED = 'حسابك موقوف. راجع صاحب الشغل';

/** The employee file behind a worker's login (gone, or left the company: the login no longer works). */
function workerOfReq(req) {
  if (req.user?.role !== 'worker' || !req.user.employeeId) throw new HttpError(403, SUSPENDED);
  const e = db.prepare('SELECT * FROM employees WHERE id = ? AND deleted_at IS NULL').get(req.user.employeeId);
  if (!e || (e.end_date && e.end_date < todayLocal())) throw new HttpError(403, SUSPENDED);
  return e;
}

function workerSite(s) {
  return { id: s.id, name: s.name || s.site_name, address: [s.street, `${s.zip} ${s.city}`.trim()].filter(Boolean).join(', '), lat: s.lat, lng: s.lng, radius_m: s.radius_m };
}

function workerShift(s) {
  if (!s) return null;
  const site = s.site_id ? db.prepare('SELECT * FROM sites WHERE id = ?').get(s.site_id) : null;
  return {
    id: s.id, started_at: s.started_at, start_local: utcToLocal(Date.parse(s.started_at)), start_ok: s.start_ok, start_dist: s.start_dist,
    site: site ? workerSite(site) : null, inside: s.inside, ping_token: s.ping_token,
  };
}

const openShiftOf = (employeeId) => db.prepare("SELECT * FROM shifts WHERE employee_id = ? AND status = 'open' AND deleted_at IS NULL ORDER BY id DESC").get(employeeId);

timeRouter.get('/time/me', wrap((req, res) => {
  const e = workerOfReq(req);
  closeStaleShifts();
  const c = cfg();
  const today = todayLocal();
  const done = db.prepare("SELECT site_id FROM shifts WHERE employee_id = ? AND day = ? AND status != 'open' AND deleted_at IS NULL").all(e.id, today).map((r) => r.site_id);
  const jobs = assignmentsOn(today, e.id).map((a) => ({
    assignment_id: a.id, start_time: a.start_time, end_time: a.end_time, note: a.note, done: done.includes(a.site_id),
    site: workerSite({ id: a.site_id, name: a.site_name, street: a.street, zip: a.zip, city: a.city, lat: a.lat, lng: a.lng, radius_m: a.radius_m }),
  }));
  const sites = c.anySite
    ? db.prepare('SELECT * FROM sites WHERE deleted_at IS NULL AND active = 1 ORDER BY name COLLATE NOCASE').all().map(workerSite)
    : jobs.map((j) => j.site).filter((s, i, all) => all.findIndex((x) => x.id === s.id) === i);
  res.json({
    name: fullName(e), company: getSettings().company.name || req.tenant.name, today,
    needsNotice: e.privacy_ack_version !== TIME_NOTICE_VERSION,
    notice: { version: TIME_NOTICE_VERSION, watch: !!c.watch, keepMonths: c.keepLocationMonths },
    rules: { watch: !!c.watch, enforce: c.enforce, pingMinutes: Math.max(2, Math.floor(GAP_MINUTES / 3)) },
    jobs, sites, open: workerShift(openShiftOf(e.id)),
  });
}));

/** The worker read the notice: what is recorded, when, who sees it. */
timeRouter.post('/time/me/notice', wrap((req, res) => {
  const e = workerOfReq(req);
  db.prepare('UPDATE employees SET privacy_ack_at = ?, privacy_ack_version = ? WHERE id = ?').run(nowIso(), TIME_NOTICE_VERSION, e.id);
  res.json({ ok: true });
}));

/** The code at the site → which site it is (the link on the code opens the app here). */
timeRouter.get('/time/me/site/:token', wrap((req, res) => {
  workerOfReq(req);
  const s = db.prepare('SELECT * FROM sites WHERE qr_token = ? AND deleted_at IS NULL AND active = 1').get(str(req.params.token, 40));
  if (!s) throw new HttpError(404, 'رمز الموقع مو معروف');
  res.json(workerSite(s));
}));

timeRouter.post('/time/me/start', wrap(async (req, res) => {
  const e = workerOfReq(req);
  const c = cfg();
  const b = req.body || {};
  if (e.privacy_ack_version !== TIME_NOTICE_VERSION) throw new HttpError(400, 'اقرا ملاحظة الخصوصية أول');
  if (openShiftOf(e.id)) throw new HttpError(409, 'عندك دوام شغّال. خلّصه أول');
  const today = todayLocal();
  const byCode = b.qr ? db.prepare('SELECT * FROM sites WHERE qr_token = ? AND deleted_at IS NULL AND active = 1').get(str(b.qr, 40)) : null;
  if (b.qr && !byCode) throw new HttpError(400, 'رمز الموقع مو معروف');
  const site = byCode || db.prepare('SELECT * FROM sites WHERE id = ? AND deleted_at IS NULL AND active = 1').get(Number(b.site_id) || 0);
  if (!site) throw new HttpError(400, 'اختار موقع الشغل');
  const planned = assignmentsOn(today, e.id).filter((a) => a.site_id === site.id);
  // the code at the site always counts: whoever stands there with the app may start
  if (!c.anySite && !planned.length && !byCode) throw new HttpError(403, 'هالموقع مو بخطتك اليوم. راجع صاحب الشغل');
  const pos = positionOf(b);
  const place = checkPlace(site, pos, !!byCode);
  if (c.enforce === 'block' && place.ok !== 1) {
    throw new HttpError(400, place.ok === 0 ? 'أنت بعيد عن موقع الشغل. قرّب أكتر أو امسح رمز الموقع' : 'شغّل تحديد الموقع على تلفونك لتبلّش، أو امسح رمز الموقع');
  }
  const now = nowIso();
  // the phone reports "still at the site" with this key while the shift runs: it works without the login cookie
  // (the phone's own network layer in the background) and for nothing but this one shift
  const pingToken = `${req.tenant.id}-${crypto.randomBytes(18).toString('base64url')}`;
  const info = db.prepare(`INSERT INTO shifts (employee_id, site_id, assignment_id, day, started_at, start_lat, start_lng, start_acc, start_dist, start_ok, start_method,
      status, monitor, last_ping_at, inside, ping_token, source)
    VALUES (?,?,?,?,?,?,?,?,?,?,?, 'open', ?, ?, ?, ?, 'worker')`)
    .run(e.id, site.id, planned[0]?.id ?? null, today, now, pos?.lat ?? null, pos?.lng ?? null, pos?.acc ?? null, place.dist, place.ok, place.method,
      ['app', 'web'].includes(b.monitor) ? b.monitor : 'none', now, place.ok === null ? null : place.ok, pingToken);
  const shift = db.prepare('SELECT * FROM shifts WHERE id = ?').get(Number(info.lastInsertRowid));
  if (place.ok === 0) {
    const name = fullName(e);
    pushToTenantL(req.tenant.id, (l) => ({
      title: l === 'de' ? `${name}: Beginn nicht am Einsatzort` : l === 'en' ? `${name}: started away from the site` : `${name}: بلّش بعيد عن الموقع`,
      body: l === 'de' ? `${site.name} · ${place.dist} m entfernt` : l === 'en' ? `${site.name} · ${place.dist} m away` : `${site.name} · على بعد ${place.dist} م`,
      url: '/time', tag: `time:start:${shift.id}`,
    }), { permission: 'time' }).catch(() => 0);
  }
  res.json({ open: workerShift(shift), place: { ok: place.ok, dist: place.dist, method: place.method } });
}));

timeRouter.post('/time/me/stop', wrap((req, res) => {
  const e = workerOfReq(req);
  const s = openShiftOf(e.id);
  if (!s) throw new HttpError(409, 'ما في دوام شغّال');
  const c = cfg();
  const b = req.body || {};
  const site = s.site_id ? db.prepare('SELECT * FROM sites WHERE id = ?').get(s.site_id) : null;
  const pos = positionOf(b);
  const qrOk = !!(b.qr && site && str(b.qr, 40) === site.qr_token);
  const place = checkPlace(site, pos, qrOk);
  const now = nowIso();
  const closed = tx(() => {
    // the last stretch without a sign of the phone counts as "no signal" too
    if (c.watch && Date.parse(now) - Date.parse(s.last_ping_at || s.started_at) > GAP_MINUTES * 60_000) {
      db.prepare("INSERT INTO shift_events (shift_id, kind, at, until) VALUES (?, 'gap', ?, ?)").run(s.id, s.last_ping_at || s.started_at, now);
    }
    // away until the end, and the end is at the site: the worker came back for it
    if (s.inside === 0 && place.ok === 1) db.prepare("INSERT INTO shift_events (shift_id, kind, at) VALUES (?, 'returned', ?)").run(s.id, now);
    return closeShift(s, now, { end: { lat: pos?.lat, lng: pos?.lng, acc: pos?.acc, dist: place.dist, ok: place.ok, method: place.method } });
  });
  res.json({ ok: true, minutes: closed.minutes, break_min: closed.break_min, place: { ok: place.ok, dist: place.dist, method: place.method } });
}));

/**
 * A sign of life from the phone while the shift runs: inside the site, outside, or unknown (no position right now).
 * Only the changes are kept — "left" and "came back" with their time — and stretches without any sign.
 */
function applyPing(s, body, tenantId) {
  const c = cfg();
  const now = nowIso();
  const inside = body?.inside === true ? 1 : body?.inside === false ? 0 : null;
  let left = false;
  tx(() => {
    const last = s.last_ping_at || s.started_at;
    if (c.watch && Date.parse(now) - Date.parse(last) > GAP_MINUTES * 60_000) {
      db.prepare("INSERT INTO shift_events (shift_id, kind, at, until) VALUES (?, 'gap', ?, ?)").run(s.id, last, now);
    }
    if (c.watch && inside === 0 && s.inside !== 0) {
      db.prepare("INSERT INTO shift_events (shift_id, kind, at) VALUES (?, 'left', ?)").run(s.id, now);
      left = true;
    } else if (c.watch && inside === 1 && s.inside === 0) {
      db.prepare("INSERT INTO shift_events (shift_id, kind, at) VALUES (?, 'returned', ?)").run(s.id, now);
    }
    db.prepare('UPDATE shifts SET last_ping_at = ?, inside = COALESCE(?, inside), monitor = ? WHERE id = ?')
      .run(now, c.watch ? inside : null, ['app', 'web'].includes(body?.monitor) ? body.monitor : s.monitor, s.id);
  });
  if (left) {
    const e = db.prepare('SELECT first_name, last_name FROM employees WHERE id = ?').get(s.employee_id) || {};
    const name = fullName(e);
    const site = s.site_id ? db.prepare('SELECT name FROM sites WHERE id = ?').get(s.site_id)?.name || '' : '';
    const at = utcToLocal(Date.parse(now)).slice(11);
    pushToTenantL(tenantId, (l) => ({
      title: l === 'de' ? `${name} hat den Einsatzort verlassen` : l === 'en' ? `${name} left the site` : `${name} ترك موقع الشغل`,
      body: `${site} · ${at}`,
      url: '/time', tag: `time:left:${s.id}`,
    }), { permission: 'time' }).catch(() => 0);
  }
  return { open: true, watch: !!c.watch };
}

timeRouter.post('/time/me/ping', wrap((req, res) => {
  const e = workerOfReq(req);
  const s = openShiftOf(e.id);
  if (!s) return res.json({ open: false });
  res.json(applyPing(s, req.body, req.tenant.id));
}));

/**
 * The same sign of life with the shift's own key instead of the login (mounted before the login check, see index.js).
 * A key that is unknown, of an ended shift or of a company that is closed answers "no shift": the phone stops asking.
 */
export const pingByToken = wrap((req, res) => {
  const token = str(req.params.token, 80);
  const m = /^(\d+)-[A-Za-z0-9_-]{20,}$/.exec(token);
  const tenant = m ? getTenant(Number(m[1])) : null;
  if (!tenant || tenant.status !== 'active' || tenant.deleted_at || accessOf(tenant).state === 'locked' || !hasFeature(tenant, 'time')) return res.json({ open: false });
  res.json(runInTenant(tenant.id, () => {
    const s = db.prepare("SELECT * FROM shifts WHERE ping_token = ? AND status = 'open' AND deleted_at IS NULL").get(token);
    if (!s) return { open: false };
    const e = db.prepare('SELECT end_date FROM employees WHERE id = ? AND deleted_at IS NULL').get(s.employee_id);
    if (!e || (e.end_date && e.end_date < todayLocal())) return { open: false };
    return applyPing(s, req.body, tenant.id);
  }));
});

/** The worker's own hours of a month (everybody may see what is recorded about their time). */
timeRouter.get('/time/me/month/:ym', wrap((req, res) => {
  const e = workerOfReq(req);
  const ym = assertYm(req.params.ym);
  const { start, end } = monthRange(ym);
  const rows = db.prepare(`${SHIFT_SELECT} WHERE s.employee_id = ? AND s.deleted_at IS NULL AND s.day BETWEEN ? AND ? ORDER BY s.started_at DESC`).all(e.id, start, end);
  const shifts = rows.map((s) => {
    const p = present(s, { coords: false });
    return { id: p.id, day: p.day, site: p.site, start_local: p.start_local, end_local: p.end_local, minutes: p.minutes, break_min: p.break_min, deduct_min: p.deduct_min, away_min: p.away_min, status: p.status, edited: p.flags.includes('edited') };
  });
  res.json({ month: ym, shifts, total_minutes: shifts.filter((s) => s.status !== 'open').reduce((a, s) => a + s.minutes, 0) });
}));
