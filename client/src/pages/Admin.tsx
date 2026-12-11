import React, { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Building2, Search, Archive, ArchiveRestore, CalendarPlus } from 'lucide-react';
import { api } from '../lib/api';
import { Badge, Button, Card, ErrorBox, Loading, PageHeader, useAsync, useUi } from '../components/ui';
import { fmtDate, fileSize } from '../lib/format';
import { tr } from '../lib/i18n';

type Overview = { companies: number; trial: number; active: number; grace: number; locked: number; archived: number; paying: number; aiCostUsd: number; aiRequests: number; storageBytes: number };
type Row = { id: number; name: string; ownerEmail: string; users: number; status: string; access: string; subStatus: string; trialEndsAt: string; currentPeriodEnd: string | null; lastActiveAt: string; createdAt: string; storageBytes: number; aiTokens: number };

const TONE: Record<string, 'green' | 'blue' | 'amber' | 'red' | 'gray'> = { active: 'green', trial: 'blue', grace: 'amber', locked: 'red', archived: 'gray' };
const LABEL: Record<string, string> = { active: tr('مدفوع'), trial: tr('تجربة'), grace: tr('دفع متأخر'), locked: tr('موقوف'), archived: tr('مأرشف') };

function Stat({ label, value }: { label: string; value: React.ReactNode }) {
  return <Card className="p-4"><div className="text-xs font-semibold text-gray-500">{label}</div><div className="num mt-1 text-2xl font-bold">{value}</div></Card>;
}

export default function AdminPage() {
  const [q, setQ] = useState('');
  const [search, setSearch] = useState('');
  const qc = useQueryClient();
  const { confirm } = useUi();
  const { run } = useAsync();
  const ov = useQuery<Overview>({ queryKey: ['admin', 'overview'], queryFn: () => api('/admin/overview') });
  const list = useQuery<Row[]>({ queryKey: ['admin', 'tenants', search], queryFn: () => api(`/admin/tenants?q=${encodeURIComponent(search)}`) });
  const act = async (r: Row, what: 'extend-trial' | 'archive' | 'restore') => {
    if (what === 'archive' && !(await confirm({ title: tr('أرشفة {0}؟', [r.name]), text: tr('بتنشال الشركة من الخادم لملف أرشيف. بترجع لما حدا منهم يسجل دخول.'), confirm: tr('أرشفة') }))) return;
    await run(async () => {
      await api(`/admin/tenants/${r.id}/${what}`, { body: what === 'extend-trial' ? { days: 14 } : {} });
      qc.invalidateQueries({ queryKey: ['admin'] });
    }, tr('تم'));
  };
  if (ov.error) return <ErrorBox error={ov.error} />;
  return (
    <div className="animate-fade-up space-y-4">
      <PageHeader back="/settings" title={tr('لوحة الإدارة')} subtitle={tr('كل الشركات المشتركة')} />
      {ov.data ? (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <Stat label={tr('الشركات')} value={ov.data.companies} />
          <Stat label={tr('مدفوع')} value={ov.data.paying} />
          <Stat label={tr('تجربة')} value={ov.data.trial} />
          <Stat label={tr('موقوف / مأرشف')} value={`${ov.data.locked} / ${ov.data.archived}`} />
          <Stat label={tr('الذكاء الاصطناعي هالشهر')} value={`$${ov.data.aiCostUsd.toFixed(2)}`} />
          <Stat label={tr('طلبات الذكاء الاصطناعي')} value={ov.data.aiRequests} />
          <Stat label={tr('التخزين')} value={fileSize(ov.data.storageBytes)} />
        </div>
      ) : <Loading />}
      <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); setSearch(q); }}>
        <input className="field flex-1" value={q} onChange={(e) => setQ(e.target.value)} placeholder={tr('اسم الشركة أو الإيميل')} />
        <Button type="submit" variant="secondary" icon={<Search className="size-4" />}>{tr('بحث')}</Button>
      </form>
      {list.isLoading ? <Loading /> : (
        <Card className="divide-y divide-gray-100">
          {(list.data || []).map((r) => (
            <div key={r.id} className="flex flex-wrap items-center gap-3 px-4 py-3">
              <Building2 className="size-5 shrink-0 text-gray-400" />
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2 font-semibold">{r.name} <Badge tone={TONE[r.access] || 'gray'}>{LABEL[r.access] || r.access}</Badge></div>
                <div className="truncate text-xs text-gray-500" dir="ltr">{r.ownerEmail} · #{r.id}</div>
                <div className="text-xs text-gray-400">
                  {tr('آخر استعمال')}: {fmtDate(r.lastActiveAt)} · {tr('التجربة لـ')} {fmtDate(r.trialEndsAt)} · {fileSize(r.storageBytes)} · AI {Math.round(r.aiTokens / 1000)}k
                </div>
              </div>
              <div className="flex gap-1.5">
                {r.access !== 'active' && r.status !== 'archived' && <Button size="sm" variant="soft" icon={<CalendarPlus className="size-4" />} onClick={() => act(r, 'extend-trial')}>+14</Button>}
                {r.status === 'archived'
                  ? <Button size="sm" variant="secondary" icon={<ArchiveRestore className="size-4" />} onClick={() => act(r, 'restore')}>{tr('رجّع')}</Button>
                  : <Button size="sm" variant="ghost" icon={<Archive className="size-4" />} onClick={() => act(r, 'archive')}>{tr('أرشفة')}</Button>}
              </div>
            </div>
          ))}
        </Card>
      )}
    </div>
  );
}
