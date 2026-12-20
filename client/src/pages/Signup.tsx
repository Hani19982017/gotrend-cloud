import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import { Sparkles, CheckCircle2 } from 'lucide-react';
import { api } from '../lib/api';
import { Button, Field, ErrorBox, Segmented } from '../components/ui';
import { AuthShell, LegalLinks } from './Login';
import { countryName, guessCountry, sortedCountries } from '../lib/countries';
import { deviceZone } from '../lib/format';
import { tr, lang } from '../lib/i18n';
import { isNative } from '../lib/native';
import PasswordInput from '../components/PasswordInput';

const PERKS = [
  tr('فواتير وعروض أسعار بلوغو شركتك'),
  tr('تصوير الإيصالات وترتيبها بالشهر'),
  tr('تذكيرات بالمواعيد والفواتير والعقود'),
  tr('الذكاء الاصطناعي بيقرا العقود وبيترجم الرسائل'),
];

export default function Signup({ onDone }: { onDone: () => void }) {
  const [f, setF] = useState({ company: '', name: '', email: '', password: '', password2: '', taxMode: 'standard', country: guessCountry(), hasRegister: 'no', acceptTerms: false, business: false });
  const [err, setErr] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const set = (k: 'company' | 'name' | 'email' | 'password' | 'password2') => (e: React.ChangeEvent<HTMLInputElement>) => setF({ ...f, [k]: e.target.value });

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErr(null);
    if (f.password !== f.password2) return setErr(new Error(tr('كلمتين السر مو متطابقين')));
    if (!f.business) return setErr(new Error(tr('البرنامج للشركات والمستقلين بس. أكّد إنك عم تسجّل كصاحب عمل')));
    if (!f.acceptTerms) return setErr(new Error(tr('لازم توافق على الشروط وسياسة الخصوصية واتفاقية معالجة البيانات')));
    setBusy(true);
    try {
      await api('/auth/signup', { body: { ...f, hasRegister: f.hasRegister === 'yes', lang, timezone: deviceZone() } });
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
        <h1 className="text-xl font-bold">{tr('جرّب ١٤ يوم مجاناً')}</h1>
        <p className="mt-1 text-sm text-gray-500">{tr('بدون بطاقة دفع. بعد التجربة بتقرر إذا بدك تكمل.')}</p>
        <ul className="my-4 space-y-1.5">
          {PERKS.map((p) => (
            <li key={p} className="flex items-start gap-2 text-sm text-gray-700"><CheckCircle2 className="mt-0.5 size-4 shrink-0 text-emerald-500" />{p}</li>
          ))}
        </ul>
        <div className="space-y-3.5">
          <Field label={tr('اسم الشركة')}>
            <input className="field" value={f.company} onChange={set('company')} autoComplete="organization" required minLength={2} />
          </Field>
          <Field label={tr('اسمك')}>
            <input className="field" value={f.name} onChange={set('name')} autoComplete="name" required minLength={2} />
          </Field>
          <Field label={tr('الإيميل')}>
            <input className="field" type="email" dir="ltr" value={f.email} onChange={set('email')} autoComplete="email" required />
          </Field>
          <Field label={tr('كلمة السر')} hint={tr('٨ أحرف على الأقل')}>
            <PasswordInput value={f.password} onChange={set('password')} autoComplete="new-password" required minLength={8} />
          </Field>
          <Field label={tr('أعد كلمة السر')}>
            <PasswordInput value={f.password2} onChange={set('password2')} autoComplete="new-password" required />
          </Field>
          <Field label={tr('الدولة اللي الشركة مسجّلة فيها')} hint={tr('منها نسب الضريبة والعملة — فيك تغيّرها بعدين')}>
            <select className="field" value={f.country} onChange={(e) => setF({ ...f, country: e.target.value })}>
              {sortedCountries().map((c) => <option key={c} value={c}>{countryName(c)}</option>)}
            </select>
          </Field>
          <Field label={tr('الضريبة')} hint={tr('فيك تغيّرها بعدين من الإعدادات')}>
            <Segmented value={f.taxMode} onChange={(v) => setF({ ...f, taxMode: v })} options={[
              { value: 'standard', label: f.country === 'DE' ? tr('ضريبة عادية ١٩٪') : tr('ضريبة عادية') },
              { value: 'kleinunternehmer', label: f.country === 'DE' ? tr('شركة صغيرة §19') : tr('مشروع صغير بدون ضريبة') },
            ]} />
          </Field>
          <Field label={tr('عندك كاسة بالمحل؟')} hint={tr('إذا أي: بتسجّل مبيعات كل يوم من تقرير الكاسة')}>
            <Segmented value={f.hasRegister} onChange={(v) => setF({ ...f, hasRegister: v })} options={[
              { value: 'no', label: tr('لا') },
              { value: 'yes', label: tr('أي، عندي كاسة') },
            ]} />
          </Field>
          <label className="flex items-start gap-2.5 text-sm text-gray-600">
            <input type="checkbox" className="mt-1 size-4 accent-brand-600" checked={f.business} onChange={(e) => setF({ ...f, business: e.target.checked })} />
            <span>{tr('عم سجّل كصاحب عمل (شركة أو مستقل)، مش كمستهلك. الأسعار بدون ضريبة القيمة المضافة.')}</span>
          </label>
          <label className="flex items-start gap-2.5 text-sm text-gray-600">
            <input type="checkbox" className="mt-1 size-4 accent-brand-600" checked={f.acceptTerms} onChange={(e) => setF({ ...f, acceptTerms: e.target.checked })} />
            <span>
              {tr('موافق على')} <Link target={isNative() ? undefined : '_blank'} to="/legal/terms" className="font-semibold text-brand-600 underline">{tr('الشروط')}</Link> {tr('و')} <Link target={isNative() ? undefined : '_blank'} to="/legal/privacy" className="font-semibold text-brand-600 underline">{tr('سياسة الخصوصية')}</Link> {tr('و|avv')} <Link target={isNative() ? undefined : '_blank'} to="/legal/avv" className="font-semibold text-brand-600 underline">{tr('اتفاقية معالجة البيانات|signup')}</Link>
            </span>
          </label>
          {err ? <ErrorBox error={err} /> : null}
          <Button type="submit" block size="lg" loading={busy} icon={<Sparkles className="size-4.5" />}>{tr('ابدأ التجربة المجانية')}</Button>
          <div className="text-center text-sm text-gray-500">
            {tr('عندك حساب؟')} <Link to="/login" className="font-semibold text-brand-600 hover:underline">{tr('دخول')}</Link>
          </div>
        </div>
      </form>
      <LegalLinks />
    </AuthShell>
  );
}
