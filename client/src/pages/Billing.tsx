import React, { useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { CreditCard, CheckCircle2, Sparkles, ShieldCheck, Download, LogOut, AlertTriangle } from 'lucide-react';
import { api, downloadFrom } from '../lib/api';
import type { AuthState, TenantInfo } from '../lib/types';
import { Badge, Button, Card, ErrorBox, Loading, PageHeader, useAsync } from '../components/ui';
import { fmtDate } from '../lib/format';
import { tr } from '../lib/i18n';
import { canPurchase } from '../lib/native';
import { logout as signOut } from '../lib/session';

type Status = TenantInfo & { enabled: boolean; price: string; isOwner: boolean };

const FEATURES = [
  tr('فواتير وعروض أسعار بلوغو شركتك'),
  tr('الإيصالات مرتبة بالشهر وملف المحاسب بكبسة'),
  tr('تذكيرات وإشعارات على التلفون'),
  tr('الذكاء الاصطناعي: قراءة العقود والترجمة'),
  tr('تطبيق للآيفون والأندرويد'),
];

async function go(url: string) {
  const r = await api<{ url: string }>(url, { method: 'POST' });
  window.location.href = r.url;
}

export default function BillingPage() {
  const [params] = useSearchParams();
  const qc = useQueryClient();
  const nav = useNavigate();
  const q = useQuery<Status>({ queryKey: ['billing'], queryFn: () => api('/billing/status'), refetchInterval: params.get('done') ? 3000 : false });
  const { run, busy } = useAsync();
  const done = params.get('done') === '1';
  useEffect(() => {
    if (done && q.data && ['active', 'trialing'].includes(q.data.subStatus)) qc.invalidateQueries({ queryKey: ['auth'] });
  }, [done, q.data, qc]);
  if (!canPurchase()) {
    nav('/settings', { replace: true });
    return null;
  }
  if (q.isLoading) return <Loading />;
  if (q.error || !q.data) return <ErrorBox error={q.error} />;
  const s = q.data;
  const hasSub = ['active', 'trialing', 'past_due', 'unpaid'].includes(s.subStatus);

  return (
    <div className="animate-fade-up space-y-4">
      <PageHeader back="/settings" title={tr('الاشتراك')} />
      {done && !hasSub && <Card className="p-4 text-sm text-gray-600">{tr('شكراً! عم نستنى تأكيد الدفع من Stripe…')}</Card>}
      <Card className="p-5">
        <div className="flex items-start gap-3">
          <span className="flex size-12 shrink-0 items-center justify-center rounded-2xl bg-brand-50 text-brand-600"><CreditCard className="size-6" /></span>
          <div className="min-w-0 flex-1">
            {s.subStatus === 'trialing' || s.subStatus === 'active' ? (
              <>
                <div className="flex items-center gap-2 text-lg font-bold">{tr('الاشتراك مفعّل')} <Badge tone="green">✓</Badge></div>
                <div className="text-sm text-gray-500">
                  {s.subStatus === 'trialing' ? tr('أول دفعة بتنسحب بآخر التجربة: {0}', [fmtDate(s.trialEndsAt)])
                    : s.cancelAtPeriodEnd ? tr('بينتهي بـ {0} (ملغى)', [fmtDate(s.currentPeriodEnd)]) : tr('الدفعة الجاية: {0}', [fmtDate(s.currentPeriodEnd)])}
                </div>
              </>
            ) : s.subStatus === 'past_due' || s.subStatus === 'unpaid' ? (
              <>
                <div className="flex items-center gap-2 text-lg font-bold text-red-700"><AlertTriangle className="size-5" /> {tr('الدفع الأخير ما زبط')}</div>
                <div className="text-sm text-gray-500">{tr('حدّث طريقة الدفع لحتى ما يتوقف حسابك.')}</div>
              </>
            ) : s.access === 'trial' ? (
              <>
                <div className="text-lg font-bold">{tr('تجربة مجانية')}</div>
                <div className="text-sm text-gray-500">{tr('باقي {0} يوم · بتنتهي {1}', [s.trialDaysLeft, fmtDate(s.trialEndsAt)])}</div>
              </>
            ) : (
              <>
                <div className="text-lg font-bold">{tr('التجربة المجانية خلصت')}</div>
                <div className="text-sm text-gray-500">{tr('فعّل الاشتراك لتكمل شغلك. بياناتك كلها محفوظة.')}</div>
              </>
            )}
          </div>
        </div>
      </Card>

      {!hasSub && (
        <Card className="p-5">
          <div className="mb-1 flex items-baseline gap-2"><span className="num text-3xl font-bold">{s.price}</span><span className="text-gray-500">{tr('بالشهر')}</span></div>
          <div className="mb-4 text-sm text-gray-500">{tr('شهري، بتلغيه إيمتى ما بدك. إذا فعّلته هلق، أول دفعة بتنسحب بآخر التجربة المجانية.')}</div>
          <ul className="mb-5 space-y-2">{FEATURES.map((f) => <li key={f} className="flex items-start gap-2 text-[15px]"><CheckCircle2 className="mt-0.5 size-4.5 shrink-0 text-emerald-500" />{f}</li>)}</ul>
          {!s.enabled ? <div className="rounded-2xl bg-amber-50 p-3 text-sm text-amber-800">{tr('الدفع لسا مو مفعّل على الخادم.')}</div>
            : !s.isOwner ? <div className="rounded-2xl bg-gray-50 p-3 text-sm text-gray-600">{tr('بس صاحب الحساب فيه يفعّل الاشتراك.')}</div>
              : <Button block size="lg" loading={busy} icon={<Sparkles className="size-5" />} onClick={() => run(() => go('/billing/checkout'))}>{tr('فعّل الاشتراك')}</Button>}
          <div className="mt-3 flex items-center justify-center gap-1.5 text-xs text-gray-400"><ShieldCheck className="size-3.5" /> {tr('الدفع آمن عن طريق Stripe. بطاقة أو SEPA.')}</div>
        </Card>
      )}

      {hasSub && s.isOwner && s.enabled && (
        <Button block variant="secondary" size="lg" loading={busy} icon={<CreditCard className="size-5" />} onClick={() => run(() => go('/billing/portal'))}>{tr('إدارة الاشتراك والفواتير')}</Button>
      )}
    </div>
  );
}

/** Shown instead of the app when the trial is over and nothing is paid. Inside the phone apps it shows no way to buy. */
export function Paywall({ state }: { state: AuthState }) {
  const qc = useQueryClient();
  const { run, busy } = useAsync();
  const [, setTick] = useState(0);
  const purchase = canPurchase();
  const t = state.tenant!;
  const logout = () => signOut(qc);
  return (
    <div className="flex min-h-dvh items-center justify-center bg-gradient-to-b from-brand-50 to-canvas px-4 py-10">
      <Card className="w-full max-w-md p-6 text-center animate-fade-up">
        <div className="mx-auto mb-4 flex size-14 items-center justify-center rounded-2xl bg-brand-50 text-brand-600"><CreditCard className="size-7" /></div>
        {purchase ? (
          <>
            <h1 className="text-xl font-bold">{t.reason === 'payment' ? tr('الاشتراك موقوف') : tr('التجربة المجانية خلصت')}</h1>
            <p className="mt-2 text-[15px] text-gray-600">{tr('بياناتك كلها محفوظة. فعّل الاشتراك لتكمل من وين ما وقفت.')}</p>
            <a href="/billing" className="mt-5 block"><Button block size="lg" icon={<Sparkles className="size-5" />}>{tr('فعّل الاشتراك')}</Button></a>
          </>
        ) : (
          <>
            <h1 className="text-xl font-bold">{tr('الحساب مش مفعّل حالياً')}</h1>
            <p className="mt-2 text-[15px] text-gray-600">{tr('بياناتك كلها محفوظة.')}</p>
          </>
        )}
        <Button className="mt-3" block variant="secondary" loading={busy} icon={<Download className="size-4.5" />}
          onClick={() => run(() => downloadFrom('/backup', 'GoTrend_Sicherung.zip'))}>{tr('تنزيل نسخة من بياناتي')}</Button>
        <button type="button" onClick={() => { setTick((x) => x + 1); logout(); }} className="mx-auto mt-5 flex items-center gap-2 text-sm font-semibold text-gray-500"><LogOut className="size-4" /> {tr('تسجيل خروج')}</button>
      </Card>
    </div>
  );
}
