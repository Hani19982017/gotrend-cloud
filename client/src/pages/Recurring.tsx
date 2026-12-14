// Recurring invoices: written once, issued (and sent) by the server on their date — every month, quarter, half
// year or year — with the billed period on the invoice.
import React, { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus, Repeat, Trash2, Play, Pause, CalendarClock, Mail, AlertTriangle, Save, FileText } from 'lucide-react';
import { api } from '../lib/api';
import type { Client, RecurringInvoice, Settings } from '../lib/types';
import { clientName, fmtDate, fmtEur, parseAmount, todayIso } from '../lib/format';
import { Badge, Button, Card, Empty, ErrorBox, Field, IconButton, Loading, Money, PageHeader, Segmented, cx, useUi } from '../components/ui';
import { tr } from '../lib/i18n';
import { useMe } from '../lib/perm';

export const INTERVAL_LABEL: Record<RecurringInvoice['interval'], string> = {
  monthly: tr('كل شهر'), quarterly: tr('كل ٣ شهور'), halfyearly: tr('كل ٦ شهور'), yearly: tr('كل سنة'),
};

export default function RecurringPage() {
  const q = useQuery<RecurringInvoice[]>({ queryKey: ['recurring'], queryFn: () => api('/recurring') });
  const nav = useNavigate();
  const me = useMe();
  const monthly = (q.data || []).filter((r) => r.active).reduce((a, r) => a + r.total_cents * ({ monthly: 1, quarterly: 1 / 3, halfyearly: 1 / 6, yearly: 1 / 12 }[r.interval]), 0);
  return (
    <div className="animate-fade-up">
      <PageHeader back="/invoices" title={tr('الفواتير الدورية')} subtitle={monthly > 0 ? <>{tr('بالشهر تقريباً:')} <Money cents={Math.round(monthly)} className="font-semibold text-gray-700" /></> : tr('بتطلع وبتنبعت لحالها بموعدها')}
        actions={!me.readOnly && <Button size="sm" icon={<Plus className="size-4.5" />} onClick={() => nav('/recurring/new')}>{tr('جديدة')}</Button>} />
      {q.isLoading ? <Loading /> : q.error ? <ErrorBox error={q.error} /> : !q.data?.length ? (
        <Card><Empty icon={<Repeat className="size-6" />} title={tr('ما في فواتير دورية لسا')} text={tr('اشتراك، إيجار، صيانة: اكتبها مرة وحدة والبرنامج بيصدرها ويبعتها كل مرة لحالو.')}
          action={!me.readOnly && <Button icon={<Plus className="size-4.5" />} onClick={() => nav('/recurring/new')}>{tr('فاتورة دورية جديدة')}</Button>} /></Card>
      ) : (
        <Card className="divide-y divide-gray-100">
          {q.data.map((r) => (
            <Link key={r.id} to={`/recurring/${r.id}`} className="flex items-center gap-3 p-3.5 transition hover:bg-gray-50">
              <span className={cx('icon-pop flex size-11 shrink-0 items-center justify-center rounded-xl', r.active ? 'bg-indigo-50 text-indigo-600' : 'bg-gray-100 text-gray-400')}><Repeat className="size-5" /></span>
              <div className="min-w-0 flex-1">
                <div className="truncate font-semibold text-gray-900">{clientName(r.client)}{r.title ? ` · ${r.title}` : ''}</div>
                <div className="truncate text-xs text-gray-500">{INTERVAL_LABEL[r.interval]} · {r.active ? <>{tr('الجاية:')} <span className="num">{fmtDate(r.next_date)}</span></> : tr('موقّفة')}</div>
                {r.last_error && <div className="mt-0.5 flex items-center gap-1 truncate text-xs text-amber-700"><AlertTriangle className="size-3.5" />{r.last_error}</div>}
              </div>
              <div className="flex flex-col items-end gap-1">
                <Money cents={r.total_cents} className="font-bold" />
                {r.auto_send && <Badge tone="blue"><Mail className="me-1 inline size-3" />{tr('تلقائي')}</Badge>}
              </div>
            </Link>
          ))}
        </Card>
      )}
    </div>
  );
}

type Item = { description: string; qty: string; unit: string; price: string; tax_rate: number };
type Form = {
  client_id: number | null; title: string; items: Item[]; interval: RecurringInvoice['interval']; next_date: string; end_date: string;
  service_period: boolean; auto_send: boolean; active: boolean; intro_text: string; outro_text: string;
};

export function RecurringEditor() {
  const { id } = useParams();
  const isNew = !id || id === 'new';
  const nav = useNavigate();
  const qc = useQueryClient();
  const me = useMe();
  const { toast, confirm } = useUi();
  const settings = useQuery<Settings>({ queryKey: ['settings'], queryFn: () => api('/settings') });
  const clients = useQuery<Client[]>({ queryKey: ['clients'], queryFn: () => api('/clients') });
  const q = useQuery<RecurringInvoice>({ queryKey: ['recurring', id], queryFn: () => api(`/recurring/${id}`), enabled: !isNew });
  const [f, setF] = useState<Form | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const s = settings.data;
  const rates = s?.meta?.rates || [19, 7, 0];
  const standard = s?.tax.mode === 'standard';

  useEffect(() => {
    if (f || !s) return;
    if (isNew) {
      setF({ client_id: null, title: '', items: [{ description: '', qty: '1', unit: s.units.includes('Monat') ? 'Monat' : s.units[0] || 'Stk.', price: '', tax_rate: s.tax.defaultRate }],
        interval: 'monthly', next_date: todayIso(), end_date: '', service_period: true, auto_send: true, active: true, intro_text: '', outro_text: '' });
    } else if (q.data) {
      const r = q.data;
      setF({ client_id: r.client_id, title: r.title, interval: r.interval, next_date: r.next_date, end_date: r.end_date || '', service_period: r.service_period,
        auto_send: r.auto_send, active: r.active, intro_text: r.intro_text, outro_text: r.outro_text,
        items: r.items.map((it) => ({ description: it.description, qty: String(it.qty).replace('.', ','), unit: it.unit, price: (it.price_cents / 100).toFixed(2).replace('.', ','), tax_rate: it.tax_rate })) });
    }
  }, [f, s, q.data, isNew]);

  const total = useMemo(() => {
    if (!f) return 0;
    let net = 0;
    let tax = 0;
    for (const it of f.items) {
      const line = Math.round((parseAmount(it.price) ?? 0) * (Number(it.qty.replace(',', '.')) || 0));
      net += line;
      if (standard) tax += Math.round((line * it.tax_rate) / 100);
    }
    return net + tax;
  }, [f, standard]);

  if (!f || (!isNew && q.isLoading)) return q.error ? <ErrorBox error={q.error} /> : <Loading />;
  const set = (p: Partial<Form>) => setF({ ...f, ...p });
  const setItem = (i: number, p: Partial<Item>) => set({ items: f.items.map((it, j) => (j === i ? { ...it, ...p } : it)) });
  const payload = () => ({
    ...f, end_date: f.end_date || null,
    items: f.items.filter((it) => it.description.trim()).map((it) => ({ description: it.description, qty: it.qty.replace(',', '.'), unit: it.unit, price_cents: parseAmount(it.price) ?? 0, tax_rate: it.tax_rate })),
  });
  const save = async () => {
    setBusy('save');
    try {
      const r = await api<RecurringInvoice>(isNew ? '/recurring' : `/recurring/${id}`, { method: isNew ? 'POST' : 'PUT', body: payload() });
      qc.invalidateQueries({ queryKey: ['recurring'] });
      toast(tr('انحفظت'));
      if (isNew) nav(`/recurring/${r.id}`, { replace: true });
      else setF(null);
    } catch (e: any) { toast(e.message, 'error'); } finally { setBusy(null); }
  };
  const runNow = async () => {
    if (!(await confirm({ title: tr('تطلع الفاتورة هلأ؟'), text: tr('بتطلع الفاتورة الجاية هلأ بدل ما تستنى موعدها، والموعد بيمشي للمرة اللي بعدها.'), confirm: tr('أصدرها هلأ') }))) return;
    setBusy('run');
    try {
      const r = await api<{ invoiceId: number; issued: boolean; sent: boolean; error: string | null }>(`/recurring/${id}/run`, { method: 'POST' });
      qc.invalidateQueries();
      toast(r.issued ? (r.sent ? tr('صدرت الفاتورة وانبعتت ✓') : tr('صدرت الفاتورة ✓')) : r.error || tr('صار خطأ'), r.issued ? 'success' : 'error');
      if (r.invoiceId) nav(`/invoices/${r.invoiceId}`);
    } catch (e: any) { toast(e.message, 'error'); } finally { setBusy(null); }
  };
  const remove = async () => {
    if (!(await confirm({ title: tr('حذف الفاتورة الدورية؟'), text: tr('الفواتير اللي صدرت منها بتضل محفوظة.'), confirm: tr('حذف'), danger: true }))) return;
    await api(`/recurring/${id}`, { method: 'DELETE' }).catch((e) => toast(e.message, 'error'));
    qc.invalidateQueries({ queryKey: ['recurring'] });
    nav('/recurring', { replace: true });
  };
  const ro = me.readOnly;
  const r = q.data;

  return (
    <div className="animate-fade-up">
      <PageHeader back="/recurring" title={isNew ? tr('فاتورة دورية جديدة') : clientName(r?.client)} subtitle={!isNew && r ? INTERVAL_LABEL[r.interval] : undefined}
        actions={!isNew && !ro && <IconButton label={tr('حذف')} onClick={remove} className="text-red-600 hover:bg-red-50"><Trash2 className="size-5" /></IconButton>} />
      <div className="space-y-4 lg:max-w-3xl">
        {!isNew && r && (
          <Card className="grid grid-cols-2 gap-3 p-4 text-sm sm:grid-cols-3">
            <Stat icon={<CalendarClock className="size-4.5" />} label={tr('الجاية')} value={r.active ? fmtDate(r.next_date) : tr('موقّفة')} />
            <Stat icon={<FileText className="size-4.5" />} label={tr('صدر منها')} value={String(r.runs)} />
            {r.last && <Link to={`/invoices/${r.last.id}`} className="col-span-2 font-semibold text-brand-600 sm:col-span-1">{tr('آخر وحدة:')} <span className="num">{r.last.number}</span></Link>}
            {r.last_error && <div className="col-span-full flex items-center gap-1.5 rounded-xl bg-amber-50 p-2.5 text-amber-800"><AlertTriangle className="size-4 shrink-0" />{r.last_error}</div>}
          </Card>
        )}
        <Card className="space-y-4 p-4">
          <Field label={tr('العميل')}>
            <select className="field" disabled={ro} value={f.client_id ?? ''} onChange={(e) => set({ client_id: Number(e.target.value) || null })}>
              <option value="">{tr('اختار عميل')}</option>
              {(clients.data || []).filter((c) => !c.archived || c.id === f.client_id).map((c) => <option key={c.id} value={c.id}>{clientName(c)}{c.email ? '' : ` (${tr('بدون إيميل')})`}</option>)}
            </select>
          </Field>
          <Field label={tr('العنوان (اختياري)')}><input className="field" disabled={ro} value={f.title} onChange={(e) => set({ title: e.target.value })} placeholder={tr('مثلاً: صيانة الموقع')} /></Field>
          <Segmented<RecurringInvoice['interval']> size="sm" value={f.interval} onChange={(v) => !ro && set({ interval: v })}
            options={(Object.keys(INTERVAL_LABEL) as RecurringInvoice['interval'][]).map((k) => ({ value: k, label: INTERVAL_LABEL[k] }))} />
          <div className="grid grid-cols-2 gap-3">
            <Field label={tr('الفاتورة الجاية')}><input type="date" className="field" disabled={ro} value={f.next_date} onChange={(e) => set({ next_date: e.target.value })} /></Field>
            <Field label={tr('لغاية (اختياري)')}><input type="date" className="field" disabled={ro} value={f.end_date} onChange={(e) => set({ end_date: e.target.value })} /></Field>
          </div>
        </Card>

        <Card className="space-y-3 p-4">
          <div className="text-[13px] font-semibold text-gray-700">{tr('البنود')}</div>
          {f.items.map((it, i) => (
            <div key={i} className="space-y-2 rounded-2xl bg-gray-50 p-3">
              <textarea className="field" rows={2} disabled={ro} value={it.description} onChange={(e) => setItem(i, { description: e.target.value })} placeholder={tr('الوصف')} />
              <div className="grid grid-cols-[1fr_1fr_1.3fr] gap-2 sm:grid-cols-[1fr_1fr_1.3fr_1fr]">
                <input className="field num" inputMode="decimal" disabled={ro} value={it.qty} onChange={(e) => setItem(i, { qty: e.target.value })} aria-label={tr('الكمية')} />
                <select className="field" disabled={ro} value={it.unit} onChange={(e) => setItem(i, { unit: e.target.value })}>{Array.from(new Set([...(s?.units || []), it.unit])).map((u) => <option key={u}>{u}</option>)}</select>
                <input className="field num" inputMode="decimal" disabled={ro} value={it.price} onChange={(e) => setItem(i, { price: e.target.value })} placeholder={tr('السعر')} />
                {standard && <select className="field num" disabled={ro} value={it.tax_rate} onChange={(e) => setItem(i, { tax_rate: Number(e.target.value) })}>{rates.map((x) => <option key={x} value={x}>{x} %</option>)}</select>}
              </div>
              {f.items.length > 1 && !ro && <button type="button" className="text-xs font-semibold text-red-600" onClick={() => set({ items: f.items.filter((_, j) => j !== i) })}>{tr('حذف البند')}</button>}
            </div>
          ))}
          {!ro && <Button variant="soft" size="sm" icon={<Plus className="size-4" />} onClick={() => set({ items: [...f.items, { ...f.items[f.items.length - 1], description: '', price: '' }] })}>{tr('بند جديد')}</Button>}
          <div className="flex items-center justify-between border-t border-gray-100 pt-3 font-bold"><span>{tr('المجموع كل مرة')}</span><span className="num">{fmtEur(total)}</span></div>
        </Card>

        <Card className="divide-y divide-gray-100">
          <Toggle label={tr('حط الفترة على الفاتورة')} sub={tr('مثلاً من ١ لـ ٣١ الشهر')} on={f.service_period} disabled={ro} onChange={(v) => set({ service_period: v })} />
          <Toggle label={tr('ابعتها بالإيميل لحالها')} sub={tr('من إيميل الشركة، إذا الزبون عندو إيميل')} on={f.auto_send} disabled={ro} onChange={(v) => set({ auto_send: v })} />
          <Toggle label={tr('شغّالة')} sub={tr('وقّفها مؤقتاً بدون ما تحذفها')} on={f.active} disabled={ro} onChange={(v) => set({ active: v })} />
        </Card>

        {!ro && (
          <div className="grid grid-cols-2 gap-2">
            <Button size="lg" icon={<Save className="size-5" />} loading={busy === 'save'} onClick={save}>{tr('حفظ')}</Button>
            {!isNew && r?.active ? <Button size="lg" variant="success" icon={<Play className="size-5" />} loading={busy === 'run'} onClick={runNow}>{tr('أصدرها هلأ')}</Button>
              : !isNew ? <Button size="lg" variant="secondary" disabled icon={<Pause className="size-5" />}>{tr('موقّفة')}</Button> : null}
          </div>
        )}
      </div>
    </div>
  );
}

function Stat({ icon, label, value }: { icon: React.ReactNode; label: string; value: string }) {
  return (
    <div className="flex items-center gap-2">
      <span className="icon-pop flex size-8 items-center justify-center rounded-lg bg-indigo-50 text-indigo-600">{icon}</span>
      <div><div className="text-xs text-gray-500">{label}</div><div className="num font-semibold">{value}</div></div>
    </div>
  );
}

export function Toggle({ label, sub, on, onChange, disabled }: { label: string; sub?: string; on: boolean; onChange: (v: boolean) => void; disabled?: boolean }) {
  return (
    <label className={cx('flex items-center gap-3 px-4 py-3.5', disabled ? 'opacity-70' : 'cursor-pointer')}>
      <span className="flex-1"><span className="block font-semibold text-gray-800">{label}</span>{sub && <span className="block text-xs text-gray-500">{sub}</span>}</span>
      <input type="checkbox" className="peer sr-only" checked={on} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      <span className={cx('relative h-7 w-12 shrink-0 rounded-full transition', on ? 'bg-brand-600' : 'bg-gray-300')}>
        <span className={cx('absolute top-0.5 size-6 rounded-full bg-white shadow transition-all', on ? 'start-[1.4rem]' : 'start-0.5')} />
      </span>
    </label>
  );
}
