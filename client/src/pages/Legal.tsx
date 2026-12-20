// Impressum, Datenschutzerklärung, AGB, Auftragsverarbeitungsvertrag and the cookie notes. The texts live in
// legal/texts.ts (DRAFTS: to be checked by a lawyer before launch). The operator's details come from the server
// (LEGAL_* environment variables), so nothing has to be edited here for the company data. German is the binding text.
import React from 'react';
import { Link, useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { ArrowRight, Home, Printer } from 'lucide-react';
import { api } from '../lib/api';
import type { AuthState, Operator } from '../lib/types';
import { tr } from '../lib/i18n';
import { isNative } from '../lib/native';
import { Loading } from '../components/ui';
import { TITLES, avv, cookies, imprint, privacy, terms, type LegalCfg, type Section } from '../legal/texts';

const PAGES = ['imprint', 'privacy', 'terms', 'avv', 'cookies'] as const;
type Page = (typeof PAGES)[number];
const BUILD: Record<Page, (o: Operator, c: LegalCfg) => Section[]> = { imprint, privacy, terms, avv, cookies };
const SHORT: Record<Page, string> = { imprint: 'Impressum', privacy: 'Datenschutz', terms: 'AGB', avv: 'AVV', cookies: 'Cookies' };
const anchor = (i: number) => `abschnitt-${i + 1}`;

export default function LegalPage() {
  const { page: raw = 'imprint' } = useParams();
  const page = (PAGES as readonly string[]).includes(raw) ? (raw as Page) : 'imprint';
  const q = useQuery<AuthState>({ queryKey: ['auth'], queryFn: () => api('/auth/state') });
  if (q.isLoading) return <Loading />;
  const flags = q.data?.flags;
  const op: Operator = flags?.operator || { name: '', address: '', email: '', phone: '', representative: '', register: '', vatId: '' };
  const cfg: LegalCfg = {
    app: flags?.appName || 'NIVO SMART',
    trialDays: flags?.legal?.trialDays ?? 14,
    storageGb: flags?.legal?.storageGb ?? 2,
    archiveDays: flags?.legal?.archiveDays ?? 90,
    avvVersion: flags?.avvVersion || '',
    termsVersion: flags?.termsVersion || '',
  };
  const sections = BUILD[page](op, cfg);
  const heads = sections.map((s, i) => ({ h: s.h, i })).filter((x) => x.h);
  return (
    <div className="mx-auto max-w-3xl px-5 py-8 pt-[max(2rem,env(safe-area-inset-top))] print:max-w-none print:p-0" dir="ltr" lang="de">
      <div className="mb-6 flex items-center justify-between gap-3 print:hidden">
        {q.data?.user || isNative() ? (
          <Link to={q.data?.user ? '/settings' : '/login'} className="inline-flex items-center gap-1.5 text-sm font-semibold text-brand-600">
            <ArrowRight className="size-4 rotate-180" /> {tr('رجوع')}
          </Link>
        ) : (
          <Link to="/" className="group inline-flex items-center gap-1.5 text-sm font-semibold text-brand-600">
            <Home className="icon-pop size-4" /> {tr('الرئيسية')}
          </Link>
        )}
        <button type="button" onClick={() => window.print()} className="group inline-flex items-center gap-1.5 rounded-xl px-3 py-2 text-sm font-semibold text-gray-600 transition hover:bg-gray-100">
          <Printer className="icon-pop size-4" /> Drucken / PDF
        </button>
      </div>
      {/* from one document to the next */}
      <nav aria-label="Rechtliches" className="mb-6 flex flex-wrap gap-2 print:hidden">
        {PAGES.map((p) => (
          <Link key={p} to={`/legal/${p}`} aria-current={p === page ? 'page' : undefined}
            className={`rounded-full px-3.5 py-1.5 text-sm font-semibold shadow-sm ring-1 transition hover:-translate-y-0.5 ${p === page ? 'bg-brand-600 text-white ring-brand-600' : 'bg-white text-gray-700 ring-gray-200 hover:ring-brand-300'}`}>
            {SHORT[p]}
          </Link>
        ))}
      </nav>
      <h1 className="mb-1 text-2xl font-bold">{TITLES[page]}</h1>
      <p className="mb-6 text-sm text-gray-500 print:hidden" dir="auto">{tr('النص الألماني هو النص المعتمد.')}</p>
      {heads.length > 5 && (
        <nav aria-label="Inhalt" className="mb-8 rounded-2xl bg-white p-4 shadow-sm ring-1 ring-gray-200 print:hidden">
          <div className="mb-2 text-sm font-bold text-gray-900">Inhalt</div>
          <ol className="grid gap-x-6 gap-y-1 text-sm sm:grid-cols-2">
            {heads.map((x) => <li key={x.i}><a href={`#${anchor(x.i)}`} className="text-brand-700 hover:underline">{x.h}</a></li>)}
          </ol>
        </nav>
      )}
      {sections.map((s, i) => (
        <section key={i} id={anchor(i)} className="mb-6 scroll-mt-6 break-inside-avoid-page">
          {s.h && <h2 className="mb-2 text-[17px] font-bold text-gray-900">{s.h}</h2>}
          {s.p.map((t, j) => <p key={j} className="mb-2 text-[15px] leading-relaxed text-gray-700">{t}</p>)}
        </section>
      ))}
    </div>
  );
}
