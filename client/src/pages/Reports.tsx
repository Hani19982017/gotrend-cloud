import React from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { useMe } from '../lib/perm';
import { ChevronLeft, ChevronRight, Download, TrendingUp, TrendingDown, Receipt, Percent, HandCoins, Users, Store, ArrowUpRight, ArrowDownRight, ShieldCheck, AlertTriangle } from 'lucide-react';
import { api, downloadFrom } from '../lib/api';
import type { Report, Settings } from '../lib/types';
import { MONTHS_AR, fmtEur, fmtDate, currentYm, todayIso } from '../lib/format';
import { Button, Card, ErrorBox, Loading, Money, PageHeader, Section, Segmented, cx, useAsync } from '../components/ui';
import { tr } from '../lib/i18n';

const CAT_LABEL = { purchase: tr('المشتريات'), subscription: tr('الاشتراكات'), other: tr('مصاريف تانية') };
const CAT_COLOR = { purchase: 'bg-amber-500', subscription: 'bg-violet-500', other: 'bg-sky-500' };

export default function ReportsPage() {
  const me = useMe();
  const [sp, setSp] = useSearchParams();
  const now = currentYm();
  const year = Number(sp.get('year')) || Number(now.slice(0, 4));
  const month = sp.get('month') ? Number(sp.get('month')) : null;
  const mode: 'month' | 'year' = month ? 'month' : 'year';
  const q = useQuery<Report>({ queryKey: ['reports', year, month], queryFn: () => api(`/reports?year=${year}${month ? `&month=${month}` : ''}`) });
  const pdf = useAsync();
  const settings = useQuery<Settings>({ queryKey: ['settings'], queryFn: () => api('/settings'), staleTime: 60_000 });
  const german = settings.data?.meta?.country === 'DE';

  const go = (y: number, m: number | null) => setSp(m ? { year: String(y), month: String(m) } : { year: String(y) }, { replace: true });
  const setMode = (v: 'month' | 'year') => go(year, v === 'month' ? (month || (year === Number(now.slice(0, 4)) ? Number(now.slice(5, 7)) : 12)) : null);
  const downloadPdf = () => pdf.run(() => downloadFrom(`/reports/pdf?year=${year}${month ? `&month=${month}` : ''}&download=1`, `Bericht_${year}.pdf`), tr('تم تحميل التقرير'));

  const title = month ? `${MONTHS_AR[month - 1]} ${year}` : tr('سنة {0}', [year]);

  return (
    <div className="animate-fade-up">
      <PageHeader title={tr('التقارير')} subtitle={tr('الدخل والمصاريف والربح والضريبة')}
        actions={<span className="flex gap-2">
          {german && me.has('vat') && <Link to={`/reports/vat?year=${year}${month ? `&month=${month}` : ''}`} className="group inline-flex h-9 items-center gap-1.5 rounded-xl bg-emerald-50 px-3 text-sm font-bold text-emerald-700 transition hover:bg-emerald-100"><Percent className="icon-pop size-4" /> {tr('كشف الضريبة')}</Link>}
          <Button size="sm" variant="secondary" loading={pdf.busy} onClick={downloadPdf} icon={<Download className="size-4" />}>PDF</Button>
        </span>} />

      <div className="mb-4 flex flex-wrap items-center gap-2">
        <Segmented size="sm" value={mode} onChange={setMode} options={[{ value: 'month', label: tr('شهري') }, { value: 'year', label: tr('سنوي') }]} />
        <div className="ms-auto flex items-center gap-1 rounded-2xl bg-white p-1 shadow-[var(--shadow-card)]">
          <button aria-label={tr('السنة السابقة')} onClick={() => go(year - 1, month)} className="flex size-9 items-center justify-center rounded-xl hover:bg-gray-100"><ChevronRight className="flip-ltr size-5" /></button>
          <span className="num min-w-[3.5rem] text-center font-bold">{year}</span>
          <button aria-label={tr('السنة الجاية')} onClick={() => go(year + 1, month)} className="flex size-9 items-center justify-center rounded-xl hover:bg-gray-100"><ChevronLeft className="flip-ltr size-5" /></button>
        </div>
      </div>
      {mode === 'month' && (
        <div className="-mx-1 mb-4 flex gap-1 overflow-x-auto px-1 pb-1 scrollbar-none">
          {MONTHS_AR.map((label, i) => {
            const ym = `${year}-${String(i + 1).padStart(2, '0')}`;
            return (
              <button key={label} onClick={() => go(year, i + 1)} aria-current={month === i + 1 ? 'date' : undefined}
                className={cx('shrink-0 rounded-xl px-3 py-2 text-sm font-semibold transition', month === i + 1 ? 'bg-brand-600 text-white' : 'bg-white text-gray-600 shadow-[var(--shadow-card)]', ym > now && month !== i + 1 && 'opacity-50')}>
                {label}
              </button>
            );
          })}
        </div>
      )}

      {q.isLoading && <Loading />}
      {q.error && <ErrorBox error={q.error} />}
      {q.data && <ReportBody r={q.data} title={title} onMonth={(m) => go(year, m)} />}
    </div>
  );
}

function pctChange(cur: number, prev: number) {
  if (!prev) return null;
  return Math.round(((cur - prev) / Math.abs(prev)) * 100);
}

function Delta({ cur, prev, good = 'up', label }: { cur: number; prev: number | undefined; good?: 'up' | 'down'; label: string }) {
  if (prev === undefined) return null;
  const p = pctChange(cur, prev);
  if (p === null) return <div className="mt-1 text-xs text-gray-400">{label}: {fmtEur(prev)}</div>;
  const up = p >= 0;
  const positive = good === 'up' ? up : !up;
  return (
    <div className={cx('mt-1 inline-flex items-center gap-0.5 text-xs font-semibold', p === 0 ? 'text-gray-400' : positive ? 'text-emerald-600' : 'text-rose-600')} title={`${label}: ${fmtEur(prev)}`}>
      {up ? <ArrowUpRight className="size-3.5" /> : <ArrowDownRight className="size-3.5" />}
      <span className="num">{Math.abs(p)}%</span>
      <span className="font-normal text-gray-400">{label}</span>
    </div>
  );
}

function ReportBody({ r, title, onMonth }: { r: Report; title: string; onMonth: (m: number) => void }) {
  const t = r.totals;
  const cmp = r.compare[0];
  const cmpLabel = cmp?.key === 'prev' ? tr('عن الشهر اللي قبل') : cmp?.key === 'prevYear' ? tr('عن {0}', [cmp.year]) : '';
  const loss = t.profit_cents < 0;
  const vatActive = r.taxMode === 'standard' || t.vat_out_cents > 0 || t.vat_in_cents > 0;
  const expTotal = r.categories.reduce((s, c) => s + c.cents, 0);

  return (
    <>
      {/* KPIs */}
      <Card className={cx('relative mb-4 overflow-hidden p-5', loss && 'ring-1 ring-rose-100')}>
        <div className="text-sm font-semibold text-gray-500">{loss ? tr('الخسارة — {0}', [title]) : tr('الربح — {0}', [title])}</div>
        <Money cents={t.profit_cents} className={cx('mt-1 block text-[34px] font-bold leading-tight', loss ? 'text-rose-600' : 'text-gray-900')} />
        {cmp && <Delta cur={t.profit_cents} prev={cmp.profit_cents} label={cmpLabel} />}
        <div className="mt-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
          <Kpi icon={<TrendingUp className="size-4" />} tone="emerald" label={tr('الدخل')} cents={t.income_net_cents}>{cmp && <Delta cur={t.income_net_cents} prev={cmp.income_net_cents} label={cmpLabel} />}</Kpi>
          <Kpi icon={<TrendingDown className="size-4" />} tone="rose" label={tr('المصاريف')} cents={t.expenses_net_cents}>{cmp && <Delta cur={t.expenses_net_cents} prev={cmp.expenses_net_cents} good="down" label={cmpLabel} />}</Kpi>
          <Kpi icon={<Receipt className="size-4" />} tone="sky" label={tr('فواتير بانتظار الدفع')} cents={r.receivables.cents}>
            <div className="mt-1 text-xs text-gray-500"><span className="num">{r.receivables.count}</span> {tr('فاتورة')}{r.receivables.overdue > 0 && <span className="font-semibold text-amber-700"> · <span className="num">{r.receivables.overdue}</span> {tr('متأخرة')}</span>}</div>
          </Kpi>
          <Kpi icon={<Percent className="size-4" />} tone="violet" label={vatActive ? tr('الضريبة للدفع') : tr('الضريبة')} cents={vatActive ? t.vat_payable_cents : 0}>
            <div className="mt-1 text-xs text-gray-500">{vatActive ? tr('ضريبة الفواتير ناقص ضريبة المصاريف') : tr('معفى (المادة ١٩)')}</div>
          </Kpi>
        </div>
        {r.month && r.compare[1] && (
          <p className="mt-3 text-xs text-gray-500">{tr('نفس الشهر بالسنة الماضية: دخل {0} · مصاريف {1} · ربح {2}', [fmtEur(r.compare[1].income_net_cents), fmtEur(r.compare[1].expenses_net_cents), fmtEur(r.compare[1].profit_cents)])}</p>
        )}
      </Card>

      {/* Chart */}
      <Section title={tr('الدخل والمصاريف بالشهور — {0}', [r.year])}>
        <Card className="p-4"><YearChart r={r} onMonth={onMonth} /></Card>
      </Section>

      <div className="grid gap-x-4 lg:grid-cols-2">
        {/* Expenses by category */}
        <Section title={tr('المصاريف حسب النوع')}>
          <Card className="space-y-3 p-4">
            {expTotal === 0 ? <p className="text-sm text-gray-500">{tr('ما في مصاريف بهالفترة')}</p> : r.categories.map((c) => (
              <div key={c.folder}>
                <div className="mb-1 flex items-center justify-between text-sm"><span className="font-semibold text-gray-800">{CAT_LABEL[c.folder]} <span className="text-xs font-normal text-gray-400">· <span className="num">{c.count}</span></span></span><Money cents={c.cents} className="font-semibold" /></div>
                <div className="h-2.5 overflow-hidden rounded-full bg-gray-100"><div className={cx('h-full rounded-full', CAT_COLOR[c.folder])} style={{ width: `${expTotal ? (c.cents / expTotal) * 100 : 0}%` }} /></div>
              </div>
            ))}
            {t.vat_in_not_deductible_cents > 0 && <p className="text-xs text-gray-500">{tr('منها ضريبة مدفوعة بالإيصالات (ما بتنرجع لأنك معفى): {0}', [fmtEur(t.vat_in_not_deductible_cents)])}</p>}
          </Card>
        </Section>

        {/* VAT / small business */}
        <Section title={tr('ضريبة القيمة المضافة')}>
          {vatActive ? <VatCard r={r} /> : r.kleinunternehmer ? <KuCard r={r} /> : null}
        </Section>

        <Section title={tr('أكتر العملاء دخلاً')}><RankCard icon={<Users className="size-4" />} list={r.clients} empty={tr('ما في دخل بهالفترة')} /></Section>
        <Section title={tr('وين راحت المصاري')}><RankCard icon={<Store className="size-4" />} list={r.vendors} empty={tr('ما في مصاريف بهالفترة')} /></Section>
      </div>

      {r.loans.list.length > 0 && (
        <Section title={tr('قروض مفتوحة')}>
          <Card className="divide-y divide-gray-100">
            {r.loans.list.map((l) => {
              const late = !!l.due_date && l.due_date < todayIso();
              return (
                <Link key={l.id} to={`/entry/${l.id}`} className="flex items-center gap-3 p-3.5 transition hover:bg-gray-50">
                  <HandCoins className={cx('size-5 shrink-0', late ? 'text-red-500' : 'text-teal-600')} />
                  <div className="min-w-0 flex-1">
                    <div className="truncate font-semibold">{l.lender}</div>
                    <div className="text-xs text-gray-500">{tr('استلمت {0} بتاريخ {1}', [fmtEur(l.amount_cents), fmtDate(l.date)])}{l.due_date && <span className={late ? 'font-semibold text-red-600' : ''}> · {tr('لغاية {0}', [fmtDate(l.due_date)])}</span>}</div>
                  </div>
                  <Money cents={l.remaining_cents} className="font-bold" />
                </Link>
              );
            })}
          </Card>
        </Section>
      )}

      {/* Month table */}
      <Section title={tr('كل شهر لحالو')}>
        <Card className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead><tr className="border-b border-gray-100 text-xs text-gray-500">
              <th className="px-4 py-2.5 text-start font-semibold">{tr('الشهر')}</th>
              <th className="px-3 py-2.5 text-end font-semibold">{tr('الدخل')}</th>
              <th className="px-3 py-2.5 text-end font-semibold">{tr('المصاريف')}</th>
              <th className="px-4 py-2.5 text-end font-semibold">{tr('الربح')}</th>
              {vatActive && <th className="px-4 py-2.5 text-end font-semibold">{tr('الضريبة')}</th>}
            </tr></thead>
            <tbody>
              {r.series.filter((m) => !m.future).map((m) => (
                <tr key={m.month} onClick={() => onMonth(m.month)} className={cx('cursor-pointer border-b border-gray-50 transition hover:bg-gray-50', r.month === m.month && 'bg-brand-50/60')}>
                  <td className="px-4 py-2.5 font-semibold text-gray-800">{MONTHS_AR[m.month - 1]}</td>
                  <td className="px-3 py-2.5 text-end"><Money cents={m.income_net_cents} className="text-emerald-700" /></td>
                  <td className="px-3 py-2.5 text-end"><Money cents={m.expenses_net_cents} className="text-rose-700" /></td>
                  <td className="px-4 py-2.5 text-end"><Money cents={m.profit_cents} className={cx('font-bold', m.profit_cents < 0 ? 'text-rose-600' : 'text-gray-900')} /></td>
                  {vatActive && <td className="px-4 py-2.5 text-end"><Money cents={m.vat_out_cents - m.vat_in_cents} /></td>}
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      </Section>
    </>
  );
}

function Kpi({ icon, tone, label, cents, children }: { icon: React.ReactNode; tone: 'emerald' | 'rose' | 'sky' | 'violet'; label: string; cents: number; children?: React.ReactNode }) {
  const bg = { emerald: 'bg-emerald-50 text-emerald-800', rose: 'bg-rose-50 text-rose-800', sky: 'bg-sky-50 text-sky-800', violet: 'bg-violet-50 text-violet-800' }[tone];
  return (
    <div className={cx('rounded-2xl p-3', bg)}>
      <div className="flex items-center gap-1.5 text-xs font-semibold opacity-80">{icon} {label}</div>
      <Money cents={cents} className="mt-0.5 block text-lg font-bold" />
      {children}
    </div>
  );
}

function YearChart({ r, onMonth }: { r: Report; onMonth: (m: number) => void }) {
  const W = 720;
  const H = 230;
  const padB = 26;
  const padT = 10;
  const vals = r.series.flatMap((m) => [m.income_net_cents, m.expenses_net_cents, m.profit_cents]);
  const max = Math.max(1, ...vals);
  const min = Math.min(0, ...vals);
  const span = max - min || 1;
  const y = (v: number) => padT + ((max - v) / span) * (H - padT - padB);
  const col = W / 12;
  const bw = col * 0.3;
  const zero = y(0);
  const profitPts = r.series.map((m, i) => (m.future ? null : `${i * col + col / 2},${y(m.profit_cents)}`)).filter(Boolean).join(' ');
  return (
    <div>
      <svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full" role="img" aria-label={tr('رسم الدخل والمصاريف')}>
        {[0.25, 0.5, 0.75, 1].map((f) => <line key={f} x1="0" x2={W} y1={y(max * f)} y2={y(max * f)} stroke="#f1f5f9" />)}
        <line x1="0" x2={W} y1={zero} y2={zero} stroke="#cbd5e1" />
        {r.series.map((m, i) => {
          const x = i * col;
          const sel = r.month === m.month;
          return (
            <g key={m.month} onClick={() => onMonth(m.month)} className="cursor-pointer">
              <rect x={x + 2} y={0} width={col - 4} height={H - 6} rx="8" fill={sel ? '#eef5ff' : 'transparent'} />
              {!m.future && <>
                <rect x={x + col / 2 - bw - 1.5} y={Math.min(zero, y(m.income_net_cents))} width={bw} height={Math.max(1, Math.abs(zero - y(m.income_net_cents)))} rx="3" fill="#10b981" />
                <rect x={x + col / 2 + 1.5} y={Math.min(zero, y(m.expenses_net_cents))} width={bw} height={Math.max(1, Math.abs(zero - y(m.expenses_net_cents)))} rx="3" fill="#f43f5e" />
              </>}
              <text x={x + col / 2} y={H - 8} textAnchor="middle" fontSize="13" fill={sel ? '#0050c8' : '#6b7280'} fontWeight={sel ? 700 : 500} className="num">{m.month}</text>
            </g>
          );
        })}
        {profitPts && <polyline points={profitPts} fill="none" stroke="#0063f1" strokeWidth="2.5" strokeLinejoin="round" strokeLinecap="round" />}
        {r.series.map((m, i) => (m.future ? null : <circle key={m.month} cx={i * col + col / 2} cy={y(m.profit_cents)} r="3.5" fill={m.profit_cents < 0 ? '#e11d48' : '#4f46e5'} />))}
      </svg>
      <div className="mt-2 flex flex-wrap items-center justify-center gap-4 text-xs text-gray-600">
        <span className="inline-flex items-center gap-1.5"><span className="size-2.5 rounded-sm bg-emerald-500" />{tr('الدخل')}</span>
        <span className="inline-flex items-center gap-1.5"><span className="size-2.5 rounded-sm bg-rose-500" />{tr('المصاريف')}</span>
        <span className="inline-flex items-center gap-1.5"><span className="h-0.5 w-4 rounded bg-brand-600" />{tr('الربح')}</span>
      </div>
    </div>
  );
}

function RankCard({ icon, list, empty }: { icon: React.ReactNode; list: { name: string; cents: number; count: number }[]; empty: string }) {
  const max = Math.max(1, ...list.map((x) => x.cents));
  if (!list.length) return <Card className="p-4 text-sm text-gray-500">{empty}</Card>;
  return (
    <Card className="space-y-2.5 p-4">
      {list.map((x) => (
        <div key={x.name}>
          <div className="flex items-center justify-between gap-2 text-sm">
            <span className="flex min-w-0 items-center gap-1.5 font-semibold text-gray-800"><span className="shrink-0 text-gray-400">{icon}</span><span className="truncate">{x.name}</span> <span className="shrink-0 text-xs font-normal text-gray-400">· <span className="num">{x.count}</span></span></span>
            <Money cents={x.cents} className="shrink-0 font-semibold" />
          </div>
          <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-gray-100"><div className="h-full rounded-full bg-brand-500" style={{ width: `${(x.cents / max) * 100}%` }} /></div>
        </div>
      ))}
    </Card>
  );
}

function VatCard({ r }: { r: Report }) {
  const t = r.totals;
  return (
    <Card className="p-4">
      <dl className="space-y-1.5 text-sm">
        {r.vat.out.map((l) => <Row key={`o${l.rate}`} label={tr('ضريبة {0}% على فواتير بقيمة {1}', [l.rate, fmtEur(l.base_cents)])} cents={l.tax_cents} />)}
        <Row label={tr('الضريبة اللي أخدتها من العملاء')} cents={t.vat_out_cents} bold />
        {r.vat.in.map((l) => <Row key={`i${l.rate}`} label={tr('ضريبة {0}% بإيصالات المصاريف', [l.rate])} cents={l.tax_cents} />)}
        <Row label={tr('الضريبة اللي دفعتها بالمصاريف (بتنخصم)')} cents={t.vat_in_cents} bold />
        <div className="mt-2 flex items-center justify-between rounded-xl bg-violet-50 px-3 py-2.5 font-bold text-violet-900">
          <span>{t.vat_payable_cents >= 0 ? tr('لازم تدفع لمكتب الضرائب') : tr('مكتب الضرائب برجّعلك')}</span>
          <Money cents={Math.abs(t.vat_payable_cents)} />
        </div>
      </dl>
      {r.standardSince && <p className="mt-2 text-xs text-gray-500">{tr('الضريبة العادية من تاريخ {0}. الأرقام تقديرية — المستشار الضريبي بيأكدها.', [fmtDate(r.standardSince)])}</p>}
    </Card>
  );
}

function KuCard({ r }: { r: Report }) {
  const k = r.kleinunternehmer!; // only shown for German companies (the check is Germany's § 19 UStG)
  const L25 = fmtEur(k.limit_25k_cents);
  const L100 = fmtEur(k.limit_100k_cents);
  const isNow = k.year === Number(r.today.slice(0, 4));
  const bar = (cur: number, lim: number) => (
    <div className="mt-1.5 h-2.5 overflow-hidden rounded-full bg-gray-100">
      <div className={cx('h-full rounded-full', cur > lim ? 'bg-rose-500' : cur > lim * 0.8 ? 'bg-amber-500' : 'bg-emerald-500')} style={{ width: `${Math.min(100, (cur / lim) * 100)}%` }} />
    </div>
  );
  const message = k.beforeStart
    ? tr('{0} كانت قبل بداية الشغل ({1}).', [k.year, k.start_year ?? ''])
    : k.status === 'over'
      ? k.reason === 'founding' ? tr('تعدّيت {0} بأول سنة شغل — من الفاتورة اللي عدّت الحد لازم تحط ضريبة ١٩٪. احكي مع المستشار الضريبي.', [L25])
        : k.reason === 'previous' ? tr('مبيعات {0} كانت فوق {1} — بـ {2} لازم تحط ضريبة ١٩٪ على كل الفواتير. احكي مع المستشار الضريبي.', [k.previous_year, L25, k.year])
          : tr('تعدّيت {0} بـ {1} — من الفاتورة اللي عدّت الحد لازم تحط ضريبة ١٩٪. احكي مع المستشار الضريبي.', [L100, k.year])
      : k.status === 'next'
        ? tr('بـ {0} بتضل شركة صغيرة، بس مبيعاتك تعدّت {1}: من 1.1.{2} لازم تحط ضريبة ١٩٪. احكي مع المستشار الضريبي.', [k.year, L25, k.next_year])
        : k.status === 'warn'
          ? tr('قربت من حد الشركة الصغيرة — احكي مع المستشار الضريبي.')
          : k.founding ? tr('{0} أول سنة شغل: شركة صغيرة (المادة ١٩)، الفواتير بدون ضريبة.', [k.year])
            : tr('{0}: شركة صغيرة (المادة ١٩)، الفواتير بدون ضريبة.', [k.year]);
  const salesLabel = isNow ? tr('مبيعات {0} لهلق', [k.year]) : tr('مبيعات {0}', [k.year]);
  return (
    <Card className="p-4">
      <div className={cx('mb-3 flex items-start gap-2 rounded-xl p-3 text-sm', k.status === 'ok' ? 'bg-emerald-50 text-emerald-900' : k.status === 'over' ? 'bg-rose-50 text-rose-900' : 'bg-amber-50 text-amber-900')}>
        {k.status === 'ok' ? <ShieldCheck className="mt-0.5 size-4.5 shrink-0" /> : <AlertTriangle className="mt-0.5 size-4.5 shrink-0" />}
        <span>{message}</span>
      </div>
      {!k.beforeStart && (
        <div className="space-y-4 text-sm">
          <div>
            <div className="flex justify-between gap-3"><span className="text-gray-600">{salesLabel}</span><Money cents={k.current_cents} className="font-semibold" /></div>
            {bar(k.current_cents, k.limit_25k_cents)}
            <p className="mt-1 text-xs leading-relaxed text-gray-500">
              {k.founding
                ? tr('حد أول سنة: {0}. إذا تعدّيته، الضريبة بتبلّش من الفاتورة اللي بتعدّي الحد.', [L25])
                : tr('حد {0}: إذا تعدّيته بـ {1}، من 1.1.{2} لازم تحط ضريبة.', [L25, k.year, k.next_year])}
            </p>
          </div>
          {!k.founding && (
            <div>
              <div className="flex justify-between gap-3"><span className="text-gray-600">{salesLabel}</span><Money cents={k.current_cents} className="font-semibold" /></div>
              {bar(k.current_cents, k.limit_100k_cents)}
              <p className="mt-1 text-xs leading-relaxed text-gray-500">{tr('حد {0} خلال {1}: إذا تعدّيته، الضريبة بتبلّش فوراً.', [L100, k.year])}</p>
            </div>
          )}
          <p className="rounded-xl bg-gray-50 p-3 text-xs leading-relaxed text-gray-600">
            {k.founding
              ? tr('بـ {0}: إذا ضليت تحت {1} بـ {2}، بتضل شركة صغيرة لحد {3} مبيعات خلال السنة.', [k.next_year, L25, k.year, L100])
              : tr('مبيعات {0}: {1} — هي اللي بتقرر إذا {2} شركة صغيرة (الحد {3}).', [k.previous_year, fmtEur(k.previous_cents), k.year, L25])}
          </p>
        </div>
      )}
      <p className="mt-3 text-xs leading-relaxed text-gray-500">
        {k.start_year ? `${k.start_year_auto ? tr('سنة بداية الشغل: {0} (من أول فاتورة أو إيصال بالبرنامج).', [k.start_year]) : tr('سنة بداية الشغل: {0}.', [k.start_year])} ` : ''}
        {tr('لتغييرها، أو لما تبلّش بالضريبة: الإعدادات ← الضريبة والترقيم.')}
      </p>
    </Card>
  );
}

function Row({ label, cents, bold }: { label: string; cents: number; bold?: boolean }) {
  return (
    <div className={cx('flex items-center justify-between gap-3', bold && 'border-t border-gray-100 pt-1.5 font-bold')}>
      <dt className="text-gray-600">{label}</dt>
      <dd><Money cents={cents} /></dd>
    </div>
  );
}
