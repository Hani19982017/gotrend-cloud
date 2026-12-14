import React, { useEffect, useRef, useState } from 'react';
import { NotificationSettings, DeleteAccountCard } from '../components/AccountExtras';
import { Navigate, useParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Upload, Trash2, Plus, DatabaseBackup, RotateCcw, Check, ShieldCheck, Pencil, UserPlus, Repeat, ImageIcon, Mail, Send, PlugZap, Unplug, AlertTriangle, FileArchive, Loader2, Undo2, ExternalLink, Globe } from 'lucide-react';
import { api, apiBlob, downloadFrom } from '../lib/api';
import type { Entry, MailDetect, MailSettingsInfo, Settings, Subscription, User } from '../lib/types';
import { METHODS, centsToInput, currentYm, fmtDate, folderLabel, methodLabel, parseAmount, todayIso, ymLabel, fmtRate, currencySymbol, fmtDateTime, deviceZone, timeNowIn, zoneLabel } from '../lib/format';
import { logoToPng } from '../lib/image';
import { Button, Card, Field, Loading, ErrorBox, PageHeader, Segmented, Sheet, useUi, Money, Badge, Empty, Chips, cx, IconButton } from '../components/ui';
import PdfPreview from '../components/PdfPreview';
import EntryRow from '../components/EntryRow';
import { SECTIONS, sectionAllowed } from './Settings';
import { Team, TwoFactorCard, AccountantSettings } from './SettingsTeam';
import { useMe } from '../lib/perm';
import { lang, tr } from '../lib/i18n';
import { syncNativeAlarms } from '../lib/native';
import { countryName, langName, sortedCountries, sortedLangs } from '../lib/countries';
import PasswordInput from '../components/PasswordInput';

export default function SettingsSection() {
  const { section = '' } = useParams();
  const meta = SECTIONS.find((s) => s.key === section);
  const me = useMe();
  if (!meta || !sectionAllowed(meta, me.user)) return <Navigate to="/settings" replace />;
  const C = { company: Company, team: Team, design: Design, tax: Tax, accountant: AccountantSettings, register: RegisterSettings, email: EmailSettings, notifications: NotificationSettings, subscriptions: Subscriptions, account: Account, backup: Backup, trash: Trash, audit: Audit }[section as 'company'];
  return (
    <div className="animate-fade-up">
      <PageHeader back="/settings" title={meta.label} />
      <C />
    </div>
  );
}

function useSettings() {
  return useQuery<Settings>({ queryKey: ['settings'], queryFn: () => api('/settings') });
}

// ───────────── Company ─────────────
function Company() {
  const q = useSettings();
  const qc = useQueryClient();
  const { toast } = useUi();
  const [c, setC] = useState<Settings['company'] | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (q.data && !c) setC(q.data.company); }, [q.data, c]);
  if (q.isLoading || !c) return <Loading />;
  if (q.error) return <ErrorBox error={q.error} />;
  const set = (k: keyof Settings['company']) => (e: React.ChangeEvent<HTMLInputElement>) => setC({ ...c, [k]: e.target.value });
  const save = async () => {
    setBusy(true);
    try {
      await api('/settings', { method: 'PUT', body: { company: c } });
      qc.invalidateQueries({ queryKey: ['settings'] });
      toast(tr('انحفظت بيانات الشركة'));
    } catch (e: any) {
      toast(e.message, 'error');
    } finally {
      setBusy(false);
    }
  };
  const F = ({ k, label, hint, ltr, span }: { k: keyof Settings['company']; label: string; hint?: string; ltr?: boolean; span?: boolean }) => (
    <Field label={label} hint={hint} className={span ? 'sm:col-span-2' : ''}><input className="field" dir={ltr ? 'ltr' : 'auto'} value={c[k]} onChange={set(k)} /></Field>
  );
  return (
    <div className="space-y-4">
      <Card className="grid grid-cols-1 gap-3.5 p-4 sm:grid-cols-2">
        <div className="sm:col-span-2 text-[15px] font-bold">{tr('الشركة')}</div>
        {F({ k: 'name', label: tr('اسم الشركة'), span: true })}
        {F({ k: 'owner', label: tr('اسم صاحب/ة الشركة'), hint: tr('لازم يظهر على الفواتير للمؤسسة الفردية') })}
        {F({ k: 'street', label: tr('الشارع ورقم البناية') })}
        {F({ k: 'zip', label: tr('الرمز البريدي'), ltr: true })}
        {F({ k: 'city', label: tr('المدينة') })}
        {F({ k: 'country', label: tr('البلد') })}
        {F({ k: 'phone', label: tr('الهاتف'), ltr: true })}
        {F({ k: 'email', label: tr('الإيميل'), ltr: true })}
        {F({ k: 'website', label: tr('الموقع'), ltr: true })}
      </Card>
      <Card className="grid grid-cols-1 gap-3.5 p-4 sm:grid-cols-2">
        <div className="sm:col-span-2 text-[15px] font-bold">{tr('الضرائب')}</div>
        {F({ k: 'vatId', label: tr('رقم ضريبة القيمة المضافة'), hint: 'USt-IdNr.', ltr: true })}
        {F({ k: 'taxNumber', label: tr('الرقم الضريبي من مكتب الضرائب'), hint: tr('Steuernummer — اختياري إذا في رقم القيمة المضافة'), ltr: true })}
      </Card>
      <Card className="grid grid-cols-1 gap-3.5 p-4 sm:grid-cols-2">
        <div className="sm:col-span-2 text-[15px] font-bold">{tr('البنك')}</div>
        {F({ k: 'bankName', label: tr('اسم البنك') })}
        {F({ k: 'accountHolder', label: tr('صاحب الحساب') })}
        {F({ k: 'iban', label: 'IBAN', ltr: true })}
        {F({ k: 'bic', label: 'BIC', ltr: true })}
      </Card>
      <Button size="lg" block loading={busy} onClick={save} icon={<Check className="size-5" />}>{tr('حفظ')}</Button>
    </div>
  );
}

// ───────────── Invoice design ─────────────
const COLORS = ['#0063f1', '#4f46e5', '#0f766e', '#0369a1', '#7c3aed', '#be123c', '#c2410c', '#111827', '#15803d'];
/** "nl" → "Nl" (settings keep each language's texts as introNl, invoiceBodyNl, …) */
const cap = (l: string) => l.charAt(0).toUpperCase() + l.slice(1);

const SAMPLE = {
  kind: 'invoice', language: 'de', title: 'Marketing-Leistungen Oktober',
  client: { company: 'Musterfirma GmbH', contact: 'Frau Anna Beispiel', street: 'Hauptstraße 1', zip: '45127', city: 'Essen', customer_no: 'K-0001' },
  items: [
    { description: 'Social Media Betreuung\nInstagram & Facebook, 12 Beiträge, Community Management', qty: 1, unit: 'Monat', price: 1200 },
    { description: 'Meta Ads Kampagnenmanagement', qty: 1, unit: 'Pauschal', price: 450 },
    { description: 'Content-Produktion Fotos & Reels', qty: 4, unit: 'Std.', price: 85 },
  ],
};

function Design() {
  const q = useSettings();
  const qc = useQueryClient();
  const { toast } = useUi();
  const [d, setD] = useState<Settings['invoice'] | null>(null);
  const [blob, setBlob] = useState<Blob | null>(null);
  const [loading, setLoading] = useState(false);
  const [logoV, setLogoV] = useState(0);
  const [saved, setSaved] = useState(false);
  const first = useRef(true);

  useEffect(() => { if (q.data && !d) setD(q.data.invoice); }, [q.data, d]);

  const refreshPreview = async (inv = d) => {
    if (!inv) return;
    setLoading(true);
    try {
      const L = cap(inv.defaultLanguage || 'de');
      setBlob(await apiBlob('/invoices/preview', { body: { ...SAMPLE, language: inv.defaultLanguage || 'de', intro_text: inv[`intro${L}`], outro_text: inv[`outro${L}`] } }));
    } finally {
      setLoading(false);
    }
  };

  // auto-save design changes then refresh preview
  useEffect(() => {
    if (!d) return;
    if (first.current) { first.current = false; refreshPreview(d); return; }
    const t = setTimeout(async () => {
      try {
        await api('/settings', { method: 'PUT', body: { invoice: d } });
        qc.invalidateQueries({ queryKey: ['settings'] });
        setSaved(true);
        setTimeout(() => setSaved(false), 1500);
        refreshPreview(d);
      } catch (e: any) {
        toast(e.message, 'error');
      }
    }, 450);
    return () => clearTimeout(t);
  }, [d]); // eslint-disable-line react-hooks/exhaustive-deps

  if (q.isLoading || !d) return <Loading />;
  const set = <K extends keyof Settings['invoice']>(k: K, v: Settings['invoice'][K]) => setD({ ...d, [k]: v });

  const uploadLogo = () => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'image/png,image/jpeg,image/svg+xml,image/webp';
    input.onchange = async () => {
      const file = input.files?.[0];
      if (!file) return;
      try {
        const png = await logoToPng(file);
        const fd = new FormData();
        fd.append('logo', png);
        await api('/settings/logo', { form: fd });
        await qc.invalidateQueries({ queryKey: ['settings'] });
        setD((p) => (p ? { ...p, hasLogo: true } : p));
        setLogoV((v) => v + 1);
        toast(tr('انرفع اللوغو'));
      } catch (e: any) {
        toast(e.message, 'error');
      }
    };
    input.click();
  };
  const removeLogo = async () => {
    await api('/settings/logo', { method: 'DELETE' });
    setD((p) => (p ? { ...p, hasLogo: false } : p));
    setLogoV((v) => v + 1);
  };

  return (
    <div className="lg:grid lg:grid-cols-[minmax(0,1fr)_minmax(0,480px)] lg:gap-6">
      <div className="space-y-4">
        <div className="flex h-5 items-center justify-end text-xs font-semibold text-emerald-600">{saved && <><Check className="me-1 size-4" /> {tr('انحفظ تلقائياً')}</>}</div>
        <Card className="p-4">
          <div className="mb-3 text-[15px] font-bold">{tr('اللوغو')}</div>
          <div className="flex items-center gap-4">
            <div className="flex h-20 w-36 items-center justify-center overflow-hidden rounded-2xl border border-dashed border-gray-300 bg-gray-50">
              {d.hasLogo ? <img src={`/api/settings/logo?v=${logoV}`} alt="Logo" className="max-h-16 max-w-32 object-contain" /> : <ImageIcon className="size-7 text-gray-300" />}
            </div>
            <div className="flex flex-col gap-2">
              <Button size="sm" icon={<Upload className="size-4" />} onClick={uploadLogo}>{d.hasLogo ? tr('تغيير') : tr('رفع اللوغو')}</Button>
              {d.hasLogo && <Button size="sm" variant="ghost" className="text-red-600" onClick={removeLogo}>{tr('حذف')}</Button>}
            </div>
          </div>
          <p className="mt-2 text-xs text-gray-500">{tr('PNG شفاف أو SVG بيطلع أحلى شي')}</p>
          {d.hasLogo && (
            <div className="mt-4 space-y-3">
              <Field label={tr('مكان اللوغو')} group>
                <Segmented size="sm" value={d.logoPosition} onChange={(v) => set('logoPosition', v)} options={[{ value: 'left', label: tr('يسار') }, { value: 'center', label: tr('وسط') }, { value: 'right', label: tr('يمين') }]} />
              </Field>
              <Field label={<>{tr('حجم اللوغو')} <span className="num text-gray-400">{d.logoSize}</span></>}>
                <input type="range" min={60} max={240} step={5} value={d.logoSize} onChange={(e) => set('logoSize', Number(e.target.value))} className="w-full accent-brand-600" />
              </Field>
            </div>
          )}
        </Card>

        <Card className="space-y-4 p-4">
          <Field label={tr('القالب')} group>
            <div className="grid grid-cols-3 gap-2">
              {(['modern', 'classic', 'minimal'] as const).map((t) => (
                <button key={t} type="button" onClick={() => set('template', t)} className={cx('group rounded-2xl border-2 p-2 text-center text-sm font-semibold transition', d.template === t ? 'border-brand-600 bg-brand-50 text-brand-700' : 'border-gray-200 text-gray-600 hover:border-gray-300')}>
                  <TemplateIcon t={t} color={d.accentColor} />
                  {t === 'modern' ? tr('عصري') : t === 'classic' ? tr('كلاسيكي') : tr('بسيط')}
                </button>
              ))}
            </div>
          </Field>
          <Field label={tr('لون الهوية')} group>
            <div className="flex flex-wrap items-center gap-2">
              {COLORS.map((c) => (
                <button key={c} type="button" aria-label={c} onClick={() => set('accentColor', c)} className={cx('size-9 rounded-full ring-offset-2 transition active:scale-90', d.accentColor === c && 'ring-2 ring-gray-900')} style={{ background: c }} />
              ))}
              <label className="relative flex size-9 cursor-pointer items-center justify-center overflow-hidden rounded-full border border-gray-300 bg-[conic-gradient(red,yellow,lime,cyan,blue,magenta,red)]" title={tr('لون مخصص')}>
                <input type="color" value={d.accentColor} onChange={(e) => set('accentColor', e.target.value)} className="absolute inset-0 opacity-0" />
              </label>
              <span className="num text-sm text-gray-500">{d.accentColor}</span>
            </div>
          </Field>
          <Field label={tr('الخط')} group>
            <Segmented size="sm" value={d.font} onChange={(v) => set('font', v)} options={[{ value: 'inter', label: 'Inter' }, { value: 'manrope', label: 'Manrope' }, { value: 'serif', label: 'Serif' }]} />
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <Toggle label={tr('معلومات البنك')} checked={d.showBank} onChange={(v) => set('showBank', v)} />
            <Toggle label={tr('رمز الدفع QR')} checked={d.showQr} onChange={(v) => set('showQr', v)} />
          </div>
        </Card>

        <Card className="space-y-4 p-4">
          <div className="text-[15px] font-bold">{tr('الافتراضيات')}</div>
          <div className="grid grid-cols-2 gap-3">
            <Field label={tr('مهلة الدفع (أيام)')}><input className="field num" inputMode="numeric" value={d.paymentDays} onChange={(e) => set('paymentDays', Number(e.target.value.replace(/\D/g, '')) || 0)} /></Field>
            <Field label={tr('صلاحية العرض (أيام)')}><input className="field num" inputMode="numeric" value={d.quoteValidDays} onChange={(e) => set('quoteValidDays', Number(e.target.value.replace(/\D/g, '')) || 0)} /></Field>
          </div>
          <Field label={tr('لغة الفاتورة الافتراضية')} group>
            <select className="field" value={d.defaultLanguage} onChange={(e) => set('defaultLanguage', e.target.value)}>
              {sortedLangs(q.data?.meta?.langs).map((l) => <option key={l} value={l}>{langName(l)}</option>)}
            </select>
          </Field>
          <Toggle label={tr('الأسعار على إشعار التسليم')} checked={!!d.deliveryPrices} onChange={(v) => set('deliveryPrices', v)} />
        </Card>

        <TextsCard d={d} set={set} />
        {q.data && <DunningSettings initial={q.data.dunning} />}
      </div>

      <div className="mt-5 lg:sticky lg:top-6 lg:mt-0 lg:self-start">
        <div className="mb-2 px-1 text-[15px] font-bold">{tr('معاينة')}</div>
        <div className="rounded-2xl bg-gray-100 p-2 lg:max-h-[calc(100dvh-8rem)] lg:overflow-y-auto"><PdfPreview blob={blob} loading={loading} /></div>
      </div>
    </div>
  );
}

function TextsCard({ d, set }: { d: Settings['invoice']; set: <K extends keyof Settings['invoice']>(k: K, v: Settings['invoice'][K]) => void }) {
  const [lang, setLang] = useState<string>(d.defaultLanguage || 'de');
  const k = (base: string) => `${base}${cap(lang)}` as keyof Settings['invoice'];
  const T = ({ base, label }: { base: string; label: string }) => (
    <Field label={label}><textarea className="field" dir="ltr" rows={3} value={d[k(base)] as string} onChange={(e) => set(k(base), e.target.value as never)} /></Field>
  );
  return (
    <Card className="space-y-4 p-4">
      <div className="flex items-center justify-between">
        <div className="text-[15px] font-bold">{tr('النصوص الجاهزة')}</div>
        <select className="field w-auto max-w-[55%]" aria-label={tr('اللغة')} value={lang} onChange={(e) => setLang(e.target.value)}>
          {sortedLangs().map((l) => <option key={l} value={l}>{langName(l)}</option>)}
        </select>
      </div>
      {T({ base: 'intro', label: tr('الفاتورة — قبل البنود') })}
      {T({ base: 'outro', label: tr('الفاتورة — بعد البنود') })}
      {T({ base: 'quoteIntro', label: tr('عرض السعر — قبل البنود') })}
      {T({ base: 'quoteOutro', label: tr('عرض السعر — بعد البنود') })}
      {T({ base: 'orderIntro', label: tr('تأكيد الطلبية — قبل البنود') })}
      {T({ base: 'orderOutro', label: tr('تأكيد الطلبية — بعد البنود') })}
      {T({ base: 'deliveryIntro', label: tr('إشعار التسليم — قبل البنود') })}
      {T({ base: 'deliveryOutro', label: tr('إشعار التسليم — بعد البنود') })}
      <Field label={tr('سطر إضافي بأسفل الصفحة (اختياري)')}><input className="field" dir="ltr" value={d.footerNote} onChange={(e) => set('footerNote', e.target.value)} /></Field>
      <p className="text-xs text-gray-500">{'{due}'} {tr('= تاريخ الاستحقاق ·')} {'{valid}'} {tr('= صالح لغاية ·')} {'{number}'} {tr('= رقم الفاتورة')}</p>
    </Card>
  );
}

/** Payment reminders: the fee of each level, default interest, the base rate, the flat fee, the days. */
function DunningSettings({ initial }: { initial: Settings['dunning'] }) {
  const qc = useQueryClient();
  const { toast } = useUi();
  const eur = (c: number) => (c / 100).toFixed(2).replace('.', ',');
  const [f, setF] = useState({ fees: (initial?.fees || [0, 500, 500]).map(eur), interest: initial?.interest !== false, baseRate: String(initial?.baseRate ?? 1.52).replace('.', ','), flatFee: !!initial?.flatFee, deadlineDays: String(initial?.deadlineDays ?? 10), waitDays: String(initial?.waitDays ?? 7) });
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    try {
      await api('/settings', { method: 'PUT', body: { dunning: { ...f, fees: f.fees.map((x) => Math.round((Number(x.replace(',', '.')) || 0) * 100)), baseRate: f.baseRate } } });
      qc.invalidateQueries({ queryKey: ['settings'] });
      toast(tr('انحفظت الإعدادات'));
    } catch (e: any) { toast(e.message, 'error'); } finally { setBusy(false); }
  };
  const names = [tr('التذكير'), tr('الإنذار الأول'), tr('الإنذار التاني')];
  return (
    <Card className="space-y-4 p-4">
      <div className="text-[15px] font-bold">{tr('التذكير بالدفع')}</div>
      <div className="grid grid-cols-3 gap-2">
        {names.map((n, i) => (
          <Field key={i} label={n}><input className="field num" inputMode="decimal" value={f.fees[i]} onChange={(e) => setF({ ...f, fees: f.fees.map((x, j) => (j === i ? e.target.value : x)) })} /></Field>
        ))}
      </div>
      <div className="grid grid-cols-2 gap-3">
        <Field label={tr('بعد كم يوم من الاستحقاق؟')}><input className="field num" inputMode="numeric" value={f.waitDays} onChange={(e) => setF({ ...f, waitDays: e.target.value.replace(/\D/g, '') })} /></Field>
        <Field label={tr('مهلة الدفع بالرسالة (أيام)')}><input className="field num" inputMode="numeric" value={f.deadlineDays} onChange={(e) => setF({ ...f, deadlineDays: e.target.value.replace(/\D/g, '') })} /></Field>
      </div>
      <Toggle label={tr('فايدة التأخير بالإنذار التاني')} checked={f.interest} onChange={(v) => setF({ ...f, interest: v })} />
      {f.interest && (
        <Field label={tr('السعر الأساسي (٪)')} hint={tr('بيتغير ١ كانون التاني و١ تموز. من تموز ٢٠٢٦: ١٫٥٢ ٪')}>
          <input className="field num" inputMode="decimal" value={f.baseRate} onChange={(e) => setF({ ...f, baseRate: e.target.value })} />
        </Field>
      )}
      <Toggle label={tr('٤٠ يورو للشركات المتأخرة')} checked={f.flatFee} onChange={(v) => setF({ ...f, flatFee: v })} />
      <Button block loading={busy} onClick={save} icon={<Check className="size-5" />}>{tr('حفظ')}</Button>
    </Card>
  );
}

function TemplateIcon({ t, color }: { t: string; color: string }) {
  return (
    <svg viewBox="0 0 60 80" className="mx-auto mb-1.5 h-16 w-12 rounded-md bg-white shadow-sm ring-1 ring-gray-200">
      {t === 'modern' && <rect x="0" y="0" width="60" height="3" fill={color} />}
      <rect x="6" y="9" width="18" height="5" rx="1" fill={t === 'minimal' ? '#111827' : color} />
      <rect x="38" y="9" width="16" height="2" fill="#d1d5db" /><rect x="38" y="13" width="12" height="2" fill="#d1d5db" />
      <rect x="6" y="22" width="20" height="2" fill="#9ca3af" /><rect x="6" y="26" width="16" height="2" fill="#d1d5db" />
      <rect x="6" y="34" width="26" height="4" rx="1" fill={t === 'classic' ? '#111827' : color} />
      {t === 'modern' ? <rect x="6" y="42" width="48" height="4" rx="1" fill={color} /> : <rect x="6" y="45" width="48" height="0.8" fill="#111827" />}
      <rect x="6" y="50" width="48" height="1.5" fill="#e5e7eb" /><rect x="6" y="55" width="48" height="1.5" fill="#e5e7eb" /><rect x="6" y="60" width="48" height="1.5" fill="#e5e7eb" />
      {t === 'modern' ? <rect x="32" y="65" width="22" height="5" rx="1" fill={color} /> : <rect x="32" y="66" width="22" height="3" fill={t === 'minimal' ? color : '#111827'} />}
    </svg>
  );
}

function Toggle({ label, checked, onChange }: { label: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <button type="button" role="switch" aria-checked={checked} onClick={() => onChange(!checked)} className="flex items-center justify-between gap-2 rounded-2xl bg-gray-50 px-3.5 py-3 text-sm font-semibold text-gray-700">
      {label}
      <span className={cx('relative h-6 w-10 rounded-full transition', checked ? 'bg-brand-600' : 'bg-gray-300')}>
        <span className={cx('absolute top-0.5 size-5 rounded-full bg-white shadow transition-all', checked ? 'start-[1.15rem]' : 'start-0.5')} />
      </span>
    </button>
  );
}

// ───────────── Tax & numbering ─────────────
const NUMBERED: [kind: 'invoice' | 'quote' | 'storno' | 'order' | 'delivery', label: string, key: 'invoicePrefix' | 'quotePrefix' | 'stornoPrefix' | 'orderPrefix' | 'deliveryPrefix'][] = [
  ['invoice', tr('فاتورة'), 'invoicePrefix'], ['quote', tr('عرض سعر'), 'quotePrefix'], ['storno', tr('فاتورة إلغاء'), 'stornoPrefix'],
  ['order', tr('تأكيد طلبية'), 'orderPrefix'], ['delivery', tr('إشعار تسليم'), 'deliveryPrefix'],
];
function Tax() {
  const q = useSettings();
  const qc = useQueryClient();
  const { toast } = useUi();
  const [mode, setMode] = useState<Settings['tax']['mode']>('kleinunternehmer');
  const [rate, setRate] = useState(19);
  const [region, setRegion] = useState({ country: 'DE', currency: 'EUR', timezone: '' });
  const [smallRef, setSmallRef] = useState('');
  const [since, setSince] = useState('');
  const [startYear, setStartYear] = useState('');
  const [ids, setIds] = useState({ vatId: '', taxNumber: '' });
  const [num, setNum] = useState<Settings['numbering'] | null>(null);
  const [next, setNext] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (q.data && !num) {
      setMode(q.data.tax.mode);
      setRate(q.data.tax.defaultRate);
      setRegion({ country: q.data.meta.country, currency: q.data.meta.currency, timezone: q.data.meta.timezone });
      setSmallRef(q.data.tax.smallBusinessRef || '');
      setSince(q.data.tax.standardSince || '');
      setStartYear(q.data.tax.startYear ? String(q.data.tax.startYear) : '');
      setIds({ vatId: q.data.company.vatId || '', taxNumber: q.data.company.taxNumber || '' });
      setNum(q.data.numbering);
      setNext({ invoice: String(q.data.counters.invoice), quote: String(q.data.counters.quote), storno: String(q.data.counters.storno), order: String(q.data.counters.order ?? 1), delivery: String(q.data.counters.delivery ?? 1) });
    }
  }, [q.data, num]);
  if (q.isLoading || !num || !q.data) return <Loading />;
  const year = q.data.counterYear;
  // what the chosen country brings (before saving too): rates, examples, local names
  const cm = q.data.meta.countries[region.country] || q.data.meta.countries.DE;
  const isDE = region.country === 'DE';
  const pickCountry = (code: string) => {
    const c = q.data!.meta.countries[code];
    if (!c) return;
    // the phone's own clock when it is one of the new country's (Canary Islands, Azores), else the country's usual one
    const zones = c.zones || [];
    setRegion({ country: code, currency: c.currency, timezone: zones.includes(deviceZone()) ? deviceZone() : zones[0] || '' });
    if (!c.rates.includes(rate)) setRate(c.rates[0]);
  };
  const preview = (p: string, n: string) => `${p}-${year}-${String(Number(n) || 1).padStart(num.digits, '0')}`;

  const save = async () => {
    setBusy(true);
    try {
      await api('/settings', { method: 'PUT', body: { region, tax: { mode, defaultRate: rate, startYear: startYear.trim(), smallBusinessRef: smallRef.trim(), ...(mode === 'standard' ? { standardSince: since } : {}) }, numbering: num, company: ids } });
      for (const kind of ['invoice', 'quote', 'storno', 'order', 'delivery'] as const) {
        if (String(q.data!.counters[kind] ?? 1) !== next[kind]) await api('/settings/counter', { method: 'PUT', body: { kind, year, next: Number(next[kind]) } });
      }
      qc.invalidateQueries({ queryKey: ['settings'] });
      syncNativeAlarms(); // the phone's alarms follow a new clock
      toast(tr('انحفظت الإعدادات'));
    } catch (e: any) {
      toast(e.message, 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      <Card className="grid grid-cols-1 gap-3.5 p-4 sm:grid-cols-2">
        <div className="sm:col-span-2">
          <div className="text-[15px] font-bold">{tr('الدولة والعملة')}</div>
          <p className="mt-0.5 text-xs text-gray-500">{tr('منها بتطلع نسب الضريبة بالفواتير والإيصالات، والعملة، والملاحظات القانونية على الفاتورة')}</p>
        </div>
        <Field label={tr('الدولة اللي الشركة مسجّلة فيها')}>
          <select className="field" value={region.country} onChange={(e) => pickCountry(e.target.value)}>
            {sortedCountries().map((c) => <option key={c} value={c}>{countryName(c)}</option>)}
          </select>
        </Field>
        <Field label={tr('العملة')} hint={region.currency !== q.data.meta.currency ? tr('المبالغ اللي مسجّلة من قبل ما بتتحوّل، بس بتنعرض بالعملة الجديدة') : undefined}>
          <select className="field" dir="ltr" value={region.currency} onChange={(e) => setRegion({ ...region, currency: e.target.value })}>
            {q.data.meta.currencies.map((c) => <option key={c} value={c}>{c} · {currencySymbol(c)}</option>)}
          </select>
        </Field>
        {cm.zones?.length > 1 && (
          <Field label={tr('التوقيت')}>
            <select className="field" value={region.timezone} onChange={(e) => setRegion({ ...region, timezone: e.target.value })}>
              {cm.zones.map((z) => <option key={z} value={z}>{zoneLabel(z)}</option>)}
            </select>
          </Field>
        )}
        <p className="text-xs text-gray-500 sm:col-span-2">{tr('نسب الضريبة بهالدولة: {0}', [cm.rates.map(fmtRate).join(' · ')])}</p>
        <p className="text-xs text-gray-500 sm:col-span-2">
          {tr('التذكيرات بترن على توقيت {0}، الساعة هلق هناك {1}', [cm.zones?.length > 1 ? zoneLabel(region.timezone || cm.zones[0]) : countryName(region.country), timeNowIn(region.timezone || cm.zones?.[0])])}
        </p>
      </Card>
      <Card className="grid grid-cols-1 gap-3.5 p-4 sm:grid-cols-2">
        <div className="sm:col-span-2">
          <div className="text-[15px] font-bold">{tr('الأرقام الضريبية للشركة')}</div>
          <p className="mt-0.5 text-xs text-gray-500">{tr('بتطلع تحت كل فاتورة وبملف المحاسب')}</p>
        </div>
        <Field label={tr('رقم ضريبة القيمة المضافة')} hint={`${isDE ? 'USt-IdNr. — z. B.' : tr('مثلاً')} ${cm.vatExample}`}>
          <input className="field num uppercase" dir="ltr" value={ids.vatId} onChange={(e) => setIds({ ...ids, vatId: e.target.value })} placeholder={cm.vatExample.slice(0, 3) + '…'} />
        </Field>
        <Field label={isDE || region.country === 'AT' ? tr('الرقم الضريبي من مكتب الضرائب') : tr('رقم الشركة بالسجل')} hint={isDE ? 'Steuernummer — z. B. 319/5123/4567' : cm.idLabel ? tr('على الفاتورة بينكتب: {0}', [cm.idLabel]) : undefined}>
          <input className="field num" dir="ltr" value={ids.taxNumber} onChange={(e) => setIds({ ...ids, taxNumber: e.target.value })} />
        </Field>
      </Card>
      <Card className="space-y-3 p-4">
        <div className="text-[15px] font-bold">{tr('ضريبة المبيعات')}</div>
        {([
          ['kleinunternehmer', tr('مشروع صغير — بدون ضريبة'), isDE
            ? tr('المادة ١٩ من قانون الضريبة: الفواتير بدون ضريبة وبينكتب عليها الملاحظة القانونية تلقائياً. بس إذا مبيعات السنة الماضية تحت ٢٥ ألف يورو.')
            : tr('الفواتير بدون ضريبة وبتنكتب عليها ملاحظة الإعفاء تلقائياً بلغة الفاتورة. اتأكد مع المستشار الضريبي إنك بتحقق شروط الإعفاء ببلدك.')],
          ['standard', tr('ضريبة عادية'), tr('كل بند إلو نسبة ضريبة ({0})، مع خيارات للعملاء الأوروبيين وبرا أوروبا.', [cm.rates.filter(Boolean).map(fmtRate).join('، ')])],
        ] as const).map(([v, t, s]) => (
          <button key={v} type="button" onClick={() => { setMode(v); if (v === 'standard' && !since) setSince(todayIso().slice(0, 8) + '01'); }} className={cx('flex w-full items-start gap-3 rounded-2xl border-2 p-4 text-start transition', mode === v ? 'border-brand-600 bg-brand-50/60' : 'border-gray-200 hover:border-gray-300')}>
            <span className={cx('mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full border-2', mode === v ? 'border-brand-600 bg-brand-600' : 'border-gray-300')}>{mode === v && <span className="size-2 rounded-full bg-white" />}</span>
            <span><span className="block font-bold">{t}</span><span className="mt-0.5 block text-sm leading-relaxed text-gray-600">{s}</span></span>
          </button>
        ))}
        {mode === 'standard' && (
          <>
            <Field label={tr('النسبة الافتراضية للبنود')} group>
              {cm.rates.length <= 4
                ? <Segmented size="sm" value={String(rate)} onChange={(v) => setRate(Number(v))} options={cm.rates.map((r) => ({ value: String(r), label: fmtRate(r) }))} />
                : (
                  <select className="field" value={String(rate)} onChange={(e) => setRate(Number(e.target.value))}>
                    {cm.rates.map((r) => <option key={r} value={String(r)}>{fmtRate(r)}</option>)}
                  </select>
                )}
            </Field>
            <Field label={tr('من أي تاريخ بلّشت بالضريبة؟')} hint={tr('من هالتاريخ ضريبة الإيصالات بتنخصم، والتقارير بتحسب الضريبة اللي لازم تدفعها')}>
              <input type="date" className="field" value={since} onChange={(e) => setSince(e.target.value)} />
            </Field>
          </>
        )}
        {mode !== 'standard' && !cm.notRegistered && (
          <Field label={tr('المادة القانونية على الفاتورة')} hint={cm.smallRef ? tr('فاضي = {0}', [cm.smallRef]) : tr('اختياري — مثلاً رقم المادة اللي بتعفيك من الضريبة ببلدك')}>
            <input className="field" dir="ltr" value={smallRef} placeholder={cm.smallRef} onChange={(e) => setSmallRef(e.target.value)} />
          </Field>
        )}
        {mode !== 'standard' && isDE && (
          <Field label={tr('سنة بداية الشغل')} hint={tr('بأول سنة الحد ٢٥٬٠٠٠ € مبيعات. فاضي = من أول فاتورة أو إيصال بالبرنامج')}>
            <input className="field num w-32" dir="ltr" inputMode="numeric" maxLength={4} placeholder={String(new Date().getFullYear())} value={startYear} onChange={(e) => setStartYear(e.target.value.replace(/\D/g, ''))} />
          </Field>
        )}
        <p className="flex items-start gap-1.5 rounded-xl bg-amber-50 p-3 text-xs leading-relaxed text-amber-900">
          <ShieldCheck className="mt-0.5 size-4 shrink-0" /> {tr('التغيير بيأثر بس على الفواتير الجديدة. الفواتير الصادرة بتضل متل ما هي. تأكد من الوضع الصحيح مع المستشار الضريبي.')}
        </p>
      </Card>

      <Card className="space-y-4 p-4">
        <div className="text-[15px] font-bold">{tr('ترقيم الفواتير')}</div>
        <div className="space-y-2.5">
          {NUMBERED.map(([k, label, key]) => (
            <div key={k} className="grid grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)_minmax(0,1fr)] items-end gap-2">
              <span className="pb-3 text-sm font-semibold text-gray-700">{label}</span>
              <Field label={tr('البادئة')}><input className="field num uppercase" value={num[key] || ''} onChange={(e) => setNum({ ...num, [key]: e.target.value })} /></Field>
              <Field label={tr('الرقم الجاي')} hint={<span className="num">{preview(num[key] || '', next[k])}</span>}>
                <input className="field num" inputMode="numeric" value={next[k] || ''} onChange={(e) => setNext({ ...next, [k]: e.target.value.replace(/\D/g, '') })} />
              </Field>
            </div>
          ))}
        </div>
        <Field label={tr('عدد الخانات')} group>
          <Segmented size="sm" value={String(num.digits)} onChange={(v) => setNum({ ...num, digits: Number(v) })} options={[{ value: '3', label: '001' }, { value: '4', label: '0001' }, { value: '5', label: '00001' }]} />
        </Field>
        <div className="text-[13px] font-semibold text-gray-700">{tr('الأرقام لسنة')} <span className="num">{year}</span></div>
        <p className="text-xs text-gray-500">{tr('إذا عملت فواتير هالسنة قبل البرنامج، حط الرقم الجاي هون. ما فيك ترجع الترقيم لورا.')}</p>
      </Card>
      <Button size="lg" block loading={busy} onClick={save} icon={<Check className="size-5" />}>{tr('حفظ')}</Button>
    </div>
  );
}

// ───────────── Cash register ─────────────
function RegisterSettings() {
  const q = useSettings();
  const qc = useQueryClient();
  const { toast } = useUi();
  const [busy, setBusy] = useState(false);
  const timeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const savedTime = useRef<string | undefined>(undefined);
  if (q.isLoading || !q.data) return <Loading />;
  const reg = q.data.register || { enabled: false, reminder: true, reminderAt: '20:00', days: [1, 2, 3, 4, 5, 6] };
  const on = !!reg.enabled;
  const save = async (patch: Partial<Settings['register']>, message?: string) => {
    setBusy(true);
    try {
      await api('/settings', { method: 'PUT', body: { register: patch } });
      qc.invalidateQueries({ queryKey: ['settings'] });
      syncNativeAlarms();
      if (message) toast(message);
    } catch (e: any) {
      toast(e.message, 'error');
    } finally {
      setBusy(false);
    }
  };
  const set = (v: boolean) => save({ enabled: v }, v ? tr('تمام، الكاسة صارت بالبرنامج') : tr('انشالت الكاسة من القوائم'));
  // weekdays in the app's language, starting Monday
  const dayName = (d: number) => new Intl.DateTimeFormat(lang === 'de' ? 'de' : 'ar', { weekday: 'short' }).format(new Date(Date.UTC(2024, 0, 7 + d, 12)));
  const days = reg.days?.length ? reg.days : [1, 2, 3, 4, 5, 6];
  const toggleDay = (d: number) => {
    if (days.length === 1 && days[0] === d) return toast(tr('اختار يوم واحد عالأقل، أو طفّي التذكير'), 'error');
    save({ days: days.includes(d) ? days.filter((x) => x !== d) : [...days, d].sort() });
  };
  // the time saves by itself a moment after it was picked (phones do not always leave the field)
  const saveTime = (v: string, now = false) => {
    clearTimeout(timeTimer.current);
    if (!/^\d{2}:\d{2}$/.test(v) || v === (savedTime.current ?? reg.reminderAt)) return;
    timeTimer.current = setTimeout(() => {
      savedTime.current = v;
      save({ reminderAt: v }, tr('انحفظ وقت التذكير'));
    }, now ? 0 : 900);
  };
  return (
    <div className="space-y-4">
      <Card className="space-y-3 p-4">
        <Toggle label={tr('عندي كاسة بالمحل')} checked={on} onChange={(v) => !busy && set(v)} />
        <p className="text-sm leading-relaxed text-gray-600">{tr('للمحلات اللي فيها كاسة (سوبرماركت، مطعم، محل): بتسجّل مبيعات كل يوم وبترفع ملفات الكاسة، وكلو بيطلع مرتب بملف المحاسب.')}</p>
      </Card>
      {on && (
        <Card className="space-y-3 p-4">
          <Toggle label={tr('ذكّرني كل يوم بإقفال الكاسة')} checked={reg.reminder !== false} onChange={(v) => !busy && save({ reminder: v })} />
          {reg.reminder !== false && (
            <>
              <Field label={tr('الساعة')} hint={tr('التلفون بيرن بهالوقت، وإذا سجّلت الإقفال قبلها ما بيرن')}>
                <input type="time" className="field w-36" dir="ltr" defaultValue={reg.reminderAt || '20:00'}
                  onChange={(e) => saveTime(e.target.value)} onBlur={(e) => saveTime(e.target.value, true)} />
              </Field>
              <Field label={tr('أيام الشغل')} group>
                <div className="flex flex-wrap gap-1.5">
                  {[1, 2, 3, 4, 5, 6, 0].map((d) => (
                    <button key={d} type="button" onClick={() => !busy && toggleDay(d)} aria-pressed={days.includes(d)}
                      className={cx('h-10 min-w-12 rounded-xl px-2.5 text-sm font-semibold transition', days.includes(d) ? 'bg-brand-600 text-white' : 'bg-gray-100 text-gray-600')}>
                      {dayName(d)}
                    </button>
                  ))}
                </div>
              </Field>
            </>
          )}
        </Card>
      )}
      <Card className="space-y-3 p-4 text-sm leading-relaxed text-gray-700">
        <div className="text-[15px] font-bold text-gray-900">{tr('شو بيصير لما تشغّلها؟')}</div>
        <p>• {tr('بزر + في «إقفال الكاسة»: كل يوم بآخر الدوام بتصوّر تقرير الكاسة (Z-Bon) والبرنامج بيقرا الأرقام، أو بتكتب الكاش والبطاقة بإيدك.')}</p>
        <p>• {tr('إذا بتبيع بنسب ضريبة مختلفة (متل الأكل وغيرو) بتقسم المبيعات حسب النسبة.')}</p>
        <p>• {tr('آخر الشهر بترفع أي ملف بتطلّعو الكاسة للمحاسب (تقرير الشهر، DATEV، DSFinV-K، Excel، ZIP).')}</p>
        <p>• {tr('كل هالشي بيروح بمجلد «07_Kasse» بملف المحاسب، والمبيعات بتنحسب بالدخل والضريبة.')}</p>
        <p className="flex items-start gap-1.5 rounded-xl bg-amber-50 p-3 text-xs text-amber-900"><ShieldCheck className="mt-0.5 size-4 shrink-0" /> {tr('البرنامج ما بيصير كاسة وما بيحتاج أي شهادة: الكاسة نفسها بتضل هي اللي بتسجّل كل بيعة وبتحفظها حسب القانون.')}</p>
      </Card>
    </div>
  );
}

// ───────────── E-mail ─────────────
const TEMPLATE_KINDS = [
  { key: 'invoice', label: tr('الفاتورة') },
  { key: 'quote', label: tr('عرض السعر') },
  { key: 'storno', label: tr('فاتورة الإلغاء') },
] as const;

/** The providers to pick from (GET /mail/providers); 'other' = anything else, found from the address. */
interface MailProvider { id: string; name: string; login: 'normal' | 'app' | 'enable' | 'mailpw' | 'oauth'; help: string; domains: string[]; imapHost: string; imapPort: number; smtpHost: string; smtpPort: number }

/** The providers with a tile (same order as the server's list); every other address is 'other'. */
const PICKABLE_IDS = ['gmail', 'hostinger', 'microsoft', 'icloud', 'yahoo', 'gmx', 'webde', 'tonline', 'ionos', 'strato'];

/** What to do at each provider, step by step (the button under the steps opens the page). */
function mailSteps(id: string): string[] {
  switch (id) {
    case 'gmail': return [
      tr('فعّل «التحقق بخطوتين» بحساب Google، إذا مو مفعّل.'),
      tr('افتح صفحة «كلمات سر التطبيقات» من الزر تحت، واعمل وحدة جديدة، سمّيها مثلاً NIVO.'),
      tr('Google بيعطيك 16 حرف: انسخهن وحطهن بخانة كلمة السر هون.'),
    ];
    case 'hostinger': return [
      tr('اكتب إيميلك كامل، مثلاً info@firma.de.'),
      tr('كلمة السر هي نفسها اللي بتفوت فيها على بريد Hostinger (mail.hostinger.com).'),
      tr('نسيتها؟ غيّرها من hPanel ← Emails ← الإيميل ← تغيير كلمة السر.'),
    ];
    case 'icloud': return [
      tr('افتح حساب Apple من الزر تحت ← «تسجيل الدخول والأمان» ← «كلمات السر الخاصة بالتطبيقات».'),
      tr('اعمل كلمة سر جديدة، سمّيها NIVO، وانسخها لهون.'),
    ];
    case 'yahoo': return [
      tr('افتح «أمان الحساب» عند Yahoo من الزر تحت ← «إنشاء كلمة سر للتطبيق».'),
      tr('انسخ كلمة السر وحطها هون.'),
    ];
    case 'gmx': case 'webde': return [
      tr('فوت على {0} من الزر تحت ← الإعدادات ← «POP3/IMAP Abruf».', [id === 'gmx' ? 'GMX' : 'WEB.DE']),
      tr('حط صح على «POP3 und IMAP Zugriff erlauben» واحفظ.'),
      tr('بعدين استعمل كلمة السر العادية هون.'),
    ];
    case 'tonline': return [
      tr('افتح مركز الإيميل تبع T-Online من الزر تحت ← Einstellungen ← Passwörter.'),
      tr('اعمل «E-Mail-Passwort» (مش كلمة سر الدخول) وحطها هون.'),
    ];
    case 'ionos': case 'strato': return [tr('اكتب إيميلك كامل، وكلمة سر صندوق البريد (نفس اللي بتفوت فيها على البريد من المتصفح).')];
    case 'microsoft': return [tr('Microsoft ما عاد بيسمح بالربط بكلمة سر. الربط بحساب Microsoft جاي بتحديث قريب، ولحد ما يجي استعمل إيميل تاني.')];
    case 'microsoft-oauth': return [
      tr('اضغط «اربط مع Microsoft» تحت.'),
      tr('سجّل دخول بإيميلك عند مايكروسوفت ووافق.'),
      tr('بترجع لهون والإيميل مربوط. كلمة السر ما بتنكتب عنا أبداً.'),
    ];
    default: return [
      tr('اكتب الإيميل، والبرنامج بيدوّر على الإعدادات لحالو.'),
      tr('إذا ما لقاها: بتلاقي عناوين «IMAP» و«SMTP» عند مزوّد الإيميل، وبتحطها بإعدادات الخادم تحت.'),
    ];
  }
}

function EmailSettings() {
  const { toast, confirm } = useUi();
  const qc = useQueryClient();
  // coming back from Microsoft's sign-in (another tab, or the phone's browser): the page looks again by itself
  const info = useQuery<MailSettingsInfo>({ queryKey: ['mail-settings'], queryFn: () => api('/mail/settings'), refetchOnWindowFocus: true });
  const msReady = !!useMe().flags?.microsoftMail;
  const providers = useQuery<MailProvider[]>({ queryKey: ['mail-providers'], queryFn: () => api('/mail/providers'), staleTime: Infinity });
  const settings = useSettings();
  const [f, setF] = useState<{ user: string; password: string; imapHost: string; imapPort: string; smtpHost: string; smtpPort: string; fromName: string; signature: string } | null>(null);
  const [adv, setAdv] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  // The chosen provider ('other' = a company domain or anything else) and what the address says it is
  const [pick, setPick] = useState<string | null>(null);
  const [found, setFound] = useState<MailDetect | null>(null);
  const [detecting, setDetecting] = useState(false);
  const asked = useRef('');

  useEffect(() => {
    if (info.data && !f) {
      const d = info.data;
      setF({ user: d.user, password: '', imapHost: d.imapHost, imapPort: String(d.imapPort), smtpHost: d.smtpHost, smtpPort: String(d.smtpPort), fromName: d.fromName, signature: d.signature });
      // a mailbox that is not connected yet gets the servers of its provider right away (the sign-up address is prefilled)
      if (d.user) detect(d.user, !d.configured);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [info.data, f]);

  // Typing the address: ask which provider it is (once the address looks complete), then pick it and put its servers in
  useEffect(() => {
    const email = f?.user.trim().toLowerCase() || '';
    if (!f || !/^[^\s@]+@[^\s@]+\.[a-z]{2,}$/.test(email) || email === asked.current) return;
    const t = setTimeout(() => detect(email, true), 600);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [f?.user]);

  async function detect(email: string, apply: boolean) {
    asked.current = email;
    setDetecting(true);
    try {
      const r = await api<MailDetect>(`/mail/detect?email=${encodeURIComponent(email)}`);
      if (asked.current !== email) return;
      setFound(r);
      setPick(r.provider && PICKABLE_IDS.includes(r.provider.id) ? r.provider.id : 'other');
      if (apply) {
        setF((cur) => (cur ? { ...cur, imapHost: r.imapHost, imapPort: String(r.imapPort), smtpHost: r.smtpHost, smtpPort: String(r.smtpPort) } : cur));
        if (r.guessed) setAdv(true);
      }
    } catch {
      setFound(null);
    } finally {
      setDetecting(false);
    }
  }

  const list = providers.data || [];
  if (info.isLoading || !f) return <Loading />;
  if (info.error) return <ErrorBox error={info.error} />;
  const d = info.data!;
  const chosen = list.find((x) => x.id === pick) || null;
  // the provider the address belongs to wins (a company domain hosted at Google says "app password" too)
  const p = found?.provider && (!chosen || found.provider.id === chosen.id) ? found.provider : chosen ? { id: chosen.id, name: chosen.name, login: chosen.login, help: chosen.help, viaMx: false } : found?.provider || null;
  // Microsoft mailboxes: sign in at Microsoft (when the operator set that up), never a password
  const viaMs = p?.login === 'oauth' && msReady;
  const blocked = p?.login === 'oauth' && !msReady;
  const appPw = p?.login === 'app';
  const msConnected = d.configured && d.oauth === 'microsoft';

  const choose = (id: string) => {
    setPick(id);
    setResult(null);
    const x = list.find((y) => y.id === id);
    if (x) {
      setF((cur) => (cur ? { ...cur, imapHost: x.imapHost, imapPort: String(x.imapPort), smtpHost: x.smtpHost, smtpPort: String(x.smtpPort) } : cur));
      setAdv(false);
    } else if (f.user.includes('@')) {
      detect(f.user.trim().toLowerCase(), true);
    }
  };

  const explain = (t: { ok: boolean; code?: string; total?: number; unseen?: number }) =>
    t.ok ? tr('مربوط ✓ — بالوارد {0} رسالة ({1} مو مقروءة)', [t.total ?? 0, t.unseen ?? 0])
      : t.code === 'auth' || t.code === 'smtpAuth'
        ? p?.login === 'app' ? tr('كلمة السر مرفوضة. {0} بيقبل «كلمة سر للتطبيقات» بس، مش كلمة السر العادية', [p.name])
          : p?.login === 'enable' ? tr('ما قدرنا ندخل. اتأكد إن IMAP مشغّل بإعدادات {0} وإن كلمة السر صح', [p.name])
            : tr('الإيميل أو كلمة السر غلط')
        : t.code === 'smtp' ? tr('الاستلام شغال بس الإرسال لا — تأكد من خادم SMTP')
          : tr('ما قدرت اتصل بخادم الإيميل. تأكد من العناوين وجرّب مرة تانية');

  const save = async (what: 'connect' | 'look') => {
    setBusy(what);
    if (what === 'connect') setResult(null);
    try {
      const r = await api<{ test?: { ok: boolean; code?: string; total?: number; unseen?: number } }>('/mail/settings', { method: 'PUT', body: { ...f, imapPort: Number(f.imapPort), smtpPort: Number(f.smtpPort) } });
      qc.invalidateQueries({ queryKey: ['mail-settings'] });
      qc.invalidateQueries({ queryKey: ['mail-unread'] });
      setF({ ...f, password: '' });
      if (what === 'look') toast(tr('انحفظ'));
      else if (r.test) setResult({ ok: r.test.ok, text: explain(r.test) });
    } catch (e: any) {
      toast(e.message, 'error');
    } finally {
      setBusy(null);
    }
  };
  const connectMs = async () => {
    setBusy('ms');
    try {
      const r = await api<{ url: string }>('/mail/oauth/microsoft/start', { body: { email: f.user } });
      window.location.href = r.url;
    } catch (e: any) {
      toast(e.message, 'error');
      setBusy(null);
    }
  };
  const testMs = async () => {
    setBusy('connect');
    setResult(null);
    try {
      const t = await api<{ ok: boolean; code?: string; total?: number; unseen?: number }>('/mail/test', { method: 'POST' });
      setResult({ ok: t.ok, text: t.ok ? explain(t) : t.code === 'reconnect' ? tr('انتهى الربط مع مايكروسوفت. اربطه من جديد.') : explain(t) });
    } catch (e: any) {
      toast(e.message, 'error');
    } finally {
      setBusy(null);
    }
  };
  const testSend = async () => {
    setBusy('send');
    try {
      await api('/mail/test-send', { method: 'POST' });
      toast(tr('انبعت إيميل تجربة لـ {0} — شوف الوارد', [d.user]));
    } catch (e: any) {
      toast(e.message, 'error');
    } finally {
      setBusy(null);
    }
  };
  const disconnect = async () => {
    if (!(await confirm({ title: tr('فصل الإيميل؟'), text: tr('البرنامج ما رح يقدر يقرا أو يبعت إيميلات لحتى تربطه مرة تانية. الإيميلات نفسها بتضل بالإيميل.'), confirm: tr('فصل'), danger: true }))) return;
    await api('/mail/settings', { method: 'PUT', body: { disconnect: true } });
    qc.invalidateQueries({ queryKey: ['mail-settings'] });
    qc.invalidateQueries({ queryKey: ['mail-unread'] });
    setF(null);
    setResult(null);
    setPick(null);
  };
  const stepsId = pick === 'other' && found?.provider ? found.provider.id : pick;
  const steps = pick ? mailSteps(stepsId === 'microsoft' && msReady ? 'microsoft-oauth' : stepsId || '') : [];

  return (
    <div className="space-y-4">
      <Card className="space-y-4 p-4">
        <div className="flex items-center gap-3">
          <span className={cx('flex size-11 items-center justify-center rounded-2xl', d.configured ? 'bg-emerald-50 text-emerald-600' : 'bg-gray-100 text-gray-500')}>{d.configured ? <PlugZap className="size-5.5" /> : <Mail className="size-5.5" />}</span>
          <div className="min-w-0 flex-1">
            <div className="font-bold">{d.configured ? tr('الإيميل مربوط') : tr('ربط إيميل الشركة')}</div>
            <div className="truncate text-sm text-gray-500" dir={d.user ? 'ltr' : 'auto'}>{d.configured ? d.user : tr('بتقرا وبتبعت إيميلاتك والفواتير من جوّا البرنامج')}</div>
          </div>
        </div>

        {/* 1. the provider */}
        <div>
          <div className="mb-2 text-sm font-bold text-gray-800"><span className="num me-1.5 inline-flex size-5 items-center justify-center rounded-full bg-brand-600 text-[11px] text-white">1</span>{tr('وين إيميلك؟')}</div>
          <div className="grid grid-cols-2 gap-2 min-[420px]:grid-cols-3">
            {list.map((x) => (
              <button key={x.id} type="button" onClick={() => choose(x.id)} aria-pressed={pick === x.id}
                className={cx('relative flex min-h-12 items-center gap-2 rounded-xl px-3 py-2 text-start text-sm font-semibold ring-1 transition',
                  pick === x.id ? 'bg-brand-50 text-brand-700 ring-2 ring-brand-600' : 'bg-white text-gray-800 ring-gray-200 hover:bg-gray-50',
                  x.login === 'oauth' && !msReady && 'text-gray-400')}>
                <span className={cx('flex size-7 shrink-0 items-center justify-center rounded-lg text-xs font-bold', pick === x.id ? 'bg-brand-600 text-white' : 'bg-gray-100 text-gray-600')}>{x.name.slice(0, 1)}</span>
                <span className="min-w-0 leading-tight">{x.id === 'microsoft' ? 'Outlook / Hotmail' : x.name}{x.login === 'oauth' && !msReady && <span className="block text-[11px] font-medium">{tr('قريباً')}</span>}</span>
              </button>
            ))}
            <button type="button" onClick={() => choose('other')} aria-pressed={pick === 'other'}
              className={cx('flex min-h-12 items-center gap-2 rounded-xl px-3 py-2 text-start text-sm font-semibold ring-1 transition', pick === 'other' ? 'bg-brand-50 text-brand-700 ring-2 ring-brand-600' : 'bg-white text-gray-800 ring-gray-200 hover:bg-gray-50')}>
              <span className={cx('flex size-7 shrink-0 items-center justify-center rounded-lg', pick === 'other' ? 'bg-brand-600 text-white' : 'bg-gray-100 text-gray-600')}><Globe className="size-4" /></span>
              <span className="min-w-0 leading-tight">{tr('دومين شركتي / غيرهن')}</span>
            </button>
          </div>
        </div>

        {/* 2. what to do there */}
        {pick && (
          <div className={cx('rounded-2xl p-3.5 text-sm', blocked ? 'bg-amber-50 text-amber-900' : 'bg-sky-50 text-sky-900')}>
            <div className="mb-1.5 font-bold"><span className="num me-1.5 inline-flex size-5 items-center justify-center rounded-full bg-brand-600 text-[11px] text-white">2</span>
              {blocked ? tr('ما بيزبط هلق') : p ? tr('شو بتعمل عند {0}', [p.name]) : tr('شو بتعمل')}</div>
            {detecting ? <div className="flex items-center gap-2"><Loader2 className="size-4 animate-spin" /> {tr('عم نشوف مين مزوّد الإيميل…')}</div> : (
              <ol className="list-inside list-decimal space-y-1 leading-relaxed">{steps.map((st) => <li key={st}>{st}</li>)}</ol>
            )}
            {p?.viaMx && p.login === 'app' && <p className="mt-1.5 text-xs">{tr('إيميل الشركة عند Google Workspace: المسؤول عن الحساب لازم يسمح بكلمات سر التطبيقات.')}</p>}
            {p?.help && !blocked && !detecting && (
              <a href={p.help} target="_blank" rel="noreferrer" className="mt-2.5 inline-flex items-center gap-1.5 rounded-xl bg-white px-3 py-2 text-sm font-semibold text-brand-700 shadow-sm ring-1 ring-sky-100">
                <ExternalLink className="size-4" /> {appPw ? tr('افتح صفحة كلمات السر عند {0}', [p.name]) : tr('افتح {0}', [p.name])}
              </a>
            )}
          </div>
        )}

        {/* 3 (Microsoft). sign in there, or what a connected Microsoft mailbox offers */}
        {pick && viaMs && (
          <div className="space-y-3.5">
            {msConnected ? (
              <div className="flex items-center gap-2 rounded-xl bg-emerald-50 p-3 text-sm font-semibold text-emerald-800"><Check className="size-4 shrink-0" /> {tr('مربوط عن طريق مايكروسوفت')} <span dir="ltr" className="font-normal">{d.user}</span></div>
            ) : (
              <Field label={tr('عنوان الإيميل')}><input className="field" dir="ltr" type="email" autoComplete="username" placeholder="name@outlook.com" value={f.user} onChange={(e) => setF({ ...f, user: e.target.value })} /></Field>
            )}
            {result && (
              <div className={cx('flex items-start gap-2 rounded-xl p-3 text-sm', result.ok ? 'bg-emerald-50 text-emerald-800' : 'bg-red-50 text-red-700')}>
                {result.ok ? <Check className="mt-0.5 size-4 shrink-0" /> : <AlertTriangle className="mt-0.5 size-4 shrink-0" />} {result.text}
              </div>
            )}
            <div className="flex flex-wrap gap-2">
              <Button loading={busy === 'ms'} onClick={connectMs} variant={msConnected ? 'secondary' : 'primary'} icon={<PlugZap className="size-5" />}>{msConnected ? tr('اربط من جديد') : tr('اربط مع Microsoft')}</Button>
              {msConnected && <Button variant="secondary" loading={busy === 'connect'} onClick={testMs} icon={<Check className="size-4.5" />}>{tr('جرّب الاتصال')}</Button>}
              {msConnected && <Button variant="secondary" loading={busy === 'send'} onClick={testSend} icon={<Send className="size-4.5" />}>{tr('ابعت إيميل تجربة')}</Button>}
              {msConnected && <Button variant="ghost" className="text-red-600" onClick={disconnect} icon={<Unplug className="size-4.5" />}>{tr('فصل')}</Button>}
            </div>
            <p className="text-xs text-gray-500">{tr('كلمة سر مايكروسوفت ما بتوصل للبرنامج. فيك تسحب الإذن بأي وقت من حسابك عند مايكروسوفت.')}</p>
          </div>
        )}

        {/* 3. address and password */}
        {pick && !blocked && !viaMs && (
          <div className="space-y-3.5">
            <div className="text-sm font-bold text-gray-800"><span className="num me-1.5 inline-flex size-5 items-center justify-center rounded-full bg-brand-600 text-[11px] text-white">3</span>{tr('الإيميل وكلمة السر')}</div>
            <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
              <Field label={tr('عنوان الإيميل')}><input className="field" dir="ltr" type="email" autoComplete="username" placeholder={pick === 'gmail' ? 'name@gmail.com' : 'info@firma.de'} value={f.user} onChange={(e) => setF({ ...f, user: e.target.value })} /></Field>
              <Field label={appPw ? tr('كلمة سر التطبيقات') : tr('كلمة السر')} hint={d.hasPassword ? tr('محفوظة — اتركها فاضية إذا ما بدك تغيرها') : appPw ? tr('مش كلمة سر حسابك العادية') : undefined}>
                <PasswordInput autoComplete="new-password" value={f.password} onChange={(e) => setF({ ...f, password: e.target.value.replace(appPw ? /\s+/g : /^$/, '') })} placeholder={d.hasPassword ? '••••••••' : appPw ? 'abcd efgh ijkl mnop' : ''} />
              </Field>
            </div>
            {adv ? (
              <div className="grid grid-cols-2 gap-3 rounded-2xl bg-gray-50 p-3">
                <Field label="IMAP"><input className="field" dir="ltr" value={f.imapHost} onChange={(e) => setF({ ...f, imapHost: e.target.value })} /></Field>
                <Field label={tr('المنفذ')}><input className="field num" dir="ltr" inputMode="numeric" value={f.imapPort} onChange={(e) => setF({ ...f, imapPort: e.target.value })} /></Field>
                <Field label="SMTP"><input className="field" dir="ltr" value={f.smtpHost} onChange={(e) => setF({ ...f, smtpHost: e.target.value })} /></Field>
                <Field label={tr('المنفذ')}><input className="field num" dir="ltr" inputMode="numeric" value={f.smtpPort} onChange={(e) => setF({ ...f, smtpPort: e.target.value })} /></Field>
              </div>
            ) : (
              <button type="button" onClick={() => setAdv(true)} className="text-sm font-semibold text-brand-600">{p ? tr('إعدادات الخادم ({0} جاهزة)', [p.name]) : tr('إعدادات الخادم')}</button>
            )}
            {result && (
              <div className={cx('flex items-start gap-2 rounded-xl p-3 text-sm', result.ok ? 'bg-emerald-50 text-emerald-800' : 'bg-red-50 text-red-700')}>
                {result.ok ? <Check className="mt-0.5 size-4 shrink-0" /> : <AlertTriangle className="mt-0.5 size-4 shrink-0" />} {result.text}
              </div>
            )}
            <div className="flex flex-wrap gap-2">
              <Button loading={busy === 'connect'} disabled={detecting || !f.user.includes('@') || (!f.password && !d.hasPassword)} onClick={() => save('connect')} icon={<PlugZap className="size-5" />}>{d.configured ? tr('حفظ وتجربة الاتصال') : tr('ربط وتجربة')}</Button>
              {d.configured && <Button variant="secondary" loading={busy === 'send'} onClick={testSend} icon={<Send className="size-4.5" />}>{tr('ابعت إيميل تجربة')}</Button>}
              {d.configured && <Button variant="ghost" className="text-red-600" onClick={disconnect} icon={<Unplug className="size-4.5" />}>{tr('فصل')}</Button>}
            </div>
            <p className="text-xs text-gray-500">{tr('كلمة السر بتنحفظ مشفّرة، وما حدا بيشوفها.')}</p>
          </div>
        )}
      </Card>

      {/* how the mails look: sender name and signature */}
      {d.configured && (
        <Card className="space-y-3.5 p-4">
          <div className="text-[15px] font-bold">{tr('شكل الإيميل')}</div>
          <Field label={tr('اسم المرسل')} hint={tr('هالاسم بيشوفو العميل')}><input className="field" dir="auto" value={f.fromName} onChange={(e) => setF({ ...f, fromName: e.target.value })} placeholder={settings.data?.company?.name || 'Firma GmbH'} /></Field>
          <Field label={tr('التوقيع تحت كل إيميل')} hint={tr('مثلاً: الاسم، الهاتف، الموقع')}>
            <textarea className="field" dir="auto" rows={4} value={f.signature} onChange={(e) => setF({ ...f, signature: e.target.value })} placeholder={`${settings.data?.company?.name || 'Firma GmbH'}\nTel. +49 …\nwww.firma.de`} />
          </Field>
          <Button loading={busy === 'look'} onClick={() => save('look')} icon={<Check className="size-5" />}>{tr('حفظ')}</Button>
        </Card>
      )}
      {settings.data && <EmailTemplates s={settings.data} />}
    </div>
  );
}

function EmailTemplates({ s }: { s: Settings }) {
  const qc = useQueryClient();
  const { toast } = useUi();
  const [langT, setLangT] = useState<string>(s.invoice.defaultLanguage || 'de');
  const [kind, setKind] = useState<(typeof TEMPLATE_KINDS)[number]['key']>('invoice');
  const [vals, setVals] = useState<Record<string, string>>(s.email);
  const [busy, setBusy] = useState(false);
  const sk = `${kind}Subject${cap(langT)}`;
  const bk = `${kind}Body${cap(langT)}`;
  const save = async () => {
    setBusy(true);
    try {
      const saved = await api<Settings>('/settings', { method: 'PUT', body: { email: vals } });
      setVals(saved.email);
      qc.invalidateQueries({ queryKey: ['settings'] });
      toast(tr('انحفظ نص الإيميل'));
    } catch (e: any) {
      toast(e.message, 'error');
    } finally {
      setBusy(false);
    }
  };
  const reset = () => setVals({ ...vals, [sk]: '', [bk]: '' });
  const PH = ['{greeting}', '{number}', '{date}', '{total}', kind === 'quote' ? '{valid}' : '{due}', '{client}', '{company}', '{sender}', ...(kind === 'storno' ? ['{related}'] : [])];
  return (
    <Card className="space-y-3.5 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <div className="text-[15px] font-bold">{tr('نص الإيميل اللي بينبعت مع الفاتورة')}</div>
          <p className="text-xs text-gray-500">{tr('بيطلع جاهز وقت الإرسال، وفيك تعدّلو كمان قبل ما تبعت')}</p>
        </div>
        <select className="field w-auto max-w-full" aria-label={tr('اللغة')} value={langT} onChange={(e) => setLangT(e.target.value)}>
          {sortedLangs().map((l) => <option key={l} value={l}>{langName(l)}</option>)}
        </select>
      </div>
      <Segmented size="sm" value={kind} onChange={setKind} options={TEMPLATE_KINDS.map((k) => ({ value: k.key, label: k.label }))} />
      <Field label={tr('الموضوع')}><input className="field" dir="ltr" value={vals[sk] ?? ''} onChange={(e) => setVals({ ...vals, [sk]: e.target.value })} /></Field>
      <Field label={tr('النص')}><textarea className="field min-h-[12rem]" dir="ltr" rows={9} value={vals[bk] ?? ''} onChange={(e) => setVals({ ...vals, [bk]: e.target.value })} /></Field>
      <div className="flex flex-wrap gap-1.5">
        {PH.map((p) => (
          <button key={p} type="button" onClick={() => setVals({ ...vals, [bk]: `${vals[bk] ?? ''}${p}` })} className="num rounded-lg bg-gray-100 px-2 py-1 text-xs font-semibold text-gray-700 hover:bg-gray-200">{p}</button>
        ))}
      </div>
      <p className="text-xs leading-relaxed text-gray-500">{tr('{greeting} = التحية حسب اسم الشخص · {number} = رقم الفاتورة · {total} = المبلغ · {due} = تاريخ الاستحقاق · {sender} = اسم المرسل')}</p>
      <div className="flex flex-wrap gap-2">
        <Button loading={busy} onClick={save} icon={<Check className="size-5" />}>{tr('حفظ')}</Button>
        <Button variant="ghost" onClick={reset} icon={<Undo2 className="size-4.5" />}>{tr('النص الافتراضي')}</Button>
      </div>
    </Card>
  );
}

// ───────────── Subscriptions ─────────────
function Subscriptions() {
  const q = useQuery<Subscription[]>({ queryKey: ['subscriptions'], queryFn: () => api('/subscriptions') });
  const [edit, setEdit] = useState<Subscription | 'new' | null>(null);
  if (q.isLoading) return <Loading />;
  const list = q.data || [];
  const monthly = list.filter((s) => s.active && s.interval === 'monthly').reduce((a, s) => a + s.amount_cents, 0);
  return (
    <div>
      <p className="mb-4 text-[15px] leading-relaxed text-gray-600">{tr('عرّف كل شي بيندفع بشكل دوري. كل شهر بيظهرلك بقائمة الشهر، وبتعرف فوراً شو الإيصالات الناقصة.')}</p>
      <Button block className="mb-4" icon={<Plus className="size-5" />} onClick={() => setEdit('new')}>{tr('اشتراك جديد')}</Button>
      {list.length === 0 ? (
        <Card><Empty icon={<Repeat className="size-6" />} title={tr('ما في اشتراكات لسا')} text={tr('مثلاً: Google Workspace، Adobe، كلاود، إيجار المكتب، الهاتف')} /></Card>
      ) : (
        <>
          <Card className="divide-y divide-gray-100">
            {list.map((s) => (
              <button key={s.id} type="button" onClick={() => setEdit(s)} className="flex w-full items-center gap-3 p-4 text-start transition hover:bg-gray-50">
                <div className={cx('flex size-10 shrink-0 items-center justify-center rounded-xl', s.active ? 'bg-violet-50 text-violet-600' : 'bg-gray-100 text-gray-400')}><Repeat className="size-5" /></div>
                <div className="min-w-0 flex-1">
                  <div className="truncate font-semibold text-gray-900">{s.name}</div>
                  <div className="text-xs text-gray-500">{s.interval === 'monthly' ? tr('شهري') : s.interval === 'quarterly' ? tr('كل ٣ شهور') : tr('سنوي')} · {methodLabel(s.payment_method)} {tr('· من')} {ymLabel(s.start_ym)}</div>
                </div>
                <div className="flex flex-col items-end gap-1"><Money cents={s.amount_cents} className="font-bold" />{!s.active && <Badge>{tr('متوقف')}</Badge>}</div>
              </button>
            ))}
          </Card>
          <p className="mt-3 text-center text-sm text-gray-500">{tr('المصاريف الشهرية الثابتة:')} <Money cents={monthly} className="font-bold text-gray-800" /></p>
        </>
      )}
      <SubForm open={!!edit} sub={edit === 'new' ? null : edit} onClose={() => setEdit(null)} />
    </div>
  );
}

function SubForm({ open, sub, onClose }: { open: boolean; sub: Subscription | null; onClose: () => void }) {
  const qc = useQueryClient();
  const { toast, confirm } = useUi();
  const [f, setF] = useState({ name: '', vendor: '', amount: '', payment_method: 'card', folder: 'subscription', interval: 'monthly', start_ym: currentYm(), end_ym: '', active: true });
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!open) return;
    setF(sub ? { name: sub.name, vendor: sub.vendor, amount: centsToInput(sub.amount_cents), payment_method: sub.payment_method, folder: sub.folder, interval: sub.interval, start_ym: sub.start_ym, end_ym: sub.end_ym || '', active: !!sub.active }
      : { name: '', vendor: '', amount: '', payment_method: 'card', folder: 'subscription', interval: 'monthly', start_ym: currentYm(), end_ym: '', active: true });
  }, [open, sub]);
  const save = async () => {
    if (!f.name.trim()) return toast(tr('اكتب اسم الاشتراك'), 'error');
    setBusy(true);
    try {
      const body = { ...f, amount: parseAmount(f.amount) ?? 0, end_ym: f.end_ym || null };
      if (sub) await api(`/subscriptions/${sub.id}`, { method: 'PUT', body });
      else await api('/subscriptions', { body });
      qc.invalidateQueries({ queryKey: ['subscriptions'] });
      qc.invalidateQueries({ queryKey: ['month'] });
      toast(tr('انحفظ الاشتراك'));
      onClose();
    } catch (e: any) {
      toast(e.message, 'error');
    } finally {
      setBusy(false);
    }
  };
  const remove = async () => {
    if (!sub || !(await confirm({ title: tr('حذف الاشتراك؟'), text: tr('الإيصالات المرفوعة بتضل محفوظة.'), confirm: tr('حذف'), danger: true }))) return;
    await api(`/subscriptions/${sub.id}`, { method: 'DELETE' });
    qc.invalidateQueries({ queryKey: ['subscriptions'] });
    qc.invalidateQueries({ queryKey: ['month'] });
    onClose();
  };
  return (
    <Sheet open={open} onClose={onClose} title={sub ? tr('تعديل الاشتراك') : tr('اشتراك جديد')}
      footer={<div className="flex gap-2">{sub && <Button variant="secondary" className="text-red-600" onClick={remove} icon={<Trash2 className="size-4.5" />}>{tr('حذف')}</Button>}<Button block loading={busy} onClick={save}>{tr('حفظ')}</Button></div>}>
      <div className="space-y-3.5 pt-1">
        <Field label={tr('الاسم')}><input className="field" dir="auto" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder={tr('مثلاً: Google Cloud')} /></Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label={tr('الشركة')}><input className="field" dir="auto" value={f.vendor} onChange={(e) => setF({ ...f, vendor: e.target.value })} placeholder="Google" /></Field>
          <Field label={`${tr('المبلغ التقريبي')} ${currencySymbol()}`}><input className="field num text-left" dir="ltr" inputMode="decimal" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} placeholder="30,00" /></Field>
        </div>
        <Field label={tr('كل قديش؟')} group>
          <Segmented size="sm" value={f.interval} onChange={(v) => setF({ ...f, interval: v })} options={[{ value: 'monthly', label: tr('شهري') }, { value: 'quarterly', label: tr('٣ شهور') }, { value: 'yearly', label: tr('سنوي') }]} />
        </Field>
        <Field label={tr('طريقة الدفع')} group><Chips value={f.payment_method} onChange={(v) => setF({ ...f, payment_method: v })} options={METHODS.map((m) => ({ value: m.key, label: m.label }))} /></Field>
        <Field label={tr('المجلد')} group>
          <Segmented size="sm" value={f.folder} onChange={(v) => setF({ ...f, folder: v })} options={[{ value: 'subscription', label: folderLabel('subscription').split(' ')[0] }, { value: 'other', label: tr('مصاريف تانية') }]} />
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label={tr('من شهر')}><input type="month" className="field" dir="ltr" value={f.start_ym} onChange={(e) => setF({ ...f, start_ym: e.target.value })} /></Field>
          <Field label={tr('لغاية (اختياري)')}><input type="month" className="field" dir="ltr" value={f.end_ym} onChange={(e) => setF({ ...f, end_ym: e.target.value })} /></Field>
        </div>
        {sub && <Toggle label={tr('فعّال')} checked={f.active} onChange={(v) => setF({ ...f, active: v })} />}
      </div>
    </Sheet>
  );
}

// ───────────── Account ─────────────
// One person per company for now (owner only). Team members with their own rights come later as a bigger plan;
// the server keeps the code for it (MAX_USERS_PER_COMPANY, default 1).
function Account() {
  const { toast } = useUi();
  const { owner } = useMe();
  const [pw, setPw] = useState({ current: '', password: '', password2: '' });
  const [busy, setBusy] = useState(false);

  const changePw = async () => {
    if (pw.password !== pw.password2) return toast(tr('كلمتين السر مو متطابقين'), 'error');
    setBusy(true);
    try {
      await api('/auth/password', { body: pw });
      setPw({ current: '', password: '', password2: '' });
      toast(tr('تغيرت كلمة السر'));
    } catch (e: any) {
      toast(e.message, 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      <Card className="space-y-3.5 p-4">
        <div className="text-[15px] font-bold">{tr('تغيير كلمة السر')}</div>
        <Field label={tr('كلمة السر الحالية')}><PasswordInput autoComplete="current-password" value={pw.current} onChange={(e) => setPw({ ...pw, current: e.target.value })} /></Field>
        <Field label={tr('كلمة السر الجديدة')} hint={tr('٨ أحرف على الأقل')}><PasswordInput autoComplete="new-password" value={pw.password} onChange={(e) => setPw({ ...pw, password: e.target.value })} /></Field>
        <Field label={tr('أعدها')}><PasswordInput autoComplete="new-password" value={pw.password2} onChange={(e) => setPw({ ...pw, password2: e.target.value })} /></Field>
        <Button loading={busy} onClick={changePw} disabled={!pw.current || !pw.password}>{tr('تغيير')}</Button>
      </Card>
      <TwoFactorCard />
      {owner && <DeleteAccountCard />}
    </div>
  );
}

// ───────────── Backup ─────────────
function Backup() {
  const [busy, setBusy] = useState(false);
  const { toast } = useUi();
  const dl = async () => {
    setBusy(true);
    try {
      await downloadFrom('/backup', 'NIVO_Sicherung.zip');
      toast(tr('تم تحميل النسخة الاحتياطية'));
    } catch (e: any) {
      toast(e.message, 'error');
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="space-y-4">
      <Card className="p-5">
        <div className="mb-3 flex size-12 items-center justify-center rounded-2xl bg-emerald-50 text-emerald-600"><ShieldCheck className="size-6" /></div>
        <div className="font-bold">{tr('بياناتك محمية')}</div>
        <ul className="mt-2 list-inside list-disc space-y-1 text-[15px] leading-relaxed text-gray-600">
          <li>{tr('كل شي محفوظ على الخادم، مو بالموبايل.')}</li>
          <li>{tr('الخادم بياخد نسخة احتياطية تلقائية كل يوم وبيحتفظ بآخر ١٤ يوم.')}</li>
          <li>{tr('الفواتير الصادرة محفوظة كملفات PDF ثابتة ما بتتغير.')}</li>
          <li>{tr('الإيصالات المحذوفة بتروح لسلة المحذوفات أول.')}</li>
        </ul>
      </Card>
      <Card className="p-5">
        <div className="font-bold">{tr('نسخة على جهازك')}</div>
        <p className="mt-1 text-[15px] text-gray-600">{tr('ملف مضغوط فيه كل شي: قاعدة البيانات، كل الإيصالات، كل الفواتير. حلو تنزّلها مرة بالشهر وتحطها بمكان آمن.')}</p>
        <Button className="mt-4" block loading={busy} onClick={dl} icon={<DatabaseBackup className="size-5" />}>{tr('تحميل نسخة كاملة')}</Button>
      </Card>
      <Restore />
    </div>
  );
}

type Inspect = { size: number; backup: { entries: number; invoices: number; drafts: number; clients: number; files: number; missingFiles: number; lastChange: string | null }; current: { entries: number; invoices: number; clients: number; fileRows: number } };

function Restore() {
  const { toast, confirm } = useUi();
  const [file, setFile] = useState<File | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const [id, setId] = useState<string | null>(null);
  const [check, setCheck] = useState<Inspect | null>(null);
  const [busy, setBusy] = useState(false);

  const pick = () => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.zip,application/zip';
    input.onchange = () => { setFile(input.files?.[0] || null); setCheck(null); setId(null); };
    input.click();
  };
  const upload = async () => {
    if (!file) return;
    setBusy(true);
    setCheck(null);
    try {
      const uid = crypto.randomUUID();
      const CHUNK = 8 * 1024 * 1024;
      const parts = Math.max(1, Math.ceil(file.size / CHUNK));
      for (let i = 0; i < parts; i++) {
        setProgress(Math.round((i / parts) * 100));
        const res = await fetch(`/api/backup/restore/upload?id=${uid}&part=${i}`, { method: 'POST', headers: { 'x-gt': '1', 'content-type': 'application/octet-stream' }, body: file.slice(i * CHUNK, (i + 1) * CHUNK), credentials: 'same-origin' });
        if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || tr('خطأ {0}', [res.status]));
      }
      setProgress(100);
      const r = await api<Inspect>('/backup/restore/inspect', { body: { id: uid } });
      setId(uid);
      setCheck(r);
    } catch (e: any) {
      toast(e.message, 'error');
    } finally {
      setBusy(false);
      setProgress(null);
    }
  };
  const apply = async () => {
    if (!id || !check) return;
    const ok = await confirm({
      title: tr('استرجاع هالنسخة؟'),
      text: tr('البيانات الحالية رح تتبدّل بالنسخة ({0} إيصال، {1} فاتورة). قبل ما نبدّل، البرنامج بياخد نسخة أمان من الوضع الحالي. اكتب «استرجاع» للتأكيد.', [check.backup.entries, check.backup.invoices]),
      input: { label: tr('اكتب: استرجاع'), placeholder: tr('استرجاع'), required: true },
      confirm: tr('استرجاع'), danger: true,
    });
    if (!ok) return;
    if (ok.trim() !== tr('استرجاع') && ok.trim() !== 'استرجاع') return toast(tr('ما انكتبت الكلمة صح'), 'error');
    setBusy(true);
    try {
      await api('/backup/restore/apply', { body: { id, confirm: 'restore' } });
      toast(tr('رجعت البيانات من النسخة ✓'));
      setTimeout(() => window.location.assign('/month'), 900);
    } catch (e: any) {
      toast(e.message, 'error');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card className="p-5">
      <div className="flex items-center gap-2 font-bold"><RotateCcw className="size-5 text-amber-600" /> {tr('استرجاع من نسخة')}</div>
      <p className="mt-1 text-[15px] text-gray-600">{tr('إذا صار شي، اختار ملف النسخة الاحتياطية (ZIP) اللي نزّلتو من هون، والبرنامج بيرجّع كل البيانات والإيصالات منه.')}</p>
      <div className="mt-4 flex flex-wrap items-center gap-2">
        <Button variant="secondary" onClick={pick} icon={<FileArchive className="size-5" />}>{file ? tr('ملف تاني') : tr('اختار الملف')}</Button>
        {file && <span className="min-w-0 truncate text-sm text-gray-600" dir="ltr">{file.name} · {(file.size / 1024 / 1024).toFixed(1)} MB</span>}
      </div>
      {file && !check && (
        <Button className="mt-3" block loading={busy} onClick={upload} icon={<Upload className="size-5" />}>{progress !== null ? tr('عم يرفع… {0}%', [progress]) : tr('ارفع وافحص الملف')}</Button>
      )}
      {check && (
        <div className="mt-4 space-y-3">
          <div className="grid grid-cols-2 gap-2 text-sm">
            <div className="rounded-xl bg-amber-50 p-3">
              <div className="font-bold text-amber-900">{tr('بالنسخة')}</div>
              <div className="mt-1 space-y-0.5 text-amber-900/90">
                <div>{tr('{0} إيصال', [check.backup.entries])}</div>
                <div>{tr('{0} فاتورة صادرة', [check.backup.invoices])}</div>
                <div>{tr('{0} عميل', [check.backup.clients])}</div>
                <div>{tr('{0} ملف', [check.backup.files])}</div>
                {check.backup.lastChange && <div className="text-xs">{tr('آخر تعديل: {0}', [fmtDate(check.backup.lastChange.slice(0, 10))])}</div>}
              </div>
            </div>
            <div className="rounded-xl bg-gray-50 p-3">
              <div className="font-bold text-gray-800">{tr('هلق بالبرنامج')}</div>
              <div className="mt-1 space-y-0.5 text-gray-700">
                <div>{tr('{0} إيصال', [check.current.entries])}</div>
                <div>{tr('{0} فاتورة صادرة', [check.current.invoices])}</div>
                <div>{tr('{0} عميل', [check.current.clients])}</div>
                <div>{tr('{0} ملف', [check.current.fileRows])}</div>
              </div>
            </div>
          </div>
          {check.backup.missingFiles > 0 && <p className="flex items-start gap-1.5 text-xs text-amber-700"><AlertTriangle className="mt-0.5 size-3.5 shrink-0" />{tr('{0} ملف ناقص بالنسخة', [check.backup.missingFiles])}</p>}
          <Button variant="danger" block loading={busy} onClick={apply} icon={busy ? <Loader2 className="size-5 animate-spin" /> : <RotateCcw className="size-5" />}>{tr('استرجع هالنسخة')}</Button>
        </div>
      )}
    </Card>
  );
}

// ───────────── Trash ─────────────
function Trash() {
  const q = useQuery<Entry[]>({ queryKey: ['trash'], queryFn: () => api('/trash') });
  const qc = useQueryClient();
  const { toast, confirm } = useUi();
  if (q.isLoading) return <Loading />;
  const restore = async (e: Entry) => {
    await api(`/entries/${e.id}/restore`, { method: 'POST' });
    qc.invalidateQueries({ queryKey: ['trash'] });
    qc.invalidateQueries({ queryKey: ['month'] });
    toast(tr('رجع الإيصال لمكانو'));
  };
  const purge = async (e: Entry) => {
    if (!(await confirm({ title: tr('حذف نهائي؟'), text: tr('ما في رجعة بعدها.'), confirm: tr('حذف نهائي'), danger: true }))) return;
    await api(`/entries/${e.id}/permanent`, { method: 'DELETE' });
    qc.invalidateQueries({ queryKey: ['trash'] });
  };
  const list = q.data || [];
  return list.length === 0 ? (
    <Card><Empty icon={<Trash2 className="size-6" />} title={tr('السلة فاضية')} /></Card>
  ) : (
    <Card className="divide-y divide-gray-100">
      {list.map((e) => (
        <div key={e.id} className="flex items-center gap-2 pe-3">
          <div className="pointer-events-none min-w-0 flex-1 opacity-70"><EntryRow entry={e} /></div>
          <IconButton label={tr('ترجيع')} onClick={() => restore(e)} className="text-emerald-600"><RotateCcw className="size-5" /></IconButton>
          <IconButton label={tr('حذف نهائي')} onClick={() => purge(e)} className="text-red-500"><Trash2 className="size-5" /></IconButton>
        </div>
      ))}
    </Card>
  );
}

// ───────────── Audit log ─────────────
const ACTIONS: Record<string, string> = {
  create: tr('إنشاء|audit'), update: tr('تعديل|audit'), delete: tr('حذف|audit'), issue: tr('إصدار|audit'), paid: tr('تم الدفع|audit'), unpaid: tr('إلغاء الدفع|audit'), cancel: tr('إلغاء فاتورة|audit'), correct: tr('تصحيح|audit'),
  convert: tr('تحويل لفاتورة|audit'), duplicate: tr('نسخ|audit'), trash: tr('نقل للسلة|audit'), restore: tr('ترجيع|audit'), delete_permanent: tr('حذف نهائي|audit'), export: tr('تصدير شهر|audit'), add_files: tr('إضافة ملفات|audit'),
  delete_file: tr('حذف ملف|audit'), logo: tr('رفع لوغو|audit'), logo_delete: tr('حذف لوغو|audit'), counter: tr('تغيير الترقيم|audit'), month_done: tr('إكمال شهر|audit'), month_reopen: tr('فتح شهر|audit'),
  backup_download: tr('تحميل نسخة|audit'), password_change: tr('تغيير كلمة السر|audit'), setup: tr('إنشاء الحساب|audit'), archive: tr('أرشفة|audit'), quote_status: tr('حالة العرض|audit'), decline: tr('رفض عرض|audit'),
  email: tr('إرسال بالإيميل|audit'), mail_send: tr('إرسال إيميل|audit'), mail_trash: tr('حذف إيميل|audit'), mail_settings: tr('ربط الإيميل|audit'), mail_disconnect: tr('فصل الإيميل|audit'), mail_test_send: tr('إيميل تجربة|audit'),
  backup_restore: tr('استرجاع نسخة|audit'), report_pdf: tr('تقرير PDF|audit'), month_note: tr('ملاحظة الشهر|audit'), documents_download: tr('تحميل مستندات الشهر|audit'),
};
const ENTITIES: Record<string, string> = { invoice: tr('فاتورة|audit'), quote: tr('عرض|audit'), storno: tr('إلغاء|audit'), entry: tr('إيصال|audit'), client: tr('عميل|audit'), subscription: tr('اشتراك|audit'), settings: tr('إعدادات|audit'), month: tr('شهر|audit'), user: tr('مستخدم|audit'), system: tr('نظام|audit'), mail: tr('إيميل|audit'), report: tr('تقرير|audit') };
function Audit() {
  const q = useQuery<any[]>({ queryKey: ['audit'], queryFn: () => api('/audit?limit=300') });
  if (q.isLoading) return <Loading />;
  return (
    <Card className="divide-y divide-gray-100">
      {(q.data || []).map((a) => (
        <div key={a.id} className="flex items-center gap-3 px-4 py-3 text-sm">
          <Pencil className="size-4 shrink-0 text-gray-300" />
          <div className="min-w-0 flex-1">
            <span className="font-semibold">{ACTIONS[a.action] || a.action}</span> <span className="text-gray-500">{ENTITIES[a.entity] || a.entity}{a.entity_id ? ` #${a.entity_id}` : ''}</span>
            {a.user_name && <span className="text-gray-400"> · {a.user_name}</span>}
          </div>
          <span className="num shrink-0 text-xs text-gray-400">{fmtDateTime(a.at)}</span>
        </div>
      ))}
    </Card>
  );
}
