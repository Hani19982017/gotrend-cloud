import React, { useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Bell, BellRing, CalendarClock, Check, CircleDollarSign, FileSignature, Landmark, Plus, Receipt, RotateCcw, Trash2, Repeat, Smartphone, FileText,
} from 'lucide-react';
import { api } from '../lib/api';
import type { AuthState, Reminder, ReminderKind, UpcomingItem } from '../lib/types';
import { Badge, Button, Card, Chips, Empty, ErrorBox, Field, Loading, PageHeader, Segmented, Sheet, cx, useAsync, useUi } from '../components/ui';
import { tr, lang } from '../lib/i18n';
import { isNative, enableNativeAlarms, nativeAlarmsAllowed, syncNativeAlarms } from '../lib/native';
import { pushState, enablePush, type PushState } from '../lib/push';
import { todayIso, fmtDayMonth } from '../lib/format';

export const KIND_META: Record<string, { label: string; icon: React.ElementType; color: string }> = {
  appointment: { label: tr('موعد'), icon: CalendarClock, color: 'bg-sky-50 text-sky-600' },
  payment: { label: tr('دفعة'), icon: CircleDollarSign, color: 'bg-amber-50 text-amber-600' },
  contract: { label: tr('عقد'), icon: FileSignature, color: 'bg-violet-50 text-violet-600' },
  tax: { label: tr('ضريبة'), icon: Landmark, color: 'bg-emerald-50 text-emerald-600' },
  invoice: { label: tr('فاتورة'), icon: Receipt, color: 'bg-rose-50 text-rose-600' },
  other: { label: tr('غيره'), icon: Bell, color: 'bg-gray-100 text-gray-600' },
};

const BEFORE = [
  { value: '0', label: tr('بوقتها') },
  { value: '15', label: tr('قبل ربع ساعة') },
  { value: '60', label: tr('قبل ساعة') },
  { value: '1440', label: tr('قبل يوم') },
  { value: '4320', label: tr('قبل ٣ أيام') },
  { value: '10080', label: tr('قبل أسبوع') },
];
const REPEAT = [
  { value: 'none', label: tr('مرة وحدة') },
  { value: 'weekly', label: tr('كل أسبوع') },
  { value: 'monthly', label: tr('كل شهر') },
  { value: 'yearly', label: tr('كل سنة') },
];

// Western digits like the rest of the app; Arabic weekday names
const locale = lang === 'de' ? 'de-DE' : 'ar-u-nu-latn';

/** "Today 14:30", "Tomorrow", "Mon 15.12. 09:00" — the time is German local time as stored. */
export function whenLabel(local: string) {
  const date = local.slice(0, 10);
  const time = local.slice(11, 16);
  const today = todayIso();
  const d = new Date(`${date}T12:00:00`);
  const t = new Date(`${today}T12:00:00`);
  const diff = Math.round((d.getTime() - t.getTime()) / 86400000);
  let day: string;
  if (diff === 0) day = tr('اليوم');
  else if (diff === 1) day = tr('بكرة');
  else if (diff === -1) day = tr('مبارح');
  else {
    const weekday = new Intl.DateTimeFormat(locale, { weekday: 'long' }).format(d);
    day = `${weekday} ${fmtDayMonth(date)}${Math.abs(diff) > 300 ? ` ${date.slice(0, 4)}` : ''}`;
  }
  return time && time !== '09:00' ? `${day} · ${time}` : day;
}

function groupOf(i: UpcomingItem): 'overdue' | 'today' | 'week' | 'later' {
  if (i.overdue) return 'overdue';
  const today = todayIso();
  const date = i.at.slice(0, 10);
  if (date === today) return 'today';
  const week = new Date(`${today}T12:00:00`);
  week.setDate(week.getDate() + 7);
  return new Date(`${date}T12:00:00`) <= week ? 'week' : 'later';
}
const GROUPS = [
  { key: 'overdue', label: tr('متأخر') },
  { key: 'today', label: tr('اليوم') },
  { key: 'week', label: tr('هالأسبوع') },
  { key: 'later', label: tr('بعدين') },
] as const;

export function useUpcoming(days = 90) {
  return useQuery<UpcomingItem[]>({ queryKey: ['upcoming', days], queryFn: () => api(`/reminders/upcoming?days=${days}&lang=${lang}`), staleTime: 30_000 });
}

function refreshAll(qc: ReturnType<typeof useQueryClient>) {
  qc.invalidateQueries({ queryKey: ['upcoming'] });
  qc.invalidateQueries({ queryKey: ['reminders'] });
  syncNativeAlarms();
}

export function ItemRow({ item, onDone, onOpen }: { item: UpcomingItem; onDone?: () => void; onOpen?: () => void }) {
  const meta = KIND_META[item.kind] || KIND_META.other;
  const Icon = meta.icon;
  const isReminder = item.ref.type === 'reminder';
  const body = (
    <>
      <span className={cx('flex size-11 shrink-0 items-center justify-center rounded-2xl', meta.color)}><Icon className="size-5" /></span>
      <span className="min-w-0 flex-1">
        <span className="block font-semibold leading-snug text-gray-900">{item.title}</span>
        {item.body && <span className="block truncate text-sm text-gray-500">{item.body}</span>}
        <span className={cx('mt-0.5 block text-xs font-semibold', item.overdue ? 'text-red-600' : 'text-gray-400')}>{whenLabel(item.at)}</span>
      </span>
    </>
  );
  return (
    <div className="flex items-center gap-3 px-4 py-3">
      {isReminder ? (
        <button type="button" onClick={onOpen} className="flex min-w-0 flex-1 items-center gap-3 text-start">{body}</button>
      ) : (
        <Link to={item.url} className="flex min-w-0 flex-1 items-center gap-3">{body}</Link>
      )}
      {isReminder && onDone && (
        <button type="button" aria-label={tr('خلص')} title={tr('خلص')} onClick={onDone}
          className="flex size-10 shrink-0 items-center justify-center rounded-full border-2 border-gray-200 text-gray-300 transition hover:border-emerald-500 hover:text-emerald-600 active:scale-90">
          <Check className="size-5" strokeWidth={3} />
        </button>
      )}
    </div>
  );
}

/** Asks once for notifications: phone alarms in the apps, web push in the browser. */
export function NotifyCard({ compact }: { compact?: boolean }) {
  const auth = useQuery<AuthState>({ queryKey: ['auth'], queryFn: () => api('/auth/state') });
  const { toast } = useUi();
  const [state, setState] = useState<PushState | 'native-on' | 'native-off' | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (isNative()) nativeAlarmsAllowed().then((ok) => setState(ok ? 'native-on' : 'native-off'));
    else pushState().then(setState);
  }, []);
  if (!state || state === 'on' || state === 'native-on' || state === 'unsupported') return null;
  const enable = async () => {
    setBusy(true);
    try {
      if (isNative()) {
        const ok = await enableNativeAlarms();
        setState(ok ? 'native-on' : 'native-off');
        if (!ok) toast(tr('اسمح بالإشعارات من إعدادات التلفون'), 'error');
      } else {
        const s = await enablePush(auth.data?.flags.pushKey || '');
        setState(s);
        if (s === 'on') toast(tr('الإشعارات صارت شغالة'));
        if (s === 'denied') toast(tr('الإشعارات ممنوعة بالمتصفح. اسمح فيها من إعدادات الموقع'), 'error');
      }
    } catch (e: any) {
      toast(e?.message || tr('صار خطأ'), 'error');
    } finally {
      setBusy(false);
    }
  };
  if (state === 'ios-install') {
    return (
      <Card className={cx('flex items-start gap-3 border-amber-200 bg-amber-50/60 p-4', compact && 'mb-4')}>
        <Smartphone className="mt-0.5 size-5 shrink-0 text-amber-600" />
        <div className="text-sm text-amber-900">{tr('على الآيفون: افتح القائمة ↑ واختار «إضافة إلى الشاشة الرئيسية»، وافتح البرنامج من هناك لتوصلك التنبيهات. أو نزّل تطبيقنا من App Store.')}</div>
      </Card>
    );
  }
  return (
    <Card className={cx('flex flex-wrap items-center gap-3 p-4', compact && 'mb-4')}>
      <span className="flex size-11 shrink-0 items-center justify-center rounded-2xl bg-brand-50 text-brand-600"><BellRing className="size-5.5" /></span>
      <div className="min-w-0 flex-1">
        <div className="font-bold">{tr('خلّي التلفون يرن بالمواعيد')}</div>
        <div className="text-sm text-gray-500">{state === 'denied' ? tr('الإشعارات ممنوعة. اسمح فيها من إعدادات المتصفح للموقع.') : tr('تنبيه بوقت المواعيد والفواتير وآخر يوم لإلغاء العقود.')}</div>
      </div>
      {state !== 'denied' && <Button size="sm" loading={busy} onClick={enable} icon={<Bell className="size-4" />}>{tr('شغّل التنبيهات')}</Button>}
    </Card>
  );
}

type Form = { title: string; kind: ReminderKind; date: string; time: string; before: string; repeat: Reminder['repeat']; notes: string };
const emptyForm = (): Form => ({ title: '', kind: 'appointment', date: todayIso(), time: '09:00', before: '60', repeat: 'none', notes: '' });

export function ReminderSheet({ open, onClose, reminder, initial, documentId }: { open: boolean; onClose: () => void; reminder?: Reminder | null; initial?: Partial<Form>; documentId?: number }) {
  const qc = useQueryClient();
  const { run, busy } = useAsync();
  const { confirm } = useUi();
  const [f, setF] = useState<Form>(emptyForm);
  useEffect(() => {
    if (!open) return;
    if (reminder) {
      setF({ title: reminder.title, kind: reminder.kind, date: reminder.due_at.slice(0, 10), time: reminder.due_at.slice(11, 16), before: String(reminder.remind_before_min), repeat: reminder.repeat, notes: reminder.notes });
    } else setF({ ...emptyForm(), ...Object.fromEntries(Object.entries(initial || {}).filter(([, v]) => v !== undefined)) });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `initial` is read when the sheet opens, not on every render
  }, [open, reminder]);
  const save = async () => {
    const body = {
      title: f.title, kind: f.kind, due_at: `${f.date}T${f.time || '09:00'}`, remind_before_min: Number(f.before), repeat: f.repeat, notes: f.notes,
      ...(documentId && !reminder ? { document_id: documentId } : {}),
    };
    const ok = await run(() => (reminder ? api(`/reminders/${reminder.id}`, { method: 'PUT', body }) : api('/reminders', { body })), reminder ? tr('انحفظ') : tr('انضاف التذكير'));
    if (ok) { refreshAll(qc); onClose(); }
  };
  const remove = async () => {
    if (!reminder || !(await confirm({ title: tr('حذف التذكير؟'), confirm: tr('حذف'), danger: true }))) return;
    const ok = await run(() => api(`/reminders/${reminder.id}`, { method: 'DELETE' }), tr('انحذف'));
    if (ok) { refreshAll(qc); onClose(); }
  };
  return (
    <Sheet open={open} onClose={onClose} title={reminder ? tr('تعديل التذكير') : tr('تذكير جديد')}
      footer={
        <div className="flex gap-2">
          {reminder && <Button variant="secondary" onClick={remove} icon={<Trash2 className="size-4 text-red-500" />}>{tr('حذف')}</Button>}
          <Button block loading={busy} disabled={!f.title.trim() || !f.date} onClick={save}>{tr('حفظ')}</Button>
        </div>
      }>
      <div className="space-y-4 pt-1">
        <Field label={tr('شو لازم تتذكر؟')}>
          <input className="field" autoFocus={!reminder} value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} placeholder={tr('مثلاً: موعد مع المحاسب')} />
        </Field>
        <Chips value={f.kind} onChange={(v) => setF({ ...f, kind: v })} options={(['appointment', 'payment', 'contract', 'tax', 'other'] as ReminderKind[]).map((k) => ({ value: k, label: KIND_META[k].label }))} />
        <div className="grid grid-cols-2 gap-3">
          <Field label={tr('التاريخ')}><input className="field" type="date" value={f.date} onChange={(e) => setF({ ...f, date: e.target.value })} /></Field>
          <Field label={tr('الساعة')}><input className="field" type="time" value={f.time} onChange={(e) => setF({ ...f, time: e.target.value })} /></Field>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <Field label={tr('نبّهني')}>
            <select className="field" value={f.before} onChange={(e) => setF({ ...f, before: e.target.value })}>
              {BEFORE.map((b) => <option key={b.value} value={b.value}>{b.label}</option>)}
            </select>
          </Field>
          <Field label={tr('التكرار')}>
            <select className="field" value={f.repeat} onChange={(e) => setF({ ...f, repeat: e.target.value as Form['repeat'] })}>
              {REPEAT.map((r) => <option key={r.value} value={r.value}>{r.label}</option>)}
            </select>
          </Field>
        </div>
        <Field label={tr('ملاحظة')}><textarea className="field" rows={2} dir="auto" value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} /></Field>
      </div>
    </Sheet>
  );
}

export default function RemindersPage() {
  const qc = useQueryClient();
  const [params, setParams] = useSearchParams();
  const [tab, setTab] = useState<'open' | 'done'>('open');
  const [sheet, setSheet] = useState<{ open: boolean; reminder: Reminder | null }>({ open: false, reminder: null });
  const upcoming = useUpcoming(90);
  const reminders = useQuery<Reminder[]>({ queryKey: ['reminders', 'open'], queryFn: () => api('/reminders') });
  const done = useQuery<Reminder[]>({ queryKey: ['reminders', 'done'], queryFn: () => api('/reminders?status=done'), enabled: tab === 'done' });
  const { run } = useAsync();

  // From the plus menu: /reminders?new=1
  useEffect(() => {
    if (params.get('new') !== '1') return;
    setSheet({ open: true, reminder: null });
    params.delete('new');
    setParams(params, { replace: true });
  }, [params, setParams]);

  // Opened from a notification: /reminders?open=12
  useEffect(() => {
    const id = Number(params.get('open'));
    if (!id || !reminders.data) return;
    const r = reminders.data.find((x) => x.id === id);
    if (r) setSheet({ open: true, reminder: r });
    params.delete('open');
    setParams(params, { replace: true });
  }, [params, reminders.data, setParams]);

  const grouped = useMemo(() => {
    const out: Record<string, UpcomingItem[]> = { overdue: [], today: [], week: [], later: [] };
    for (const i of upcoming.data || []) out[groupOf(i)].push(i);
    return out;
  }, [upcoming.data]);

  const markDone = (item: UpcomingItem) => run(async () => {
    await api(`/reminders/${item.ref.id}/done`, { body: { done: true } });
    refreshAll(qc);
  }, tr('تمام ✓'));
  const reopen = (r: Reminder) => run(async () => {
    await api(`/reminders/${r.id}/done`, { body: { done: false } });
    refreshAll(qc);
  });
  const openReminder = (id: number) => {
    const r = reminders.data?.find((x) => x.id === id);
    if (r) setSheet({ open: true, reminder: r });
  };

  return (
    <div className="animate-fade-up">
      <PageHeader title={tr('التذكيرات')} subtitle={tr('المواعيد، الفواتير اللي لازم تندفع، وآخر يوم لإلغاء العقود')}
        actions={<Button size="sm" icon={<Plus className="size-4" />} onClick={() => setSheet({ open: true, reminder: null })}>{tr('جديد')}</Button>} />
      <NotifyCard compact />
      <Segmented className="mb-4" value={tab} onChange={setTab} options={[{ value: 'open', label: tr('الجاية') }, { value: 'done', label: tr('المنتهية') }]} />
      {tab === 'open' && (
        upcoming.isLoading ? <Loading /> : upcoming.error ? <ErrorBox error={upcoming.error} /> : !upcoming.data?.length ? (
          <Card>
            <Empty icon={<Bell className="size-7" />} title={tr('ما في شي جاي')} text={tr('ضيف موعد، أو ارفع عقد وخلّي الذكاء الاصطناعي يحط التذكيرات لحاله.')}
              action={<div className="flex flex-wrap justify-center gap-2">
                <Button size="sm" icon={<Plus className="size-4" />} onClick={() => setSheet({ open: true, reminder: null })}>{tr('تذكير جديد')}</Button>
                <Link to="/documents"><Button size="sm" variant="soft" icon={<FileText className="size-4" />}>{tr('ارفع عقد')}</Button></Link>
              </div>} />
          </Card>
        ) : (
          <div className="space-y-4">
            {GROUPS.filter((g) => grouped[g.key].length).map((g) => (
              <section key={g.key}>
                <div className={cx('mb-1.5 flex items-center gap-2 px-1 text-sm font-bold', g.key === 'overdue' ? 'text-red-600' : 'text-gray-500')}>
                  {g.label} <Badge tone={g.key === 'overdue' ? 'red' : 'gray'}>{grouped[g.key].length}</Badge>
                </div>
                <Card className="divide-y divide-gray-100">
                  {grouped[g.key].map((i) => (
                    <ItemRow key={i.key} item={i} onDone={() => markDone(i)} onOpen={() => openReminder(i.ref.id)} />
                  ))}
                </Card>
              </section>
            ))}
          </div>
        )
      )}
      {tab === 'done' && (
        done.isLoading ? <Loading /> : !done.data?.length ? <Card><Empty icon={<Check className="size-7" />} title={tr('لسا ما خلصت شي')} /></Card> : (
          <Card className="divide-y divide-gray-100">
            {done.data.map((r) => (
              <div key={r.id} className="flex items-center gap-3 px-4 py-3">
                <span className="min-w-0 flex-1">
                  <span className="block font-semibold text-gray-500 line-through">{r.title}</span>
                  <span className="text-xs text-gray-400">{whenLabel(r.due_at)}</span>
                </span>
                {r.repeat !== 'none' && <Repeat className="size-4 text-gray-300" />}
                <Button size="sm" variant="ghost" icon={<RotateCcw className="size-4" />} onClick={() => reopen(r)}>{tr('رجّعه')}</Button>
              </div>
            ))}
          </Card>
        )
      )}
      <ReminderSheet open={sheet.open} reminder={sheet.reminder} onClose={() => setSheet({ open: false, reminder: null })} />
    </div>
  );
}
