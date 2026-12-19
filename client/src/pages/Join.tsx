// A worker's first time: the invitation code from the employer (typed, or already in the link of the QR code),
// then a password of their own. From then on they sign in with the login name on the invitation.
import React, { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { KeyRound, UserCheck, Check } from 'lucide-react';
import { api } from '../lib/api';
import { Button, Field, ErrorBox } from '../components/ui';
import { AuthShell } from './Login';
import { tr, lang } from '../lib/i18n';
import PasswordInput from '../components/PasswordInput';

type Invite = { name: string; company: string; login: string };

export default function Join({ onDone }: { onDone: () => void }) {
  const [params] = useSearchParams();
  const [code, setCode] = useState((params.get('code') || '').toUpperCase());
  const [invite, setInvite] = useState<Invite | null>(null);
  const [pw, setPw] = useState({ a: '', b: '' });
  const [err, setErr] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);

  const check = async (value = code) => {
    setErr(null);
    setBusy(true);
    try {
      setInvite(await api<Invite>('/auth/join/check', { body: { code: value } }));
    } catch (e) {
      setErr(e);
    } finally {
      setBusy(false);
    }
  };

  // the link on the invitation carries the code: go straight to the password
  useEffect(() => {
    if (code.replace(/[^A-Z0-9]/gi, "").length >= 10) void check(code);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const join = async (e: React.FormEvent) => {
    e.preventDefault();
    setErr(null);
    if (pw.a.length < 6) return setErr(new Error(tr('كلمة السر لازم تكون ٦ أحرف أو أرقام على الأقل')));
    if (pw.a !== pw.b) return setErr(new Error(tr('كلمتين السر مو متطابقين')));
    setBusy(true);
    try {
      await api('/auth/join', { body: { code, password: pw.a, lang } });
      onDone();
    } catch (e2) {
      setErr(e2);
    } finally {
      setBusy(false);
    }
  };

  if (invite) {
    return (
      <AuthShell>
        <form onSubmit={join}>
          <span className="mb-3 flex size-12 items-center justify-center rounded-2xl bg-emerald-50 text-emerald-600"><UserCheck className="size-6" /></span>
          <h1 className="text-xl font-bold">{tr('أهلاً {0}', [invite.name.split(' ')[0]])}</h1>
          <p className="mb-4 mt-1 text-sm text-gray-500">{tr('دعوة من {0}. اختار كلمة سر إلك.', [invite.company])}</p>
          <div className="mb-4 rounded-2xl bg-gray-50 p-3.5">
            <div className="text-xs font-semibold text-gray-500">{tr('اسم الدخول تبعك — احفظه')}</div>
            <div className="mt-0.5 font-mono text-lg font-bold text-gray-900" dir="ltr">{invite.login}</div>
          </div>
          <div className="space-y-3.5">
            <Field label={tr('كلمة السر')} hint={tr('٦ أحرف أو أرقام على الأقل')}>
              <PasswordInput value={pw.a} onChange={(e) => setPw({ ...pw, a: e.target.value })} autoComplete="new-password" required minLength={6} autoFocus />
            </Field>
            <Field label={tr('كلمة السر مرة تانية')}>
              <PasswordInput value={pw.b} onChange={(e) => setPw({ ...pw, b: e.target.value })} autoComplete="new-password" required minLength={6} />
            </Field>
            {err ? <ErrorBox error={err} /> : null}
            <Button type="submit" block size="lg" loading={busy} icon={<Check className="size-5" />}>{tr('يلا نبلّش')}</Button>
          </div>
        </form>
      </AuthShell>
    );
  }

  return (
    <AuthShell>
      <form onSubmit={(e) => { e.preventDefault(); void check(); }}>
        <span className="mb-3 flex size-12 items-center justify-center rounded-2xl bg-brand-50 text-brand-600"><KeyRound className="size-6" /></span>
        <h1 className="text-xl font-bold">{tr('رمز الدعوة')}</h1>
        <p className="mb-5 mt-1 text-sm text-gray-500">{tr('اكتب الرمز اللي عطاك ياه صاحب الشغل.')}</p>
        <div className="space-y-3.5">
          <Field label={tr('الرمز')}>
            <input className="field text-center font-mono text-xl font-bold uppercase tracking-[0.25em]" dir="ltr" value={code} onChange={(e) => setCode(e.target.value.toUpperCase().slice(0, 14))}
              autoComplete="one-time-code" autoCapitalize="characters" autoCorrect="off" spellCheck={false} required autoFocus placeholder="XXXXX-XXXXX" />
          </Field>
          {err ? <ErrorBox error={err} /> : null}
          <Button type="submit" block size="lg" loading={busy} disabled={code.replace(/[^A-Z0-9]/gi, "").length < 10}>{tr('كمّل')}</Button>
          <div className="text-center">
            <Link to="/login" className="text-sm font-semibold text-brand-600 hover:underline">{tr('عندي حساب — تسجيل الدخول')}</Link>
          </div>
        </div>
      </form>
    </AuthShell>
  );
}
