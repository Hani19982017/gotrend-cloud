// The employee's own login for the phone app (working time): give it, hand over the invitation, renew it, take it away.
// The worker has no subscription of their own — the login belongs to the employee file of the company.
import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Smartphone, KeyRound, Copy, Check, RefreshCw, UserX, Share2, QrCode } from 'lucide-react';
import { api } from '../lib/api';
import { tr } from '../lib/i18n';
import { useMe } from '../lib/perm';
import { canPurchase } from '../lib/native';
import { fmtDateTime } from '../lib/format';
import { Badge, Button, Card, Sheet, useAsync, useUi } from './ui';
import type { Employee, WorkerInvite } from '../lib/types';

type Seats = { used: number; limit: number; enabled: boolean };

export default function WorkerAccessCard({ employee, readOnly }: { employee: Employee; readOnly?: boolean }) {
  const me = useMe();
  const qc = useQueryClient();
  const ui = useUi();
  const { busy, run } = useAsync();
  const [invite, setInvite] = useState<WorkerInvite | null>(null);
  const [copied, setCopied] = useState(false);
  const seats = useQuery<Seats>({ queryKey: ['worker-seats'], queryFn: () => api('/employees/access/seats'), enabled: me.has('time') });
  if (!me.has('time')) return null;
  const a = employee.access || null;
  const full = !a && !!seats.data && seats.data.used >= seats.data.limit;
  const refresh = () => {
    qc.invalidateQueries({ queryKey: ['employee', String(employee.id)] });
    qc.invalidateQueries({ queryKey: ['worker-seats'] });
    qc.invalidateQueries({ queryKey: ['time-options'] });
  };
  const grant = async (again: boolean) => {
    if (again && (await ui.confirm({ title: tr('رمز دعوة جديد؟'), text: tr('الموظف بيطلع من التطبيق على كل تلفوناته، وبيختار كلمة سر جديدة بالرمز الجديد. مناسب إذا ضاع التلفون أو نسي كلمة السر.'), confirm: tr('اعمل رمز جديد') })) === false) return;
    const r = await run(() => api<WorkerInvite>(`/employees/${employee.id}/access`, { method: 'POST' }));
    if (r) { setInvite(r); refresh(); }
  };
  const revoke = async () => {
    if ((await ui.confirm({ title: tr('توقيف دخول الموظف للتطبيق؟'), text: tr('ما بيعود يقدر يسجّل دوام. الدوام اللي انسجّل بيضل محفوظ.'), confirm: tr('وقّف الدخول'), danger: true })) === false) return;
    const ok = await run(() => api(`/employees/${employee.id}/access`, { method: 'DELETE' }), tr('توقّف الدخول'));
    if (ok) refresh();
  };
  const message = invite ? `${tr('دعوة لتطبيق NIVO SMART')}\n${invite.link}\n${tr('اسم الدخول')}: ${invite.login}\n${tr('الرمز')}: ${invite.code}` : '';
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(message);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch { ui.toast(tr('ما قدرنا ننسخ. انسخ الرمز بإيدك.'), 'error'); }
  };
  const share = async () => {
    try { await (navigator as any).share({ text: message }); } catch { /* closed */ }
  };
  return (
    <Card className="p-4">
      <div className="mb-3 flex items-center gap-3">
        <span className="icon-pop grid size-11 shrink-0 place-items-center rounded-2xl bg-emerald-50 text-emerald-600"><Smartphone className="size-5.5" /></span>
        <div className="min-w-0 flex-1">
          <div className="font-bold text-gray-900">{tr('تطبيق الدوام')}</div>
          <div className="text-sm text-gray-500">{tr('دخول الموظف باسمه ليسجّل «بلّشت» و«خلّصت»')}</div>
        </div>
        {a && <Badge tone={a.joined ? 'green' : 'amber'}>{a.joined ? tr('مفعّل') : tr('ناطر الموظف')}</Badge>}
      </div>
      {a ? (
        <>
          <div className="grid grid-cols-2 gap-2 text-sm">
            <div className="rounded-xl bg-gray-50 px-3 py-2">
              <div className="text-xs font-semibold text-gray-500">{tr('اسم الدخول')}</div>
              <div className="font-mono font-bold text-gray-900" dir="ltr">{a.login}</div>
            </div>
            <div className="rounded-xl bg-gray-50 px-3 py-2">
              <div className="text-xs font-semibold text-gray-500">{tr('آخر دخول')}</div>
              <div className="font-semibold text-gray-900">{a.lastLoginAt ? fmtDateTime(a.lastLoginAt) : '—'}</div>
            </div>
          </div>
          {!a.joined && <p className="mt-2 text-sm text-amber-800">{a.inviteOpen ? tr('الموظف لسا ما استعمل رمز الدعوة.') : tr('رمز الدعوة انتهت مدته. اعمل رمز جديد.')}</p>}
          {!readOnly && (
            <div className="mt-3 flex flex-wrap gap-2">
              <Button variant="secondary" size="sm" loading={busy} onClick={() => grant(true)} icon={<RefreshCw className="size-4" />}>{tr('رمز جديد')}</Button>
              <Button variant="ghost" size="sm" className="text-red-600" loading={busy} onClick={revoke} icon={<UserX className="size-4" />}>{tr('وقّف الدخول')}</Button>
            </div>
          )}
        </>
      ) : (
        <>
          {seats.data && <p className="mb-3 text-sm text-gray-500">{tr('مفعّل {0} من {1} عامل بباقتك.', [seats.data.used, seats.data.limit])}</p>}
          {full ? (
            <div className="rounded-2xl bg-amber-50 p-3 text-sm text-amber-900">
              {tr('وصلت لعدد العمال اللي بباقتك.')}
              {me.owner && canPurchase() && <Link to="/billing" className="ms-1 font-bold text-amber-900 underline">{tr('زيد عدد العمال')}</Link>}
            </div>
          ) : !readOnly && <Button block loading={busy} onClick={() => grant(false)} icon={<KeyRound className="size-4.5" />}>{tr('عطيه دخول للتطبيق')}</Button>}
        </>
      )}

      <Sheet open={!!invite} onClose={() => setInvite(null)} title={tr('دعوة {0}', [employee.first_name || employee.name])}>
        {invite && (
          <div className="space-y-3.5 pt-1">
            <p className="text-sm leading-relaxed text-gray-600">{tr('الموظف بينزّل تطبيق NIVO SMART، بيمسح هالرمز بكاميرا تلفونه أو بيكتب الرمز، وبيختار كلمة سر. الرمز بيظهر هالمرة بس، وصالح {0} أيام.', [invite.validDays])}</p>
            <div className="flex items-center gap-4 rounded-2xl bg-gray-50 p-3.5">
              <img src={invite.qr} alt="" className="size-32 shrink-0 rounded-xl border border-gray-100 bg-white p-1.5" />
              <div className="min-w-0 space-y-2">
                <div>
                  <div className="text-xs font-semibold text-gray-500">{tr('اسم الدخول')}</div>
                  <div className="font-mono text-lg font-bold text-gray-900" dir="ltr">{invite.login}</div>
                </div>
                <div>
                  <div className="text-xs font-semibold text-gray-500">{tr('رمز الدعوة')}</div>
                  <div className="font-mono text-xl font-extrabold tracking-wider text-brand-700" dir="ltr">{invite.code}</div>
                </div>
              </div>
            </div>
            <div className="flex gap-2">
              <Button variant="secondary" className="flex-1" onClick={copy} icon={copied ? <Check className="size-4.5" /> : <Copy className="size-4.5" />}>{copied ? tr('انتسخ') : tr('انسخ الدعوة')}</Button>
              {typeof navigator !== 'undefined' && 'share' in navigator && <Button className="flex-1" onClick={share} icon={<Share2 className="size-4.5" />}>{tr('ابعتها للموظف')}</Button>}
            </div>
            <p className="flex items-start gap-2 text-xs leading-relaxed text-gray-400"><QrCode className="mt-0.5 size-3.5 shrink-0" />{tr('قبل أول دوام التطبيق بيشرح للموظف بلغته شو بينسجّل عنه.')}</p>
          </div>
        )}
      </Sheet>
    </Card>
  );
}
