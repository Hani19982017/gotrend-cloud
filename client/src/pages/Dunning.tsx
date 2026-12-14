// Payment reminders: the list of unpaid invoices whose next letter is ready, and the sheet that writes the letter —
// a friendly reminder, then the first and second dunning letter with fees and default interest — and sends it.
import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { BellRing, Download, Send, Eye, CheckCheck, Mail, Settings as SettingsIcon, Clock, Info, PenLine } from 'lucide-react';
import { api, apiBlob, downloadFrom } from '../lib/api';
import type { DunningLetter, DunningPlan, DunningState, InvoiceListItem } from '../lib/types';
import { clientName, fmtDate, fmtEur, parseAmount, centsToInput } from '../lib/format';
import { Badge, Button, Card, Empty, ErrorBox, Field, Loading, Money, PageHeader, Segmented, Sheet, cx, useUi } from '../components/ui';
import PdfPreview from '../components/PdfPreview';
import { tr } from '../lib/i18n';
import { useMe } from '../lib/perm';

export const LEVEL_LABEL: Record<1 | 2 | 3, string> = { 1: tr('تذكير بالدفع'), 2: tr('الإنذار الأول'), 3: tr('الإنذار التاني') };
const LEVEL_TONE: Record<1 | 2 | 3, 'blue' | 'amber' | 'red'> = { 1: 'blue', 2: 'amber', 3: 'red' };

type Row = Pick<InvoiceListItem, 'id' | 'number' | 'client' | 'issue_date' | 'due_date' | 'total_cents'> & DunningState;
type Overview = { invoices: Row[]; ready: number; mailReady: boolean };
type Detail = { state: DunningState; letter: DunningPlan | null; mail?: { to: string; subject: string; text: string }; letters: DunningLetter[]; mailReady: boolean };

export default function DunningPage() {
  const q = useQuery<Overview>({ queryKey: ['dunning'], queryFn: () => api('/dunning') });
  const [open, setOpen] = useState<number | null>(null);
  const me = useMe();
  const ready = (q.data?.invoices || []).filter((r) => r.ready);
  const waiting = (q.data?.invoices || []).filter((r) => !r.ready);
  return (
    <div className="animate-fade-up">
      <PageHeader back="/invoices" title={tr('التذكير بالدفع')} subtitle={tr('الفواتير اللي ما اندفعت، والرسالة الجاية لكل وحدة')} />
      <Card className="mb-4 flex gap-3 p-4 text-sm leading-relaxed text-gray-600">
        <Info className="icon-pop mt-0.5 size-5 shrink-0 text-brand-600" />
        <p>{tr('أول شي تذكير لطيف بعد أسبوع من الاستحقاق، بعدين الإنذار الأول مع رسوم، وبعدين الإنذار التاني مع رسوم وفايدة التأخير. البرنامج بيجهّز كل رسالة بوقتها، وإنت بتبعتها بكبسة.')}</p>
      </Card>
      {q.isLoading ? <Loading /> : q.error ? <ErrorBox error={q.error} /> : !q.data?.invoices.length ? (
        <Card><Empty icon={<CheckCheck className="size-6" />} title={tr('ما في فواتير متأخرة')} text={tr('كل الفواتير اندفعت أو لسا ما إجا موعدها.')} /></Card>
      ) : (
        <>
          {ready.length > 0 && (
            <section className="mb-6">
              <h2 className="mb-2 px-1 text-[15px] font-bold text-gray-800">{tr('جاهزة للإرسال')} <span className="num text-gray-400">{ready.length}</span></h2>
              <Card className="divide-y divide-gray-100">{ready.map((r) => <DunRow key={r.id} r={r} onOpen={() => setOpen(r.id)} readOnly={me.readOnly} />)}</Card>
            </section>
          )}
          {waiting.length > 0 && (
            <section>
              <h2 className="mb-2 px-1 text-[15px] font-bold text-gray-800">{tr('بانتظار المهلة')}</h2>
              <Card className="divide-y divide-gray-100">{waiting.map((r) => <DunRow key={r.id} r={r} onOpen={() => setOpen(r.id)} readOnly={me.readOnly} />)}</Card>
            </section>
          )}
        </>
      )}
      {open && <DunningSheet invoiceId={open} onClose={() => setOpen(null)} />}
    </div>
  );
}

function DunRow({ r, onOpen, readOnly }: { r: Row; onOpen: () => void; readOnly?: boolean }) {
  return (
    <div className="flex items-center gap-3 p-3.5">
      <Link to={`/invoices/${r.id}`} className="min-w-0 flex-1">
        <div className="truncate font-semibold text-gray-900">{clientName(r.client)}</div>
        <div className="truncate text-xs text-gray-500"><span className="num">{r.number}</span> · {tr('متأخرة {0} يوم', [r.overdueDays])}</div>
        <div className="mt-1 flex flex-wrap gap-1">
          {r.lastLevel > 0 && <Badge tone={LEVEL_TONE[r.lastLevel as 1 | 2 | 3]}>{tr('آخر شي:')} {LEVEL_LABEL[r.lastLevel as 1 | 2 | 3]}</Badge>}
          {r.nextLevel ? (r.ready ? <Badge tone="green">{tr('جاهز:')} {LEVEL_LABEL[r.nextLevel]}</Badge> : <Badge tone="gray"><Clock className="me-1 inline size-3" />{fmtDate(r.nextAt)}</Badge>) : <Badge tone="red">{tr('انبعتت كل الرسائل')}</Badge>}
        </div>
      </Link>
      <div className="flex flex-col items-end gap-1.5">
        <Money cents={r.total_cents} className="font-bold" />
        {!readOnly && r.nextLevel && <Button size="sm" variant={r.ready ? 'primary' : 'secondary'} icon={<BellRing className="size-4" />} onClick={onOpen}>{tr('جهّز')}</Button>}
      </div>
    </div>
  );
}

/** The card on an invoice's own page: where the reminders stand, the letters written, the button for the next one. */
export function DunningCard({ letters, overdue, onOpen, readOnly }: { letters: DunningLetter[]; overdue: boolean; onOpen: () => void; readOnly?: boolean }) {
  const { toast } = useUi();
  if (!overdue && !letters.length) return null;
  const last = letters[letters.length - 1];
  return (
    <Card className={cx('space-y-2.5 p-4', overdue ? 'border-rose-200 bg-rose-50/40' : '')}>
      <div className="flex items-center gap-2.5">
        <span className="icon-pop flex size-10 shrink-0 items-center justify-center rounded-2xl bg-rose-600 text-white shadow-[0_8px_18px_-10px_rgb(225_29_72/0.9)]"><BellRing className="size-5" /></span>
        <div className="min-w-0 flex-1">
          <div className="font-bold text-gray-900">{tr('التذكير بالدفع')}</div>
          <div className="text-xs text-gray-600">{last ? `${LEVEL_LABEL[last.level]} · ${fmtDate(last.letter_date)}` : tr('لسا ما انبعت شي')}</div>
        </div>
      </div>
      {letters.length > 0 && (
        <div className="space-y-1.5">
          {letters.map((l) => (
            <div key={l.id} className="flex items-center gap-2 rounded-xl bg-white px-3 py-2 text-sm ring-1 ring-gray-100">
              <Badge tone={LEVEL_TONE[l.level]}>{LEVEL_LABEL[l.level]}</Badge>
              <span className="num text-xs text-gray-500">{fmtDate(l.letter_date)}</span>
              {l.sent_at ? <CheckCheck className="size-4 text-emerald-600" /> : null}
              <Money cents={l.open_cents} className="ms-auto text-sm font-semibold" />
              <button type="button" className="icon-pop rounded-lg p-1 text-gray-500 hover:bg-gray-100" title={tr('تحميل PDF')} onClick={() => downloadFrom(`/dunning/${l.id}/pdf?download=1`, `Mahnung_${l.id}.pdf`).catch((e) => toast(e.message, 'error'))}><Download className="size-4" /></button>
            </div>
          ))}
        </div>
      )}
      {overdue && !readOnly && (!last || last.level < 3) && (
        <Button block icon={<BellRing className="size-5" />} onClick={onOpen}>{last ? tr('جهّز الرسالة الجاية') : tr('جهّز رسالة التذكير')}</Button>
      )}
    </Card>
  );
}

/** Writes the next letter: level, business or private customer, fee, texts; preview; then download or send. */
export function DunningSheet({ invoiceId, onClose }: { invoiceId: number; onClose: () => void }) {
  const qc = useQueryClient();
  const { toast } = useUi();
  const [level, setLevel] = useState<1 | 2 | 3 | null>(null);
  const [business, setBusiness] = useState<boolean | null>(null);
  const q = useQuery<Detail>({
    queryKey: ['dunning-one', invoiceId, level, business],
    queryFn: () => api(`/dunning/invoice/${invoiceId}?${new URLSearchParams({ ...(level ? { level: String(level) } : {}), ...(business === null ? {} : { business: business ? '1' : '0' }) })}`),
  });
  const [fee, setFee] = useState('');
  const [intro, setIntro] = useState('');
  const [outro, setOutro] = useState('');
  const [mail, setMail] = useState<{ to: string; subject: string; text: string } | null>(null);
  const [preview, setPreview] = useState<Blob | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [editTexts, setEditTexts] = useState(false);

  const plan = q.data?.letter;
  useEffect(() => {
    if (!plan) return;
    setLevel((l) => l ?? plan.level);
    setBusiness((b) => b ?? plan.business);
    setFee(centsToInput(plan.fee_cents));
    setIntro(plan.intro);
    setOutro(plan.outro);
    if (q.data?.mail) setMail(q.data.mail);
    setPreview(null);
  }, [plan?.level, plan?.business, plan?.fee_cents]); // eslint-disable-line react-hooks/exhaustive-deps

  const body = () => ({ level: plan!.level, business: !!business, fee_cents: parseAmount(fee) ?? 0, intro, outro });
  const doPreview = async () => {
    setBusy('preview');
    try { setPreview(await apiBlob(`/dunning/invoice/${invoiceId}/preview`, { body: body() })); } catch (e: any) { toast(e.message, 'error'); } finally { setBusy(null); }
  };
  const write = async (send: boolean) => {
    setBusy(send ? 'send' : 'write');
    try {
      const r = await api<{ dunning: DunningLetter; sent: { to: string[] } | null }>(`/dunning/invoice/${invoiceId}`, { body: { ...body(), ...(send && mail ? { send: true, ...mail } : {}) } });
      if (!send) await downloadFrom(`/dunning/${r.dunning.id}/pdf?download=1`, `Mahnung_${r.dunning.id}.pdf`);
      toast(send ? tr('انبعتت الرسالة ✓') : tr('انكتبت الرسالة ونزلت ✓'));
      qc.invalidateQueries({ queryKey: ['dunning'] });
      qc.invalidateQueries({ queryKey: ['invoice', String(invoiceId)] });
      onClose();
    } catch (e: any) {
      toast(e.message, 'error');
    } finally {
      setBusy(null);
    }
  };

  const st = q.data?.state;
  const levels = ([1, 2, 3] as const).filter((l) => !st || l > st.lastLevel);
  return (
    <Sheet open wide onClose={onClose} title={plan ? LEVEL_LABEL[plan.level] : tr('التذكير بالدفع')}
      footer={plan && (
        <div className="grid grid-cols-2 gap-2">
          <Button variant="secondary" icon={<Download className="size-5" />} loading={busy === 'write'} onClick={() => write(false)}>{tr('اكتب ونزّل PDF')}</Button>
          {q.data?.mailReady
            ? <Button icon={<Send className="size-5" />} loading={busy === 'send'} disabled={!mail?.to} onClick={() => write(true)}>{tr('اكتب وابعت')}</Button>
            : <Link to="/settings/email" className="contents"><Button variant="soft" icon={<SettingsIcon className="size-5" />}>{tr('ربط الإيميل')}</Button></Link>}
        </div>
      )}>
      {q.isLoading && !plan ? <Loading /> : q.error ? <ErrorBox error={q.error} /> : !plan ? (
        <Empty icon={<CheckCheck className="size-6" />} title={tr('انبعتت كل الرسائل')} text={tr('بعد الإنذار التاني، الخطوة الجاية برّا البرنامج (محامي أو مكتب تحصيل).')} />
      ) : (
        <div className="space-y-4 pt-1">
          {levels.length > 1 && (
            <Segmented<string> value={String(level ?? plan.level)} onChange={(v) => { setLevel(Number(v) as 1 | 2 | 3); setPreview(null); }}
              options={levels.map((l) => ({ value: String(l), label: LEVEL_LABEL[l] }))} />
          )}
          <Segmented<string> size="sm" value={(business ?? plan.business) ? 'b' : 'p'} onChange={(v) => setBusiness(v === 'b')}
            options={[{ value: 'b', label: tr('الزبون شركة') }, { value: 'p', label: tr('الزبون شخص عادي') }]} />

          <div className="rounded-2xl bg-gray-50 p-3.5 text-sm">
            <Line label={tr('الفاتورة')} cents={plan.invoice_cents} />
            {plan.earlier_fees_cents > 0 && <Line label={tr('رسوم الرسائل اللي قبل')} cents={plan.earlier_fees_cents} />}
            <div className="flex items-center justify-between gap-3 py-1">
              <span className="text-gray-600">{tr('رسوم هالرسالة')}</span>
              <input className="field num !h-9 !w-28 text-end" inputMode="decimal" value={fee} onChange={(e) => { setFee(e.target.value); setPreview(null); }} placeholder="0,00" />
            </div>
            {plan.flat_cents > 0 && <Line label={tr('مبلغ التأخير الثابت للشركات')} cents={plan.flat_cents} />}
            {plan.interest_cents > 0 && <Line label={tr('فايدة التأخير {0} لـ {1} يوم', [`${String(plan.interest_rate).replace('.', ',')} %`, plan.interest_days])} cents={plan.interest_cents} />}
            <div className="mt-1.5 flex items-center justify-between border-t border-gray-200 pt-2 font-bold">
              <span>{tr('المطلوب')}</span><span className="num">{fmtEur(plan.invoice_cents + plan.earlier_fees_cents + (parseAmount(fee) ?? 0) + plan.flat_cents + plan.interest_cents)}</span>
            </div>
            <div className="mt-1 text-xs text-gray-500">{tr('لازم يدفع لغاية')} <span className="num">{fmtDate(plan.deadline)}</span></div>
          </div>

          <button type="button" className="flex items-center gap-1.5 text-sm font-semibold text-brand-600" onClick={() => setEditTexts((x) => !x)}><PenLine className="size-4" />{tr('عدّل نص الرسالة')}</button>
          {editTexts && (
            <div className="space-y-3">
              <Field label={tr('قبل الجدول')} hint={tr('الرسالة بالألماني للزباين الألمان وبالإنكليزي للباقي. التحية بتنحط لحالها.')}><textarea className="field min-h-[6rem]" dir="ltr" value={intro} onChange={(e) => { setIntro(e.target.value); setPreview(null); }} /></Field>
              <Field label={tr('بعد الجدول')}><textarea className="field min-h-[5rem]" dir="ltr" value={outro} onChange={(e) => { setOutro(e.target.value); setPreview(null); }} /></Field>
            </div>
          )}

          {q.data?.mailReady && mail && (
            <div className="space-y-3 rounded-2xl ring-1 ring-gray-100 p-3">
              <div className="flex items-center gap-2 text-sm font-bold text-gray-800"><Mail className="size-4.5 text-brand-600" />{tr('الإيميل')}</div>
              <Field label={tr('إلى')}><input className="field" dir="ltr" value={mail.to} onChange={(e) => setMail({ ...mail, to: e.target.value })} placeholder="kunde@firma.de" /></Field>
              <Field label={tr('الموضوع')}><input className="field" dir="auto" value={mail.subject} onChange={(e) => setMail({ ...mail, subject: e.target.value })} /></Field>
              <Field label={tr('نص الإيميل')} hint={tr('الرسالة والفاتورة بيترفقوا تلقائياً')}><textarea className="field min-h-[9rem]" dir="auto" value={mail.text} onChange={(e) => setMail({ ...mail, text: e.target.value })} /></Field>
            </div>
          )}

          <Button variant="secondary" block icon={<Eye className="size-5" />} loading={busy === 'preview'} onClick={doPreview}>{tr('شوف الرسالة قبل')}</Button>
          {preview && <div className="rounded-2xl bg-gray-100 p-2"><PdfPreview blob={preview} /></div>}
          <p className="text-xs leading-relaxed text-gray-500">{tr('فايدة التأخير بألمانيا: السعر الأساسي + ٥ نقاط للأشخاص و + ٩ للشركات. السعر الأساسي بيتغير كل ٦ شهور، وبتعدّله من الإعدادات ← تصميم الفاتورة.')}</p>
        </div>
      )}
    </Sheet>
  );
}

function Line({ label, cents }: { label: string; cents: number }) {
  return <div className="flex items-center justify-between gap-3 py-1"><span className="text-gray-600">{label}</span><Money cents={cents} className="font-semibold" /></div>;
}
