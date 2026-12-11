import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import { Lock, Sparkles } from 'lucide-react';
import { api } from '../lib/api';
import { Button, Field, ErrorBox, LanguageSwitch } from '../components/ui';
import { BrandLogo, Slogan } from '../components/Brand';
import { tr } from '../lib/i18n';
import { isNative } from '../lib/native';
import type { AuthState } from '../lib/types';

export function AuthShell({ children }: { children: React.ReactNode }) {
  return (
    <div className="relative flex min-h-dvh flex-col items-center justify-center bg-gradient-to-b from-brand-50 to-canvas px-4 py-10 pt-[max(3.5rem,env(safe-area-inset-top))]">
      <div className="absolute end-4 top-[max(1rem,env(safe-area-inset-top))]"><LanguageSwitch /></div>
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
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement>) => setF({ ...f, [k]: e.target.value });
  const signup = state?.flags?.signup && !isNative();

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErr(null);
    setBusy(true);
    try {
      await api('/auth/login', { body: f });
      onDone();
    } catch (e2) {
      setErr(e2);
    } finally {
      setBusy(false);
    }
  };

  return (
    <AuthShell>
      <form onSubmit={submit}>
        <h1 className="text-xl font-bold">{tr('أهلاً فيك')}</h1>
        <p className="mb-5 mt-1 text-sm text-gray-500">{tr('سجّل دخول لتكمل.')}</p>
        <div className="space-y-3.5">
          <Field label={tr('الإيميل')}>
            <input className="field" type="email" dir="ltr" value={f.email} onChange={set('email')} autoComplete="username" required />
          </Field>
          <Field label={tr('كلمة السر')}>
            <input className="field" type="password" dir="ltr" value={f.password} onChange={set('password')} autoComplete="current-password" required />
          </Field>
          {err ? <ErrorBox error={err} /> : null}
          <Button type="submit" block size="lg" loading={busy} icon={<Lock className="size-4.5" />}>{tr('دخول')}</Button>
          <div className="text-center">
            <Link to="/forgot" className="text-sm font-semibold text-brand-600 hover:underline">{tr('نسيت كلمة السر؟')}</Link>
          </div>
        </div>
      </form>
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
      <Link to="/legal/imprint" className="hover:text-gray-600">Impressum</Link>
    </div>
  );
}
