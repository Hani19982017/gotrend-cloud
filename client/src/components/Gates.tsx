// Two screens that stand in front of the app: the language choice on the very first opening, and the note for a
// section that is not part of the company's package.
import React from 'react';
import { Link } from 'react-router-dom';
import { Globe, Lock, Sparkles } from 'lucide-react';
import { BrandLogo } from './Brand';
import { Button, LanguageList } from './ui';
import { setLang, tr } from '../lib/i18n';
import { canPurchase } from '../lib/native';
import { useMe } from '../lib/perm';

/** First opening on this device: the language comes first, then signing in or signing up. */
export function LanguageGate() {
  return (
    <div className="flex min-h-dvh flex-col items-center bg-gradient-to-b from-brand-50 to-canvas px-4 pb-10 pt-[max(3rem,env(safe-area-inset-top))]">
      <BrandLogo className="w-[min(60vw,220px)] animate-fade-up" animate />
      <div className="mt-8 w-full max-w-xl animate-fade-up">
        <div className="mb-4 flex flex-col items-center gap-2 text-center">
          <span className="grid size-12 place-items-center rounded-2xl bg-white text-brand-600 shadow-[var(--shadow-card)]"><Globe className="size-6" /></span>
          {/* (said in the three languages most people here read, before one is chosen) */}
          <h1 className="text-xl font-extrabold text-gray-900">
            <span lang="de" dir="ltr">Sprache wählen</span> · <span lang="en" dir="ltr">Choose your language</span> · <span lang="ar" dir="rtl">اختار لغتك</span>
          </h1>
        </div>
        <div className="card p-4">
          <LanguageList note={false} onPick={(l) => setLang(l, { remember: false })} />
        </div>
      </div>
    </div>
  );
}

/**
 * A section that is not in the company's package. In the browser the owner gets the way to the packages; inside the
 * phone apps there is no price and no way to buy (store rules), only the plain fact.
 */
export function PlanWall() {
  const me = useMe();
  const offer = me.owner && canPurchase();
  return (
    <div className="mx-auto max-w-md px-2 py-14 text-center animate-fade-up">
      <span className="mx-auto mb-4 grid size-16 place-items-center rounded-3xl bg-brand-50 text-brand-600 shadow-[var(--shadow-card)]"><Lock className="size-7" /></span>
      <h1 className="text-xl font-extrabold text-gray-900">{tr('هالقسم مو ضمن باقة شركتك')}</h1>
      <p className="mt-2 text-[15px] leading-relaxed text-gray-600">
        {offer ? tr('بتقدر تغيّر الباقة بأي وقت، وبتدفع بس على اللي بتحتاجه.') : me.owner ? tr('الباقة بتتغيّر من حساب الشركة على الموقع.') : tr('صاحب الحساب هو اللي بيحدّد باقة الشركة.')}
      </p>
      {offer && <Link to="/billing" className="mt-5 inline-block"><Button size="lg" icon={<Sparkles className="size-5" />}>{tr('شوف الباقات')}</Button></Link>}
    </div>
  );
}
