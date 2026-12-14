// The figures of the German advance VAT return for a month or a quarter, by the numbers of the official form.
// The company (or its accountant) types them into "Mein ELSTER": each number sits next to its field number (Kennzahl).
import React, { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { ChevronLeft, ChevronRight, Copy, Check, ExternalLink, Info, Percent, AlertTriangle, ShieldCheck, Landmark } from 'lucide-react';
import { api } from '../lib/api';
import { MONTHS_AR, fmtEur, currentYm } from '../lib/format';
import { Card, ErrorBox, Loading, Money, PageHeader, Segmented, cx } from '../components/ui';
import { tr } from '../lib/i18n';

type Line = { kz: string; taxKz?: string; label: string; base_cents?: number; tax_cents?: number; total?: boolean };
type Ustva = {
  period: { year: number; month: number | null; quarter: number | null; label: string };
  mode: 'standard' | 'small'; taxNumber: string;
  lines: Line[]; payable_cents: number; output_tax_cents: number; input_tax_cents: number;
  open: { key: 'zero' | 'small'; cents: number }[];
  hints: { inputVatNotDeductible_cents: number; reverseChargeNotDeductible_cents: number; euCustomers: boolean };
  empty: boolean;
};

/** What each field of the form means, in the words of the app (the German label of the form stays next to it). */
const PLAIN: Record<string, string> = {
  81: tr('مبيعاتك بضريبة ١٩٪ (بدون الضريبة)'),
  86: tr('مبيعاتك بضريبة ٧٪ (بدون الضريبة)'),
  60: tr('فواتير لشركات بألمانيا، الضريبة عليهم'),
  46: tr('خدمات اشتريتها من شركات بأوروبا (مثل إعلانات Meta و Google)'),
  84: tr('خدمات اشتريتها من شركات برّا أوروبا'),
  21: tr('خدمات بعتها لشركات بأوروبا بدون ضريبة'),
  45: tr('خدمات بعتها لعملاء برّا أوروبا'),
  66: tr('الضريبة اللي دفعتها على مشترياتك (بترجعلك)'),
  67: tr('ضريبة الخدمات من برّا (بترجعلك)'),
};

/** as the form wants it: the base in whole euros without separators, tax with a comma */
const asForm = (cents: number, whole: boolean) => (whole ? String(Math.trunc(cents / 100)) : (cents / 100).toFixed(2).replace('.', ','));

function CopyValue({ cents, whole, kz }: { cents: number; whole: boolean; kz: string }) {
  const [done, setDone] = useState(false);
  const text = asForm(cents, whole);
  const copy = async () => {
    try { await navigator.clipboard.writeText(text); setDone(true); setTimeout(() => setDone(false), 1500); } catch { /* the number is on screen */ }
  };
  return (
    <button type="button" onClick={copy} title={tr('انسخ الرقم')} className="group inline-flex items-center gap-2 rounded-xl bg-gray-50 px-2.5 py-1.5 ring-1 ring-gray-200 transition hover:bg-white hover:shadow-[0_6px_16px_-10px_rgb(17_24_39/0.5)] active:scale-95">
      <span className="num rounded-md bg-gray-900 px-1.5 py-0.5 text-[11px] font-bold text-white" dir="ltr">{kz}</span>
      <span className="num text-[15px] font-bold text-gray-900" dir="ltr">{text}</span>
      {done ? <Check className="size-3.5 text-emerald-600" /> : <Copy className="icon-pop size-3.5 text-gray-400" />}
    </button>
  );
}

export default function VatReturnPage() {
  const [sp, setSp] = useSearchParams();
  const now = currentYm();
  const year = Number(sp.get('year')) || Number(now.slice(0, 4));
  const quarter = sp.get('quarter') ? Number(sp.get('quarter')) : null;
  const month = quarter ? null : Number(sp.get('month')) || Number(now.slice(5, 7));
  const q = useQuery<Ustva>({ queryKey: ['ustva', year, month, quarter], queryFn: () => api(`/ustva?year=${year}${quarter ? `&quarter=${quarter}` : `&month=${month}`}`) });
  const go = (y: number, m: number | null, qu: number | null) => setSp(qu ? { year: String(y), quarter: String(qu) } : { year: String(y), month: String(m) }, { replace: true });
  const step = (d: number) => {
    if (quarter) { const n = quarter + d; go(n < 1 ? year - 1 : n > 4 ? year + 1 : year, null, n < 1 ? 4 : n > 4 ? 1 : n); } else { const n = (month || 1) + d; go(n < 1 ? year - 1 : n > 12 ? year + 1 : year, n < 1 ? 12 : n > 12 ? 1 : n, null); }
  };
  const title = quarter ? tr('الربع {0} من {1}', [quarter, year]) : `${MONTHS_AR[(month || 1) - 1]} ${year}`;
  const d = q.data;
  const total = d?.lines.find((l) => l.total);
  const rows = d?.lines.filter((l) => !l.total) || [];

  return (
    <div className="animate-fade-up">
      <PageHeader back="/reports" title={tr('كشف الضريبة')} subtitle={<span dir="ltr">Umsatzsteuer-Voranmeldung</span>} />

      <div className="mb-4 flex flex-wrap items-center gap-2">
        <Segmented size="sm" value={quarter ? 'quarter' : 'month'} onChange={(v) => (v === 'quarter' ? go(year, null, Math.ceil((month || 1) / 3)) : go(year, quarter ? quarter * 3 : month, null))}
          options={[{ value: 'month', label: tr('شهري') }, { value: 'quarter', label: tr('كل ٣ شهور') }]} />
        <div className="ms-auto flex items-center gap-1 rounded-2xl bg-white p-1 shadow-[var(--shadow-card)]">
          <button aria-label={tr('السابق')} onClick={() => step(-1)} className="group flex size-9 items-center justify-center rounded-xl hover:bg-gray-100"><ChevronRight className="flip-ltr icon-pop size-5" /></button>
          <span className="min-w-[8.5rem] text-center text-sm font-bold">{title}</span>
          <button aria-label={tr('التالي')} onClick={() => step(1)} className="group flex size-9 items-center justify-center rounded-xl hover:bg-gray-100"><ChevronLeft className="flip-ltr icon-pop size-5" /></button>
        </div>
      </div>

      {q.isLoading ? <Loading /> : q.error || !d ? <ErrorBox error={q.error} /> : (
        <>
          {/* what is left to pay */}
          <Card className="relative mb-4 overflow-hidden p-5">
            <div className={cx('pointer-events-none absolute -top-16 -start-16 size-44 rounded-full', d.payable_cents >= 0 ? 'bg-amber-100/70' : 'bg-emerald-100/70')} />
            <div className="relative">
              <div className="flex items-center gap-2 text-sm font-semibold text-gray-500"><Landmark className="size-4" /> {d.payable_cents >= 0 ? tr('لازم تدفع لمكتب الضرائب') : tr('بيرجعلك من مكتب الضرائب')}</div>
              <Money cents={Math.abs(d.payable_cents)} className={cx('mt-1 block text-[34px] font-bold leading-tight', d.payable_cents >= 0 ? 'text-gray-900' : 'text-emerald-700')} />
              <div className="mt-3 grid grid-cols-2 gap-3">
                <div className="rounded-2xl bg-amber-50 p-3"><div className="text-xs font-semibold text-amber-800">{tr('ضريبة مبيعاتك')}</div><Money cents={d.output_tax_cents} className="mt-0.5 block text-lg font-bold text-amber-900" /></div>
                <div className="rounded-2xl bg-emerald-50 p-3"><div className="text-xs font-semibold text-emerald-800">{tr('ضريبة بترجعلك')}</div><Money cents={d.input_tax_cents} className="mt-0.5 block text-lg font-bold text-emerald-900" /></div>
              </div>
              {total && <div className="mt-3 flex items-center gap-2 text-sm text-gray-500">{tr('الخانة بالاستمارة:')} <CopyValue cents={total.tax_cents || 0} whole={false} kz="83" /></div>}
            </div>
          </Card>

          {d.mode === 'small' && (
            <Card className="mb-4 flex items-start gap-3 border-emerald-200 bg-emerald-50/60 p-4 text-sm leading-relaxed text-emerald-900">
              <ShieldCheck className="mt-0.5 size-5 shrink-0" />
              <span>{d.hints.reverseChargeNotDeductible_cents
                ? tr('شركتك صغيرة (§19) وما بتقدّم كشف ضريبة عادةً. بس لأنك اشتريت خدمات من برّا ألمانيا، لازم تدفع ضريبتها وتبلّغ عنها. احكي مع محاسبك.')
                : tr('شركتك صغيرة (§19): ما عليك كشف ضريبة شهري.')}</span>
            </Card>
          )}

          {rows.length > 0 && (
            <Card className="mb-4 divide-y divide-gray-100">
              {rows.map((l) => (
                <div key={l.kz} className="p-4">
                  <div className="font-semibold text-gray-900">{PLAIN[l.kz] || l.label}</div>
                  <div className="text-xs text-gray-400" dir="ltr" lang="de">{l.label}</div>
                  <div className="mt-2 flex flex-wrap items-center gap-2">
                    {l.base_cents !== undefined && <CopyValue cents={l.base_cents} whole kz={l.kz} />}
                    {l.tax_cents !== undefined && (l.base_cents === undefined || l.taxKz)
                      ? <CopyValue cents={l.tax_cents} whole={false} kz={l.taxKz || l.kz} />
                      : l.tax_cents !== undefined && <span className="text-sm text-gray-500">{tr('الضريبة')}: <b className="num text-gray-800">{fmtEur(l.tax_cents)}</b> <span className="text-xs text-gray-400">{tr('(الاستمارة بتحسبها لحالها)')}</span></span>}
                  </div>
                </div>
              ))}
            </Card>
          )}
          {d.empty && <Card className="mb-4 p-5 text-center text-[15px] text-gray-500">{tr('ما في فواتير ولا إيصالات بهالفترة.')}</Card>}

          {d.open.length > 0 && (
            <Card className="mb-4 space-y-2 border-amber-200 bg-amber-50/60 p-4 text-sm leading-relaxed text-amber-900">
              <div className="flex items-center gap-2 font-bold"><AlertTriangle className="size-4.5" /> {tr('مبالغ لازم تتأكد منها')}</div>
              {d.open.map((o) => (
                <p key={o.key}><b className="num">{fmtEur(o.cents)}</b> — {o.key === 'zero'
                  ? tr('مبيعات بدون ضريبة (٠٪). البرنامج ما بيعرف ليش هي بدون ضريبة، فما حطّها بأي خانة. اسأل محاسبك وين بتنكتب.')
                  : tr('دخل من وقت ما كانت الشركة صغيرة (§19): ما بيدخل بالكشف.')}</p>
              ))}
            </Card>
          )}

          <Card className="mb-4 space-y-3 p-4 text-sm leading-relaxed text-gray-600">
            <div className="flex items-center gap-2 font-bold text-gray-900"><Percent className="size-4.5 text-brand-600" /> {tr('كيف بتقدّم الكشف؟')}</div>
            <ol className="list-inside list-decimal space-y-1">
              <li>{tr('افتح موقع مكتب الضرائب Mein ELSTER وسجّل دخول.')}</li>
              <li>{tr('اختار الاستمارة:')} <span dir="ltr" lang="de">Umsatzsteuer-Voranmeldung</span></li>
              <li>{tr('اكتب كل رقم بالخانة اللي رقمها جنبه (اضغط عالرقم لتنسخه).')}</li>
              <li>{tr('راجع وابعت. آخر موعد: اليوم ١٠ من الشهر اللي بعده.')}</li>
            </ol>
            <a href="https://www.elster.de" target="_blank" rel="noreferrer" className="group inline-flex items-center gap-1.5 font-semibold text-brand-600">
              Mein ELSTER <ExternalLink className="icon-pop size-4" />
            </a>
          </Card>

          <div className="mb-6 flex items-start gap-2 px-1 text-xs leading-relaxed text-gray-400">
            <Info className="mt-0.5 size-3.5 shrink-0" />
            <span>{tr('الأرقام محسوبة على تاريخ الفاتورة. إذا مكتب الضرائب سامحلك تدفع الضريبة وقت يوصلك المصاري، أو عندك حالات خاصة (بضاعة لبرّا، سيارة الشركة، عقارات)، راجع الأرقام مع محاسبك. البرنامج ما بيبدّل المحاسب.')}</span>
          </div>
        </>
      )}
    </div>
  );
}
