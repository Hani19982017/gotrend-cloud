// The logbook of trips (Fahrtenbuch): the company's cars with their plates, every trip with the driver, the clock
// times and the odometer, from where to where and why. Also the owner's business trips with a private car
// (a flat amount per kilometre).
//
// What a logbook must be so a tax office can accept it (Germany, R 8.1 Abs. 9 LStR and the case law around it):
//   – written promptly: every trip keeps the moment it was entered; entries made more than a week later are marked
//   – closed form: nothing is ever deleted, a wrong trip is cancelled with a reason and stays in the book
//   – later changes stay visible: every change needs a reason and is kept with the old and the new value
//   – business trips: date, odometer at start and end, destination, purpose and the business partner visited;
//     private trips: the kilometres only; trips between home and the place of work: marked as such
// The office decides in each case whether it accepts a logbook; nothing here is a certificate.
//
// A car an authority ordered a logbook for (§ 31a StVZO): the driver's name and address, date and time at the start,
// date and time at the end, and the driver's confirmation. The printout carries a signature line.
import { Router } from 'express';
import PDFDocument from 'pdfkit';
import { db, tx } from './db.js';
import { getSettings } from './settings.js';
import { registerFonts, pdfToBuffer, safeHex } from './pdf/common.js';
import { HttpError, wrap, str, isDate, assertYm, monthRange, todayLocal, addDays, audit, csvEscape, fmtDate, safeFileName } from './util.js';
import { utcToLocal } from './reminders.js';
import { isAccountant } from './permissions.js';

export const tripsRouter = Router();

const KINDS = ['business', 'private', 'commute'];
const KIND_DE = { business: 'geschäftlich', private: 'privat', commute: 'Wohnung – Betrieb' };
const DRIVERS = ['owner', 'employee', 'other'];
const LATE_DAYS = 7;
const MAX_TRIP_KM = 5000;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

const nowLocal = () => utcToLocal(Date.now()); // 'YYYY-MM-DDTHH:MM' by the company's clock
const nowUtc = () => new Date().toISOString();
const fullName = (e) => `${e.first_name} ${e.last_name}`.trim();
const km = (v) => {
  const n = Math.round(Number(String(v ?? '').replace(/[.\s]/g, '').replace(',', '.')));
  return Number.isFinite(n) && n >= 0 && n < 10_000_000 ? n : null;
};
const plateOf = (v) => str(v, 20).toUpperCase().replace(/\s+/g, ' ');

// ───────────── Cars ─────────────

function vehicleOut(v) {
  const last = db.prepare("SELECT end_km FROM trips WHERE vehicle_id = ? AND status = 'done' ORDER BY end_day DESC, end_time DESC, id DESC LIMIT 1").get(v.id);
  const open = db.prepare("SELECT id, start_km FROM trips WHERE vehicle_id = ? AND status = 'open'").get(v.id);
  const count = db.prepare("SELECT COUNT(*) AS c FROM trips WHERE vehicle_id = ?").get(v.id).c;
  return {
    id: v.id, plate: v.plate, name: v.name, kind: v.kind, private_use: !!v.private_use, worker_use: !!v.worker_use, ordered: !!v.ordered,
    rate_cents: v.rate_cents, start_km: v.start_km, notes: v.notes, active: !!v.active,
    last_km: open ? open.start_km : last ? last.end_km : v.start_km, open_trip: open ? open.id : null, trips: count,
  };
}
const vehicleRow = (id) => {
  const v = db.prepare('SELECT * FROM vehicles WHERE id = ? AND deleted_at IS NULL').get(Number(id));
  if (!v) throw new HttpError(404, 'السيارة مو موجودة');
  return v;
};
const listVehicles = () => db.prepare('SELECT * FROM vehicles WHERE deleted_at IS NULL ORDER BY active DESC, plate COLLATE NOCASE').all().map(vehicleOut);

function vehicleInput(b, old = {}) {
  const plate = b.plate !== undefined ? plateOf(b.plate) : old.plate;
  if (!plate || plate.length < 2) throw new HttpError(400, 'اكتب نمرة السيارة');
  const kind = ['company', 'private'].includes(b.kind) ? b.kind : old.kind || 'company';
  const startKm = b.start_km !== undefined ? km(b.start_km) : old.start_km ?? 0;
  if (startKm === null) throw new HttpError(400, 'عداد الكيلومترات مو صحيح');
  let rate = b.rate_cents !== undefined ? Math.round(Number(b.rate_cents)) : old.rate_cents ?? 30;
  if (!Number.isFinite(rate) || rate < 0 || rate > 500) rate = 30;
  const flag = (k, def) => (b[k] !== undefined ? (b[k] ? 1 : 0) : old[k] ?? def);
  return {
    plate, name: b.name !== undefined ? str(b.name, 80) : old.name || '', kind,
    // a private car is the owner's own: nobody else logs with it, and every trip in it here is a business trip
    private_use: kind === 'private' ? 0 : flag('private_use', 0),
    worker_use: kind === 'private' ? 0 : flag('worker_use', 1),
    ordered: flag('ordered', 0), rate_cents: rate, start_km: startKm,
    notes: b.notes !== undefined ? str(b.notes, 500) : old.notes || '', active: flag('active', 1),
  };
}

tripsRouter.get('/trips/vehicles', (_req, res) => res.json(listVehicles()));

tripsRouter.post('/trips/vehicles', wrap((req, res) => {
  const d = vehicleInput(req.body || {});
  if (db.prepare('SELECT 1 FROM vehicles WHERE plate = ? AND deleted_at IS NULL').get(d.plate)) throw new HttpError(400, 'هالنمرة مسجّلة قبل');
  if (db.prepare('SELECT COUNT(*) AS c FROM vehicles WHERE deleted_at IS NULL').get().c >= 500) throw new HttpError(400, 'وصلت للحد الأقصى من السيارات');
  const info = db.prepare(`INSERT INTO vehicles (plate, name, kind, private_use, worker_use, ordered, rate_cents, start_km, notes, active)
    VALUES (@plate, @name, @kind, @private_use, @worker_use, @ordered, @rate_cents, @start_km, @notes, @active)`).run(d);
  audit(req, 'create', 'vehicle', info.lastInsertRowid, d.plate);
  res.json(vehicleOut(vehicleRow(info.lastInsertRowid)));
}));

tripsRouter.put('/trips/vehicles/:id', wrap((req, res) => {
  const old = vehicleRow(req.params.id);
  const d = vehicleInput(req.body || {}, old);
  if (d.plate !== old.plate && db.prepare('SELECT 1 FROM vehicles WHERE plate = ? AND deleted_at IS NULL AND id != ?').get(d.plate, old.id)) throw new HttpError(400, 'هالنمرة مسجّلة قبل');
  const has = db.prepare('SELECT COUNT(*) AS c FROM trips WHERE vehicle_id = ?').get(old.id).c > 0;
  // the book of a car is one book: its plate, its kind and the odometer it started with stay once trips are written
  if (has && (d.plate !== old.plate || d.kind !== old.kind || d.start_km !== old.start_km)) throw new HttpError(400, 'هالسيارة إلها مشاوير مسجّلة، فالنمرة والنوع وعداد البداية ما بيتغيروا. إذا تغيّرت النمرة سجّلها كسيارة جديدة');
  db.prepare(`UPDATE vehicles SET plate=@plate, name=@name, kind=@kind, private_use=@private_use, worker_use=@worker_use, ordered=@ordered,
    rate_cents=@rate_cents, start_km=@start_km, notes=@notes, active=@active WHERE id=@id`).run({ ...d, id: old.id });
  audit(req, 'update', 'vehicle', old.id, d.plate);
  res.json(vehicleOut(vehicleRow(old.id)));
}));

tripsRouter.delete('/trips/vehicles/:id', wrap((req, res) => {
  const v = vehicleRow(req.params.id);
  if (db.prepare('SELECT COUNT(*) AS c FROM trips WHERE vehicle_id = ?').get(v.id).c) throw new HttpError(400, 'هالسيارة إلها مشاوير مسجّلة وما بتنحذف. وقّفها بدل الحذف');
  db.prepare("UPDATE vehicles SET deleted_at = datetime('now') WHERE id = ?").run(v.id);
  audit(req, 'delete', 'vehicle', v.id, v.plate);
  res.json({ ok: true });
}));

// ───────────── Trips ─────────────

const ownerName = (req) => getSettings().company.owner || req?.tenant?.name || '';

/** The trip before this one in the same car (by the clock): its odometer at the end is where this one should start. */
function previousEnd(t) {
  const p = db.prepare(`SELECT end_km FROM trips WHERE vehicle_id = ? AND status = 'done' AND id != ?
    AND (day < ? OR (day = ? AND start_time < ?) OR (day = ? AND start_time = ? AND id < ?))
    ORDER BY day DESC, start_time DESC, id DESC LIMIT 1`).get(t.vehicle_id, t.id, t.day, t.day, t.start_time, t.day, t.start_time, t.id);
  if (p) return p.end_km;
  return db.prepare('SELECT start_km FROM vehicles WHERE id = ?').get(t.vehicle_id)?.start_km ?? null;
}

function tripOut(t, { gap = true } = {}) {
  const dist = t.end_km !== null && t.end_km !== undefined ? t.end_km - t.start_km : null;
  const enteredDay = utcToLocal(Date.parse(t.created_at)).slice(0, 10);
  const prev = gap && t.status === 'done' ? previousEnd(t) : null;
  return {
    id: t.id, vehicle_id: t.vehicle_id, plate: t.plate, vehicle_name: t.vehicle_name, kind: t.kind,
    driver_kind: t.driver_kind, employee_id: t.employee_id, driver_name: t.driver_name, driver_address: t.driver_address,
    day: t.day, start_time: t.start_time, end_day: t.end_day, end_time: t.end_time,
    start_km: t.start_km, end_km: t.end_km, km: dist,
    from_place: t.from_place, to_place: t.to_place, purpose: t.purpose, partner: t.partner,
    status: t.status, source: t.source, created_by: t.created_by, created_at: t.created_at,
    // entered more than a week after the trip: the book says so
    late: t.status !== 'open' && enteredDay > addDays(t.end_day || t.day, LATE_DAYS),
    entered_day: enteredDay,
    confirmed_at: t.confirmed_at, void_reason: t.void_reason, voided_at: t.voided_at,
    // kilometres between the last trip's end and this start that nobody wrote down (negative: the two overlap)
    gap_km: prev === null || prev === undefined ? 0 : t.start_km - prev,
    edits: t.edits ?? db.prepare('SELECT COUNT(*) AS c FROM trip_edits WHERE trip_id = ?').get(t.id).c,
  };
}

const TRIP_SELECT = `SELECT t.*, v.plate, v.name AS vehicle_name, v.kind AS vehicle_kind, v.rate_cents, v.ordered, v.private_use
  FROM trips t JOIN vehicles v ON v.id = t.vehicle_id`;
const tripRow = (id) => {
  const t = db.prepare(`${TRIP_SELECT} WHERE t.id = ?`).get(Number(id));
  if (!t) throw new HttpError(404, 'المشوار مو موجود');
  return t;
};

/** The driver as the book names them: the owner, an employee from the staff list, or another person by name. */
function driverInput(req, b, old = {}) {
  const kind = DRIVERS.includes(b.driver_kind) ? b.driver_kind : old.driver_kind || 'owner';
  if (kind === 'employee') {
    const id = Number(b.employee_id ?? old.employee_id);
    const e = db.prepare('SELECT * FROM employees WHERE id = ? AND deleted_at IS NULL').get(id);
    if (!e) throw new HttpError(400, 'اختار الموظف اللي ساق');
    return { driver_kind: 'employee', employee_id: e.id, driver_name: fullName(e), driver_address: str(b.driver_address ?? old.driver_address ?? e.address, 200) || e.address || '' };
  }
  if (kind === 'other') {
    const name = str(b.driver_name ?? old.driver_name, 100);
    if (!name) throw new HttpError(400, 'اكتب اسم السايق');
    return { driver_kind: 'other', employee_id: null, driver_name: name, driver_address: str(b.driver_address ?? old.driver_address, 200) };
  }
  const c = getSettings().company;
  return {
    driver_kind: 'owner', employee_id: null, driver_name: ownerName(req),
    driver_address: str(b.driver_address ?? old.driver_address, 200) || [c.street, [c.zip, c.city].filter(Boolean).join(' ')].filter(Boolean).join(', '),
  };
}

/** A finished trip from a form: checked the way the book needs it. `old`: the trip being changed. */
function tripInput(req, b, old = {}) {
  const vehicle = vehicleRow(b.vehicle_id ?? old.vehicle_id);
  if (!old.id && !vehicle.active) throw new HttpError(400, 'هالسيارة موقوفة');
  let kind = KINDS.includes(b.kind) ? b.kind : old.kind || 'business';
  // a car that is never driven privately, and the owner's own car used for work: business trips only
  if (!vehicle.private_use) kind = 'business';
  const day = b.day ?? old.day;
  if (!isDate(day)) throw new HttpError(400, 'تاريخ المشوار مو صحيح');
  const endDay = b.end_day || old.end_day || day;
  if (!isDate(endDay)) throw new HttpError(400, 'تاريخ نهاية المشوار مو صحيح');
  const today = todayLocal();
  if (day > today || endDay > today) throw new HttpError(400, 'ما فيك تسجّل مشوار بتاريخ بالمستقبل');
  const startTime = b.start_time ?? old.start_time;
  const endTime = b.end_time ?? old.end_time;
  if (!TIME_RE.test(startTime || '') || !TIME_RE.test(endTime || '')) throw new HttpError(400, 'اكتب ساعة البداية وساعة النهاية');
  if (endDay < day || (endDay === day && endTime < startTime)) throw new HttpError(400, 'نهاية المشوار قبل بدايته');
  if (endDay > addDays(day, 14)) throw new HttpError(400, 'المشوار طويل كتير. قسّمه لأكتر من مشوار');
  const startKm = km(b.start_km ?? old.start_km);
  const endKm = km(b.end_km ?? old.end_km);
  if (startKm === null || endKm === null) throw new HttpError(400, 'اكتب عداد الكيلومترات ببداية المشوار ونهايته');
  if (endKm < startKm) throw new HttpError(400, 'عداد النهاية أقل من عداد البداية');
  if (endKm - startKm > MAX_TRIP_KM) throw new HttpError(400, 'المسافة كبيرة كتير لمشوار واحد. تأكد من العداد');
  const pick = (k, max) => str(b[k] ?? old[k], max);
  const d = {
    vehicle_id: vehicle.id, kind, day, end_day: endDay, start_time: startTime, end_time: endTime, start_km: startKm, end_km: endKm,
    from_place: pick('from_place', 160), to_place: pick('to_place', 160), purpose: pick('purpose', 200), partner: pick('partner', 160),
    ...driverInput(req, b, old),
  };
  if (kind === 'business') {
    if (!d.to_place) throw new HttpError(400, 'اكتب لوين كان المشوار');
    if (!d.purpose) throw new HttpError(400, 'اكتب سبب المشوار');
  } else {
    // private trips and the way between home and work: the kilometres are all the book needs (and all it should keep)
    d.from_place = ''; d.to_place = ''; d.partner = '';
    d.purpose = kind === 'commute' ? 'Wohnung – Betrieb' : '';
  }
  if (vehicle.ordered && !d.driver_address) throw new HttpError(400, 'على هالسيارة أمر دفتر سواقة من الدائرة: اكتب عنوان السايق');
  return d;
}

const FIELDS = ['vehicle_id', 'kind', 'driver_kind', 'employee_id', 'driver_name', 'driver_address', 'day', 'start_time', 'end_day', 'end_time', 'start_km', 'end_km', 'from_place', 'to_place', 'purpose', 'partner'];
const FIELD_DE = {
  vehicle_id: 'Fahrzeug', kind: 'Art', driver_kind: 'Fahrer (Art)', employee_id: 'Mitarbeiter', driver_name: 'Fahrer', driver_address: 'Anschrift Fahrer',
  day: 'Datum', start_time: 'Abfahrt', end_day: 'Ankunft (Datum)', end_time: 'Ankunft', start_km: 'km-Stand Beginn', end_km: 'km-Stand Ende',
  from_place: 'Start', to_place: 'Ziel', purpose: 'Zweck', partner: 'Geschäftspartner',
};

function userName(req) {
  return str(req.user?.name || req.user?.email || '', 100);
}

function monthTrips(ym, vehicleId) {
  const { start, end } = monthRange(ym);
  return db.prepare(`${TRIP_SELECT} WHERE t.day BETWEEN ? AND ? ${vehicleId ? 'AND t.vehicle_id = ?' : ''} ORDER BY v.plate COLLATE NOCASE, t.day, t.start_time, t.id`)
    .all(...[start, end, ...(vehicleId ? [Number(vehicleId)] : [])]);
}
/** The trips of a month (cancelled ones too: they stay in the book). For the accountant's package. */
export const tripsOfMonth = (ym) => monthTrips(ym);

function totalsOf(list) {
  const t = { business_km: 0, private_km: 0, commute_km: 0, trips: 0 };
  for (const x of list) {
    if (x.status !== 'done') continue;
    t[`${x.kind}_km`] += x.end_km - x.start_km;
    t.trips += 1;
  }
  return t;
}

tripsRouter.get('/trips', wrap((req, res) => {
  const ym = assertYm(String(req.query.ym || todayLocal().slice(0, 7)));
  const vehicleId = req.query.vehicle ? Number(req.query.vehicle) : null;
  const rows = monthTrips(ym, vehicleId);
  const drivers = db.prepare("SELECT id, first_name, last_name, address FROM employees WHERE deleted_at IS NULL ORDER BY last_name COLLATE NOCASE, first_name COLLATE NOCASE").all()
    .map((e) => ({ id: e.id, name: fullName(e), address: e.address }));
  const open = db.prepare(`${TRIP_SELECT} WHERE t.status = 'open' ORDER BY t.id`).all().map((t) => tripOut(t, { gap: false }));
  res.json({
    ym, vehicles: listVehicles(), trips: rows.map((t) => tripOut(t)), open, totals: totalsOf(rows), drivers, owner: ownerName(req),
    lateDays: LATE_DAYS, canEdit: !isAccountant(req),
  });
}));

tripsRouter.post('/trips', wrap((req, res) => {
  const d = tripInput(req, req.body || {});
  if (db.prepare("SELECT 1 FROM trips WHERE vehicle_id = ? AND status = 'open'").get(d.vehicle_id)) throw new HttpError(400, 'في مشوار شغّال هلق بهالسيارة. خلّصه أول');
  const info = db.prepare(`INSERT INTO trips (vehicle_id, kind, driver_kind, employee_id, driver_name, driver_address, day, start_time, end_day, end_time, start_km, end_km,
      from_place, to_place, purpose, partner, status, source, created_by, created_at)
    VALUES (@vehicle_id, @kind, @driver_kind, @employee_id, @driver_name, @driver_address, @day, @start_time, @end_day, @end_time, @start_km, @end_km,
      @from_place, @to_place, @purpose, @partner, 'done', 'office', @created_by, @created_at)`).run({ ...d, created_by: userName(req), created_at: nowUtc() });
  audit(req, 'create', 'trip', info.lastInsertRowid, `${d.day} ${d.end_km - d.start_km} km`);
  res.json(tripOut(tripRow(info.lastInsertRowid)));
}));

/** A change to a written trip: only with a reason, and the old values stay readable in the book. */
tripsRouter.put('/trips/:id', wrap((req, res) => {
  const old = tripRow(req.params.id);
  if (old.status === 'void') throw new HttpError(400, 'هالمشوار ملغي وما بيتعدّل');
  if (old.status === 'open') throw new HttpError(400, 'المشوار لسا شغّال. خلّصه أول');
  const reason = str(req.body?.reason, 300);
  if (reason.length < 3) throw new HttpError(400, 'اكتب سبب التعديل. بيضل محفوظ بالدفتر مع القيمة القديمة');
  const d = tripInput(req, req.body || {}, old);
  if (d.vehicle_id !== old.vehicle_id) throw new HttpError(400, 'ما فيك تنقل مشوار لسيارة تانية. ألغيه وسجّله من جديد');
  const changed = FIELDS.filter((k) => String(d[k] ?? '') !== String(old[k] ?? ''));
  if (!changed.length) return res.json(tripOut(old));
  const change = changed.map((k) => ({ field: k, from: old[k] ?? '', to: d[k] ?? '' }));
  tx(() => {
    db.prepare(`UPDATE trips SET kind=@kind, driver_kind=@driver_kind, employee_id=@employee_id, driver_name=@driver_name, driver_address=@driver_address,
      day=@day, start_time=@start_time, end_day=@end_day, end_time=@end_time, start_km=@start_km, end_km=@end_km,
      from_place=@from_place, to_place=@to_place, purpose=@purpose, partner=@partner WHERE id=@id`).run({ ...d, id: old.id });
    db.prepare('INSERT INTO trip_edits (trip_id, at, user_name, change, reason) VALUES (?,?,?,?,?)').run(old.id, nowUtc(), userName(req), JSON.stringify(change), reason);
  });
  audit(req, 'update', 'trip', old.id, changed.join(','));
  res.json(tripOut(tripRow(old.id)));
}));

/** A trip written by mistake: cancelled with a reason. It stays in the book, crossed out. */
tripsRouter.post('/trips/:id/void', wrap((req, res) => {
  const old = tripRow(req.params.id);
  if (old.status === 'void') return res.json(tripOut(old));
  const reason = str(req.body?.reason, 300);
  if (reason.length < 3) throw new HttpError(400, 'اكتب سبب الإلغاء. المشوار بيضل بالدفتر كملغي');
  tx(() => {
    db.prepare("UPDATE trips SET status = 'void', void_reason = ?, voided_at = ?, end_km = COALESCE(end_km, start_km), end_day = COALESCE(end_day, day), end_time = COALESCE(end_time, start_time) WHERE id = ?")
      .run(reason, nowUtc(), old.id);
    db.prepare('INSERT INTO trip_edits (trip_id, at, user_name, change, reason) VALUES (?,?,?,?,?)').run(old.id, nowUtc(), userName(req), JSON.stringify([{ field: 'status', from: old.status, to: 'void' }]), reason);
  });
  audit(req, 'void', 'trip', old.id, reason.slice(0, 80));
  res.json(tripOut(tripRow(old.id)));
}));

tripsRouter.get('/trips/:id/edits', wrap((req, res) => {
  const t = tripRow(req.params.id);
  res.json(db.prepare('SELECT at, user_name, change, reason FROM trip_edits WHERE trip_id = ? ORDER BY id').all(t.id).map((e) => {
    let change = [];
    try { change = JSON.parse(e.change); } catch { /* an old line: shown without details */ }
    return { at: e.at, user_name: e.user_name, reason: e.reason, change };
  }));
}));

/** The office ends a trip a driver forgot to end (the driver's own entry stays; the end is the office's). */
tripsRouter.post('/trips/:id/finish', wrap((req, res) => {
  const old = tripRow(req.params.id);
  if (old.status !== 'open') throw new HttpError(400, 'المشوار مو شغّال');
  const now = nowLocal();
  const d = tripInput(req, { end_day: now.slice(0, 10), end_time: now.slice(11, 16), ...(req.body || {}), vehicle_id: old.vehicle_id, day: old.day, start_time: old.start_time, start_km: old.start_km }, old);
  db.prepare(`UPDATE trips SET status = 'done', kind=@kind, end_day=@end_day, end_time=@end_time, end_km=@end_km, from_place=@from_place, to_place=@to_place,
    purpose=@purpose, partner=@partner WHERE id=@id`).run({ ...d, id: old.id });
  db.prepare('INSERT INTO trip_edits (trip_id, at, user_name, change, reason) VALUES (?,?,?,?,?)')
    .run(old.id, nowUtc(), userName(req), JSON.stringify([{ field: 'status', from: 'open', to: 'done' }]), 'Fahrt vom Büro beendet');
  audit(req, 'finish', 'trip', old.id, `${d.end_km - d.start_km} km`);
  res.json(tripOut(tripRow(old.id)));
}));

// ───────────── The year: kilometres per car, the business share, the flat amount for a private car ─────────────

export function yearSummary(year) {
  const rows = db.prepare(`${TRIP_SELECT} WHERE t.status = 'done' AND t.day BETWEEN ? AND ?`).all(`${year}-01-01`, `${year}-12-31`);
  const by = new Map();
  for (const t of rows) {
    const k = t.vehicle_id;
    if (!by.has(k)) by.set(k, { vehicle_id: k, plate: t.plate, name: t.vehicle_name, kind: t.vehicle_kind, rate_cents: t.rate_cents, business_km: 0, private_km: 0, commute_km: 0, trips: 0 });
    const x = by.get(k);
    x[`${t.kind}_km`] += t.end_km - t.start_km;
    x.trips += 1;
  }
  return [...by.values()].map((x) => {
    const total = x.business_km + x.private_km + x.commute_km;
    return {
      ...x, total_km: total,
      business_share: total ? Math.round((x.business_km / total) * 1000) / 10 : null,
      // the owner's own car on business trips: kilometres times the flat rate (Germany: 0,30 € per km)
      allowance_cents: x.kind === 'private' ? x.business_km * x.rate_cents : null,
    };
  }).sort((a, b) => a.plate.localeCompare(b.plate));
}

tripsRouter.get('/trips/summary', wrap((req, res) => {
  const year = /^\d{4}$/.test(String(req.query.year || '')) ? Number(req.query.year) : Number(todayLocal().slice(0, 4));
  res.json({ year, vehicles: yearSummary(year) });
}));

// ───────────── The book on paper: PDF and CSV ─────────────

const fmtKm = (n) => (n === null || n === undefined ? '' : String(n).replace(/\B(?=(\d{3})+(?!\d))/g, '.'));

function editsOf(ids) {
  if (!ids.length) return [];
  return db.prepare(`SELECT e.*, t.day, t.start_time FROM trip_edits e JOIN trips t ON t.id = e.trip_id WHERE e.trip_id IN (${ids.map(() => '?').join(',')}) ORDER BY e.id`).all(...ids);
}

/** Trips of a period as the lines of the book: [{ vehicle, rows, totals }], one block per car. */
function bookOf(start, end, vehicleId) {
  const rows = db.prepare(`${TRIP_SELECT} WHERE t.status != 'open' AND t.day BETWEEN ? AND ? ${vehicleId ? 'AND t.vehicle_id = ?' : ''} ORDER BY v.plate COLLATE NOCASE, t.day, t.start_time, t.id`)
    .all(...[start, end, ...(vehicleId ? [Number(vehicleId)] : [])]).map((t) => ({ ...t, out: tripOut(t) }));
  const blocks = new Map();
  for (const t of rows) {
    if (!blocks.has(t.vehicle_id)) blocks.set(t.vehicle_id, { vehicle: { id: t.vehicle_id, plate: t.plate, name: t.vehicle_name, kind: t.vehicle_kind, ordered: !!t.ordered, rate_cents: t.rate_cents }, rows: [] });
    blocks.get(t.vehicle_id).rows.push(t);
  }
  return [...blocks.values()].map((b) => ({ ...b, totals: totalsOf(b.rows), edits: editsOf(b.rows.map((r) => r.id)) }));
}

function csvOf(start, end, vehicleId) {
  const head = ['Fahrzeug', 'Kennzeichen', 'Nr.', 'Datum', 'Abfahrt', 'Ankunft (Datum)', 'Ankunft', 'km-Stand Beginn', 'km-Stand Ende', 'km', 'Art', 'Start', 'Ziel', 'Zweck',
    'Geschäftspartner', 'Fahrer', 'Anschrift Fahrer', 'Status', 'Erfasst am', 'Erfasst von', 'Nachträglich erfasst', 'Nicht erfasste km davor', 'Storno-Grund', 'Änderungen'];
  const rows = [head];
  for (const b of bookOf(start, end, vehicleId)) {
    b.rows.forEach((t, i) => {
      const o = t.out;
      rows.push([b.vehicle.name, b.vehicle.plate, String(i + 1), fmtDate(t.day), t.start_time, fmtDate(t.end_day), t.end_time, String(t.start_km), String(t.end_km), String(t.end_km - t.start_km),
        KIND_DE[t.kind], t.from_place, t.to_place, t.purpose, t.partner, t.driver_name, t.driver_address, t.status === 'void' ? 'storniert' : 'gültig',
        fmtDate(o.entered_day), t.created_by || (t.source === 'worker' ? t.driver_name : ''), o.late ? 'ja' : 'nein', o.gap_km ? String(o.gap_km) : '', t.void_reason || '', String(o.edits)]);
    });
    rows.push([b.vehicle.name, b.vehicle.plate, '', '', '', '', '', '', '', String(b.totals.business_km + b.totals.private_km + b.totals.commute_km), 'Summe', '', '', `geschäftlich ${b.totals.business_km} km · privat ${b.totals.private_km} km · Wohnung–Betrieb ${b.totals.commute_km} km`]);
  }
  return '\ufeff' + rows.map((r) => [...r, ...Array(Math.max(0, head.length - r.length)).fill('')].map(csvEscape).join(';')).join('\r\n');
}

async function pdfOf(start, end, vehicleId, label) {
  const settings = getSettings();
  const blocks = bookOf(start, end, vehicleId);
  const doc = new PDFDocument({ size: 'A4', layout: 'landscape', margins: { top: 40, bottom: 34, left: 36, right: 36 }, bufferPages: true,
    info: { Title: `Fahrtenbuch ${label}`, Author: settings.company.name } });
  registerFonts(doc, 'inter');
  const accent = safeHex(settings.invoice.accentColor);
  const PW = 841.89;
  const W = PW - 72;
  const dark = '#111827';
  const mid = '#6b7280';
  let y = 40;
  const text = (s, x, yy, o = {}) => doc.font(o.font || 'R').fontSize(o.size || 8).fillColor(o.color || dark).text(String(s ?? ''), x, yy, { width: o.width, align: o.align || 'left', lineBreak: o.lineBreak ?? true });
  // Nr | Datum | Zeit | km Beginn | km Ende | km | Art | Strecke | Zweck / Geschäftspartner | Fahrer
  const cols = [22, 50, 62, 50, 50, 34, 58, 170, 170, 103.89];
  const heads = ['Nr.', 'Datum', 'Zeit', 'km Beginn', 'km Ende', 'km', 'Art', 'Start → Ziel', 'Zweck · Geschäftspartner', 'Fahrer'];
  const xs = cols.reduce((a, w, i) => [...a, (a[i - 1] ?? 36) + (i ? cols[i - 1] : 0)], []);
  const tableHead = () => {
    doc.rect(36, y, W, 16).fill('#f3f4f6');
    heads.forEach((h, i) => text(h, xs[i] + 3, y + 4.5, { font: 'B', size: 7, width: cols[i] - 6, lineBreak: false }));
    y += 18;
  };
  const pageHead = (b) => {
    text(settings.company.name, 36, y, { font: 'B', size: 10, color: accent });
    text(`Erstellt am ${fmtDate(todayLocal())}`, 36, y, { size: 7.5, color: mid, width: W, align: 'right' });
    y += 16;
    text(`Fahrtenbuch ${label}`, 36, y, { font: 'B', size: 15 });
    y += 21;
    text(`Fahrzeug: ${[b.vehicle.plate, b.vehicle.name].filter(Boolean).join(' · ')}${b.vehicle.kind === 'private' ? ' (Privatfahrzeug des Inhabers, betriebliche Fahrten)' : ''}`, 36, y, { size: 9, font: 'M' });
    y += 13;
    if (b.vehicle.ordered) { text('Für dieses Fahrzeug besteht eine Fahrtenbuchauflage (§ 31a StVZO): Fahrer mit Anschrift, Beginn und Ende jeder Fahrt, Unterschrift.', 36, y, { size: 7.5, color: mid, width: W }); y += 11; }
    y += 4;
    tableHead();
  };
  const ensure = (h, b) => { if (y + h > 545) { doc.addPage(); y = 40; if (b) { text(`Fahrtenbuch ${label} · ${b.vehicle.plate} (Fortsetzung)`, 36, y, { font: 'B', size: 9 }); y += 14; tableHead(); } } };

  if (!blocks.length) {
    text(settings.company.name, 36, y, { font: 'B', size: 10, color: accent });
    y += 16;
    text(`Fahrtenbuch ${label}`, 36, y, { font: 'B', size: 15 });
    y += 26;
    text('In diesem Zeitraum sind keine Fahrten eingetragen.', 36, y, { size: 9, color: mid });
  }
  blocks.forEach((b, bi) => {
    if (bi) { doc.addPage(); y = 40; }
    pageHead(b);
    let notes = 0;
    b.rows.forEach((t, i) => {
      const o = t.out;
      const voided = t.status === 'void';
      const route = t.kind === 'business' ? [t.from_place, t.to_place].filter(Boolean).join(' → ') : '';
      const why = t.kind === 'business' ? [t.purpose, t.partner].filter(Boolean).join(' · ') : t.kind === 'commute' ? 'Wohnung – Betrieb' : '';
      const driver = b.vehicle.ordered && t.driver_address ? `${t.driver_name}\n${t.driver_address}` : t.driver_name;
      const flags = [voided ? `STORNIERT: ${t.void_reason || ''}` : '', o.late ? `nachträglich erfasst am ${fmtDate(o.entered_day)}` : '', o.gap_km > 0 ? `davor ${fmtKm(o.gap_km)} km nicht erfasst` : o.gap_km < 0 ? `km-Stand überschneidet sich mit der Fahrt davor (${fmtKm(-o.gap_km)} km)` : '', o.edits && !voided ? `${o.edits}× geändert (siehe Protokoll)` : ''].filter(Boolean).join(' · ');
      const time = t.end_day !== t.day ? `${t.start_time} – ${fmtDate(t.end_day).slice(0, 6)} ${t.end_time}` : `${t.start_time} – ${t.end_time}`;
      const cells = [String(i + 1), fmtDate(t.day), time, fmtKm(t.start_km), fmtKm(t.end_km), voided ? '–' : fmtKm(t.end_km - t.start_km), KIND_DE[t.kind], route, why, driver];
      doc.font('R').fontSize(7.5);
      const h = Math.max(12, ...cells.map((c, ci) => doc.heightOfString(String(c), { width: cols[ci] - 6 }) + 4)) + (flags ? 9 : 0);
      ensure(h + 2, b);
      const color = voided ? '#9ca3af' : dark;
      cells.forEach((c, ci) => text(c, xs[ci] + 3, y + 2, { size: 7.5, width: cols[ci] - 6, color, align: ci >= 3 && ci <= 5 ? 'right' : 'left' }));
      if (flags) { text(flags, xs[1] + 3, y + h - 9, { size: 6.5, color: voided ? '#b91c1c' : '#b45309', width: W - cols[0] - 6, lineBreak: false }); notes += 1; }
      y += h;
      doc.moveTo(36, y).lineTo(36 + W, y).lineWidth(0.4).strokeColor('#e5e7eb').stroke();
      y += 2;
    });
    ensure(46);
    y += 6;
    const tt = b.totals;
    const total = tt.business_km + tt.private_km + tt.commute_km;
    text(`Summe: ${fmtKm(total)} km  ·  geschäftlich ${fmtKm(tt.business_km)} km  ·  privat ${fmtKm(tt.private_km)} km  ·  Wohnung – Betrieb ${fmtKm(tt.commute_km)} km${total ? `  ·  geschäftlicher Anteil ${(Math.round((tt.business_km / total) * 1000) / 10).toString().replace('.', ',')} %` : ''}`, 36, y, { font: 'B', size: 8.5, width: W });
    y += 13;
    if (b.vehicle.kind === 'private') {
      text(`Kilometerpauschale: ${fmtKm(tt.business_km)} km × ${(b.vehicle.rate_cents / 100).toFixed(2).replace('.', ',')} € = ${((tt.business_km * b.vehicle.rate_cents) / 100).toFixed(2).replace('.', ',')} €`, 36, y, { size: 8.5, width: W });
      y += 13;
    }
    if (b.vehicle.ordered) {
      ensure(40);
      y += 14;
      doc.moveTo(36, y + 14).lineTo(260, y + 14).lineWidth(0.6).strokeColor(dark).stroke();
      text('Ort, Datum, Unterschrift Fahrer / Halter', 36, y + 17, { size: 7, color: mid });
      y += 30;
    }
    if (b.edits.length) {
      ensure(40);
      y += 8;
      text('Protokoll der Änderungen und Stornierungen', 36, y, { font: 'B', size: 9 });
      y += 13;
      for (const e of b.edits) {
        let change = [];
        try { change = JSON.parse(e.change); } catch { /* shown without details */ }
        const what = change.map((c) => (c.field === 'status' ? `Status: ${c.from} → ${c.to}` : `${FIELD_DE[c.field] || c.field}: „${c.from}“ → „${c.to}“`)).join('; ');
        const line = `${fmtDate(utcToLocal(Date.parse(e.at)).slice(0, 10))} ${utcToLocal(Date.parse(e.at)).slice(11, 16)} · ${e.user_name || '—'} · Fahrt vom ${fmtDate(e.day)} ${e.start_time}: ${what}. Grund: ${e.reason}`;
        doc.font('R').fontSize(7.5);
        const h = doc.heightOfString(line, { width: W }) + 3;
        ensure(h);
        text(line, 36, y, { size: 7.5, width: W, color: '#374151' });
        y += h;
      }
    }
  });
  const range = doc.bufferedPageRange();
  for (let i = 0; i < range.count; i++) {
    doc.switchToPage(range.start + i);
    doc.page.margins.bottom = 0;
    doc.font('R').fontSize(6.5).fillColor(mid).text(`${settings.company.name} · Fahrtenbuch ${label} · Seite ${i + 1} von ${range.count} · Einträge werden nicht gelöscht; Änderungen und Stornierungen sind protokolliert.`, 36, 572, { width: W, align: 'center', lineBreak: false });
  }
  return pdfToBuffer(doc);
}

const MONTHS_DE = ['Januar', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember'];
const ymLabel = (ym) => `${MONTHS_DE[Number(ym.slice(5)) - 1]} ${ym.slice(0, 4)}`;

export const tripsCsv = (ym) => { const { start, end } = monthRange(ym); return csvOf(start, end); };
export const tripsPdf = (ym) => { const { start, end } = monthRange(ym); return pdfOf(start, end, null, ymLabel(ym)); };

/** ?ym=2026-03 or ?year=2026, optionally one car (?vehicle=ID) → { start, end, label, file } */
function periodOf(q) {
  if (/^\d{4}$/.test(String(q.year || ''))) return { start: `${q.year}-01-01`, end: `${q.year}-12-31`, label: String(q.year), file: String(q.year) };
  const ym = assertYm(String(q.ym || ''));
  return { ...monthRange(ym), label: ymLabel(ym), file: ym };
}

tripsRouter.get('/trips/export.pdf', wrap(async (req, res) => {
  const p = periodOf(req.query);
  const v = req.query.vehicle ? vehicleRow(req.query.vehicle) : null;
  const buf = await pdfOf(p.start, p.end, v?.id, p.label);
  const name = `Fahrtenbuch_${v ? `${safeFileName(v.plate, 20)}_` : ''}${p.file}.pdf`;
  res.type('application/pdf').setHeader('Content-Disposition', `${req.query.download ? 'attachment' : 'inline'}; filename="${name}"`);
  res.setHeader('Cache-Control', 'private, no-store');
  audit(req, 'export', 'trips', v?.id ?? null, name);
  res.send(buf);
}));

tripsRouter.get('/trips/export.csv', wrap((req, res) => {
  const p = periodOf(req.query);
  const v = req.query.vehicle ? vehicleRow(req.query.vehicle) : null;
  const name = `Fahrtenbuch_${v ? `${safeFileName(v.plate, 20)}_` : ''}${p.file}.csv`;
  res.type('text/csv; charset=utf-8').setHeader('Content-Disposition', `attachment; filename="${name}"`);
  res.setHeader('Cache-Control', 'private, no-store');
  audit(req, 'export', 'trips', v?.id ?? null, name);
  res.send(csvOf(p.start, p.end, v?.id));
}));

// ───────────── The driver's own phone: start a trip in a company car, end it ─────────────

const SUSPENDED = 'حسابك موقوف. راجع صاحب الشغل';
function workerOf(req) {
  if (req.user?.role !== 'worker' || !req.user.employeeId) throw new HttpError(403, SUSPENDED);
  const e = db.prepare('SELECT * FROM employees WHERE id = ? AND deleted_at IS NULL').get(req.user.employeeId);
  if (!e || (e.end_date && e.end_date < todayLocal())) throw new HttpError(403, SUSPENDED);
  return e;
}
const workerTrip = (t) => (t ? {
  id: t.id, vehicle_id: t.vehicle_id, plate: t.plate, vehicle_name: t.vehicle_name, day: t.day, start_time: t.start_time, end_day: t.end_day, end_time: t.end_time,
  start_km: t.start_km, end_km: t.end_km, km: t.end_km === null || t.end_km === undefined ? null : t.end_km - t.start_km, from_place: t.from_place, to_place: t.to_place, purpose: t.purpose, partner: t.partner, status: t.status,
} : null);
const openTripOf = (employeeId) => db.prepare(`${TRIP_SELECT} WHERE t.employee_id = ? AND t.status = 'open' ORDER BY t.id DESC`).get(employeeId);

tripsRouter.get('/trips/me', wrap((req, res) => {
  const e = workerOf(req);
  const cars = db.prepare("SELECT * FROM vehicles WHERE deleted_at IS NULL AND active = 1 AND kind = 'company' AND worker_use = 1 ORDER BY plate COLLATE NOCASE").all().map(vehicleOut)
    .map((v) => ({ id: v.id, plate: v.plate, name: v.name, last_km: v.last_km, busy: !!v.open_trip, ordered: v.ordered }));
  const recent = db.prepare(`${TRIP_SELECT} WHERE t.employee_id = ? AND t.status = 'done' ORDER BY t.day DESC, t.start_time DESC, t.id DESC LIMIT 5`).all(e.id).map(workerTrip);
  // where the worker usually drives to: the company's sites (names only)
  const places = db.prepare('SELECT name, city FROM sites WHERE deleted_at IS NULL AND active = 1 ORDER BY name COLLATE NOCASE LIMIT 100').all().map((s) => [s.name, s.city].filter(Boolean).join(', '));
  res.json({ enabled: cars.length > 0, vehicles: cars, open: workerTrip(openTripOf(e.id)), recent, places, address: e.address || '' });
}));

tripsRouter.post('/trips/me/start', wrap((req, res) => {
  const e = workerOf(req);
  const b = req.body || {};
  const v = vehicleRow(b.vehicle_id);
  if (!v.active || v.kind !== 'company' || !v.worker_use) throw new HttpError(400, 'هالسيارة مو متاحة للعمال');
  if (openTripOf(e.id)) throw new HttpError(400, 'عندك مشوار شغّال. خلّصه أول');
  if (db.prepare("SELECT 1 FROM trips WHERE vehicle_id = ? AND status = 'open'").get(v.id)) throw new HttpError(400, 'في مشوار شغّال هلق بهالسيارة. خلّصه أول');
  const startKm = km(b.start_km);
  if (startKm === null) throw new HttpError(400, 'اكتب رقم العداد هلق');
  const address = str(b.driver_address, 200) || e.address || '';
  if (v.ordered && !address) throw new HttpError(400, 'على هالسيارة أمر دفتر سواقة من الدائرة: اكتب عنوان السايق');
  const now = nowLocal();
  const info = db.prepare(`INSERT INTO trips (vehicle_id, kind, driver_kind, employee_id, driver_name, driver_address, day, start_time, start_km, from_place, status, source, created_by, created_at)
    VALUES (?, 'business', 'employee', ?, ?, ?, ?, ?, ?, ?, 'open', 'worker', ?, ?)`)
    .run(v.id, e.id, fullName(e), address, now.slice(0, 10), now.slice(11, 16), startKm, str(b.from_place, 160), fullName(e), nowUtc());
  audit(req, 'start', 'trip', info.lastInsertRowid, `${v.plate} ${startKm}`);
  res.json({ open: workerTrip(tripRow(info.lastInsertRowid)) });
}));

tripsRouter.post('/trips/me/stop', wrap((req, res) => {
  const e = workerOf(req);
  const t = openTripOf(e.id);
  if (!t) throw new HttpError(400, 'ما في مشوار شغّال');
  const b = req.body || {};
  const endKm = km(b.end_km);
  if (endKm === null) throw new HttpError(400, 'اكتب رقم العداد هلق');
  if (endKm < t.start_km) throw new HttpError(400, 'عداد النهاية أقل من عداد البداية');
  if (endKm - t.start_km > MAX_TRIP_KM) throw new HttpError(400, 'المسافة كبيرة كتير لمشوار واحد. تأكد من العداد');
  const to = str(b.to_place, 160);
  const purpose = str(b.purpose, 200);
  if (!to) throw new HttpError(400, 'اكتب لوين كان المشوار');
  if (!purpose) throw new HttpError(400, 'اكتب سبب المشوار');
  const now = nowLocal();
  db.prepare(`UPDATE trips SET status = 'done', end_day = ?, end_time = ?, end_km = ?, from_place = CASE WHEN ? != '' THEN ? ELSE from_place END, to_place = ?, purpose = ?, partner = ?, confirmed_at = ? WHERE id = ?`)
    .run(now.slice(0, 10), now.slice(11, 16), endKm, str(b.from_place, 160), str(b.from_place, 160), to, purpose, str(b.partner, 160), nowUtc(), t.id);
  audit(req, 'stop', 'trip', t.id, `${endKm - t.start_km} km`);
  res.json({ done: workerTrip(tripRow(t.id)) });
}));
