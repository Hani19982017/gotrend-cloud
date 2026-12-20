// The driver's side of the logbook: start a trip in a company car (car, odometer), end it (odometer, where to, why).
// The clock times are the phone's moment of pressing; the office sees the trip in the book right away.
import React, { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Car, Play, Flag, Gauge, Route as RouteIcon } from 'lucide-react';
import { api } from '../lib/api';
import { tr } from '../lib/i18n';
import { fmtDate } from '../lib/format';
import { Button, Card, ErrorBox, Field, Loading, cx, useUi } from '../components/ui';

export type WorkerCar = { id: number; plate: string; name: string; last_km: number; busy: boolean; ordered: boolean };
export type WorkerTrip = { id: number; vehicle_id: number; plate: string; vehicle_name: string; day: string; start_time: string; end_day: string | null; end_time: string | null; start_km: number; end_km: number | null; km: number | null; from_place: string; to_place: string; purpose: string; partner: string; status: string };
export type WorkerTripsData = { enabled: boolean; vehicles: WorkerCar[]; open: WorkerTrip | null; recent: WorkerTrip[]; places: string[]; address: string };

const km = (n: number | null) => (n === null ? '—' : `${new Intl.NumberFormat('de-DE').format(n)} km`);
const digits = (s: string) => s.replace(/[^\d]/g, '');

export default function WorkerTrips() {
  const qc = useQueryClient();
  const ui = useUi();
  const q = useQuery<WorkerTripsData>({ queryKey: ['trips-me'], queryFn: () => api('/trips/me'), refetchInterval: 60_000 });
  const [car, setCar] = useState('');
  const [startKm, setStartKm] = useState('');
  const [from, setFrom] = useState('');
  const [address, setAddress] = useState('');
  const [endKm, setEndKm] = useState('');
  const [to, setTo] = useState('');
  const [purpose, setPurpose] = useState('');
  const [partner, setPartner] = useState('');
  const [busy, setBusy] = useState(false);
  const d = q.data;
  const free = d?.vehicles.filter((v) => !v.busy) || [];
  const picked = d?.vehicles.find((v) => String(v.id) === car);

  // the first free car and its odometer are filled in; the driver corrects the number when the dashboard says another
  useEffect(() => {
    if (!d || d.open) return;
    if (!car && free.length) { setCar(String(free[0].id)); setStartKm(String(free[0].last_km)); }
    if (!address) setAddress(d.address || '');
  }, [d]); // eslint-disable-line react-hooks/exhaustive-deps

  const send = async (url: string, body: unknown, done: string) => {
    setBusy(true);
    try {
      await api(url, { method: 'POST', body });
      ui.toast(done);
      setEndKm(''); setTo(''); setPurpose(''); setPartner(''); setFrom(''); setCar(''); setStartKm('');
      await qc.invalidateQueries({ queryKey: ['trips-me'] });
    } catch (e: any) {
      ui.toast(e?.message || tr('صار خطأ'), 'error');
    } finally {
      setBusy(false);
    }
  };

  if (q.isLoading) return <Loading />;
  if (q.error || !d) return <ErrorBox error={q.error} />;
  const dist = d.open && endKm !== '' ? Number(endKm) - d.open.start_km : null;

  return (
    <div className="animate-fade-up space-y-3">
      {d.open ? (
        <Card className="overflow-hidden p-0">
          <div className="flex items-center gap-3 bg-emerald-50 p-4 text-emerald-900">
            <span className="relative flex size-3 shrink-0"><span className="absolute inline-flex size-full animate-ping rounded-full bg-emerald-400 opacity-60" /><span className="relative inline-flex size-3 rounded-full bg-emerald-500" /></span>
            <div className="min-w-0 flex-1">
              <div className="font-bold">{tr('مشوار شغّال هلق')}</div>
              <div className="text-sm"><span dir="ltr">{d.open.plate}</span> · <span className="num" dir="ltr">{d.open.start_time}</span> · <span className="num" dir="ltr">{km(d.open.start_km)}</span></div>
            </div>
            <Car className="size-6 shrink-0" />
          </div>
          <div className="space-y-3 p-4">
            <Field label={tr('العداد هلق (كم)')} hint={dist !== null && dist >= 0 ? tr('المسافة: {0}', [km(dist)]) : undefined} error={dist !== null && dist < 0 ? tr('أقل من عداد البداية') : undefined}>
              <input className="field num text-lg" dir="ltr" inputMode="numeric" value={endKm} onChange={(e) => setEndKm(digits(e.target.value))} />
            </Field>
            <Field label={tr('لوين كان المشوار؟')}>
              <input className="field" dir="auto" list="trip-places" value={to} onChange={(e) => setTo(e.target.value)} placeholder={tr('العنوان أو المدينة')} />
              <datalist id="trip-places">{d.places.map((p) => <option key={p} value={p} />)}</datalist>
            </Field>
            <Field label={tr('سبب المشوار')}><input className="field" dir="auto" value={purpose} onChange={(e) => setPurpose(e.target.value)} placeholder={tr('مثلاً: تسليم بضاعة، زيارة زبون، شغل بالموقع')} /></Field>
            <Field label={tr('الزبون أو الجهة اللي زرتها')}><input className="field" dir="auto" value={partner} onChange={(e) => setPartner(e.target.value)} /></Field>
            <Button block size="lg" variant="success" loading={busy} icon={<Flag className="size-5" />}
              onClick={() => send('/trips/me/stop', { end_km: endKm, to_place: to, purpose, partner }, tr('انحفظ المشوار'))}>{tr('خلّصت المشوار')}</Button>
          </div>
        </Card>
      ) : !d.enabled ? (
        <Card className="p-6 text-center text-gray-500"><Car className="mx-auto mb-2 size-9 text-gray-300" />{tr('ما في سيارات شغل مسجّلة إلك. راجع صاحب الشغل.')}</Card>
      ) : (
        <Card className="space-y-3 p-4">
          <div className="flex items-center gap-2 font-bold"><Car className="size-5 text-brand-600" /> {tr('مشوار جديد بسيارة الشغل')}</div>
          <Field label={tr('السيارة')}>
            <select className="field" value={car} onChange={(e) => { setCar(e.target.value); const v = d.vehicles.find((x) => String(x.id) === e.target.value); if (v) setStartKm(String(v.last_km)); }}>
              {d.vehicles.map((v) => <option key={v.id} value={v.id} disabled={v.busy}>{[v.plate, v.name].filter(Boolean).join(' · ')}{v.busy ? ` (${tr('بمشوار هلق')})` : ''}</option>)}
            </select>
          </Field>
          <Field label={tr('العداد هلق (كم)')} hint={tr('اقرا الرقم من العداد قبل ما تطلع.')}>
            <input className="field num text-lg" dir="ltr" inputMode="numeric" value={startKm} onChange={(e) => setStartKm(digits(e.target.value))} />
          </Field>
          <Field label={tr('من وين طالع؟')}><input className="field" dir="auto" list="trip-places-start" value={from} onChange={(e) => setFrom(e.target.value)} placeholder={tr('مثلاً: المكتب')} />
            <datalist id="trip-places-start">{d.places.map((p) => <option key={p} value={p} />)}</datalist>
          </Field>
          {picked?.ordered && <Field label={tr('عنوانك')} hint={tr('مطلوب لأنو على هالسيارة أمر دفتر سواقة من الدائرة.')}><input className="field" dir="auto" value={address} onChange={(e) => setAddress(e.target.value)} /></Field>}
          <Button block size="lg" loading={busy} disabled={!car || !free.some((v) => String(v.id) === car)} icon={<Play className="size-5" />}
            onClick={() => send('/trips/me/start', { vehicle_id: Number(car), start_km: startKm, from_place: from, driver_address: address }, tr('بلّش المشوار'))}>{tr('بلّشت المشوار')}</Button>
        </Card>
      )}

      {d.recent.length > 0 && (
        <div>
          <div className="mb-2 px-1 text-sm font-bold text-gray-500">{tr('آخر مشاويري')}</div>
          <div className="space-y-2">
            {d.recent.map((t) => (
              <Card key={t.id} className={cx('card-hover flex items-center gap-3 p-3.5')}>
                <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-brand-50 text-brand-600"><RouteIcon className="size-5" /></span>
                <div className="min-w-0 flex-1">
                  <div className="truncate font-semibold text-gray-900" dir="auto">{t.to_place || t.purpose}</div>
                  <div className="text-xs text-gray-500"><span className="num" dir="ltr">{fmtDate(t.day)} · {t.start_time}–{t.end_time}</span> · <span dir="ltr">{t.plate}</span></div>
                </div>
                <div className="num flex shrink-0 items-center gap-1 text-sm font-bold text-brand-700" dir="ltr"><Gauge className="size-4" />{km(t.km)}</div>
              </Card>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
