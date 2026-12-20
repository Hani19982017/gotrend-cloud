import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import { Lock, Sparkles, ShieldCheck, Home, KeyRound } from 'lucide-react';
import { api } from '../lib/api';
import { Button, Field, ErrorBox, LanguageSwitch } from '../components/ui';
import { BrandLogo, Slogan } from '../components/Brand';
import { tr } from '../lib/i18n';
import { isNative } from '../lib/native';
import type { AuthState } from '../lib/types';
import PasswordInput from '../components/PasswordInput';

export function AuthShell({ children }: { children: React.ReactNode }) {
  return (
    <div className="relative flex min-h-dvh flex-col items-center justify-center bg-gradient-to-b from-brand-50 to-canvas px-4 py-10 pt-[max(3.5rem,env(safe-area-inset-top))]">
      <div className="absolute end-4 top-[max(1rem,env(safe-area-inset-top))]"><LanguageSwitch /></div>
      {!isNative() && <Link to="/" className="group absolute start-4 top-[max(1rem,env(safe-area-inset-top))] flex h-9 items-center gap-1.5 rounded-xl bg-white px-3 text-sm font-semibold text-gray-600 shadow-[var(--shadow-card)] transition hover:text-brand-600"><Home className="icon-pop size-4" /> {tr('الرئيسية')}</Link>}
      <div className="mb-6 flex w-full max-w-sm flex-col items-center gap-3 text-center animate-fade-up">
        <BrandLogo className="w-[min(64vw,230px)]" />
        <Slogan className="max-w-[300px] text-[13.5px] leading-relaxed text-gray-500" />
      </div>
      <div className="card w-full max-w-sm p-6 animate-fade-up">
        {children}
      </div>
    </div>
  );
}

export default function Login({ state, onDone }: { state?: AuthState; onDone: () => void }) {
  const [f, setF] = useState({ email: '', password: '' });
  const [err, setErr] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  // second step for accounts with an authenticator app: the server hands out a short-lived ticket after the password
  const [ticket, setTicket] = useState('');
  const [code, setCode] = useState('');
  const [backup, setBackup] = useState(false);
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement>) => setF({ ...f, [k]: e.target.value });
  const signup = state?.flags?.signup && !isNative();

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErr(null);
    setBusy(true);
    try {
      const r = await api<{ twoFactor?: boolean; ticket?: string }>('/auth/login', { body: f });
      if (r.twoFactor && r.ticket) { setTicket(r.ticket); setCode(''); setBackup(false); } else onDone();
    } catch (e2) {
      setErr(e2);
    } finally {
      setBusy(false);
    }
  };

  const submitCode = async (e: React.FormEvent) => {
    e.preventDefault();
    setErr(null);
    setBusy(true);
    try {
      await api('/auth/login/2fa', { body: { ticket, code } });
      onDone();
    } catch (e2: any) {
      setErr(e2);
      setCode('');
      // the ticket is over (too long, too many tries): back to the password
      if (/انتهى|abgelaufen/.test(String(e2?.message || ''))) setTicket('');
    } finally {
      setBusy(false);
    }
  };

  if (ticket) {
    return (
      <AuthShell>
        <form onSubmit={submitCode}>
          <span className="mb-3 flex size-12 items-center justify-center rounded-2xl bg-brand-50 text-brand-600"><ShieldCheck className="size-6" /></span>
          <h1 className="text-xl font-bold">{tr('الخطوة التانية')}</h1>
          <p className="mb-5 mt-1 text-sm text-gray-500">{backup ? tr('اكتب واحد من الرموز الاحتياطية اللي حفظتها.') : tr('افتح تطبيق المصادقة على تلفونك واكتب الرمز المؤلف من ٦ أرقام.')}</p>
          <div className="space-y-3.5">
            <Field label={backup ? tr('رمز احتياطي') : tr('الرمز')}>
              {backup
                ? <input className="field text-center font-mono tracking-widest" dir="ltr" value={code} onChange={(e) => setCode(e.target.value)} autoComplete="off" autoFocus required placeholder="xxxx-xxxx" />
                : <input className="field text-center text-2xl font-bold tracking-[0.4em]" dir="ltr" inputMode="numeric" pattern="[0-9 ]*" maxLength={7} value={code} onChange={(e) => setCode(e.target.value.replace(/[^0-9]/g, '').slice(0, 6))} autoComplete="one-time-code" autoFocus required placeholder="••••••" />}
            </Field>
            {err ? <ErrorBox error={err} /> : null}
            <Button type="submit" block size="lg" loading={busy} disabled={backup ? code.trim().length < 8 : code.length !== 6} icon={<Lock className="size-4.5" />}>{tr('دخول')}</Button>
            <div className="flex flex-col items-center gap-2 text-sm font-semibold">
              <button type="button" className="text-brand-600 hover:underline" onClick={() => { setBackup(!backup); setCode(''); setErr(null); }}>{backup ? tr('رجوع لرمز التطبيق') : tr('التلفون مو معي — استعمل رمز احتياطي')}</button>
              <button type="button" className="text-gray-500 hover:underline" onClick={() => { setTicket(''); setErr(null); }}>{tr('رجوع')}</button>
            </div>
          </div>
        </form>
      </AuthShell>
    );
  }

  return (
    <AuthShell>
      <form onSubmit={submit}>
        <h1 className="text-xl font-bold">{tr('أهلاً فيك')}</h1>
        <p className="mb-5 mt-1 text-sm text-gray-500">{tr('سجّل دخول لتكمل.')}</p>
        <div className="space-y-3.5">
          <Field label={tr('الإيميل أو اسم الدخول')}>
            <input className="field" type="text" inputMode="email" dir="ltr" value={f.email} onChange={set('email')} autoComplete="username" autoCapitalize="none" autoCorrect="off" spellCheck={false} required />
          </Field>
          <Field label={tr('كلمة السر')}>
            <PasswordInput value={f.password} onChange={set('password')} autoComplete="current-password" required />
          </Field>
          {err ? <ErrorBox error={err} /> : null}
          <Button type="submit" block size="lg" loading={busy} icon={<Lock className="size-4.5" />}>{tr('دخول')}</Button>
          <div className="text-center">
            <Link to="/forgot" className="text-sm font-semibold text-brand-600 hover:underline">{tr('نسيت كلمة السر؟')}</Link>
          </div>
        </div>
      </form>
      {/* a worker's first time: the invitation code from the employer */}
      <Link to="/join" className="group mt-5 flex items-center gap-3 rounded-2xl bg-emerald-50 p-3.5 transition hover:bg-emerald-100 active:scale-[0.98]">
        <span className="icon-pop grid size-10 shrink-0 place-items-center rounded-xl bg-white text-emerald-600 shadow-[var(--shadow-card)] group-hover:scale-110"><KeyRound className="size-5" /></span>
        <span className="min-w-0 text-start">
          <span className="block text-sm font-bold text-emerald-900">{tr('معك رمز دعوة من صاحب الشغل؟')}</span>
          <span className="block text-xs text-emerald-800/80">{tr('اكبس هون لتفعّل دخولك')}</span>
        </span>
      </Link>
      {signup && (
        <div className="mt-6 rounded-2xl bg-brand-50 p-4 text-center">
          <div className="text-sm font-semibold text-gray-700">{tr('أول مرة هون؟')}</div>
          <Link to="/signup" className="mt-2 inline-flex items-center gap-1.5 font-bold text-brand-700 hover:underline">
            <Sparkles className="size-4" /> {tr('جرّب ١٤ يوم مجاناً')}
          </Link>
        </div>
      )}
      <LegalLinks />
    </AuthShell>
  );
}

export function LegalLinks() {
  return (
    <div className="mt-6 flex justify-center gap-4 text-xs text-gray-400">
      <Link to="/legal/privacy" className="hover:text-gray-600">{tr('الخصوصية')}</Link>
      <Link to="/legal/terms" className="hover:text-gray-600">{tr('الشروط')}</Link>
      <Link to="/legal/avv" className="hover:text-gray-600">AVV</Link>
        <Link to="/legal/cookies" className="hover:text-gray-600">Cookies</Link>
      <Link to="/legal/imprint" className="hover:text-gray-600">Impressum</Link>
    </div>
  );
}
