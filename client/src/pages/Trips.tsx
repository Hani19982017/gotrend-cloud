// The logbook of trips: the company's cars with their plates and every trip (driver, clock times, odometer, from
// where to where, why). Nothing is deleted: a change needs a reason and stays readable, a wrong trip is cancelled.
import React, { useEffect, useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Car, Plus, Download, FileText, ChevronLeft, ChevronRight, Gauge, User as UserIcon, History, Ban, TriangleAlert, Route as RouteIcon, Pencil, Flag } from 'lucide-react';
import { api, downloadFrom } from '../lib/api';
import { Badge, Button, Card, Empty, ErrorBox, Field, Loading, PageHeader, Segmented, Sheet, cx, useAsync, useUi } from '../components/ui';
import { Toggle } from './Recurring';
import { currentYm, fmtDate, fmtDateTime, shiftYm, todayIso, ymLabel } from '../lib/format';
import { tr } from '../lib/i18n';
import { useMe } from '../lib/perm';

type Vehicle = {
  id: number; plate: string; name: string; kind: 'company' | 'private'; private_use: boolean; worker_use: boolean; ordered: boolean;
  rate_cents: number; start_km: number; notes: string; active: boolean; last_km: number; open_trip: number | null; trips: number;
};
type TripKind = 'business' | 'private' | 'commute';
type Trip = {
  id: number; vehicle_id: number; plate: string; vehicle_name: string; kind: TripKind;
  driver_kind: 'owner' | 'employee' | 'other'; employee_id: number | null; driver_name: string; driver_address: string;
  day: string; start_time: string; end_day: string | null; end_time: string | null; start_km: number; end_km: number | null; km: number | null;
  from_place: string; to_place: string; purpose: string; partner: string; status: 'open' | 'done' | 'void'; source: 'office' | 'worker';
  created_by: string; created_at: string; late: boolean; entered_day: string; void_reason: string | null; gap_km: number; edits: number;
};
type TripsData = {
  ym: string; vehicles: Vehicle[]; trips: Trip[]; open: Trip[]; totals: { business_km: number; private_km: number; commute_km: number; trips: number };
  drivers: { id: number; name: string; address: string }[]; owner: string; lateDays: number; canEdit: boolean;
};
type YearRow = { vehicle_id: number; plate: string; name: string; kind: 'company' | 'private'; rate_cents: number; business_km: number; private_km: number; commute_km: number; total_km: number; trips: number; business_share: number | null; allowance_cents: number | null };
type Edit = { at: string; user_name: string; reason: string; change: { field: string; from: string | number; to: string | number }[] };

const kmText = (n: number | null | undefined) => (n === null || n === undefined ? '—' : `${new Intl.NumberFormat('de-DE').format(n)} km`);
const euro = (cents: number) => new Intl.NumberFormat('de-DE', { style: 'currency', currency: 'EUR' }).format(cents / 100);
const kindLabel = (k: TripKind) => (k === 'business' ? tr('شغل') : k === 'private' ? tr('خاص') : tr('بيت – شغل'));
const nowTime = () => new Date().toTimeString().slice(0, 5);

// ───────────── A car ─────────────

function VehicleSheet({ open, onClose, v, workers }: { open: boolean; onClose: () => void; v: Vehicle | null; workers: boolean }) {
  const qc = useQueryClient();
  const { run, busy } = useAsync();
  const { confirm } = useUi();
  const blank = { plate: '', name: '', kind: 'company' as 'company' | 'private', start_km: '', private_use: false, worker_use: true, ordered: false, rate: '0,30', active: true, notes: '' };
  const [f, setF] = useState(blank);
  useEffect(() => {
    if (!open) return;
    setF(v ? { plate: v.plate, name: v.name, kind: v.kind, start_km: String(v.start_km), private_use: v.private_use, worker_use: v.worker_use, ordered: v.ordered,
      rate: (v.rate_cents / 100).toFixed(2).replace('.', ','), active: v.active, notes: v.notes } : blank);
  }, [open, v]); // eslint-disable-line react-hooks/exhaustive-deps
  const locked = !!v && v.trips > 0; // the book of a car is one book: plate, kind and first odometer stay
  const save = () => run(async () => {
    const body = { ...f, rate_cents: Math.round(Number(f.rate.replace(',', '.')) * 100) || 30 };
    await api(v ? `/trips/vehicles/${v.id}` : '/trips/vehicles', { method: v ? 'PUT' : 'POST', body });
    qc.invalidateQueries({ queryKey: ['trips'] });
    onClose();
  }, v ? tr('انحفظت السيارة') : tr('انضافت السيارة'));
  const remove = async () => {
    if (!v || !(await confirm({ title: tr('حذف السيارة؟'), text: tr('السيارة ما إلها مشاوير، فبتنحذف نهائياً.'), confirm: tr('حذف'), danger: true }))) return;
    run(async () => { await api(`/trips/vehicles/${v.id}`, { method: 'DELETE' }); qc.invalidateQueries({ queryKey: ['trips'] }); onClose(); }, tr('انحذفت السيارة'));
  };
  return (
    <Sheet open={open} onClose={onClose} title={v ? tr('تعديل السيارة') : tr('سيارة جديدة')} footer={<Button block loading={busy} onClick={save}>{tr('حفظ')}</Button>}>
      <div className="space-y-3 pt-1">
        <Segmented value={f.kind} onChange={(k) => !locked && setF({ ...f, kind: k })} options={[{ value: 'company', label: tr('سيارة الشركة') }, { value: 'private', label: tr('سيارتي الخاصة') }]} />
        {f.kind === 'private' && <p className="rounded-2xl bg-sky-50 p-3 text-sm text-sky-900 ring-1 ring-sky-100">{tr('سيارتك الخاصة اللي بتسوقها لمشاوير الشغل: بتسجّل مشاوير الشغل بس، والبرنامج بيحسبلك المبلغ عن كل كيلومتر كمصروف.')}</p>}
        <div className="grid grid-cols-2 gap-3">
          <Field label={tr('نمرة السيارة')}><input className="field" dir="ltr" value={f.plate} disabled={locked} onChange={(e) => setF({ ...f, plate: e.target.value.toUpperCase() })} placeholder="GE AB 1234" /></Field>
          <Field label={tr('العداد هلق (كم)')}><input className="field num" dir="ltr" inputMode="numeric" value={f.start_km} disabled={locked} onChange={(e) => setF({ ...f, start_km: e.target.value.replace(/[^\d]/g, '') })} placeholder="45200" /></Field>
        </div>
        {locked && <p className="text-xs text-gray-500">{tr('السيارة إلها مشاوير مسجّلة، فالنمرة والنوع وعداد البداية ما بيتغيروا.')}</p>}
        <Field label={tr('اسم السيارة (اختياري)')}><input className="field" dir="auto" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder={tr('مثلاً: الفان الأبيض')} /></Field>
        {f.kind === 'private' ? (
          <Field label={tr('المبلغ عن كل كيلومتر (يورو)')} hint={tr('بألمانيا 0,30 € لكل كيلومتر بالسيارة.')}><input className="field num" dir="ltr" inputMode="decimal" value={f.rate} onChange={(e) => setF({ ...f, rate: e.target.value })} /></Field>
        ) : (
          <>
            <Toggle label={tr('بتنستعمل لمشاوير خاصة كمان')} sub={tr('وقتها الضرايب بدها كل المشاوير: الخاصة بالكيلومترات بس، والمشوار بين البيت والشغل معلَّم.')} on={f.private_use} onChange={(x) => setF({ ...f, private_use: x })} />
            {workers && <Toggle label={tr('العمال بيسجّلوا مشاويرها من تلفونهم')} sub={tr('العامل بيبلّش المشوار وبيخلّصه من تطبيقه، والدفتر بيتعبّى لحاله.')} on={f.worker_use} onChange={(x) => setF({ ...f, worker_use: x })} />}
          </>
        )}
        <Toggle label={tr('عليها أمر دفتر سواقة من الدائرة')} sub={tr('وقتها بينكتب عنوان السايق مع كل مشوار، والدفتر المطبوع فيه خانة للتوقيع.')} on={f.ordered} onChange={(x) => setF({ ...f, ordered: x })} />
        {v && <Toggle label={tr('السيارة شغّالة')} sub={tr('سيارة موقوفة بتضل بالدفتر، بس ما بينضاف عليها مشاوير جديدة.')} on={f.active} onChange={(x) => setF({ ...f, active: x })} />}
        {v && v.trips === 0 && <Button variant="ghost" icon={<Ban className="size-4 text-red-500" />} onClick={remove}>{tr('حذف السيارة')}</Button>}
      </div>
    </Sheet>
  );
}

// ───────────── A trip ─────────────

type TripForm = {
  vehicle_id: string; kind: TripKind; driver_kind: 'owner' | 'employee' | 'other'; employee_id: string; driver_name: string; driver_address: string;
  day: string; start_time: string; end_day: string; end_time: string; start_km: string; end_km: string; from_place: string; to_place: string; purpose: string; partner: string; reason: string;
};

function TripSheet({ open, onClose, data, trip, finish }: { open: boolean; onClose: () => void; data: TripsData; trip: Trip | null; finish?: boolean }) {
  const qc = useQueryClient();
  const { run, busy } = useAsync();
  const { toast } = useUi();
  const active = data.vehicles.filter((v) => v.active || v.id === trip?.vehicle_id);
  const blank = (): TripForm => {
    const v = active[0];
    return { vehicle_id: v ? String(v.id) : '', kind: 'business', driver_kind: 'owner', employee_id: '', driver_name: '', driver_address: '', day: todayIso(), start_time: '', end_day: todayIso(), end_time: nowTime(),
      start_km: v ? String(v.last_km) : '', end_km: '', from_place: '', to_place: '', purpose: '', partner: '', reason: '' };
  };
  const [f, setF] = useState<TripForm>(blank);
  const [voiding, setVoiding] = useState(false);
  const [voidReason, setVoidReason] = useState('');
  const edits = useQuery<Edit[]>({ queryKey: ['trip-edits', trip?.id], queryFn: () => api(`/trips/${trip!.id}/edits`), enabled: open && !!trip && trip.edits > 0 });
  useEffect(() => {
    if (!open) return;
    setVoiding(false); setVoidReason('');
    setF(trip ? {
      vehicle_id: String(trip.vehicle_id), kind: trip.kind, driver_kind: trip.driver_kind, employee_id: trip.employee_id ? String(trip.employee_id) : '', driver_name: trip.driver_name, driver_address: trip.driver_address,
      day: trip.day, start_time: trip.start_time, end_day: trip.end_day || todayIso(), end_time: trip.end_time || nowTime(), start_km: String(trip.start_km), end_km: trip.end_km === null ? '' : String(trip.end_km),
      from_place: trip.from_place, to_place: trip.to_place, purpose: trip.purpose, partner: trip.partner, reason: '',
    } : blank());
  }, [open, trip]); // eslint-disable-line react-hooks/exhaustive-deps
  const v = data.vehicles.find((x) => String(x.id) === f.vehicle_id);
  const isVoid = trip?.status === 'void';
  const readOnly = !data.canEdit || isVoid;
  const editing = !!trip && !finish;
  const dist = f.start_km !== '' && f.end_km !== '' ? Number(f.end_km) - Number(f.start_km) : null;
  const business = !v?.private_use || f.kind === 'business';
  const pickVehicle = (id: string) => {
    const nv = data.vehicles.find((x) => String(x.id) === id);
    setF((p) => ({ ...p, vehicle_id: id, start_km: nv ? String(nv.last_km) : p.start_km, kind: nv?.private_use ? p.kind : 'business', driver_kind: nv?.kind === 'private' ? 'owner' : p.driver_kind }));
  };
  const save = () => run(async () => {
    const body = { ...f, vehicle_id: Number(f.vehicle_id), employee_id: f.employee_id ? Number(f.employee_id) : null };
    if (finish && trip) await api(`/trips/${trip.id}/finish`, { method: 'POST', body });
    else if (trip) await api(`/trips/${trip.id}`, { method: 'PUT', body });
    else await api('/trips', { method: 'POST', body });
    qc.invalidateQueries({ queryKey: ['trips'] });
    qc.invalidateQueries({ queryKey: ['trip-edits'] });
    onClose();
  }, trip ? tr('انحفظ المشوار') : tr('انضاف المشوار'));
  const doVoid = () => run(async () => {
    if (voidReason.trim().length < 3) { toast(tr('اكتب سبب الإلغاء'), 'error'); return; }
    await api(`/trips/${trip!.id}/void`, { method: 'POST', body: { reason: voidReason } });
    qc.invalidateQueries({ queryKey: ['trips'] });
    onClose();
  });
  const num = (k: 'start_km' | 'end_km') => (e: React.ChangeEvent<HTMLInputElement>) => setF({ ...f, [k]: e.target.value.replace(/[^\d]/g, '') });

  return (
    <Sheet open={open} onClose={onClose} wide title={finish ? tr('خلّص المشوار') : trip ? tr('المشوار') : tr('مشوار جديد')}
      footer={readOnly ? undefined : <Button block loading={busy} onClick={save}>{finish ? tr('خلّص المشوار') : tr('حفظ')}</Button>}>
      <div className="space-y-3 pt-1">
        {isVoid && <div className="rounded-2xl bg-red-50 p-3.5 text-sm text-red-900 ring-1 ring-red-100"><span className="font-bold">{tr('مشوار ملغي')}</span> · {trip?.void_reason}</div>}
        {trip?.late && <div className="rounded-2xl bg-amber-50 p-3 text-sm text-amber-900 ring-1 ring-amber-100">{tr('هالمشوار انكتب بـ {0}، يعني أكتر من {1} أيام بعد ما صار. الدفتر بيذكر هالشي.', [fmtDate(trip.entered_day), data.lateDays])}</div>}
        <fieldset disabled={readOnly} className="space-y-3">
          <Field label={tr('السيارة')}>
            <select className="field" value={f.vehicle_id} disabled={!!trip} onChange={(e) => pickVehicle(e.target.value)}>
              {active.map((x) => <option key={x.id} value={x.id}>{[x.plate, x.name].filter(Boolean).join(' · ')}</option>)}
            </select>
          </Field>
          {v?.private_use && (
            <Segmented value={f.kind} onChange={(k) => setF({ ...f, kind: k })} options={[{ value: 'business', label: tr('شغل') }, { value: 'private', label: tr('خاص') }, { value: 'commute', label: tr('بيت – شغل') }]} />
          )}
          {v?.kind !== 'private' && (
            <>
              <Segmented value={f.driver_kind} onChange={(k) => setF({ ...f, driver_kind: k })}
                options={[{ value: 'owner', label: data.owner || tr('صاحب الشغل') }, ...(data.drivers.length ? [{ value: 'employee' as const, label: tr('موظف') }] : []), { value: 'other', label: tr('غيره') }]} />
              {f.driver_kind === 'employee' && (
                <Field label={tr('مين ساق؟')}>
                  <select className="field" value={f.employee_id} onChange={(e) => setF({ ...f, employee_id: e.target.value, driver_address: data.drivers.find((d) => String(d.id) === e.target.value)?.address || '' })}>
                    <option value="">{tr('اختار الموظف')}</option>
                    {data.drivers.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
                  </select>
                </Field>
              )}
              {f.driver_kind === 'other' && <Field label={tr('اسم السايق')}><input className="field" dir="auto" value={f.driver_name} onChange={(e) => setF({ ...f, driver_name: e.target.value })} /></Field>}
            </>
          )}
          {v?.ordered && <Field label={tr('عنوان السايق')} hint={tr('مطلوب لأنو على هالسيارة أمر دفتر سواقة من الدائرة.')}><input className="field" dir="auto" value={f.driver_address} onChange={(e) => setF({ ...f, driver_address: e.target.value })} /></Field>}
          <div className="grid grid-cols-2 gap-3">
            <Field label={tr('تاريخ المشوار')}><input className="field" type="date" max={todayIso()} value={f.day} disabled={!!finish} onChange={(e) => setF({ ...f, day: e.target.value, end_day: f.end_day < e.target.value || f.end_day === f.day ? e.target.value : f.end_day })} /></Field>
            <Field label={tr('تاريخ الرجوع')}><input className="field" type="date" min={f.day} max={todayIso()} value={f.end_day} onChange={(e) => setF({ ...f, end_day: e.target.value })} /></Field>
            <Field label={tr('من الساعة')}><input className="field" type="time" value={f.start_time} disabled={!!finish} onChange={(e) => setF({ ...f, start_time: e.target.value })} /></Field>
            <Field label={tr('للساعة')}><input className="field" type="time" value={f.end_time} onChange={(e) => setF({ ...f, end_time: e.target.value })} /></Field>
            <Field label={tr('العداد بالبداية (كم)')}><input className="field num" dir="ltr" inputMode="numeric" value={f.start_km} disabled={!!finish} onChange={num('start_km')} /></Field>
            <Field label={tr('العداد بالنهاية (كم)')} hint={dist !== null && dist >= 0 ? tr('المسافة: {0}', [kmText(dist)]) : undefined} error={dist !== null && dist < 0 ? tr('أقل من عداد البداية') : undefined}>
              <input className="field num" dir="ltr" inputMode="numeric" value={f.end_km} onChange={num('end_km')} />
            </Field>
          </div>
          {business ? (
            <>
              <div className="grid grid-cols-2 gap-3">
                <Field label={tr('من وين')}><input className="field" dir="auto" value={f.from_place} onChange={(e) => setF({ ...f, from_place: e.target.value })} placeholder={tr('مثلاً: المكتب')} /></Field>
                <Field label={tr('لوين')}><input className="field" dir="auto" value={f.to_place} onChange={(e) => setF({ ...f, to_place: e.target.value })} placeholder={tr('العنوان أو المدينة')} /></Field>
              </div>
              <Field label={tr('سبب المشوار')}><input className="field" dir="auto" value={f.purpose} onChange={(e) => setF({ ...f, purpose: e.target.value })} placeholder={tr('مثلاً: تسليم بضاعة، زيارة زبون، شغل بالموقع')} /></Field>
              <Field label={tr('الزبون أو الجهة اللي زرتها')}><input className="field" dir="auto" value={f.partner} onChange={(e) => setF({ ...f, partner: e.target.value })} placeholder={tr('اسم الزبون أو الشركة')} /></Field>
            </>
          ) : (
            <p className="rounded-2xl bg-gray-50 p-3 text-sm text-gray-600">{f.kind === 'private' ? tr('المشوار الخاص بينكتب بالكيلومترات بس، بدون وين ولا ليش.') : tr('المشوار بين البيت ومكان الشغل بينكتب بالكيلومترات، ومعلَّم بالدفتر.')}</p>
          )}
          {editing && !readOnly && (
            <Field label={tr('سبب التعديل')} hint={tr('أي تعديل بيضل مكتوب بالدفتر مع القيمة القديمة. هيك بتطلب الضرايب.')}>
              <input className="field" dir="auto" value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} placeholder={tr('مثلاً: غلطة برقم العداد')} />
            </Field>
          )}
        </fieldset>
        {trip && (
          <div className="rounded-2xl bg-gray-50 p-3 text-xs text-gray-500">
            {tr('انكتب بـ {0}', [fmtDateTime(trip.created_at)])}{trip.created_by ? ` · ${trip.created_by}` : ''}{trip.source === 'worker' ? ` · ${tr('من تلفون السايق')}` : ''}
          </div>
        )}
        {!!edits.data?.length && (
          <div className="rounded-2xl bg-white p-3.5 ring-1 ring-gray-200">
            <div className="mb-2 flex items-center gap-2 text-sm font-bold"><History className="size-4" /> {tr('سجل التعديلات')}</div>
            <ul className="space-y-2 text-sm">
              {edits.data.map((e, i) => (
                <li key={i} className="border-s-2 border-gray-200 ps-3">
                  <div className="text-xs text-gray-500">{fmtDateTime(e.at)} · {e.user_name || '—'}</div>
                  <div className="text-gray-800" dir="auto">{e.reason}</div>
                  <div className="text-xs text-gray-500" dir="ltr">{e.change.map((c) => `${c.field}: ${c.from} → ${c.to}`).join(' · ')}</div>
                </li>
              ))}
            </ul>
          </div>
        )}
        {editing && !readOnly && (voiding ? (
          <div className="space-y-2 rounded-2xl bg-red-50 p-3.5 ring-1 ring-red-100">
            <Field label={tr('سبب الإلغاء')} hint={tr('المشوار ما بينحذف: بيضل بالدفتر كملغي مع السبب.')}><input className="field" dir="auto" value={voidReason} onChange={(e) => setVoidReason(e.target.value)} /></Field>
            <div className="flex gap-2"><Button variant="danger" size="sm" loading={busy} onClick={doVoid}>{tr('ألغي المشوار')}</Button><Button variant="ghost" size="sm" onClick={() => setVoiding(false)}>{tr('رجوع')}</Button></div>
          </div>
        ) : <Button variant="ghost" icon={<Ban className="size-4 text-red-500" />} onClick={() => setVoiding(true)}>{tr('ألغي المشوار')}</Button>)}
      </div>
    </Sheet>
  );
}

function TripCard({ t, onOpen, many }: { t: Trip; onOpen: () => void; many: boolean }) {
  const isVoid = t.status === 'void';
  return (
    <button type="button" onClick={onOpen} className={cx('group block w-full rounded-2xl bg-white p-4 text-start shadow-sm ring-1 ring-gray-200 transition hover:-translate-y-0.5 hover:shadow-md', isVoid && 'opacity-60')}>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className={cx('font-bold text-gray-900', isVoid && 'line-through')}>
            {t.kind === 'business' ? ([t.from_place, t.to_place].filter(Boolean).join(' ← ') || t.purpose) : kindLabel(t.kind)}
          </div>
          <div className="mt-0.5 text-sm text-gray-500"><span className="num" dir="ltr">{fmtDate(t.day)} · {t.start_time}–{t.end_time}</span></div>
        </div>
        <div className="shrink-0 text-end">
          <div className="num text-lg font-bold text-brand-700" dir="ltr">{kmText(t.km)}</div>
          <div className="num text-xs text-gray-400" dir="ltr">{t.start_km} → {t.end_km}</div>
        </div>
      </div>
      {t.kind === 'business' && (t.purpose || t.partner) && <div className="mt-1.5 text-sm text-gray-700" dir="auto">{[t.purpose, t.partner].filter(Boolean).join(' · ')}</div>}
      <div className="mt-2 flex flex-wrap items-center gap-1.5 text-xs">
        {many && <Badge tone="gray"><span dir="ltr">{t.plate}</span></Badge>}
        <Badge tone="blue"><UserIcon className="me-1 inline size-3" />{t.driver_name}</Badge>
        {t.kind !== 'business' && <Badge tone="violet">{kindLabel(t.kind)}</Badge>}
        {isVoid && <Badge tone="red">{tr('ملغي')}</Badge>}
        {t.late && !isVoid && <Badge tone="amber">{tr('انكتب متأخر')}</Badge>}
        {t.gap_km > 0 && !isVoid && <Badge tone="amber">{tr('{0} كم قبله مش مسجّلين', [t.gap_km])}</Badge>}
        {t.gap_km < 0 && !isVoid && <Badge tone="red">{tr('العداد متداخل مع المشوار اللي قبله')}</Badge>}
        {t.edits > 0 && !isVoid && <Badge tone="gray">{tr('معدَّل')}</Badge>}
      </div>
    </button>
  );
}

// ───────────── The year ─────────────

function YearView({ data }: { data: TripsData }) {
  const [year, setYear] = useState(Number(todayIso().slice(0, 4)));
  const q = useQuery<{ year: number; vehicles: YearRow[] }>({ queryKey: ['trips', 'year', year], queryFn: () => api(`/trips/summary?year=${year}`) });
  const dl = useAsync();
  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between rounded-2xl bg-white p-2 shadow-sm ring-1 ring-gray-200">
        <Button variant="ghost" size="sm" aria-label={tr('السنة اللي قبل')} icon={<ChevronRight className="flip-ltr size-5" />} onClick={() => setYear(year - 1)} />
        <div className="num font-bold" dir="ltr">{year}</div>
        <Button variant="ghost" size="sm" aria-label={tr('السنة اللي بعد')} disabled={year >= Number(todayIso().slice(0, 4))} icon={<ChevronLeft className="flip-ltr size-5" />} onClick={() => setYear(year + 1)} />
      </div>
      {q.isLoading ? <Loading /> : !q.data?.vehicles.length ? <Empty icon={<RouteIcon className="size-8" />} title={tr('ما في مشاوير بهالسنة')} /> : q.data.vehicles.map((r) => (
        <Card key={r.vehicle_id} className="p-4">
          <div className="flex items-center justify-between gap-3">
            <div className="font-bold"><span dir="ltr">{r.plate}</span>{r.name ? ` · ${r.name}` : ''}</div>
            <Button size="sm" variant="secondary" loading={dl.busy} icon={<Download className="size-4" />} onClick={() => dl.run(() => downloadFrom(`/trips/export.pdf?year=${year}&vehicle=${r.vehicle_id}&download=1`, `Fahrtenbuch_${r.plate}_${year}.pdf`))}>PDF</Button>
          </div>
          <div className="mt-3 grid grid-cols-2 gap-2 text-sm">
            <div className="rounded-2xl bg-gray-50 px-3 py-2"><div className="text-xs text-gray-500">{tr('كل الكيلومترات')}</div><div className="num font-bold" dir="ltr">{kmText(r.total_km)}</div></div>
            <div className="rounded-2xl bg-gray-50 px-3 py-2"><div className="text-xs text-gray-500">{tr('مشاوير الشغل')}</div><div className="num font-bold" dir="ltr">{kmText(r.business_km)}</div></div>
            {r.kind === 'company' && (r.private_km > 0 || r.commute_km > 0) && (
              <>
                <div className="rounded-2xl bg-gray-50 px-3 py-2"><div className="text-xs text-gray-500">{tr('خاص')}</div><div className="num font-bold" dir="ltr">{kmText(r.private_km)}</div></div>
                <div className="rounded-2xl bg-gray-50 px-3 py-2"><div className="text-xs text-gray-500">{tr('بيت – شغل')}</div><div className="num font-bold" dir="ltr">{kmText(r.commute_km)}</div></div>
              </>
            )}
            {r.business_share !== null && r.kind === 'company' && (r.private_km > 0 || r.commute_km > 0) && (
              <div className="col-span-2 rounded-2xl bg-emerald-50 px-3 py-2 text-emerald-900"><div className="text-xs">{tr('نسبة مشاوير الشغل')}</div><div className="num font-bold" dir="ltr">{String(r.business_share).replace('.', ',')} %</div></div>
            )}
            {r.allowance_cents !== null && (
              <div className="col-span-2 rounded-2xl bg-emerald-50 px-3 py-2 text-emerald-900"><div className="text-xs">{tr('مصروف الكيلومترات ({0} لكل كم)', [euro(r.rate_cents)])}</div><div className="num font-bold" dir="ltr">{euro(r.allowance_cents)}</div></div>
            )}
          </div>
        </Card>
      ))}
      {data.vehicles.some((v) => v.private_use) && (
        <p className="rounded-2xl bg-sky-50 p-3.5 text-sm leading-relaxed text-sky-900 ring-1 ring-sky-100">{tr('سيارة شركة بتنستعمل خاص كمان: الدفتر الكامل هو البديل عن قاعدة الواحد بالمية. أي طريقة أوفر إلك؟ هاد بيحسبه محاسبك، والدفتر بيعطيه الأرقام.')}</p>
      )}
    </div>
  );
}

// ───────────── The page ─────────────

export default function TripsPage() {
  const me = useMe();
  const [ym, setYm] = useState(currentYm());
  const [vehicle, setVehicle] = useState('all');
  const [tab, setTab] = useState<'trips' | 'cars' | 'year'>('trips');
  const q = useQuery<TripsData>({ queryKey: ['trips', ym, vehicle], queryFn: () => api(`/trips?ym=${ym}${vehicle !== 'all' ? `&vehicle=${vehicle}` : ''}`) });
  const [carSheet, setCarSheet] = useState<{ v: Vehicle | null } | null>(null);
  const [tripSheet, setTripSheet] = useState<{ t: Trip | null; finish?: boolean } | null>(null);
  const dl = useAsync();
  const d = q.data;
  const many = (d?.vehicles.length || 0) > 1;
  const anyPrivate = useMemo(() => !!d?.vehicles.some((v) => v.private_use), [d]);
  if (q.isLoading) return <Loading />;
  if (q.error || !d) return <ErrorBox error={q.error} />;
  const canEdit = d.canEdit;
  const file = `Fahrtenbuch_${ym}`;
  const qs = `ym=${ym}${vehicle !== 'all' ? `&vehicle=${vehicle}` : ''}`;

  return (
    <div className="animate-fade-up">
      <PageHeader title={tr('دفتر السواقة')} subtitle={tr('مشاوير سيارات الشغل بالكيلومتر والساعة: مين ساق، من وين لوين، وليش.')}
        actions={canEdit && d.vehicles.some((v) => v.active) ? <Button size="sm" icon={<Plus className="size-4" />} onClick={() => setTripSheet({ t: null })}>{tr('مشوار')}</Button> : undefined} />

      {!d.vehicles.length ? (
        <Empty icon={<Car className="size-8" />} title={tr('ضيف أول سيارة')} text={tr('سجّل سيارة الشغل بنمرتها ورقم العداد هلق، وبعدها بتسجّل كل مشوار بكبستين.')}
          action={canEdit ? <Button icon={<Plus className="size-4" />} onClick={() => setCarSheet({ v: null })}>{tr('سيارة جديدة')}</Button> : undefined} />
      ) : (
        <>
          <Segmented className="mb-4" value={tab} onChange={setTab} options={[{ value: 'trips', label: tr('المشاوير') }, { value: 'cars', label: tr('السيارات') }, { value: 'year', label: tr('السنة') }]} />

          {tab === 'trips' && (
            <div className="space-y-3">
              <div className="flex items-center justify-between rounded-2xl bg-white p-2 shadow-sm ring-1 ring-gray-200">
                <Button variant="ghost" size="sm" aria-label={tr('الشهر اللي قبل')} icon={<ChevronRight className="flip-ltr size-5" />} onClick={() => setYm(shiftYm(ym, -1))} />
                <div className="font-bold">{ymLabel(ym)}</div>
                <Button variant="ghost" size="sm" aria-label={tr('الشهر اللي بعد')} disabled={ym >= currentYm()} icon={<ChevronLeft className="flip-ltr size-5" />} onClick={() => setYm(shiftYm(ym, 1))} />
              </div>
              {many && (
                <select className="field" value={vehicle} onChange={(e) => setVehicle(e.target.value)} aria-label={tr('السيارة')}>
                  <option value="all">{tr('كل السيارات')}</option>
                  {d.vehicles.map((v) => <option key={v.id} value={v.id}>{[v.plate, v.name].filter(Boolean).join(' · ')}</option>)}
                </select>
              )}
              {d.open.map((t) => (
                <div key={t.id} className="flex items-center gap-3 rounded-2xl bg-emerald-50 p-3.5 text-sm text-emerald-900 ring-1 ring-emerald-200">
                  <span className="relative flex size-3 shrink-0"><span className="absolute inline-flex size-full animate-ping rounded-full bg-emerald-400 opacity-60" /><span className="relative inline-flex size-3 rounded-full bg-emerald-500" /></span>
                  <div className="min-w-0 flex-1"><div className="font-bold">{tr('مشوار شغّال هلق')} · <span dir="ltr">{t.plate}</span></div><div>{t.driver_name} · <span className="num" dir="ltr">{t.start_time}</span></div></div>
                  {canEdit && <Button size="sm" variant="secondary" icon={<Flag className="size-4" />} onClick={() => setTripSheet({ t, finish: true })}>{tr('خلّصه')}</Button>}
                </div>
              ))}
              <div className={cx('grid gap-2', anyPrivate ? 'grid-cols-3' : 'grid-cols-2')}>
                <div className="rounded-2xl bg-white p-3 shadow-sm ring-1 ring-gray-200"><div className="text-xs text-gray-500">{tr('مشاوير الشغل')}</div><div className="num text-lg font-bold text-brand-700" dir="ltr">{kmText(d.totals.business_km)}</div></div>
                {anyPrivate && <div className="rounded-2xl bg-white p-3 shadow-sm ring-1 ring-gray-200"><div className="text-xs text-gray-500">{tr('خاص')}</div><div className="num text-lg font-bold" dir="ltr">{kmText(d.totals.private_km + d.totals.commute_km)}</div></div>}
                <div className="rounded-2xl bg-white p-3 shadow-sm ring-1 ring-gray-200"><div className="text-xs text-gray-500">{tr('عدد المشاوير')}</div><div className="num text-lg font-bold" dir="ltr">{d.totals.trips}</div></div>
              </div>
              {!d.trips.length ? (
                <Empty icon={<RouteIcon className="size-8" />} title={tr('ما في مشاوير بهالشهر')} text={canEdit ? tr('سجّل المشوار بنفس اليوم: الضرايب بدها الدفتر ينكتب أول بأول.') : undefined} />
              ) : (
                <div className="space-y-2">{d.trips.map((t) => <TripCard key={t.id} t={t} many={many} onOpen={() => setTripSheet({ t })} />)}</div>
              )}
              {d.trips.length > 0 && (
                <div className="flex flex-wrap gap-2 pt-1">
                  <Button variant="secondary" loading={dl.busy} icon={<FileText className="size-4" />} onClick={() => dl.run(() => downloadFrom(`/trips/export.pdf?${qs}&download=1`, `${file}.pdf`))}>{tr('الدفتر PDF')}</Button>
                  <Button variant="ghost" loading={dl.busy} icon={<Download className="size-4" />} onClick={() => dl.run(() => downloadFrom(`/trips/export.csv?${qs}`, `${file}.csv`))}>CSV</Button>
                </div>
              )}
              <p className="flex items-start gap-2 rounded-2xl bg-gray-50 p-3 text-xs leading-relaxed text-gray-500"><TriangleAlert className="mt-0.5 size-4 shrink-0" />{tr('الدفتر مبني على شروط الضرايب: أول بأول، بدون حذف، وكل تعديل محفوظ. بس قبول الدفتر بيرجع لمكتب الضرايب، فراجعه مع محاسبك.')}</p>
            </div>
          )}

          {tab === 'cars' && (
            <div className="space-y-2">
              {d.vehicles.map((v) => (
                <button key={v.id} type="button" disabled={!canEdit} onClick={() => setCarSheet({ v })} className={cx('group flex w-full items-center gap-3 rounded-2xl bg-white p-4 text-start shadow-sm ring-1 ring-gray-200 transition hover:-translate-y-0.5 hover:shadow-md', !v.active && 'opacity-60')}>
                  <span className="flex size-11 shrink-0 items-center justify-center rounded-2xl bg-brand-50 text-brand-700"><Car className="icon-pop size-5.5" /></span>
                  <span className="min-w-0 flex-1">
                    <span className="block font-bold"><span dir="ltr">{v.plate}</span>{v.name ? ` · ${v.name}` : ''}</span>
                    <span className="mt-1 flex flex-wrap gap-1.5 text-xs">
                      <Badge tone={v.kind === 'company' ? 'blue' : 'violet'}>{v.kind === 'company' ? tr('سيارة الشركة') : tr('سيارتي الخاصة')}</Badge>
                      {v.private_use && <Badge tone="gray">{tr('شغل وخاص')}</Badge>}
                      {v.ordered && <Badge tone="amber">{tr('أمر من الدائرة')}</Badge>}
                      {!v.active && <Badge tone="gray">{tr('موقوفة')}</Badge>}
                      {v.open_trip && <Badge tone="green">{tr('بمشوار هلق')}</Badge>}
                    </span>
                  </span>
                  <span className="shrink-0 text-end"><span className="flex items-center gap-1 text-xs text-gray-500"><Gauge className="size-3.5" />{tr('العداد')}</span><span className="num block font-bold" dir="ltr">{kmText(v.last_km)}</span></span>
                  {canEdit && <Pencil className="size-4 shrink-0 text-gray-300" />}
                </button>
              ))}
              {canEdit && <Button variant="secondary" icon={<Plus className="size-4" />} onClick={() => setCarSheet({ v: null })}>{tr('سيارة جديدة')}</Button>}
            </div>
          )}

          {tab === 'year' && <YearView data={d} />}
        </>
      )}

      <VehicleSheet open={!!carSheet} onClose={() => setCarSheet(null)} v={carSheet?.v ?? null} workers={me.has('time')} />
      {d.vehicles.length > 0 && <TripSheet open={!!tripSheet} onClose={() => setTripSheet(null)} data={d} trip={tripSheet?.t ?? null} finish={tripSheet?.finish} />}
    </div>
  );
}
