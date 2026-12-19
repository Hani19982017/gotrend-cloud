import React from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { Plus, Receipt, FolderOpen, Camera, Calculator, FileSpreadsheet } from 'lucide-react';
import { api } from '../lib/api';
import type { Entry, Folder, MonthData } from '../lib/types';
import { ymLabel, folderLabel, clientName, fmtDayMonth, statusInfo, defaultDateFor, fmtEur } from '../lib/format';
import { Button, Card, Loading, ErrorBox, PageHeader, Empty, Money, Badge, Section } from '../components/ui';
import EntryRow from '../components/EntryRow';
import { useCapture } from '../components/Layout';
import { tr } from '../lib/i18n';
import { useCamera } from '../lib/camera';
import { useBankUpload } from './Bank';
import { useMe } from '../lib/perm';

export default function FolderPage() {
  const { ym = '', folder = 'purchase' } = useParams();
  const nav = useNavigate();
  const capture = useCapture();
  const camera = useCamera();
  const bankUpload = useBankUpload();
  const me = useMe();
  const { data, isLoading, error } = useQuery<MonthData>({ queryKey: ['month', ym], queryFn: () => api(`/months/${ym}`) });

  const isInvoices = folder === 'invoices';
  const title = isInvoices ? tr('فواتير العملاء') : folderLabel(folder as Folder);
  const header = <PageHeader back={`/month/${ym}`} title={title} subtitle={ymLabel(ym)} />;
  if (isLoading) return <>{header}<Loading /></>;
  if (error || !data) return <>{header}<ErrorBox error={error} /></>;

  const pickFiles = (f: Folder) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'image/*,application/pdf';
    input.multiple = true;
    input.onchange = () => {
      const files = Array.from(input.files || []);
      if (files.length) capture.openWithFiles(files, { folder: f });
    };
    input.click();
  };

  if (isInvoices) {
    const manual = data.entries.income;
    return (
      <div className="animate-fade-up">
        {header}
        <div className="mb-4 flex gap-2">
          <Button icon={<Plus className="size-5" />} onClick={() => nav('/invoices/new')}>{tr('فاتورة جديدة')}</Button>
          <Button variant="secondary" onClick={() => pickFiles('income')}>{tr('ارفع فاتورة خارجية')}</Button>
        </div>
        {data.invoices.length === 0 && manual.length === 0 ? (
          <Card><Empty icon={<Receipt className="size-6" />} title={tr('ما في فواتير بهالشهر')} text={tr('الفواتير اللي بتصدرها من البرنامج بتنحط هون تلقائياً حسب تاريخها.')} /></Card>
        ) : (
          <>
            {data.invoices.length > 0 && (
              <Section title={tr('صادرة من البرنامج')}>
                <Card className="divide-y divide-gray-100">
                  {data.invoices.map((i) => {
                    const s = statusInfo(i.kind, i.status);
                    return (
                      <Link key={i.id} to={`/invoices/${i.id}`} className="flex items-center gap-3 p-3.5 transition hover:bg-gray-50">
                        <div className="min-w-0 flex-1">
                          <div className="truncate font-semibold text-gray-900">{clientName(i.client)}</div>
                          <div className="flex items-center gap-1.5 text-xs text-gray-500"><span className="num">{i.number}</span> · {fmtDayMonth(i.issue_date)}</div>
                        </div>
                        <div className="flex flex-col items-end gap-1">
                          <Money cents={i.total_cents} className="font-bold text-gray-900" />
                          <Badge tone={s.tone}>{s.label}</Badge>
                        </div>
                      </Link>
                    );
                  })}
                </Card>
              </Section>
            )}
            {manual.length > 0 && (
              <Section title={tr('فواتير خارجية (إدخال يدوي)')}>
                <Card className="divide-y divide-gray-100">{manual.map((e) => <EntryRow key={e.id} entry={e} income />)}</Card>
              </Section>
            )}
          </>
        )}
      </div>
    );
  }

  if (folder === 'register') {
    const reg = data.entries.register || [];
    const t = data.totals;
    const info = (e: Entry) => { try { return JSON.parse(e.register_json || '{}'); } catch { return {}; } };
    return (
      <div className="animate-fade-up">
        {header}
        <div className="mb-4 flex flex-wrap gap-2">
          <Button icon={<Calculator className="size-5" />} onClick={() => nav(`/entry/new?folder=register&date=${defaultDateFor(ym)}`)}>{tr('إقفال اليوم')}</Button>
          <Button variant="secondary" icon={<FileSpreadsheet className="size-5" />} onClick={() => nav(`/entry/new?folder=register&kind=file&date=${defaultDateFor(ym)}`)}>{tr('ملف من الكاسة')}</Button>
        </div>
        {reg.length > 0 && (
          <Card className="mb-4 grid grid-cols-3 divide-x divide-gray-100 rtl:divide-x-reverse">
            <div className="px-2 py-3.5 text-center"><div className="text-xs text-gray-500">{tr('أيام مسجّلة')}</div><div className="num mt-0.5 text-base font-bold">{t.register_days || 0}</div></div>
            <div className="px-2 py-3.5 text-center"><div className="text-xs text-gray-500">{tr('كاش')}</div><Money cents={t.register_cash_cents || 0} className="mt-0.5 block whitespace-nowrap text-base font-bold" /></div>
            <div className="px-2 py-3.5 text-center"><div className="text-xs text-gray-500">{tr('بطاقة')}</div><Money cents={t.register_card_cents || 0} className="mt-0.5 block whitespace-nowrap text-base font-bold" /></div>
          </Card>
        )}
        {reg.length === 0 ? (
          <Card><Empty icon={<Calculator className="size-6" />} title={tr('ما في شي من الكاسة بهالشهر')} text={tr('كل يوم بآخر الدوام: صوّر تقرير الكاسة أو اكتب مبيعات اليوم. وآخر الشهر ارفع الملف اللي بتطلّعه الكاسة للمحاسب.')} /></Card>
        ) : (
          <Card className="divide-y divide-gray-100">
            {reg.map((e) => {
              const r = info(e);
              const isFile = r.kind === 'file';
              return (
                <Link key={e.id} to={`/entry/${e.id}`} className="flex items-center gap-3 p-3.5 transition hover:bg-gray-50">
                  <div className={isFile ? 'flex size-10 shrink-0 items-center justify-center rounded-xl bg-emerald-50 text-emerald-600' : 'flex size-10 shrink-0 items-center justify-center rounded-xl bg-brand-50 text-brand-600'}>
                    {isFile ? <FileSpreadsheet className="size-5" /> : <Calculator className="size-5" />}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="truncate font-semibold text-gray-900">{isFile ? e.description || tr('ملف من الكاسة') : tr('إقفال {0}', [fmtDayMonth(e.date)])}</div>
                    <div className="truncate text-xs text-gray-500">
                      {isFile ? tr('{0} ملف', [e.files.length]) : [r.cash_cents ? `${tr('كاش')} \u2066${fmtEur(r.cash_cents)}\u2069` : '', r.card_cents ? `${tr('بطاقة')} \u2066${fmtEur(r.card_cents)}\u2069` : ''].filter(Boolean).join(' · ')}
                    </div>
                  </div>
                  <div className="flex flex-col items-end gap-1">
                    {!isFile && <Money cents={e.amount_cents} className="font-bold text-gray-900" />}
                    {!isFile && !e.files.length && <Badge tone="amber">{tr('بدون تقرير')}</Badge>}
                  </div>
                </Link>
              );
            })}
          </Card>
        )}
      </div>
    );
  }

  const list = data.entries[folder as Folder] || [];
  return (
    <div className="animate-fade-up">
      {header}
      <div className="mb-4 flex flex-wrap gap-2">
        <Button icon={<Camera className="size-5" />} onClick={() => camera.open({
          onFile: (f, cropped) => capture.openWithFiles([f], { folder }, { scan: !cropped }),
          fallback: () => document.getElementById('gt-cam-folder')?.click(),
        })}>{tr('صوّر')}</Button>
        <Button variant="secondary" onClick={() => pickFiles(folder as Folder)}>{tr('ارفع ملف')}</Button>
        <Button variant="ghost" onClick={() => nav(`/entry/new?folder=${folder}&date=${defaultDateFor(ym)}`)}>{folder === 'loan' ? tr('قرض جديد') : tr('بدون ملف')}</Button>
        <input id="gt-cam-folder" type="file" accept="image/*" capture="environment" className="hidden"
          onChange={(e) => { const f = Array.from(e.target.files || []); e.target.value = ''; if (f.length) capture.openWithFiles(f, { folder }, { scan: true }); }} />
      </div>
      {folder === 'bank' && me.can('finance') && me.has('bank') && (
        <Card className="mb-4 flex flex-col gap-3 p-4 sm:flex-row sm:items-center">
          {bankUpload.input}
          <div className="min-w-0 flex-1">
            <div className="font-bold text-gray-900">{tr('خلّي البرنامج يقرا الكشف')}</div>
            <p className="text-[13px] leading-relaxed text-gray-500">{tr('ارفع ملف CSV أو CAMT أو MT940 من البنك أونلاين: بتنعلّم الفواتير المدفوعة لحالها وبتشوف أي مصروف ناقصو إيصال.')}</p>
          </div>
          <div className="flex shrink-0 gap-2">
            <Button size="sm" icon={<FileSpreadsheet className="size-4" />} onClick={bankUpload.open}>{tr('ارفع ملف الكشف')}</Button>
            {(data.checks.bank?.lines || 0) > 0 && <Button size="sm" variant="secondary" onClick={() => nav(`/bank?month=${ym}`)}>{tr('الحركات')}</Button>}
          </div>
        </Card>
      )}
      {list.length === 0 ? (
        <Card><Empty icon={<FolderOpen className="size-6" />} title={tr('المجلد فاضي')} text={folder === 'loan' ? tr('سجّل هون المصاري اللي استلفتها للشركة أو رجّعتها، مع موعد الرجوع.') : tr('ارفع أول إيصال لهالشهر.')} /></Card>
      ) : (
        <Card className="divide-y divide-gray-100">{list.map((e) => <EntryRow key={e.id} entry={e} />)}</Card>
      )}
    </div>
  );
}
