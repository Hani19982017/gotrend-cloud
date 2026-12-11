// The shop's cash register: the day's closing (sales from the Z report, cash and card, split by VAT rate) or a file the
// register hands out for the accountant (monthly report, DATEV/DSFinV-K export, Excel …). Whatever the shop has — a
// photo of the paper, a PDF, a file, or just the numbers — fits in here and goes into the accountant's package.
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Camera, Paperclip, Trash2, FileText, X, Download, Save, Sparkles, Loader2, Calculator, FileSpreadsheet } from 'lucide-react';
import { api, downloadFrom } from '../lib/api';
import type { AuthState, Entry, Settings } from '../lib/types';
import { centsToInput, parseAmount, todayIso, ymLabel, fileSize, fmtEur, vatPart, fmtRate, currencySymbol, ymRange } from '../lib/format';
import { prepareUpload } from '../lib/image';
import { Button, Card, Field, PageHeader, Segmented, useUi, IconButton, Money, cx } from '../components/ui';
import { tr } from '../lib/i18n';
import { useCamera } from '../lib/camera';
import { syncNativeAlarms } from '../lib/native';
import { BrandMark } from '../components/Brand';

type Kind = 'day' | 'file';
type Closing = { kind?: Kind; cash_cents?: number; card_cents?: number; other_cents?: number; vat?: { rate: number; gross_cents: number }[] };

/** What a register can hand out: photos, PDF and its own export files. */
export const REGISTER_ACCEPT = 'image/*,application/pdf,.csv,.txt,.tsv,.xml,.json,.zip,.xlsx,.xls,.ods';
const isPicture = (f: File) => f.type.startsWith('image/') || f.type === 'application/pdf';
const toInput = (cents: number | null | undefined) => (cents ? centsToInput(cents) : '');
const money = (v: string) => Math.round((parseAmount(v) || 0) * 100);
/** An amount inside an Arabic sentence, kept left-to-right in one piece */
const iso = (s: string) => `\u2066${s}\u2069`;

export default function RegisterEntry({ entry }: { entry?: Entry }) {
  const [sp] = useSearchParams();
  const nav = useNavigate();
  const qc = useQueryClient();
  const { toast, confirm } = useUi();
  const cam = useCamera();
  const settingsQ = useQuery<Settings>({ queryKey: ['settings'], queryFn: () => api('/settings'), staleTime: 60_000 });
  const auth = useQuery<AuthState>({ queryKey: ['auth'], queryFn: () => api('/auth/state'), staleTime: 60_000 });
  const isNew = !entry;
  const saved: Closing = useMemo(() => { try { return entry?.register_json ? JSON.parse(entry.register_json) : {}; } catch { return {}; } }, [entry]);

  const [kind, setKind] = useState<Kind>(() => (saved.kind === 'file' || sp.get('kind') === 'file' ? 'file' : 'day'));
  const [date, setDate] = useState(() => entry?.date || sp.get('date') || todayIso());
  const [cash, setCash] = useState(() => toInput(saved.cash_cents));
  const [card, setCard] = useState(() => toInput(saved.card_cents));
  const [other, setOther] = useState(() => toInput(saved.other_cents));
  const [showOther, setShowOther] = useState(() => !!saved.other_cents);
  const [split, setSplit] = useState<Record<string, string>>({});
  const [showSplit, setShowSplit] = useState(false);
  const [description, setDescription] = useState(() => entry?.description || '');
  const [notes, setNotes] = useState(() => entry?.notes || '');
  const [newFiles, setNewFiles] = useState<File[]>([]);
  const [saving, setSaving] = useState(false);
  const [reading, setReading] = useState<'idle' | 'busy' | 'done'>('idle');
  const autoRead = useRef(true);

  const s = settingsQ.data;
  const rates = s?.meta?.rates || [19, 7, 0];
  const std = rates[0];
  const others = rates.filter((r) => r !== std); // reduced rates and 0 %: typed in, the rest is the standard rate
  const withVat = s?.tax.mode === 'standard';
  const aiOn = !!auth.data?.flags.ai;

  // a saved closing: its VAT split back into the fields
  useEffect(() => {
    const lines = (saved.vat || []).filter((l) => l.rate !== std);
    if (lines.length) {
      setSplit(Object.fromEntries(lines.map((l) => [String(l.rate), centsToInput(l.gross_cents)])));
      setShowSplit(true);
    }
  }, [saved, std]);

  const total = money(cash) + money(card) + (showOther ? money(other) : 0);
  const splitCents = others.reduce((sum, r) => sum + (showSplit ? money(split[String(r)] || '') : 0), 0);
  const rest = total - splitCents;
  const vatLines = withVat ? [...(rest > 0 ? [{ rate: std, gross: rest }] : []), ...others.map((r) => ({ rate: r, gross: showSplit ? money(split[String(r)] || '') : 0 })).filter((l) => l.gross > 0)] : [];
  const vatCents = vatLines.reduce((sum, l) => sum + vatPart(l.gross, l.rate), 0);

  const previews = useMemo(() => newFiles.map((f) => ({ f, url: f.type.startsWith('image/') ? URL.createObjectURL(f) : null })), [newFiles]);
  useEffect(() => () => previews.forEach((p) => p.url && URL.revokeObjectURL(p.url)), [previews]);
  const existing = entry?.files || [];

  /** The AI reads the Z report (photo or PDF) and fills the numbers in; the owner checks them. */
  const readReport = async (f: File) => {
    if (!aiOn || kind !== 'day') return;
    setReading('busy');
    try {
      const fd = new FormData();
      fd.append('file', await prepareUpload(f));
      const r = await api<{ date: string | null; total: number | null; cash: number | null; card: number | null; other: number | null; vat: { rate: number; gross: number }[] }>('/ai/zbon', { form: fd });
      const c = (n: number | null) => (n ? centsToInput(Math.round(n * 100)) : '');
      if (r.cash !== null || r.card !== null) { setCash(c(r.cash)); setCard(c(r.card)); }
      if (r.other) { setOther(c(r.other)); setShowOther(true); }
      if (r.date && r.date <= todayIso()) setDate(r.date);
      const reduced = r.vat.filter((l) => l.rate !== std);
      if (reduced.length) {
        setSplit(Object.fromEntries(reduced.map((l) => [String(l.rate), c(l.gross)])));
        setShowSplit(true);
      }
      setReading('done');
      toast(tr('قريت الأرقام من التقرير — راجعها قبل الحفظ'), 'info');
    } catch (e: any) {
      setReading('idle');
      toast(e.message, 'error');
    }
  };

  const addFiles = async (files: File[]) => {
    if (!files.length) return;
    if (isNew) {
      setNewFiles((p) => [...p, ...files]);
    } else {
      setSaving(true);
      try {
        const fd = new FormData();
        for (const f of files) fd.append('files', await prepareUpload(f));
        const r = await api<{ entry: Entry }>(`/entries/${entry!.id}/files`, { form: fd });
        qc.setQueryData(['entry', String(entry!.id)], r.entry);
        qc.invalidateQueries({ queryKey: ['month'] });
        toast(tr('انضاف الملف'));
      } catch (e: any) {
        toast(e.message, 'error');
      } finally {
        setSaving(false);
      }
    }
    // the first report photo of a new closing: read its numbers right away
    const pic = files.find(isPicture);
    if (pic && autoRead.current && !total) { autoRead.current = false; readReport(pic); }
  };

  const pickFile = () => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = REGISTER_ACCEPT;
    input.multiple = true;
    input.onchange = () => addFiles(Array.from(input.files || []));
    input.click();
  };
  const shoot = () => {
    cam.open({
      onFile: (f) => addFiles([f]),
      fallback: () => {
        const input = document.createElement('input');
        input.type = 'file';
        input.accept = 'image/*';
        input.setAttribute('capture', 'environment');
        input.onchange = () => addFiles(Array.from(input.files || []));
        input.click();
      },
    });
  };

  const validate = () => {
    if (!date) return tr('اختار التاريخ');
    if (kind === 'file') return existing.length + newFiles.length ? null : tr('ارفع الملف اللي طلّعته الكاسة');
    if (total <= 0) return tr('اكتب مبيعات اليوم (كاش أو بطاقة)');
    if (rest < 0) return tr('المبالغ حسب نسبة الضريبة أكبر من مبيعات اليوم');
    return null;
  };

  const register = () => (kind === 'file' ? { kind } : {
    kind, cash: parseAmount(cash) || 0, card: parseAmount(card) || 0, other: showOther ? parseAmount(other) || 0 : 0,
    vat: withVat && showSplit ? others.map((r) => ({ rate: r, gross: parseAmount(split[String(r)] || '') || 0 })).filter((l) => l.gross > 0) : [],
  });

  const save = async () => {
    const err = validate();
    if (err) return toast(err, 'error');
    setSaving(true);
    const desc = kind === 'file' ? description.trim() || tr('ملف من الكاسة') : description;
    try {
      if (isNew) {
        const fd = new FormData();
        fd.append('folder', 'register');
        fd.append('date', date);
        fd.append('description', desc);
        fd.append('notes', notes);
        fd.append('register', JSON.stringify(register()));
        for (const f of newFiles) fd.append('files', await prepareUpload(f));
        await api('/entries', { form: fd });
        toast(kind === 'file' ? tr('انحفظ ملف الكاسة · {0}', [ymLabel(date.slice(0, 7))]) : tr('انحفظ إقفال الكاسة · {0}', [iso(fmtEur(total))]));
      } else {
        await api(`/entries/${entry!.id}`, { method: 'PUT', body: { folder: 'register', date, description: desc, notes, register: register() } });
        qc.invalidateQueries({ queryKey: ['entry', String(entry!.id)] });
        toast(tr('انحفظت التعديلات'));
      }
      qc.invalidateQueries({ queryKey: ['month'] });
      qc.invalidateQueries({ queryKey: ['reports'] });
      syncNativeAlarms(); // today's "close the register" alarm is not needed any more
      nav(`/month/${date.slice(0, 7)}`, { replace: true });
    } catch (e: any) {
      toast(e.message, 'error');
    } finally {
      setSaving(false);
    }
  };

  const remove = async () => {
    if (!(await confirm({ title: tr('حذف؟'), text: tr('بيروح على سلة المحذوفات، وفيك ترجّعو من الإعدادات.'), confirm: tr('حذف'), danger: true }))) return;
    try {
      await api(`/entries/${entry!.id}`, { method: 'DELETE' });
      qc.invalidateQueries({ queryKey: ['month'] });
      toast(tr('انحذف (موجود بسلة المحذوفات)'));
      nav(-1);
    } catch (e: any) {
      toast(e.message, 'error');
    }
  };
  const removeFile = async (fileId: number) => {
    if (!(await confirm({ title: tr('حذف هالملف؟'), text: tr('الملف رح ينحذف نهائياً.'), confirm: tr('حذف'), danger: true }))) return;
    try {
      const e = await api<Entry>(`/entries/${entry!.id}/files/${fileId}`, { method: 'DELETE' });
      qc.setQueryData(['entry', String(entry!.id)], e);
      qc.invalidateQueries({ queryKey: ['month'] });
    } catch (e: any) {
      toast(e.message, 'error');
    }
  };

  const sym = currencySymbol();
  const amountField = (label: string, value: string, onChange: (v: string) => void, big = false) => (
    <Field label={label}>
      <div className="relative">
        <input className={cx('field num !pr-12 text-left font-bold', big ? 'text-2xl' : 'text-xl')} inputMode="decimal" dir="ltr" placeholder="0,00" value={value} onChange={(e) => onChange(e.target.value)} />
        <span className="pointer-events-none absolute inset-y-0 right-3.5 flex items-center text-base font-bold text-gray-400">{sym}</span>
      </div>
    </Field>
  );
  const fileTile = (name: string, url: string | null, onRemove: () => void, extra?: React.ReactNode) => (
    <div className="relative shrink-0">
      {url ? <img src={url} alt="" className="h-32 w-24 rounded-2xl object-cover ring-1 ring-gray-200" /> : (
        <div className="flex h-32 w-24 flex-col items-center justify-center gap-1 rounded-2xl bg-emerald-50 p-2 text-center text-emerald-700 ring-1 ring-emerald-100">
          {/\.(csv|xlsx?|ods|tsv)$/i.test(name) ? <FileSpreadsheet className="size-7" /> : <FileText className="size-7" />}
          <span className="line-clamp-3 break-all text-[10.5px] font-semibold" dir="ltr">{name}</span>
        </div>
      )}
      <button type="button" aria-label={tr('شيل')} onClick={onRemove} className="absolute top-1.5 end-1.5 flex size-7 items-center justify-center rounded-full bg-gray-900/70 text-white"><X className="size-4" /></button>
      {extra}
    </div>
  );

  return (
    <div className="mx-auto max-w-2xl animate-fade-up pb-24">
      <PageHeader back title={kind === 'file' ? tr('ملف من الكاسة') : tr('إقفال الكاسة')}
        actions={!isNew && <IconButton label={tr('حذف')} onClick={remove} className="text-red-600 hover:bg-red-50"><Trash2 className="size-5" /></IconButton>} />

      {isNew && (
        <Segmented className="mb-4" value={kind} onChange={(v) => setKind(v as Kind)} options={[
          { value: 'day', label: tr('إقفال اليوم') },
          { value: 'file', label: tr('ملف من الكاسة للمحاسب') },
        ]} />
      )}

      {/* The report: photo, PDF or the register's own file */}
      <Card className="mb-4 p-4">
        <div className="mb-1 text-[15px] font-bold">{kind === 'file' ? tr('الملف اللي طلّعته الكاسة') : tr('تقرير آخر النهار (Z-Bon)')}</div>
        <p className="mb-3 text-xs leading-relaxed text-gray-500">
          {kind === 'file'
            ? tr('أي ملف بتعطيك ياه الكاسة للمحاسب: تقرير الشهر، ملف DATEV أو DSFinV-K، Excel، CSV أو ZIP. بيروح للمحاسب متل ما هو.')
            : aiOn ? tr('صوّر الورقة أو ارفع الـPDF — البرنامج بيقرا الأرقام لحالو. أو اكتبها بإيدك تحت.') : tr('صوّر الورقة أو ارفع الـPDF، واكتب الأرقام تحت.')}
        </p>
        <div className="flex gap-2.5 overflow-x-auto pb-1 scrollbar-none">
          {existing.map((f) => (
            <div key={f.id} className="relative shrink-0">
              <a href={`/api/files/${f.id}`} target="_blank" rel="noreferrer" className="block">
                {f.mime.startsWith('image/') && !f.mime.includes('hei') ? (
                  <img src={`/api/files/${f.id}`} alt={f.original_name} className="h-32 w-24 rounded-2xl object-cover ring-1 ring-gray-200" />
                ) : (
                  <div className="flex h-32 w-24 flex-col items-center justify-center gap-1 rounded-2xl bg-emerald-50 p-2 text-center text-emerald-700 ring-1 ring-emerald-100">
                    <FileText className="size-7" />
                    <span className="line-clamp-3 break-all text-[10.5px] font-semibold" dir="ltr">{f.original_name}</span>
                    <span className="text-[10px] text-emerald-500">{fileSize(f.size)}</span>
                  </div>
                )}
              </a>
              <div className="absolute inset-x-1 bottom-1 flex justify-between">
                <button type="button" aria-label={tr('تحميل')} onClick={() => downloadFrom(`/files/${f.id}?download=1`, f.original_name)} className="flex size-7 items-center justify-center rounded-full bg-white/90 text-gray-700 shadow"><Download className="size-3.5" /></button>
                <button type="button" aria-label={tr('حذف الملف')} onClick={() => removeFile(f.id)} className="flex size-7 items-center justify-center rounded-full bg-white/90 text-red-600 shadow"><X className="size-3.5" /></button>
              </div>
            </div>
          ))}
          {previews.map((p, i) => fileTile(p.f.name, p.url, () => setNewFiles((x) => x.filter((_, j) => j !== i)),
            kind === 'day' && aiOn && isPicture(p.f) ? (
              <button type="button" onClick={() => readReport(p.f)} disabled={reading === 'busy'} className="absolute bottom-1.5 inset-x-1.5 flex h-7 items-center justify-center gap-1 rounded-full bg-white/95 text-[11px] font-bold text-brand-700 shadow">
                {reading === 'busy' ? <Loader2 className="size-3.5 animate-spin" /> : <Sparkles className="size-3.5" />} {tr('اقرا')}
              </button>
            ) : undefined))}
          <button type="button" onClick={shoot} className="flex h-32 w-24 shrink-0 flex-col items-center justify-center gap-1.5 rounded-2xl border-2 border-dashed border-brand-200 bg-brand-50/50 text-brand-700 transition hover:bg-brand-50 active:scale-95">
            <Camera className="size-7" />
            <span className="text-xs font-bold">{tr('صوّر')}</span>
          </button>
          <button type="button" onClick={pickFile} className="flex h-32 w-24 shrink-0 flex-col items-center justify-center gap-1.5 rounded-2xl border-2 border-dashed border-gray-200 text-gray-600 transition hover:bg-gray-50 active:scale-95">
            <Paperclip className="size-7" />
            <span className="px-1 text-center text-xs font-bold">{tr('ملف من الكاسة')}</span>
          </button>
        </div>
        {reading === 'busy' && <div className="mt-3 flex items-center gap-2.5 rounded-xl bg-brand-50 p-2.5 text-sm font-semibold text-brand-700"><BrandMark size={30} /> {tr('عم نقرا الأرقام من التقرير…')}</div>}
        {reading === 'done' && <div className="mt-3 flex items-center gap-2 rounded-xl bg-emerald-50 p-2.5 text-sm font-semibold text-emerald-800"><Sparkles className="size-4" /> {tr('الأرقام انقرت من التقرير — راجعها')}</div>}
      </Card>

      {kind === 'day' ? (
        <Card className="mb-4 space-y-4 p-4">
          <div className="flex items-center gap-2 text-[15px] font-bold"><Calculator className="size-4.5 text-brand-600" /> {tr('مبيعات اليوم')}</div>
          <Field label={tr('اليوم')}><input type="date" className="field" value={date} max={todayIso()} onChange={(e) => setDate(e.target.value)} /></Field>
          <div className="grid grid-cols-2 gap-3">
            {amountField(tr('كاش'), cash, setCash, true)}
            {amountField(tr('بطاقة'), card, setCard, true)}
          </div>
          {showOther ? amountField(tr('غير هيك (قسائم، على الحساب…)'), other, setOther)
            : <button type="button" onClick={() => setShowOther(true)} className="text-sm font-semibold text-brand-600">{tr('+ دفع بطريقة تانية (قسائم…)')}</button>}
          <div className="flex items-center justify-between rounded-2xl bg-gray-50 px-4 py-3">
            <span className="font-semibold text-gray-700">{tr('مجموع المبيعات')}</span>
            <Money cents={total} className="text-xl font-bold text-gray-900" />
          </div>

          {withVat && (
            <div className="rounded-2xl border border-gray-200 p-3.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-sm font-semibold text-gray-700">{tr('الضريبة')}</span>
                {!showSplit && others.length > 0 && (
                  <button type="button" onClick={() => setShowSplit(true)} className="text-sm font-semibold text-brand-600">{tr('تفصيل حسب النسبة')}</button>
                )}
              </div>
              {!showSplit ? (
                <p className="mt-1 text-sm text-gray-600">{tr('كل المبيعات بنسبة {0}', [fmtRate(std)])}</p>
              ) : (
                <div className="mt-2 space-y-2.5">
                  {others.map((r) => (
                    <div key={r} className="flex items-center gap-2">
                      <span className="w-28 shrink-0 text-sm text-gray-600">{r ? tr('منها بنسبة {0}', [fmtRate(r)]) : tr('منها بدون ضريبة')}</span>
                      <div className="relative flex-1">
                        <input className="field num !pr-10 text-left" inputMode="decimal" dir="ltr" placeholder="0,00" value={split[String(r)] || ''} onChange={(e) => setSplit({ ...split, [String(r)]: e.target.value })} />
                        <span className="pointer-events-none absolute inset-y-0 right-3 flex items-center text-sm font-bold text-gray-400">{sym}</span>
                      </div>
                    </div>
                  ))}
                  <div className={cx('flex items-center justify-between rounded-xl px-3 py-2 text-sm', rest < 0 ? 'bg-red-50 text-red-700' : 'bg-gray-50 text-gray-700')}>
                    <span>{rest < 0 ? tr('المبالغ أكبر من مجموع المبيعات') : tr('الباقي بنسبة {0}', [fmtRate(std)])}</span>
                    <Money cents={Math.max(0, rest)} className="font-semibold" />
                  </div>
                </div>
              )}
              {total > 0 && rest >= 0 && <p className="mt-2 text-xs text-gray-500">{tr('منها ضريبة: {0}', [iso(fmtEur(vatCents))])}</p>}
            </div>
          )}
        </Card>
      ) : (
        <Card className="mb-4 space-y-4 p-4">
          <Field label={tr('تابع لأي شهر؟')} hint={ymLabel(date.slice(0, 7))}>
            <input type="date" className="field" value={date} onChange={(e) => setDate(e.target.value)} />
          </Field>
          <Field label={tr('شو هالملف؟')}>
            <input className="field" value={description} placeholder={tr('مثلاً: تقرير الشهر من الكاسة')} onChange={(e) => setDescription(e.target.value)} />
          </Field>
        </Card>
      )}

      <Card className="mb-4 p-4">
        <Field label={tr('ملاحظة للمحاسب (اختياري)')}>
          <textarea className="field" rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder={kind === 'day' ? tr('مثلاً: نقص بالدرج ١٠ €') : ''} />
        </Field>
      </Card>

      <div className="fixed inset-x-0 bottom-[calc(4.5rem+env(safe-area-inset-bottom))] z-30 px-4 lg:static lg:px-0">
        <div className="mx-auto max-w-2xl">
          <Button size="lg" block loading={saving} onClick={save} icon={<Save className="size-5" />}>{tr('حفظ')}</Button>
        </div>
      </div>
    </div>
  );
}

/** First and last day of the month of a date (for "file of the month" defaults). */
export function monthEnd(date: string) {
  return ymRange(date.slice(0, 7)).end;
}
