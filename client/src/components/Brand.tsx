// NIVO SMART: the logo and the slogan. The logo is built from its parts (the N with its orbit, four pixel squares,
// the line, "NIVO", "SMART") so it can move; the styles and animations are in index.html, next to the start screen
// that uses the same pictures (they are cached by the time the app draws).
import React from 'react';
import { lang, tr } from '../lib/i18n';

const join = (...c: (string | false | undefined)[]) => c.filter(Boolean).join(' ');

function Part({ name }: { name: string }) {
  return (
    <picture>
      <source type="image/webp" srcSet={`/brand/nv-${name}.webp`} />
      <img className={`nv-l nv-${name}`} src={`/brand/nv-${name}.png`} alt="" draggable={false} />
    </picture>
  );
}

/** The whole logo (mark, line, NIVO SMART). `animate` plays the opening once. */
export function BrandLogo({ className, animate = false }: { className?: string; animate?: boolean }) {
  return (
    <div className={join('nv-logo', animate && 'nv-intro', className)} dir="ltr" role="img" aria-label="NIVO SMART">
      <div className="nv-mk">
        <Part name="body" />
        <Part name="sq1" />
        <Part name="sq2" />
        <Part name="sq3" />
        <Part name="sq4" />
        {animate && <span className="nv-l nv-shine" />}
      </div>
      <span className="nv-l nv-div" />
      <Part name="nivo" />
      <Part name="smart" />
    </div>
  );
}

/** The mark alone; while `loading` the pixels blink one after the other and a light crosses the N. */
export function BrandMark({ size = 56, loading = true, className }: { size?: number; loading?: boolean; className?: string }) {
  return (
    <div className={join('nv-markbox shrink-0', loading && 'nv-loading', className)} style={{ width: size }} dir="ltr" role="img" aria-label="NIVO SMART">
      <Part name="body" />
      <Part name="sq1" />
      <Part name="sq2" />
      <Part name="sq3" />
      <Part name="sq4" />
      {loading && <span className="nv-l nv-shine" />}
    </div>
  );
}

/** The slogan as the brand guide has it, in the four languages. */
export const SLOGANS = {
  ar: 'شركتك، فواتيرك، ومحاسبتك، كلّها في مكان واحد.',
  de: 'Ihr Unternehmen. Ihre Belege. Ihre Buchhaltung – alles an einem Ort.',
  en: 'Your Business. Your Documents. Your Bookkeeping – All in One Place.',
  nl: 'Je bedrijf. Je bonnen. Je administratie – alles op één plek.',
} as const;

/** The slogan in the app's language (Arabic and German as the brand guide has them, the others translated). */
export function Slogan({ className }: { className?: string }) {
  return <p className={className}>{lang === 'ar' ? SLOGANS.ar : lang === 'de' ? SLOGANS.de : tr(SLOGANS.ar)}</p>;
}

/** Tells the start screen (index.html) that the app is ready to be seen. */
export function splashDone() {
  (window as unknown as { nvSplashDone?: () => void }).nvSplashDone?.();
}
