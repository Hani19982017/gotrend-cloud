// Working time, the setting-up part: the plan (who goes where and when), the work sites with their code to hang up,
// and the rules (how close "at the site" is, breaks, how long positions are kept).
import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Building2, CalendarPlus, Check, ChevronLeft, ChevronRight, ExternalLink, FileText, LocateFixed, MapPin, MapPinOff, Plus, QrCode, Scale, Search, Smartphone, Trash2,
} from 'lucide-react';
import { api, downloadFrom } from '../lib/api';
import { tr } from '../lib/i18n';
import { useMe } from '../lib/perm';
import { centsToInput, fmtEur, todayIso } from '../lib/format';
import { addDaysIso, dayLabel, metres, mondayOf, span, weekdayName } from '../lib/timefmt';
import { getPosition, GeoError } from '../lib/geo';
import { Badge, Button, Card, Empty, ErrorBox, Field, Loading, Segmented, Sheet, cx, useAsync, useUi } from '../components/ui';
import { Toggle } from './Recurring';
import type { Assignment, Site, TimeSettings } from '../lib/types';
import { useSites, useTimeOptions } from '../lib/timehooks';

type PlanDay = { date: string; weekday: number; items: Assignment[] };

// ───────────── The plan ─────────────

function AssignmentSheet({ item, preset, onClose }: { item: Assignment | null; preset?: { date: string; weekday: number }; onClose: () => void }) {
  const qc = useQueryClient();
  const ui = useUi();
  const { busy, run } = useAsync();
  const options = useTimeOptions();
  const sites = useSites();
  const [f, setF] = useState({
    employee_id: item ? String(item.employee_id) : '', site_id: item ? String(item.site_id) : '', kind: (item?.kind || 'weekly') as 'weekly' | 'once',
    weekdays: item?.weekdays?.length ? item.weekdays : preset ? [preset.weekday] : [1, 2, 3, 4, 5], date: item?.date || preset?.date || todayIso(),
    start_time: item?.start_time || '08:00', end_time: item?.end_time || '12:00', valid_from: item?.valid_from || '', valid_to: item?.valid_to || '', note: item?.note || '',
  });
  const set = (p: Partial<typeof f>) => setF({ ...f, ...p });
  const done = () => {
    qc.invalidateQueries({ queryKey: ['time-plan'] });
    qc.invalidateQueries({ queryKey: ['time-now'] });
    onClose();
  };
  const save = async () => {
    const body = { ...f, employee_id: Number(f.employee_id), site_id: Number(f.site_id), valid_from: f.valid_from || null, valid_to: f.valid_to || null };
    const ok = await run(() => api(item ? `/time/assignments/${item.id}` : '/time/assignments', { method: item ? 'PUT' : 'POST', body }), tr('انحفظ'));
    if (ok) done();
  };
  const remove = async () => {
    if ((await ui.confirm({ title: tr('حذف هالفرز؟'), text: tr('الدوام اللي انسجّل من قبل بيضل متل ما هو.'), confirm: tr('حذف'), danger: true })) === false) return;
    const ok = await run(() => api(`/time/assignments/${item!.id}`, { method: 'DELETE' }), tr('انحذف'));
    if (ok) done();
  };
  const who = options.data?.employees.find((e) => String(e.id) === f.employee_id);
  return (
    <Sheet open wide onClose={onClose} title={item ? tr('تعديل الفرز') : tr('فرز جديد')}
      footer={<div className="flex gap-2">{item && <Button variant="ghost" className="text-red-600" loading={busy} onClick={remove} icon={<Trash2 className="size-4.5" />}>{tr('حذف')}</Button>}<Button className="flex-1" size="lg" loading={busy} disabled={!f.employee_id || !f.site_id || (f.kind === 'weekly' && !f.weekdays.length)} onClick={save} icon={<Check className="size-5" />}>{tr('حفظ')}</Button></div>}>
      <div className="space-y-3.5 pt-1">
        <Field label={tr('الموظف')}>
          <select className="field" value={f.employee_id} onChange={(e) => set({ employee_id: e.target.value })}>
            <option value="">{tr('اختار…')}</option>
            {(options.data?.employees || []).map((e) => <option key={e.id} value={e.id}>{e.name}</option>)}
          </select>
        </Field>
        {who && !who.app && (
          <Link to={`/employees/${who.id}`} className="group flex items-center gap-2 rounded-2xl bg-amber-50 p-3 text-sm font-medium text-amber-900">
            <Smartphone className="icon-pop size-4.5 shrink-0 group-hover:scale-110" /> {tr('هالموظف لسا ما عنده دخول للتطبيق. عطيه ياه من ملفه.')}
          </Link>
        )}
        <Field label={tr('موقع الشغل')}>
          <select className="field" value={f.site_id} onChange={(e) => set({ site_id: e.target.value })}>
            <option value="">{tr('اختار…')}</option>
            {(sites.data || []).filter((s) => s.active || String(s.id) === f.site_id).map((s) => <option key={s.id} value={s.id}>{s.name}{s.client ? ` — ${s.client}` : ''}</option>)}
          </select>
        </Field>
        <Segmented value={f.kind} onChange={(kind) => set({ kind })} options={[{ value: 'weekly', label: tr('كل أسبوع') }, { value: 'once', label: tr('مرة وحدة') }]} />
        {f.kind === 'weekly' ? (
          <Field group label={tr('الأيام')}>
            <div className="flex flex-wrap gap-1.5">
              {[1, 2, 3, 4, 5, 6, 7].map((d) => {
                const on = f.weekdays.includes(d);
                return (
                  <button key={d} type="button" aria-pressed={on} onClick={() => set({ weekdays: on ? f.weekdays.filter((x) => x !== d) : [...f.weekdays, d].sort() })}
                    className={cx('min-w-12 rounded-full px-3 py-2 text-sm font-bold transition active:scale-95', on ? 'bg-brand-600 text-white shadow-[0_6px_14px_-6px_rgb(0_99_241/0.6)]' : 'bg-gray-100 text-gray-600 hover:bg-gray-200')}>{weekdayName(d)}</button>
                );
              })}
            </div>
          </Field>
        ) : (
          <Field label={tr('التاريخ')}><input className="field" type="date" value={f.date} onChange={(e) => set({ date: e.target.value })} /></Field>
        )}
        <div className="grid grid-cols-2 gap-3">
          <Field label={tr('من')}><input className="field" type="time" value={f.start_time} onChange={(e) => set({ start_time: e.target.value })} /></Field>
          <Field label={tr('لـ')}><input className="field" type="time" value={f.end_time} onChange={(e) => set({ end_time: e.target.value })} /></Field>
        </div>
        {f.kind === 'weekly' && (
          <div className="grid grid-cols-2 gap-3">
            <Field label={tr('من تاريخ (اختياري)')}><input className="field" type="date" value={f.valid_from} onChange={(e) => set({ valid_from: e.target.value })} /></Field>
            <Field label={tr('لتاريخ (اختياري)')}><input className="field" type="date" value={f.valid_to} onChange={(e) => set({ valid_to: e.target.value })} /></Field>
          </div>
        )}
        <Field label={tr('ملاحظة للموظف')} hint={tr('بتظهرله بالتطبيق، مثلاً: المفتاح عند الاستقبال.')}><input className="field" value={f.note} onChange={(e) => set({ note: e.target.value })} maxLength={300} /></Field>
      </div>
    </Sheet>
  );
}

export function PlanTab() {
  const me = useMe();
  const [from, setFrom] = useState(mondayOf(todayIso()));
  const [edit, setEdit] = useState<{ item: Assignment | null; preset?: { date: string; weekday: number } } | null>(null);
  const q = useQuery<PlanDay[]>({ queryKey: ['time-plan', from], queryFn: () => api(`/time/plan?from=${from}&to=${addDaysIso(from, 6)}`) });
  const today = todayIso();
  const btn = 'group grid size-10 place-items-center rounded-xl bg-white text-gray-600 shadow-[var(--shadow-card)] transition active:scale-90';
  return (
    <div className="animate-fade-up">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <button type="button" aria-label={tr('الأسبوع السابق')} className={btn} onClick={() => setFrom(addDaysIso(from, -7))}><ChevronRight className="icon-pop flip-ltr size-5" /></button>
          <div className="min-w-40 text-center text-[15px] font-bold text-gray-900">{dayLabel(from)} – {dayLabel(addDaysIso(from, 6))}</div>
          <button type="button" aria-label={tr('الأسبوع التالي')} className={btn} onClick={() => setFrom(addDaysIso(from, 7))}><ChevronLeft className="icon-pop flip-ltr size-5" /></button>
        </div>
        {!me.readOnly && <Button size="sm" onClick={() => setEdit({ item: null })} icon={<Plus className="size-4" />}>{tr('فرز جديد')}</Button>}
      </div>
      {q.isLoading ? <Loading /> : q.error || !q.data ? <ErrorBox error={q.error} /> : (
        <div className="grid grid-cols-1 gap-2.5 lg:grid-cols-2">
          {q.data.map((d) => (
            <Card key={d.date} className={cx('p-3.5', d.date === today && 'outline-2 -outline-offset-2 outline-brand-500')}>
              <div className="mb-2 flex items-center justify-between">
                <div className="text-[15px] font-bold text-gray-900">{dayLabel(d.date, true)}</div>
                {!me.readOnly && <button type="button" aria-label={tr('فرز جديد')} onClick={() => setEdit({ item: null, preset: { date: d.date, weekday: d.weekday } })} className="group grid size-8 place-items-center rounded-lg text-brand-600 transition hover:bg-brand-50 active:scale-90"><CalendarPlus className="icon-pop size-4.5 group-hover:scale-110" /></button>}
              </div>
              {!d.items.length ? <div className="py-1 text-sm text-gray-400">{tr('ما في فرز')}</div> : (
                <div className="space-y-1.5">
                  {d.items.map((a) => (
                    <button key={a.id} type="button" disabled={me.readOnly} onClick={() => setEdit({ item: a })} className="group flex w-full items-center gap-2.5 rounded-xl bg-gray-50 px-3 py-2 text-start transition hover:bg-brand-50 active:scale-[0.99]">
                      <span className="shrink-0 rounded-lg bg-white px-2 py-1 text-xs font-bold text-gray-700 shadow-[var(--shadow-card)]">{span(a.start_time, a.end_time)}</span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-bold text-gray-900">{a.employee}</span>
                        <span className="block truncate text-xs text-gray-500">{a.site}</span>
                      </span>
                      {a.kind === 'once' && <Badge tone="violet">{tr('مرة وحدة')}</Badge>}
                    </button>
                  ))}
                </div>
              )}
            </Card>
          ))}
        </div>
      )}
      {edit && <AssignmentSheet item={edit.item} preset={edit.preset} onClose={() => setEdit(null)} />}
    </div>
  );
}

// ───────────── The work sites ─────────────

function SiteSheet({ site, onClose, onCreated }: { site: Site | null; onClose: () => void; onCreated: (s: Site) => void }) {
  const qc = useQueryClient();
  const ui = useUi();
  const { busy, run } = useAsync();
  const options = useTimeOptions();
  const settings = useQuery<TimeSettings>({ queryKey: ['time-settings'], queryFn: () => api('/time/settings') });
  const full = useQuery<Site>({ queryKey: ['time-site', site?.id], queryFn: () => api(`/time/sites/${site!.id}`), enabled: !!site });
  const [f, setF] = useState({
    name: site?.name || '', client_id: site?.client_id ? String(site.client_id) : '', street: site?.street || '', zip: site?.zip || '', city: site?.city || '',
    lat: site?.lat ?? null as number | null, lng: site?.lng ?? null as number | null, radius_m: site ? String(site.radius_m) : '',
    rate: site?.rate_cents ? centsToInput(site.rate_cents) : '', notes: site?.notes || '', active: site ? site.active : true,
  });
  const [found, setFound] = useState('');
  const [looking, setLooking] = useState<'address' | 'here' | null>(null);
  const set = (p: Partial<typeof f>) => setF({ ...f, ...p });
  const refresh = () => {
    qc.invalidateQueries({ queryKey: ['time-sites'] });
    qc.invalidateQueries({ queryKey: ['time-site'] });
  };
  const byAddress = async () => {
    setLooking('address');
    try {
      const r = await api<{ lat: number; lng: number; label: string }>('/time/geocode', { body: { street: f.street, zip: f.zip, city: f.city } });
      set({ lat: r.lat, lng: r.lng });
      setFound(r.label);
    } catch (e: any) {
      ui.toast(e?.message || tr('ما لقينا العنوان'), 'error');
    } finally {
      setLooking(null);
    }
  };
  const here = async () => {
    setLooking('here');
    try {
      const p = await getPosition(20_000);
      set({ lat: Math.round(p.lat * 1e6) / 1e6, lng: Math.round(p.lng * 1e6) / 1e6 });
      setFound(tr('موقعك هلق (الدقة {0})', [metres(p.acc)]));
    } catch (e) {
      ui.toast(e instanceof GeoError && e.problem === 'denied' ? tr('المتصفح أو التلفون مو مسموحله يشوف الموقع.') : tr('ما قدرنا نحدّد موقعك. جرّب برّا البناية.'), 'error');
    } finally {
      setLooking(null);
    }
  };
  const save = async () => {
    const body = { ...f, client_id: f.client_id ? Number(f.client_id) : null, rate: f.rate.replace(',', '.'), ...(f.radius_m ? { radius_m: Number(f.radius_m) } : { radius_m: undefined }) };
    const r = await run(() => api<Site>(site ? `/time/sites/${site.id}` : '/time/sites', { method: site ? 'PUT' : 'POST', body }), tr('انحفظ'));
    if (!r) return;
    refresh();
    if (site) onClose(); else onCreated(r);
  };
  const remove = async () => {
    if ((await ui.confirm({ title: tr('حذف هالموقع؟'), text: tr('الفرز عليه بينحذف. الدوام اللي انسجّل فيه بيضل بالسجل.'), confirm: tr('حذف'), danger: true })) === false) return;
    const ok = await run(() => api(`/time/sites/${site!.id}`, { method: 'DELETE' }), tr('انحذف'));
    if (ok) { refresh(); qc.invalidateQueries({ queryKey: ['time-plan'] }); onClose(); }
  };
  const hasCoords = f.lat !== null && f.lng !== null;
  return (
    <Sheet open wide onClose={onClose} title={site ? tr('تعديل الموقع') : tr('موقع شغل جديد')}
      footer={<div className="flex gap-2">{site && <Button variant="ghost" className="text-red-600" loading={busy} onClick={remove} icon={<Trash2 className="size-4.5" />}>{tr('حذف')}</Button>}<Button className="flex-1" size="lg" loading={busy} disabled={f.name.trim().length < 2} onClick={save} icon={<Check className="size-5" />}>{tr('حفظ')}</Button></div>}>
      <div className="space-y-3.5 pt-1">
        <Field label={tr('اسم الموقع')} hint={tr('مثلاً: فندق أتلانتيك، مكتب المحامي شميت')}><input className="field" value={f.name} onChange={(e) => set({ name: e.target.value })} maxLength={120} autoFocus={!site} /></Field>
        <Field label={tr('العميل')} hint={tr('لمين عم تشتغل بهالموقع. منه بتطلع الفاتورة من الساعات.')}>
          <select className="field" value={f.client_id} onChange={(e) => set({ client_id: e.target.value })}>
            <option value="">{tr('بدون عميل')}</option>
            {(options.data?.clients || []).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </Field>
        <Field label={tr('الشارع ورقم البناية')}><input className="field" value={f.street} onChange={(e) => set({ street: e.target.value })} autoComplete="off" /></Field>
        <div className="grid grid-cols-3 gap-3">
          <Field label={tr('الرمز البريدي')}><input className="field num" dir="ltr" value={f.zip} onChange={(e) => set({ zip: e.target.value })} /></Field>
          <Field label={tr('المدينة')} className="col-span-2"><input className="field" value={f.city} onChange={(e) => set({ city: e.target.value })} /></Field>
        </div>

        <div className={cx('rounded-2xl p-3.5', hasCoords ? 'bg-emerald-50' : 'bg-amber-50')}>
          <div className={cx('flex items-center gap-2 text-sm font-bold', hasCoords ? 'text-emerald-800' : 'text-amber-900')}>
            {hasCoords ? <MapPin className="size-4.5" /> : <MapPinOff className="size-4.5" />}
            {hasCoords ? tr('مكان الموقع محدّد') : tr('مكان الموقع لسا مو محدّد')}
            {hasCoords && <a href={`https://www.openstreetmap.org/?mlat=${f.lat}&mlon=${f.lng}#map=17/${f.lat}/${f.lng}`} target="_blank" rel="noreferrer" className="group ms-auto inline-flex items-center gap-1 text-xs font-semibold text-emerald-700 hover:underline">{tr('شوفه عالخريطة')} <ExternalLink className="icon-pop size-3.5 group-hover:scale-110" /></a>}
          </div>
          <div className={cx('mt-1 text-xs leading-relaxed', hasCoords ? 'text-emerald-800/80' : 'text-amber-900/80')} dir="auto">
            {hasCoords ? (found || `${f.lat}, ${f.lng}`) : tr('بدون مكان محدّد ما منقدر نتأكد إذا الموظف بالموقع (بيضل رمز الموقع شغّال).')}
          </div>
          <div className="mt-2.5 flex flex-wrap gap-2">
            {settings.data?.geocode !== false && <Button variant="secondary" size="sm" loading={looking === 'address'} disabled={!!looking || (f.street + f.city + f.zip).trim().length < 5} onClick={byAddress} icon={<Search className="size-4" />}>{tr('دوّر حسب العنوان')}</Button>}
            <Button variant="secondary" size="sm" loading={looking === 'here'} disabled={!!looking} onClick={here} icon={<LocateFixed className="size-4" />}>{tr('أنا واقف بالموقع هلق')}</Button>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <Field label={tr('المسافة المسموحة (متر)')} hint={tr('فاضي = {0} م', [settings.data?.radius ?? 150])}><input className="field num" inputMode="numeric" value={f.radius_m} onChange={(e) => set({ radius_m: e.target.value.replace(/[^0-9]/g, '') })} placeholder={String(settings.data?.radius ?? 150)} /></Field>
          <Field label={tr('سعر الساعة للعميل')} hint={tr('للفاتورة من الساعات')}><input className="field num" inputMode="decimal" value={f.rate} onChange={(e) => set({ rate: e.target.value })} placeholder={settings.data?.hourlyRate ? centsToInput(settings.data.hourlyRate) : ''} /></Field>
        </div>
        <Field label={tr('ملاحظات')}><textarea className="field" rows={2} value={f.notes} onChange={(e) => set({ notes: e.target.value })} /></Field>
        {site && <div className="rounded-2xl bg-gray-50"><Toggle label={tr('الموقع شغّال')} sub={tr('موقع موقوف ما بيظهر للموظفين.')} on={f.active} onChange={(active) => set({ active })} /></div>}

        {site && (
          <div className="rounded-2xl border border-gray-100 p-3.5">
            <div className="mb-2 flex items-center gap-2 text-sm font-bold text-gray-900"><QrCode className="size-4.5 text-brand-600" /> {tr('رمز الموقع')}</div>
            <div className="flex items-center gap-4">
              {full.data?.qr ? <img src={full.data.qr} alt="" className="size-28 shrink-0 rounded-xl border border-gray-100 bg-white p-1.5" /> : <div className="size-28 shrink-0 animate-pulse rounded-xl bg-gray-100" />}
              <div className="min-w-0 space-y-2">
                <p className="text-sm leading-relaxed text-gray-600">{tr('علّق هالورقة بالموقع. الموظف بيمسحها بالتطبيق، وهيك منتأكد إنه واقف هناك حتى لو إشارة الموقع ضعيفة جوّا البناية.')}</p>
                <Button variant="soft" size="sm" loading={busy} onClick={() => run(() => downloadFrom(`/time/sites/${site.id}/qr.pdf`, 'Einsatzort-Code.pdf'))} icon={<FileText className="size-4" />}>{tr('نزّل ورقة الرمز')}</Button>
              </div>
            </div>
          </div>
        )}
      </div>
    </Sheet>
  );
}

export function SitesTab() {
  const me = useMe();
  const q = useSites();
  const [edit, setEdit] = useState<{ site: Site | null } | null>(null);
  return (
    <div className="animate-fade-up">
      {!me.readOnly && <div className="mb-4 flex justify-end"><Button size="sm" onClick={() => setEdit({ site: null })} icon={<Plus className="size-4" />}>{tr('موقع جديد')}</Button></div>}
      {q.isLoading ? <Loading /> : q.error || !q.data ? <ErrorBox error={q.error} /> : !q.data.length ? (
        <Empty icon={<Building2 className="size-7" />} title={tr('لسا ما في مواقع شغل')} text={tr('ضيف الأماكن اللي بيشتغلوا فيها موظفينك: فندق، مكتب، بناية، بيت عميل.')} />
      ) : (
        <div className="grid grid-cols-1 gap-2.5 lg:grid-cols-2">
          {q.data.map((s) => (
            <button key={s.id} type="button" disabled={me.readOnly} onClick={() => setEdit({ site: s })} className={cx('card card-hover group flex w-full items-center gap-3 p-3.5 text-start', !s.active && 'opacity-60')}>
              <span className="icon-pop grid size-11 shrink-0 place-items-center rounded-2xl bg-brand-50 text-brand-600 group-hover:scale-110"><Building2 className="size-5" /></span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[15px] font-bold text-gray-900">{s.name}</span>
                <span className="block truncate text-sm text-gray-500">{[s.client, s.address].filter(Boolean).join(' · ') || '—'}</span>
                <span className="mt-1.5 flex flex-wrap gap-1.5">
                  {s.lat === null ? <Badge tone="amber">{tr('المكان مو محدّد')}</Badge> : <Badge tone="green">{metres(s.radius_m)}</Badge>}
                  {s.rate_cents ? <Badge tone="gray">{tr('{0} بالساعة', [fmtEur(s.rate_cents)])}</Badge> : null}
                  {!s.active && <Badge tone="gray">{tr('موقوف|موقع')}</Badge>}
                </span>
              </span>
            </button>
          ))}
        </div>
      )}
      {edit && <SiteSheet key={edit.site?.id ?? 'new'} site={edit.site} onClose={() => setEdit(null)} onCreated={(site) => setEdit({ site })} />}
    </div>
  );
}

// ───────────── The rules ─────────────

export function TimeSettingsSheet({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient();
  const { busy, run } = useAsync();
  const q = useQuery<TimeSettings>({ queryKey: ['time-settings'], queryFn: () => api('/time/settings') });
  const [f, setF] = useState<null | { radius: string; enforce: 'flag' | 'block'; watch: boolean; deductAway: boolean; anySite: boolean; autoCloseHours: string; keepLocationMonths: string; hourlyRate: string; breaks: { after: string; minutes: string }[] }>(null);
  const d = q.data;
  const hours = (min: number) => String(Math.round((min / 60) * 100) / 100).replace('.', ',');
  const v = f ?? (d ? {
    radius: String(d.radius), enforce: d.enforce, watch: d.watch, deductAway: d.deductAway, anySite: d.anySite, autoCloseHours: String(d.autoCloseHours),
    keepLocationMonths: String(d.keepLocationMonths), hourlyRate: d.hourlyRate ? centsToInput(d.hourlyRate) : '', breaks: d.breaks.map((b) => ({ after: hours(b.after), minutes: String(b.minutes) })),
  } : null);
  const set = (p: Partial<NonNullable<typeof v>>) => v && setF({ ...v, ...p });
  const save = async () => {
    if (!v) return;
    const body = {
      radius: v.radius, enforce: v.enforce, watch: v.watch, deductAway: v.deductAway, anySite: v.anySite, autoCloseHours: v.autoCloseHours, keepLocationMonths: v.keepLocationMonths,
      hourlyRate: v.hourlyRate.replace(',', '.') || '0',
      breaks: v.breaks.filter((b) => b.after.trim() && b.minutes.trim()).map((b) => ({ after: Math.round(Number(b.after.replace(',', '.')) * 60), minutes: Number(b.minutes) })),
    };
    const ok = await run(() => api('/time/settings', { method: 'PUT', body }), tr('انحفظ'));
    if (ok) {
      qc.invalidateQueries({ queryKey: ['time-settings'] });
      qc.invalidateQueries({ queryKey: ['time-now'] });
      onClose();
    }
  };
  return (
    <Sheet open wide onClose={onClose} title={tr('قواعد الدوام')} footer={<Button block size="lg" loading={busy} disabled={!v} onClick={save} icon={<Check className="size-5" />}>{tr('حفظ')}</Button>}>
      {q.isLoading || !v ? (q.error ? <ErrorBox error={q.error} /> : <Loading />) : (
        <div className="space-y-4 pt-1">
          <div className="divide-y divide-gray-100 rounded-2xl bg-gray-50">
            <Toggle label={tr('مراقبة حدود الموقع خلال الدوام')} sub={tr('التلفون بيبلّغ بس «ترك الموقع» و«رجع» والفترات بلا إشارة. ما بينسجّل وين راح الموظف.')} on={v.watch} onChange={(watch) => set({ watch })} />
            <Toggle label={tr('اخصم وقت الغياب عن الموقع لحاله')} sub={tr('مطفي: بتشوف الغياب وبتقرر أنت بكل دوام.')} on={v.deductAway} onChange={(deductAway) => set({ deductAway })} />
            <Toggle label={tr('الموظف بيقدر يبلّش بأي موقع')} sub={tr('مطفي: بس بالمواقع المفروز عليها اليوم (أو برمز الموقع).')} on={v.anySite} onChange={(anySite) => set({ anySite })} />
          </div>
          <Field group label={tr('إذا الموظف مو بالموقع وقت البداية')}>
            <Segmented value={v.enforce} onChange={(enforce) => set({ enforce })} options={[{ value: 'flag', label: tr('سجّل ونبّهني') }, { value: 'block', label: tr('امنع البداية') }]} />
            <p className="mt-1.5 text-xs leading-relaxed text-gray-500">{v.enforce === 'flag' ? tr('الدوام بيبلّش وبتوصلك ملاحظة. أنسب إذا إشارة الموقع ضعيفة أحياناً.') : tr('ما بيبلّش إلا وهو بالموقع أو بعد ما يمسح رمز الموقع.')}</p>
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label={tr('المسافة المسموحة (متر)')} hint={tr('أديش بعيد عن الموقع بينحسب «بالموقع»')}><input className="field num" inputMode="numeric" value={v.radius} onChange={(e) => set({ radius: e.target.value.replace(/[^0-9]/g, '') })} /></Field>
            <Field label={tr('سعر الساعة للعميل')} hint={tr('إذا الموقع ما إله سعر خاص')}><input className="field num" inputMode="decimal" value={v.hourlyRate} onChange={(e) => set({ hourlyRate: e.target.value })} /></Field>
          </div>
          <Field group label={tr('الاستراحة بتنخصم لحالها')} hint={tr('القانون الألماني: ٣٠ دقيقة بعد ٦ ساعات، و٤٥ دقيقة بعد ٩ ساعات.')}>
            <div className="space-y-2">
              {v.breaks.map((b, i) => (
                <div key={i} className="flex items-center gap-2 text-sm text-gray-700">
                  <span className="shrink-0">{tr('بعد')}</span>
                  <input className="field num h-10 w-20 text-center" inputMode="decimal" value={b.after} onChange={(e) => set({ breaks: v.breaks.map((x, j) => (j === i ? { ...x, after: e.target.value } : x)) })} aria-label={tr('ساعات')} />
                  <span className="shrink-0">{tr('ساعات:')}</span>
                  <input className="field num h-10 w-20 text-center" inputMode="numeric" value={b.minutes} onChange={(e) => set({ breaks: v.breaks.map((x, j) => (j === i ? { ...x, minutes: e.target.value.replace(/[^0-9]/g, '') } : x)) })} aria-label={tr('دقايق')} />
                  <span className="shrink-0">{tr('دقيقة')}</span>
                  <button type="button" aria-label={tr('حذف')} onClick={() => set({ breaks: v.breaks.filter((_, j) => j !== i) })} className="ms-auto grid size-9 place-items-center rounded-lg text-gray-400 transition hover:bg-red-50 hover:text-red-600 active:scale-90"><Trash2 className="size-4" /></button>
                </div>
              ))}
              {v.breaks.length < 4 && <Button variant="ghost" size="sm" onClick={() => set({ breaks: [...v.breaks, { after: '', minutes: '' }] })} icon={<Plus className="size-4" />}>{tr('قاعدة جديدة')}</Button>}
            </div>
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label={tr('سكّر الدوام المنسي بعد (ساعات)')}><input className="field num" inputMode="numeric" value={v.autoCloseHours} onChange={(e) => set({ autoCloseHours: e.target.value.replace(/[^0-9]/g, '') })} /></Field>
            <Field label={tr('امحي مكان البداية والنهاية بعد (أشهر)')}><input className="field num" inputMode="numeric" value={v.keepLocationMonths} onChange={(e) => set({ keepLocationMonths: e.target.value.replace(/[^0-9]/g, '') })} /></Field>
          </div>
          <div className="rounded-2xl bg-brand-50 p-4">
            <div className="mb-1.5 flex items-center gap-2 text-sm font-bold text-brand-800"><Scale className="size-4.5" /> {tr('قبل ما تبلّش مع الموظفين')}</div>
            <ul className="list-disc space-y-1 ps-5 text-sm leading-relaxed text-brand-900/80">
              <li>{tr('كل موظف بيقرا بالتطبيق شو بينسجّل عنه قبل أول دوام، وبيأكّد إنه قرا.')}</li>
              <li>{tr('عطي كل موظف ورقة المعلومات وضيف البند على عقد الشغل.')}</li>
              <li>{tr('إذا عندك مجلس عمّال بالشركة، لازم يوافق قبل التشغيل.')}</li>
              <li>{tr('الورقة نموذج. خلّي محامي يراجعها لشركتك.')}</li>
            </ul>
            <Button variant="secondary" size="sm" className="mt-3" loading={busy} onClick={() => run(() => downloadFrom('/time/notice.pdf', 'Mitarbeiterinformation_Zeiterfassung.pdf'))} icon={<FileText className="size-4" />}>{tr('نزّل ورقة المعلومات والبند (بالألماني)')}</Button>
          </div>
        </div>
      )}
    </Sheet>
  );
}
