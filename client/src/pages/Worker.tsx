// The worker's own app: two buttons — "started" and "finished" — the jobs of today and the own hours.
// A worker's login opens only this; the books of the company are not reachable from it (the server refuses them).
import React, { useEffect, useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Play, Square, MapPin, Clock, QrCode, ShieldCheck, LogOut, ChevronLeft, ChevronRight, Check, AlertTriangle, CalendarDays,
  Building2, Info, Loader2, Menu, Settings2, PencilLine, Smartphone, CircleCheck, CircleAlert, CircleDashed, Car,
} from 'lucide-react';
import { api } from '../lib/api';
import { tr } from '../lib/i18n';
import { logout } from '../lib/session';
import { currentYm, shiftYm, ymLabel } from '../lib/format';
import { hm, clock, span, dayLabel, metres } from '../lib/timefmt';
import {
  getPosition, GeoError, startPresenceWatch, stopPresenceWatch, backgroundPossible, openLocationSettings,
  type GeoProblem, type Pos, type WatchState,
} from '../lib/geo';
import { isNative } from '../lib/native';
import { Button, Card, ErrorBox, LanguageSwitch, Loading, Sheet, cx, useUi } from '../components/ui';
import { BrandMark } from '../components/Brand';
import QrScanner from '../components/QrScanner';
import { SITE_LINK_KEY } from '../lib/sitelink';
import type { User, WorkerMe, WorkerMonth, WorkerSite } from '../lib/types';
import WorkerTrips, { type WorkerTripsData } from './WorkerTrips';


type Note = { tone: 'ok' | 'warn' | 'error'; text: string };
type Place = { ok: 0 | 1 | null; dist: number | null; method?: string | null };

/** The word on the round button: big, and a size smaller for the languages where it is a long word. */
const bigText = (word: string) => (word.length > 12 ? 'text-lg' : word.length > 9 ? 'text-xl' : 'text-2xl');

function problemText(p: GeoProblem) {
  if (p === 'denied') return tr('التطبيق مو مسموحله يشوف موقعك. اسمحله من إعدادات التلفون.');
  if (p === 'unsupported') return tr('هالجهاز ما بيقدر يحدّد الموقع.');
  return tr('ما قدرنا نحدّد موقعك. شغّل تحديد الموقع على التلفون وجرّب برّا البناية.');
}

/** What the worker is told about the records: once before the first shift, and any time from the menu. */
function Notice({ me, onAck, busy }: { me: WorkerMe; onAck?: () => void; busy?: boolean }) {
  const points: { icon: React.ReactNode; title: string; text: string }[] = [
    { icon: <Clock className="size-5" />, title: tr('شو بينسجّل'), text: tr('وقت بداية ونهاية شغلك، ومكان التلفون بهاللحظتين بس: لما تكبس «بلّشت» ولما تكبس «خلّصت».') },
    ...(me.notice.watch ? [{ icon: <MapPin className="size-5" />, title: tr('خلال الدوام'), text: tr('التطبيق بيتأكد إذا أنت بموقع الشغل. بينسجّل بس «ترك الموقع» و«رجع» مع الوقت، والفترات اللي التلفون ما عطى فيها إشارة. ما بينسجّل أبداً وين رحت.') }] : []),
    { icon: <ShieldCheck className="size-5" />, title: tr('برّا الدوام'), text: tr('ولا شي. قبل «بلّشت» وبعد «خلّصت» التطبيق ما بيقرا موقعك.') },
    { icon: <Building2 className="size-5" />, title: tr('مين بيشوف'), text: tr('صاحب الشغل والمكتب عند {0}. ما حدا غيرهم.', [me.company]) },
    { icon: <CalendarDays className="size-5" />, title: tr('لأديش بيضل محفوظ'), text: tr('مكان البداية والنهاية بينمحى بعد {0} شهر. سجل ساعات الشغل بيضل متل ما بيطلب القانون.', [me.notice.keepMonths]) },
    { icon: <Info className="size-5" />, title: tr('حقوقك'), text: tr('بتشوف ساعاتك هون بأي وقت. إذا في شي غلط أو بدك معلومات أكتر أو عندك اعتراض، احكي مع صاحب الشغل.') },
  ];
  return (
    <div>
      <div className="space-y-2.5">
        {points.map((p) => (
          <div key={p.title} className="group flex gap-3 rounded-2xl bg-gray-50 p-3.5">
            <span className="icon-pop grid size-10 shrink-0 place-items-center rounded-xl bg-white text-brand-600 shadow-[var(--shadow-card)] group-hover:scale-110">{p.icon}</span>
            <div className="min-w-0">
              <div className="text-[15px] font-bold text-gray-900">{p.title}</div>
              <div className="mt-0.5 text-sm leading-relaxed text-gray-600">{p.text}</div>
            </div>
          </div>
        ))}
      </div>
      {onAck && <Button block size="lg" className="mt-5" loading={busy} onClick={onAck} icon={<Check className="size-5" />}>{tr('قريت وفهمت')}</Button>}
    </div>
  );
}

function MyHours() {
  const [ym, setYm] = useState(currentYm());
  const q = useQuery<WorkerMonth>({ queryKey: ['time-me-month', ym], queryFn: () => api(`/time/me/month/${ym}`) });
  return (
    <div className="animate-fade-up">
      <div className="mb-3 flex items-center justify-between">
        <button type="button" aria-label={tr('الشهر السابق')} onClick={() => setYm(shiftYm(ym, -1))} className="grid size-11 place-items-center rounded-2xl bg-white text-gray-600 shadow-[var(--shadow-card)] transition active:scale-90"><ChevronRight className="flip-ltr size-5" /></button>
        <div className="text-base font-bold text-gray-900">{ymLabel(ym)}</div>
        <button type="button" aria-label={tr('الشهر التالي')} disabled={ym >= currentYm()} onClick={() => setYm(shiftYm(ym, 1))} className="grid size-11 place-items-center rounded-2xl bg-white text-gray-600 shadow-[var(--shadow-card)] transition active:scale-90 disabled:opacity-40"><ChevronLeft className="flip-ltr size-5" /></button>
      </div>
      {q.isLoading ? <Loading /> : q.error ? <ErrorBox error={q.error} /> : (
        <>
          <Card className="mb-3 flex items-center justify-between p-4">
            <div>
              <div className="text-sm text-gray-500">{tr('مجموع ساعاتك')}</div>
              <div className="text-3xl font-extrabold tracking-tight text-gray-900">{hm(q.data!.total_minutes)}</div>
            </div>
            <span className="grid size-12 place-items-center rounded-2xl bg-brand-50 text-brand-600"><Clock className="size-6" /></span>
          </Card>
          {!q.data!.shifts.length && <div className="py-10 text-center text-sm text-gray-500">{tr('ما في دوام مسجّل بهالشهر.')}</div>}
          <div className="space-y-2">
            {q.data!.shifts.map((s) => (
              <Card key={s.id} className="card-hover p-3.5">
                <div className="flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="truncate text-[15px] font-bold text-gray-900">{s.site || tr('بدون موقع')}</div>
                    <div className="mt-0.5 text-sm text-gray-500">{dayLabel(s.day)} · {s.end_local ? span(s.start_local.slice(11, 16), s.end_local.slice(11, 16)) : `${clock(s.start_local)} …`}</div>
                  </div>
                  <div className="shrink-0 text-end">
                    {s.status === 'open'
                      ? <span className="rounded-full bg-emerald-50 px-2.5 py-1 text-xs font-bold text-emerald-700">{tr('شغّال')}</span>
                      : <div className="text-lg font-extrabold text-gray-900">{hm(s.minutes)}</div>}
                  </div>
                </div>
                {(s.break_min > 0 || s.deduct_min > 0 || s.edited || s.status === 'auto') && (
                  <div className="mt-2 flex flex-wrap gap-1.5 text-xs font-semibold">
                    {s.break_min > 0 && <span className="rounded-full bg-gray-100 px-2 py-0.5 text-gray-600">{tr('استراحة {0} د', [s.break_min])}</span>}
                    {s.deduct_min > 0 && <span className="rounded-full bg-amber-50 px-2 py-0.5 text-amber-700">{tr('انخصم {0} د', [s.deduct_min])}</span>}
                    {s.status === 'auto' && <span className="rounded-full bg-amber-50 px-2 py-0.5 text-amber-700">{tr('انسكّر لحاله')}</span>}
                    {s.edited && <span className="inline-flex items-center gap-1 rounded-full bg-violet-50 px-2 py-0.5 text-violet-700"><PencilLine className="size-3" /> {tr('معدّل من المكتب')}</span>}
                  </div>
                )}
              </Card>
            ))}
          </div>
        </>
      )}
    </div>
  );
}

/** The company's account is paused, or working time is not part of its package: nothing to clock, said plainly. */
export function WorkerBlocked() {
  const qc = useQueryClient();
  return (
    <div className="flex min-h-dvh flex-col items-center justify-center bg-canvas px-6 text-center">
      <BrandMark size={56} loading={false} />
      <CircleAlert className="mb-3 mt-6 size-12 text-amber-500" />
      <h1 className="text-xl font-extrabold text-gray-900">{tr('تسجيل الدوام مو شغّال هلق')}</h1>
      <p className="mt-2 max-w-xs text-[15px] leading-relaxed text-gray-600">{tr('حساب شركتك موقوف أو تسجيل الدوام مو مفعّل عندها. احكي مع صاحب الشغل.')}</p>
      <div className="mt-6 flex items-center gap-2">
        <LanguageSwitch />
        <Button variant="secondary" size="sm" onClick={() => { stopPresenceWatch(); void logout(qc); }} icon={<LogOut className="flip-ltr size-4" />}>{tr('تسجيل الخروج')}</Button>
      </div>
    </div>
  );
}

export default function WorkerApp({ user }: { user: User }) {
  const qc = useQueryClient();
  const ui = useUi();
  const [tab, setTab] = useState<'today' | 'hours' | 'trips'>('today');
  // company cars the worker may drive: the logbook gets a place of its own in the bar
  const trips = useQuery<WorkerTripsData>({ queryKey: ['trips-me'], queryFn: () => api('/trips/me'), refetchInterval: 60_000, retry: false });
  const hasTrips = !!trips.data && (trips.data.enabled || !!trips.data.open || trips.data.recent.length > 0);
  const me = useQuery<WorkerMe>({ queryKey: ['time-me'], queryFn: () => api('/time/me'), refetchInterval: 60_000 });
  const data = me.data;
  const open = data?.open ?? null;
  const watchOn = !!data?.rules.watch;
  const pingMinutes = data?.rules.pingMinutes ?? 5;

  const [siteId, setSiteId] = useState<number | null>(null);
  const [scanned, setScanned] = useState<{ token: string; site: WorkerSite } | null>(null);
  const [phase, setPhase] = useState<'locating' | 'sending' | null>(null);
  const [note, setNote] = useState<Note | null>(null);
  const [geoProblem, setGeoProblem] = useState<GeoProblem | null>(null);
  const [watch, setWatch] = useState<WatchState | null>(null);
  const [sheet, setSheet] = useState<'menu' | 'notice' | 'sites' | null>(null);
  const [scanner, setScanner] = useState(false);
  const [ackBusy, setAckBusy] = useState(false);
  const [now, setNow] = useState(Date.now());

  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), 20_000);
    return () => window.clearInterval(t);
  }, []);

  // While a shift runs: the phone checks "still at the site" (when the company switched that on)
  const openId = open?.id ?? null;
  useEffect(() => {
    if (!open || !watchOn) {
      stopPresenceWatch();
      setWatch(null);
      return;
    }
    startPresenceWatch({
      shiftId: open.id,
      site: open.site,
      token: open.ping_token,
      pingMinutes,
      title: tr('الدوام شغّال'),
      message: tr('التطبيق عم يتأكد إنك بموقع الشغل. بيوقف لما تكبس «خلّصت».'),
      onState: setWatch,
      onEnded: () => qc.invalidateQueries({ queryKey: ['time-me'] }),
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openId, watchOn]);
  useEffect(() => () => stopPresenceWatch(), []);

  const applyToken = async (token: string) => {
    try {
      const site = await api<WorkerSite>(`/time/me/site/${encodeURIComponent(token)}`);
      setScanned({ token, site });
      setSiteId(site.id);
      setNote(null);
    } catch (e: any) {
      setNote({ tone: 'error', text: e?.message || tr('رمز الموقع مو معروف') });
    }
  };

  // The code at the site was scanned with the phone's own camera: the link opened the app with it
  const ready = !!data;
  useEffect(() => {
    if (!ready) return;
    let token: string | null = null;
    try {
      token = sessionStorage.getItem(SITE_LINK_KEY);
      sessionStorage.removeItem(SITE_LINK_KEY);
    } catch { /* storage blocked */ }
    if (token) void applyToken(token);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready]);

  const sites = useMemo(() => {
    const all = [...(data?.sites || [])];
    if (scanned && !all.some((s) => s.id === scanned.site.id)) all.push(scanned.site);
    return all;
  }, [data?.sites, scanned]);
  const nextJob = data?.jobs.find((j) => !j.done) ?? null;
  const chosen = sites.find((s) => s.id === siteId) ?? nextJob?.site ?? (sites.length === 1 ? sites[0] : null);

  const locate = async (): Promise<{ pos: Pos | null; problem: GeoProblem | null }> => {
    try {
      return { pos: await getPosition(), problem: null };
    } catch (e) {
      return { pos: null, problem: e instanceof GeoError ? e.problem : 'off' };
    }
  };

  const placeNote = (place: Place, problem: GeoProblem | null, start: boolean): Note => {
    if (place.ok === 1) return { tone: 'ok', text: start ? tr('تمام، انسجّلت بدايتك بموقع الشغل.') : tr('تمام، انسجّلت نهايتك بموقع الشغل.') };
    if (place.method === 'mock') return { tone: 'warn', text: tr('التلفون عم يعطي موقع مو حقيقي من تطبيق تاني. انسجّل الوقت، وهالشي بيظهر عند صاحب الشغل.') };
    if (place.ok === 0) return { tone: 'warn', text: tr('انسجّل الوقت، بس أنت على بعد {0} من موقع الشغل. هالشي بيظهر عند صاحب الشغل.', [metres(place.dist)]) };
    return { tone: 'warn', text: `${tr('انسجّل الوقت بدون موقع. هالشي بيظهر عند صاحب الشغل.')}${problem ? ` ${problemText(problem)}` : ''}` };
  };

  const begin = async () => {
    if (!chosen || phase) return;
    setNote(null);
    setPhase('locating');
    const { pos, problem } = await locate();
    setGeoProblem(problem);
    setPhase('sending');
    try {
      const r = await api<{ open: WorkerMe['open']; place: Place }>('/time/me/start', {
        body: {
          site_id: chosen.id,
          ...(scanned && scanned.site.id === chosen.id ? { qr: scanned.token } : {}),
          ...(pos || {}),
          monitor: !watchOn ? 'none' : backgroundPossible() ? 'app' : 'web',
        },
      });
      qc.setQueryData<WorkerMe>(['time-me'], (old) => (old ? { ...old, open: r.open } : old));
      setNote(placeNote(r.place, problem, true));
      setScanned(null);
      setSiteId(null);
    } catch (e: any) {
      setNote({ tone: 'error', text: `${e?.message || ''}${problem ? ` ${problemText(problem)}` : ''}`.trim() });
    } finally {
      setPhase(null);
      qc.invalidateQueries({ queryKey: ['time-me'] });
    }
  };

  const finish = async () => {
    if (!open || phase) return;
    const yes = await ui.confirm({ title: tr('خلّصت الشغل؟'), text: tr('منسجّل نهاية دوامك هلق.'), confirm: tr('نعم، خلّصت') });
    if (yes === false) return;
    setNote(null);
    setPhase('locating');
    const { pos, problem } = await locate();
    setGeoProblem(problem);
    setPhase('sending');
    try {
      const r = await api<{ minutes: number; break_min: number; place: Place }>('/time/me/stop', { body: { ...(pos || {}) } });
      stopPresenceWatch();
      setWatch(null);
      qc.setQueryData<WorkerMe>(['time-me'], (old) => (old ? { ...old, open: null } : old));
      const place = placeNote(r.place, problem, false);
      const sum = `${tr('اشتغلت {0} ساعة.', [hm(r.minutes)])}${r.break_min ? ` ${tr('انخصمت استراحة {0} دقيقة.', [r.break_min])}` : ''}`;
      setNote({ tone: place.tone, text: `${sum} ${place.text}` });
      qc.invalidateQueries({ queryKey: ['time-me-month'] });
    } catch (e: any) {
      setNote({ tone: 'error', text: e?.message || tr('ما قدرنا نسجّل. جرّب مرة تانية.') });
    } finally {
      setPhase(null);
      qc.invalidateQueries({ queryKey: ['time-me'] });
    }
  };

  const ack = async () => {
    setAckBusy(true);
    try {
      await api('/time/me/notice', { method: 'POST' });
      await me.refetch();
    } catch (e: any) {
      ui.toast(e?.message || tr('ما قدرنا نسجّل. جرّب مرة تانية.'), 'error');
    } finally {
      setAckBusy(false);
    }
  };

  const leave = async () => {
    if (open) {
      const yes = await ui.confirm({
        title: tr('عندك دوام شغّال'),
        text: tr('إذا طلعت من الحساب، التطبيق ما بيعود يتأكد من موقعك وبيظهر عند صاحب الشغل «بلا إشارة». الأحسن تخلّص الدوام أول.'),
        confirm: tr('اطلع من الحساب'),
        danger: true,
      });
      if (yes === false) return;
    }
    stopPresenceWatch();
    await logout(qc);
  };

  const shell = (body: React.ReactNode, bar = true) => (
    <div className="flex min-h-dvh flex-col bg-canvas">
      <header className="safe-top sticky top-0 z-20 border-b border-gray-100 bg-white/90 backdrop-blur">
        <div className="mx-auto flex max-w-md items-center gap-3 px-4 py-2.5">
          <BrandMark size={38} loading={false} />
          <div className="min-w-0 flex-1">
            <div className="truncate text-[15px] font-bold leading-tight text-gray-900">{data?.name || user.name}</div>
            <div className="truncate text-xs text-gray-500">{data?.company || ''}</div>
          </div>
          <LanguageSwitch className="shadow-none ring-1 ring-gray-200" />
          <button type="button" aria-label={tr('القائمة')} onClick={() => setSheet('menu')} className="group grid size-10 place-items-center rounded-xl text-gray-600 transition hover:bg-gray-100 active:scale-90"><Menu className="icon-pop size-5" /></button>
        </div>
      </header>
      <main className="mx-auto w-full max-w-md flex-1 px-4 pb-28 pt-4">{body}</main>
      {bar && (
        <nav className="safe-bottom fixed inset-x-0 bottom-0 z-20 border-t border-gray-100 bg-white/95 backdrop-blur">
          <div className={cx('mx-auto grid max-w-md', hasTrips ? 'grid-cols-3' : 'grid-cols-2')}>
            {([['today', tr('اليوم'), Clock], ...(hasTrips ? [['trips', tr('المشاوير'), Car] as const] : []), ['hours', tr('ساعاتي'), CalendarDays]] as const).map(([key, label, Icon]) => (
              <button key={key} type="button" onClick={() => setTab(key)} aria-current={tab === key}
                className={cx('group flex flex-col items-center gap-0.5 py-2.5 text-xs font-bold transition', tab === key ? 'text-brand-600' : 'text-gray-400')}>
                <Icon className={cx('icon-pop size-6', tab === key && 'scale-110')} />
                {label}
              </button>
            ))}
          </div>
        </nav>
      )}
      <Sheet open={sheet === 'menu'} onClose={() => setSheet(null)} title={tr('القائمة')}>
        <div className="space-y-2">
          {data && (
            <button type="button" onClick={() => setSheet('notice')} className="group flex w-full items-center gap-3 rounded-2xl bg-gray-50 p-3.5 text-start transition active:scale-[0.98]">
              <span className="icon-pop grid size-10 place-items-center rounded-xl bg-white text-brand-600 shadow-[var(--shadow-card)] group-hover:scale-110"><ShieldCheck className="size-5" /></span>
              <span className="text-[15px] font-semibold text-gray-800">{tr('شو بينسجّل عني؟')}</span>
            </button>
          )}
          <div className="rounded-2xl bg-gray-50 p-3.5 text-sm text-gray-600">
            <div className="font-semibold text-gray-800">{tr('اسم الدخول')}</div>
            <div className="mt-0.5 font-mono text-base" dir="ltr">{user.login || '—'}</div>
          </div>
          <button type="button" onClick={leave} className="group flex w-full items-center gap-3 rounded-2xl bg-red-50 p-3.5 text-start transition active:scale-[0.98]">
            <span className="icon-pop grid size-10 place-items-center rounded-xl bg-white text-red-600 shadow-[var(--shadow-card)] group-hover:scale-110"><LogOut className="flip-ltr size-5" /></span>
            <span className="text-[15px] font-semibold text-red-700">{tr('تسجيل الخروج')}</span>
          </button>
        </div>
      </Sheet>
      {data && (
        <Sheet open={sheet === 'notice'} onClose={() => setSheet(null)} title={tr('شو بينسجّل عني؟')}>
          <Notice me={data} />
        </Sheet>
      )}
    </div>
  );

  if (me.isLoading) return <Loading />;
  if (me.error || !data) {
    return shell(
      <div className="pt-10 text-center">
        <CircleAlert className="mx-auto mb-3 size-12 text-amber-500" />
        <ErrorBox error={me.error} />
        <Button variant="secondary" className="mt-5" onClick={() => me.refetch()}>{tr('جرّب مرة تانية')}</Button>
      </div>,
      false,
    );
  }

  // Before the first shift: what is recorded, said plainly
  if (data.needsNotice) {
    return shell(
      <div className="animate-fade-up">
        <h1 className="text-2xl font-extrabold text-gray-900">{tr('أهلاً {0}', [data.name.split(' ')[0]])}</h1>
        <p className="mb-4 mt-1 text-[15px] leading-relaxed text-gray-600">{tr('قبل ما تبلّش: هيك بيشتغل تسجيل الدوام عند {0}.', [data.company])}</p>
        <Notice me={data} onAck={ack} busy={ackBusy} />
      </div>,
      false,
    );
  }

  const busyLabel = phase === 'locating' ? tr('عم نحدّد موقعك…') : phase === 'sending' ? tr('عم نسجّل…') : '';
  const elapsed = open ? Math.max(0, Math.round((now - Date.parse(open.started_at)) / 60_000)) : 0;
  const presence = watch?.presence ?? (open?.inside === 1 ? 'inside' : open?.inside === 0 ? 'outside' : 'unknown');
  const noteBox = note && (
    <div role="status" className={cx('mb-4 flex items-start gap-2.5 rounded-2xl p-3.5 text-sm font-medium leading-relaxed animate-fade-up',
      note.tone === 'ok' ? 'bg-emerald-50 text-emerald-800' : note.tone === 'warn' ? 'bg-amber-50 text-amber-900' : 'bg-red-50 text-red-700')}>
      {note.tone === 'ok' ? <CircleCheck className="mt-0.5 size-5 shrink-0" /> : <AlertTriangle className="mt-0.5 size-5 shrink-0" />}
      <span>{note.text}</span>
    </div>
  );
  const settingsHelp = geoProblem === 'denied' && isNative() && (
    <Button variant="secondary" size="sm" className="mb-4" onClick={openLocationSettings} icon={<Settings2 className="size-4" />}>{tr('افتح إعدادات التلفون')}</Button>
  );

  const today = open ? (
    <div className="animate-fade-up">
      {noteBox}
      {settingsHelp}
      <Card className="overflow-hidden p-0">
        <div className="bg-gradient-to-b from-emerald-50 to-white px-5 pb-5 pt-6 text-center">
          <div className="inline-flex items-center gap-1.5 rounded-full bg-emerald-600 px-3 py-1 text-xs font-bold text-white">
            <span className="relative flex size-2"><span className="absolute inline-flex size-full animate-ping rounded-full bg-white/80" /><span className="relative inline-flex size-2 rounded-full bg-white" /></span>
            {tr('الدوام شغّال')}
          </div>
          <div className="mt-3 text-5xl font-extrabold tracking-tight text-gray-900">{hm(elapsed)}</div>
          <div className="mt-1 text-sm text-gray-500">{tr('من الساعة {0}', [clock(open.start_local)])}</div>
        </div>
        <div className="space-y-2.5 px-5 pb-5">
          <div className="flex items-start gap-2.5">
            <MapPin className="mt-0.5 size-5 shrink-0 text-brand-600" />
            <div className="min-w-0">
              <div className="truncate text-[15px] font-bold text-gray-900">{open.site?.name || tr('بدون موقع')}</div>
              {open.site?.address && <div className="truncate text-sm text-gray-500">{open.site.address}</div>}
            </div>
          </div>
          {watchOn && (
            <div className={cx('flex items-center gap-2 rounded-xl px-3 py-2 text-sm font-semibold',
              watch?.problem ? 'bg-amber-50 text-amber-800' : presence === 'inside' ? 'bg-emerald-50 text-emerald-800' : presence === 'outside' ? 'bg-amber-50 text-amber-800' : 'bg-gray-100 text-gray-600')}>
              {watch?.problem ? <AlertTriangle className="size-4.5 shrink-0" /> : presence === 'inside' ? <CircleCheck className="size-4.5 shrink-0" /> : presence === 'outside' ? <CircleAlert className="size-4.5 shrink-0" /> : <CircleDashed className="size-4.5 shrink-0" />}
              <span>{watch?.problem ? problemText(watch.problem) : presence === 'inside' ? tr('أنت بموقع الشغل') : presence === 'outside' ? tr('أنت برّا موقع الشغل') : tr('عم نتأكد من الموقع…')}</span>
            </div>
          )}
          {watchOn && watch?.problem === 'denied' && isNative() && <Button variant="secondary" size="sm" onClick={openLocationSettings} icon={<Settings2 className="size-4" />}>{tr('افتح إعدادات التلفون')}</Button>}
        </div>
      </Card>

      <div className="mt-8 flex flex-col items-center">
        <button type="button" onClick={finish} disabled={!!phase}
          className="group relative grid size-44 place-items-center rounded-full bg-gradient-to-b from-red-500 to-red-600 text-white shadow-[0_18px_40px_-12px_rgb(220_38_38/0.7)] transition active:scale-95 disabled:opacity-70">
          <span className="flex flex-col items-center gap-1.5">
            {phase ? <Loader2 className="size-10 animate-spin" /> : <Square className="icon-pop size-10 fill-current group-hover:scale-110" />}
            <span className={cx('max-w-36 text-center font-extrabold leading-tight', bigText(tr('خلّصت')))}>{tr('خلّصت')}</span>
          </span>
        </button>
        <div className="mt-3 h-5 text-sm font-medium text-gray-500">{busyLabel}</div>
      </div>

      {watchOn && (
        <div className="mt-4 flex items-start gap-2.5 rounded-2xl bg-white p-3.5 text-sm leading-relaxed text-gray-600 shadow-[var(--shadow-card)]">
          {backgroundPossible() ? <ShieldCheck className="mt-0.5 size-5 shrink-0 text-brand-600" /> : <Smartphone className="mt-0.5 size-5 shrink-0 text-amber-600" />}
          <span>{backgroundPossible()
            ? tr('خلال الدوام التطبيق بيتأكد بس إذا أنت بموقع الشغل. ما بيسجّل وين بتروح، وبيوقف لما تكبس «خلّصت».')
            : tr('من المتصفح التأكد من الموقع بيشتغل بس والصفحة مفتوحة والشاشة شغّالة. الباقي بيظهر عند صاحب الشغل «بلا إشارة». التطبيق على التلفون بيشتغل والشاشة مطفية.')}</span>
        </div>
      )}
    </div>
  ) : (
    <div className="animate-fade-up">
      {noteBox}
      {settingsHelp}
      <h1 className="text-xl font-extrabold text-gray-900">{dayLabel(data.today, true)}</h1>
      <p className="mb-3 mt-0.5 text-sm text-gray-500">{data.jobs.length ? tr('شغلك اليوم') : tr('ما في شغل مخطّط إلك اليوم.')}</p>

      <div className="space-y-2">
        {data.jobs.map((j) => {
          const active = chosen?.id === j.site.id;
          return (
            <button key={j.assignment_id} type="button" onClick={() => { setSiteId(j.site.id); setNote(null); }}
              className={cx('card card-hover group flex w-full items-center gap-3 p-3.5 text-start', active && 'outline-2 -outline-offset-2 outline-brand-500')}>
              <span className={cx('icon-pop grid size-11 shrink-0 place-items-center rounded-2xl group-hover:scale-110', j.done ? 'bg-emerald-50 text-emerald-600' : 'bg-brand-50 text-brand-600')}>
                {j.done ? <Check className="size-5" /> : <Building2 className="size-5" />}
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[15px] font-bold text-gray-900">{j.site.name}</span>
                <span className="block truncate text-sm text-gray-500">{span(j.start_time, j.end_time)}{j.site.address ? ` · ${j.site.address}` : ''}</span>
                {j.note && <span className="mt-0.5 block truncate text-xs text-gray-400">{j.note}</span>}
              </span>
              {j.done && <span className="shrink-0 rounded-full bg-emerald-50 px-2 py-0.5 text-xs font-bold text-emerald-700">{tr('خلص')}</span>}
            </button>
          );
        })}
      </div>

      {chosen && !data.jobs.some((j) => j.site.id === chosen.id) && (
        <Card className="mt-2 flex items-center gap-3 p-3.5 outline-2 -outline-offset-2 outline-brand-500">
          <span className="grid size-11 shrink-0 place-items-center rounded-2xl bg-brand-50 text-brand-600"><MapPin className="size-5" /></span>
          <span className="min-w-0 flex-1">
            <span className="block truncate text-[15px] font-bold text-gray-900">{chosen.name}</span>
            {chosen.address && <span className="block truncate text-sm text-gray-500">{chosen.address}</span>}
          </span>
          {scanned?.site.id === chosen.id && <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 text-xs font-bold text-emerald-700"><QrCode className="size-3.5" /> {tr('بالرمز')}</span>}
        </Card>
      )}

      {/* (one below the other: in some languages these words are long) */}
      <div className="mt-3 grid gap-2">
        <Button variant="secondary" block onClick={() => setScanner(true)} icon={<QrCode className="size-4.5" />}>{tr('امسح رمز الموقع')}</Button>
        {sites.length > 1 && <Button variant="secondary" block onClick={() => setSheet('sites')} icon={<MapPin className="size-4.5" />}>{tr('موقع تاني')}</Button>}
      </div>

      <div className="mt-8 flex flex-col items-center">
        <button type="button" onClick={begin} disabled={!chosen || !!phase}
          className="group relative grid size-44 place-items-center rounded-full bg-gradient-to-b from-emerald-500 to-emerald-600 text-white shadow-[0_18px_40px_-12px_rgb(5_150_105/0.75)] transition active:scale-95 disabled:from-gray-300 disabled:to-gray-300 disabled:shadow-none">
          {chosen && !phase && <span className="absolute inset-0 animate-ping rounded-full bg-emerald-400/30 [animation-duration:2.4s]" />}
          <span className="relative flex flex-col items-center gap-1.5">
            {phase ? <Loader2 className="size-10 animate-spin" /> : <Play className="icon-pop size-10 fill-current group-hover:scale-110" />}
            <span className={cx('max-w-36 text-center font-extrabold leading-tight', bigText(tr('بلّشت')))}>{tr('بلّشت')}</span>
          </span>
        </button>
        <div className="mt-3 min-h-5 text-center text-sm font-medium text-gray-500">{busyLabel || (!chosen ? tr('اختار موقع الشغل، أو امسح الرمز المعلّق فيه.') : '')}</div>
      </div>

      <Sheet open={sheet === 'sites'} onClose={() => setSheet(null)} title={tr('موقع الشغل')}>
        <div className="space-y-2">
          {sites.map((s) => (
            <button key={s.id} type="button" onClick={() => { setSiteId(s.id); setSheet(null); setNote(null); }}
              className={cx('group flex w-full items-center gap-3 rounded-2xl border p-3.5 text-start transition active:scale-[0.98]', chosen?.id === s.id ? 'border-brand-500 bg-brand-50' : 'border-gray-200 bg-white')}>
              <span className="icon-pop grid size-10 shrink-0 place-items-center rounded-xl bg-white text-brand-600 shadow-[var(--shadow-card)] group-hover:scale-110"><MapPin className="size-5" /></span>
              <span className="min-w-0">
                <span className="block truncate text-[15px] font-bold text-gray-900">{s.name}</span>
                {s.address && <span className="block truncate text-sm text-gray-500">{s.address}</span>}
              </span>
            </button>
          ))}
        </div>
      </Sheet>
      {scanner && <QrScanner onClose={() => setScanner(false)} onCode={(token) => { setScanner(false); void applyToken(token); }} />}
    </div>
  );

  return shell(tab === 'today' ? today : tab === 'trips' && hasTrips ? <WorkerTrips /> : <MyHours />);
}
