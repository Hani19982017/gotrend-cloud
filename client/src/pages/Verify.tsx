// Confirming the e-mail address of a new account: a link in the mail, nothing to type.
//  - VerifyPage: where the link leads (works in any browser, also one that is not logged in)
//  - VerifyWall: what a new owner sees inside the app until the link was opened (it notices by itself)
import React, { useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { MailCheck, MailOpen, RotateCw, LogOut, Pencil, CheckCircle2, XCircle } from 'lucide-react';
import { api } from '../lib/api';
import { Button, Field, ErrorBox, Spinner, useAsync } from '../components/ui';
import PasswordInput from '../components/PasswordInput';
import { AuthShell } from './Login';
import { tr } from '../lib/i18n';
import { logout } from '../lib/session';
import type { User } from '../lib/types';

export function VerifyPage({ loggedIn, onDone }: { loggedIn: boolean; onDone: () => void }) {
  const [params] = useSearchParams();
  const [state, setState] = useState<'busy' | 'ok' | 'bad'>('busy');
  const [err, setErr] = useState<unknown>(null);
  const once = useRef(false);
  useEffect(() => {
    if (once.current) return;
    once.current = true;
    api('/auth/verify', { body: { token: params.get('token') || '' } })
      .then(() => { setState('ok'); onDone(); })
      .catch((e) => { setErr(e); setState('bad'); });
  }, [params, onDone]);
  return (
    <AuthShell>
      <div className="text-center">
        {state === 'busy' && <><Spinner className="mx-auto mb-3 size-8 text-brand-600" /><p className="text-sm text-gray-500">{tr('لحظة…')}</p></>}
        {state === 'ok' && (
          <>
            <CheckCircle2 className="mx-auto mb-3 size-12 text-emerald-500" />
            <h1 className="text-xl font-bold">{tr('تم تأكيد إيميلك')}</h1>
            <p className="mt-1 text-sm text-gray-500">{loggedIn ? tr('حسابك جاهز.') : tr('حسابك جاهز. ارجع للتطبيق، أو سجّل دخول من هون.')}</p>
            <Link to={loggedIn ? '/month' : '/login'} className="btn-primary mt-5 inline-flex h-12 items-center justify-center rounded-2xl bg-brand-600 px-6 font-bold text-white">{loggedIn ? tr('افتح البرنامج') : tr('دخول')}</Link>
          </>
        )}
        {state === 'bad' && (
          <>
            <XCircle className="mx-auto mb-3 size-12 text-red-500" />
            <h1 className="text-xl font-bold">{tr('الرابط ما عاد شغال')}</h1>
            <div className="mt-3 text-start"><ErrorBox error={err} /></div>
            <Link to={loggedIn ? '/month' : '/login'} className="mt-5 inline-block font-semibold text-brand-600">{loggedIn ? tr('رجوع للبرنامج') : tr('رجوع للدخول')}</Link>
          </>
        )}
      </div>
    </AuthShell>
  );
}

export function VerifyWall({ user, onDone }: { user: User; onDone: () => void }) {
  const qc = useQueryClient();
  const { run, busy } = useAsync();
  const [edit, setEdit] = useState(false);
  const [f, setF] = useState({ email: user.email, password: '' });
  const [err, setErr] = useState<unknown>(null);
  // the link is usually opened on the same phone or in another tab: look every few seconds and move on by itself
  useEffect(() => {
    const t = setInterval(onDone, 4000);
    const onFocus = () => onDone();
    window.addEventListener('focus', onFocus);
    return () => { clearInterval(t); window.removeEventListener('focus', onFocus); };
  }, [onDone]);
  const resend = () => run(() => api('/auth/verify/resend', { method: 'POST' }), tr('بعتنالك الرابط من جديد'));
  const change = async (e: React.FormEvent) => {
    e.preventDefault();
    setErr(null);
    try {
      await api('/auth/verify/email', { body: f });
      setEdit(false);
      setF({ ...f, password: '' });
      onDone();
    } catch (e2) {
      setErr(e2);
    }
  };
  return (
    <AuthShell>
      {!edit ? (
        <div className="text-center">
          <span className="mx-auto mb-3 flex size-16 items-center justify-center rounded-3xl bg-brand-50 text-brand-600 shadow-[0_10px_24px_-12px_rgb(0_99_241/0.6)]"><MailOpen className="size-8 animate-bounce [animation-duration:2.4s]" /></span>
          <h1 className="text-xl font-bold">{tr('أكّد إيميلك')}</h1>
          <p className="mt-2 text-sm leading-relaxed text-gray-600">{tr('بعتنالك رابط على')}</p>
          <p className="font-bold text-gray-900" dir="ltr">{user.email}</p>
          <p className="mt-2 text-sm leading-relaxed text-gray-500">{tr('افتح الإيميل واضغط الرابط. هالصفحة بتكمّل لحالها.')}</p>
          <div className="mt-5 space-y-2.5">
            <Button block variant="soft" loading={busy} onClick={resend} icon={<RotateCw className="size-4.5" />}>{tr('ابعت الرابط مرة تانية')}</Button>
            <Button block variant="ghost" onClick={() => setEdit(true)} icon={<Pencil className="size-4.5" />}>{tr('الإيميل غلط؟ صلّحه')}</Button>
          </div>
          <p className="mt-4 text-xs text-gray-400">{tr('ما وصلك شي؟ شوف مجلد الرسائل غير المرغوبة.')}</p>
          <button type="button" onClick={() => logout(qc)} className="group mx-auto mt-4 flex items-center gap-2 rounded-xl px-4 py-2 text-sm font-semibold text-gray-500 hover:bg-gray-100">
            <LogOut className="icon-pop size-4" /> {tr('تسجيل خروج')}
          </button>
        </div>
      ) : (
        <form onSubmit={change} className="space-y-3.5">
          <h1 className="flex items-center gap-2 text-xl font-bold"><MailCheck className="size-5.5 text-brand-600" /> {tr('صلّح الإيميل')}</h1>
          <Field label={tr('الإيميل الصحيح')}>
            <input className="field" type="email" dir="ltr" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} autoComplete="email" required />
          </Field>
          <Field label={tr('كلمة السر')}>
            <PasswordInput value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} autoComplete="current-password" required />
          </Field>
          {err ? <ErrorBox error={err} /> : null}
          <Button type="submit" block size="lg">{tr('حفظ وابعت الرابط')}</Button>
          <Button type="button" block variant="ghost" onClick={() => { setEdit(false); setErr(null); }}>{tr('رجوع')}</Button>
        </form>
      )}
    </AuthShell>
  );
}
