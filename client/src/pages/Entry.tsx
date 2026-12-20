import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Camera, Paperclip, Trash2, FileText, X, ExternalLink, Download, Save, CalendarDays, Check, Crop, HandCoins, StickyNote, FileCode2, Sparkles } from 'lucide-react';
import { api, downloadFrom } from '../lib/api';
import type { EInvoiceData, Entry, Folder, Loan, PaymentMethod, Subscription, Settings } from '../lib/types';
import { FOLDERS, METHODS, centsToInput, parseAmount, todayIso, ymLabel, folderLabel, fileSize, fmtEur, fmtDate, vatPart, fmtRate, currencySymbol } from '../lib/format';
import { prepareUpload } from '../lib/image';
import { captureStore } from '../lib/captureStore';
import { Button, Card, Field, Loading, ErrorBox, PageHeader, Chips, useUi, IconButton, Segmented } from '../components/ui';
import ScanEditor from '../components/ScanEditor';
import { isRtl, tr } from '../lib/i18n';
import { useCamera } from '../lib/camera';
import { useMe } from '../lib/perm';

type Draft = {
  folder: Folder;
  date: string;
  vendor: string;
  amount: string;
  payment_method: PaymentMethod;
  description: string;
  notes: string;
  subscription_id: string;
  vat_rate: string; // '' = unknown / none, '0' | '7' | '19'
  loan_kind: 'received' | 'repaid';
  due_date: string;
  related_id: string;
  doc_number: string;
  /** a service from abroad without VAT on the invoice (the company owes the VAT itself): supplier in the EU / outside */
  reverse_charge: '' | 'eu' | 'non_eu';
  account: string;
};

const isImage = (f: File) => f.type.startsWith('image/') && !/hei[cf]/i.test(f.type);

export default function EntryPage() {
  const { id } = useParams();
  const isNew = !id;
  const [sp] = useSearchParams();
  const nav = useNavigate();
  const qc = useQueryClient();
  const { toast, confirm } = useUi();

  const entryQ = useQuery<Entry>({ queryKey: ['entry', id], queryFn: () => api(`/entries/${id}`), enabled: !isNew });
  const subsQ = useQuery<Subscription[]>({ queryKey: ['subscriptions'], queryFn: () => api('/subscriptions') });
  const vendorsQ = useQuery<{ vendor: string; folder: Folder; payment_method: PaymentMethod }[]>({ queryKey: ['vendors'], queryFn: () => api('/vendors'), staleTime: 60_000 });
  const loansQ = useQuery<Loan[]>({ queryKey: ['loans'], queryFn: () => api('/loans') });
  const settingsQ = useQuery<Pick<Settings, 'tax' | 'meta'>>({ queryKey: ['settings'], queryFn: () => api('/settings'), staleTime: 60_000 });

  const [d, setD] = useState<Draft>(() => ({
    folder: (FOLDERS.some((f) => f.key === sp.get('folder')) ? sp.get('folder') : 'purchase') as Folder,
    date: sp.get('date') || todayIso(),
    vendor: sp.get('vendor') || '',
    amount: sp.get('amount') ? centsToInput(Number(sp.get('amount'))) : '',
    payment_method: (sp.get('method') as PaymentMethod) || 'card',
    description: sp.get('desc') || '',
    notes: '',
    subscription_id: sp.get('sub') || '',
    vat_rate: '',
    loan_kind: sp.get('loan') === 'repaid' ? 'repaid' : 'received',
    due_date: '',
    related_id: sp.get('related') || '',
    doc_number: '', reverse_charge: '', account: '',
  }));
  // Photos from the camera go through the scanner first; everything else straight into the list
  const [scanQueue, setScanQueue] = useState<File[]>(() => (captureStore.wantsScan() ? captureStore.peek().filter(isImage) : []));
  const [newFiles, setNewFiles] = useState<File[]>(() => (captureStore.wantsScan() ? captureStore.peek().filter((f) => !isImage(f)) : captureStore.peek()));
  const [recrop, setRecrop] = useState<number | null>(null);
  const scanTotal = useRef(scanQueue.length);
  const cam = useCamera();
  const [saving, setSaving] = useState(false);
  const [showMore, setShowMore] = useState(false);
  const loadedRef = useRef(false);
  const amountRef = useRef<HTMLInputElement>(null);
  const vatTouched = useRef(false);
  // The AI reads a new receipt (packages with that section) and fills the form in; the person checks and saves.
  const me = useMe();
  const aiReceipts = isNew && !!me.flags?.ai && me.has('receiptai');
  const aiTried = useRef<File | null>(null);
  const [aiState, setAiState] = useState<'idle' | 'reading' | 'done' | 'unclear'>('idle');

  useEffect(() => () => captureStore.clear(), []);
  useEffect(() => {
    if (isNew && d.folder !== 'bank' && !scanQueue.length) setTimeout(() => amountRef.current?.focus(), 250);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // With normal VAT, receipts usually contain the country's standard rate (Germany 19 %) — preselect it for new expenses
  const rates = settingsQ.data?.meta?.rates || [19, 7, 0];
  useEffect(() => {
    if (!isNew || vatTouched.current || !settingsQ.data) return;
    if (settingsQ.data.tax.mode === 'standard' && ['purchase', 'subscription', 'other'].includes(d.folder) && d.vat_rate === '') setD((p) => ({ ...p, vat_rate: String(rates[0]) }));
  }, [settingsQ.data, d.folder]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (entryQ.data && !loadedRef.current) {
      loadedRef.current = true;
      const e = entryQ.data;
      setD({
        folder: e.folder, date: e.date, vendor: e.vendor, amount: centsToInput(e.amount_cents), payment_method: e.payment_method, description: e.description,
        notes: e.notes, subscription_id: e.subscription_id ? String(e.subscription_id) : '', vat_rate: e.vat_rate === null || e.vat_rate === undefined ? '' : String(e.vat_rate),
        loan_kind: e.loan_kind === 'repaid' ? 'repaid' : 'received', due_date: e.due_date || '', related_id: e.related_id ? String(e.related_id) : '',
        doc_number: e.doc_number || '', reverse_charge: e.reverse_charge || '', account: e.account || '',
      });
      if (e.notes || e.description || e.doc_number || e.account) setShowMore(true);
    }
  }, [entryQ.data]);

  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => setD((p) => ({ ...p, [k]: v }));
  const previews = useMemo(() => newFiles.map((f) => ({ f, url: f.type.startsWith('image/') ? URL.createObjectURL(f) : null })), [newFiles]);
  useEffect(() => () => previews.forEach((p) => p.url && URL.revokeObjectURL(p.url)), [previews]);

  const subs = (subsQ.data || []).filter((s) => s.active);
  const ym = d.date.slice(0, 7);
  const isIncome = d.folder === 'income';
  const isBank = d.folder === 'bank';
  const isLoan = d.folder === 'loan';
  const isExpense = ['purchase', 'subscription', 'other'].includes(d.folder);
  const german = settingsQ.data?.meta?.country === 'DE';
  // An e-invoice: what the receipt keeps from it, or (new receipt) what was just read from the picked PDF
  const [readInvoice, setReadInvoice] = useState<EInvoiceData | null>(null);
  const einvoice = useMemo<EInvoiceData | null>(() => {
    if (readInvoice) return readInvoice;
    try { return entryQ.data?.einvoice_json ? JSON.parse(entryQ.data.einvoice_json) : null; } catch { return null; }
  }, [readInvoice, entryQ.data?.einvoice_json]);
  const aiRead = (file: File) => {
    if (!aiReceipts || aiTried.current || !['purchase', 'subscription', 'other'].includes(d.folder)) return;
    aiTried.current = file;
    setAiState('reading');
    (async () => {
      const send = file.type.startsWith('image/') ? await prepareUpload(file, 1800, 0.8) : file;
      const form = new FormData();
      form.append('file', send, send.name);
      const r = await api<{ is_receipt: boolean; vendor?: string; date?: string | null; doc_number?: string; amount_cents?: number | null; vat_rate?: number | null; vat_split?: string; description?: string; payment_method?: PaymentMethod | null }>('/ai/receipt', { form });
      if (!r.is_receipt) return setAiState('unclear');
      const withVat = settingsQ.data?.tax.mode === 'standard';
      if (withVat && (r.vat_rate !== null && r.vat_rate !== undefined || r.vat_split)) vatTouched.current = true;
      setD((p) => ({
        ...p,
        vendor: p.vendor || r.vendor || '',
        date: r.date || p.date,
        amount: p.amount || (r.amount_cents ? centsToInput(r.amount_cents) : ''),
        description: p.description || r.description || '',
        doc_number: p.doc_number || r.doc_number || '',
        payment_method: r.payment_method || p.payment_method,
        // one rate on the receipt: that one; several: none, and the split goes to the notes for the person to see
        vat_rate: !withVat ? p.vat_rate : r.vat_rate !== null && r.vat_rate !== undefined ? String(r.vat_rate) : r.vat_split ? '' : p.vat_rate,
        notes: p.notes || (r.vat_split ? `${tr('ضرايب الإيصال')}: ${r.vat_split}` : ''),
      }));
      if (r.doc_number || r.description || r.vat_split) setShowMore(true);
      setAiState('done');
    })().catch(() => setAiState('idle')); // no AI right now (busy, allowance used up): the form stays as it is
  };
  // a photo: once it went through the scanner
  useEffect(() => {
    if (!aiReceipts || scanQueue.length || aiTried.current) return;
    const img = newFiles.find((f) => f.type.startsWith('image/'));
    if (img && !newFiles.some((f) => f.type === 'application/pdf')) aiRead(img);
  }, [aiReceipts, newFiles, scanQueue.length]); // eslint-disable-line react-hooks/exhaustive-deps
  // A PDF picked for a new receipt may carry its own data (ZUGFeRD): supplier, number, date, amount and VAT fill
  // themselves in, exactly as the supplier wrote them. Fields the person already typed stay as they are.
  const probed = useRef<File | null>(null);
  useEffect(() => {
    const pdf = isNew ? newFiles.find((f) => f.type === 'application/pdf') : undefined;
    if (!pdf || probed.current === pdf || !['purchase', 'subscription', 'other'].includes(d.folder)) return;
    probed.current = pdf;
    const form = new FormData();
    form.append('file', pdf, pdf.name);
    api<{ einvoice: boolean; fields?: { vendor: string; date: string; description: string; amount_cents: number; vat_rate: number | null; doc_number: string; notes: string; reverse_charge?: 'eu' | 'non_eu' | null }; data?: EInvoiceData }>('/einvoice/read', { form })
      .then((r) => {
        if (!r.einvoice || !r.fields || !r.data) return aiRead(pdf); // an ordinary PDF: the AI reads it
        const f = r.fields;
        vatTouched.current = true;
        setReadInvoice(r.data);
        setD((p) => ({
          ...p,
          vendor: p.vendor || f.vendor, date: f.date || p.date, amount: p.amount || centsToInput(f.amount_cents), description: p.description || f.description,
          notes: p.notes || f.notes, doc_number: p.doc_number || f.doc_number,
          vat_rate: f.reverse_charge ? '' : f.vat_rate === null ? '' : String(f.vat_rate), reverse_charge: f.reverse_charge || '',
        }));
        setShowMore(true);
        toast(tr('هي فاتورة إلكترونية: عبّينا البيانات من الملف'), 'info');
      })
      .catch(() => aiRead(pdf));
  }, [isNew, newFiles, d.folder, toast]);
  const openLoans = (loansQ.data || []).filter((l) => l.remaining_cents > 0 || String(l.id) === d.related_id);

  const onVendor = (v: string) => {
    set('vendor', v);
    const known = vendorsQ.data?.find((x) => x.vendor.toLowerCase() === v.trim().toLowerCase());
    if (known && isNew && !isLoan) setD((p) => ({ ...p, vendor: v, folder: ['bank', 'loan'].includes(known.folder) ? p.folder : known.folder, payment_method: known.payment_method }));
  };
  const onSub = (sid: string) => {
    const s = subs.find((x) => String(x.id) === sid);
    setD((p) => ({ ...p, subscription_id: sid, ...(s ? { vendor: p.vendor || s.vendor || s.name, amount: p.amount || centsToInput(s.amount_cents), payment_method: s.payment_method, description: p.description || s.name } : {}) }));
  };
  const onRelated = (rid: string) => {
    const l = openLoans.find((x) => String(x.id) === rid);
    setD((p) => ({ ...p, related_id: rid, ...(l ? { vendor: l.lender, amount: p.amount || centsToInput(l.remaining_cents) } : {}) }));
  };

  const uploadToExisting = async (files: File[]) => {
    setSaving(true);
    try {
      const fd = new FormData();
      for (const f of files) fd.append('files', await prepareUpload(f));
      const r = await api<{ entry: Entry; duplicates: unknown[] }>(`/entries/${id}/files`, { form: fd });
      qc.setQueryData(['entry', id], r.entry);
      qc.invalidateQueries({ queryKey: ['month'] });
      toast(r.duplicates.length ? tr('انضاف — بس انتبه، هالملف مرفوع قبل بمكان تاني') : tr('انضاف الملف'), r.duplicates.length ? 'info' : 'success');
    } catch (e: any) {
      toast(e.message, 'error');
    } finally {
      setSaving(false);
    }
  };

  const addFiles = async (files: File[]) => {
    if (!files.length) return;
    if (isNew) {
      setNewFiles((p) => [...p, ...files]);
      return;
    }
    await uploadToExisting(files);
  };

  const pick = (camera: boolean) => {
    if (camera) {
      cam.open({
        onFile: (f, cropped) => {
          if (cropped) return addFiles([f]);
          scanTotal.current = 1;
          setScanQueue([f]);
        },
        fallback: () => pickNative(true),
      });
      return;
    }
    pickNative(false);
  };
  const pickNative = (camera: boolean) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = camera ? 'image/*' : 'image/*,application/pdf';
    if (camera) input.setAttribute('capture', 'environment');
    input.multiple = !camera;
    input.onchange = () => {
      const files = Array.from(input.files || []);
      if (camera) {
        const imgs = files.filter(isImage);
        scanTotal.current = imgs.length;
        setScanQueue(imgs);
        addFiles(files.filter((f) => !isImage(f)));
      } else {
        addFiles(files);
      }
    };
    input.click();
  };

  // Scanner results
  const scanDone = (f: File) => {
    if (recrop !== null) {
      setNewFiles((p) => p.map((x, i) => (i === recrop ? f : x)));
      setRecrop(null);
      return;
    }
    setScanQueue((q) => q.slice(1));
    addFiles([f]);
  };
  const scanCancel = () => {
    if (recrop !== null) { setRecrop(null); return; }
    setScanQueue((q) => q.slice(1));
  };
  const scanning = recrop !== null ? newFiles[recrop] : scanQueue[0];

  const validate = () => {
    if (!d.date) return tr('اختار التاريخ');
    if (!isBank) {
      const a = parseAmount(d.amount);
      if (a === null || a <= 0) return tr('اكتب المبلغ');
    }
    if (isLoan && !d.vendor.trim()) return tr('اكتب من مين القرض');
    if (!isBank && !isLoan && !d.vendor.trim()) return isIncome ? tr('اكتب اسم العميل') : tr('اكتب من وين اشتريت (المتجر أو الشركة)');
    if (isBank && isNew && !newFiles.length) return tr('ارفع ملف كشف الحساب');
    return null;
  };

  const payload = () => {
    const amount = parseAmount(d.amount) ?? 0;
    return {
      folder: d.folder, date: d.date, vendor: d.vendor.trim(), amount, payment_method: d.payment_method, description: d.description, notes: d.notes,
      subscription_id: ['subscription', 'other'].includes(d.folder) && d.subscription_id ? d.subscription_id : '',
      vat_rate: isBank || isLoan || d.reverse_charge ? '' : d.vat_rate,
      reverse_charge: isExpense ? d.reverse_charge : '',
      doc_number: isBank || isLoan ? '' : d.doc_number.trim(),
      account: isExpense ? d.account.trim() : '',
      loan_kind: isLoan ? d.loan_kind : '',
      due_date: isLoan && d.loan_kind === 'received' ? d.due_date : '',
      related_id: isLoan && d.loan_kind === 'repaid' ? d.related_id : '',
    };
  };

  const save = async () => {
    const err = validate();
    if (err) return toast(err, 'error');
    if (scanQueue.length) return toast(tr('كمّل قص الصور أول'), 'error');
    setSaving(true);
    try {
      const body = payload();
      if (isNew) {
        const fd = new FormData();
        for (const [k, v] of Object.entries(body)) fd.append(k, String(v ?? ''));
        for (const f of newFiles) fd.append('files', await prepareUpload(f));
        const r = await api<{ entry: Entry; duplicates: unknown[] }>('/entries', { form: fd });
        captureStore.clear();
        qc.invalidateQueries({ queryKey: ['month'] });
        qc.invalidateQueries({ queryKey: ['vendors'] });
        qc.invalidateQueries({ queryKey: ['loans'] });
        qc.invalidateQueries({ queryKey: ['reports'] });
        if (r.duplicates.length) toast(tr('انحفظ — بس انتبه، هالملف مرفوع قبل. تأكد إنو مو مكرر'), 'info');
        else toast(tr('انحفظ بـ {0} · {1}', [folderShort(d.folder), ymLabel(ym)]));
        nav(`/month/${ym}`, { replace: true });
      } else {
        await api(`/entries/${id}`, { method: 'PUT', body: { ...body, subscription_id: body.subscription_id || null, related_id: body.related_id || null } });
        qc.invalidateQueries({ queryKey: ['month'] });
        qc.invalidateQueries({ queryKey: ['entry', id] });
        qc.invalidateQueries({ queryKey: ['loans'] });
        qc.invalidateQueries({ queryKey: ['reports'] });
        toast(tr('انحفظت التعديلات'));
        nav(-1);
      }
    } catch (e: any) {
      toast(e.message, 'error');
    } finally {
      setSaving(false);
    }
  };

  const remove = async () => {
    if (!(await confirm({ title: tr('حذف الإيصال؟'), text: tr('بيروح على سلة المحذوفات، وفيك ترجّعو من الإعدادات.'), confirm: tr('حذف'), danger: true }))) return;
    try {
      await api(`/entries/${id}`, { method: 'DELETE' });
      qc.invalidateQueries({ queryKey: ['month'] });
      qc.invalidateQueries({ queryKey: ['loans'] });
      toast(tr('انحذف (موجود بسلة المحذوفات)'));
      nav(-1);
    } catch (e: any) {
      toast(e.message, 'error');
    }
  };

  const removeFile = async (fileId: number) => {
    if (!(await confirm({ title: tr('حذف هالملف؟'), text: tr('الملف رح ينحذف نهائياً من هالإيصال.'), confirm: tr('حذف'), danger: true }))) return;
    try {
      const e = await api<Entry>(`/entries/${id}/files/${fileId}`, { method: 'DELETE' });
      qc.setQueryData(['entry', id], e);
      qc.invalidateQueries({ queryKey: ['month'] });
    } catch (e: any) {
      toast(e.message, 'error');
    }
  };

  if (!isNew && entryQ.isLoading) return <Loading />;
  if (!isNew && entryQ.error) return <><PageHeader back title={tr('إيصال')} /><ErrorBox error={entryQ.error} /></>;
  const existingFiles = entryQ.data?.files || [];
  const amountCents = Math.round((parseAmount(d.amount) || 0) * 100);
  const vatCents = d.vat_rate ? vatPart(amountCents, Number(d.vat_rate)) : 0;
  const filesLabel = isBank ? tr('ملف كشف الحساب') : isLoan ? tr('عقد القرض أو إثبات التحويل (اختياري)') : tr('الإيصال / الفاتورة');
  const vendorLabel = isLoan ? (d.loan_kind === 'repaid' ? tr('لمين رجّعت؟') : tr('من مين القرض؟')) : isIncome ? tr('العميل') : tr('من وين؟ (المتجر / الشركة)');

  return (
    <div className="mx-auto max-w-2xl animate-fade-up">
      <PageHeader back title={isNew ? (isLoan ? tr('قرض جديد') : tr('إيصال جديد')) : isLoan ? tr('تفاصيل القرض') : tr('تفاصيل الإيصال')}
        actions={!isNew && <IconButton label={tr('حذف')} onClick={remove} className="text-red-600 hover:bg-red-50"><Trash2 className="size-5" /></IconButton>} />

      {/* Files */}
      <Card className="mb-4 p-4">
        <div className="mb-3 flex items-center justify-between">
          <span className="text-[13px] font-semibold text-gray-700">{filesLabel}</span>
          <span className="text-xs text-gray-400">{tr('صور أو PDF')}</span>
        </div>
        <div className="flex gap-2.5 overflow-x-auto pb-1 scrollbar-none">
          {existingFiles.map((f) => (
            <div key={f.id} className="relative shrink-0">
              <a href={`/api/files/${f.id}`} target="_blank" rel="noreferrer" className="block">
                {f.mime.startsWith('image/') && !f.mime.includes('hei') ? (
                  <img src={`/api/files/${f.id}`} alt={f.original_name} className="h-36 w-28 rounded-2xl object-cover ring-1 ring-gray-200" />
                ) : (
                  <div className="flex h-36 w-28 flex-col items-center justify-center gap-1 rounded-2xl bg-red-50 p-2 text-center text-red-600 ring-1 ring-red-100">
                    <FileText className="size-7" />
                    <span className="line-clamp-2 text-[11px] font-semibold" dir="ltr">{f.original_name}</span>
                    <span className="text-[10px] text-red-400">{fileSize(f.size)}</span>
                  </div>
                )}
              </a>
              <div className="absolute inset-x-1 bottom-1 flex justify-between">
                <button aria-label={tr('تحميل')} onClick={() => downloadFrom(`/files/${f.id}?download=1`, f.original_name)} className="flex size-7 items-center justify-center rounded-full bg-white/90 text-gray-700 shadow"><Download className="size-3.5" /></button>
                <button aria-label={tr('حذف الملف')} onClick={() => removeFile(f.id)} className="flex size-7 items-center justify-center rounded-full bg-white/90 text-red-600 shadow"><X className="size-3.5" /></button>
              </div>
            </div>
          ))}
          {previews.map((p, i) => (
            <div key={i} className="relative shrink-0">
              {p.url ? (
                <img src={p.url} alt="" className="h-36 w-28 rounded-2xl object-cover ring-1 ring-gray-200" />
              ) : (
                <div className="flex h-36 w-28 flex-col items-center justify-center gap-1 rounded-2xl bg-red-50 p-2 text-center text-red-600 ring-1 ring-red-100">
                  <FileText className="size-7" />
                  <span className="line-clamp-2 text-[11px] font-semibold" dir="ltr">{p.f.name}</span>
                </div>
              )}
              <button aria-label={tr('شيل')} onClick={() => setNewFiles((x) => x.filter((_, j) => j !== i))} className="absolute top-1.5 end-1.5 flex size-7 items-center justify-center rounded-full bg-gray-900/70 text-white"><X className="size-4" /></button>
              {p.url && isImage(p.f) && (
                <button aria-label={tr('قص')} onClick={() => setRecrop(i)} className="absolute bottom-1.5 start-1.5 flex h-7 items-center gap-1 rounded-full bg-white/90 px-2 text-xs font-bold text-gray-800 shadow"><Crop className="size-3.5" /> {tr('قص')}</button>
              )}
            </div>
          ))}
          <button type="button" onClick={() => pick(true)} className="group flex h-36 w-28 shrink-0 flex-col items-center justify-center gap-1.5 rounded-2xl border-2 border-dashed border-brand-200 bg-brand-50/50 text-brand-700 transition hover:bg-brand-50 active:scale-95">
            <Camera className="icon-pop size-7" />
            <span className="text-xs font-bold">{existingFiles.length + newFiles.length ? tr('صفحة كمان') : tr('صوّر')}</span>
          </button>
          <button type="button" onClick={() => pick(false)} className="group flex h-36 w-28 shrink-0 flex-col items-center justify-center gap-1.5 rounded-2xl border-2 border-dashed border-gray-200 text-gray-600 transition hover:bg-gray-50 active:scale-95">
            <Paperclip className="icon-pop size-7" />
            <span className="text-xs font-bold">{tr('ملف / PDF')}</span>
          </button>
        </div>
      </Card>

      {/* Fields */}
      <Card className="space-y-4 p-4">
        <Field label={tr('المجلد')} group>
          <Chips value={d.folder} onChange={(v) => set('folder', v)} options={FOLDERS.filter((f) => f.key !== 'register').map((f) => ({ value: f.key, label: f.short }))} />
        </Field>

        {isLoan && (
          <div className="rounded-2xl bg-teal-50/70 p-3 ring-1 ring-teal-100">
            <div className="mb-2 flex items-center gap-1.5 text-sm font-bold text-teal-800"><HandCoins className="size-4.5" /> {tr('القروض مو دخل ولا مصروف')}</div>
            <p className="mb-3 text-xs leading-relaxed text-teal-900/80">{tr('بتنحفظ لحالها وبتطلع بملف المحاسب مع تاريخ الرجوع والملاحظة، بس ما بتأثر على الربح.')}</p>
            <Segmented size="sm" value={d.loan_kind} onChange={(v) => set('loan_kind', v)} options={[{ value: 'received', label: tr('استلمت قرض') }, { value: 'repaid', label: tr('رجّعت دفعة') }]} />
          </div>
        )}

        {!isBank && (
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <Field label={isLoan ? tr('المبلغ') : isIncome ? tr('المبلغ المستلم') : tr('المبلغ (شامل الضريبة)')}>
              <div className="relative">
                <input ref={amountRef} className="field num !pr-10 text-left text-2xl font-bold" inputMode="decimal" placeholder="0,00" value={d.amount}
                  onChange={(e) => set('amount', e.target.value)} dir="ltr" />
                <span className="pointer-events-none absolute inset-y-0 right-3.5 flex items-center text-lg font-bold text-gray-400">{currencySymbol()}</span>
              </div>
            </Field>
            <Field label={vendorLabel}>
              <input className="field" list="gt-vendors" value={d.vendor} onChange={(e) => onVendor(e.target.value)}
                placeholder={isLoan ? tr('اسم الشخص أو البنك') : isIncome ? tr('اسم العميل') : tr('مثلاً: Amazon, MediaMarkt')} autoComplete="off" />
              <datalist id="gt-vendors">{(vendorsQ.data || []).map((v) => <option key={v.vendor} value={v.vendor} />)}</datalist>
            </Field>
          </div>
        )}

        <Field label={isLoan ? (d.loan_kind === 'repaid' ? tr('تاريخ الدفعة') : tr('تاريخ الاستلام')) : tr('التاريخ')}
          hint={<span className="inline-flex items-center gap-1"><CalendarDays className="size-3.5" /> {tr('رح ينحفظ بـ')} <b className="text-gray-700">{ymLabel(ym)}</b> {isRtl ? '←' : '→'} {folderLabel(d.folder)}</span>}>
          <input type="date" className="field" value={d.date} onChange={(e) => set('date', e.target.value)} required />
        </Field>

        {isLoan && d.loan_kind === 'received' && (
          <Field label={tr('لازم يرجع لغاية')} hint={tr('اختياري — بيطلع للمحاسب وبيذكّرك لما يقرب الموعد')}>
            <input type="date" className="field" value={d.due_date} onChange={(e) => set('due_date', e.target.value)} />
          </Field>
        )}
        {isLoan && d.loan_kind === 'repaid' && (
          <Field label={tr('تابع لأي قرض؟')} hint={openLoans.length ? undefined : tr('ما في قروض مفتوحة مسجلة')}>
            <select className="field" value={d.related_id} onChange={(e) => onRelated(e.target.value)}>
              <option value="">{tr('اختار القرض')}</option>
              {openLoans.map((l) => <option key={l.id} value={l.id}>{`${l.lender} · ${fmtDate(l.date)} · ${tr('باقي')} ${fmtEur(l.remaining_cents)}`}</option>)}
            </select>
          </Field>
        )}

        {!isBank && (
          <Field label={isLoan ? tr('كيف انحولت المصاري؟') : isIncome ? tr('طريقة الاستلام') : tr('طريقة الدفع')} group>
            <Chips value={d.payment_method} onChange={(v) => set('payment_method', v)} options={METHODS.map((m) => ({ value: m.key, label: m.label }))} />
          </Field>
        )}

        {!isBank && !isLoan && (
          <Field label={tr('ضريبة القيمة المضافة ضمن المبلغ')} group
            hint={d.reverse_charge ? tr('الفاتورة بدون ضريبة لأنها من برّا ألمانيا (مثل Meta أو Google). البرنامج بيحسب ضريبتها بكشف الضريبة وبملف المحاسب.')
              : d.vat_rate && vatCents ? tr('منها ضريبة: {0}', [fmtEur(vatCents)]) : tr('إذا الإيصال مكتوب عليه ضريبة (MwSt, VAT, btw, TVA …)')}>
            <Chips value={d.reverse_charge ? `rc:${d.reverse_charge}` : d.vat_rate}
              onChange={(v) => {
                vatTouched.current = true;
                if (v.startsWith('rc:')) setD((p) => ({ ...p, reverse_charge: v.slice(3) as Draft['reverse_charge'], vat_rate: '' }));
                else setD((p) => ({ ...p, reverse_charge: '', vat_rate: v }));
              }}
              options={[{ value: '', label: tr('ما في / ما بعرف') },
                // the rates of the company's country, plus the receipt's own rate if it came from another country's list
                ...[...rates, ...(d.vat_rate !== '' && !rates.includes(Number(d.vat_rate)) ? [Number(d.vat_rate)] : [])].map((r) => ({ value: String(r), label: fmtRate(r) })),
                // Germany: an invoice from abroad without VAT, for which the company owes the VAT itself (§ 13b UStG)
                ...(german && isExpense ? [{ value: 'rc:eu', label: tr('من شركة بأوروبا') }, { value: 'rc:non_eu', label: tr('من شركة برّا أوروبا') }] : [])]} />
          </Field>
        )}
        {aiState !== 'idle' && (
          <div className={`flex items-start gap-2 rounded-2xl p-3.5 text-sm ring-1 ${aiState === 'unclear' ? 'bg-amber-50 text-amber-900 ring-amber-100' : 'bg-violet-50 text-violet-900 ring-violet-100'}`} role="status">
            <Sparkles className={`mt-0.5 size-4.5 shrink-0 ${aiState === 'reading' ? 'animate-pulse' : ''}`} />
            <span>{aiState === 'reading' ? tr('الذكاء الاصطناعي عم يقرا الإيصال…')
              : aiState === 'done' ? tr('الذكاء الاصطناعي عبّى البيانات من الإيصال. راجع المبلغ والضريبة قبل ما تحفظ.')
                : tr('ما قدر الذكاء الاصطناعي يقرا هالإيصال. عبّي البيانات بإيدك.')}</span>
          </div>
        )}
        {einvoice && (
          <div className="group rounded-2xl bg-indigo-50 p-3.5 text-sm text-indigo-900 ring-1 ring-indigo-100">
            <div className="flex items-center gap-2 font-bold"><FileCode2 className="icon-pop size-4.5" /> {tr('فاتورة إلكترونية')} <span className="num font-semibold" dir="ltr">{einvoice.number}</span></div>
            <div className="mt-1 text-indigo-800">{tr('البيانات مقروءة من الملف نفسه، مو تخمين.')}</div>
            {einvoice.taxes.filter((x) => x.rate > 0).length > 1 && (
              <ul className="mt-1.5 space-y-0.5">
                {einvoice.taxes.filter((x) => x.rate > 0).map((x) => <li key={x.rate}>{fmtRate(x.rate)}: {fmtEur(x.tax_cents)} {tr('ضريبة على')} {fmtEur(x.base_cents)}</li>)}
              </ul>
            )}
            {einvoice.payment?.iban && <div className="mt-1.5" dir="ltr">IBAN {einvoice.payment.iban}</div>}
          </div>
        )}

        {['subscription', 'other'].includes(d.folder) && subs.length > 0 && (
          <Field label={tr('تابع لاشتراك ثابت؟')} hint={tr('بيعلّم الاشتراك كمكتمل بقائمة الشهر')}>
            <select className="field" value={d.subscription_id} onChange={(e) => onSub(e.target.value)}>
              <option value="">{tr('لا')}</option>
              {subs.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          </Field>
        )}

        {!showMore && !isLoan ? (
          <button type="button" onClick={() => setShowMore(true)} className="text-sm font-semibold text-brand-600">{tr('+ وصف أو ملاحظة للمحاسب')}</button>
        ) : (
          <>
            <Field label={tr('الوصف')} hint={isLoan ? tr('مثلاً: لشراء كاميرا للشركة') : tr('شو اشتريت؟ بيساعد المحاسب')}>
              <input className="field" value={d.description} onChange={(e) => set('description', e.target.value)} placeholder={isLoan ? tr('لشو القرض؟') : tr('مثلاً: شاشة للمكتب')} />
            </Field>
            {!isBank && !isLoan && (
              <Field label={isIncome ? tr('رقم الفاتورة') : tr('رقم فاتورة المورّد')} hint={tr('اختياري — بيساعد المحاسب يلاقي الدفعة')}>
                <input className="field" dir="ltr" value={d.doc_number} onChange={(e) => set('doc_number', e.target.value.slice(0, 60))} />
              </Field>
            )}
            {german && isExpense && !d.reverse_charge && (
              <Field label={tr('حساب المحاسب')} hint={tr('اختياري — إذا محاسبك عطاك رقم حساب لهالنوع من المصاريف (٤ أرقام)')}>
                <input className="field" dir="ltr" inputMode="numeric" value={d.account} onChange={(e) => set('account', e.target.value.replace(/\D/g, '').slice(0, 4))} />
              </Field>
            )}
            <NotesField value={d.notes} onChange={(v) => set('notes', v)} placeholder={isLoan ? tr('مثلاً: قرض من أخي، لازم يرجع على ٣ دفعات لغاية آخر السنة') : ''} />
          </>
        )}
      </Card>

      <div className="safe-bottom sticky bottom-[calc(4.6rem+env(safe-area-inset-bottom))] z-30 mt-4 lg:bottom-4">
        <Button size="lg" block loading={saving} onClick={save} icon={isNew ? <Check className="size-5" /> : <Save className="size-5" />} className="h-14 text-[17px] shadow-xl">
          {isNew ? tr('حفظ') : tr('حفظ التعديلات')}
        </Button>
      </div>
      {!isNew && entryQ.data && (
        <p className="mt-3 text-center text-xs text-gray-400">
          {tr('أُضيف')} {entryQ.data.created_at.slice(0, 10).split('-').reverse().join('.')}
          {existingFiles.length > 0 && <> · <a className="inline-flex items-center gap-0.5" href={`/api/files/${existingFiles[0].id}`} target="_blank" rel="noreferrer">{tr('فتح الملف')} <ExternalLink className="size-3" /></a></>}
        </p>
      )}

      {scanning && (
        <ScanEditor key={`${recrop ?? 'q'}-${scanning.name}-${scanning.size}-${scanQueue.length}`} file={scanning}
          position={recrop === null ? { index: scanTotal.current - scanQueue.length, total: scanTotal.current } : undefined}
          onDone={scanDone} onSkip={(f) => (recrop !== null ? setRecrop(null) : scanDone(f))} onCancel={scanCancel} />
      )}
    </div>
  );
}

export function NotesField({ value, onChange, placeholder }: { value: string; onChange: (v: string) => void; placeholder?: string }) {
  return (
    <Field label={<span className="inline-flex items-center gap-1.5"><StickyNote className="size-4 text-amber-500" /> {tr('ملاحظة للمحاسب')}</span>}
      hint={tr('بتطلع واضحة بملف المحاسب الشهري بس — ما بتطلع على أي فاتورة أو للعميل')}>
      <textarea className="field" rows={3} value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} />
    </Field>
  );
}

function folderShort(f: Folder) {
  return FOLDERS.find((x) => x.key === f)?.label || f;
}
