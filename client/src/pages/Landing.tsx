// The marketing page: what a visitor who is not signed in sees at "/" (in the browser; the phone apps open the login).
// Texts live in landing/content.json (German, Arabic and English) — the server reads the same file to give search engines and
// AI assistants the page as plain HTML with its structured data. The pictures are real screenshots of the app.
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  AlarmClock, ArrowLeft, BellRing, Camera, Check, Database, EyeOff, FileCode2, FileSpreadsheet, FileX2, History, Lock, Mail, Menu, Package,
  PackageCheck, Percent, Play, Plus, Receipt, Repeat, ScrollText, Server, ShieldCheck, Smartphone, Sparkles, Timer, Users, Wallet, X, Home, LogIn, Minus,
  Car, ScanLine, ChevronLeft, ChevronRight,
} from 'lucide-react';
import all from '../landing/content.json';
import videos from '../landing/videos.json';
import '../landing/landing.css';
import { BrandLogo } from '../components/Brand';
import { lang as appLang } from '../lib/i18n';
import type { AuthState } from '../lib/types';

type Content = (typeof all)['de'];
/** The languages this page is written in (the app itself speaks many more). */
type Lang = keyof typeof all;
const PAGE_LANGS = Object.keys(all) as Lang[];
const LANG_NAMES: Record<string, string> = { de: 'Deutsch', ar: 'العربية', en: 'English' };
const ICONS: Record<string, React.ComponentType<{ className?: string }>> = {
  'file-code': FileCode2, sheet: FileSpreadsheet, server: Server, shield: ShieldCheck, box: Package, 'file-x': FileX2, clock: AlarmClock,
  receipt: Receipt, camera: Camera, package: PackageCheck, percent: Percent, bell: BellRing, sparkles: Sparkles, users: Users, mail: Mail,
  database: Database, smartphone: Smartphone, lock: Lock, history: History, scroll: ScrollText, 'eye-off': EyeOff,
  timer: Timer, repeat: Repeat, wallet: Wallet, car: Car, scan: ScanLine,
};
const TINTS = ['bg-brand-50 text-brand-600', 'bg-emerald-50 text-emerald-600', 'bg-amber-50 text-amber-600', 'bg-violet-50 text-violet-600', 'bg-rose-50 text-rose-600', 'bg-sky-50 text-sky-600', 'bg-fuchsia-50 text-fuchsia-600', 'bg-teal-50 text-teal-600', 'bg-indigo-50 text-indigo-600'];

const isPageLang = (v: unknown): v is Lang => PAGE_LANGS.includes(v as Lang);

/** "19,99 €" → 19.99 (null when the label carries no number). */
const numberOf = (label: string) => {
  const n = Number(String(label).replace(/[^\d.,]/g, '').replace(/\.(?=\d{3})/g, '').replace(',', '.'));
  return Number.isFinite(n) && n > 0 ? n : null;
};
const euro = (n: number) => `${n.toFixed(2).replace('.', ',').replace(/,00$/, '')} €`;

/**
 * The features as a row of cards that moves by itself and follows the finger: one card further every few seconds
 * while it is on the screen, stopping as soon as somebody touches, hovers or focuses it. Dots and arrows for those
 * who want to steer. Works in both writing directions (it moves by measured distances, never by scroll positions).
 */
function FeatureSlider({ items, rtl, prev, next }: { items: { icon: string; title: string; text: string }[]; rtl: boolean; prev: string; next: string }) {
  const track = useRef<HTMLDivElement>(null);
  const [active, setActive] = useState(0);
  const hold = useRef(0); // until when (ms) the row stays where the visitor left it
  const seen = useRef(false);
  const nearest = () => {
    const el = track.current;
    if (!el) return 0;
    const mid = el.getBoundingClientRect().left + el.clientWidth / 2;
    let best = 0;
    let dist = Infinity;
    Array.from(el.children).forEach((c, i) => {
      const r = (c as HTMLElement).getBoundingClientRect();
      const d = Math.abs(r.left + r.width / 2 - mid);
      if (d < dist) { dist = d; best = i; }
    });
    return best;
  };
  const go = (i: number, smooth = true) => {
    const el = track.current;
    const card = el?.children[(i + items.length) % items.length] as HTMLElement | undefined;
    if (!el || !card) return;
    const r = card.getBoundingClientRect();
    const e = el.getBoundingClientRect();
    // on wide screens three cards show: the chosen one goes to the start edge; on phones it sits in the middle
    const wide = el.clientWidth > r.width * 1.9;
    const delta = wide ? (rtl ? r.right - e.right : r.left - e.left) : r.left + r.width / 2 - (e.left + e.width / 2);
    el.scrollBy({ left: delta, behavior: smooth ? 'smooth' : 'auto' });
  };
  useEffect(() => {
    const el = track.current;
    if (!el) return undefined;
    let raf = 0;
    const onScroll = () => { cancelAnimationFrame(raf); raf = requestAnimationFrame(() => setActive(nearest())); };
    const touch = () => { hold.current = Date.now() + 9000; };
    el.addEventListener('scroll', onScroll, { passive: true });
    for (const ev of ['pointerdown', 'touchstart', 'wheel', 'focusin', 'mouseenter'] as const) el.addEventListener(ev, touch, { passive: true });
    const io = new IntersectionObserver(([e]) => { seen.current = e.isIntersecting; }, { threshold: 0.35 });
    io.observe(el);
    const calm = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const timer = calm ? 0 : window.setInterval(() => {
      if (!seen.current || Date.now() < hold.current || document.hidden) return;
      const at = nearest();
      // from the last card back to the first one
      const r = (el.lastElementChild as HTMLElement).getBoundingClientRect();
      const e = el.getBoundingClientRect();
      const atEnd = rtl ? r.left >= e.left - 4 : r.right <= e.right + 4;
      go(atEnd ? 0 : at + 1);
    }, 3600);
    return () => {
      el.removeEventListener('scroll', onScroll);
      for (const ev of ['pointerdown', 'touchstart', 'wheel', 'focusin', 'mouseenter'] as const) el.removeEventListener(ev, touch);
      io.disconnect();
      cancelAnimationFrame(raf);
      if (timer) window.clearInterval(timer);
    };
  }, [items.length, rtl]); // eslint-disable-line react-hooks/exhaustive-deps
  const step = (d: number) => { hold.current = Date.now() + 9000; go(active + d); };
  const Back = rtl ? ChevronRight : ChevronLeft;
  const Fwd = rtl ? ChevronLeft : ChevronRight;
  return (
    <div className="relative mt-10">
      <div ref={track} tabIndex={0} role="group" aria-roledescription="carousel"
        className="-mx-4 flex snap-x snap-mandatory gap-4 overflow-x-auto px-4 pb-6 pt-2 [scrollbar-width:none] sm:-mx-6 sm:px-6 lg:mx-0 lg:px-1 [&::-webkit-scrollbar]:hidden">
        {items.map((f, i) => {
          const I = ICONS[f.icon] || Check;
          return (
            <article key={f.title} aria-label={`${i + 1} / ${items.length}`} className="lp-card w-[82%] shrink-0 snap-center p-6 min-[520px]:w-[58%] md:w-[44%] lg:w-[calc(33.333%-0.67rem)] lg:snap-start">
              <span className={`lp-icon size-12 ${TINTS[i % TINTS.length]}`} style={{ ['--d' as string]: `${(i % 5) * 0.45}s` }}><I className="size-6" /></span>
              <h3 className="mt-4 text-[1.2rem] font-bold">{f.title}</h3>
              <p className="mt-1.5 leading-relaxed text-slate-600">{f.text}</p>
            </article>
          );
        })}
      </div>
      <div className="flex items-center justify-center gap-3">
        <button type="button" aria-label={prev} onClick={() => step(-1)} className="lp-btn lp-btn-ghost size-11 !p-0"><Back className="size-5" /></button>
        <div className="flex max-w-[60vw] flex-wrap items-center justify-center gap-1.5">
          {items.map((f, i) => (
            <button key={f.title} type="button" aria-label={f.title} aria-current={i === active} onClick={() => { hold.current = Date.now() + 9000; go(i); }}
              className={`h-2.5 rounded-full transition-all duration-300 ${i === active ? 'w-7 bg-brand-600' : 'w-2.5 bg-slate-300 hover:bg-brand-300'}`} />
          ))}
        </div>
        <button type="button" aria-label={next} onClick={() => step(1)} className="lp-btn lp-btn-ghost size-11 !p-0"><Fwd className="size-5" /></button>
      </div>
    </div>
  );
}
/**
 * The visitor's language: what they chose before, otherwise the browser's. A language the page is not written in
 * reads it in English (German for a German-speaking browser), and keeps its own language inside the app.
 */
function landingLang(): Lang {
  const fallback = (isPageLang('en') ? 'en' : 'de') as Lang;
  try {
    const v = localStorage.getItem('gt-lang');
    if (isPageLang(v)) return v;
    if (v) return fallback;
  } catch { /* storage blocked */ }
  const b = (typeof navigator !== 'undefined' ? [navigator.language, ...(navigator.languages || [])] : []).filter(Boolean).map((x) => x.toLowerCase().split('-')[0]);
  for (const x of b) if (isPageLang(x)) return x;
  return fallback;
}
/** A browser the app was never used in: the language of this page goes with the visitor into the app. */
function isFreshBrowser() {
  try { return !localStorage.getItem('gt-lang') && !localStorage.getItem('gt-currency'); } catch { return false; }
}

function useReveal() {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const root = ref.current;
    if (!root) return;
    const els = root.querySelectorAll<HTMLElement>('.lp-reveal, .lp-reveal-x');
    if (!('IntersectionObserver' in window)) { els.forEach((e) => e.classList.add('lp-in')); return; }
    const io = new IntersectionObserver((entries) => {
      for (const e of entries) if (e.isIntersecting) { e.target.classList.add('lp-in'); io.unobserve(e.target); }
    }, { rootMargin: '0px 0px -8% 0px', threshold: 0.08 });
    els.forEach((e) => io.observe(e));
    return () => io.disconnect();
  }, []);
  return ref;
}

/** A real screenshot in a phone frame. With `tilt` it leans a little and follows the mouse. */
function Phone({ src, alt, eager, className = '', style, tilt = 0 }: { src: string; alt: string; eager?: boolean; className?: string; style?: React.CSSProperties; tilt?: number }) {
  const ref = useRef<HTMLDivElement>(null);
  const base = `rotateY(${tilt}deg) rotateX(${tilt ? 4 : 0}deg)`;
  const move = (e: React.MouseEvent) => {
    const el = ref.current;
    if (!el || !window.matchMedia('(hover: hover)').matches) return;
    const r = el.getBoundingClientRect();
    const x = (e.clientX - r.left) / r.width - 0.5;
    const y = (e.clientY - r.top) / r.height - 0.5;
    el.style.transform = `rotateY(${tilt + x * 12}deg) rotateX(${(tilt ? 4 : 0) - y * 10}deg) translateZ(10px)`;
  };
  return (
    <div className={`lp-stage ${className}`} style={style} onMouseMove={move} onMouseLeave={() => { if (ref.current) ref.current.style.transform = base; }}>
      <div ref={ref} className="lp-phone" style={{ transform: base }}>
        <img src={src} alt={alt} width={640} height={1385} loading={eager ? 'eager' : 'lazy'} decoding="async" draggable={false} />
      </div>
    </div>
  );
}

function Rings({ className }: { className: string }) {
  return (
    <svg className={className} viewBox="0 0 1000 1000" fill="none" aria-hidden="true">
      {[120, 200, 290, 390, 490].map((r, i) => <circle key={r} cx="500" cy="500" r={r} stroke="currentColor" strokeOpacity={0.5 - i * 0.07} strokeWidth="1.5" strokeDasharray={i % 2 ? '2 14' : undefined} />)}
      <circle cx="790" cy="500" r="9" fill="currentColor" /><circle cx="500" cy="110" r="6" fill="currentColor" /><circle cx="255" cy="745" r="7" fill="currentColor" />
    </svg>
  );
}

function Countdown({ c }: { c: Content['einvoice'] }) {
  const target = useMemo(() => new Date('2028-01-01T00:00:00+01:00').getTime(), []);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t); }, []);
  const left = Math.max(0, target - now);
  const parts = [Math.floor(left / 86400000), Math.floor(left / 3600000) % 24, Math.floor(left / 60000) % 60, Math.floor(left / 1000) % 60];
  return (
    <div className="lp-reveal" role="timer" aria-label={c.countdown}>
      <div className="flex justify-center gap-2.5 sm:gap-4" dir="ltr">
        {parts.map((v, i) => (
          <div key={i} className="lp-card lp-breathe min-w-[4.4rem] px-3 py-3.5 text-center sm:min-w-[6rem] sm:py-5" style={{ ['--d' as string]: `${i * 0.4}s` }}>
            <div className={`lp-digit text-3xl font-bold text-brand-600 sm:text-5xl ${i === 3 ? 'lp-tick' : ''}`}>{String(v).padStart(i ? 2 : 1, '0')}</div>
            <div className="mt-1 text-xs font-semibold text-slate-500 sm:text-sm">{c.units[i]}</div>
          </div>
        ))}
      </div>
      <p className="mt-3 text-center text-sm font-semibold text-slate-500">{c.countdown}</p>
    </div>
  );
}

type Video = { q: string; src: string; poster: string; dur: string; tall?: boolean };

/** A question and the short video that answers it. The video file is only fetched once the visitor presses play. */
function VideoCard({ v, play, delay }: { v: Video; play: string; delay: number }) {
  const [on, setOn] = useState(false);
  // one video at a time: starting this one pauses any other on the page
  const solo = (e: React.SyntheticEvent<HTMLVideoElement>) => document.querySelectorAll('#videos video').forEach((x) => { if (x !== e.currentTarget) (x as HTMLVideoElement).pause(); });
  return (
    <article className={`lp-card lp-reveal flex flex-col overflow-hidden ${v.tall ? 'w-[74%] shrink-0 snap-center sm:w-auto' : ''}`} style={{ ['--rd' as string]: `${delay}ms` }}>
      <h3 className={`lp-hover flex items-center gap-3 font-bold text-brand-900 ${v.tall ? 'min-h-[4.75rem] px-4 pt-4 text-[1.05rem] leading-snug' : 'px-5 pt-5 text-[1.25rem] sm:px-6'}`}>
        <span className={`lp-icon shrink-0 bg-brand-50 text-brand-600 ${v.tall ? 'size-9' : 'size-11'}`}><Play className={v.tall ? 'size-4' : 'size-5'} /></span>{v.q}
      </h3>
      <div className={`relative overflow-hidden rounded-2xl bg-slate-900 ${v.tall ? 'm-3 mt-auto aspect-[9/16]' : 'm-4 aspect-video sm:m-5'}`}>
        {on ? (
          <video className="size-full" src={v.src} poster={v.poster} controls autoPlay playsInline preload="auto" onPlay={solo} />
        ) : (
          <button type="button" onClick={() => setOn(true)} aria-label={`${play}: ${v.q}`} className="group absolute inset-0 size-full">
            <img src={v.poster} alt="" loading="lazy" decoding="async" className="size-full object-cover" />
            <span className="absolute inset-0 bg-slate-900/15 transition group-hover:bg-slate-900/5" />
            <span className={`absolute left-1/2 top-1/2 flex -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full bg-white text-brand-600 shadow-xl transition group-hover:scale-110 ${v.tall ? 'size-16' : 'size-20'}`}><Play className={`translate-x-0.5 fill-current ${v.tall ? 'size-7' : 'size-9'}`} /></span>
            <span className="absolute bottom-3 end-3 rounded-full bg-slate-900/75 px-3 py-1 text-sm font-semibold text-white" dir="ltr">{v.dur}</span>
          </button>
        )}
      </div>
    </article>
  );
}

export default function Landing({ state }: { state?: AuthState }) {
  const L = useMemo(landingLang, []);
  const c = all[L] as Content;
  // short videos, each under the question it answers; only the ones recorded in this language
  const vids = (videos as Record<string, Video[]>)[L] || [];
  const rtl = L === 'ar';
  const flags = state?.flags;
  const price = flags?.price || '99 €';
  const users = flags?.maxUsers || 3;
  const ai = flags?.ai !== false;
  const signupOpen = flags?.signup !== false;
  // three packages when the server sells them (their prices come from there), otherwise the one price
  const pk = flags?.packages || null;
  const [yearly, setYearly] = useState(false);
  const root = useReveal();
  const [stuck, setStuck] = useState(false);
  // only necessary cookies: a short note instead of a consent window, shown until it was read once
  const [cookieNote, setCookieNote] = useState(() => { try { return localStorage.getItem('gt-cookie-note') !== '1'; } catch { return false; } });
  const closeCookieNote = () => { setCookieNote(false); try { localStorage.setItem('gt-cookie-note', '1'); } catch { /* shown again next time */ } };
  const [menu, setMenu] = useState(false);

  // the page speaks its own language whatever the app's is (and hands the document back when it leaves)
  useEffect(() => {
    const el = document.documentElement;
    const before = { lang: el.lang, dir: el.dir };
    el.lang = L;
    el.dir = rtl ? 'rtl' : 'ltr';
    document.title = c.meta.title;
    return () => { el.lang = before.lang; el.dir = before.dir; document.title = 'NIVO SMART'; };
  }, [L, rtl, c.meta.title]);
  useEffect(() => {
    const on = () => setStuck(window.scrollY > 12);
    on();
    window.addEventListener('scroll', on, { passive: true });
    return () => window.removeEventListener('scroll', on);
  }, []);

  const day = useMemo(() => {
    const n = Number(price.replace(/[^\d.,]/g, '').replace(/\.(?=\d{3})/g, '').replace(',', '.'));
    if (!Number.isFinite(n) || n <= 0) return '';
    return `${(n / 30).toFixed(2).replace('.', ',')} €`;
  }, [price]);
  const fillText = (s: string) => {
    let t = s.replace('{price}', price).replace('{users}', String(users)).replace('{day}', day);
    if (pk) t = t.replace('{start}', pk.start.month).replace('{business}', pk.business.month).replace('{team}', pk.team.month).replace('{worker}', pk.worker.month).replace('{included}', String(pk.included)).replace('{aidocs}', String(pk.aiDocs ?? 5));
    return t;
  };

  /** Into the app. A visitor new to this browser keeps the language they just read; everyone else keeps their own. */
  const enter = (to: string) => (e: React.MouseEvent) => {
    if (L !== appLang && isFreshBrowser()) {
      e.preventDefault();
      try { localStorage.setItem('gt-lang', L); } catch { /* the app's own language then */ }
      window.location.assign(to);
    }
  };
  const switchLang = (next: Lang) => {
    if (next === L) return;
    try { localStorage.setItem('gt-lang', next); } catch { /* ignore */ }
    window.location.reload();
  };
  const toTop = (e: React.MouseEvent) => { e.preventDefault(); setMenu(false); window.scrollTo({ top: 0, behavior: 'smooth' }); };
  const img = (name: string) => `/landing/${L === 'ar' ? 'ar' : 'de'}-${name}.webp`;
  const alt = (name: string) => (c.alt as Record<string, string>)[name] || 'NIVO SMART';
  const NAV: [string, string][] = [['#features', c.nav.features], ['#einvoice', c.nav.einvoice], ['#security', c.nav.security], ['#pricing', c.nav.pricing], ['#faq', c.nav.faq]];
  const features = c.features.items.filter((f) => !('needs' in f && f.needs === 'ai') || ai);
  const priceItems = c.pricing.items.filter((_, i) => i !== c.pricing.aiIndex || ai);
  const Arrow = <ArrowLeft className={`size-5 ${rtl ? '' : 'lp-flip'}`} />;
  // `head`: the header's button — smaller on phones (no arrow), and left out where even that does not fit
  const Cta = ({ big, head, label }: { big?: boolean; head?: boolean; label: string }) => {
    const size = big ? 'h-14 px-7 text-lg' : head ? 'h-10 px-3.5 text-sm max-[379px]:hidden sm:h-11 sm:px-5 sm:text-[15px]' : 'h-11 px-5 text-[15px]';
    const to = signupOpen ? '/signup' : '/login';
    return (
      <Link to={to} onClick={enter(to)} className={`lp-btn lp-btn-primary ${size}`}>
        {signupOpen ? label : c.nav.login} {head ? <span className="hidden sm:inline-flex">{Arrow}</span> : Arrow}
      </Link>
    );
  };

  return (
    <div ref={root} className="lp" dir={rtl ? 'rtl' : 'ltr'} lang={L}>
      {/* ───────── header ───────── */}
      <header className={`lp-header ${stuck ? 'lp-stuck' : ''}`}>
        <div className="mx-auto flex h-16 max-w-6xl items-center gap-4 px-4 sm:px-6">
          <a href="/" onClick={toTop} aria-label={c.nav.home} className="shrink-0"><BrandLogo className="w-[116px] sm:w-[148px]" /></a>
          <nav className="ms-6 hidden items-center gap-6 text-[15px] lg:flex" aria-label="Navigation">
            <a href="/" onClick={toTop} className="lp-navlink">{c.nav.home}</a>
            {NAV.map(([href, label]) => <a key={href} href={href} className="lp-navlink">{label}</a>)}
          </nav>
          <div className="ms-auto flex items-center gap-2">
            <div className="hidden rounded-xl bg-white p-0.5 text-sm font-semibold shadow-[0_6px_16px_-12px_rgb(2_17_45/0.5)] ring-1 ring-slate-200 sm:flex">
              {PAGE_LANGS.map((x) => <button key={x} type="button" lang={x} onClick={() => switchLang(x)} aria-pressed={L === x} className={`rounded-[0.6rem] px-2.5 py-1 transition ${L === x ? 'bg-brand-600 text-white' : 'text-slate-600 hover:text-brand-600'}`}>{LANG_NAMES[x] || x}</button>)}
            </div>
            <Link to="/login" onClick={enter('/login')} className="lp-btn lp-btn-ghost hidden h-11 px-4 text-[15px] sm:inline-flex">{c.nav.login}</Link>
            <Cta head label={c.nav.cta} />
            <button type="button" className="lp-btn lp-btn-ghost size-11 lg:hidden" aria-label="Menu" aria-expanded={menu} onClick={() => setMenu(!menu)}>{menu ? <X className="size-5" /> : <Menu className="size-5" />}</button>
          </div>
        </div>
        {menu && (
          <div className="border-t border-slate-100 bg-white px-4 pb-5 pt-3 shadow-[0_24px_40px_-24px_rgb(2_17_45/0.5)] lg:hidden">
            <nav className="grid gap-1 text-[17px] font-semibold" aria-label="Navigation">
              <a href="/" onClick={toTop} className="lp-hover flex items-center gap-3 rounded-xl px-3 py-2.5 hover:bg-brand-50"><Home className="size-5 text-brand-600" /> {c.nav.home}</a>
              {NAV.map(([href, label]) => <a key={href} href={href} onClick={() => setMenu(false)} className="rounded-xl px-3 py-2.5 hover:bg-brand-50">{label}</a>)}
            </nav>
            <div className="mt-3 flex gap-2">
              <Link to="/login" onClick={enter('/login')} className="lp-btn lp-btn-ghost h-12 flex-1 text-base"><LogIn className="size-4.5" /> {c.nav.login}</Link>
              {signupOpen && <Link to="/signup" onClick={enter('/signup')} className="lp-btn lp-btn-primary h-12 flex-1 text-base">{c.nav.cta}</Link>}
            </div>
            <div className="mt-3 flex justify-center gap-2 text-sm font-semibold">
              {PAGE_LANGS.map((x) => <button key={x} type="button" lang={x} onClick={() => switchLang(x)} className={`rounded-xl px-4 py-1.5 ${L === x ? 'bg-brand-600 text-white' : 'bg-slate-100 text-slate-600'}`}>{LANG_NAMES[x] || x}</button>)}
            </div>
          </div>
        )}
      </header>

      <main>
        {/* ───────── hero ───────── */}
        <section className="lp-hero -mt-16 overflow-hidden pt-16">
          <Rings className="lp-rings text-brand-200" />
          <Rings className="lp-rings2 text-brand-100" />
          <span className="lp-sq hidden size-5 lg:block" style={{ top: '18%', insetInlineStart: '6%', ['--t' as string]: '8s' }} />
          <span className="lp-sq hidden size-3 lg:block" style={{ top: '42%', insetInlineStart: '44%', ['--t' as string]: '11s', ['--d' as string]: '1s', ['--o' as string]: 0.55 }} />
          <span className="lp-sq hidden size-7 lg:block" style={{ bottom: '16%', insetInlineStart: '12%', ['--t' as string]: '13s', ['--d' as string]: '2s', ['--o' as string]: 0.25, ['--x' as string]: '-14px' }} />
          <span className="lp-sq hidden size-4 lg:block" style={{ top: '12%', insetInlineEnd: '8%', ['--t' as string]: '10s', ['--d' as string]: '0.5s', ['--o' as string]: 0.7, ['--r' as string]: '-18deg' }} />
          <div className="mx-auto grid max-w-6xl items-center gap-10 px-4 pb-16 pt-10 sm:px-6 lg:grid-cols-[1.05fr_0.95fr] lg:gap-6 lg:pb-24 lg:pt-16">
            <div>
              <span className="lp-reveal inline-flex items-center gap-2 rounded-full bg-white px-3.5 py-1.5 text-[13px] font-bold text-brand-700 shadow-[0_10px_22px_-14px_rgb(0_99_241/0.7)] ring-1 ring-brand-100">
                <span className="relative flex size-2"><span className="absolute inline-flex size-full animate-ping rounded-full bg-emerald-400 opacity-70" /><span className="relative inline-flex size-2 rounded-full bg-emerald-500" /></span>
                {c.hero.badge}
              </span>
              <h1 className="lp-reveal mt-5 text-[2.35rem] font-bold leading-[1.12] text-brand-900 sm:text-5xl lg:text-[3.5rem]" style={{ ['--rd' as string]: '80ms' }}>{c.hero.title}</h1>
              <p className="lp-reveal mt-5 max-w-xl text-lg leading-relaxed text-slate-600" style={{ ['--rd' as string]: '160ms' }}>{c.hero.sub}</p>
              <div className="lp-reveal mt-7 flex flex-wrap gap-3" style={{ ['--rd' as string]: '240ms' }}>
                <Cta big label={c.hero.cta} />
                <a href={vids.length ? '#videos' : '#features'} className="lp-btn lp-btn-ghost h-14 px-6 text-lg">{vids.length > 0 && <Play className="size-5" />}{c.hero.cta2}</a>
              </div>
              <p className="lp-reveal mt-4 flex items-center gap-2 text-sm font-semibold text-slate-500" style={{ ['--rd' as string]: '320ms' }}><Check className="size-4 shrink-0 text-emerald-600" /> {c.hero.note}</p>
            </div>
            <div className="relative mx-auto h-[30rem] w-full max-w-[26rem] sm:h-[36rem] lg:h-[40rem]">
              <span className="lp-sq size-4 lg:hidden" style={{ top: '-3%', insetInlineEnd: '10%', ['--t' as string]: '9s', ['--o' as string]: 0.8 }} />
              <span className="lp-sq size-6 lg:hidden" style={{ bottom: '-2%', insetInlineEnd: '2%', ['--t' as string]: '12s', ['--d' as string]: '1s', ['--o' as string]: 0.3 }} />
              <div className="lp-float absolute end-0 top-6 w-[52%] opacity-95" style={{ ['--d' as string]: '1.2s' }}><Phone src={img('invoice-einvoice')} alt={alt('invoice-einvoice')} tilt={rtl ? 10 : -10} eager /></div>
              <div className="lp-float absolute start-0 top-0 w-[62%]"><Phone src={img('month')} alt={alt('month')} tilt={rtl ? -8 : 8} eager /></div>
              <div className="lp-chip end-[-0.25rem] top-[58%] text-emerald-700" style={{ ['--d' as string]: '0.6s' }}><span className="flex size-7 items-center justify-center rounded-lg bg-emerald-50"><FileCode2 className="size-4" /></span>{c.trust[0].title}</div>
              <div className="lp-chip start-[-0.25rem] bottom-[9%] text-brand-700" style={{ ['--d' as string]: '1.8s' }}><span className="flex size-7 items-center justify-center rounded-lg bg-brand-50"><PackageCheck className="size-4" /></span>{c.trust[1].title}</div>
            </div>
          </div>
          {/* four facts */}
          <div className="mx-auto grid max-w-6xl grid-cols-1 gap-3 px-4 pb-14 min-[480px]:grid-cols-2 sm:px-6 lg:grid-cols-4 lg:gap-4">
            {c.trust.map((t, i) => {
              const I = ICONS[t.icon] || Check;
              return (
                <div key={t.title} className="lp-card lp-reveal flex items-center gap-3 p-3.5 sm:p-4" style={{ ['--rd' as string]: `${i * 90}ms` }}>
                  <span className={`lp-icon size-11 shrink-0 ${TINTS[i]}`} style={{ ['--d' as string]: `${i * 0.5}s` }}><I className="size-5.5" /></span>
                  <span className="min-w-0"><span className="block text-[14px] font-bold leading-tight sm:text-[15px]">{t.title}</span><span className="block text-xs text-slate-500 sm:text-[13px]">{t.text}</span></span>
                </div>
              );
            })}
          </div>
        </section>

        {/* ───────── short videos: a question, and under it the video that answers it ───────── */}
        {vids.length > 0 && (
          <section id="videos" className="scroll-mt-20 bg-white">
            <div className="mx-auto max-w-6xl px-4 py-16 sm:px-6 lg:py-24">
              <h2 className="lp-reveal text-center text-3xl font-bold text-brand-900 sm:text-4xl">{c.videos.title}</h2>
              <p className="lp-reveal mx-auto mt-3 max-w-2xl text-center text-lg text-slate-600">{c.videos.sub}</p>
              {vids.some((v) => v.tall) ? (
                // upright videos (phone format): a row to swipe on phones, a grid from tablets up
                <div className="-mx-4 mt-10 flex snap-x snap-mandatory gap-4 overflow-x-auto px-4 pb-4 [scrollbar-width:none] sm:mx-0 sm:grid sm:grid-cols-2 sm:gap-5 sm:overflow-visible sm:px-0 sm:pb-0 lg:grid-cols-4 [&::-webkit-scrollbar]:hidden">
                  {vids.map((v, i) => <VideoCard key={v.src} v={v} play={c.videos.play} delay={(i % 4) * 90} />)}
                </div>
              ) : (
                <div className={`mt-10 grid gap-6 ${vids.length > 1 ? 'lg:grid-cols-2' : 'mx-auto max-w-3xl'}`}>
                  {vids.map((v, i) => <VideoCard key={v.src} v={v} play={c.videos.play} delay={(i % 2) * 100} />)}
                </div>
              )}
            </div>
          </section>
        )}

        {/* ───────── the pain ───────── */}
        <section className="mx-auto max-w-6xl px-4 py-16 sm:px-6 lg:py-24">
          <h2 className="lp-reveal text-center text-3xl font-bold text-brand-900 sm:text-4xl">{c.pain.title}</h2>
          <div className="mt-9 grid gap-4 md:grid-cols-3">
            {c.pain.items.map((p, i) => {
              const I = ICONS[p.icon] || Check;
              return (
                <article key={p.title} className="lp-card lp-reveal p-6" style={{ ['--rd' as string]: `${i * 110}ms` }}>
                  <span className="lp-icon size-12 bg-rose-50 text-rose-600" style={{ ['--d' as string]: `${i * 0.6}s` }}><I className="size-6" /></span>
                  <h3 className="mt-4 text-xl font-bold">{p.title}</h3>
                  <p className="mt-1.5 leading-relaxed text-slate-600">{p.text}</p>
                </article>
              );
            })}
          </div>
          <p className="lp-reveal mx-auto mt-8 max-w-2xl text-center text-xl font-semibold text-brand-700">{c.pain.after}</p>
        </section>

        {/* ───────── features ───────── */}
        <section id="features" className="bg-gradient-to-b from-white via-brand-50/60 to-white">
          <div className="mx-auto max-w-6xl px-4 py-16 sm:px-6 lg:py-24">
            <h2 className="lp-reveal text-center text-3xl font-bold text-brand-900 sm:text-4xl">{c.features.title}</h2>
            <p className="lp-reveal mx-auto mt-3 max-w-2xl text-center text-lg text-slate-600">{c.features.sub}</p>
            <FeatureSlider items={features} rtl={rtl} prev={c.features.prev} next={c.features.next} />
          </div>
        </section>

        {/* ───────── the app, screen by screen ───────── */}
        <section className="mx-auto max-w-6xl space-y-16 px-4 py-16 sm:px-6 lg:space-y-28 lg:py-24">
          {c.showcase.map((s, i) => (
            <div key={s.id} className="grid items-center gap-8 lg:grid-cols-2 lg:gap-16">
              <div className={`lp-reveal-x relative mx-auto w-[15.5rem] sm:w-[18rem] ${i % 2 ? 'lg:order-2' : ''}`} style={{ ['--from' as string]: (i % 2 ? 1 : -1) * (rtl ? -1 : 1) * 40 + 'px' }}>
                <span className="lp-sq size-6" style={{ top: '-4%', insetInlineStart: '-12%', ['--t' as string]: '9s', ['--o' as string]: 0.85 }} />
                <span className="lp-sq size-3.5" style={{ bottom: '10%', insetInlineEnd: '-14%', ['--t' as string]: '12s', ['--d' as string]: '1.5s', ['--o' as string]: 0.4 }} />
                <div className="lp-float" style={{ ['--d' as string]: `${i * 0.7}s` }}><Phone src={img(s.img)} alt={alt(s.img)} tilt={(i % 2 ? -7 : 7) * (rtl ? -1 : 1)} /></div>
              </div>
              <div className="lp-reveal">
                <span className="inline-block rounded-full bg-brand-50 px-3 py-1 text-[13px] font-bold text-brand-700">{s.kicker}</span>
                <h2 className="mt-3 text-3xl font-bold text-brand-900 sm:text-[2.3rem] sm:leading-tight">{s.title}</h2>
                <p className="mt-3 text-lg leading-relaxed text-slate-600">{s.text}</p>
                <ul className="mt-5 space-y-2.5">
                  {s.points.map((p) => <li key={p} className="lp-hover flex items-start gap-3 text-[17px] font-semibold text-slate-800"><span className="lp-icon mt-0.5 size-6 shrink-0 !rounded-full bg-emerald-50 text-emerald-600"><Check className="size-4" /></span>{p}</li>)}
                </ul>
              </div>
            </div>
          ))}
        </section>

        {/* ───────── the e-invoice duty ───────── */}
        <section id="einvoice" className="bg-gradient-to-b from-white via-brand-50/70 to-white">
          <div className="mx-auto max-w-5xl px-4 py-16 sm:px-6 lg:py-24">
            <h2 className="lp-reveal text-center text-3xl font-bold text-brand-900 sm:text-4xl">{c.einvoice.title}</h2>
            <p className="lp-reveal mx-auto mt-3 max-w-2xl text-center text-lg text-slate-600">{c.einvoice.sub}</p>
            <ol className="mt-10 grid gap-4 md:grid-cols-3">
              {c.einvoice.steps.map((s, i) => (
                <li key={s.date} className="lp-card lp-reveal p-6" style={{ ['--rd' as string]: `${i * 120}ms` }}>
                  <div className="flex items-center gap-3">
                    <span className="lp-step-dot flex size-9 items-center justify-center rounded-full bg-brand-600 text-sm font-bold text-white" style={{ ['--d' as string]: `${i * 0.8}s` }}>{i + 1}</span>
                    <span className="text-lg font-bold text-brand-700">{s.date}</span>
                  </div>
                  <p className="mt-3 leading-relaxed text-slate-700">{s.text}</p>
                </li>
              ))}
            </ol>
            <div className="mt-10"><Countdown c={c.einvoice} /></div>
            <div className="lp-reveal mt-8 flex justify-center"><Cta big label={c.einvoice.cta} /></div>
            <p className="lp-reveal mx-auto mt-5 max-w-2xl text-center text-[13px] leading-relaxed text-slate-500">{c.einvoice.note}</p>
          </div>
        </section>

        {/* ───────── before / after ───────── */}
        <section className="mx-auto max-w-5xl px-4 py-16 sm:px-6 lg:py-24">
          <h2 className="lp-reveal text-center text-3xl font-bold text-brand-900 sm:text-4xl">{c.compare.title}</h2>
          <div className="mt-9 grid gap-4 md:grid-cols-2">
            <div className="lp-card lp-reveal p-6">
              <h3 className="flex items-center gap-2.5 text-xl font-bold text-slate-500"><span className="lp-icon size-9 bg-slate-100 text-slate-500"><Minus className="size-5" /></span>{c.compare.before.title}</h3>
              <ul className="mt-4 space-y-3">{c.compare.before.items.map((x) => <li key={x} className="flex items-start gap-3 text-slate-500"><X className="mt-1 size-4.5 shrink-0 text-rose-400" /><span className="line-through decoration-slate-300">{x}</span></li>)}</ul>
            </div>
            <div className="lp-card lp-reveal border-brand-200 p-6 shadow-[0_26px_50px_-24px_rgb(0_99_241/0.5)]" style={{ ['--rd' as string]: '140ms' }}>
              <h3 className="flex items-center gap-2.5 text-xl font-bold text-brand-700"><span className="lp-icon size-9 bg-brand-600 text-white"><Check className="size-5" /></span>{c.compare.after.title}</h3>
              <ul className="mt-4 space-y-3">{c.compare.after.items.map((x) => <li key={x} className="flex items-start gap-3 font-semibold text-slate-800"><Check className="mt-1 size-4.5 shrink-0 text-emerald-600" />{x}</li>)}</ul>
            </div>
          </div>
        </section>

        {/* ───────── security ───────── */}
        <section id="security" className="lp-dark">
          <Rings className="lp-rings text-brand-500" />
          <span className="lp-sq hidden size-5 sm:block" style={{ top: '14%', insetInlineStart: '7%', ['--t' as string]: '10s', ['--o' as string]: 0.8, background: '#1f78ff' }} />
          <span className="lp-sq hidden size-3 sm:block" style={{ bottom: '18%', insetInlineEnd: '10%', ['--t' as string]: '12s', ['--d' as string]: '1s', ['--o' as string]: 0.6, background: '#1f78ff' }} />
          <div className="mx-auto max-w-6xl px-4 py-16 sm:px-6 lg:py-24">
            <h2 className="lp-reveal text-center text-3xl font-bold sm:text-4xl">{c.security.title}</h2>
            <p className="lp-reveal mx-auto mt-3 max-w-2xl text-center text-lg text-blue-100/90">{c.security.sub}</p>
            <div className="mt-10 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {c.security.items.map((s, i) => {
                const I = ICONS[s.icon] || ShieldCheck;
                return (
                  <article key={s.title} className="lp-card lp-reveal !border-white/10 !bg-white/[0.06] p-6 !shadow-[0_22px_44px_-26px_rgb(0_0_0/0.9)]" style={{ ['--rd' as string]: `${(i % 3) * 100}ms` }}>
                    <span className="lp-icon size-12 bg-white/10 text-white" style={{ ['--d' as string]: `${i * 0.4}s` }}><I className="size-6" /></span>
                    <h3 className="mt-4 text-[1.2rem] font-bold text-white">{s.title}</h3>
                    <p className="mt-1.5 leading-relaxed text-blue-100/85">{s.text}</p>
                  </article>
                );
              })}
            </div>
          </div>
        </section>

        {/* ───────── price ───────── */}
        <section id="pricing" className="mx-auto max-w-6xl px-4 py-16 sm:px-6 lg:py-24">
          {pk ? (
            <>
              <h2 className="lp-reveal text-center text-3xl font-bold text-brand-900 sm:text-4xl">{c.pricing.packages.title}</h2>
              <p className="lp-reveal mx-auto mt-3 max-w-2xl text-center text-lg text-slate-600">{c.pricing.packages.sub}</p>
              {pk.yearly && (
                <div className="lp-reveal mt-7 flex flex-col items-center gap-2">
                  <div className="inline-flex rounded-full border border-slate-200 bg-white p-1 shadow-sm" role="group">
                    {([[false, c.pricing.packages.month], [true, c.pricing.packages.year]] as [boolean, string][]).map(([y, label]) => (
                      <button key={label} type="button" aria-pressed={yearly === y} onClick={() => setYearly(y)} className={`rounded-full px-5 py-2 text-[15px] font-bold transition ${yearly === y ? 'bg-brand-600 text-white shadow' : 'text-slate-600 hover:text-brand-700'}`}>{label}</button>
                    ))}
                  </div>
                  <span className="text-sm font-semibold text-emerald-700">{c.pricing.packages.yearNote}</span>
                </div>
              )}
              <div className="mt-10 grid gap-5 lg:grid-cols-3">
                {c.pricing.packages.list.map((x, i) => {
                  const id = x.id as 'start' | 'business' | 'team';
                  const I = [Receipt, PackageCheck, Users][i];
                  const best = id === 'business';
                  return (
                    <div key={id} className={`lp-card lp-reveal relative flex flex-col p-6 sm:p-7 ${best ? 'lg:-mt-3 lg:pb-10 !border-brand-300' : ''}`} style={{ ['--rd' as string]: `${i * 90}ms` }}>
                      {best && <span className="absolute -top-3 start-6 rounded-full bg-brand-600 px-3 py-1 text-xs font-bold text-white shadow">{c.pricing.packages.recommended}</span>}
                      <div className="lp-hover flex items-center gap-3.5">
                        <span className={`lp-icon size-12 shrink-0 ${TINTS[[5, 0, 1][i]]}`} style={{ ['--d' as string]: `${i * 0.45}s` }}><I className="size-6" /></span>
                        <div className="min-w-0">
                          <h3 className="text-xl font-bold text-brand-900">{x.name}</h3>
                          <p className="text-[15px] text-slate-500">{x.who}</p>
                        </div>
                      </div>
                      <div className="mt-5 flex items-end gap-2">
                        <span className="lp-digit text-5xl font-bold text-brand-900">{yearly && pk.yearly ? pk[id].yearMonth || pk[id].year : pk[id].month}</span>
                        <span className="pb-1.5 text-base font-semibold text-slate-500">{yearly && pk.yearly && !pk[id].yearMonth ? c.pricing.packages.perYear : c.pricing.per}</span>
                      </div>
                      <p className="mt-1 text-[13px] font-semibold text-slate-500">
                        {c.pricing.packages.net}
                        {yearly && pk.yearly && pk[id].yearMonth && <> · {c.pricing.packages.yearly.replace('{yearprice}', pk[id].year)}</>}
                      </p>
                      {yearly && pk.yearly && (() => {
                        const m = numberOf(pk[id].month);
                        const y = numberOf(pk[id].year);
                        return m && y && m * 12 - y > 0.5 ? <p className="mt-1 inline-flex self-start rounded-full bg-emerald-50 px-2.5 py-1 text-[13px] font-bold text-emerald-700">{c.pricing.packages.save.replace('{save}', euro(m * 12 - y))}</p> : null;
                      })()}
                      {'base' in x && x.base && <p className="mt-5 text-[15px] font-bold text-brand-700">{x.base}</p>}
                      <ul className={`${'base' in x && x.base ? 'mt-3' : 'mt-5'} flex-1 space-y-2.5`}>
                        {x.points.filter((_, j) => ai || !(x.ai as number[]).includes(j)).map((pt) => <li key={pt} className="lp-hover flex items-start gap-3 text-[15px] leading-snug text-slate-800"><span className="lp-icon mt-0.5 size-6 shrink-0 !rounded-full bg-emerald-50 text-emerald-600"><Check className="size-4" /></span>{fillText(pt)}</li>)}
                      </ul>
                      {id === 'team' && pk.included > 0 && <p className="mt-4 rounded-2xl bg-emerald-50 px-4 py-3 text-sm font-semibold leading-relaxed text-emerald-800">{fillText(pk.seats ? c.pricing.packages.worker : c.pricing.packages.workerIncluded)}</p>}
                      <div className="mt-6 flex"><span className="flex w-full [&>a]:w-full"><Cta big label={c.pricing.cta} /></span></div>
                    </div>
                  );
                })}
              </div>
              <p className="lp-reveal mt-6 text-center text-sm text-slate-500">{c.pricing.note}</p>
            </>
          ) : (
            <>
          <h2 className="lp-reveal text-center text-3xl font-bold text-brand-900 sm:text-4xl">{c.pricing.title}</h2>
          <p className="lp-reveal mx-auto mt-3 max-w-xl text-center text-lg text-slate-600">{c.pricing.sub}</p>
          <div className="lp-card lp-reveal relative mx-auto mt-10 max-w-lg overflow-hidden p-7 sm:p-9">
            <Rings className="pointer-events-none absolute -end-40 -top-40 size-[26rem] text-brand-100" />
            <div className="relative">
              <BrandLogo className="w-[150px]" />
              <div className="mt-5 flex items-end gap-2"><span className="lp-digit text-6xl font-bold text-brand-900">{price}</span><span className="pb-2 text-lg font-semibold text-slate-500">{c.pricing.per}</span></div>
              {day && <p className="mt-1 text-[15px] font-semibold text-brand-700">{fillText(c.pricing.frame)}</p>}
              <ul className="mt-6 space-y-3">
                {priceItems.map((x) => <li key={x} className="lp-hover flex items-start gap-3 text-[17px] text-slate-800"><span className="lp-icon mt-0.5 size-6 shrink-0 !rounded-full bg-emerald-50 text-emerald-600"><Check className="size-4" /></span>{fillText(x)}</li>)}
              </ul>
              <div className="mt-7 flex"><span className="flex w-full [&>a]:w-full"><Cta big label={c.pricing.cta} /></span></div>
              <p className="mt-3 text-center text-sm text-slate-500">{c.pricing.note}</p>
            </div>
          </div>
            </>
          )}
        </section>

        {/* ───────── questions ───────── */}
        <section id="faq" className="bg-gradient-to-b from-white via-brand-50/60 to-white">
          <div className="mx-auto max-w-3xl px-4 py-16 sm:px-6 lg:py-24">
            <h2 className="lp-reveal text-center text-3xl font-bold text-brand-900 sm:text-4xl">{c.faq.title}</h2>
            <div className="mt-9 space-y-3">
              {c.faq.items.map((f, i) => (
                <details key={f.q} className="lp-faq lp-card lp-reveal group" style={{ ['--rd' as string]: `${Math.min(i, 4) * 60}ms` }} open={i === 0}>
                  <summary className="flex items-center gap-4 p-5">
                    <h3 className="min-w-0 flex-1 text-[1.08rem] font-bold leading-snug">{f.q}</h3>
                    <span className="lp-plus flex size-9 shrink-0 items-center justify-center rounded-full bg-brand-50 text-brand-600"><Plus className="size-5" /></span>
                  </summary>
                  <p className="lp-answer px-5 pb-5 leading-relaxed text-slate-600">{fillText(pk && 'ap' in f && f.ap ? f.ap : f.a)}</p>
                </details>
              ))}
            </div>
          </div>
        </section>

        {/* ───────── last call ───────── */}
        <section className="px-4 pb-16 sm:px-6 lg:pb-24">
          <div className="lp-dark lp-reveal mx-auto max-w-6xl rounded-[2rem] px-6 py-14 text-center shadow-[0_40px_80px_-40px_rgb(2_17_45/0.9)] sm:py-20">
            <Rings className="lp-rings text-brand-500" />
            <span className="lp-sq hidden size-5 sm:block" style={{ top: '20%', insetInlineStart: '9%', ['--t' as string]: '9s', background: '#1f78ff' }} />
            <span className="lp-sq hidden size-3.5 sm:block" style={{ bottom: '22%', insetInlineEnd: '12%', ['--t' as string]: '11s', ['--d' as string]: '1s', ['--o' as string]: 0.7, background: '#1f78ff' }} />
            <h2 className="mx-auto max-w-3xl text-3xl font-bold sm:text-[2.6rem] sm:leading-tight">{c.final.title}</h2>
            <p className="mt-3 text-lg text-blue-100/90">{c.final.sub}</p>
            <div className="mt-7 flex justify-center">
              <Link to={signupOpen ? '/signup' : '/login'} onClick={enter(signupOpen ? '/signup' : '/login')} className="lp-btn h-14 bg-white px-8 text-lg text-brand-700 shadow-[0_18px_36px_-16px_rgb(0_0_0/0.7)] hover:-translate-y-0.5">{signupOpen ? c.final.cta : c.nav.login} {Arrow}</Link>
            </div>
          </div>
        </section>
      </main>

      {cookieNote && (
        <div role="region" aria-label={c.footer.cookies} className="fixed inset-x-3 bottom-3 z-40 mx-auto flex max-w-xl flex-wrap items-center gap-x-3 gap-y-2 rounded-2xl border border-slate-200 bg-white/95 px-4 py-3 text-sm text-slate-700 shadow-[0_18px_40px_-18px_rgb(11_18_32/0.45)] backdrop-blur">
          <span className="min-w-0 flex-1 basis-56">{c.footer.cookieNote} <Link to="/legal/cookies" onClick={enter('/legal/cookies')} className="font-semibold text-brand-700 underline">{c.footer.cookieMore}</Link></span>
          <button type="button" onClick={closeCookieNote} className="lp-btn lp-btn-primary h-10 px-4 text-sm">{c.footer.cookieOk}</button>
        </div>
      )}

      {/* ───────── footer ───────── */}
      <footer className="border-t border-slate-100 bg-white">
        <div className="mx-auto grid max-w-6xl gap-8 px-4 py-12 sm:px-6 md:grid-cols-[1.4fr_1fr_1fr]">
          <div>
            <a href="/" onClick={toTop} aria-label={c.nav.home}><BrandLogo className="w-[150px]" /></a>
            <p className="mt-3 max-w-sm text-[15px] leading-relaxed text-slate-500">{c.footer.slogan}</p>
          </div>
          <nav aria-label={c.footer.product}>
            <div className="text-sm font-bold text-slate-900">{c.footer.product}</div>
            <ul className="mt-3 space-y-2 text-[15px] text-slate-600">
              <li><a href="/" onClick={toTop} className="lp-navlink">{c.nav.home}</a></li>
              {NAV.map(([href, label]) => <li key={href}><a href={href} className="lp-navlink">{label}</a></li>)}
              <li><Link to="/login" onClick={enter('/login')} className="lp-navlink">{c.nav.login}</Link></li>
            </ul>
          </nav>
          <nav aria-label={c.footer.legal}>
            <div className="text-sm font-bold text-slate-900">{c.footer.legal}</div>
            <ul className="mt-3 space-y-2 text-[15px] text-slate-600">
              <li><Link to="/legal/imprint" onClick={enter('/legal/imprint')} className="lp-navlink">{c.footer.imprint}</Link></li>
              <li><Link to="/legal/privacy" onClick={enter('/legal/privacy')} className="lp-navlink">{c.footer.privacy}</Link></li>
              <li><Link to="/legal/terms" onClick={enter('/legal/terms')} className="lp-navlink">{c.footer.terms}</Link></li>
              <li><Link to="/legal/avv" onClick={enter('/legal/avv')} className="lp-navlink">{c.footer.avv}</Link></li>
              <li><Link to="/legal/cookies" onClick={enter('/legal/cookies')} className="lp-navlink">{c.footer.cookies}</Link></li>
            </ul>
          </nav>
        </div>
        <div className="border-t border-slate-100 py-5 text-center text-sm text-slate-400">© {new Date().getFullYear()} NIVO SMART · {c.footer.rights}</div>
      </footer>
    </div>
  );
}
