import React, { useEffect, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Sparkles, Languages, MessageCircle, Pencil, Trash2, CheckCircle2, Ban, Send, Copy, RefreshCw, Download, CalendarClock, Bell, PenLine, Mail, TriangleAlert,
} from 'lucide-react';
import { api, apiBlob, downloadFrom } from '../lib/api';
import type { AuthState, SmartDoc } from '../lib/types';
import { Badge, Button, Card, ErrorBox, Field, Loading, PageHeader, Segmented, Sheet, cx, useAsync, useUi } from '../components/ui';
import PdfPreview from '../components/PdfPreview';
import Markdown from '../components/Markdown';
import { DOC_META, keyDate } from './Documents';
import { ReminderSheet } from './Reminders';
import { fmtDate, fmtEur, centsToInput, currencySymbol } from '../lib/format';
import { tr, lang, ALL_LANGS } from '../lib/i18n';
import { syncNativeAlarms } from '../lib/native';
import { useMe } from '../lib/perm';
import { ComposeSheet } from './Mail';

// Every language the app speaks, plus three more that people here often read (the server knows the same list)
const TARGETS: { value: string; label: string }[] = [
  ...ALL_LANGS.map((l) => ({ value: l.value as string, label: l.label })),
  { value: 'ru', label: 'Русский' }, { value: 'fa', label: 'فارسی' }, { value: 'ku', label: 'Kurdî' },
];

function Fact({ label, value }: { label: string; value: React.ReactNode }) {
  if (value === null || value === undefined || value === '') return null;
  return (
    <div className="rounded-2xl bg-gray-50 px-3.5 py-2.5">
      <div className="text-xs font-semibold text-gray-500">{label}</div>
      <div className="mt-0.5 font-semibold text-gray-900">{value}</div>
    </div>
  );
}

function Preview({ doc }: { doc: SmartDoc }) {
  const isPdf = doc.mime === 'application/pdf';
  const [blob, setBlob] = useState<Blob | null>(null);
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!doc.hasFile) return;
    let gone = false;
    let objectUrl: string | null = null;
    apiBlob(`/documents/${doc.id}/file`).then((b) => {
      if (gone) return;
      if (isPdf) setBlob(b);
      else { objectUrl = URL.createObjectURL(b); setUrl(objectUrl); }
    }).catch(() => null);
    return () => { gone = true; if (objectUrl) URL.revokeObjectURL(objectUrl); };
  }, [doc.id, doc.hasFile, isPdf]);
  if (!doc.hasFile) return null;
  return (
    <div className="rounded-2xl bg-gray-100 p-2">
      {isPdf ? <PdfPreview blob={blob} loading={!blob} /> : url ? <img src={url} alt="" className="mx-auto max-h-[70vh] rounded-xl" /> : <Loading />}
    </div>
  );
}

function Translate({ doc, aiOn }: { doc: SmartDoc; aiOn: boolean }) {
  const [target, setTarget] = useState<string>(lang);
  const { toast } = useUi();
  const cached = useQuery<{ text: string; truncated: boolean } | null>({
    queryKey: ['translation', doc.id, target],
    queryFn: () => api(`/ai/translation?source=document&id=${doc.id}&lang=${target}`),
  });
  const [res, setRes] = useState<{ text: string; truncated: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { setRes(null); }, [target]);
  const shown = res || cached.data || null;
  const run = async (again = false) => {
    setBusy(true);
    try {
      setRes(await api(`/ai/translate`, { body: { source: 'document', id: doc.id, lang: target, again } }));
    } catch (e: any) {
      toast(e?.message || tr('صار خطأ'), 'error');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card className="p-4">
      <div className="mb-3 flex items-center gap-2 font-bold"><Languages className="size-5 text-teal-600" /> {tr('ترجمة المستند')}</div>
      <div className="flex gap-2">
        <select className="field flex-1" value={target} onChange={(e) => setTarget(e.target.value)} aria-label={tr('اللغة')}>
          {TARGETS.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
        </select>
        <Button loading={busy} disabled={!aiOn || !doc.hasFile} onClick={() => run(false)} icon={<Languages className="size-4" />}>{tr('ترجم')}</Button>
      </div>
      {busy && <div className="mt-3 text-sm text-gray-500">{tr('عم يترجم… المستندات الطويلة بتاخد لنص دقيقة.')}</div>}
      {shown && !busy && (
        <div className="mt-4">
          <div className="max-h-[60vh] overflow-y-auto rounded-2xl bg-gray-50 p-4 text-[15px] leading-relaxed text-gray-800"><Markdown text={shown.text} /></div>
          {shown.truncated && <div className="mt-2 text-sm text-amber-700">{tr('المستند طويل كتير، الترجمة وقفت بالنص.')}</div>}
          <div className="mt-2 flex gap-2">
            <Button size="sm" variant="secondary" icon={<Copy className="size-4" />} onClick={() => navigator.clipboard.writeText(shown.text).then(() => toast(tr('انتسخت')))}>{tr('نسخ')}</Button>
            <Button size="sm" variant="ghost" icon={<RefreshCw className="size-4" />} onClick={() => run(true)}>{tr('ترجم من جديد')}</Button>
          </div>
        </div>
      )}
    </Card>
  );
}

type Msg = { role: 'user' | 'assistant'; content: string };
function Chat({ doc, aiOn }: { doc: SmartDoc; aiOn: boolean }) {
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const { toast } = useUi();
  const end = useRef<HTMLDivElement>(null);
  // Braces: scrollIntoView returns a promise in new browsers, and an effect must not return one
  useEffect(() => { if (msgs.length || busy) end.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' }); }, [msgs.length, busy]);
  const ask = async (q: string) => {
    if (!q.trim() || busy) return;
    const next: Msg[] = [...msgs, { role: 'user', content: q.trim() }];
    setMsgs(next);
    setText('');
    setBusy(true);
    try {
      const r = await api<{ answer: string }>('/ai/chat', { body: { source: 'document', id: doc.id, messages: next } });
      setMsgs([...next, { role: 'assistant', content: r.answer }]);
    } catch (e: any) {
      toast(e?.message || tr('صار خطأ'), 'error');
      setMsgs(msgs);
      setText(q);
    } finally {
      setBusy(false);
    }
  };
  const SUGGEST = [tr('شو لازم أعمل وإيمتى؟'), tr('قديش لازم أدفع؟'), tr('كيف بلغي هالعقد؟')];
  return (
    <Card className="p-4">
      <div className="mb-3 flex items-center gap-2 font-bold"><MessageCircle className="size-5 text-brand-600" /> {tr('اسأل عن المستند')}</div>
      {!msgs.length && (
        <div className="mb-3 flex flex-wrap gap-2">
          {SUGGEST.map((s) => (
            <button key={s} type="button" disabled={!aiOn || !doc.hasFile} onClick={() => ask(s)} className="rounded-full bg-brand-50 px-3 py-1.5 text-sm font-semibold text-brand-700 transition hover:bg-brand-100 disabled:opacity-50">{s}</button>
          ))}
        </div>
      )}
      <div className="space-y-2.5">
        {msgs.map((m, i) => (
          m.role === 'user'
            ? <div key={i} className="ms-auto max-w-[88%] whitespace-pre-wrap rounded-2xl bg-brand-600 px-3.5 py-2.5 text-[15px] leading-relaxed text-white" dir="auto">{m.content}</div>
            : <div key={i} className="max-w-[88%] rounded-2xl bg-gray-100 px-3.5 py-2.5 text-[15px] leading-relaxed text-gray-800"><Markdown text={m.content} /></div>
        ))}
        {busy && <div className="w-fit rounded-2xl bg-gray-100 px-4 py-3"><span className="inline-flex gap-1"><span className="size-1.5 animate-bounce rounded-full bg-gray-400" /><span className="size-1.5 animate-bounce rounded-full bg-gray-400 [animation-delay:120ms]" /><span className="size-1.5 animate-bounce rounded-full bg-gray-400 [animation-delay:240ms]" /></span></div>}
        <div ref={end} />
      </div>
      <form className="mt-3 flex gap-2" onSubmit={(e) => { e.preventDefault(); ask(text); }}>
        <input className="field flex-1" dir="auto" value={text} onChange={(e) => setText(e.target.value)} placeholder={tr('اكتب سؤالك…')} disabled={!aiOn || !doc.hasFile} />
        <Button type="submit" aria-label={tr('إرسال')} disabled={!text.trim() || busy || !aiOn} icon={<Send className="flip-ltr size-4" />} />
      </form>
    </Card>
  );
}

function EditSheet({ doc, open, onClose }: { doc: SmartDoc; open: boolean; onClose: () => void }) {
  const qc = useQueryClient();
  const { run, busy } = useAsync();
  const [f, setF] = useState<Record<string, string>>({});
  useEffect(() => {
    if (!open) return;
    setF({
      doc_type: doc.doc_type, title: doc.title, counterparty: doc.counterparty, reference: doc.reference,
      start_date: doc.start_date || '', end_date: doc.end_date || '', cancel_by: doc.cancel_by || '', payment_due: doc.payment_due || '',
      notice_days: doc.notice_days === null ? '' : String(doc.notice_days), amount: doc.amount_cents ? centsToInput(doc.amount_cents) : '',
      billing_interval: doc.billing_interval || '', auto_renews: doc.auto_renews === null ? '' : String(doc.auto_renews), notes: doc.notes || '',
    });
  }, [open, doc]);
  const set = (k: string) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => setF({ ...f, [k]: e.target.value });
  const save = async () => {
    const body = {
      ...f,
      notice_days: f.notice_days === '' ? null : Number(f.notice_days),
      amount: f.amount === '' ? null : f.amount,
      billing_interval: f.billing_interval || null,
      auto_renews: f.auto_renews === '' ? null : f.auto_renews === '1',
    };
    const ok = await run(() => api(`/documents/${doc.id}`, { method: 'PUT', body }), tr('انحفظ'));
    if (ok) {
      qc.invalidateQueries({ queryKey: ['document', doc.id] });
      qc.invalidateQueries({ queryKey: ['documents'] });
      qc.invalidateQueries({ queryKey: ['upcoming'] });
      syncNativeAlarms();
      onClose();
    }
  };
  return (
    <Sheet open={open} onClose={onClose} title={tr('تعديل المستند')} footer={<Button block loading={busy} onClick={save}>{tr('حفظ')}</Button>}>
      <div className="space-y-3.5 pt-1">
        <Field label={tr('النوع')}>
          <select className="field" value={f.doc_type} onChange={set('doc_type')}>
            {(['contract', 'bill', 'letter', 'receipt', 'other'] as const).map((t) => <option key={t} value={t}>{DOC_META[t].label}</option>)}
          </select>
        </Field>
        <Field label={tr('الاسم')}><input className="field" dir="auto" value={f.title || ''} onChange={set('title')} /></Field>
        <Field label={tr('الجهة')}><input className="field" dir="auto" value={f.counterparty || ''} onChange={set('counterparty')} /></Field>
        <Field label={tr('رقم العقد أو الفاتورة')}><input className="field" dir="ltr" value={f.reference || ''} onChange={set('reference')} /></Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label={`${tr('المبلغ')} ${currencySymbol()}`}><input className="field" inputMode="decimal" dir="ltr" value={f.amount || ''} onChange={set('amount')} /></Field>
          <Field label={tr('كل قديش')}>
            <select className="field" value={f.billing_interval || ''} onChange={set('billing_interval')}>
              <option value="">—</option><option value="monthly">{tr('شهري')}</option><option value="quarterly">{tr('كل ٣ شهور')}</option><option value="yearly">{tr('سنوي')}</option><option value="once">{tr('مرة وحدة')}</option>
            </select>
          </Field>
          <Field label={tr('من')}><input className="field" type="date" value={f.start_date || ''} onChange={set('start_date')} /></Field>
          <Field label={tr('لـ (نهاية العقد)')}><input className="field" type="date" value={f.end_date || ''} onChange={set('end_date')} /></Field>
          <Field label={tr('مدة الإلغاء (أيام)')}><input className="field" inputMode="numeric" dir="ltr" value={f.notice_days || ''} onChange={set('notice_days')} /></Field>
          <Field label={tr('آخر يوم للإلغاء')}><input className="field" type="date" value={f.cancel_by || ''} onChange={set('cancel_by')} /></Field>
          <Field label={tr('آخر يوم للدفع')}><input className="field" type="date" value={f.payment_due || ''} onChange={set('payment_due')} /></Field>
          <Field label={tr('بيتجدد لحاله؟')}>
            <select className="field" value={f.auto_renews || ''} onChange={set('auto_renews')}>
              <option value="">—</option><option value="1">{tr('أيوه')}</option><option value="0">{tr('لا')}</option>
            </select>
          </Field>
        </div>
        <Field label={tr('ملاحظة')}><textarea className="field" rows={2} dir="auto" value={f.notes || ''} onChange={set('notes')} /></Field>
      </div>
    </Sheet>
  );
}

type ReplyDraft = { subject: string; body: string; to_name: string; to_email: string; explanation: string };

/** An answer to the document, written by the AI in the company's name. Nothing leaves before the person read it. */
function Reply({ doc, aiOn }: { doc: SmartDoc; aiOn: boolean }) {
  const me = useMe();
  const { toast } = useUi();
  const [goal, setGoal] = useState('');
  const [target, setTarget] = useState('de');
  const [r, setR] = useState<ReplyDraft | null>(null);
  const [busy, setBusy] = useState(false);
  const [compose, setCompose] = useState(false);
  const canMail = me.has('mail') && me.can('mail');
  const ideas = [tr('بدي أعترض على هالمخالفة'), tr('بدي مهلة أطول للدفع'), tr('بدي ألغي العقد بأقرب موعد'), tr('بدي توضيح لهالمبلغ')];
  const write = async () => {
    if (goal.trim().length < 3) return toast(tr('اكتب بكلمتين شو بدك تقول بالرد'), 'error');
    setBusy(true);
    try {
      setR(await api<ReplyDraft>('/ai/reply', { body: { source: 'document', id: doc.id, goal, lang: target, ownerLang: lang } }));
    } catch (e: any) {
      toast(e?.message || tr('صار خطأ'), 'error');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card className="p-4">
      <div className="mb-1 flex items-center gap-2 font-bold"><PenLine className="size-5 text-violet-600" /> {tr('رد احترافي باسم شركتك')}</div>
      <p className="mb-3 text-sm text-gray-500">{tr('اكتب بلغتك شو بدك تقول، والذكاء الاصطناعي بيكتب الإيميل بلغة الجهة اللي بعتت المستند.')}</p>
      <textarea className="field min-h-[5.5rem]" dir="auto" rows={3} maxLength={1500} value={goal} onChange={(e) => setGoal(e.target.value)}
        placeholder={tr('مثلاً: بدي أعترض على المخالفة، ما كنت أنا السايق بهاليوم')} aria-label={tr('شو بدك تقول بالرد')} />
      <div className="mt-2 flex flex-wrap gap-1.5">
        {ideas.map((x) => <button key={x} type="button" onClick={() => setGoal(x)} className="rounded-full bg-gray-100 px-3 py-1.5 text-sm font-semibold text-gray-700 transition hover:bg-gray-200">{x}</button>)}
      </div>
      <div className="mt-3 flex gap-2">
        <select className="field flex-1" value={target} onChange={(e) => setTarget(e.target.value)} aria-label={tr('لغة الرد')}>
          {TARGETS.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
        </select>
        <Button loading={busy} disabled={!aiOn || !doc.hasFile} onClick={write} icon={<Sparkles className="size-4" />}>{r ? tr('اكتبه من جديد') : tr('اكتب الرد')}</Button>
      </div>
      {busy && <div className="mt-3 text-sm text-gray-500">{tr('عم يكتب الرد… بياخد كم ثانية.')}</div>}
      {r && !busy && (
        <div className="mt-4 space-y-3">
          {r.explanation && (
            <div className="rounded-2xl bg-violet-50 p-3.5 text-sm leading-relaxed text-violet-900 ring-1 ring-violet-100" dir="auto">
              <div className="mb-1 font-bold">{tr('شو مكتوب بهالرد')}</div>{r.explanation}
            </div>
          )}
          <Field label={tr('الموضوع')}><input className="field" dir="auto" value={r.subject} onChange={(e) => setR({ ...r, subject: e.target.value })} /></Field>
          <Field label={tr('الرسالة')}><textarea className="field min-h-[16rem]" dir="auto" rows={12} value={r.body} onChange={(e) => setR({ ...r, body: e.target.value })} /></Field>
          <div className="flex items-start gap-2 rounded-2xl bg-amber-50 p-3 text-sm text-amber-900 ring-1 ring-amber-100">
            <TriangleAlert className="mt-0.5 size-4.5 shrink-0" />
            <span>{tr('اقرا الرد وعبّي اللي بين قوسين قبل ما تبعته. هاد مو استشارة قانونية: بالمخالفات والمهل الأفضل تسأل محامي.')}</span>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="secondary" icon={<Copy className="size-4" />} onClick={() => navigator.clipboard.writeText(`${r.subject}\n\n${r.body}`).then(() => toast(tr('انتسخ الرد')))}>{tr('نسخ')}</Button>
            {canMail && <Button size="sm" icon={<Mail className="size-4" />} onClick={() => setCompose(true)}>{tr('ابعته من بريد الشركة')}</Button>}
          </div>
        </div>
      )}
      {compose && r && <ComposeSheet c={{ mode: 'new', to: r.to_email, subject: r.subject, text: r.body, signed: true }} onClose={() => setCompose(false)} />}
    </Card>
  );
}

export default function DocumentView() {
  const { id } = useParams();
  const nav = useNavigate();
  const qc = useQueryClient();
  const { confirm } = useUi();
  const { run, busy } = useAsync();
  const auth = useQuery<AuthState>({ queryKey: ['auth'], queryFn: () => api('/auth/state') });
  const q = useQuery<SmartDoc>({ queryKey: ['document', Number(id)], queryFn: () => api(`/documents/${id}`) });
  const [edit, setEdit] = useState(false);
  const [remind, setRemind] = useState(false);
  const [tab, setTab] = useState<'translate' | 'chat' | 'reply'>('chat');
  if (q.isLoading) return <Loading />;
  if (q.error || !q.data) return <ErrorBox error={q.error} />;
  const d = q.data;
  const meta = DOC_META[d.doc_type] || DOC_META.other;
  const aiOn = !!auth.data?.flags.ai;
  const k = keyDate(d);
  const refresh = () => {
    qc.invalidateQueries({ queryKey: ['document', d.id] });
    qc.invalidateQueries({ queryKey: ['documents'] });
    qc.invalidateQueries({ queryKey: ['upcoming'] });
    syncNativeAlarms();
  };
  const setStatus = (status: SmartDoc['status']) => run(async () => { await api(`/documents/${d.id}`, { method: 'PUT', body: { status } }); refresh(); }, tr('انحفظ'));
  const analyze = () => run(async () => { await api(`/documents/${d.id}/analyze`, { method: 'POST' }); refresh(); }, tr('الذكاء الاصطناعي قرا المستند ✓'));
  const remove = async () => {
    if (!(await confirm({ title: tr('حذف المستند؟'), text: tr('التذكيرات تبعه كمان بتنشال.'), confirm: tr('حذف'), danger: true }))) return;
    const ok = await run(() => api(`/documents/${d.id}`, { method: 'DELETE' }), tr('انحذف'));
    if (ok) { refresh(); nav('/documents'); }
  };
  // the AI writes the summary in Arabic, German and English; every other language reads the English one
  const summary = lang === 'ar' ? d.summary_ar || d.summary_de : lang === 'de' ? d.summary_de || d.summary_ar : d.summary_en || d.summary_de || d.summary_ar;

  return (
    <div className="animate-fade-up space-y-4">
      <PageHeader back="/documents" title={d.title || meta.label} subtitle={<span className="inline-flex flex-wrap items-center gap-2"><Badge tone="violet">{meta.label}</Badge>{d.counterparty}</span>}
        actions={<Button size="sm" variant="secondary" icon={<Pencil className="size-4" />} onClick={() => setEdit(true)}>{tr('تعديل')}</Button>} />

      {d.ai_status === 'pending' && <Card className="p-4 text-sm text-gray-600">{tr('الذكاء الاصطناعي عم يقرا المستند…')}</Card>}
      {(summary || d.ai_status === 'failed' || d.ai_status === 'none') && (
        <Card className="p-4">
          <div className="mb-2 flex items-center gap-2 font-bold"><Sparkles className="size-5 text-brand-600" /> {tr('شو بيقول المستند')}</div>
          {summary ? <p className="whitespace-pre-wrap text-[15px] leading-relaxed text-gray-700" dir="auto">{summary}</p>
            : <p className="text-sm text-gray-500">{d.ai_status === 'failed' ? tr('ما قدر الذكاء الاصطناعي يقرا المستند. جرّب صورة أوضح أو PDF.') : tr('لسا ما انقرا.')}</p>}
          {aiOn && d.hasFile && <Button className="mt-3" size="sm" variant="soft" loading={busy} icon={<Sparkles className="size-4" />} onClick={analyze}>{summary ? tr('اقراه من جديد') : tr('خلّي الذكاء الاصطناعي يقراه')}</Button>}
        </Card>
      )}

      {k && (
        <Card className={cx('flex items-center gap-3 p-4', k.tone === 'red' && 'ring-1 ring-red-200', k.tone === 'amber' && 'ring-1 ring-amber-200')}>
          <CalendarClock className={cx('size-6 shrink-0', k.tone === 'red' ? 'text-red-600' : k.tone === 'amber' ? 'text-amber-600' : 'text-gray-400')} />
          <div className="min-w-0 flex-1">
            <div className="text-sm text-gray-500">{k.label}</div>
            <div className="text-lg font-bold">{fmtDate(k.date)}</div>
          </div>
          <Badge tone="blue"><Bell className="size-3" /> {tr('في تذكير')}</Badge>
        </Card>
      )}

      <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
        <Fact label={tr('المبلغ')} value={d.amount_cents ? fmtEur(d.amount_cents) : null} />
        <Fact label={tr('رقم')} value={d.reference ? <span dir="ltr">{d.reference}</span> : null} />
        <Fact label={tr('من')} value={d.start_date ? fmtDate(d.start_date) : null} />
        <Fact label={tr('نهاية العقد')} value={d.end_date ? fmtDate(d.end_date) : null} />
        <Fact label={tr('مدة الإلغاء')} value={d.notice_days !== null ? tr('{0} يوم', [d.notice_days]) : null} />
        <Fact label={tr('بيتجدد لحاله')} value={d.auto_renews === null ? null : d.auto_renews ? tr('أيوه') : tr('لا')} />
        <Fact label={tr('آخر يوم للدفع')} value={d.payment_due ? fmtDate(d.payment_due) : null} />
      </div>

      {!!d.important_dates?.length && (
        <Card className="p-4">
          <div className="mb-2 font-bold">{tr('تواريخ مهمة')}</div>
          <ul className="space-y-1.5">{d.important_dates.map((x, i) => <li key={i} className="flex gap-3 text-sm"><span className="num w-24 shrink-0 font-semibold">{fmtDate(x.date)}</span><span className="text-gray-700" dir="auto">{x.what}</span></li>)}</ul>
        </Card>
      )}

      <div className="flex flex-wrap gap-2">
        {d.status === 'active' && d.doc_type === 'bill' && <Button variant="success" loading={busy} icon={<CheckCircle2 className="size-4" />} onClick={() => setStatus('paid')}>{tr('دفعتها')}</Button>}
        {d.status === 'active' && d.doc_type === 'contract' && <Button variant="secondary" loading={busy} icon={<Ban className="size-4" />} onClick={() => setStatus('cancelled')}>{tr('لغيت العقد')}</Button>}
        {d.status !== 'active' && <Button variant="secondary" loading={busy} onClick={() => setStatus('active')}>{tr('رجّعه فعّال')}</Button>}
        <Button variant="secondary" icon={<Bell className="size-4" />} onClick={() => setRemind(true)}>{tr('تذكير إضافي')}</Button>
        {d.hasFile && <Button variant="secondary" icon={<Download className="size-4" />} onClick={() => downloadFrom(`/documents/${d.id}/file?download=1`, d.original_name || 'dokument')}>{tr('تنزيل')}</Button>}
        <Button variant="ghost" icon={<Trash2 className="size-4 text-red-500" />} onClick={remove}>{tr('حذف')}</Button>
      </div>

      {aiOn && d.hasFile && (
        <>
          <Segmented value={tab} onChange={setTab} options={[{ value: 'chat', label: tr('اسأل') }, { value: 'translate', label: tr('ترجم') }, { value: 'reply', label: tr('اكتب رد') }]} />
          {tab === 'chat' ? <Chat doc={d} aiOn={aiOn} /> : tab === 'translate' ? <Translate doc={d} aiOn={aiOn} /> : <Reply doc={d} aiOn={aiOn} />}
        </>
      )}

      <Preview doc={d} />
      <EditSheet doc={d} open={edit} onClose={() => setEdit(false)} />
      <ReminderSheet open={remind} onClose={() => setRemind(false)} documentId={d.id} initial={{ title: d.title || meta.label, kind: d.doc_type === 'bill' ? 'payment' : 'contract', date: k?.date || undefined }} />
    </div>
  );
}
