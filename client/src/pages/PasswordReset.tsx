import React, { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { KeyRound, MailCheck } from 'lucide-react';
import { api } from '../lib/api';
import { Button, Field, ErrorBox } from '../components/ui';
import { AuthShell } from './Login';
import { tr, setLang } from '../lib/i18n';
import PasswordInput from '../components/PasswordInput';

export function Forgot() {
  const [email, setEmail] = useState('');
  const [sent, setSent] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    try {
      await api('/auth/forgot', { body: { email } });
      setSent(true);
    } catch (e2) {
      setErr(e2);
    } finally {
      setBusy(false);
    }
  };
  return (
    <AuthShell>
      {sent ? (
        <div className="text-center">
          <MailCheck className="mx-auto mb-3 size-10 text-emerald-500" />
          <h1 className="text-lg font-bold">{tr('شيك على إيميلك')}</h1>
          <p className="mt-1 text-sm text-gray-500">{tr('إذا الإيميل مسجّل عنا، بعتنالك رابط لتعمل كلمة سر جديدة. الرابط صالح لساعة.')}</p>
          <Link to="/login" className="mt-5 inline-block font-semibold text-brand-600">{tr('رجوع للدخول')}</Link>
        </div>
      ) : (
        <form onSubmit={submit} className="space-y-3.5">
          <h1 className="text-xl font-bold">{tr('نسيت كلمة السر؟')}</h1>
          <p className="text-sm text-gray-500">{tr('اكتب إيميلك وبنبعتلك رابط.')}</p>
          <Field label={tr('الإيميل')}>
            <input className="field" type="email" dir="ltr" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="username" required />
          </Field>
          {err ? <ErrorBox error={err} /> : null}
          <Button type="submit" block size="lg" loading={busy}>{tr('ابعت الرابط')}</Button>
          <div className="text-center"><Link to="/login" className="text-sm font-semibold text-brand-600">{tr('رجوع للدخول')}</Link></div>
        </form>
      )}
    </AuthShell>
  );
}

export function Reset({ onDone }: { onDone: () => void }) {
  const [params] = useSearchParams();
  const invite = params.get('invite') === '1';
  // the accountant's invitation: German unless the person picked a language on this device before
  useEffect(() => {
    try { if (invite && !localStorage.getItem('gt-lang')) setLang('de'); } catch { /* storage blocked */ }
  }, [invite]);
  const [changed, setChanged] = useState(false);
  const [pw, setPw] = useState({ password: '', password2: '' });
  const [err, setErr] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (pw.password !== pw.password2) return setErr(new Error(tr('كلمتين السر مو متطابقين')));
    setBusy(true);
    setErr(null);
    try {
      const r = await api<{ login?: boolean }>('/auth/reset', { body: { token: params.get('token') || '', password: pw.password } });
      // an account with the second login step is not signed in by the mail link alone: on to the login with the new password
      if (r.login) setChanged(true); else onDone();
    } catch (e2) {
      setErr(e2);
    } finally {
      setBusy(false);
    }
  };
  if (changed) {
    return (
      <AuthShell>
        <div className="text-center">
          <KeyRound className="mx-auto mb-3 size-10 text-emerald-500" />
          <h1 className="text-lg font-bold">{tr('تغيرت كلمة السر')}</h1>
          <p className="mt-1 text-sm text-gray-500">{tr('سجّل دخول بكلمة السر الجديدة والرمز من تطبيق المصادقة.')}</p>
          <Link to="/login" className="mt-5 inline-block font-semibold text-brand-600">{tr('دخول')}</Link>
        </div>
      </AuthShell>
    );
  }
  return (
    <AuthShell>
      <form onSubmit={submit} className="space-y-3.5">
        <h1 className="text-xl font-bold">{invite ? tr('أهلاً! اعمل كلمة السر لحسابك') : tr('كلمة سر جديدة')}</h1>
        {invite && <p className="text-sm text-gray-500">{tr('بعدين بتشوف بيانات الشركة وبتنزّل ملفاتها، للقراءة بس.')}</p>}
        <Field label={tr('كلمة السر الجديدة')} hint={tr('٨ أحرف على الأقل')}>
          <PasswordInput autoComplete="new-password" value={pw.password} onChange={(e) => setPw({ ...pw, password: e.target.value })} required minLength={8} />
        </Field>
        <Field label={tr('أعدها')}>
          <PasswordInput autoComplete="new-password" value={pw.password2} onChange={(e) => setPw({ ...pw, password2: e.target.value })} required />
        </Field>
        {err ? <ErrorBox error={err} /> : null}
        <Button type="submit" block size="lg" loading={busy} icon={<KeyRound className="size-4.5" />}>{tr('حفظ ودخول')}</Button>
      </form>
    </AuthShell>
  );
}
