// Settings → Team (the owner gives up to two employees access and chooses what each may see),
// Settings → Account → two-step login, Settings → For the accountant (DATEV).
import React, { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { UserPlus, Pencil, Trash2, ShieldCheck, ShieldOff, Crown, Eye, EyeOff, Smartphone, Copy, Check, Download, KeyRound, FileSpreadsheet, Lock, Briefcase, Send, Clock } from 'lucide-react';
import { api } from '../lib/api';
import type { Accountant, Permission, Settings, TeamInfo, TeamUser } from '../lib/types';
import { Button, Card, Field, Loading, ErrorBox, Sheet, Badge, Segmented, cx, useAsync, useUi } from '../components/ui';
import PasswordInput from '../components/PasswordInput';
import { AREAS, useMe } from '../lib/perm';
import { tr } from '../lib/i18n';
import { Link } from 'react-router-dom';
import { canPurchase } from '../lib/native';

// ───────────── Team ─────────────
export function Team() {
  const qc = useQueryClient();
  const q = useQuery<TeamInfo>({ queryKey: ['team'], queryFn: () => api('/auth/users') });
  const [edit, setEdit] = useState<TeamUser | 'new' | null>(null);
  if (q.isLoading) return <Loading />;
  if (q.error || !q.data) return <ErrorBox error={q.error} />;
  const { users, max } = q.data;
  const members = users.filter((u) => u.role !== 'owner');
  const free = Math.max(0, max - users.length);
  return (
    <div className="space-y-4">
      <Card className="p-4">
        <div className="flex items-start gap-3">
          <span className="icon-pop flex size-11 shrink-0 items-center justify-center rounded-2xl bg-brand-50 text-brand-600"><Lock className="size-5.5" /></span>
          <div className="min-w-0 flex-1 text-[15px] leading-relaxed text-gray-600">
            <div className="font-bold text-gray-900">{tr('إنت بتقرر مين بيشوف شو')}</div>
            {max > 1
              ? tr('فيك تفتح حساب لموظفَين، وتختار لكل واحد الأقسام اللي بيشوفها. اللي ما بتفتحه إلو ما بيظهر عنده أبداً — لا بالقائمة ولا بالأرقام.')
              : tr('باقة شركتك لمستخدم واحد. حسابات الموظفين بتيجي مع باقة أكبر.')}
            {max <= 1 && canPurchase() && <Link to="/billing" className="ms-1 font-semibold text-brand-600 hover:underline">{tr('شوف الباقات')}</Link>}
          </div>
        </div>
      </Card>

      <Card className="divide-y divide-gray-100">
        {users.map((u) => (
          <div key={u.id} className="group flex items-center gap-3 p-4">
            <span className={cx('icon-pop flex size-11 shrink-0 items-center justify-center rounded-2xl text-[15px] font-bold', u.role === 'owner' ? 'bg-amber-50 text-amber-600' : 'bg-sky-50 text-sky-700')}>
              {u.role === 'owner' ? <Crown className="size-5.5" /> : (u.name.trim()[0] || '?').toUpperCase()}
            </span>
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2 font-bold text-gray-900">
                <span className="truncate">{u.name}</span>
                {u.role === 'owner' ? <Badge tone="amber">{tr('صاحب الحساب')}</Badge> : <Badge tone="blue">{tr('موظف')}</Badge>}
                {u.twoFactor && <Badge tone="green"><ShieldCheck className="me-1 inline size-3.5" />{tr('خطوتين')}</Badge>}
              </div>
              <div className="truncate text-sm text-gray-500" dir="ltr">{u.email}</div>
              <div className="mt-1 text-xs text-gray-500">
                {u.role === 'owner' ? tr('بيشوف كل شي') : u.permissions.length
                  ? AREAS.filter((a) => u.permissions.includes(a.key)).map((a) => a.label).join(' · ')
                  : tr('ما إلو أي قسم لسا')}
              </div>
            </div>
            {u.role !== 'owner' && (
              <Button size="sm" variant="soft" icon={<Pencil className="size-4" />} onClick={() => setEdit(u)}>{tr('تعديل')}</Button>
            )}
          </div>
        ))}
      </Card>

      {free > 0 ? (
        <Button block size="lg" icon={<UserPlus className="size-5" />} onClick={() => setEdit('new')}>{tr('ضيف موظف')}</Button>
      ) : (
        <p className="text-center text-sm text-gray-500">{tr('وصلت للحد: صاحب الحساب و {0} موظفين.', [members.length])}</p>
      )}

      <Accountants list={q.data.accountants || []} max={q.data.maxAccountants || 2} />

      <MemberSheet key={edit === 'new' ? 'new' : edit?.id ?? 'none'} open={!!edit} member={edit === 'new' ? null : edit} info={q.data}
        onClose={() => setEdit(null)} onSaved={() => { setEdit(null); qc.invalidateQueries({ queryKey: ['team'] }); }} />
    </div>
  );
}

/** The company's accountant: invited by e-mail, free, sees the books and downloads them, changes nothing. */
function Accountants({ list, max }: { list: Accountant[]; max: number }) {
  const qc = useQueryClient();
  const { confirm, toast } = useUi();
  const { run, busy } = useAsync();
  const [open, setOpen] = useState(false);
  const [f, setF] = useState({ name: '', email: '' });
  const invite = () => run(async () => {
    const r = await api<{ sent: boolean }>('/auth/accountants', { body: f });
    qc.invalidateQueries({ queryKey: ['team'] });
    setOpen(false);
    setF({ name: '', email: '' });
    if (!r.sent) toast(tr('انضاف، بس الإيميل ما انبعت. تواصل معنا'), 'error');
  }, tr('انبعتت الدعوة للمحاسب ✓'));
  const remove = async (a: Accountant) => {
    if (!(await confirm({ title: tr('توقف دخول {0}؟', [a.name]), text: tr('ما عاد بيشوف بيانات شركتك. شركاتو التانية بتضل إلو.'), confirm: tr('أوقف الدخول'), danger: true }))) return;
    run(async () => { await api(`/auth/accountants/${a.id}`, { method: 'DELETE' }); qc.invalidateQueries({ queryKey: ['team'] }); }, tr('انوقف دخول المحاسب'));
  };
  const resend = (a: Accountant) => run(async () => { await api(`/auth/accountants/${a.id}/resend`, { method: 'POST' }); }, tr('انبعتت الدعوة مرة تانية'));
  return (
    <Card className="p-4">
      <div className="flex items-start gap-3">
        <span className="icon-pop flex size-11 shrink-0 items-center justify-center rounded-2xl bg-teal-50 text-teal-700"><Briefcase className="size-5.5" /></span>
        <div className="min-w-0 flex-1">
          <div className="font-bold text-gray-900">{tr('المحاسب')} <Badge tone="green">{tr('مجاني')}</Badge></div>
          <p className="text-sm leading-relaxed text-gray-600">{tr('بيشوف الإيصالات والفواتير والصندوق والموظفين وملفات الشهر وبينزّلها، بس ما بيغيّر شي. ما بيشوف الإيميل ولا العقود ولا الإعدادات، وما بينحسب من الموظفين.')}</p>
        </div>
      </div>
      {list.length > 0 && (
        <div className="mt-3 space-y-2">
          {list.map((a) => (
            <div key={a.id} className="flex items-center gap-3 rounded-2xl bg-gray-50 p-3">
              <div className="min-w-0 flex-1">
                <div className="truncate font-semibold text-gray-900">{a.name}</div>
                <div className="truncate text-xs text-gray-500" dir="ltr">{a.email}</div>
                <div className="mt-0.5 text-xs">{a.accepted ? <span className="text-emerald-700">{tr('فات على الحساب ✓')}</span> : <span className="inline-flex items-center gap-1 text-amber-700"><Clock className="size-3" />{tr('لسا ما فتح الدعوة')}</span>}</div>
              </div>
              {!a.accepted && <Button size="sm" variant="soft" icon={<Send className="size-4" />} disabled={busy} onClick={() => resend(a)}>{tr('ابعتها كمان مرة')}</Button>}
              <button type="button" className="icon-pop rounded-lg p-2 text-gray-400 hover:bg-red-50 hover:text-red-600" title={tr('أوقف الدخول')} onClick={() => remove(a)}><Trash2 className="size-4.5" /></button>
            </div>
          ))}
        </div>
      )}
      {list.length < max && <Button className="mt-3" block variant="secondary" icon={<Briefcase className="size-5" />} onClick={() => setOpen(true)}>{tr('اعزم المحاسب')}</Button>}
      <Sheet open={open} onClose={() => setOpen(false)} title={tr('اعزم المحاسب')}
        footer={<Button block size="lg" icon={<Send className="size-5" />} loading={busy} disabled={f.name.trim().length < 2 || !f.email.includes('@')} onClick={invite}>{tr('ابعت الدعوة')}</Button>}>
        <div className="space-y-3 pt-1">
          <Field label={tr('اسم المحاسب أو المكتب')}><input className="field" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="Steuerkanzlei Weber" /></Field>
          <Field label={tr('إيميل المحاسب')} hint={tr('بيوصلو رابط ليعمل كلمة السر (بالألماني والعربي)')}><input className="field" type="email" dir="ltr" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} /></Field>
        </div>
      </Sheet>
    </Card>
  );
}

function MemberSheet({ open, member, info, onClose, onSaved }: { open: boolean; member: TeamUser | null; info: TeamInfo; onClose: () => void; onSaved: () => void }) {
  const { toast, confirm } = useUi();
  const { run, busy } = useAsync();
  const [f, setF] = useState({ name: member?.name || '', email: member?.email || '', password: '' });
  const [perms, setPerms] = useState<Permission[]>(member ? member.permissions : info.defaults);
  const [err, setErr] = useState<unknown>(null);
  const toggle = (k: Permission) => setPerms((p) => (p.includes(k) ? p.filter((x) => x !== k) : [...p, k]));
  const save = async () => {
    setErr(null);
    try {
      if (member) {
        await api(`/auth/users/${member.id}`, { method: 'PUT', body: { name: f.name, permissions: perms, ...(f.password ? { password: f.password } : {}) } });
      } else {
        await api('/auth/users', { body: { ...f, permissions: perms } });
      }
      toast(member ? tr('انحفظ') : tr('انضاف الموظف. عطيه الإيميل وكلمة السر ليفوت'));
      onSaved();
    } catch (e) {
      setErr(e);
    }
  };
  const remove = async () => {
    if (!member) return;
    if (!(await confirm({ title: tr('بدك تشيل {0}؟', [member.name]), text: tr('ما عاد بيقدر يفوت على حساب الشركة. اللي سجّله بيضل محفوظ.'), confirm: tr('شيله'), danger: true }))) return;
    run(async () => { await api(`/auth/users/${member.id}`, { method: 'DELETE' }); onSaved(); }, tr('انشال الموظف'));
  };
  const reset2fa = () => {
    if (!member) return;
    run(async () => { await api(`/auth/users/${member.id}`, { method: 'PUT', body: { resetTwoFactor: true } }); onSaved(); }, tr('انطفى الدخول بخطوتين لهالموظف'));
  };
  return (
    <Sheet open={open} onClose={onClose} title={member ? tr('تعديل الموظف') : tr('موظف جديد')}
      footer={<Button block size="lg" loading={busy} onClick={() => run(save)} disabled={!f.name.trim() || (!member && (!f.email.trim() || f.password.length < 8))}>{tr('حفظ')}</Button>}>
      <div className="space-y-3.5">
        <Field label={tr('الاسم')}>
          <input className="field" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} autoComplete="off" />
        </Field>
        {!member && (
          <Field label={tr('الإيميل')} hint={tr('فيه بيسجّل دخول')}>
            <input className="field" type="email" dir="ltr" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} autoComplete="off" />
          </Field>
        )}
        <Field label={member ? tr('كلمة سر جديدة (اختياري)') : tr('كلمة السر')} hint={member ? tr('اتركها فاضية إذا ما بدك تغيّرها') : tr('٨ أحرف على الأقل — عطيها للموظف')}>
          <PasswordInput value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} autoComplete="new-password" />
        </Field>

        <div>
          <div className="mb-1.5 flex items-center justify-between">
            <span className="text-sm font-semibold text-gray-700">{tr('شو بيشوف؟')}</span>
            <span className="flex gap-3 text-xs font-semibold text-brand-600">
              <button type="button" onClick={() => setPerms(info.defaults)}>{tr('الأساسي')}</button>
              <button type="button" onClick={() => setPerms([])}>{tr('ولا شي')}</button>
            </span>
          </div>
          <div className="space-y-2">
            {AREAS.filter((a) => info.areas.includes(a.key)).map((a) => {
              const on = perms.includes(a.key);
              return (
                <button key={a.key} type="button" onClick={() => toggle(a.key)} aria-pressed={on}
                  className={cx('group flex w-full items-center gap-3 rounded-2xl border p-3 text-start transition active:scale-[0.99]', on ? 'border-brand-300 bg-brand-50/70 shadow-[0_6px_16px_-12px_rgb(0_99_241/0.7)]' : 'border-gray-200 bg-white hover:border-gray-300')}>
                  <span className={cx('icon-pop flex size-9 shrink-0 items-center justify-center rounded-xl', on ? 'bg-brand-600 text-white' : 'bg-gray-100 text-gray-400')}>{on ? <Eye className="size-4.5" /> : <EyeOff className="size-4.5" />}</span>
                  <span className="min-w-0 flex-1">
                    <span className="flex flex-wrap items-center gap-2 font-bold text-gray-900">{a.label}{a.sensitive && <Badge tone="amber">{tr('حسّاس')}</Badge>}</span>
                    <span className="block text-xs text-gray-500">{a.hint}</span>
                  </span>
                </button>
              );
            })}
          </div>
        </div>
        {err ? <ErrorBox error={err} /> : null}
        {member && (
          <div className="flex flex-wrap gap-2 border-t border-gray-100 pt-3">
            {member.twoFactor && <Button size="sm" variant="ghost" icon={<ShieldOff className="size-4" />} onClick={reset2fa}>{tr('ضيّع تلفونه؟ طفّي الخطوتين')}</Button>}
            <Button size="sm" variant="ghost" className="!text-red-600" icon={<Trash2 className="size-4" />} onClick={remove}>{tr('شيل الموظف')}</Button>
          </div>
        )}
      </div>
    </Sheet>
  );
}

// ───────────── Two-step login ─────────────
type TwoFa = { enabled: boolean; since: string | null; recoveryLeft: number };

export function TwoFactorCard() {
  const qc = useQueryClient();
  const { toast } = useUi();
  const q = useQuery<TwoFa>({ queryKey: ['2fa'], queryFn: () => api('/auth/2fa') });
  const [setup, setSetup] = useState<{ secret: string; qr: string } | null>(null);
  const [code, setCode] = useState('');
  const [codes, setCodes] = useState<string[] | null>(null);
  const [off, setOff] = useState(false);
  const [offForm, setOffForm] = useState({ password: '', code: '' });
  const [err, setErr] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const refresh = () => { qc.invalidateQueries({ queryKey: ['2fa'] }); qc.invalidateQueries({ queryKey: ['auth'] }); };
  const act = async (fn: () => Promise<void>) => {
    setErr(null);
    setBusy(true);
    try { await fn(); } catch (e) { setErr(e); } finally { setBusy(false); }
  };
  const start = () => act(async () => { setSetup(await api('/auth/2fa/setup', { method: 'POST' })); setCode(''); });
  const enable = () => act(async () => {
    const r = await api<{ recoveryCodes: string[] }>('/auth/2fa/enable', { body: { code } });
    setSetup(null);
    setCodes(r.recoveryCodes);
    refresh();
  });
  const disable = () => act(async () => {
    await api('/auth/2fa/disable', { body: offForm });
    setOff(false);
    setOffForm({ password: '', code: '' });
    refresh();
    toast(tr('انطفى الدخول بخطوتين'));
  });
  const copy = async (text: string) => {
    try { await navigator.clipboard.writeText(text); setCopied(true); setTimeout(() => setCopied(false), 1800); } catch { /* shown on screen anyway */ }
  };
  const saveCodes = () => {
    if (!codes) return;
    const blob = new Blob([`NIVO SMART – ${tr('رموز احتياطية')}\n\n${codes.join('\n')}\n`], { type: 'text/plain' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'NIVO-SMART-backup-codes.txt';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  };
  if (q.isLoading) return null;
  const on = !!q.data?.enabled;
  return (
    <Card className="space-y-3.5 p-4">
      <div className="group flex items-start gap-3">
        <span className={cx('icon-pop flex size-11 shrink-0 items-center justify-center rounded-2xl', on ? 'bg-emerald-50 text-emerald-600' : 'bg-gray-100 text-gray-500')}><ShieldCheck className="size-5.5" /></span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2 text-[15px] font-bold">{tr('الدخول بخطوتين')} {on ? <Badge tone="green">{tr('شغال')}</Badge> : <Badge>{tr('مطفي')}</Badge>}</div>
          <p className="mt-0.5 text-sm leading-relaxed text-gray-500">{tr('بعد كلمة السر بتكتب رمز من تطبيق على تلفونك. هيك حتى لو حدا عرف كلمة السر ما بيقدر يفوت.')}</p>
        </div>
      </div>

      {!on && !setup && !codes && <Button loading={busy} onClick={start} icon={<Smartphone className="size-4.5" />}>{tr('فعّل')}</Button>}

      {setup && (
        <div className="space-y-3 rounded-2xl bg-gray-50 p-3.5">
          <ol className="list-inside list-decimal space-y-1 text-sm leading-relaxed text-gray-700">
            <li>{tr('نزّل تطبيق مصادقة على تلفونك (Google Authenticator أو Microsoft Authenticator).')}</li>
            <li>{tr('افتحه وصوّر هالمربع.')}</li>
            <li>{tr('اكتب الرمز اللي بيطلعلك تحت.')}</li>
          </ol>
          <img src={setup.qr} alt="" className="mx-auto size-48 rounded-2xl bg-white p-2 shadow-[0_10px_30px_-14px_rgb(17_24_39/0.45)]" />
          <button type="button" onClick={() => copy(setup.secret)} className="group mx-auto block w-full rounded-xl bg-white px-3 py-2 text-center text-xs text-gray-600 ring-1 ring-gray-200">
            <span className="flex items-center justify-center gap-1.5 font-semibold">{tr('ما زبط التصوير؟ انسخ المفتاح')} {copied ? <Check className="size-3.5 text-emerald-600" /> : <Copy className="icon-pop size-3.5" />}</span>
            <code dir="ltr" className="mt-1 block break-all font-mono text-[13px] text-gray-900">{setup.secret.replace(/(.{4})/g, '$1 ').trim()}</code>
          </button>
          <Field label={tr('الرمز من التطبيق')}>
            <input className="field text-center text-2xl font-bold tracking-[0.4em]" dir="ltr" inputMode="numeric" maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/[^0-9]/g, '').slice(0, 6))} autoComplete="one-time-code" placeholder="••••••" />
          </Field>
          <div className="flex gap-2">
            <Button loading={busy} disabled={code.length !== 6} onClick={enable}>{tr('تأكيد وتفعيل')}</Button>
            <Button variant="ghost" onClick={() => { setSetup(null); setErr(null); }}>{tr('إلغاء')}</Button>
          </div>
        </div>
      )}

      {codes && (
        <div className="space-y-3 rounded-2xl bg-amber-50 p-3.5 ring-1 ring-amber-200">
          <div className="flex items-center gap-2 font-bold text-amber-900"><KeyRound className="size-4.5" /> {tr('احفظ هالرموز الاحتياطية هلق')}</div>
          <p className="text-sm leading-relaxed text-amber-900">{tr('إذا ضاع تلفونك، كل رمز منهم بيفوتك مرة وحدة. ما رح نعرضهم مرة تانية.')}</p>
          <div className="grid grid-cols-2 gap-1.5 rounded-xl bg-white p-3 font-mono text-[15px]" dir="ltr">{codes.map((c) => <span key={c}>{c}</span>)}</div>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="secondary" icon={<Download className="size-4" />} onClick={saveCodes}>{tr('نزّلهم كملف')}</Button>
            <Button size="sm" variant="secondary" icon={copied ? <Check className="size-4" /> : <Copy className="size-4" />} onClick={() => copy(codes.join('\n'))}>{tr('انسخ')}</Button>
            <Button size="sm" onClick={() => setCodes(null)}>{tr('حفظتهم')}</Button>
          </div>
        </div>
      )}

      {on && !codes && !off && (
        <div className="flex flex-wrap items-center gap-3">
          <span className="text-sm text-gray-500">{tr('باقي {0} رموز احتياطية', [q.data?.recoveryLeft ?? 0])}</span>
          <Button size="sm" variant="ghost" icon={<ShieldOff className="size-4" />} onClick={() => setOff(true)}>{tr('طفّي')}</Button>
        </div>
      )}
      {on && off && (
        <div className="space-y-3 rounded-2xl bg-gray-50 p-3.5">
          <Field label={tr('كلمة السر')}><PasswordInput value={offForm.password} onChange={(e) => setOffForm({ ...offForm, password: e.target.value })} autoComplete="current-password" /></Field>
          <Field label={tr('الرمز من التطبيق (أو رمز احتياطي)')}><input className="field text-center font-mono tracking-widest" dir="ltr" value={offForm.code} onChange={(e) => setOffForm({ ...offForm, code: e.target.value })} autoComplete="one-time-code" /></Field>
          <div className="flex gap-2">
            <Button variant="danger" loading={busy} disabled={!offForm.password || offForm.code.trim().length < 6} onClick={disable}>{tr('طفّي الدخول بخطوتين')}</Button>
            <Button variant="ghost" onClick={() => { setOff(false); setErr(null); }}>{tr('إلغاء')}</Button>
          </div>
        </div>
      )}
      {err ? <ErrorBox error={err} /> : null}
    </Card>
  );
}

// ───────────── For the accountant (DATEV) ─────────────
type DatevInfo = { available: boolean; skr?: '03' | '04'; consultant?: string; client?: string; accounts?: Record<string, string>; defaults?: Record<string, Record<string, string>> };

export function AccountantSettings() {
  const qc = useQueryClient();
  const { run, busy } = useAsync();
  const me = useMe();
  const s = useQuery<Settings>({ queryKey: ['settings'], queryFn: () => api('/settings') });
  const info = useQuery<DatevInfo>({ queryKey: ['datev-info'], queryFn: () => api('/datev/info'), enabled: me.can('export') });
  const [d, setD] = useState<NonNullable<Settings['datev']> | null>(null);
  const [more, setMore] = useState(false);
  useEffect(() => { if (s.data?.datev && !d) setD(s.data.datev); }, [s.data, d]);
  if (s.isLoading || !d) return <Loading />;
  if (s.data?.meta?.country !== 'DE') {
    return <Card className="p-5 text-[15px] leading-relaxed text-gray-600">{tr('ملف الحجوزات بصيغة DATEV موجود للشركات المسجّلة بألمانيا.')}</Card>;
  }
  const save = () => run(async () => {
    await api('/settings', { method: 'PUT', body: { datev: d } });
    qc.invalidateQueries({ queryKey: ['settings'] });
    qc.invalidateQueries({ queryKey: ['datev-info'] });
  }, tr('انحفظ'));
  const usual = info.data?.defaults?.[d.skr] || {};
  const setAcc = (k: 'purchase' | 'subscription' | 'other', v: string) => setD({ ...d, accounts: { ...d.accounts, [k]: v.replace(/\D/g, '').slice(0, 4) } });
  return (
    <div className="space-y-4">
      <Card className="p-4">
        <div className="group flex items-start gap-3">
          <span className="icon-pop flex size-11 shrink-0 items-center justify-center rounded-2xl bg-emerald-50 text-emerald-600"><FileSpreadsheet className="size-5.5" /></span>
          <div className="min-w-0 flex-1 text-[15px] leading-relaxed text-gray-600">
            <div className="font-bold text-gray-900">{tr('ملف جاهز لبرنامج المحاسب')}</div>
            {tr('مع ملف كل شهر بينزل ملف حجوزات بصيغة DATEV: كل فاتورة وكل إيصال على حسابه مع الضريبة. المحاسب بيستورده بدل ما يكتب كل شي بإيده.')}
          </div>
        </div>
      </Card>
      <Card className="space-y-3.5 p-4">
        <Field label={tr('دليل الحسابات')} hint={tr('اسأل محاسبك أي واحد بيستعمل. الأغلب SKR03.')}>
          <Segmented value={d.skr} onChange={(v) => setD({ ...d, skr: v })} options={[{ value: '03', label: 'SKR03' }, { value: '04', label: 'SKR04' }]} />
        </Field>
        <div className="grid gap-3.5 sm:grid-cols-2">
          <Field label={tr('رقم المحاسب')} hint="Beraternummer">
            <input className="field" dir="ltr" inputMode="numeric" value={d.consultant} onChange={(e) => setD({ ...d, consultant: e.target.value.replace(/\D/g, '').slice(0, 7) })} placeholder={tr('اختياري')} />
          </Field>
          <Field label={tr('رقم شركتك عند المحاسب')} hint="Mandantennummer">
            <input className="field" dir="ltr" inputMode="numeric" value={d.client} onChange={(e) => setD({ ...d, client: e.target.value.replace(/\D/g, '').slice(0, 5) })} placeholder={tr('اختياري')} />
          </Field>
        </div>
        <button type="button" className="block text-sm font-semibold text-brand-600" onClick={() => setMore(!more)}>{more ? tr('خبّي الحسابات') : tr('محاسبك بدو حسابات تانية؟')}</button>
        {more && (
          <div className="space-y-3 rounded-2xl bg-gray-50 p-3.5">
            <p className="text-sm text-gray-500">{tr('اتركها فاضية لتبقى على الحسابات المعتادة.')}</p>
            {([['purchase', tr('المشتريات')], ['subscription', tr('الاشتراكات والتكاليف الثابتة')], ['other', tr('مصاريف تانية')]] as const).map(([k, label]) => (
              <Field key={k} label={label}>
                <input className="field" dir="ltr" inputMode="numeric" value={d.accounts[k]} onChange={(e) => setAcc(k, e.target.value)} placeholder={usual[k] || ''} />
              </Field>
            ))}
          </div>
        )}
        <Button block loading={busy} onClick={save}>{tr('حفظ')}</Button>
      </Card>
      <p className="px-1 text-sm leading-relaxed text-gray-500">{tr('الملف اقتراح للمحاسب: بيقدر يغيّر أي حساب وقت الاستيراد. الدفعات والقروض مو فيه، المحاسب بيحجزها من كشف البنك.')}</p>
    </div>
  );
}
