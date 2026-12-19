// Working time for the office: who is working right now and where, the record of the month, the plan (who goes
// where and when) and the work sites. Workers clock in the phone app (pages/Worker.tsx).
import React, { useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Activity, AlarmClockOff, CalendarDays, CalendarRange, Check, ChevronLeft, ChevronRight, CircleAlert, CircleCheck, CircleDashed, Clock, Download,
  FileSpreadsheet, FileText, MapPin, MapPinOff, Pencil, Plus, Receipt, Settings2, SignalZero, Square, Trash2, Undo2, UserRound, Users, ExternalLink, Scissors,
} from 'lucide-react';
import { api, downloadFrom } from '../lib/api';
import { tr } from '../lib/i18n';
import { useMe } from '../lib/perm';
import { currentYm, fmtEur, shiftYm, ymLabel } from '../lib/format';
import { hm, clock, span, dayLabel, metres } from '../lib/timefmt';
import { Badge, Button, Card, Empty, ErrorBox, Field, Loading, PageHeader, Section, Segmented, Sheet, cx, useAsync, useUi } from '../components/ui';
import type { Assignment, Shift, ShiftFlag, ShiftPlace, TimeNow, TimeSheet } from '../lib/types';
import { useSites, useTimeOptions } from '../lib/timehooks';
import { PlanTab, SitesTab, TimeSettingsSheet } from './TimeSetup';

type Tone = 'gray' | 'blue' | 'green' | 'red' | 'amber' | 'violet';

export const FLAGS: Record<ShiftFlag, { label: string; tone: Tone }> = {
  mock: { label: tr('موقع مزيّف'), tone: 'red' },
  start_far: { label: tr('بلّش بعيد عن الموقع'), tone: 'red' },
  start_unknown: { label: tr('بداية بدون موقع'), tone: 'amber' },
  end_far: { label: tr('خلّص بعيد عن الموقع'), tone: 'red' },
  end_unknown: { label: tr('نهاية بدون موقع'), tone: 'amber' },
  away: { label: tr('ترك الموقع'), tone: 'red' },
  gap: { label: tr('بلا إشارة'), tone: 'amber' },
  auto: { label: tr('انسكّر لحاله'), tone: 'amber' },
  edited: { label: tr('معدّل'), tone: 'violet' },
  manual: { label: tr('مسجّل من المكتب'), tone: 'gray' },
};


function Flags({ flags }: { flags: ShiftFlag[] }) {
  // a shift the office wrote down itself says so; "corrected" would only repeat it
  const shown = flags.includes('manual') ? flags.filter((f) => f !== 'edited') : flags;
  if (!shown.length) return null;
  return <div className="mt-2 flex flex-wrap gap-1.5">{shown.map((f) => <Badge key={f} tone={FLAGS[f]?.tone || 'gray'}>{FLAGS[f]?.label || f}</Badge>)}</div>;
}

function LiveChip({ live }: { live: Shift['live'] }) {
  if (!live) return null;
  const map = {
    inside: { tone: 'bg-emerald-50 text-emerald-700', icon: <CircleCheck className="size-4" />, text: tr('بالموقع') },
    outside: { tone: 'bg-red-50 text-red-700', icon: <CircleAlert className="size-4" />, text: tr('برّا الموقع') },
    nosignal: { tone: 'bg-amber-50 text-amber-800', icon: <SignalZero className="size-4" />, text: tr('بلا إشارة من {0} د', [live.silent]) },
    unknown: { tone: 'bg-gray-100 text-gray-600', icon: <CircleDashed className="size-4" />, text: tr('الموقع مو معروف') },
    off: { tone: 'bg-gray-100 text-gray-600', icon: <MapPinOff className="size-4" />, text: tr('بدون مراقبة') },
  }[live.state];
  return <span className={cx('inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-bold', map.tone)}>{map.icon}{map.text}</span>;
}

function placeText(p: ShiftPlace | null) {
  if (!p) return '—';
  if (p.method === 'qr') return tr('برمز الموقع');
  if (p.method === 'manual') return tr('من المكتب');
  if (p.method === 'mock') return tr('موقع مزيّف');
  if (p.ok === 1) return tr('بالموقع ({0})', [metres(p.dist)]);
  if (p.ok === 0) return tr('بعيد {0}', [metres(p.dist)]);
  return tr('بدون موقع');
}

function MonthNav({ ym, onChange }: { ym: string; onChange: (ym: string) => void }) {
  const btn = 'group grid size-10 place-items-center rounded-xl bg-white text-gray-600 shadow-[var(--shadow-card)] transition active:scale-90 disabled:opacity-40';
  return (
    <div className="flex items-center gap-2">
      <button type="button" aria-label={tr('الشهر السابق')} className={btn} onClick={() => onChange(shiftYm(ym, -1))}><ChevronRight className="icon-pop flip-ltr size-5" /></button>
      <div className="min-w-32 text-center text-[15px] font-bold text-gray-900">{ymLabel(ym)}</div>
      <button type="button" aria-label={tr('الشهر التالي')} className={btn} disabled={ym >= currentYm()} onClick={() => onChange(shiftYm(ym, 1))}><ChevronLeft className="icon-pop flip-ltr size-5" /></button>
    </div>
  );
}

/** Where the start and the end were, seen from above: the site's circle and the two points (no map service needed). */
function Radar({ s }: { s: Shift }) {
  if (s.site_lat == null || s.site_lng == null || !s.radius) return null;
  const pts = [
    s.start?.lat != null && s.start?.lng != null ? { ...s.start, key: 'start', color: '#059669', label: tr('البداية') } : null,
    s.end?.lat != null && s.end?.lng != null ? { ...s.end, key: 'end', color: '#dc2626', label: tr('النهاية') } : null,
  ].filter(Boolean) as { lat: number; lng: number; key: string; color: string; label: string }[];
  if (!pts.length) return null;
  const mLat = 111_320;
  const mLng = 111_320 * Math.cos((s.site_lat * Math.PI) / 180);
  const rel = pts.map((p) => ({ ...p, x: (p.lng - s.site_lng!) * mLng, y: -(p.lat - s.site_lat!) * mLat }));
  const far = Math.max(s.radius * 1.25, ...rel.map((p) => Math.hypot(p.x, p.y) * 1.15));
  const k = 88 / far;
  return (
    <div className="flex items-center gap-4 rounded-2xl bg-gray-50 p-3">
      <svg viewBox="-100 -100 200 200" className="size-32 shrink-0" role="img" aria-label={tr('مكان البداية والنهاية بالنسبة للموقع')}>
        <circle r={far * k} fill="#f3f4f6" />
        <circle r={s.radius * k} fill="#dbeafe" stroke="#1f78ff" strokeWidth="1.5" strokeDasharray="4 3" />
        <circle r="3.5" fill="#1f78ff" />
        {rel.map((p) => <circle key={p.key} cx={p.x * k} cy={p.y * k} r="6" fill={p.color} stroke="#fff" strokeWidth="2" />)}
      </svg>
      <div className="min-w-0 space-y-1.5 text-sm">
        <div className="flex items-center gap-2"><span className="size-3 rounded-full border border-dashed border-brand-500 bg-blue-100" /> {tr('حدود الموقع ({0})', [metres(s.radius)])}</div>
        {rel.map((p) => (
          <a key={p.key} href={`https://www.openstreetmap.org/?mlat=${p.lat}&mlon=${p.lng}#map=17/${p.lat}/${p.lng}`} target="_blank" rel="noreferrer" className="group flex items-center gap-2 text-gray-700 hover:text-brand-600">
            <span className="size-3 rounded-full" style={{ background: p.color }} /> {p.label} <ExternalLink className="icon-pop size-3.5 opacity-60 group-hover:scale-110" />
          </a>
        ))}
      </div>
    </div>
  );
}

const toInput = (local: string | null) => (local ? local.slice(0, 16) : '');

/** One shift with everything known about it, and the corrections the office may make (each with a reason). */
function ShiftSheet({ id, onClose }: { id: number; onClose: () => void }) {
  const qc = useQueryClient();
  const ui = useUi();
  const me = useMe();
  const { busy, run } = useAsync();
  const q = useQuery<Shift>({ queryKey: ['time-shift', id], queryFn: () => api(`/time/shifts/${id}`) });
  const sites = useSites();
  const [edit, setEdit] = useState<null | { start: string; end: string; break_min: string; site_id: string; note: string; reason: string }>(null);
  const s = q.data;
  const refresh = () => {
    qc.invalidateQueries({ queryKey: ['time-shift', id] });
    qc.invalidateQueries({ queryKey: ['time-now'] });
    qc.invalidateQueries({ queryKey: ['time-sheet'] });
  };
  const reason = (title: string) => ui.confirm({ title, input: { label: tr('السبب'), placeholder: tr('مثلاً: نسي يكبس «خلّصت»'), required: true }, confirm: tr('تأكيد') });

  const stop = async () => {
    const why = await reason(tr('خلّص الدوام هلق؟'));
    if (why === false) return;
    await run(() => api(`/time/shifts/${id}/stop`, { body: { reason: why } }), tr('انحفظ'));
    refresh();
  };
  const remove = async () => {
    const why = await reason(tr('حذف هالدوام؟'));
    if (why === false) return;
    const ok = await run(() => api(`/time/shifts/${id}`, { method: 'DELETE', body: { reason: why } }), tr('انحذف'));
    if (ok) { refresh(); onClose(); }
  };
  const deduct = async (undo: boolean) => {
    await run(() => api(`/time/shifts/${id}/deduct-away`, { body: { undo } }), tr('انحفظ'));
    refresh();
  };
  const save = async () => {
    if (!edit || !s) return;
    const body: Record<string, unknown> = { reason: edit.reason, start: edit.start, note: edit.note, site_id: edit.site_id ? Number(edit.site_id) : null };
    if (s.status !== 'open') { body.end = edit.end; body.break_min = edit.break_min; }
    const ok = await run(() => api(`/time/shifts/${id}`, { method: 'PUT', body }), tr('انحفظ'));
    if (ok) { setEdit(null); refresh(); }
  };

  const row = (label: string, value: React.ReactNode, sub?: React.ReactNode) => (
    <div className="rounded-xl bg-gray-50 px-3 py-2">
      <div className="text-xs font-semibold text-gray-500">{label}</div>
      <div className="text-[15px] font-bold text-gray-900">{value}</div>
      {sub && <div className="text-xs text-gray-500">{sub}</div>}
    </div>
  );

  return (
    <Sheet open wide onClose={onClose} title={s ? s.employee : tr('الدوام')}
      footer={edit ? <div className="flex gap-2"><Button variant="secondary" className="flex-1" onClick={() => setEdit(null)}>{tr('إلغاء')}</Button><Button className="flex-1" loading={busy} disabled={edit.reason.trim().length < 3} onClick={save} icon={<Check className="size-5" />}>{tr('حفظ')}</Button></div> : undefined}>
      {q.isLoading ? <Loading /> : q.error || !s ? <ErrorBox error={q.error} /> : edit ? (
        <div className="space-y-3.5 pt-1">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field label={tr('البداية')}><input className="field" type="datetime-local" value={edit.start} onChange={(e) => setEdit({ ...edit, start: e.target.value })} /></Field>
            {s.status !== 'open' && <Field label={tr('النهاية')}><input className="field" type="datetime-local" value={edit.end} onChange={(e) => setEdit({ ...edit, end: e.target.value })} /></Field>}
          </div>
          {s.status !== 'open' && <Field label={tr('الاستراحة (دقايق)')} hint={tr('إذا غيّرت البداية أو النهاية وتركت هالخانة متل ما هي، الاستراحة بتنحسب من جديد حسب القاعدة.')}><input className="field num" inputMode="numeric" value={edit.break_min} onChange={(e) => setEdit({ ...edit, break_min: e.target.value.replace(/[^0-9]/g, '') })} /></Field>}
          <Field label={tr('موقع الشغل')}>
            <select className="field" value={edit.site_id} onChange={(e) => setEdit({ ...edit, site_id: e.target.value })}>
              <option value="">{tr('بدون موقع')}</option>
              {(sites.data || []).map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
            </select>
          </Field>
          <Field label={tr('ملاحظة')}><input className="field" value={edit.note} onChange={(e) => setEdit({ ...edit, note: e.target.value })} /></Field>
          <Field label={tr('سبب التعديل')} hint={tr('بينكتب بسجل التعديلات مع اسمك. القيم القديمة بتضل محفوظة.')}><input className="field" value={edit.reason} onChange={(e) => setEdit({ ...edit, reason: e.target.value })} required /></Field>
        </div>
      ) : (
        <div className="space-y-3.5 pt-1">
          <div className="flex flex-wrap items-center gap-2 text-sm text-gray-600">
            <span className="inline-flex items-center gap-1.5 font-semibold text-gray-900"><MapPin className="size-4 text-brand-600" /> {s.site || tr('بدون موقع')}</span>
            <span>· {dayLabel(s.day, true)}</span>
            {s.status === 'open' && <LiveChip live={s.live} />}
          </div>
          <Flags flags={s.flags} />
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            {row(tr('البداية'), clock(s.start_local), placeText(s.start))}
            {row(tr('النهاية'), s.end_local ? clock(s.end_local) : tr('شغّال'), s.end_local ? placeText(s.end) : undefined)}
            {row(tr('الاستراحة'), tr('{0} د', [s.break_min]))}
            {row(tr('الصافي'), hm(s.minutes), s.deduct_min ? tr('انخصم {0} د', [s.deduct_min]) : undefined)}
          </div>
          {(s.away_min > 0 || s.gap_min > 0) && (
            <div className="grid grid-cols-2 gap-2">
              {s.away_min > 0 && row(tr('برّا الموقع'), tr('{0} د', [s.away_min]))}
              {s.gap_min > 0 && row(tr('بلا إشارة'), tr('{0} د', [s.gap_min]))}
            </div>
          )}
          <Radar s={s} />
          {!!s.events?.length && (
            <div>
              <div className="mb-1.5 text-sm font-bold text-gray-800">{tr('شو صار خلال الدوام')}</div>
              <ol className="space-y-1.5">
                {s.events.map((e, i) => (
                  <li key={i} className="flex items-center gap-2.5 rounded-xl bg-gray-50 px-3 py-2 text-sm">
                    <span className={cx('grid size-7 place-items-center rounded-lg', e.kind === 'left' ? 'bg-red-100 text-red-600' : e.kind === 'returned' ? 'bg-emerald-100 text-emerald-600' : 'bg-amber-100 text-amber-700')}>
                      {e.kind === 'left' ? <CircleAlert className="size-4" /> : e.kind === 'returned' ? <CircleCheck className="size-4" /> : <SignalZero className="size-4" />}
                    </span>
                    <span className="font-semibold text-gray-800">{e.kind === 'left' ? tr('ترك الموقع') : e.kind === 'returned' ? tr('رجع عالموقع') : tr('بلا إشارة')}</span>
                    <span className="ms-auto text-gray-500">{e.kind === 'gap' && e.until_local ? span(e.at_local.slice(11, 16), e.until_local.slice(11, 16)) : clock(e.at_local)}</span>
                  </li>
                ))}
              </ol>
            </div>
          )}
          {s.note && <div className="rounded-xl bg-gray-50 px-3 py-2 text-sm text-gray-700">{s.note}</div>}
          {s.invoice_id && <Link to={`/invoices/${s.invoice_id}`} className="inline-flex items-center gap-1.5 text-sm font-semibold text-brand-600 hover:underline"><Receipt className="size-4" /> {tr('داخل بفاتورة')}</Link>}
          {!!s.edits?.length && (
            <details className="rounded-2xl bg-gray-50 p-3">
              <summary className="cursor-pointer text-sm font-semibold text-gray-700">{tr('سجل التعديلات ({0})', [s.edits.length])}</summary>
              <ul className="mt-2 space-y-2 text-sm">
                {s.edits.map((e, i) => (
                  <li key={i} className="border-t border-gray-200 pt-2 first:border-0 first:pt-0">
                    <div className="font-semibold text-gray-800" dir="auto">{e.change}</div>
                    <div className="text-gray-500" dir="auto">{e.user_name} · {e.at.slice(0, 16).replace('T', ' ')} · {e.reason}</div>
                  </li>
                ))}
              </ul>
            </details>
          )}
          {!me.readOnly && (
            <div className="flex flex-wrap gap-2 pt-1">
              {s.status === 'open' && <Button variant="danger" loading={busy} onClick={stop} icon={<Square className="size-4 fill-current" />}>{tr('خلّص الدوام هلق')}</Button>}
              <Button variant="secondary" onClick={() => setEdit({ start: toInput(s.start_local), end: toInput(s.end_local), break_min: String(s.break_min), site_id: s.site_id ? String(s.site_id) : '', note: s.note || '', reason: '' })} icon={<Pencil className="size-4" />}>{tr('تعديل')}</Button>
              {s.status !== 'open' && s.away_min > 0 && s.deduct_min !== s.away_min && <Button variant="secondary" loading={busy} onClick={() => deduct(false)} icon={<Scissors className="size-4" />}>{tr('اخصم وقت الغياب ({0} د)', [s.away_min])}</Button>}
              {s.status !== 'open' && s.deduct_min > 0 && <Button variant="secondary" loading={busy} onClick={() => deduct(true)} icon={<Undo2 className="size-4" />}>{tr('رجّع الخصم')}</Button>}
              {!s.invoice_id && <Button variant="ghost" className="text-red-600" loading={busy} onClick={remove} icon={<Trash2 className="size-4" />}>{tr('حذف')}</Button>}
            </div>
          )}
        </div>
      )}
    </Sheet>
  );
}

function ShiftRow({ s, onOpen, showDay }: { s: Shift; onOpen: () => void; showDay?: boolean }) {
  return (
    <button type="button" onClick={onOpen} className="card card-hover group block w-full p-3.5 text-start">
      <div className="flex items-center gap-3">
        <span className={cx('icon-pop grid size-11 shrink-0 place-items-center rounded-2xl group-hover:scale-110', s.status === 'open' ? 'bg-emerald-50 text-emerald-600' : 'bg-brand-50 text-brand-600')}>
          {s.status === 'open' ? <Activity className="size-5" /> : <UserRound className="size-5" />}
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[15px] font-bold text-gray-900">{s.employee}</span>
          <span className="block truncate text-sm text-gray-500">
            {showDay ? `${dayLabel(s.day)} · ` : ''}{s.site || tr('بدون موقع')} · {s.end_local ? span(s.start_local.slice(11, 16), s.end_local.slice(11, 16)) : tr('من {0}', [clock(s.start_local)])}
          </span>
        </span>
        <span className="shrink-0 text-end">
          {s.status === 'open' ? <LiveChip live={s.live} /> : <span className="text-lg font-extrabold text-gray-900">{hm(s.minutes)}</span>}
        </span>
      </div>
      <Flags flags={s.flags} />
    </button>
  );
}

const PLAN_STATUS: Record<NonNullable<Assignment['status']>, { label: string; tone: Tone }> = {
  upcoming: { label: tr('لسا'), tone: 'gray' },
  working: { label: tr('عم يشتغل'), tone: 'green' },
  done: { label: tr('خلص'), tone: 'blue' },
  late: { label: tr('متأخر|دوام'), tone: 'amber' },
  missed: { label: tr('ما إجا'), tone: 'red' },
};

function NowTab({ onOpen, goTo }: { onOpen: (id: number) => void; goTo: (t: Tab) => void }) {
  const q = useQuery<TimeNow>({ queryKey: ['time-now'], queryFn: () => api('/time/now'), refetchInterval: 30_000 });
  const sites = useSites();
  const options = useTimeOptions();
  if (q.isLoading) return <Loading />;
  if (q.error || !q.data) return <ErrorBox error={q.error} />;
  const d = q.data;
  const noSites = sites.data && !sites.data.length;
  const noApps = options.data && !options.data.employees.some((e) => e.app);
  const tiles = [
    { label: tr('عم يشتغلوا'), value: d.counts.working, icon: <Activity className="size-5" />, tone: 'bg-emerald-50 text-emerald-600' },
    { label: tr('برّا الموقع'), value: d.counts.outside, icon: <CircleAlert className="size-5" />, tone: d.counts.outside ? 'bg-red-50 text-red-600' : 'bg-gray-100 text-gray-500' },
    { label: tr('بلا إشارة'), value: d.counts.nosignal, icon: <SignalZero className="size-5" />, tone: d.counts.nosignal ? 'bg-amber-50 text-amber-700' : 'bg-gray-100 text-gray-500' },
    { label: tr('متأخر أو ما إجا'), value: d.counts.late, icon: <AlarmClockOff className="size-5" />, tone: d.counts.late ? 'bg-amber-50 text-amber-700' : 'bg-gray-100 text-gray-500' },
  ];
  return (
    <div className="animate-fade-up">
      {(noSites || noApps) && (
        <Card className="mb-5 p-4">
          <div className="mb-2.5 text-[15px] font-bold text-gray-900">{tr('٣ خطوات لتبلّش')}</div>
          <ol className="space-y-2 text-sm">
            {[
              { done: !noSites, text: tr('ضيف مواقع الشغل (الفندق، المكتب، البناية…)'), action: () => goTo('sites'), cta: tr('المواقع') },
              { done: !noApps, text: tr('عطي كل موظف دخول للتطبيق من ملفه'), to: '/employees', cta: tr('الموظفين') },
              { done: !!d.plan.length, text: tr('افرز الموظفين عالمواقع: مين، وين، وأي ساعة'), action: () => goTo('plan'), cta: tr('الخطة') },
            ].map((step, i) => (
              <li key={i} className="flex items-center gap-2.5">
                <span className={cx('grid size-7 shrink-0 place-items-center rounded-full text-xs font-bold', step.done ? 'bg-emerald-100 text-emerald-700' : 'bg-brand-50 text-brand-700')}>{step.done ? <Check className="size-4" /> : i + 1}</span>
                <span className={cx('flex-1', step.done && 'text-gray-400 line-through')}>{step.text}</span>
                {!step.done && (step.to
                  ? <Link to={step.to} className="shrink-0 rounded-full bg-brand-50 px-3 py-1 text-xs font-bold text-brand-700 hover:bg-brand-100">{step.cta}</Link>
                  : <button type="button" onClick={step.action} className="shrink-0 rounded-full bg-brand-50 px-3 py-1 text-xs font-bold text-brand-700 hover:bg-brand-100">{step.cta}</button>)}
              </li>
            ))}
          </ol>
        </Card>
      )}
      <div className="mb-5 grid grid-cols-2 gap-2.5 lg:grid-cols-4">
        {tiles.map((t) => (
          <Card key={t.label} className="card-hover group flex items-center gap-3 p-3.5">
            <span className={cx('icon-pop grid size-11 shrink-0 place-items-center rounded-2xl group-hover:scale-110', t.tone)}>{t.icon}</span>
            <span className="min-w-0">
              <span className="block text-2xl font-extrabold leading-none text-gray-900">{t.value}</span>
              <span className="mt-1 block truncate text-xs font-semibold text-gray-500">{t.label}</span>
            </span>
          </Card>
        ))}
      </div>

      <Section title={tr('عم يشتغلوا هلق')}>
        {d.working.length ? <div className="space-y-2">{d.working.map((s) => <ShiftRow key={s.id} s={s} onOpen={() => onOpen(s.id)} />)}</div>
          : <Card className="p-5 text-center text-sm text-gray-500">{tr('ما حدا عم يشتغل هلق.')}</Card>}
      </Section>

      {!!d.plan.length && (
        <Section title={tr('خطة اليوم')}>
          <div className="space-y-2">
            {d.plan.map((p) => {
              const st = PLAN_STATUS[p.status || 'upcoming'];
              return (
                <button key={p.id} type="button" disabled={!p.shift_id} onClick={() => p.shift_id && onOpen(p.shift_id)} className={cx('card group flex w-full items-center gap-3 p-3.5 text-start', !!p.shift_id && 'card-hover')}>
                  <span className="icon-pop grid size-11 shrink-0 place-items-center rounded-2xl bg-gray-100 text-gray-600 group-hover:scale-110"><CalendarDays className="size-5" /></span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[15px] font-bold text-gray-900">{p.employee}</span>
                    <span className="block truncate text-sm text-gray-500">{p.site} · {span(p.start_time, p.end_time)}</span>
                  </span>
                  <Badge tone={st.tone}>{st.label}</Badge>
                </button>
              );
            })}
          </div>
        </Section>
      )}

      {!!d.done.length && (
        <Section title={tr('خلصوا اليوم')}>
          <div className="space-y-2">{d.done.map((s) => <ShiftRow key={s.id} s={s} onOpen={() => onOpen(s.id)} />)}</div>
        </Section>
      )}
      {!d.watch && <p className="mt-2 text-center text-xs text-gray-400">{tr('مراقبة حدود الموقع مطفية: بينسجّل مكان البداية والنهاية بس.')}</p>}
    </div>
  );
}

/** A shift the office writes down itself (the phone was empty, the worker has no app). */
function ManualSheet({ onClose, month }: { onClose: () => void; month: string }) {
  const qc = useQueryClient();
  const { busy, run } = useAsync();
  const options = useTimeOptions();
  const sites = useSites();
  const day = month === currentYm() ? new Date().toLocaleDateString('sv') : `${month}-01`;
  const [f, setF] = useState({ employee_id: '', site_id: '', day, from: '08:00', to: '12:00', note: '', reason: '' });
  const save = async () => {
    // an end before the start means the shift ran past midnight
    const endDay = f.to <= f.from ? new Date(new Date(`${f.day}T12:00:00Z`).getTime() + 86_400_000).toISOString().slice(0, 10) : f.day;
    const ok = await run(() => api('/time/shifts', { body: { employee_id: Number(f.employee_id), site_id: f.site_id ? Number(f.site_id) : null, start: `${f.day}T${f.from}`, end: `${endDay}T${f.to}`, note: f.note, reason: f.reason } }), tr('انحفظ'));
    if (ok) {
      qc.invalidateQueries({ queryKey: ['time-sheet'] });
      qc.invalidateQueries({ queryKey: ['time-now'] });
      onClose();
    }
  };
  return (
    <Sheet open wide onClose={onClose} title={tr('دوام يدوي')} footer={<Button block size="lg" loading={busy} disabled={!f.employee_id || f.reason.trim().length < 3} onClick={save} icon={<Check className="size-5" />}>{tr('حفظ')}</Button>}>
      <div className="space-y-3.5 pt-1">
        <Field label={tr('الموظف')}>
          <select className="field" value={f.employee_id} onChange={(e) => setF({ ...f, employee_id: e.target.value })}>
            <option value="">{tr('اختار…')}</option>
            {(options.data?.employees || []).map((e) => <option key={e.id} value={e.id}>{e.name}</option>)}
          </select>
        </Field>
        <Field label={tr('موقع الشغل')}>
          <select className="field" value={f.site_id} onChange={(e) => setF({ ...f, site_id: e.target.value })}>
            <option value="">{tr('بدون موقع')}</option>
            {(sites.data || []).map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
          </select>
        </Field>
        <div className="grid grid-cols-3 gap-3">
          <Field label={tr('التاريخ')}><input className="field" type="date" value={f.day} onChange={(e) => setF({ ...f, day: e.target.value })} /></Field>
          <Field label={tr('من')}><input className="field" type="time" value={f.from} onChange={(e) => setF({ ...f, from: e.target.value })} /></Field>
          <Field label={tr('لـ')}><input className="field" type="time" value={f.to} onChange={(e) => setF({ ...f, to: e.target.value })} /></Field>
        </div>
        <Field label={tr('ملاحظة')}><input className="field" value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} /></Field>
        <Field label={tr('السبب')} hint={tr('ليش انكتب هالدوام من المكتب مو من تلفون الموظف. بيضل محفوظ بالسجل.')}><input className="field" value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} /></Field>
      </div>
    </Sheet>
  );
}

type Billable = { month: string; client_id: number; lines: { site_id: number; site: string; minutes: number; hours: number; shifts: number; rate_cents: number }[] };

/** The hours worked for one customer in the month become the draft of an invoice. */
function InvoiceSheet({ month, onClose }: { month: string; onClose: () => void }) {
  const nav = useNavigate();
  const qc = useQueryClient();
  const ui = useUi();
  const { busy, run } = useAsync();
  const options = useTimeOptions();
  const [client, setClient] = useState('');
  const q = useQuery<Billable>({ queryKey: ['time-billable', month, client], queryFn: () => api(`/time/billable?month=${month}&client=${client}`), enabled: !!client });
  const lines = q.data?.lines.filter((l) => l.minutes > 0) || [];
  const total = lines.reduce((a, l) => a + Math.round(l.hours * l.rate_cents), 0);
  const create = async () => {
    const r = await run(() => api<{ id: number; missingRate: boolean }>('/time/invoice', { body: { month, client_id: Number(client) } }));
    if (!r) return;
    qc.invalidateQueries({ queryKey: ['time-sheet'] });
    if (r.missingRate) ui.toast(tr('في موقع بدون سعر ساعة. كمّل السعر بالفاتورة.'), 'info');
    nav(`/invoices/${r.id}/edit`);
  };
  return (
    <Sheet open wide onClose={onClose} title={tr('فاتورة من الساعات')} footer={<Button block size="lg" loading={busy} disabled={!lines.length} onClick={create} icon={<Receipt className="size-5" />}>{tr('اعمل مسودة الفاتورة')}</Button>}>
      <div className="space-y-3.5 pt-1">
        <p className="text-sm text-gray-600">{tr('ساعات {0} عند العميل بتصير سطور بفاتورة: سطر لكل موقع. الفاتورة بتنفتح كمسودة لتراجعها.', [ymLabel(month)])}</p>
        <Field label={tr('العميل')}>
          <select className="field" value={client} onChange={(e) => setClient(e.target.value)}>
            <option value="">{tr('اختار…')}</option>
            {(options.data?.clients || []).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </Field>
        {client && (q.isLoading ? <Loading /> : q.error ? <ErrorBox error={q.error} /> : !lines.length
          ? <div className="rounded-2xl bg-gray-50 p-4 text-center text-sm text-gray-500">{tr('ما في ساعات لهالعميل بهالشهر لسا ما انحطت بفاتورة. (المواقع لازم تكون مربوطة بالعميل.)')}</div>
          : (
            <div className="overflow-hidden rounded-2xl border border-gray-100">
              {lines.map((l) => (
                <div key={l.site_id} className="flex items-center justify-between gap-3 border-b border-gray-100 px-3.5 py-2.5 last:border-0">
                  <div className="min-w-0">
                    <div className="truncate text-[15px] font-semibold text-gray-900">{l.site}</div>
                    <div className="text-xs text-gray-500">{hm(l.minutes)} · {l.rate_cents ? tr('{0} بالساعة', [fmtEur(l.rate_cents)]) : <span className="font-semibold text-amber-700">{tr('بدون سعر ساعة')}</span>}</div>
                  </div>
                  <div className="shrink-0 text-[15px] font-bold text-gray-900">{fmtEur(Math.round(l.hours * l.rate_cents))}</div>
                </div>
              ))}
              <div className="flex items-center justify-between bg-gray-50 px-3.5 py-2.5 text-[15px] font-extrabold text-gray-900"><span>{tr('المجموع بدون ضريبة')}</span><span>{fmtEur(total)}</span></div>
            </div>
          ))}
      </div>
    </Sheet>
  );
}

function SheetTab({ onOpen }: { onOpen: (id: number) => void }) {
  const me = useMe();
  const { busy, run } = useAsync();
  const [ym, setYm] = useState(currentYm());
  const [employee, setEmployee] = useState('');
  const [dlg, setDlg] = useState<'manual' | 'invoice' | null>(null);
  const options = useTimeOptions();
  const q = useQuery<TimeSheet>({ queryKey: ['time-sheet', ym, employee], queryFn: () => api(`/time/shifts?month=${ym}${employee ? `&employee=${employee}` : ''}`) });
  const d = q.data;
  const exp = (kind: 'pdf' | 'csv') => run(() => downloadFrom(`/time/export.${kind}?month=${ym}${employee ? `&employee=${employee}` : ''}`, `Arbeitszeitnachweis_${ym}.${kind}`));
  return (
    <div className="animate-fade-up">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <MonthNav ym={ym} onChange={setYm} />
        <select className="field w-auto min-w-44 max-w-full" value={employee} onChange={(e) => setEmployee(e.target.value)} aria-label={tr('الموظف')}>
          <option value="">{tr('كل الموظفين')}</option>
          {(options.data?.employees || []).map((e) => <option key={e.id} value={e.id}>{e.name}</option>)}
        </select>
      </div>
      {q.isLoading ? <Loading /> : q.error || !d ? <ErrorBox error={q.error} /> : (
        <>
          <Card className="mb-4 p-4">
            <div className="flex items-center justify-between gap-3">
              <div>
                <div className="text-sm text-gray-500">{tr('مجموع الساعات')}</div>
                <div className="text-3xl font-extrabold tracking-tight text-gray-900">{hm(d.total_minutes)}</div>
              </div>
              <div className="flex flex-wrap justify-end gap-2">
                <Button variant="secondary" size="sm" loading={busy} disabled={!d.shifts.length} onClick={() => exp('pdf')} icon={<FileText className="size-4" />}>PDF</Button>
                <Button variant="secondary" size="sm" loading={busy} disabled={!d.shifts.length} onClick={() => exp('csv')} icon={<FileSpreadsheet className="size-4" />}>CSV</Button>
              </div>
            </div>
            {!employee && d.by_employee.length > 1 && (
              <div className="mt-3 divide-y divide-gray-100 border-t border-gray-100">
                {d.by_employee.map((e) => (
                  <button key={e.id} type="button" onClick={() => setEmployee(String(e.id))} className="flex w-full items-center justify-between gap-3 py-2 text-start text-sm hover:text-brand-600">
                    <span className="truncate font-semibold text-gray-800">{e.name}</span>
                    <span className="shrink-0 text-gray-500">{tr('{0} مرة', [e.shifts])} · <b className="text-gray-900">{hm(e.minutes)}</b></span>
                  </button>
                ))}
              </div>
            )}
          </Card>
          {!me.readOnly && (
            <div className="mb-4 flex flex-wrap gap-2">
              <Button variant="soft" size="sm" onClick={() => setDlg('manual')} icon={<Plus className="size-4" />}>{tr('دوام يدوي')}</Button>
              {me.can('invoices') && <Button variant="soft" size="sm" onClick={() => setDlg('invoice')} icon={<Receipt className="size-4" />}>{tr('فاتورة من الساعات')}</Button>}
            </div>
          )}
          {!d.shifts.length ? <Empty icon={<Clock className="size-7" />} title={tr('ما في دوام مسجّل بهالشهر.')} />
            : <div className="space-y-2">{d.shifts.map((s) => <ShiftRow key={s.id} s={s} showDay onOpen={() => onOpen(s.id)} />)}</div>}
          <p className="mt-4 flex items-start gap-2 text-xs leading-relaxed text-gray-400"><Download className="mt-0.5 size-3.5 shrink-0" />{tr('ملف الشهر للمحاسب فيه سجل ساعات الشغل لحاله. السجل لازم ينحفظ سنتين على الأقل.')}</p>
        </>
      )}
      {dlg === 'manual' && <ManualSheet month={ym} onClose={() => setDlg(null)} />}
      {dlg === 'invoice' && <InvoiceSheet month={ym} onClose={() => setDlg(null)} />}
    </div>
  );
}

type Tab = 'now' | 'sheet' | 'plan' | 'sites';

export default function TimePage() {
  const me = useMe();
  const [tab, setTab] = useState<Tab>('now');
  const [shift, setShift] = useState<number | null>(null);
  const [settings, setSettings] = useState(false);
  const tabs = useMemo(() => [
    { value: 'now' as const, label: <span className="inline-flex items-center gap-1.5"><Activity className="size-4" />{tr('هلق')}</span> },
    { value: 'sheet' as const, label: <span className="inline-flex items-center gap-1.5"><Clock className="size-4" />{tr('السجل')}</span> },
    { value: 'plan' as const, label: <span className="inline-flex items-center gap-1.5"><CalendarRange className="size-4" />{tr('الخطة')}</span> },
    { value: 'sites' as const, label: <span className="inline-flex items-center gap-1.5"><MapPin className="size-4" />{tr('المواقع')}</span> },
  ], []);
  return (
    <div>
      <PageHeader title={tr('الدوام')} subtitle={tr('مين عم يشتغل، وين، وأديش')}
        actions={(me.owner || me.can('settings')) && !me.readOnly ? <Button variant="secondary" size="sm" onClick={() => setSettings(true)} icon={<Settings2 className="size-4" />}>{tr('القواعد')}</Button> : undefined} />
      <Segmented value={tab} onChange={setTab} options={tabs} className="mb-5" />
      {tab === 'now' && <NowTab onOpen={setShift} goTo={setTab} />}
      {tab === 'sheet' && <SheetTab onOpen={setShift} />}
      {tab === 'plan' && <PlanTab />}
      {tab === 'sites' && <SitesTab />}
      {shift !== null && <ShiftSheet id={shift} onClose={() => setShift(null)} />}
      {settings && <TimeSettingsSheet onClose={() => setSettings(false)} />}
      <p className="mt-8 flex items-center justify-center gap-1.5 text-center text-xs text-gray-400"><Users className="size-3.5" />{tr('الموظفين بيسجّلوا من تطبيق التلفون باسم دخولهم. الدخول بتعطيه من ملف الموظف.')}</p>
    </div>
  );
}
