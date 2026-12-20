import React, { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useMe } from '../lib/perm';
import { ChevronRight, ChevronLeft, Receipt, ShoppingBag, Repeat, Wallet, Landmark, CheckCircle2, Circle, Download, Share2, AlertTriangle, PackageCheck, Upload, CalendarCheck2, FileText, TrendingUp, TrendingDown, HandCoins, Images, BarChart3, StickyNote, Check, Calculator, Percent, FileSpreadsheet } from 'lucide-react';
import { api, apiBlob, downloadFrom, shareBlob } from '../lib/api';
import type { MonthData, Settings, Folder } from '../lib/types';
import { fmtEur, shiftYm, ymLabel, currentYm, fmtDate, clientName, defaultDateFor, todayIso } from '../lib/format';
import { captureStore } from '../lib/captureStore';
import { Button, Card, Loading, ErrorBox, Money, Section, Sheet, cx, useAsync, useUi, Badge, Segmented } from '../components/ui';
import { tr } from '../lib/i18n';
import { useUpcoming, ItemRow } from './Reminders';
import { Bell } from 'lucide-react';

export default function MonthPage() {
  const me = useMe();
  const { ym = currentYm() } = useParams();
  const nav = useNavigate();
  const qc = useQueryClient();
  const { data, isLoading, error } = useQuery<MonthData>({ queryKey: ['month', ym], queryFn: () => api(`/months/${ym}`) });
  const settings = useQuery<Settings>({ queryKey: ['settings'], queryFn: () => api('/settings'), staleTime: 60_000 });
  const german = settings.data?.meta?.country === 'DE';
  const [exportOpen, setExportOpen] = useState(false);
  const { run, busy } = useAsync();
  const docs = useAsync();
  const docsBusy = docs.busy;
  const downloadDocs = () => docs.run(() => downloadFrom(`/months/${ym}/documents`, `NIVO_Belege_${ym}.zip`), tr('تم تحميل مستندات الشهر'));

  useEffect(() => { captureStore.setYm(ym); }, [ym]);

  const [y, m] = ym.split('-');
  const isCurrent = ym === currentYm();

  const header = (
    <div className="mb-5 flex items-center justify-between gap-2">
      <button aria-label={tr('الشهر السابق')} onClick={() => nav(`/month/${shiftYm(ym, -1)}`)} className="group flex size-11 items-center justify-center rounded-2xl bg-white text-gray-700 shadow-[var(--shadow-card)] transition active:scale-90">
        <ChevronRight className="flip-ltr icon-pop size-5.5" />
      </button>
      <div className="text-center">
        <div className="text-[22px] font-bold leading-tight text-gray-900">{ymLabel(ym)}</div>
        <div className="text-xs font-semibold text-gray-500">
          {tr('شهر')} <span className="num">{Number(m)}</span> · <span className="num">{y}</span>
          {!isCurrent && (
            <button onClick={() => nav(`/month/${currentYm()}`)} className="ms-2 text-brand-600 underline-offset-2 hover:underline">{tr('رجوع للشهر الحالي')}</button>
          )}
        </div>
      </div>
      <button aria-label={tr('الشهر الجاي')} onClick={() => nav(`/month/${shiftYm(ym, 1)}`)} className="group flex size-11 items-center justify-center rounded-2xl bg-white text-gray-700 shadow-[var(--shadow-card)] transition active:scale-90">
        <ChevronLeft className="flip-ltr icon-pop size-5.5" />
      </button>
    </div>
  );

  const strip = <YearStrip ym={ym} />;
  if (isLoading) return <>{header}{strip}<Loading /></>;
  if (error || !data) return <>{header}{strip}<ErrorBox error={error} /></>;

  const t = data.totals;
  const c = data.checks;
  const reg = data.entries.register || [];
  const regInfo = (e: (typeof reg)[number]) => { try { return JSON.parse(e.register_json || '{}'); } catch { return {}; } };
  // the register was in use this month (switched on before its end, or closings recorded)
  const hasRegister = !!c.register?.active || reg.length > 0;
  const registerFiles = reg.filter((e) => regInfo(e).kind === 'file' && e.files.length).length;
  const subsDone = data.subscriptions.filter((s) => s.entry_id && s.has_file).length;
  const noReceipts = !!data.hidden?.folders.includes('purchase');
  const checklist = [
    { hide: noReceipts && !!data.hidden?.folders.includes('income'), ok: c.missingFiles === 0, label: c.missingFiles === 0 ? tr('كل المصاريف إلها إيصال') : tr('{0} مصروف بدون إيصال', [c.missingFiles]), to: firstMissing(data) },
    ...(data.subscriptions.length ? [{ hide: noReceipts, ok: c.missingSubs === 0, label: tr('إيصالات الاشتراكات {0}/{1}', [subsDone, data.subscriptions.length]), to: '#subs' }] : []),
    { hide: noReceipts, ok: c.bankStatement, label: c.bankStatement ? tr('كشف الحساب مرفوع') : tr('كشف حساب البنك لسا ما انرفع'), to: c.bank?.lines && me.has('bank') ? `/bank?month=${ym}` : c.bankStatement ? `/month/${ym}/bank` : `/month/${ym}/bank` },
    ...(c.bank?.missing && me.has('bank') ? [{ ok: false, label: tr('{0} مصروف بالبنك بدون إيصال', [c.bank.missing]), to: `/bank?month=${ym}` }] : []),
    { hide: !!data.hidden?.invoices, ok: c.drafts === 0, label: c.drafts === 0 ? tr('ما في فواتير مسودة') : tr('{0} فاتورة مسودة لسا ما صدرت', [c.drafts]), to: '/invoices?tab=draft' },
    // a shop with a register: the month's file from the register for the accountant
    ...(c.register?.enabled ? [{
      ok: c.register.missingDays.length === 0,
      label: c.register.missingDays.length === 0 ? tr('إقفال الكاسة مسجّل كل أيام الشغل') : tr('{0} يوم شغل بدون إقفال كاسة', [c.register.missingDays.length]),
      to: c.register.missingDays.length ? `/entry/new?folder=register&date=${c.register.missingDays[0]}` : `/month/${ym}/register`,
    }] : []),
    ...(hasRegister ? [{
      ok: registerFiles > 0,
      label: registerFiles > 0 ? tr('ملف الكاسة للشهر مرفوع') : tr('ملف الكاسة للشهر لسا ما انرفع'),
      to: registerFiles > 0 ? `/month/${ym}/register` : `/entry/new?folder=register&kind=file&date=${defaultDateFor(ym)}`,
    }] : []),
  ].filter((x) => !('hide' in x && x.hide));
  const done = checklist.filter((x) => x.ok).length;
  const pct = checklist.length ? Math.round((done / checklist.length) * 100) : 100;
  // a team member: what the owner did not open for them is not on the page at all
  const hid = data.hidden;
  const hiddenFolder = (k: string) => (k === 'invoices' ? !!hid?.invoices && !!hid?.folders.includes('income') : !!hid?.folders.includes(k as Folder));

  const sumOf = (list: { amount_cents: number }[]) => list.reduce((s, e) => s + e.amount_cents, 0);
  const folders = [
    { key: 'invoices', label: tr('فواتير العملاء'), icon: Receipt, color: 'from-emerald-500 to-emerald-600', count: data.invoices.length + data.entries.income.length, cents: data.invoices.reduce((s, i) => s + i.total_cents, 0) + sumOf(data.entries.income), warn: data.entries.income.filter((e) => !e.files.length).length },
    ...(hasRegister ? [{ key: 'register', label: tr('الكاسة'), icon: Calculator, color: 'from-fuchsia-500 to-pink-600', count: reg.length, cents: sumOf(reg),
      warn: reg.filter((e) => regInfo(e).kind !== 'file' && e.amount_cents > 0 && !e.files.length).length }] : []),
    { key: 'purchase', label: tr('المشتريات'), icon: ShoppingBag, color: 'from-amber-400 to-orange-500', count: data.entries.purchase.length, cents: sumOf(data.entries.purchase), warn: data.entries.purchase.filter((e) => !e.files.length).length },
    { key: 'subscription', label: tr('الاشتراكات'), icon: Repeat, color: 'from-violet-500 to-purple-600', count: data.entries.subscription.length, cents: sumOf(data.entries.subscription), warn: data.entries.subscription.filter((e) => !e.files.length).length },
    { key: 'other', label: tr('مصاريف تانية'), icon: Wallet, color: 'from-sky-500 to-blue-600', count: data.entries.other.length, cents: sumOf(data.entries.other), warn: data.entries.other.filter((e) => !e.files.length).length },
    { key: 'bank', label: tr('كشف البنك'), icon: Landmark, color: 'from-slate-500 to-slate-700', count: data.entries.bank.length, cents: null, warn: 0 },
    { key: 'loan', label: tr('القروض'), icon: HandCoins, color: 'from-teal-500 to-cyan-600', count: (data.entries.loan || []).length, cents: (data.entries.loan || []).length ? (data.entries.loan || []).reduce((s, e) => s + (e.loan_kind === 'repaid' ? -1 : 1) * e.amount_cents, 0) : null, warn: 0 },
  ];

  const shownFolders = folders.filter((f) => !hiddenFolder(f.key));
  const toggleDone = () => run(async () => {
    await api(`/months/${ym}/done`, { body: { done: !data.done_at } });
    qc.invalidateQueries({ queryKey: ['month', ym] });
    qc.invalidateQueries({ queryKey: ['overview'] });
  }, data.done_at ? tr('رجع الشهر مفتوح') : tr('تمام! الشهر مكتمل'));

  return (
    <div className="animate-fade-up">
      {header}
      {strip}
      {isCurrent && <UpcomingCard />}

      {/* Totals */}
      {!hid?.totals && <Card className="relative mb-4 overflow-hidden p-5">
        <div className="pointer-events-none absolute -top-16 -start-16 size-44 rounded-full bg-brand-100/60" />
        <div className="relative">
          <div className="flex items-center justify-between gap-2">
            <div className="text-sm font-semibold text-gray-500">{t.profit_cents < 0 ? tr('خسارة هالشهر') : tr('الصافي لهالشهر')}</div>
            <span className="flex flex-wrap justify-end gap-1.5">
              {german && me.has('vat') && <Link to={`/reports/vat?year=${y}&month=${Number(m)}`} className="group inline-flex items-center gap-1 rounded-full bg-emerald-50 px-3 py-1 text-xs font-bold text-emerald-700"><Percent className="icon-pop size-3.5" /> {tr('كشف الضريبة')}</Link>}
              <Link to={`/reports?year=${y}&month=${Number(m)}`} className="group inline-flex items-center gap-1 rounded-full bg-brand-50 px-3 py-1 text-xs font-bold text-brand-700"><BarChart3 className="icon-pop size-3.5" /> {tr('التقرير')}</Link>
            </span>
          </div>
          <Money cents={t.profit_cents} className={cx('mt-1 block text-[34px] font-bold leading-tight', t.profit_cents < 0 ? 'text-red-600' : 'text-gray-900')} />
          <div className="mt-4 grid grid-cols-2 gap-3">
            <div className="rounded-2xl bg-emerald-50 p-3">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-emerald-700"><TrendingUp className="size-4" /> {tr('الدخل')}</div>
              <Money cents={t.income_net_cents} className="mt-0.5 block text-lg font-bold text-emerald-800" />
            </div>
            <div className="rounded-2xl bg-rose-50 p-3">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-rose-700"><TrendingDown className="size-4" /> {tr('المصاريف')}</div>
              <Money cents={t.expenses_net_cents} className="mt-0.5 block text-lg font-bold text-rose-800" />
            </div>
          </div>
        </div>
      </Card>}

      {/* Readiness */}
      <Card className="mb-6 p-5">
        <div className="flex items-center gap-4">
          <ProgressRing pct={pct} done={!!data.done_at} />
          <div className="min-w-0 flex-1">
            <div className="font-bold text-gray-900">{data.done_at ? tr('الشهر مكتمل ✓') : pct === 100 ? tr('الشهر جاهز للمحاسب') : tr('جاهزية الشهر')}</div>
            <div className="text-sm text-gray-500">
              {data.exported_at ? tr('آخر تصدير: {0}', [fmtDate(data.exported_at)]) : tr('لما يكمل، صدّرو بكبسة وحدة')}
            </div>
          </div>
        </div>
        <ul className="mt-4 space-y-1">
          {checklist.map((x) => (
            <li key={x.label}>
              <Link to={x.to} onClick={(e) => { if (x.to.startsWith('#')) { e.preventDefault(); document.querySelector(x.to)?.scrollIntoView({ behavior: 'smooth' }); } }}
                className="group flex items-center gap-2.5 rounded-xl px-2 py-1.5 text-[14px] transition hover:bg-gray-50">
                {x.ok ? <CheckCircle2 className="icon-pop size-5 shrink-0 text-emerald-500" /> : <Circle className="icon-pop size-5 shrink-0 text-amber-500" />}
                <span className={x.ok ? 'text-gray-600' : 'font-semibold text-gray-900'}>{x.label}</span>
                {!x.ok && <ChevronLeft className="flip-ltr ms-auto size-4 text-gray-400" />}
              </Link>
            </li>
          ))}
        </ul>
        {/* phone: export on its own line, the other two side by side under it; wider screens: one line */}
        <div className="mt-4 grid grid-cols-2 gap-2 sm:flex">
          {!hid?.export && me.has('export') && <Button block icon={<PackageCheck className="size-5" />} onClick={() => setExportOpen(true)} className="col-span-2 sm:flex-1">{tr('تصدير للمحاسب')}</Button>}
          {!hid?.export && me.has('export') && <Button variant="secondary" loading={docsBusy} onClick={downloadDocs} icon={<Images className="size-5" />} className="min-w-0 sm:shrink-0" title={tr('كل صور وملفات الشهر بملف واحد')}>{tr('المستندات')}</Button>}
          <Button variant={data.done_at ? 'secondary' : 'soft'} loading={busy} onClick={toggleDone} icon={<CalendarCheck2 className="size-5" />} className="min-w-0 sm:shrink-0">
            {data.done_at ? tr('افتح') : tr('مكتمل')}
          </Button>
        </div>
      </Card>

      <MonthNote ym={ym} initial={data.note || ''} />

      {/* Folders */}
      <Section title={tr('مجلدات الشهر')}>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
          {shownFolders.map((f) => (
            <Link key={f.key} to={`/month/${ym}/${f.key}`} className="group card card-hover relative p-4">
              <div className={cx('icon-pop mb-3 flex size-11 items-center justify-center rounded-2xl bg-gradient-to-br text-white shadow-md', f.color)}>
                <f.icon className="size-5.5" />
              </div>
              <div className="font-bold text-gray-900">{f.label}</div>
              <div className="mt-0.5 flex items-center justify-between gap-1 text-sm text-gray-500">
                <span><span className="num">{f.count}</span> {f.count === 1 ? tr('ملف') : tr('ملفات')}</span>
                {f.cents !== null && <Money cents={f.cents} className="font-semibold text-gray-700" />}
              </div>
              {f.warn > 0 && (
                <span className="absolute top-3 end-3 flex size-6 items-center justify-center rounded-full bg-amber-400 text-xs font-bold text-white shadow" title={tr('بدون إيصال')}>
                  {f.warn}
                </span>
              )}
            </Link>
          ))}
        </div>
      </Section>

      {/* Subscriptions checklist */}
      {!hid?.folders.includes('subscription') && <Section title={tr('الاشتراكات الثابتة لهالشهر')} action={<Link to="/settings/subscriptions" className="text-sm font-semibold text-brand-600">{tr('إدارة')}</Link>}>
        <div id="subs" className="scroll-mt-4" />
        {data.subscriptions.length === 0 ? (
          <Card className="p-4 text-sm text-gray-600">
            {tr('عرّف اشتراكاتك الثابتة مرة وحدة (كلاود، برامج، إيجار، هاتف) والبرنامج بيذكّرك كل شهر بالإيصالات الناقصة.')}
            <Link to="/settings/subscriptions" className="mt-2 block font-semibold text-brand-600">{tr('+ أضف اشتراك')}</Link>
          </Card>
        ) : (
          <Card className="divide-y divide-gray-100">
            {data.subscriptions.map((s) => {
              const ok = s.entry_id && s.has_file;
              return (
                <div key={s.id} className="flex items-center gap-3 p-3.5">
                  {ok ? <CheckCircle2 className="size-5.5 shrink-0 text-emerald-500" /> : <Circle className="size-5.5 shrink-0 text-gray-300" />}
                  <div className="min-w-0 flex-1">
                    <div className="truncate font-semibold text-gray-900">{s.name}</div>
                    <div className="text-xs text-gray-500"><Money cents={s.amount_cents} /> {s.vendor && `· ${s.vendor}`}</div>
                  </div>
                  {ok ? (
                    <Link to={`/entry/${s.entry_id}`} className="text-sm font-semibold text-gray-500">{tr('عرض')}</Link>
                  ) : s.entry_id ? (
                    <Button size="sm" variant="soft" onClick={() => nav(`/entry/${s.entry_id}`)} icon={<Upload className="size-4" />}>{tr('إيصال')}</Button>
                  ) : (
                    <Button size="sm" variant="soft" icon={<Upload className="size-4" />} onClick={() => nav(`/entry/new?${new URLSearchParams({ folder: s.folder, sub: String(s.id), vendor: s.vendor || s.name, amount: String(s.amount_cents), method: s.payment_method, desc: s.name, date: defaultDateFor(ym) })}`)}>
                      {tr('ارفع')}
                    </Button>
                  )}
                </div>
              );
            })}
          </Card>
        )}
      </Section>}

      {/* Open loans */}
      {data.loans.filter((l) => l.remaining_cents > 0).length > 0 && (
        <Section title={tr('قروض مفتوحة')} action={<Link to={`/month/${ym}/loan`} className="text-sm font-semibold text-brand-600">{tr('الكل')}</Link>}>
          <Card className="divide-y divide-gray-100">
            {data.loans.filter((l) => l.remaining_cents > 0).map((l) => {
              const late = !!l.due_date && l.due_date < todayIso();
              return (
                <Link key={l.id} to={`/entry/${l.id}`} className="flex items-center gap-3 p-3.5 transition hover:bg-gray-50">
                  <div className={cx('flex size-10 shrink-0 items-center justify-center rounded-xl', late ? 'bg-red-50 text-red-600' : 'bg-teal-50 text-teal-700')}><HandCoins className="size-5" /></div>
                  <div className="min-w-0 flex-1">
                    <div className="truncate font-semibold text-gray-900">{l.lender || tr('قرض')}</div>
                    <div className="text-xs text-gray-500">{l.due_date ? <span className={late ? 'font-semibold text-red-600' : ''}>{tr('لازم يرجع لغاية {0}', [fmtDate(l.due_date)])}</span> : tr('بدون موعد رجوع')}</div>
                  </div>
                  <div className="text-end"><Money cents={l.remaining_cents} className="font-bold text-gray-900" /><div className="text-[11px] text-gray-400">{tr('باقي')}</div></div>
                </Link>
              );
            })}
          </Card>
        </Section>
      )}

      {/* Open invoices */}
      {data.openInvoices.length > 0 && (
        <Section title={tr('فواتير بانتظار الدفع')} action={<Link to="/invoices?tab=open" className="text-sm font-semibold text-brand-600">{tr('الكل')}</Link>}>
          <Card className="divide-y divide-gray-100">
            {data.openInvoices.slice(0, 6).map((i) => (
              <Link key={i.id} to={`/invoices/${i.id}`} className="flex items-center gap-3 p-3.5 transition hover:bg-gray-50">
                <div className={cx('flex size-10 shrink-0 items-center justify-center rounded-xl', i.overdue ? 'bg-amber-50 text-amber-600' : 'bg-sky-50 text-sky-600')}>
                  {i.overdue ? <AlertTriangle className="size-5" /> : <FileText className="size-5" />}
                </div>
                <div className="min-w-0 flex-1">
                  <div className="truncate font-semibold text-gray-900">{clientName(i.client)}</div>
                  <div className="text-xs text-gray-500"><span className="num">{i.number}</span> · {i.overdue ? <span className="font-semibold text-amber-700">{tr('متأخرة من')} {fmtDate(i.due_date)}</span> : tr('مستحقة {0}', [fmtDate(i.due_date)])}</div>
                </div>
                <Money cents={i.total_cents} className="font-bold text-gray-900" />
              </Link>
            ))}
          </Card>
        </Section>
      )}

      <ExportSheet open={exportOpen} onClose={() => setExportOpen(false)} data={data} german={german} />
    </div>
  );
}

function firstMissing(d: MonthData) {
  for (const f of ['purchase', 'subscription', 'other', 'income'] as const) {
    const e = d.entries[f].find((x) => !x.files.length);
    if (e) return `/entry/${e.id}`;
  }
  return `/month/${d.ym}/purchase`;
}

function ProgressRing({ pct, done }: { pct: number; done: boolean }) {
  const r = 26;
  const c = 2 * Math.PI * r;
  const color = done || pct === 100 ? '#10b981' : '#0063f1';
  return (
    <div className="relative size-16 shrink-0">
      <svg viewBox="0 0 64 64" className="size-16 -rotate-90">
        <circle cx="32" cy="32" r={r} fill="none" stroke="#eef2f7" strokeWidth="7" />
        <circle cx="32" cy="32" r={r} fill="none" stroke={color} strokeWidth="7" strokeLinecap="round" strokeDasharray={c} strokeDashoffset={c - (c * pct) / 100} style={{ transition: 'stroke-dashoffset 0.6s ease' }} />
      </svg>
      <span className="num absolute inset-0 flex items-center justify-center text-sm font-bold text-gray-800">{pct}%</span>
    </div>
  );
}

function ExportSheet({ open, onClose, data, german }: { open: boolean; onClose: () => void; data: MonthData; german: boolean }) {
  const { run, busy } = useAsync();
  const datev = useAsync();
  const downloadDatev = () => datev.run(() => downloadFrom(`/months/${data.ym}/datev`, `EXTF_Buchungsstapel_${data.ym}.csv`), tr('تم تحميل ملف الحجوزات'));
  const { toast } = useUi();
  const qc = useQueryClient();
  const warnings: string[] = [];
  if (data.checks.missingFiles) warnings.push(tr('{0} مصروف بدون إيصال', [data.checks.missingFiles]));
  if (data.checks.missingSubs) warnings.push(tr('{0} اشتراك بدون إيصال', [data.checks.missingSubs]));
  if (!data.checks.bankStatement) warnings.push(tr('كشف الحساب ناقص'));
  if (data.checks.drafts) warnings.push(tr('{0} فاتورة مسودة (ما رح تنضاف)', [data.checks.drafts]));
  const rc = data.checks.register;
  if (rc?.missingZ) warnings.push(tr('{0} إقفال كاسة بدون تقرير', [rc.missingZ]));
  if (rc?.enabled && rc.missingDays.length) warnings.push(tr('{0} يوم شغل بدون إقفال كاسة', [rc.missingDays.length]));
  if (rc?.active && !rc.file) warnings.push(tr('ملف الكاسة للشهر ناقص'));
  if (data.checks.loanContracts) warnings.push(tr('{0} قرض بدون عقد', [data.checks.loanContracts]));
  const fileCount = data.invoices.length + Object.values(data.entries).reduce((s, l) => s + l.reduce((a, e) => a + e.files.length, 0), 0);
  const notesCount = (data.note?.trim() ? 1 : 0) + data.invoices.filter((i) => i.internal_note?.trim()).length
    + Object.values(data.entries).reduce((s, l) => s + l.filter((e) => e.notes?.trim()).length, 0);

  // The package for the accountant: this month, the quarter it belongs to, or its whole year
  const [span, setSpan] = useState<'month' | 'quarter' | 'year'>('month');
  const year = data.ym.slice(0, 4);
  const quarter = Math.floor((Number(data.ym.slice(5)) - 1) / 3);
  const pad = (n: number) => String(n).padStart(2, '0');
  const period = span === 'quarter' ? { from: `${year}-${pad(quarter * 3 + 1)}`, to: `${year}-${pad(quarter * 3 + 3)}`, label: `${year}-Q${quarter + 1}` }
    : span === 'year' ? { from: `${year}-01`, to: `${year}-12`, label: year } : null;
  const url = period ? `/periods/export?from=${period.from}&to=${period.to}` : `/months/${data.ym}/export`;
  const zipName = `NIVO_Buchhaltung_${period ? period.label : data.ym}.zip`;

  const download = () => run(async () => {
    await downloadFrom(url, zipName);
    qc.invalidateQueries({ queryKey: ['month', data.ym] });
  }, period ? tr('تم تحميل الملف') : tr('تم تحميل ملف الشهر'));

  const share = () => run(async () => {
    const blob = await apiBlob(url);
    const r = await shareBlob(blob, zipName, `Buchhaltung ${period ? period.label : data.ym}`);
    if (r === 'downloaded') toast(tr('جهازك ما بيدعم المشاركة المباشرة، فنزّلت الملف'), 'info');
    qc.invalidateQueries({ queryKey: ['month', data.ym] });
  });

  return (
    <Sheet open={open} onClose={onClose} title={tr('تصدير {0}', [ymLabel(data.ym)])}
      footer={
        <div className="flex gap-2">
          <Button block loading={busy} onClick={download} icon={<Download className="size-5" />}>{tr('تحميل الملف')}</Button>
          <Button variant="secondary" loading={busy} onClick={share} icon={<Share2 className="size-5" />} className="shrink-0">{tr('مشاركة')}</Button>
        </div>
      }>
      <Segmented className="mb-3" value={span} onChange={setSpan} options={[{ value: 'month', label: tr('هالشهر') }, { value: 'quarter', label: tr('٣ شهور') }, { value: 'year', label: tr('السنة كلها') }]} />
      {period && (
        <p className="mb-3 rounded-2xl bg-brand-50 p-3 text-sm text-brand-900">
          {span === 'quarter' ? tr('ربع السنة اللي فيه هالشهر: تلات شهور بملف واحد، كل شهر بمجلده، ومعهم ملخص وقائمة حجوزات للفترة كلها.') : tr('السنة كلها بملف واحد: كل شهر بمجلده، ومعهم تقرير السنة وقائمة الحجوزات.')}
          <span className="num ms-1 font-bold" dir="ltr">{period.label}</span>
        </p>
      )}
      <p className="text-[15px] text-gray-600">{period ? tr('جوّا كل شهر نفس المجلدات:') : tr('ملف مضغوط واحد مرتب بمجلدات، جاهز تبعتو للمستشار الضريبي:')}</p>
      <ul className="mt-3 space-y-1.5 rounded-2xl bg-gray-50 p-4 text-sm text-gray-700" dir="ltr">
        <li>📄 00_Monatsuebersicht.pdf</li>
        <li>📊 00_Buchungsliste.csv</li>
        {german && <li>🧾 00_DATEV / EXTF_Buchungsstapel.csv</li>}
        <li>📁 01_Ausgangsrechnungen <span className="text-gray-400">({data.invoices.length + data.entries.income.length})</span></li>
        <li>📁 02_Einkaeufe <span className="text-gray-400">({data.entries.purchase.length})</span></li>
        <li>📁 03_Abonnements_Fixkosten <span className="text-gray-400">({data.entries.subscription.length})</span></li>
        <li>📁 04_Sonstige_Ausgaben <span className="text-gray-400">({data.entries.other.length})</span></li>
        <li>📁 05_Kontoauszug <span className="text-gray-400">({data.entries.bank.length})</span></li>
        <li>📁 06_Darlehen <span className="text-gray-400">({(data.entries.loan || []).length})</span></li>
        {(data.checks.register || (data.entries.register || []).length > 0) && <li>📁 07_Kasse <span className="text-gray-400">({(data.entries.register || []).length})</span></li>}
      </ul>
      {notesCount > 0 && (
        <div className="mt-3 flex items-start gap-2 rounded-2xl bg-brand-50 p-3 text-sm text-brand-900"><StickyNote className="mt-0.5 size-4 shrink-0" /> {tr('{0} ملاحظة للمحاسب رح تطلع واضحة بأول الملخص', [notesCount])}</div>
      )}
      <div className="mt-3 text-sm text-gray-500"><span className="num">{fileCount}</span> {tr('ملف · الدخل')} <Money cents={data.totals.income_cents} className="font-semibold text-gray-700" /> {tr('· المصاريف')} <Money cents={data.totals.expenses_cents} className="font-semibold text-gray-700" /></div>
      {warnings.length > 0 && (
        <div className="mt-4 rounded-2xl bg-amber-50 p-4 text-sm text-amber-900">
          <div className="mb-1 flex items-center gap-1.5 font-bold"><AlertTriangle className="size-4" /> {tr('انتبه قبل ما تبعت')}</div>
          <ul className="list-inside list-disc space-y-0.5">{warnings.map((w) => <li key={w}>{w}</li>)}</ul>
          <div className="mt-1.5 text-xs text-amber-800">{tr('فيك تصدّر هلق كمان، والنواقص مكتوبة بالملخص للمحاسب.')}</div>
        </div>
      )}
      {german && (
        <div className="group mt-3 flex flex-wrap items-center gap-3 rounded-2xl bg-emerald-50 p-3 text-sm text-emerald-900">
          <FileSpreadsheet className="icon-pop size-5 shrink-0" />
          <span className="min-w-0 flex-1">{tr('جواته ملف حجوزات لبرنامج المحاسب: كل فاتورة وإيصال على حسابه.')} <span dir="ltr">DATEV</span></span>
          <Button size="sm" variant="secondary" loading={datev.busy} onClick={downloadDatev} icon={<Download className="size-4" />}>{tr('هالملف لحاله')}</Button>
        </div>
      )}
      {data.done_at && <Badge tone="green" className="mt-3">{tr('الشهر محدد كمكتمل')}</Badge>}
    </Sheet>
  );
}

function YearStrip({ ym }: { ym: string }) {
  const year = ym.slice(0, 4);
  const nav = useNavigate();
  const { data } = useQuery<{ ym: string; income_cents: number; expenses_cents: number; entries: number; done_at: string | null; exported_at: string | null }[]>({
    queryKey: ['month', 'overview', year], queryFn: () => api(`/overview?year=${year}`), staleTime: 30_000,
  });
  const now = currentYm();
  return (
    <div className="-mx-1 mb-4 flex gap-1 overflow-x-auto px-1 pb-1 scrollbar-none sm:gap-1.5" aria-label={tr('شهور السنة')}>
      {Array.from({ length: 12 }, (_, i) => {
        const m = `${year}-${String(i + 1).padStart(2, '0')}`;
        const info = data?.find((x) => x.ym === m);
        const active = m === ym;
        const has = !!info && (info.entries > 0 || info.income_cents !== 0);
        return (
          <button key={m} onClick={() => nav(`/month/${m}`)} aria-label={ymLabel(m)} aria-current={active ? 'date' : undefined}
            className={cx('relative flex h-9 min-w-[1.6rem] flex-1 items-center justify-center rounded-xl text-[13px] font-bold transition active:scale-90 sm:h-10 sm:text-sm',
              active ? 'bg-brand-600 text-white shadow-[0_6px_14px_-6px_rgb(0_99_241/0.7)]' : info?.done_at ? 'bg-emerald-50 text-emerald-700' : 'bg-white text-gray-600 shadow-[var(--shadow-card)]',
              m === now && !active && 'ring-2 ring-brand-200', m > now && !active && 'opacity-50')}>
            <span className="num">{i + 1}</span>
            {info?.done_at ? (
              <CheckCircle2 className={cx('absolute -top-1 -end-1 size-3.5 rounded-full bg-white', active ? 'text-emerald-500' : 'text-emerald-500')} />
            ) : has ? (
              <span className={cx('absolute bottom-1 size-1 rounded-full', active ? 'bg-white' : 'bg-brand-500')} />
            ) : null}
          </button>
        );
      })}
    </div>
  );
}

function MonthNote({ ym, initial }: { ym: string; initial: string }) {
  const [v, setV] = useState(initial);
  const [saved, setSaved] = useState(initial);
  const [open, setOpen] = useState(!!initial);
  const { run, busy } = useAsync();
  const qc = useQueryClient();
  useEffect(() => { setV(initial); setSaved(initial); setOpen(!!initial); }, [ym, initial]);
  const save = () => run(async () => {
    await api(`/months/${ym}/note`, { method: 'PUT', body: { note: v } });
    setSaved(v);
    qc.invalidateQueries({ queryKey: ['month', ym] });
  }, tr('انحفظت الملاحظة'));
  if (!open) {
    return (
      <button type="button" onClick={() => setOpen(true)} className="group mb-6 flex w-full items-center gap-2 rounded-2xl border-2 border-dashed border-amber-200 bg-amber-50/40 px-4 py-3 text-start text-sm font-semibold text-amber-800 transition hover:bg-amber-50">
        <StickyNote className="icon-pop size-4.5" /> {tr('+ ملاحظة للمحاسب عن هالشهر')}
      </button>
    );
  }
  return (
    <Card className="mb-6 p-4">
      <div className="mb-1 flex items-center gap-1.5 font-bold text-gray-900"><StickyNote className="size-4.5 text-amber-500" /> {tr('ملاحظة للمحاسب عن هالشهر')}</div>
      <p className="mb-2 text-xs text-gray-500">{tr('بتطلع بأول ملف المحاسب. مثلاً: «أخدت قرض ٢٠٠٠ € من أخي، لازم يرجع لغاية ٣٠.٠٦.»')}</p>
      <textarea className="field" rows={3} value={v} onChange={(e) => setV(e.target.value)} />
      <div className="mt-2 flex justify-end">
        <Button size="sm" loading={busy} disabled={v === saved} onClick={save} icon={<Check className="size-4" />}>{v === saved && saved ? tr('محفوظة') : tr('حفظ الملاحظة')}</Button>
      </div>
    </Card>
  );
}

/** Start page: what is overdue and what comes next (reminders, invoices, contracts, bills). */
function UpcomingCard() {
  const q = useUpcoming(14);
  const items = (q.data || []).slice(0, 4);
  if (!items.length) return null;
  const overdue = (q.data || []).filter((i) => i.overdue).length;
  return (
    <Card className="mb-4 overflow-hidden">
      <Link to="/reminders" className="flex items-center gap-2 px-4 pt-3.5 pb-1 font-bold text-gray-900">
        <Bell className="size-4.5 text-brand-600" /> {tr('الجاي')}
        {overdue > 0 && <Badge tone="red">{tr('{0} متأخر', [overdue])}</Badge>}
        <span className="ms-auto text-sm font-semibold text-brand-600">{tr('الكل')}</span>
      </Link>
      <div className="divide-y divide-gray-100">
        {items.map((i) => <ItemRow key={i.key} item={i} onOpen={() => { window.location.href = `/reminders?open=${i.ref.id}`; }} />)}
      </div>
    </Card>
  );
}
