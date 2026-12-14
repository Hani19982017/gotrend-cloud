// Bank statement of a month: the lines read from the file the customer downloaded from online banking (CSV, CAMT,
// MT940). Each line shows what it belongs to — an invoice paid, a receipt — or that a receipt is missing.
import React, { useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronLeft, ChevronRight, Upload, Landmark, CheckCircle2, AlertTriangle, CircleDashed, Link2, EyeOff, Undo2, Receipt, FileText, Info } from 'lucide-react';
import { api } from '../lib/api';
import { currentYm, shiftYm, ymLabel, fmtDayMonth } from '../lib/format';
import { Badge, Button, Card, Empty, ErrorBox, Loading, Money, PageHeader, Segmented, Sheet, cx, useAsync, useUi } from '../components/ui';
import { tr } from '../lib/i18n';
import { useMe } from '../lib/perm';

type Tx = {
  id: number; booking_date: string; amount_cents: number; currency: string; counterparty: string; iban: string; purpose: string;
  status: 'invoice' | 'receipt' | 'missing' | 'open' | 'ignored'; matched_by: string | null; note: string;
  invoice: { id: number | null; number: string } | null;
  entry: { id: number; vendor: string; date: string; folder: string } | null;
  suggestion: { type: 'invoice'; id: number; number: string; client: string; total_cents: number } | null;
};
type BankMonth = { month: string; transactions: Tx[]; totals: { count: number; in_cents: number; out_cents: number; missing: number; open: number } };
type Candidates = { type: 'invoice' | 'receipt'; list: { id: number; number?: string; client?: string; total_cents?: number; vendor?: string; amount_cents?: number; date: string }[] };
type ImportResult = { format: string; lines: number; added: number; duplicates: number; invoicesPaid: string[]; receiptsLinked: number; from: string | null; to: string | null; entryId: number };

const STATUS: Record<Tx['status'], { label: string; tone: 'green' | 'red' | 'amber' | 'gray' | 'blue'; icon: React.ComponentType<{ className?: string }> }> = {
  invoice: { label: tr('فاتورة مدفوعة'), tone: 'green', icon: CheckCircle2 },
  receipt: { label: tr('إلو إيصال'), tone: 'green', icon: CheckCircle2 },
  missing: { label: tr('الإيصال ناقص'), tone: 'red', icon: AlertTriangle },
  open: { label: tr('دخل بدون فاتورة'), tone: 'amber', icon: CircleDashed },
  ignored: { label: tr('ما بدها إيصال'), tone: 'gray', icon: EyeOff },
};

/** The upload button with its hidden file field — also used on the bank folder page. */
export function useBankUpload() {
  const ref = useRef<HTMLInputElement>(null);
  const qc = useQueryClient();
  const nav = useNavigate();
  const { run } = useAsync();
  const { toast } = useUi();
  const onChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    run(async () => {
      const form = new FormData();
      form.append('file', file, file.name);
      const r = await api<ImportResult>('/bank/import', { form });
      qc.invalidateQueries();
      const parts = [tr('{0} حركة جديدة', [r.added])];
      if (r.duplicates) parts.push(tr('{0} كانت موجودة', [r.duplicates]));
      if (r.invoicesPaid.length) parts.push(tr('{0} فاتورة صارت مدفوعة', [r.invoicesPaid.length]));
      if (r.receiptsLinked) parts.push(tr('{0} انربطت بإيصال', [r.receiptsLinked]));
      toast(parts.join(' · '));
      if (r.to) nav(`/bank?month=${r.to.slice(0, 7)}`);
    });
  };
  const input = <input ref={ref} type="file" className="hidden" accept=".csv,.txt,.xml,.sta,.mt940,.zip,text/csv,application/xml,text/xml,application/zip" onChange={onChange} />;
  return { input, open: () => ref.current?.click() };
}

function LinkSheet({ tx, onClose }: { tx: Tx | null; onClose: () => void }) {
  const qc = useQueryClient();
  const { run, busy } = useAsync();
  const q = useQuery<Candidates>({ queryKey: ['bank-cand', tx?.id], queryFn: () => api(`/bank/${tx!.id}/candidates`), enabled: !!tx });
  const link = (body: Record<string, unknown>, ok: string) => run(async () => {
    await api(`/bank/${tx!.id}/link`, { body });
    await qc.invalidateQueries();
    onClose();
  }, ok);
  return (
    <Sheet open={!!tx} onClose={onClose} title={tx && tx.amount_cents > 0 ? tr('لأي فاتورة هالدفعة؟') : tr('لأي إيصال هالمصروف؟')}>
      {tx && (
        <div className="mb-3 rounded-2xl bg-gray-50 p-3 text-sm">
          <div className="flex items-center justify-between gap-3"><span className="truncate font-semibold">{tx.counterparty || tx.purpose}</span><Money cents={tx.amount_cents} sign className="font-bold" /></div>
          {tx.purpose && <div className="mt-1 line-clamp-2 text-gray-500" dir="auto">{tx.purpose}</div>}
        </div>
      )}
      {q.isLoading ? <Loading /> : q.error ? <ErrorBox error={q.error} /> : (
        <div className="space-y-2">
          {!q.data?.list.length && <p className="py-4 text-center text-sm text-gray-500">{q.data?.type === 'invoice' ? tr('ما في فواتير مفتوحة') : tr('ما في إيصالات قريبة من هالتاريخ')}</p>}
          {q.data?.list.map((c) => (
            <button key={c.id} type="button" disabled={busy} onClick={() => link(q.data!.type === 'invoice' ? { invoice_id: c.id } : { entry_id: c.id }, q.data!.type === 'invoice' ? tr('الفاتورة صارت مدفوعة') : tr('انربط الإيصال'))}
              className="flex w-full items-center gap-3 rounded-2xl bg-white p-3 text-start ring-1 ring-gray-200 transition hover:shadow-[0_8px_20px_-12px_rgb(17_24_39/0.4)] active:scale-[0.99]">
              <span className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-brand-50 text-brand-600">{q.data!.type === 'invoice' ? <FileText className="icon-pop size-4.5" /> : <Receipt className="icon-pop size-4.5" />}</span>
              <span className="min-w-0 flex-1">
                <span className="block truncate font-semibold">{q.data!.type === 'invoice' ? `${c.number} · ${c.client || ''}` : c.vendor || tr('بدون اسم')}</span>
                <span className="block text-xs text-gray-500">{fmtDayMonth(c.date)}</span>
              </span>
              <Money cents={(c.total_cents ?? c.amount_cents) || 0} className={cx('font-bold', Math.abs((c.total_cents ?? c.amount_cents) || 0) === Math.abs(tx?.amount_cents || 0) && 'text-emerald-600')} />
            </button>
          ))}
          {tx && tx.amount_cents < 0 && (
            <Link to={`/entry/new?date=${tx.booking_date}&vendor=${encodeURIComponent(tx.counterparty)}&amount=${Math.abs(tx.amount_cents)}&method=bank`} onClick={onClose}
              className="mt-2 flex items-center justify-center gap-2 rounded-2xl border border-dashed border-gray-300 p-3 text-sm font-semibold text-brand-600">
              <Upload className="size-4" /> {tr('ارفع الإيصال هلأ')}
            </Link>
          )}
        </div>
      )}
    </Sheet>
  );
}

export default function BankPage() {
  const [sp, setSp] = useSearchParams();
  const ym = sp.get('month') || currentYm();
  const me = useMe();
  const qc = useQueryClient();
  const { run, busy } = useAsync();
  const { confirm } = useUi();
  const upload = useBankUpload();
  const [filter, setFilter] = useState<'all' | 'todo'>('all');
  const [linking, setLinking] = useState<Tx | null>(null);
  const q = useQuery<BankMonth>({ queryKey: ['bank', ym], queryFn: () => api(`/bank?month=${ym}`) });
  const go = (d: number) => setSp({ month: shiftYm(ym, d) }, { replace: true });
  const mayInvoices = me.can('invoices');

  const act = (t: Tx, body: Record<string, unknown>, ok: string) => run(async () => { await api(`/bank/${t.id}/link`, { body }); await qc.invalidateQueries(); }, ok);
  const ignore = async (t: Tx) => {
    const note = await confirm({ title: tr('هالمصروف ما بدو إيصال؟'), text: tr('مثلاً تحويل لحسابك الخاص أو رسوم البنك. المحاسب بيشوف ملاحظتك.'), input: { label: tr('ملاحظة (اختياري)'), placeholder: tr('مثلاً: سحب خاص') }, confirm: tr('تمام') });
    if (note === false) return;
    act(t, { ignore: true, note: note === 'ok' ? '' : note }, tr('انحفظ'));
  };

  const header = (
    <PageHeader back={`/month/${ym}`} title={tr('كشف البنك')} subtitle={ymLabel(ym)}
      actions={<Button size="sm" icon={<Upload className="size-4" />} onClick={upload.open}>{tr('ارفع كشف')}</Button>} />
  );
  const monthNav = (
    <div className="mb-4 flex items-center justify-between rounded-2xl bg-white p-1.5 shadow-[var(--shadow-card)]">
      <button type="button" onClick={() => go(-1)} className="flex size-9 items-center justify-center rounded-xl hover:bg-gray-100" aria-label={tr('الشهر السابق')}><ChevronRight className="size-5 rtl:rotate-0 ltr:rotate-180" /></button>
      <span className="font-bold">{ymLabel(ym)}</span>
      <button type="button" onClick={() => go(1)} className="flex size-9 items-center justify-center rounded-xl hover:bg-gray-100" aria-label={tr('الشهر الجاي')}><ChevronLeft className="size-5 rtl:rotate-0 ltr:rotate-180" /></button>
    </div>
  );
  if (q.isLoading) return <>{upload.input}{header}{monthNav}<Loading /></>;
  if (q.error || !q.data) return <>{upload.input}{header}{monthNav}<ErrorBox error={q.error} /></>;
  const { transactions, totals } = q.data;
  const shown = filter === 'todo' ? transactions.filter((t) => t.status === 'missing' || t.status === 'open') : transactions;

  return (
    <div className="animate-fade-up">
      {upload.input}
      {header}
      {monthNav}
      {!transactions.length ? (
        <Card className="p-2">
          <Empty icon={<Landmark className="size-6" />} title={tr('ما في حركات بنك لهالشهر')}
            text={tr('نزّل كشف الحساب من البنك أونلاين كملف CSV أو CAMT أو MT940 وارفعو هون. البرنامج بيعرف لحالو أي فاتورة اندفعت وأي مصروف ناقصو إيصال.')}
            action={<Button icon={<Upload className="size-4" />} onClick={upload.open}>{tr('ارفع ملف الكشف')}</Button>} />
          <div className="mx-3 mb-3 flex gap-2 rounded-2xl bg-sky-50 p-3 text-[13px] leading-relaxed text-sky-800">
            <Info className="mt-0.5 size-4 shrink-0" />
            <span>{tr('بالبنك أونلاين: الحساب ← الحركات ← تصدير أو تنزيل ← اختار CSV أو CAMT. ما منطلب كلمة سر البنك أبداً.')}</span>
          </div>
        </Card>
      ) : (
        <>
          <div className="mb-4 grid grid-cols-3 gap-2">
            <Card className="p-3"><div className="text-xs text-gray-500">{tr('دخل')}</div><Money cents={totals.in_cents} className="text-[15px] font-bold text-emerald-600" /></Card>
            <Card className="p-3"><div className="text-xs text-gray-500">{tr('طلع')}</div><Money cents={totals.out_cents} className="text-[15px] font-bold text-rose-600" /></Card>
            <Card className={cx('p-3', totals.missing > 0 && 'ring-1 ring-rose-200')}><div className="text-xs text-gray-500">{tr('إيصال ناقص')}</div><div className={cx('num text-[15px] font-bold', totals.missing ? 'text-rose-600' : 'text-emerald-600')}>{totals.missing}</div></Card>
          </div>
          <Segmented className="mb-3" size="sm" value={filter} onChange={setFilter}
            options={[{ value: 'all', label: tr('الكل ({0})', [totals.count]) }, { value: 'todo', label: tr('لازم شوف ({0})', [totals.missing + totals.open]) }]} />
          <Card className="divide-y divide-gray-100">
            {shown.map((t) => {
              const s = STATUS[t.status];
              const Icon = s.icon;
              return (
                <div key={t.id} className="p-3.5">
                  <div className="flex items-start gap-3">
                    <span className={cx('mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-xl', t.amount_cents > 0 ? 'bg-emerald-50 text-emerald-600' : 'bg-rose-50 text-rose-600')}>
                      <Icon className="icon-pop size-4.5" />
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate font-semibold text-gray-900" dir="auto">{t.counterparty || t.purpose || tr('بدون اسم')}</span>
                        <Money cents={t.amount_cents} sign className={cx('shrink-0 font-bold', t.amount_cents > 0 ? 'text-emerald-600' : 'text-gray-900')} />
                      </div>
                      {t.purpose && t.counterparty && <div className="line-clamp-1 text-xs text-gray-500" dir="auto">{t.purpose}</div>}
                      <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-xs">
                        <span className="text-gray-400">{fmtDayMonth(t.booking_date)}</span>
                        <Badge tone={s.tone}>{s.label}</Badge>
                        {t.invoice?.id && <Link to={`/invoices/${t.invoice.id}`} className="font-semibold text-brand-600">{t.invoice.number}</Link>}
                        {t.entry && <Link to={`/entry/${t.entry.id}`} className="truncate font-semibold text-brand-600">{t.entry.vendor || tr('الإيصال')}</Link>}
                        {t.note && <span className="text-gray-500">· {t.note}</span>}
                      </div>
                      {t.suggestion && mayInvoices && (
                        <button type="button" disabled={busy} onClick={() => act(t, { invoice_id: t.suggestion!.id }, tr('الفاتورة صارت مدفوعة'))}
                          className="mt-2 flex w-full items-center gap-2 rounded-xl bg-amber-50 px-3 py-2 text-start text-[13px] text-amber-900 ring-1 ring-amber-200 transition hover:bg-amber-100 active:scale-[0.99]">
                          <Link2 className="icon-pop size-4 shrink-0" />
                          <span className="min-w-0 flex-1 leading-snug">{tr('يمكن الفاتورة {0} من {1}؟', [t.suggestion.number, t.suggestion.client || '—'])}</span>
                          <span className="font-bold">{tr('أكّد')}</span>
                        </button>
                      )}
                      <div className="mt-2 flex flex-wrap gap-1.5">
                        {(t.status === 'missing' || t.status === 'open') && (t.amount_cents < 0 || mayInvoices) && (
                          <Button size="sm" variant="secondary" icon={<Link2 className="size-3.5" />} onClick={() => setLinking(t)}>{t.amount_cents > 0 ? tr('اختار فاتورة') : tr('اختار إيصال')}</Button>
                        )}
                        {t.status === 'missing' && <Button size="sm" variant="ghost" icon={<EyeOff className="size-3.5" />} onClick={() => ignore(t)}>{tr('ما بدو إيصال')}</Button>}
                        {(t.status === 'receipt' || t.status === 'ignored' || (t.status === 'invoice' && t.matched_by === 'manual')) && (
                          <Button size="sm" variant="ghost" icon={<Undo2 className="size-3.5" />} onClick={() => act(t, { clear: true }, tr('انشال الربط'))}>{tr('شيل الربط')}</Button>
                        )}
                      </div>
                    </div>
                  </div>
                </div>
              );
            })}
            {!shown.length && <p className="p-6 text-center text-sm text-gray-500">{tr('كل شي مرتّب بهالشهر 👌')}</p>}
          </Card>
          {totals.missing > 0 && (
            <p className="mt-3 flex gap-2 text-[13px] text-gray-500"><Info className="mt-0.5 size-4 shrink-0" />{tr('الحركات بدون إيصال بتطلع بملف المحاسب كقائمة، مشان ما يسألك عنها وحدة وحدة.')}</p>
          )}
          <div className="mt-4 text-center">
            <Link to={`/month/${ym}/bank`} className="inline-flex items-center gap-1.5 text-sm font-semibold text-gray-500 hover:text-brand-600"><FileText className="size-4" /> {tr('ملفات الكشف الأصلية')}</Link>
          </div>
        </>
      )}
      <LinkSheet tx={linking} onClose={() => setLinking(null)} />
    </div>
  );
}

