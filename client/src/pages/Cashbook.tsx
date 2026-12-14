// The cash book: cash in and out, the balance after every line, never below zero, never changed afterwards
// (a mistake gets a counter-entry with its reason), and the day closed with the counted cash.
import React, { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronLeft, ChevronRight, ArrowDownLeft, ArrowUpRight, Lock, Undo2, Download, Wallet, FileSpreadsheet, Info } from 'lucide-react';
import { api, downloadFrom } from '../lib/api';
import type { CashLine, CashMonth } from '../lib/types';
import { currentYm, shiftYm, ymLabel, fmtDate, fmtEur, todayIso, parseAmount } from '../lib/format';
import { Badge, Button, Card, Empty, ErrorBox, Field, Loading, Money, PageHeader, Segmented, Sheet, cx, useUi } from '../components/ui';
import { tr } from '../lib/i18n';
import { useMe } from '../lib/perm';

export const CASH_CAT: Record<string, string> = {
  sale: tr('مبيعات اليوم'), bank_withdrawal: tr('سحب من البنك للصندوق'), private_in: tr('مصاري خاصة للصندوق'), other_in: tr('دخل تاني'),
  purchase: tr('شراء بضاعة'), expense: tr('مصروف للشغل'), bank_deposit: tr('إيداع بالبنك'), private_out: tr('سحب خاص'), wages: tr('أجرة أو راتب'), other_out: tr('صرف تاني'),
};

export default function CashbookPage() {
  const [sp, setSp] = useSearchParams();
  const ym = sp.get('month') || currentYm();
  const me = useMe();
  const q = useQuery<CashMonth>({ queryKey: ['cashbook', ym], queryFn: () => api(`/cashbook?month=${ym}`) });
  const [adding, setAdding] = useState<null | 'in' | 'out' | 'opening'>(null);
  const [closing, setClosing] = useState(false);
  const [rev, setRev] = useState<CashLine | null>(null);
  const { toast } = useUi();
  const go = (d: number) => setSp({ month: shiftYm(ym, d) }, { replace: true });
  const ro = me.readOnly;
  const d = q.data;

  return (
    <div className="animate-fade-up">
      <PageHeader title={tr('دفتر الصندوق')} subtitle={d ? <>{tr('بالصندوق هلأ:')} <Money cents={d.balance_cents} className="font-semibold text-gray-700" /></> : undefined} />
      <div className="mb-4 flex items-center justify-between rounded-2xl bg-white p-1.5 ring-1 ring-gray-100 shadow-[0_6px_18px_-12px_rgb(17_24_39/0.35)]">
        <button type="button" onClick={() => go(-1)} className="icon-pop rounded-xl p-2 hover:bg-gray-100" aria-label={tr('الشهر الماضي')}><ChevronRight className="flip-ltr size-5" /></button>
        <span className="font-bold text-gray-800">{ymLabel(ym)}</span>
        <button type="button" onClick={() => go(1)} className="icon-pop rounded-xl p-2 hover:bg-gray-100" aria-label={tr('الشهر الجاي')}><ChevronLeft className="flip-ltr size-5" /></button>
      </div>

      {q.isLoading ? <Loading /> : q.error ? <ErrorBox error={q.error} /> : d && (
        <>
          {!d.started && !ro ? (
            <Card className="mb-4 space-y-3 p-5 text-center">
              <span className="icon-pop mx-auto flex size-14 items-center justify-center rounded-2xl bg-emerald-50 text-emerald-600"><Wallet className="size-7" /></span>
              <div className="font-bold text-gray-900">{tr('ابدأ دفتر الصندوق')}</div>
              <p className="text-sm text-gray-600">{tr('اكتب قديش في كاش بالصندوق اليوم. هاد الرصيد الأول، وبعدين كل دخل وصرف بينكتب تحته.')}</p>
              <Button icon={<Wallet className="size-5" />} onClick={() => setAdding('opening')}>{tr('الرصيد الأول')}</Button>
            </Card>
          ) : null}

          <div className="mb-4 grid grid-cols-3 gap-2">
            <Tile label={tr('أول الشهر')} cents={d.opening_cents} />
            <Tile label={tr('دخل')} cents={d.in_cents} tone="text-emerald-700" />
            <Tile label={tr('صرف')} cents={-d.out_cents} tone="text-rose-700" />
          </div>

          {!ro && d.started && (
            <div className="mb-4 grid grid-cols-3 gap-2">
              <Button variant="success" icon={<ArrowDownLeft className="size-5" />} onClick={() => setAdding('in')}>{tr('دخل')}</Button>
              <Button variant="danger" icon={<ArrowUpRight className="size-5" />} onClick={() => setAdding('out')}>{tr('صرف')}</Button>
              <Button variant="secondary" icon={<Lock className="size-5" />} onClick={() => setClosing(true)}>{tr('إقفال')}</Button>
            </div>
          )}

          {d.closedUntil && <div className="mb-3 flex items-center gap-2 px-1 text-xs text-gray-500"><Lock className="size-3.5" />{tr('مقفول لحد')} <span className="num">{fmtDate(d.closedUntil)}</span></div>}

          {!d.lines.length ? (
            <Card><Empty icon={<Wallet className="size-6" />} title={tr('ما في حركات بهالشهر')} /></Card>
          ) : (
            <Card className="divide-y divide-gray-100">
              {[...d.lines].reverse().map((l) => (
                <div key={l.id} className={cx('flex items-center gap-3 p-3.5', (l.kind === 'reversal' || !!l.reversed_by_id) && 'bg-gray-50/80')}>
                  <span className={cx('icon-pop flex size-10 shrink-0 items-center justify-center rounded-xl', l.amount_cents >= 0 ? 'bg-emerald-50 text-emerald-600' : 'bg-rose-50 text-rose-600')}>
                    {l.kind === 'reversal' ? <Undo2 className="size-5" /> : l.amount_cents >= 0 ? <ArrowDownLeft className="size-5" /> : <ArrowUpRight className="size-5" />}
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className={cx('truncate font-semibold text-gray-900', !!l.reversed_by_id && 'line-through decoration-gray-400')}>{l.description}</div>
                    <div className="truncate text-xs text-gray-500"><span className="num">#{l.number}</span> · {fmtDate(l.date)} · {l.kind === 'opening' ? tr('الرصيد الأول') : l.kind === 'reversal' ? tr('إلغاء') : CASH_CAT[l.category] || l.category}{l.receipt_no ? ` · ${l.receipt_no}` : ''}</div>
                    {l.reason && <div className="truncate text-xs text-amber-700">{l.reason}</div>}
                  </div>
                  <div className="flex flex-col items-end gap-0.5">
                    <Money cents={l.amount_cents} sign className={cx('font-bold', l.amount_cents >= 0 ? 'text-emerald-700' : 'text-rose-700')} />
                    <span className="num text-[11px] text-gray-400">{fmtEur(l.balance_cents)}</span>
                    {!ro && l.kind !== 'reversal' && l.kind !== 'opening' && !l.reversed_by_id && <button type="button" className="text-[11px] font-semibold text-gray-500 hover:text-rose-600" onClick={() => setRev(l)}>{tr('غلط؟')}</button>}
                  </div>
                </div>
              ))}
            </Card>
          )}

          <div className="mt-4 grid grid-cols-2 gap-2">
            <Button variant="secondary" icon={<Download className="size-5" />} onClick={() => downloadFrom(`/cashbook/export.pdf?month=${ym}&download=1`, `Kassenbuch_${ym}.pdf`).catch((e) => toast(e.message, 'error'))}>PDF</Button>
            <Button variant="secondary" icon={<FileSpreadsheet className="size-5" />} onClick={() => downloadFrom(`/cashbook/export.csv?month=${ym}`, `Kassenbuch_${ym}.csv`).catch((e) => toast(e.message, 'error'))}>CSV</Button>
          </div>
          <div className="mt-4 flex gap-2 px-1 text-xs leading-relaxed text-gray-500"><Info className="mt-0.5 size-4 shrink-0" /><p>{tr('دفتر الصندوق بيوصل للمحاسب مع ملف الشهر. الإيصالات والفواتير بتضل بمكانها، والدفتر ما بينحسب مرتين بالربح.')}</p></div>
        </>
      )}

      {adding && <AddSheet kind={adding} categories={d?.categories} onClose={() => setAdding(null)} />}
      {closing && d && <CloseSheet balance={d.balance_cents} onClose={() => setClosing(false)} />}
      {rev && <ReverseSheet line={rev} onClose={() => setRev(null)} />}
    </div>
  );
}

function Tile({ label, cents, tone }: { label: string; cents: number; tone?: string }) {
  return (
    <Card className="p-3 text-center">
      <div className="text-xs text-gray-500">{label}</div>
      <Money cents={cents} className={cx('text-[15px] font-bold', tone)} />
    </Card>
  );
}

function AddSheet({ kind, categories, onClose }: { kind: 'in' | 'out' | 'opening'; categories?: { in: string[]; out: string[] }; onClose: () => void }) {
  const qc = useQueryClient();
  const { toast } = useUi();
  const today = todayIso();
  const [f, setF] = useState({ date: today, amount: '', category: kind === 'in' ? 'sale' : 'expense', description: '', counterparty: '', receipt_no: '', vat_rate: '' });
  const [busy, setBusy] = useState(false);
  const cats = kind === 'in' ? categories?.in || [] : categories?.out || [];
  const save = async () => {
    if (kind !== 'opening' && !(parseAmount(f.amount) ?? 0)) return toast(tr('اكتب المبلغ'), 'error');
    setBusy(true);
    try {
      await api('/cashbook', { body: { ...f, kind, amount: f.amount.replace(',', '.') } });
      qc.invalidateQueries({ queryKey: ['cashbook'] });
      toast(tr('انكتبت ✓'));
      onClose();
    } catch (e: any) { toast(e.message, 'error'); } finally { setBusy(false); }
  };
  return (
    <Sheet open onClose={onClose} title={kind === 'opening' ? tr('الرصيد الأول') : kind === 'in' ? tr('كاش دخل') : tr('كاش طلع')}
      footer={<Button block size="lg" variant={kind === 'out' ? 'danger' : 'success'} loading={busy} onClick={save}>{tr('سجّل')}</Button>}>
      <div className="space-y-3 pt-1">
        <div className="grid grid-cols-2 gap-3">
          <Field label={tr('المبلغ')}><input autoFocus className="field num text-lg font-bold" inputMode="decimal" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} placeholder="0,00" /></Field>
          <Field label={tr('التاريخ')}><input type="date" className="field" max={today} value={f.date} onChange={(e) => setF({ ...f, date: e.target.value })} /></Field>
        </div>
        {kind !== 'opening' && (
          <>
            <div className="flex flex-wrap gap-1.5">
              {cats.map((c) => (
                <button key={c} type="button" onClick={() => setF({ ...f, category: c })}
                  className={cx('rounded-full px-3 py-1.5 text-sm font-semibold transition', f.category === c ? 'bg-brand-600 text-white' : 'bg-gray-100 text-gray-700 hover:bg-gray-200')}>{CASH_CAT[c] || c}</button>
              ))}
            </div>
            <Field label={tr('شو هي؟')}><input className="field" dir="auto" value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} placeholder={kind === 'in' ? tr('مثلاً: مبيعات الصبح') : tr('مثلاً: قهوة وحليب')} /></Field>
            <div className="grid grid-cols-2 gap-3">
              <Field label={tr('من مين / لمين')}><input className="field" dir="auto" value={f.counterparty} onChange={(e) => setF({ ...f, counterparty: e.target.value })} /></Field>
              <Field label={tr('رقم الإيصال')}><input className="field" dir="ltr" value={f.receipt_no} onChange={(e) => setF({ ...f, receipt_no: e.target.value })} /></Field>
            </div>
          </>
        )}
      </div>
    </Sheet>
  );
}

function CloseSheet({ balance, onClose }: { balance: number; onClose: () => void }) {
  const qc = useQueryClient();
  const { toast } = useUi();
  const [date, setDate] = useState(todayIso());
  const [counted, setCounted] = useState('');
  const [mode, setMode] = useState<'count' | 'skip'>('count');
  const [busy, setBusy] = useState(false);
  const diff = counted ? (parseAmount(counted) ?? 0) - balance : 0;
  const save = async () => {
    setBusy(true);
    try {
      await api('/cashbook/close', { body: { date, ...(mode === 'count' && counted ? { counted: counted.replace(',', '.') } : {}) } });
      qc.invalidateQueries({ queryKey: ['cashbook'] });
      toast(tr('انقفل اليوم ✓'));
      onClose();
    } catch (e: any) { toast(e.message, 'error'); } finally { setBusy(false); }
  };
  return (
    <Sheet open onClose={onClose} title={tr('اقفل اليوم')} footer={<Button block size="lg" icon={<Lock className="size-5" />} loading={busy} disabled={mode === 'count' && !!counted && diff !== 0} onClick={save}>{tr('اقفل')}</Button>}>
      <div className="space-y-3 pt-1">
        <p className="text-sm text-gray-600">{tr('بعد الإقفال ما بتقدر تضيف حركات لهاليوم أو قبلو. هيك بيطلب مكتب الضرائب.')}</p>
        <Field label={tr('لغاية يوم')}><input type="date" className="field" max={todayIso()} value={date} onChange={(e) => setDate(e.target.value)} /></Field>
        <Segmented<'count' | 'skip'> size="sm" value={mode} onChange={setMode} options={[{ value: 'count', label: tr('عدّيت الكاش') }, { value: 'skip', label: tr('بدون عدّ') }]} />
        {mode === 'count' && (
          <Field label={tr('قديش في كاش بالصندوق فعلاً؟')} hint={<>{tr('بالدفتر:')} <span className="num">{fmtEur(balance)}</span></>}>
            <input className="field num text-lg font-bold" inputMode="decimal" value={counted} onChange={(e) => setCounted(e.target.value)} placeholder="0,00" />
          </Field>
        )}
        {mode === 'count' && counted && diff !== 0 && (
          <div className="rounded-xl bg-amber-50 p-3 text-sm text-amber-900">
            <Badge tone="amber">{fmtEur(diff)}</Badge> {tr('في فرق. سجّل الفرق كدخل أو صرف (مثلاً «فرق الصندوق») وبعدين اقفل.')}
          </div>
        )}
      </div>
    </Sheet>
  );
}

function ReverseSheet({ line, onClose }: { line: CashLine; onClose: () => void }) {
  const qc = useQueryClient();
  const { toast } = useUi();
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    try {
      await api(`/cashbook/${line.id}/reverse`, { body: { reason } });
      qc.invalidateQueries({ queryKey: ['cashbook'] });
      toast(tr('انلغت الحركة بحركة عكسية'));
      onClose();
    } catch (e: any) { toast(e.message, 'error'); } finally { setBusy(false); }
  };
  return (
    <Sheet open onClose={onClose} title={tr('إلغاء حركة')} footer={<Button block size="lg" variant="danger" icon={<Undo2 className="size-5" />} loading={busy} disabled={reason.trim().length < 3} onClick={save}>{tr('ألغيها')}</Button>}>
      <div className="space-y-3 pt-1">
        <div className="rounded-2xl bg-gray-50 p-3 text-sm"><span className="num">#{line.number}</span> · {line.description} · <Money cents={line.amount_cents} sign className="font-bold" /></div>
        <p className="text-sm text-gray-600">{tr('الحركة الغلط بتضل مكتوبة، وبتنكتب حركة عكسية اليوم بنفس المبلغ. هيك القانون.')}</p>
        <Field label={tr('ليش؟')}><input autoFocus className="field" dir="auto" value={reason} onChange={(e) => setReason(e.target.value)} placeholder={tr('مثلاً: انكتبت مرتين')} /></Field>
      </div>
    </Sheet>
  );
}
