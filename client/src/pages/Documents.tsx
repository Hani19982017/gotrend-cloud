import React, { useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Camera, FileSignature, FileText, Mail, Paperclip, Receipt, Sparkles, FolderOpen, Loader2 } from 'lucide-react';
import { api } from '../lib/api';
import type { AuthState, DocType, SmartDoc } from '../lib/types';
import { Badge, Button, Card, Empty, ErrorBox, Loading, PageHeader, Segmented, cx, useUi } from '../components/ui';
import ScanEditor from '../components/ScanEditor';
import { prepareUpload } from '../lib/image';
import { fmtDate, fmtEur, todayIso } from '../lib/format';
import { tr } from '../lib/i18n';
import { useCamera } from '../lib/camera';
import { syncNativeAlarms } from '../lib/native';
import { BrandMark } from '../components/Brand';

export const DOC_META: Record<DocType, { label: string; icon: React.ElementType; color: string }> = {
  contract: { label: tr('عقد'), icon: FileSignature, color: 'bg-violet-50 text-violet-600' },
  bill: { label: tr('فاتورة للدفع'), icon: Receipt, color: 'bg-amber-50 text-amber-600' },
  letter: { label: tr('رسالة'), icon: Mail, color: 'bg-sky-50 text-sky-600' },
  receipt: { label: tr('إيصال'), icon: FileText, color: 'bg-emerald-50 text-emerald-600' },
  other: { label: tr('مستند'), icon: FileText, color: 'bg-gray-100 text-gray-600' },
};

/** The one date that matters most for a document, with a label. */
export function keyDate(d: SmartDoc): { label: string; date: string; tone: 'red' | 'amber' | 'gray' } | null {
  const today = todayIso();
  const soon = new Date(Date.parse(`${today}T00:00:00Z`) + 30 * 86400000).toISOString().slice(0, 10);
  const pick = d.status !== 'active' ? null
    : d.cancel_by ? { label: tr('آخر يوم للإلغاء'), date: d.cancel_by }
      : d.payment_due ? { label: tr('آخر يوم للدفع'), date: d.payment_due }
        : d.end_date ? { label: tr('بينتهي'), date: d.end_date } : null;
  if (!pick) return null;
  return { ...pick, tone: pick.date < today ? 'red' : pick.date <= soon ? 'amber' : 'gray' };
}

const STATUS_LABEL: Record<SmartDoc['status'], string> = { active: '', paid: tr('مدفوعة'), cancelled: tr('ملغى'), ended: tr('منتهي') };

/** Upload one document: photo → scanner (crop) → upload → the AI reads it. */
export function useDocumentUpload() {
  const nav = useNavigate();
  const qc = useQueryClient();
  const { toast } = useUi();
  const auth = useQuery<AuthState>({ queryKey: ['auth'], queryFn: () => api('/auth/state') });
  const [scan, setScan] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const cam = useCamera();
  const send = async (file: File) => {
    setBusy(true);
    try {
      const fd = new FormData();
      fd.append('file', await prepareUpload(file));
      fd.append('analyze', auth.data?.flags.ai ? '1' : '0');
      const r = await api<{ document: SmartDoc; aiError: string | null }>('/documents', { form: fd });
      qc.invalidateQueries({ queryKey: ['documents'] });
      qc.invalidateQueries({ queryKey: ['upcoming'] });
      syncNativeAlarms();
      if (r.aiError) toast(r.aiError, 'error');
      else if (r.document.ai_status === 'done') toast(tr('الذكاء الاصطناعي قرا المستند ✓'));
      nav(`/documents/${r.document.id}`);
    } catch (e: any) {
      toast(e?.message || tr('صار خطأ'), 'error');
    } finally {
      setBusy(false);
    }
  };
  const pick = (files: FileList | null, camera: boolean) => {
    const f = files?.[0];
    if (!f) return;
    if (camera && f.type.startsWith('image/')) setScan(f);
    else send(f);
  };
  /** Live scanner: a cropped photo goes straight to the AI, a whole photo through the editor first. */
  const shoot = (fallback: () => void) => cam.open({ onFile: (f, cropped) => (cropped ? send(f) : setScan(f)), fallback });
  const overlay = (
    <>
      {scan && (
        <ScanEditor file={scan} onDone={(f) => { setScan(null); send(f); }} onSkip={(f) => { setScan(null); send(f); }} onCancel={() => setScan(null)} />
      )}
      {busy && (
        <div className="fixed inset-0 z-[80] flex flex-col items-center justify-center gap-4 bg-white/90 px-8 text-center backdrop-blur">
          <BrandMark size={84} />
          <div className="text-lg font-bold">{tr('الذكاء الاصطناعي عم يقرا المستند…')}</div>
          <div className="max-w-xs text-sm text-gray-500">{tr('بيلاقي نوع المستند، المبلغ، وآخر يوم للدفع أو للإلغاء، وبيحط التذكيرات لحاله. بياخد حوالي ١٠ ثواني.')}</div>
        </div>
      )}
    </>
  );
  return { pick, shoot, overlay, busy };
}

export default function DocumentsPage() {
  const [params, setParams] = useSearchParams();
  const type = (params.get('type') || 'all') as DocType | 'all';
  const q = useQuery<SmartDoc[]>({ queryKey: ['documents', type], queryFn: () => api(`/documents${type === 'all' ? '' : `?type=${type}`}`) });
  const camRef = useRef<HTMLInputElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const up = useDocumentUpload();
  // the smallest package: so many documents a month for the AI (the server counts; this only tells)
  const usage = useQuery<{ docsLimit: number | null; docsUsed: number | null }>({ queryKey: ['ai-usage'], queryFn: () => api('/ai/usage'), staleTime: 30_000 });

  return (
    <div className="animate-fade-up">
      <PageHeader title={tr('المستندات الذكية')} subtitle={tr('عقود، فواتير لازم تندفع، رسائل. الذكاء الاصطناعي بيقراها وبيذكرك بالمواعيد.')} />
      <input ref={camRef} type="file" accept="image/*" capture="environment" className="hidden" onChange={(e) => { up.pick(e.target.files, true); e.target.value = ''; }} />
      <input ref={fileRef} type="file" accept="image/*,application/pdf" className="hidden" onChange={(e) => { up.pick(e.target.files, false); e.target.value = ''; }} />
      {usage.data && usage.data.docsLimit !== null && (
        <div className="mb-3 rounded-2xl bg-violet-50 px-4 py-3 text-sm text-violet-900 ring-1 ring-violet-100" role="status">
          <span className="font-bold">{tr('الذكاء الاصطناعي: {0} من {1} مستندات لهالشهر', [usage.data.docsUsed ?? 0, usage.data.docsLimit])}</span>
          <span className="block text-violet-800/80">{tr('بباقة الأعمال ما في عدد محدد للمستندات، ضمن الاستخدام العادل.')}</span>
        </div>
      )}
      {/* very small phones (under 360 px): icon above the words, so long German words still fit */}
      <div className="mb-4 grid grid-cols-2 gap-3">
        <button type="button" onClick={() => up.shoot(() => camRef.current?.click())} className="group flex flex-col items-start gap-1.5 rounded-2xl bg-brand-600 p-4 text-start text-white shadow-[0_8px_20px_-8px_rgb(0_99_241/0.7)] transition active:scale-[0.98] min-[360px]:flex-row min-[360px]:items-center min-[360px]:gap-3">
          <Camera className="icon-pop size-6 shrink-0" />
          <span><span className="block font-bold">{tr('صوّر')}</span><span className="block text-xs text-white/80">{tr('عقد أو رسالة')}</span></span>
        </button>
        <button type="button" onClick={() => fileRef.current?.click()} className="group flex flex-col items-start gap-1.5 rounded-2xl bg-white p-4 text-start ring-1 ring-gray-200 transition hover:bg-gray-50 active:scale-[0.98] min-[360px]:flex-row min-[360px]:items-center min-[360px]:gap-3">
          <Paperclip className="icon-pop size-6 shrink-0 text-sky-600" />
          <span><span className="block font-bold text-gray-900">{tr('ارفع ملف')}</span><span className="block text-xs text-gray-500">{tr('PDF أو صورة')}</span></span>
        </button>
      </div>
      <Segmented className="mb-4" value={type} onChange={(v) => setParams(v === 'all' ? {} : { type: v })} options={[
        { value: 'all', label: tr('الكل') },
        { value: 'contract', label: tr('عقود') },
        { value: 'bill', label: tr('للدفع') },
        { value: 'letter', label: tr('رسائل') },
      ]} />
      {q.isLoading ? <Loading /> : q.error ? <ErrorBox error={q.error} /> : !q.data?.length ? (
        <Card><Empty icon={<FolderOpen className="size-7" />} title={tr('لسا ما في مستندات')} text={tr('صوّر عقد الكهربا أو التأمين أو أي رسالة، والذكاء الاصطناعي بيعرف لحاله إيمتى بينتهي وبيذكرك قبلها.')} /></Card>
      ) : (
        <Card className="divide-y divide-gray-100">
          {q.data.map((d) => {
            const meta = DOC_META[d.doc_type] || DOC_META.other;
            const k = keyDate(d);
            return (
              <Link key={d.id} to={`/documents/${d.id}`} className="flex items-center gap-3 px-4 py-3 transition hover:bg-gray-50">
                <span className={cx('flex size-11 shrink-0 items-center justify-center rounded-2xl', meta.color)}><meta.icon className="size-5" /></span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-semibold text-gray-900">{d.title || d.original_name || meta.label}</span>
                  <span className="block truncate text-sm text-gray-500">{[d.counterparty, d.amount_cents ? fmtEur(d.amount_cents) : ''].filter(Boolean).join(' · ') || meta.label}</span>
                </span>
                <span className="flex shrink-0 flex-col items-end gap-1">
                  {k && <Badge tone={k.tone}>{k.label}: {fmtDate(k.date)}</Badge>}
                  {d.status !== 'active' && <Badge tone="green">{STATUS_LABEL[d.status]}</Badge>}
                  {d.ai_status === 'failed' && <Badge tone="amber">{tr('ما انقرا')}</Badge>}
                </span>
              </Link>
            );
          })}
        </Card>
      )}
      {up.overlay}
    </div>
  );
}
