import React, { useEffect, useRef, useState } from 'react';
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { Landmark, Car, CalendarDays, FileText, Plus, Users, Settings as SettingsIcon, Camera, Paperclip, PenLine, Receipt, FileSignature, LogOut, BarChart3, Mail, Menu, HandCoins, Bell, ScanSearch, Shield, Sparkles, AlertTriangle, Calculator, FileCode2, ScrollText, Wallet, Users2, Briefcase, ChevronDown, Eye, Timer, Lock } from 'lucide-react';
import { cx, Sheet, releaseIdleScrollLock } from './ui';
import { BrandLogo } from './Brand';
import AlarmOverlay from './AlarmOverlay';
import { captureStore } from '../lib/captureStore';
import { currentYm, defaultDateFor, setCurrency, setTimeZone, todayIso } from '../lib/format';
import { api } from '../lib/api';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { tr } from '../lib/i18n';
import type { AuthState, Feature, Permission, Settings } from '../lib/types';
import { can as canDo, has as inPackage, isOwner } from '../lib/perm';
import { Link } from 'react-router-dom';
import { Button, useAsync } from './ui';
import { canPurchase } from '../lib/native';
import { logout as signOut } from '../lib/session';
import { useCamera } from '../lib/camera';
import { useUpcoming } from '../pages/Reminders';

// `area`: a team member sees the page only when the owner opened that area for them.
// `feature`: the page belongs to a package; a company without it does not see it (the owner sees it with a lock, on
// the website only — the phone apps never point at buying).
const NAV: { to: string; label: string; icon: React.ComponentType<{ className?: string }>; area?: Permission; feature?: Feature }[] = [
  { to: '/month', label: tr('الشهر'), icon: CalendarDays },
  { to: '/reminders', label: tr('التذكيرات'), icon: Bell, area: 'reminders' },
  { to: '/documents', label: tr('المستندات'), icon: ScanSearch, area: 'documents', feature: 'documents' },
  { to: '/invoices', label: tr('الفواتير'), icon: FileText, area: 'invoices' },
  { to: '/reports', label: tr('التقارير'), icon: BarChart3, area: 'finance' },
  { to: '/mail', label: tr('الإيميل'), icon: Mail, area: 'mail', feature: 'mail' },
  { to: '/clients', label: tr('العملاء'), icon: Users, area: 'clients' },
  { to: '/cashbook', label: tr('الصندوق'), icon: Wallet, area: 'cashbook', feature: 'cashbook' },
  { to: '/time', label: tr('الدوام'), icon: Timer, area: 'time', feature: 'time' },
  { to: '/trips', label: tr('دفتر السواقة'), icon: Car, area: 'trips', feature: 'trips' },
  { to: '/employees', label: tr('الموظفين'), icon: Users2, area: 'employees', feature: 'employees' },
  { to: '/settings', label: tr('الإعدادات'), icon: SettingsIcon },
];
// Phone: three places + the big plus + "More"; these three when the person may use them, otherwise the next ones
const MOBILE_FIRST = ['/month', '/reminders', '/invoices', '/documents', '/clients', '/mail', '/reports', '/cashbook', '/time', '/trips', '/employees', '/settings'];

export function useMailUnread() {
  const q = useQuery<{ count: number | null }>({ queryKey: ['mail-unread'], queryFn: () => api('/mail/unread'), refetchInterval: 60_000, staleTime: 30_000, retry: false });
  return q.data?.count ?? null;
}

function Badge({ n, className }: { n: number | null; className?: string }) {
  if (!n) return null;
  return <span className={cx('num inline-flex min-w-5 items-center justify-center rounded-full bg-rose-500 px-1.5 text-[11px] font-bold leading-5 text-white', className)}>{n > 99 ? '99+' : n}</span>;
}

export function Logo({ className }: { className?: string }) {
  return <BrandLogo className={cx('w-[190px]', className)} />;
}

export function useCapture() {
  const nav = useNavigate();
  const loc = useLocation();
  const viewedYm = () => {
    const m = /^\/month\/(\d{4}-\d{2})/.exec(loc.pathname);
    return m ? m[1] : captureStore.ym() || currentYm();
  };
  return {
    openWithFiles(files: File[], params: Record<string, string> = {}, opts: { scan?: boolean } = {}) {
      captureStore.set(files, opts);
      const ym = viewedYm();
      // a new form every time (also when the form is open already): the state marks the visit as new
      nav(`/entry/new?${new URLSearchParams({ date: defaultDateFor(ym), ...params })}`, { state: { capture: Date.now() } });
    },
    viewedYm,
  };
}

export default function Layout() {
  const [sheet, setSheet] = useState(false);
  const [more, setMore] = useState(false);
  const unread = useMailUnread();
  const loc = useLocation();
  const nav = useNavigate();
  const qc = useQueryClient();
  const camRef = useRef<HTMLInputElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const capture = useCapture();
  const camera = useCamera();
  const auth = useQuery<AuthState>({ queryKey: ['auth'], queryFn: () => api('/auth/state'), staleTime: 60_000 });
  // the company's currency for every amount on screen (set before the pages below draw their numbers)
  const canRead = !!auth.data?.user && auth.data?.tenant?.access !== 'locked';
  const settings = useQuery<Settings>({ queryKey: ['settings'], queryFn: () => api('/settings'), enabled: canRead, staleTime: 60_000 });
  setCurrency(settings.data?.meta?.currency);
  setTimeZone(settings.data?.meta?.timezone);
  const isAdmin = !!auth.data?.user?.isAdmin;
  const me = auth.data?.user;
  const may = (a?: Permission) => !a || canDo(me, a);
  const tenant = auth.data?.tenant;
  const inPlan = (f?: Feature) => !f || inPackage(tenant, f);
  const showLocked = isOwner(me) && canPurchase();
  const nav2 = NAV.filter((n) => may(n.area) && (inPlan(n.feature) || showLocked));
  const navItems = isAdmin ? [...nav2, { to: '/admin', label: tr('الإدارة'), icon: Shield }] : nav2;
  const bottom = MOBILE_FIRST.map((to) => nav2.find((n) => n.to === to)).filter((n): n is (typeof NAV)[number] => !!n && inPlan(n.feature)).slice(0, 3);
  const moreItems = navItems.filter((n) => !bottom.includes(n));
  const third = bottom[2] || null;
  const inMore = moreItems.some((n) => loc.pathname.startsWith(n.to));
  const upcoming = useUpcoming(90);
  const dueNow = (upcoming.data || []).filter((i) => i.overdue || i.at.slice(0, 10) === todayIso()).length;

  // Always land at the top of a new page, and never on a frozen one
  useEffect(() => {
    releaseIdleScrollLock();
    window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior });
  }, [loc.pathname]);

  const onPick = (scan: boolean) => (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || []);
    e.target.value = '';
    setSheet(false);
    if (files.length) capture.openWithFiles(files, {}, { scan });
  };

  const go = (to: string) => {
    setSheet(false);
    setMore(false);
    nav(to);
  };

  const logout = () => signOut(qc);

  const takePhoto = () => {
    setSheet(false);
    camera.open({
      onFile: (f, cropped) => capture.openWithFiles([f], {}, { scan: !cropped }),
      fallback: () => camRef.current?.click(),
    });
  };

  const allActions: { label: string; sub: string; icon: React.ComponentType<{ className?: string }>; color: string; onClick?: () => void; htmlFor?: string; area?: Permission; feature?: Feature }[] = [
    { label: tr('صوّر إيصال'), sub: tr('بالكاميرا فوراً'), icon: Camera, color: 'bg-brand-600 text-white', onClick: takePhoto, area: 'receipts' },
    ...(settings.data?.register?.enabled ? [{ label: tr('إقفال الكاسة'), sub: tr('مبيعات اليوم'), icon: Calculator, color: 'bg-fuchsia-100 text-fuchsia-700', area: 'income' as Permission, onClick: () => go(`/entry/new?folder=register&date=${defaultDateFor(capture.viewedYm())}`) }] : []),
    { label: tr('ارفع ملف'), sub: tr('صورة أو PDF'), icon: Paperclip, color: 'bg-sky-100 text-sky-700', htmlFor: 'gt-file', area: 'receipts' },
    { label: tr('فاتورة إلكترونية'), sub: tr('من مورّد: XML أو PDF'), icon: FileCode2, color: 'bg-indigo-100 text-indigo-700', htmlFor: 'gt-einvoice', area: 'receipts' },
    { label: tr('كشف البنك'), sub: tr('ملف CSV أو CAMT من البنك'), icon: Landmark, color: 'bg-slate-100 text-slate-700', area: 'finance', feature: 'bank', onClick: () => go(`/bank?month=${capture.viewedYm()}`) },
    { label: tr('مصروف بدون ملف'), sub: tr('إدخال يدوي'), icon: PenLine, color: 'bg-amber-100 text-amber-700', area: 'receipts', onClick: () => go(`/entry/new?date=${defaultDateFor(capture.viewedYm())}`) },
    { label: tr('فاتورة جديدة'), sub: tr('لعميل'), icon: Receipt, color: 'bg-emerald-100 text-emerald-700', area: 'invoices', onClick: () => go('/invoices/new') },
    { label: tr('عرض سعر'), sub: 'Angebot', icon: FileSignature, color: 'bg-violet-100 text-violet-700', area: 'invoices', onClick: () => go('/invoices/new?kind=quote') },
    { label: tr('كاش دخل أو طلع'), sub: tr('دفتر الصندوق'), icon: Wallet, color: 'bg-emerald-100 text-emerald-700', area: 'cashbook', feature: 'cashbook', onClick: () => go('/cashbook') },
    { label: tr('قرض أو تمويل'), sub: tr('مو دخل ولا مصروف'), icon: HandCoins, color: 'bg-teal-100 text-teal-700', area: 'finance', onClick: () => go(`/entry/new?folder=loan&date=${defaultDateFor(capture.viewedYm())}`) },
    { label: tr('تذكير أو موعد'), sub: tr('التلفون بيرن بوقتو'), icon: Bell, color: 'bg-rose-100 text-rose-700', area: 'reminders', onClick: () => go('/reminders?new=1') },
    { label: tr('عقد أو رسالة'), sub: tr('الذكاء الاصطناعي بيقراه'), icon: ScanSearch, color: 'bg-brand-100 text-brand-700', area: 'documents', feature: 'documents', onClick: () => go('/documents') },
  ];
  const actions = me?.readOnly ? [] : allActions.filter((a) => may(a.area) && inPlan(a.feature));

  // An e-invoice of a supplier (XRechnung XML or a ZUGFeRD PDF): the server reads supplier, number, amounts and VAT from
  // the file itself and files it as a receipt; then the receipt opens to check it.
  const einvRef = useRef<HTMLInputElement>(null);
  const { run: runImport } = useAsync();
  const onEInvoice = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || []);
    e.target.value = '';
    setSheet(false);
    if (!files.length) return;
    runImport(async () => {
      const form = new FormData();
      for (const f of files) form.append('files', f, f.name);
      const r = await api<{ imported: { entry: { id: number; date: string } }[]; skipped: string[] }>('/einvoice/import', { form });
      qc.invalidateQueries();
      if (r.imported.length === 1) nav(`/entry/${r.imported[0].entry.id}`);
      else nav(`/month/${r.imported[0].entry.date.slice(0, 7)}/purchase`);
      if (r.skipped.length) throw new Error(tr('{0} ملف مو فاتورة إلكترونية وما انحفظ', [r.skipped.length]));
    }, files.length === 1 ? tr('انقرت الفاتورة الإلكترونية وانحفظت') : tr('انحفظت الفواتير الإلكترونية'));
  };

  return (
    <div className="min-h-dvh overflow-x-clip lg:flex">
      <input id="gt-cam" ref={camRef} type="file" accept="image/*" capture="environment" className="hidden" onChange={onPick(true)} />
      <input id="gt-file" ref={fileRef} type="file" accept="image/*,application/pdf" multiple className="hidden" onChange={onPick(false)} />
      <input id="gt-einvoice" ref={einvRef} type="file" accept=".xml,text/xml,application/xml,application/pdf" multiple className="hidden" onChange={onEInvoice} />

      {/* Desktop sidebar */}
      <aside className="sticky top-0 hidden h-dvh w-64 shrink-0 flex-col border-e border-gray-200/70 bg-white/70 px-4 py-6 backdrop-blur lg:flex">
        <NavLink to="/month" className="mb-7 px-2"><Logo /></NavLink>
        {me?.readOnly ? <CompanySwitch className="mb-6" /> : <button onClick={() => setSheet(true)} className="group mb-6 flex h-12 items-center justify-center gap-2 rounded-2xl bg-brand-600 font-bold text-white shadow-[0_8px_20px_-8px_rgb(0_99_241/0.7)] transition hover:bg-brand-700 active:scale-[0.97]">
          <Plus className="icon-pop size-5" /> {tr('إضافة')}
        </button>}
        <nav className="flex flex-col gap-1">
          {navItems.map((n) => (
            <NavLink key={n.to} to={n.to} className={({ isActive }) => cx('group flex items-center gap-3 rounded-xl px-3 py-2.5 font-semibold transition', isActive ? 'bg-brand-50 text-brand-700' : 'text-gray-600 hover:bg-gray-100')}>
              <n.icon className="icon-pop size-5" /> {n.label}
              {'feature' in n && !inPlan(n.feature) && <Lock className="ms-auto size-3.5 text-gray-300" aria-label={tr('مو ضمن الباقة')} />}
              {n.to === '/mail' && <Badge n={unread} className="ms-auto" />}
              {n.to === '/reminders' && <Badge n={dueNow} className="ms-auto" />}
            </NavLink>
          ))}
        </nav>
        <button onClick={logout} className="group mt-auto flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-semibold text-gray-500 hover:bg-gray-100">
          <LogOut className="icon-pop size-4.5" /> {tr('تسجيل خروج')}
        </button>
      </aside>

      <main className="mx-auto w-full max-w-5xl px-4 pt-[max(1rem,env(safe-area-inset-top))] pb-nav sm:px-6 lg:px-10 lg:pt-8">
        {/* phone: the NIVO SMART logo on top of the dashboard (the computer has it in the sidebar) */}
        {(loc.pathname === '/' || loc.pathname.startsWith('/month')) && (
          <NavLink to="/month" className="mb-3 flex justify-center lg:hidden" aria-label="NIVO SMART"><BrandLogo className="w-[136px]" /></NavLink>
        )}
        {me?.readOnly && <AccountantBanner />}
        <PlanBanner state={auth.data} />
        <AvvPrompt state={auth.data} onDone={() => auth.refetch()} />
        <Outlet />
      </main>

      {/* a reminder came due while the app is open: ring and show it */}
      <AlarmOverlay />

      {/* Mobile bottom nav */}
      <nav className="safe-bottom fixed inset-x-0 bottom-0 z-40 border-t border-gray-200/70 bg-white/90 backdrop-blur-lg lg:hidden">
        <div className="mx-auto grid max-w-lg grid-cols-5 items-end px-2 pt-1.5 pb-1">
          {bottom.slice(0, 2).map((n) => <NavItem key={n.to} {...n} badge={n.to === '/reminders' ? dueNow : null} />)}
          {bottom.length < 2 && <span />}
          <div className="flex justify-center">
            <button aria-label={tr('إضافة')} onClick={() => (me?.readOnly ? setMore(true) : setSheet(true))} className="group -mt-7 flex size-15 items-center justify-center rounded-full bg-brand-600 text-white shadow-[0_10px_24px_-8px_rgb(0_99_241/0.8)] ring-4 ring-white transition active:scale-90">
              {me?.readOnly ? <Eye className="icon-pop size-7" /> : <Plus className="icon-pop size-7" strokeWidth={2.5} />}
            </button>
          </div>
          {third ? <NavItem key={third.to} {...third} badge={third.to === '/reminders' ? dueNow : null} /> : <span />}
          <button type="button" onClick={() => setMore(true)}
            className={cx('group flex flex-col items-center gap-0.5 rounded-xl py-1.5 text-[11px] font-semibold transition', inMore ? 'text-brand-600' : 'text-gray-500')}>
            <span className={cx('flex h-7 w-12 items-center justify-center rounded-full transition', inMore && 'bg-brand-50')}><Menu className="icon-pop size-5.5" /></span>
            {tr('المزيد')}
          </button>
        </div>
      </nav>

      <Sheet open={more} onClose={() => setMore(false)} title={tr('المزيد')}>
        <div className="grid grid-cols-3 gap-2.5 pt-1">
          {moreItems.map((n) => (
            <button key={n.to} type="button" onClick={() => go(n.to)} className="group card card-hover relative flex flex-col items-center gap-2 p-4 text-center">
              <span className="icon-pop flex size-11 items-center justify-center rounded-2xl bg-brand-50 text-brand-700"><n.icon className="size-5.5" /></span>
              <span className="text-sm font-bold text-gray-900">{n.label}</span>
              {'feature' in n && !inPlan(n.feature) && <Lock className="absolute end-2.5 top-2.5 size-3.5 text-gray-300" aria-label={tr('مو ضمن الباقة')} />}
              {n.to === '/mail' && <Badge n={unread} className="absolute end-2 top-2" />}
            </button>
          ))}
        </div>
        <button type="button" onClick={logout} className="group mx-auto mt-4 flex items-center gap-2 rounded-xl px-4 py-2.5 font-semibold text-gray-500 hover:bg-gray-100">
          <LogOut className="icon-pop size-4.5" /> {tr('تسجيل خروج')}
        </button>
      </Sheet>

      <Sheet open={sheet} onClose={() => setSheet(false)} title={tr('شو بدك تضيف؟')}>
        <div className="grid grid-cols-2 gap-2.5 pt-1">
          {actions.map((a, i) => {
            const inner = (
              <>
                <span className={cx('icon-pop flex size-11 items-center justify-center rounded-2xl', a.color)}><a.icon className="size-5.5" /></span>
                <span className="mt-2 block font-bold text-gray-900">{a.label}</span>
                <span className="block text-xs text-gray-500">{a.sub}</span>
              </>
            );
            const cls = cx('group card card-hover block cursor-pointer p-4 text-start', i === 0 && 'col-span-2 flex items-center gap-3 !bg-brand-50/60');
            const first = i === 0 ? (
              <>
                <span className={cx('icon-pop flex size-12 shrink-0 items-center justify-center rounded-2xl', a.color)}><a.icon className="size-6" /></span>
                <span><span className="block text-[17px] font-bold text-gray-900">{a.label}</span><span className="block text-xs text-gray-500">{a.sub} {tr('— بينحط بشهرو ومجلدو')}</span></span>
              </>
            ) : inner;
            return a.htmlFor ? (
              <label key={a.label} htmlFor={a.htmlFor} className={cls}>{first}</label>
            ) : (
              <button key={a.label} type="button" onClick={a.onClick} className={cls}>{first}</button>
            );
          })}
        </div>
      </Sheet>
    </div>
  );
}

/** The accountant: whose books are open, and the other client companies one tap away. */
function CompanySwitch({ className }: { className?: string }) {
  const auth = useQuery<AuthState>({ queryKey: ['auth'], queryFn: () => api('/auth/state'), staleTime: 60_000 });
  const qc = useQueryClient();
  const nav = useNavigate();
  const { run } = useAsync();
  const u = auth.data?.user;
  const list = u?.companies || [];
  const pick = (id: number) => run(async () => {
    await api('/auth/switch-company', { body: { tenantId: id } });
    qc.clear();
    nav('/month', { replace: true });
    await qc.invalidateQueries();
  });
  return (
    <label className={cx('relative flex items-center gap-2 rounded-2xl bg-teal-50 px-3 py-2.5 text-teal-900 ring-1 ring-teal-100', className)}>
      <Briefcase className="icon-pop size-4.5 shrink-0" />
      <select className="min-w-0 flex-1 appearance-none bg-transparent pe-5 text-sm font-bold outline-none" value={u?.companyId ?? ''} onChange={(e) => pick(Number(e.target.value))} disabled={list.length < 2}>
        {list.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
      </select>
      {list.length > 1 && <ChevronDown className="pointer-events-none absolute end-3 size-4" />}
    </label>
  );
}

function AccountantBanner() {
  return (
    <div className="mb-4 space-y-2 lg:space-y-0">
      <div className="flex items-center gap-2.5 rounded-2xl bg-teal-50 px-4 py-3 text-sm text-teal-900 ring-1 ring-teal-100">
        <Eye className="size-4.5 shrink-0" />
        <span className="min-w-0 flex-1 font-semibold">{tr('دخول المحاسب: بتشوف وبتنزّل كل شي، بدون تعديل')}</span>
      </div>
      <CompanySwitch className="lg:hidden" />
    </div>
  );
}

function NavItem({ to, label, icon: Icon, badge }: { to: string; label: string; icon: React.ComponentType<{ className?: string }>; badge?: number | null }) {
  return (
    <NavLink to={to} className={({ isActive }) => cx('group flex flex-col items-center gap-0.5 rounded-xl py-1.5 text-[11px] font-semibold transition', isActive ? 'text-brand-600' : 'text-gray-500')}>
      {({ isActive }) => (
        <>
          <span className={cx('relative flex h-7 w-12 items-center justify-center rounded-full transition', isActive && 'bg-brand-50')}>
            <Icon className="icon-pop size-5.5" />
            {badge ? <Badge n={badge} className="absolute -top-1.5 end-0.5" /> : null}
          </span>
          {label}
        </>
      )}
    </NavLink>
  );
}

/** The owner of a company that signed up before the data-processing agreement existed (or before its current version): one tap to accept it. */
function AvvPrompt({ state, onDone }: { state?: AuthState; onDone: () => void }) {
  const { run, busy } = useAsync();
  if (!state?.user || !state.tenant || !isOwner(state.user) || state.tenant.avvAccepted !== false) return null;
  const accept = () => run(async () => { await api('/auth/accept-avv', { body: { accept: true } }); onDone(); }, tr('تمام، انحفظت موافقتك'));
  return (
    <div className="mb-4 flex flex-wrap items-center gap-3 rounded-2xl bg-white px-4 py-3 shadow-[0_8px_24px_-14px_rgb(17_24_39/0.35)] ring-1 ring-gray-200">
      <span className="flex size-10 shrink-0 items-center justify-center rounded-2xl bg-brand-50 text-brand-600"><ScrollText className="size-5" /></span>
      <span className="min-w-0 flex-1 text-sm">
        <span className="block font-bold text-gray-900">{tr('اتفاقية معالجة البيانات')}</span>
        <span className="block text-gray-500">{tr('القانون الأوروبي بيطلبها لأنك بتحفظ بيانات عملائك عنا.')} <Link to="/legal/avv" className="font-semibold text-brand-600 underline">{tr('اقراها')}</Link></span>
      </span>
      <Button size="sm" loading={busy} onClick={accept}>{tr('موافق')}</Button>
    </div>
  );
}

/** Trial days left / failed payment — on the website only (the phone apps never talk about buying). */
function PlanBanner({ state }: { state?: AuthState }) {
  const t = state?.tenant;
  if (!t || !canPurchase() || !isOwner(state?.user)) return null;
  if (t.access === 'grace') {
    return (
      <NavLink to="/billing" className="mb-4 flex items-center gap-2.5 rounded-2xl bg-red-50 px-4 py-3 text-sm font-semibold text-red-800 ring-1 ring-red-200">
        <AlertTriangle className="size-4.5 shrink-0" /> {tr('الدفع الأخير ما زبط. حدّث طريقة الدفع لحتى ما يتوقف الحساب.')}
      </NavLink>
    );
  }
  if (t.access !== 'trial' || t.subStatus === 'trialing') return null;
  return (
    <NavLink to="/billing" className="mb-4 flex items-center gap-2.5 rounded-2xl bg-brand-50 px-4 py-3 text-sm ring-1 ring-brand-100">
      <Sparkles className="size-4.5 shrink-0 text-brand-600" />
      <span className="min-w-0 flex-1 font-semibold text-brand-900">{tr('باقي {0} يوم من التجربة المجانية', [t.trialDaysLeft])}</span>
      <span className="shrink-0 font-bold text-brand-700">{tr('فعّل الاشتراك')}</span>
    </NavLink>
  );
}
