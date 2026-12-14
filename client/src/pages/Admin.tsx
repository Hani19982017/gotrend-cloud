import React, { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Building2, Search, Archive, ArchiveRestore, CalendarPlus, Activity, Bug, Trash2, ShieldOff, HardDrive, BellRing, ShieldAlert } from 'lucide-react';
import { api } from '../lib/api';
import { Badge, Button, Card, ErrorBox, Loading, PageHeader, useAsync, useUi } from '../components/ui';
import { fmtDate, fmtDateTime, fileSize } from '../lib/format';
import { tr } from '../lib/i18n';

type Overview = { companies: number; trial: number; active: number; grace: number; locked: number; archived: number; paying: number; aiCostUsd: number; aiRequests: number; storageBytes: number };
type Row = { id: number; name: string; ownerEmail: string; users: number; status: string; access: string; subStatus: string; trialEndsAt: string; currentPeriodEnd: string | null; lastActiveAt: string; createdAt: string; storageBytes: number; aiTokens: number };

const TONE: Record<string, 'green' | 'blue' | 'amber' | 'red' | 'gray'> = { active: 'green', trial: 'blue', grace: 'amber', locked: 'red', archived: 'gray' };
const LABEL: Record<string, string> = { active: tr('مدفوع'), trial: tr('تجربة'), grace: tr('دفع متأخر'), locked: tr('موقوف'), archived: tr('مأرشف') };

type Health = {
  ok: boolean; startedAt: string; uptimeHours: number; node: string; memoryMb: number; load: number[];
  disk: { total: number; free: number; usedPercent: number } | null; openCompanies: number;
  errors24h: { kinds: number; total: number }; alertsTo: string[];
};
type ErrorRow = { id: number; kind: string; status: number | null; method: string | null; path: string | null; tenant_id: number | null; message: string; stack: string | null; count: number; first_at: string; last_at: string };

/** Is the server well, and what went wrong lately (the same errors that are mailed to the operator). */
function ServerHealth() {
  const qc = useQueryClient();
  const { run } = useAsync();
  const h = useQuery<Health>({ queryKey: ['admin', 'health'], queryFn: () => api('/admin/health'), refetchInterval: 30_000 });
  const errors = useQuery<ErrorRow[]>({ queryKey: ['admin', 'errors'], queryFn: () => api('/admin/errors?limit=30') });
  const [open, setOpen] = useState<number | null>(null);
  const clear = (id?: number) => run(async () => { await api('/admin/errors/clear', { body: id ? { id } : {} }); qc.invalidateQueries({ queryKey: ['admin', 'errors'] }); qc.invalidateQueries({ queryKey: ['admin', 'health'] }); });
  const d = h.data;
  return (
    <Card className="space-y-3 p-4">
      <div className="group flex flex-wrap items-center gap-3">
        <span className={`icon-pop flex size-11 shrink-0 items-center justify-center rounded-2xl ${d?.ok === false ? 'bg-red-50 text-red-600' : 'bg-emerald-50 text-emerald-600'}`}><Activity className="size-5.5" /></span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2 font-bold">{tr('حالة السيرفر')} {d && <Badge tone={d.ok ? 'green' : 'red'}>{d.ok ? tr('شغال') : tr('في مشكلة')}</Badge>}</div>
          {d && <div className="text-xs text-gray-500">{tr('شغال من {0} ساعة', [d.uptimeHours])} · {d.memoryMb} MB · {tr('أخطاء آخر ٢٤ ساعة')}: <b className="num">{d.errors24h.total}</b></div>}
        </div>
      </div>
      {d && (
        <div className="grid gap-2 text-sm sm:grid-cols-2">
          {d.disk && (
            <div className="flex items-center gap-2 rounded-xl bg-gray-50 p-2.5"><HardDrive className="size-4 shrink-0 text-gray-500" />
              <span>{tr('القرص')}: <b className="num">{d.disk.usedPercent}%</b> · {tr('فاضي')} {fileSize(d.disk.free)}</span></div>
          )}
          <div className="flex items-center gap-2 rounded-xl bg-gray-50 p-2.5"><BellRing className="size-4 shrink-0 text-gray-500" />
            <span className="min-w-0 truncate">{d.alertsTo.length ? <>{tr('التنبيهات بتروح لـ')} <span dir="ltr">{d.alertsTo.join(', ')}</span></> : tr('ما في إيميل للتنبيهات (ALERT_EMAILS)')}</span></div>
        </div>
      )}
      {(errors.data || []).length > 0 && (
        <div className="rounded-2xl ring-1 ring-gray-200">
          <div className="flex items-center justify-between px-3 py-2 text-sm font-bold"><span className="flex items-center gap-2"><Bug className="size-4 text-red-500" /> {tr('آخر الأخطاء')}</span>
            <Button size="sm" variant="ghost" icon={<Trash2 className="size-4" />} onClick={() => clear()}>{tr('امسح الكل')}</Button></div>
          <ul className="divide-y divide-gray-100">
            {(errors.data || []).map((e) => (
              <li key={e.id} className="px-3 py-2 text-sm">
                <button type="button" className="flex w-full items-start gap-2 text-start" onClick={() => setOpen(open === e.id ? null : e.id)}>
                  <Badge tone={e.kind === 'disk' ? 'amber' : 'red'}>{e.count}×</Badge>
                  <span className="min-w-0 flex-1"><span className="block truncate font-semibold" dir="ltr">{e.message}</span>
                    <span className="block text-xs text-gray-500" dir="ltr">{[e.method, e.path, e.tenant_id ? `#${e.tenant_id}` : ''].filter(Boolean).join(' ')} · {fmtDateTime(e.last_at)}</span></span>
                </button>
                {open === e.id && e.stack && <pre className="mt-2 max-h-56 overflow-auto rounded-xl bg-gray-900 p-3 text-[11px] leading-relaxed text-gray-100" dir="ltr">{e.stack}</pre>}
              </li>
            ))}
          </ul>
        </div>
      )}
    </Card>
  );
}

type SecEvent = { id: number; at: string; kind: string; email: string; ip: string; tenant_id: number | null; detail: string };
const SEC_LABEL: Record<string, string> = {
  login_failed: tr('دخول غلط'), login_blocked: tr('حساب انقفل مؤقتاً'), '2fa_failed': tr('رمز غلط'), reset_requested: tr('طلب كلمة سر جديدة'),
  password_reset: tr('كلمة سر جديدة من الرابط'), password_changed: tr('تغيير كلمة السر'), password_wrong: tr('كلمة السر الحالية غلط'),
  denied: tr('موظف حاول يفتح قسم مو إلو'), admin_denied: tr('حدا حاول يفتح لوحة الإدارة'), '2fa_disabled': tr('الدخول بخطوتين انطفى'),
};
/** Suspicious activity of the last day (failed logins, locks, knocks on closed doors). */
function SecurityCard() {
  const q = useQuery<{ counts: Record<string, number>; events: SecEvent[]; topIps: { ip: string; n: number }[] }>({ queryKey: ['admin', 'security'], queryFn: () => api('/admin/security?limit=40'), refetchInterval: 60_000 });
  const d = q.data;
  const bad = (d?.counts.login_failed || 0) + (d?.counts['2fa_failed'] || 0);
  return (
    <Card className="space-y-3 p-4">
      <div className="group flex items-center gap-3">
        <span className={`icon-pop flex size-11 shrink-0 items-center justify-center rounded-2xl ${bad > 20 ? 'bg-red-50 text-red-600' : 'bg-emerald-50 text-emerald-600'}`}><ShieldAlert className="size-5.5" /></span>
        <div className="min-w-0 flex-1">
          <div className="font-bold">{tr('الأمان')}</div>
          <div className="text-xs text-gray-500">{tr('آخر ٢٤ ساعة')}: {tr('دخول غلط')} <b className="num">{bad}</b> · {tr('حسابات انقفلت')} <b className="num">{d?.counts.login_blocked || 0}</b> · {tr('محاولات على أقسام مسكّرة')} <b className="num">{(d?.counts.denied || 0) + (d?.counts.admin_denied || 0)}</b></div>
        </div>
      </div>
      {!!d?.topIps.length && bad > 0 && <div className="text-xs text-gray-500">{tr('أكتر عناوين بمحاولات غلط')}: <span dir="ltr">{d.topIps.map((x) => `${x.ip} (${x.n})`).join(' · ')}</span></div>}
      {!!d?.events.length && (
        <ul className="max-h-72 divide-y divide-gray-100 overflow-auto rounded-2xl text-sm ring-1 ring-gray-200">
          {d.events.map((e) => (
            <li key={e.id} className="flex items-start gap-2 px-3 py-2">
              <Badge tone={['login_failed', '2fa_failed', 'login_blocked', 'admin_denied'].includes(e.kind) ? 'red' : e.kind === 'denied' ? 'amber' : 'gray'}>{SEC_LABEL[e.kind] || e.kind}</Badge>
              <span className="min-w-0 flex-1"><span className="block truncate" dir="ltr">{[e.email, e.ip, e.detail].filter(Boolean).join(' · ')}</span>
                <span className="block text-xs text-gray-500">{fmtDateTime(e.at)}{e.tenant_id ? ` · #${e.tenant_id}` : ''}</span></span>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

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
  const act = async (r: Row, what: 'extend-trial' | 'archive' | 'restore' | 'reset-2fa') => {
    if (what === 'reset-2fa' && !(await confirm({ title: tr('طفّي الدخول بخطوتين لـ {0}؟', [r.name]), text: tr('لما صاحب الحساب يضيّع تلفونه ورموزه الاحتياطية. تأكد إنو هو نفسه قبل.'), confirm: tr('طفّي'), danger: true }))) return;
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
      <ServerHealth />
      <SecurityCard />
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
                {r.status !== 'archived' && <Button size="sm" variant="ghost" title={tr('طفّي الدخول بخطوتين')} aria-label={tr('طفّي الدخول بخطوتين')} icon={<ShieldOff className="size-4" />} onClick={() => act(r, 'reset-2fa')} />}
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
