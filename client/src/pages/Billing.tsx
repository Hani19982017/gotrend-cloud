import React, { useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { CreditCard, CheckCircle2, Sparkles, ShieldCheck, Download, LogOut, AlertTriangle, Minus, Plus, Rocket, Building2, Users, Check } from 'lucide-react';
import { api, downloadFrom } from '../lib/api';
import type { AuthState, Packages, PlanId, TenantInfo } from '../lib/types';
import { Badge, Button, Card, ErrorBox, Loading, PageHeader, Segmented, cx, useAsync, useUi } from '../components/ui';
import { fmtDate } from '../lib/format';
import { tr } from '../lib/i18n';
import { canPurchase } from '../lib/native';
import { logout as signOut } from '../lib/session';

type Status = TenantInfo & { enabled: boolean; price: string; isOwner: boolean; packages: Packages | null };

const FEATURES = [
  tr('فواتير وعروض أسعار بلوغو شركتك'),
  tr('الإيصالات مرتبة بالشهر وملف المحاسب بكبسة'),
  tr('تذكيرات وإشعارات على التلفون'),
  tr('الذكاء الاصطناعي: قراءة العقود والترجمة'),
  tr('تطبيق للآيفون والأندرويد'),
];

async function go(url: string, body?: unknown) {
  const r = await api<{ url: string }>(url, { method: 'POST', body });
  window.location.href = r.url;
}

/** The three packages as people read them: a name, who it is for, and what it adds to the one before. */
export const PLAN_INFO: Record<PlanId, { name: string; who: string; icon: React.ComponentType<{ className?: string }>; tone: string; base?: string; points: string[] }> = {
  start: {
    name: tr('البداية|باقة'), who: tr('للمستقل وصاحب الشغل اللي شغّال لحاله'), icon: Rocket, tone: 'bg-sky-50 text-sky-600',
    points: [
      tr('فواتير وعروض أسعار بلا حد، بتصميمك وبلوغو شركتك'),
      tr('الفاتورة الإلكترونية الإلزامية: إصدار واستقبال'),
      tr('صوّر الإيصال بتلفونك وارفعه، وكل مصاريفك مرتبة بالشهر'),
      tr('زباينك وشو اشترى كل واحد'),
      tr('تقارير: قديش دخلك، قديش صرفت، وقديش ربحت'),
      tr('ملف كامل للمحاسب: شهر أو ٣ شهور أو سنة'),
      tr('محاسبك بيفوت ببلاش يشوف وينزّل، بدون ما يغيّر شي'),
      tr('دفتر السواقة لمشاويرك بالكيلومتر والساعة'),
      tr('تذكيرات بمواعيدك وفواتيرك المستحقة'),
      tr('كم مستند بالشهر: الذكاء الاصطناعي بيقراها وبيترجمها وبيكتب ردها'),
      tr('إنت ومعك مستخدم تاني'),
    ],
  },
  business: {
    name: tr('الأعمال'), who: tr('للمكتب والشركة الصغيرة اللي عندها موظفين'), icon: Building2, tone: 'bg-brand-50 text-brand-600', base: tr('كل شي بالبداية، وفوقه:'),
    points: [
      tr('الذكاء الاصطناعي بيقرا الإيصال وبيعبّي المبلغ والضريبة لحاله'),
      tr('بيقرا الرسائل والعقود والمخالفات وبيترجمها لـ ٣٠ لغة، ضمن الاستخدام العادل'),
      tr('بيكتبلك رد أو إيميل احترافي باسم شركتك، بتنسخه أو بتبعته من البرنامج'),
      tr('تذكير قبل آخر يوم لإلغاء عقد أو لدفع فاتورة، مع منبّه عالتلفون'),
      tr('تأكيد طلب وإيصال تسليم'),
      tr('تذكير الزبون بالدفع، وفواتير بتطلع لحالها كل شهر'),
      tr('دفتر الصندوق وإقفال الكاسة اليومي'),
      tr('كشف البنك والتصريح الشهري بالضريبة'),
      tr('بريد الشركة جوّا البرنامج'),
      tr('إنت ومعك ٣ مستخدمين، وإنت بتحدد شو بيشوف كل واحد'),
    ],
  },
  team: {
    name: tr('الفريق'), who: tr('للشركة اللي عندها عمال بالمواقع وسيارات شغل'), icon: Users, tone: 'bg-emerald-50 text-emerald-600', base: tr('كل شي بالأعمال، وفوقه:'),
    points: [
      tr('تتبّع دوام العمال: دخول وخروج من التلفون مع التأكد من موقع الشغل'),
      tr('بينسجّل إذا العامل ترك موقع الشغل وقت الدوام'),
      tr('شاشة بتشوف فيها مين شغّال هلق ووين'),
      tr('خطة الفرز: مين، وين، وأي ساعة'),
      tr('ساعات كل عامل جاهزة للراتب، وفاتورة للزبون من ساعات الشغل'),
      tr('ملفات الموظفين وأوراق الرواتب'),
      tr('العامل بيبلّش ويخلّص مشوار سيارة الشركة من تلفونه'),
      tr('تطبيق للعمال بلغتهم'),
      tr('إنت ومعك ٦ مستخدمين بالمكتب'),
    ],
  },
};

/** Choosing a package (no subscription yet) or changing it (Stripe settles the difference on the next invoice). */
function PackagePicker({ s, hasSub, onChanged }: { s: Status; hasSub: boolean; onChanged: () => void }) {
  const p = s.packages!;
  const ui = useUi();
  const { run, busy } = useAsync();
  const yearly = p.list.some((x) => x.year);
  const [interval, setInterval] = useState<'month' | 'year'>(hasSub ? p.interval : 'month');
  const [extra, setExtra] = useState(hasSub ? p.seats : Math.max(0, p.workersActive - p.includedWorkers));
  const seatPrice = interval === 'year' ? p.worker.year : p.worker.month;
  const minExtra = Math.max(0, p.workersActive - p.includedWorkers);
  const choose = async (plan: PlanId) => {
    const body = { plan, interval, workers: plan === 'team' ? extra : 0 };
    if (!hasSub) return run(() => go('/billing/checkout', body));
    const yes = await ui.confirm({ title: tr('تغيير الباقة لـ «{0}»؟', [PLAN_INFO[plan].name]), text: tr('باقة أكبر بتتفعّل فوراً وبتدفع الفرق عن الأيام الباقية بس. وباقة أصغر: اللي دفعته زيادة بينحسبلك عالفاتورة الجاية.'), confirm: tr('غيّر الباقة') });
    if (yes === false) return;
    const ok = await run(() => api('/billing/plan', { body }), tr('تغيّرت الباقة'));
    if (ok) onChanged();
  };
  const same = (plan: PlanId) => hasSub && p.bought === plan && p.interval === interval && (plan !== 'team' || extra === p.seats);
  return (
    <div>
      {yearly && (
        <div className="mb-4 flex flex-col items-center gap-1.5">
          <Segmented value={interval} onChange={setInterval} options={[{ value: 'month', label: tr('شهري') }, { value: 'year', label: tr('سنوي') }]} />
          <span className="text-xs font-semibold text-emerald-700">{tr('بالدفع السنوي بتوفّر لحد ٢٥٪')}</span>
        </div>
      )}
      <div className="grid gap-3 lg:grid-cols-3">
        {p.list.map((x) => {
          const info = PLAN_INFO[x.id];
          const current = hasSub && p.bought === x.id;
          const byYear = interval === 'year' && !!x.year;
          // paid by the year, the price list still speaks of months: what a month costs then, and the year's amount below
          const price = byYear ? x.yearMonth || x.year! : x.month;
          return (
            <Card key={x.id} className={cx('card-hover group relative flex flex-col p-5', current && 'outline-2 -outline-offset-2 outline-brand-500', x.id === 'business' && !hasSub && 'outline-2 -outline-offset-2 outline-brand-200')}>
              {current && <span className="absolute -top-2.5 start-4 rounded-full bg-brand-600 px-2.5 py-0.5 text-xs font-bold text-white">{tr('باقتك الحالية')}</span>}
              <div className="flex items-center gap-3">
                <span className={cx('icon-pop grid size-12 shrink-0 place-items-center rounded-2xl group-hover:scale-110', info.tone)}><info.icon className="size-6" /></span>
                <div className="min-w-0">
                  <div className="text-lg font-extrabold text-gray-900">{info.name}</div>
                  <div className="text-sm text-gray-500">{info.who}</div>
                </div>
              </div>
              <div className="mt-4 flex items-baseline gap-1.5">
                <span className="num text-3xl font-extrabold tracking-tight text-gray-900">{price}</span>
                <span className="text-sm text-gray-500">{byYear && !x.yearMonth ? tr('بالسنة') : tr('بالشهر')}</span>
              </div>
              <div className="mt-1 text-xs font-semibold text-gray-500">
                {tr('بدون ضريبة القيمة المضافة')}{byYear && x.yearMonth ? <> · {tr('بتندفع مرة بالسنة: {0}', [x.year!])}</> : null}
              </div>
              {info.base && <div className="mt-3 text-sm font-semibold text-gray-700">{info.base}</div>}
              <ul className={cx('space-y-1.5', info.base ? 'mt-1.5' : 'mt-3')}>
                {info.points.map((f) => <li key={f} className="flex items-start gap-2 text-sm text-gray-700"><CheckCircle2 className="mt-0.5 size-4 shrink-0 text-emerald-500" />{f}</li>)}
              </ul>
              {x.id === 'team' && (
                <div className="mt-3 rounded-2xl bg-gray-50 p-3">
                  <div className="text-sm font-semibold text-gray-800">{tr('{0} عمال ضمن الباقة', [p.includedWorkers])}</div>
                  {seatPrice && (
                    <>
                      <div className="text-xs text-gray-500">{tr('كل عامل إضافي {0} {1}', [seatPrice, interval === 'year' ? tr('بالسنة') : tr('بالشهر')])}</div>
                      <div className="mt-2 flex items-center justify-between gap-2">
                        <span className="text-sm text-gray-600">{tr('عمال إضافيين')}</span>
                        <span className="flex items-center gap-2">
                          <button type="button" aria-label={tr('أقل')} disabled={extra <= minExtra} onClick={() => setExtra(Math.max(minExtra, extra - 1))} className="grid size-9 place-items-center rounded-xl bg-white text-gray-700 shadow-[var(--shadow-card)] transition active:scale-90 disabled:opacity-40"><Minus className="size-4" /></button>
                          <span className="num min-w-8 text-center text-lg font-extrabold text-gray-900">{extra}</span>
                          <button type="button" aria-label={tr('أكتر')} disabled={extra >= 500} onClick={() => setExtra(extra + 1)} className="grid size-9 place-items-center rounded-xl bg-white text-gray-700 shadow-[var(--shadow-card)] transition active:scale-90 disabled:opacity-40"><Plus className="size-4" /></button>
                        </span>
                      </div>
                    </>
                  )}
                  {p.workersActive > 0 && <div className="mt-2 text-xs text-gray-500">{tr('مفعّل هلق دخول {0} عامل.', [p.workersActive])}</div>}
                </div>
              )}
              <div className="mt-auto pt-4">
                {!s.enabled ? null : !s.isOwner ? null : same(x.id)
                  ? <div className="flex h-11 items-center justify-center gap-1.5 rounded-2xl bg-gray-50 text-sm font-bold text-gray-500"><Check className="size-4" /> {tr('هي باقتك')}</div>
                  : <Button block variant={x.id === 'business' || current ? 'primary' : 'secondary'} loading={busy} onClick={() => choose(x.id)} icon={<Sparkles className="size-4.5" />}>{hasSub ? (current ? tr('احفظ التغيير') : tr('غيّر لهالباقة')) : tr('اختار هالباقة')}</Button>}
              </div>
            </Card>
          );
        })}
      </div>
      {!s.enabled ? <div className="mt-3 rounded-2xl bg-amber-50 p-3 text-sm text-amber-800">{tr('الدفع لسا مو مفعّل على الخادم.')}</div>
        : !s.isOwner ? <div className="mt-3 rounded-2xl bg-gray-50 p-3 text-sm text-gray-600">{tr('بس صاحب الحساب فيه يفعّل الاشتراك.')}</div> : null}
      <p className="mt-3 text-center text-sm text-gray-500">
        {hasSub ? tr('بتغيّر الباقة بأي وقت، لفوق أو لتحت.') : tr('خلال التجربة المجانية كل الأقسام مفتوحة. بتلغي إيمتى ما بدك.')} {tr('الأسعار بدون ضريبة القيمة المضافة، والضريبة بتنضاف عالفاتورة.')}
      </p>
      <div className="mt-2 flex items-center justify-center gap-1.5 text-xs text-gray-400"><ShieldCheck className="size-3.5" /> {tr('الدفع آمن عن طريق Stripe. بطاقة أو SEPA.')}</div>
    </div>
  );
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
      <PageHeader back="/settings" title={tr('الاشتراك')} subtitle={s.packages ? tr('بتدفع بس على اللي بتحتاجه') : undefined} />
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

      {s.packages && <PackagePicker s={s} hasSub={hasSub} onChanged={() => { q.refetch(); qc.invalidateQueries({ queryKey: ['auth'] }); }} />}

      {!hasSub && !s.packages && (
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
          onClick={() => run(() => downloadFrom('/backup', 'NIVO_Sicherung.zip'))}>{tr('تنزيل نسخة من بياناتي')}</Button>
        <button type="button" onClick={() => { setTick((x) => x + 1); logout(); }} className="mx-auto mt-5 flex items-center gap-2 text-sm font-semibold text-gray-500"><LogOut className="size-4" /> {tr('تسجيل خروج')}</button>
      </Card>
    </div>
  );
}
