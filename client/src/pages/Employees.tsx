// Staff: the employee list, each employee's file (data, contract, papers, payslips the AI reads and books into the
// month), and the month's hours, overtime, holidays and sick days for the accountant's payroll.
import React, { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus, Users2, UserPlus, ChevronLeft, ChevronRight, Upload, FileText, Download, Trash2, PencilLine, CalendarDays, Palmtree, Stethoscope, Clock, Info, Save, BadgeEuro } from 'lucide-react';
import { api, downloadFrom } from '../lib/api';
import type { Employee, EmployeeFile, EmployeeMonth, Employment } from '../lib/types';
import { currentYm, shiftYm, ymLabel, fmtDate, fmtEur, centsToInput } from '../lib/format';
import { Badge, Button, Card, Empty, ErrorBox, Field, IconButton, Loading, Money, PageHeader, Segmented, Sheet, cx, useUi } from '../components/ui';
import { tr } from '../lib/i18n';
import { useMe } from '../lib/perm';
import WorkerAccessCard from '../components/WorkerAccessCard';

const EMPLOYMENT: Record<Employment, string> = {
  fulltime: tr('دوام كامل'), parttime: tr('دوام جزئي'), minijob: tr('ميني جوب'), student: tr('طالب شغّال'), trainee: tr('متدرّب'), other: tr('غير شي'),
};
const FILE_KIND: Record<EmployeeFile['kind'], string> = { contract: tr('عقد'), payslip: tr('ورقة راتب'), sick_note: tr('إجازة مرضية'), certificate: tr('شهادة'), other: tr('ورقة تانية') };
const STATUS: Record<Employee['status'], { label: string; tone: 'green' | 'gray' | 'blue' }> = { active: { label: tr('شغّال'), tone: 'green' }, left: { label: tr('ترك'), tone: 'gray' }, upcoming: { label: tr('لسا ما بلّش'), tone: 'blue' } };

export default function EmployeesPage() {
  const [sp, setSp] = useSearchParams();
  const tab = sp.get('tab') === 'month' ? 'month' : 'staff';
  const me = useMe();
  const [all, setAll] = useState(false);
  const [creating, setCreating] = useState(false);
  const q = useQuery<Employee[]>({ queryKey: ['employees', all], queryFn: () => api(`/employees${all ? '?all=1' : ''}`), enabled: tab === 'staff' });
  return (
    <div className="animate-fade-up">
      <PageHeader title={tr('الموظفين')} subtitle={tr('ملفاتهم، أوراق الرواتب، والساعات للمحاسب')}
        actions={!me.readOnly && tab === 'staff' && <Button size="sm" icon={<UserPlus className="size-4.5" />} onClick={() => setCreating(true)}>{tr('موظف جديد')}</Button>} />
      <Segmented<'staff' | 'month'> className="mb-4" value={tab} onChange={(v) => setSp(v === 'month' ? { tab: 'month' } : {}, { replace: true })}
        options={[{ value: 'staff', label: tr('الموظفين') }, { value: 'month', label: tr('الشهر للمحاسب') }]} />
      {tab === 'month' ? <StaffMonth /> : (
        <>
          <Card className="mb-4 flex gap-3 p-4 text-sm leading-relaxed text-gray-600">
            <Info className="icon-pop mt-0.5 size-5 shrink-0 text-brand-600" />
            <p>{tr('حساب الراتب والتأمينات بيعملو المحاسب ببرنامج رواتب مفحوص رسمياً. هون بتحفظ ملف كل موظف، بترفع ورقة الراتب كل شهر (الكلفة بتنسجّل بالشهر لحالها)، وبتعبّي الساعات والإجازات للمحاسب.')}</p>
          </Card>
          {q.isLoading ? <Loading /> : q.error ? <ErrorBox error={q.error} /> : !q.data?.length ? (
            <Card><Empty icon={<Users2 className="size-6" />} title={tr('ما في موظفين لسا')} action={!me.readOnly && <Button icon={<UserPlus className="size-4.5" />} onClick={() => setCreating(true)}>{tr('موظف جديد')}</Button>} /></Card>
          ) : (
            <Card className="divide-y divide-gray-100">
              {q.data.map((e) => (
                <Link key={e.id} to={`/employees/${e.id}`} className="flex items-center gap-3 p-3.5 transition hover:bg-gray-50">
                  <span className="icon-pop flex size-11 shrink-0 items-center justify-center rounded-2xl bg-sky-50 text-[15px] font-bold text-sky-700">{(e.first_name[0] || e.last_name[0] || '?').toUpperCase()}</span>
                  <div className="min-w-0 flex-1">
                    <div className="truncate font-semibold text-gray-900">{e.name}</div>
                    <div className="truncate text-xs text-gray-500">{[e.position, EMPLOYMENT[e.employment]].filter(Boolean).join(' · ')}</div>
                  </div>
                  <div className="flex flex-col items-end gap-1">
                    <Badge tone={STATUS[e.status].tone}>{STATUS[e.status].label}</Badge>
                    {e.vacation && <span className="text-[11px] text-gray-500">{tr('إجازة باقية: {0}', [String(e.vacation.left).replace('.', ',')])}</span>}
                  </div>
                </Link>
              ))}
            </Card>
          )}
          <button type="button" className="mt-3 px-1 text-sm font-semibold text-brand-600" onClick={() => setAll((x) => !x)}>{all ? tr('خبّي اللي تركوا') : tr('ورجيني اللي تركوا كمان')}</button>
        </>
      )}
      {creating && <EmployeeForm onClose={() => setCreating(false)} />}
    </div>
  );
}

function EmployeeForm({ employee, onClose }: { employee?: Employee; onClose: () => void }) {
  const qc = useQueryClient();
  const nav = useNavigate();
  const { toast } = useUi();
  const e = employee;
  const [f, setF] = useState({
    first_name: e?.first_name || '', last_name: e?.last_name || '', position: e?.position || '', employment: (e?.employment || 'fulltime') as Employment,
    start_date: e?.start_date || '', probation_end: e?.probation_end || '', end_date: e?.end_date || '', weekly_hours: e?.weekly_hours != null ? String(e.weekly_hours).replace('.', ',') : '',
    salary: e?.salary_cents ? centsToInput(e.salary_cents) : '', hourly: e?.hourly_cents ? centsToInput(e.hourly_cents) : '', vacation_days: e?.vacation_days != null ? String(e.vacation_days) : '',
    tax_class: e?.tax_class || '', tax_id: e?.tax_id || '', social_security_no: e?.social_security_no || '', health_insurance: e?.health_insurance || '',
    birth_date: e?.birth_date || '', email: e?.email || '', phone: e?.phone || '', address: e?.address || '', iban: e?.iban || '', notes: e?.notes || '',
  });
  const [busy, setBusy] = useState(false);
  const set = (p: Partial<typeof f>) => setF({ ...f, ...p });
  const save = async () => {
    setBusy(true);
    try {
      const body = { ...f, weekly_hours: f.weekly_hours.replace(',', '.'), salary: f.salary.replace(',', '.'), hourly: f.hourly.replace(',', '.'), vacation_days: f.vacation_days.replace(',', '.') };
      const r = await api<Employee>(e ? `/employees/${e.id}` : '/employees', { method: e ? 'PUT' : 'POST', body });
      qc.invalidateQueries({ queryKey: ['employees'] });
      qc.invalidateQueries({ queryKey: ['employee', String(r.id)] });
      toast(tr('انحفظ'));
      onClose();
      if (!e) nav(`/employees/${r.id}`);
    } catch (err: any) { toast(err.message, 'error'); } finally { setBusy(false); }
  };
  const inp = (k: keyof typeof f, label: string, o: { type?: string; dir?: string; mode?: 'decimal' | 'numeric'; hint?: string } = {}) => (
    <Field label={label} hint={o.hint}><input className={cx('field', o.mode && 'num')} type={o.type || 'text'} dir={o.dir} inputMode={o.mode} value={f[k] as string} onChange={(ev) => set({ [k]: ev.target.value } as any)} /></Field>
  );
  return (
    <Sheet open wide onClose={onClose} title={e ? tr('تعديل الموظف') : tr('موظف جديد')} footer={<Button block size="lg" icon={<Save className="size-5" />} loading={busy} onClick={save}>{tr('حفظ')}</Button>}>
      <div className="space-y-4 pt-1">
        <div className="grid grid-cols-2 gap-3">{inp('first_name', tr('الاسم'))}{inp('last_name', tr('الكنية'))}</div>
        {inp('position', tr('الشغل'), { hint: tr('مثلاً: بيع، مطبخ، سواقة') })}
        <div className="flex flex-wrap gap-1.5">
          {(Object.keys(EMPLOYMENT) as Employment[]).map((k) => (
            <button key={k} type="button" onClick={() => set({ employment: k })} className={cx('rounded-full px-3 py-1.5 text-sm font-semibold transition', f.employment === k ? 'bg-brand-600 text-white' : 'bg-gray-100 text-gray-700 hover:bg-gray-200')}>{EMPLOYMENT[k]}</button>
          ))}
        </div>
        <div className="grid grid-cols-3 gap-3">{inp('start_date', tr('بلّش'), { type: 'date' })}{inp('probation_end', tr('آخر التجربة'), { type: 'date' })}{inp('end_date', tr('آخر يوم'), { type: 'date' })}</div>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          {inp('weekly_hours', tr('ساعات بالأسبوع'), { mode: 'decimal' })}{inp('salary', tr('الراتب بالشهر (برّوتو)'), { mode: 'decimal' })}
          {inp('hourly', tr('أجرة الساعة'), { mode: 'decimal' })}{inp('vacation_days', tr('أيام الإجازة بالسنة'), { mode: 'decimal' })}
        </div>
        <details className="rounded-2xl bg-gray-50 p-3">
          <summary className="cursor-pointer text-sm font-semibold text-gray-700">{tr('بيانات للمحاسب (الضريبة والتأمين)')}</summary>
          <div className="mt-3 grid grid-cols-2 gap-3">
            {inp('tax_id', tr('الرقم الضريبي الشخصي'), { dir: 'ltr', mode: 'numeric' })}{inp('tax_class', tr('الصنف الضريبي'), { mode: 'numeric', hint: '1–6' })}
            {inp('social_security_no', tr('رقم التأمين الاجتماعي'), { dir: 'ltr' })}{inp('health_insurance', tr('شركة التأمين الصحي'))}
            {inp('birth_date', tr('تاريخ الميلاد'), { type: 'date' })}{inp('iban', 'IBAN', { dir: 'ltr' })}
          </div>
        </details>
        <div className="grid grid-cols-2 gap-3">{inp('email', tr('الإيميل'), { dir: 'ltr' })}{inp('phone', tr('التلفون'), { dir: 'ltr' })}</div>
        {inp('address', tr('العنوان'))}
        <Field label={tr('ملاحظات')}><textarea className="field" rows={2} value={f.notes} onChange={(ev) => set({ notes: ev.target.value })} /></Field>
      </div>
    </Sheet>
  );
}

export function EmployeeDetail() {
  const { id } = useParams();
  const me = useMe();
  const nav = useNavigate();
  const qc = useQueryClient();
  const { toast, confirm } = useUi();
  const q = useQuery<Employee>({ queryKey: ['employee', id], queryFn: () => api(`/employees/${id}`) });
  const [editing, setEditing] = useState(false);
  const [uploading, setUploading] = useState<EmployeeFile['kind'] | null>(null);
  const [slipEdit, setSlipEdit] = useState<EmployeeFile | null>(null);
  if (q.isLoading) return <Loading />;
  if (q.error || !q.data) return <><PageHeader back="/employees" title={tr('الموظف')} /><ErrorBox error={q.error} /></>;
  const e = q.data;
  const ro = me.readOnly;
  const remove = async () => {
    if (!(await confirm({ title: tr('حذف الموظف؟'), text: tr('بس إذا انضاف بالغلط. موظف ترك الشغل: حط آخر يوم شغل.'), confirm: tr('حذف'), danger: true }))) return;
    try { await api(`/employees/${e.id}`, { method: 'DELETE' }); qc.invalidateQueries({ queryKey: ['employees'] }); nav('/employees', { replace: true }); } catch (err: any) { toast(err.message, 'error'); }
  };
  const delFile = async (f: EmployeeFile) => {
    if (!(await confirm({ title: tr('حذف الورقة؟'), text: f.entry_id ? tr('الراتب اللي انسجّل منها بالشهر بينحذف كمان.') : undefined, confirm: tr('حذف'), danger: true }))) return;
    try { await api(`/employees/files/${f.id}`, { method: 'DELETE' }); qc.invalidateQueries(); } catch (err: any) { toast(err.message, 'error'); }
  };
  const slips = (e.files || []).filter((f) => f.kind === 'payslip');
  const papers = (e.files || []).filter((f) => f.kind !== 'payslip');
  return (
    <div className="animate-fade-up">
      <PageHeader back="/employees" title={e.name} subtitle={[e.position, EMPLOYMENT[e.employment]].filter(Boolean).join(' · ')}
        actions={!ro && <>
          <IconButton label={tr('تعديل')} onClick={() => setEditing(true)}><PencilLine className="size-5" /></IconButton>
          <IconButton label={tr('حذف')} onClick={remove} className="text-red-600 hover:bg-red-50"><Trash2 className="size-5" /></IconButton>
        </>} />
      <div className="grid gap-4 lg:grid-cols-2">
        <Card className="space-y-2 p-4 text-sm">
          <div className="mb-1 flex items-center justify-between"><Badge tone={STATUS[e.status].tone}>{STATUS[e.status].label}</Badge>{e.salary_cents ? <Money cents={e.salary_cents} className="text-lg font-bold" /> : e.hourly_cents ? <span className="font-bold"><Money cents={e.hourly_cents} /> / {tr('ساعة')}</span> : null}</div>
          <Row label={tr('بلّش')} value={fmtDate(e.start_date)} />
          {e.probation_end && <Row label={tr('آخر فترة التجربة')} value={fmtDate(e.probation_end)} />}
          {e.end_date && <Row label={tr('آخر يوم')} value={fmtDate(e.end_date)} />}
          {e.weekly_hours != null && <Row label={tr('ساعات بالأسبوع')} value={String(e.weekly_hours).replace('.', ',')} />}
          {e.tax_class && <Row label={tr('الصنف الضريبي')} value={e.tax_class} />}
          {e.health_insurance && <Row label={tr('التأمين الصحي')} value={e.health_insurance} />}
          {e.vacation && (
            <div className="mt-2 grid grid-cols-3 gap-2 rounded-2xl bg-emerald-50 p-3 text-center">
              <div><div className="text-xs text-emerald-700">{tr('إجازة {0}', [e.vacation.year])}</div><div className="num font-bold">{String(e.vacation.entitled).replace('.', ',')}</div></div>
              <div><div className="text-xs text-emerald-700">{tr('أخد')}</div><div className="num font-bold">{String(e.vacation.taken).replace('.', ',')}</div></div>
              <div><div className="text-xs text-emerald-700">{tr('باقي')}</div><div className="num font-bold">{String(e.vacation.left).replace('.', ',')}</div></div>
            </div>
          )}
        </Card>

        <WorkerAccessCard employee={e} readOnly={ro} />

        <Card className="p-4 lg:col-span-2">
          <div className="mb-3 flex items-center justify-between">
            <span className="font-bold text-gray-800">{tr('أوراق الراتب')}</span>
            {!ro && <Button size="sm" icon={<Upload className="size-4" />} onClick={() => setUploading('payslip')}>{tr('ارفع ورقة راتب')}</Button>}
          </div>
          {!slips.length ? <p className="py-3 text-center text-sm text-gray-500">{tr('لسا ما في أوراق راتب')}</p> : (
            <div className="space-y-1.5">
              {slips.map((f) => (
                <div key={f.id} className="flex items-center gap-2 rounded-xl bg-gray-50 px-3 py-2 text-sm">
                  <BadgeEuro className="icon-pop size-4.5 text-emerald-600" />
                  <span className="font-semibold">{f.ym ? ymLabel(f.ym) : '—'}</span>
                  {f.employer_cost_cents || f.gross_cents ? <Money cents={(f.employer_cost_cents ?? f.gross_cents) || 0} className="ms-auto font-semibold" /> : <Badge tone="amber" className="ms-auto">{tr('بدون مبلغ')}</Badge>}
                  <FileActions f={f} onDelete={ro ? undefined : () => delFile(f)} onEdit={ro ? undefined : () => setSlipEdit(f)} />
                </div>
              ))}
            </div>
          )}
        </Card>

        <Card className="p-4 lg:col-span-2">
          <div className="mb-3 flex items-center justify-between">
            <span className="font-bold text-gray-800">{tr('الأوراق')}</span>
            {!ro && <Button size="sm" variant="secondary" icon={<Upload className="size-4" />} onClick={() => setUploading('contract')}>{tr('ارفع ورقة')}</Button>}
          </div>
          {!papers.length ? <p className="py-3 text-center text-sm text-gray-500">{tr('العقد، الإجازات المرضية، الشهادات… كلها هون')}</p> : (
            <div className="space-y-1.5">
              {papers.map((f) => (
                <div key={f.id} className="flex items-center gap-2 rounded-xl bg-gray-50 px-3 py-2 text-sm">
                  <FileText className="icon-pop size-4.5 text-gray-500" />
                  <span className="min-w-0 flex-1 truncate"><b>{FILE_KIND[f.kind]}</b>{f.title ? ` · ${f.title}` : ''} <span className="text-xs text-gray-400">{fmtDate(f.created_at.slice(0, 10))}</span></span>
                  <FileActions f={f} onDelete={ro ? undefined : () => delFile(f)} />
                </div>
              ))}
            </div>
          )}
        </Card>
      </div>
      {editing && <EmployeeForm employee={e} onClose={() => setEditing(false)} />}
      {uploading && <UploadSheet employee={e} kind={uploading} onClose={() => setUploading(null)} />}
      {slipEdit && <SlipSheet file={slipEdit} onClose={() => setSlipEdit(null)} />}
    </div>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return <div className="flex justify-between gap-3"><span className="text-gray-500">{label}</span><span className="num">{value}</span></div>;
}

function FileActions({ f, onDelete, onEdit }: { f: EmployeeFile; onDelete?: () => void; onEdit?: () => void }) {
  const { toast } = useUi();
  return (
    <span className="flex shrink-0 items-center">
      {onEdit && <button type="button" className="icon-pop rounded-lg p-1 text-gray-500 hover:bg-gray-100" title={tr('تعديل')} onClick={onEdit}><PencilLine className="size-4" /></button>}
      <button type="button" className="icon-pop rounded-lg p-1 text-gray-500 hover:bg-gray-100" title={tr('تحميل')} onClick={() => downloadFrom(`/employees/files/${f.id}?download=1`, f.original_name).catch((e) => toast(e.message, 'error'))}><Download className="size-4" /></button>
      {onDelete && <button type="button" className="icon-pop rounded-lg p-1 text-gray-400 hover:bg-red-50 hover:text-red-600" title={tr('حذف')} onClick={onDelete}><Trash2 className="size-4" /></button>}
    </span>
  );
}

function UploadSheet({ employee, kind: initial, onClose }: { employee: Employee; kind: EmployeeFile['kind']; onClose: () => void }) {
  const qc = useQueryClient();
  const me = useMe();
  const { toast } = useUi();
  const ref = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [kind, setKind] = useState<EmployeeFile['kind']>(initial);
  const [ym, setYm] = useState(currentYm());
  const [title, setTitle] = useState('');
  const [money, setMoney] = useState({ gross: '', net: '', employer_cost: '' });
  const [busy, setBusy] = useState(false);
  const ai = !!me.flags?.ai;
  const send = async () => {
    if (!file) return toast(tr('اختار الملف'), 'error');
    setBusy(true);
    try {
      const form = new FormData();
      form.append('file', file, file.name);
      form.append('kind', kind);
      form.append('title', title);
      if (kind === 'payslip') {
        form.append('ym', ym);
        for (const [k, v] of Object.entries(money)) if (v.trim()) form.append(k, v.replace(',', '.'));
      }
      const r = await api<{ file: EmployeeFile; aiError: string | null }>(`/employees/${employee.id}/files`, { form });
      qc.invalidateQueries();
      if (kind === 'payslip') {
        const c = r.file.employer_cost_cents ?? r.file.gross_cents;
        toast(c ? tr('انحفظت وانسجّلت {0} بالشهر ✓', [fmtEur(c)]) : tr('انحفظت. اكتب المبلغ لتنسجّل بالشهر'), c ? 'success' : 'info');
      } else toast(tr('انحفظت ✓'));
      onClose();
    } catch (e: any) { toast(e.message, 'error'); } finally { setBusy(false); }
  };
  return (
    <Sheet open onClose={onClose} title={kind === 'payslip' ? tr('ورقة راتب') : tr('ورقة للملف')} footer={<Button block size="lg" icon={<Upload className="size-5" />} loading={busy} onClick={send}>{tr('ارفع')}</Button>}>
      <div className="space-y-3 pt-1">
        <input ref={ref} type="file" className="hidden" accept="application/pdf,image/*" onChange={(e) => setFile(e.target.files?.[0] || null)} />
        <button type="button" onClick={() => ref.current?.click()} className="flex w-full items-center gap-3 rounded-2xl border border-dashed border-gray-300 p-4 text-start hover:bg-gray-50">
          <Upload className="icon-pop size-5 text-brand-600" /><span className="min-w-0 flex-1 truncate font-semibold">{file ? file.name : tr('اختار صورة أو PDF')}</span>
        </button>
        {initial !== 'payslip' && (
          <div className="flex flex-wrap gap-1.5">
            {(['contract', 'sick_note', 'certificate', 'other'] as const).map((k) => (
              <button key={k} type="button" onClick={() => setKind(k)} className={cx('rounded-full px-3 py-1.5 text-sm font-semibold', kind === k ? 'bg-brand-600 text-white' : 'bg-gray-100 text-gray-700')}>{FILE_KIND[k]}</button>
            ))}
          </div>
        )}
        <Field label={tr('عنوان (اختياري)')}><input className="field" value={title} onChange={(e) => setTitle(e.target.value)} /></Field>
        {kind === 'payslip' && (
          <>
            <Field label={tr('عن أي شهر؟')}><input type="month" className="field" value={ym} onChange={(e) => setYm(e.target.value)} /></Field>
            <p className="text-xs leading-relaxed text-gray-500">{ai ? tr('الذكاء الاصطناعي بيقرا البرّوتو والنتّو وكلفة صاحب الشغل من الورقة. إذا بدك، اكتبهم بإيدك وبيغلبو.') : tr('اكتب المبالغ من الورقة لتنسجّل الكلفة بالشهر.')}</p>
            <div className="grid grid-cols-3 gap-2">
              <Field label={tr('برّوتو')}><input className="field num" inputMode="decimal" value={money.gross} onChange={(e) => setMoney({ ...money, gross: e.target.value })} /></Field>
              <Field label={tr('نتّو')}><input className="field num" inputMode="decimal" value={money.net} onChange={(e) => setMoney({ ...money, net: e.target.value })} /></Field>
              <Field label={tr('الكلفة الكاملة')}><input className="field num" inputMode="decimal" value={money.employer_cost} onChange={(e) => setMoney({ ...money, employer_cost: e.target.value })} /></Field>
            </div>
          </>
        )}
      </div>
    </Sheet>
  );
}

function SlipSheet({ file, onClose }: { file: EmployeeFile; onClose: () => void }) {
  const qc = useQueryClient();
  const { toast } = useUi();
  const [f, setF] = useState({ ym: file.ym || currentYm(), gross: centsToInput(file.gross_cents || 0), net: centsToInput(file.net_cents || 0), employer_cost: centsToInput(file.employer_cost_cents || 0) });
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    try {
      await api(`/employees/files/${file.id}`, { method: 'PUT', body: { ym: f.ym, gross: f.gross.replace(',', '.'), net: f.net.replace(',', '.'), employer_cost: f.employer_cost.replace(',', '.'), book: true } });
      qc.invalidateQueries();
      toast(tr('انحفظ'));
      onClose();
    } catch (e: any) { toast(e.message, 'error'); } finally { setBusy(false); }
  };
  return (
    <Sheet open onClose={onClose} title={tr('ورقة الراتب')} footer={<Button block size="lg" loading={busy} onClick={save}>{tr('حفظ')}</Button>}>
      <div className="space-y-3 pt-1">
        <Field label={tr('الشهر')}><input type="month" className="field" value={f.ym} onChange={(e) => setF({ ...f, ym: e.target.value })} /></Field>
        <div className="grid grid-cols-3 gap-2">
          <Field label={tr('برّوتو')}><input className="field num" inputMode="decimal" value={f.gross} onChange={(e) => setF({ ...f, gross: e.target.value })} /></Field>
          <Field label={tr('نتّو')}><input className="field num" inputMode="decimal" value={f.net} onChange={(e) => setF({ ...f, net: e.target.value })} /></Field>
          <Field label={tr('الكلفة الكاملة')}><input className="field num" inputMode="decimal" value={f.employer_cost} onChange={(e) => setF({ ...f, employer_cost: e.target.value })} /></Field>
        </div>
        <p className="text-xs text-gray-500">{tr('الكلفة الكاملة (أو البرّوتو إذا ما في) بتنسجّل مصروف بآخر الشهر.')}</p>
      </div>
    </Sheet>
  );
}

type StaffMonthData = { ym: string; rows: { employee: Employee; month: EmployeeMonth | null; payslip: { id: number; gross_cents: number | null; net_cents: number | null; employer_cost_cents: number | null } | null }[] };

function StaffMonth() {
  const [ym, setYm] = useState(currentYm());
  const me = useMe();
  const { toast } = useUi();
  const q = useQuery<StaffMonthData>({ queryKey: ['staff-month', ym], queryFn: () => api(`/employees/month/${ym}`) });
  const [open, setOpen] = useState<StaffMonthData['rows'][number] | null>(null);
  return (
    <>
      <div className="mb-4 flex items-center justify-between rounded-2xl bg-white p-1.5 ring-1 ring-gray-100 shadow-[0_6px_18px_-12px_rgb(17_24_39/0.35)]">
        <button type="button" onClick={() => setYm(shiftYm(ym, -1))} className="icon-pop rounded-xl p-2 hover:bg-gray-100" aria-label={tr('الشهر الماضي')}><ChevronRight className="flip-ltr size-5" /></button>
        <span className="font-bold text-gray-800">{ymLabel(ym)}</span>
        <button type="button" onClick={() => setYm(shiftYm(ym, 1))} className="icon-pop rounded-xl p-2 hover:bg-gray-100" aria-label={tr('الشهر الجاي')}><ChevronLeft className="flip-ltr size-5" /></button>
      </div>
      {q.isLoading ? <Loading /> : q.error ? <ErrorBox error={q.error} /> : !q.data?.rows.length ? (
        <Card><Empty icon={<Users2 className="size-6" />} title={tr('ما في موظفين بهالشهر')} /></Card>
      ) : (
        <>
          <Card className="divide-y divide-gray-100">
            {q.data.rows.map((r) => (
              <button key={r.employee.id} type="button" disabled={me.readOnly} onClick={() => setOpen(r)} className="flex w-full items-center gap-3 p-3.5 text-start transition hover:bg-gray-50">
                <span className="icon-pop flex size-10 shrink-0 items-center justify-center rounded-2xl bg-sky-50 font-bold text-sky-700">{(r.employee.first_name[0] || '?').toUpperCase()}</span>
                <div className="min-w-0 flex-1">
                  <div className="truncate font-semibold text-gray-900">{r.employee.name}</div>
                  <div className="flex flex-wrap gap-x-3 text-xs text-gray-500">
                    <span><Clock className="me-0.5 inline size-3" />{r.month?.hours != null ? String(r.month.hours).replace('.', ',') : '—'}</span>
                    <span><Palmtree className="me-0.5 inline size-3" />{r.month?.vacation_days != null ? String(r.month.vacation_days).replace('.', ',') : '—'}</span>
                    <span><Stethoscope className="me-0.5 inline size-3" />{r.month?.sick_days != null ? String(r.month.sick_days).replace('.', ',') : '—'}</span>
                  </div>
                </div>
                {r.payslip ? <Badge tone="green">{tr('ورقة الراتب ✓')}</Badge> : <Badge tone="gray">{tr('بدون ورقة راتب')}</Badge>}
              </button>
            ))}
          </Card>
          <div className="mt-4 grid grid-cols-2 gap-2">
            <Button variant="secondary" icon={<Download className="size-5" />} onClick={() => downloadFrom(`/employees/month/${ym}/export.pdf?download=1`, `Stundenliste_${ym}.pdf`).catch((e) => toast(e.message, 'error'))}>PDF</Button>
            <Button variant="secondary" icon={<CalendarDays className="size-5" />} onClick={() => downloadFrom(`/employees/month/${ym}/export.csv`, `Stundenliste_${ym}.csv`).catch((e) => toast(e.message, 'error'))}>CSV</Button>
          </div>
          <p className="mt-3 px-1 text-xs leading-relaxed text-gray-500">{tr('هالقائمة بتوصل للمحاسب مع ملف الشهر، مع أوراق الرواتب.')}</p>
        </>
      )}
      {open && <MonthSheet ym={ym} row={open} onClose={() => setOpen(null)} />}
    </>
  );
}

function MonthSheet({ ym, row, onClose }: { ym: string; row: StaffMonthData['rows'][number]; onClose: () => void }) {
  const qc = useQueryClient();
  const { toast } = useUi();
  const m = row.month;
  const n = (v: number | null | undefined) => (v == null ? '' : String(v).replace('.', ','));
  const [f, setF] = useState({ hours: n(m?.hours), overtime: n(m?.overtime), vacation_days: n(m?.vacation_days), sick_days: n(m?.sick_days), bonus: m?.bonus_cents ? centsToInput(m.bonus_cents) : '', notes: m?.notes || '' });
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (!m && row.employee.weekly_hours) setF((x) => ({ ...x, hours: x.hours || String(Math.round(row.employee.weekly_hours! * 4.33 * 10) / 10).replace('.', ',') })); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const save = async () => {
    setBusy(true);
    try {
      const dot = (v: string) => v.replace(',', '.');
      await api(`/employees/${row.employee.id}/month/${ym}`, { method: 'PUT', body: { hours: dot(f.hours), overtime: dot(f.overtime), vacation_days: dot(f.vacation_days), sick_days: dot(f.sick_days), bonus: dot(f.bonus), notes: f.notes } });
      qc.invalidateQueries({ queryKey: ['staff-month', ym] });
      qc.invalidateQueries({ queryKey: ['employees'] });
      toast(tr('انحفظ'));
      onClose();
    } catch (e: any) { toast(e.message, 'error'); } finally { setBusy(false); }
  };
  const box = (k: keyof typeof f, label: string, icon: React.ReactNode) => (
    <Field label={<span className="inline-flex items-center gap-1">{icon}{label}</span>}><input className="field num" inputMode="decimal" value={f[k]} onChange={(e) => setF({ ...f, [k]: e.target.value })} /></Field>
  );
  return (
    <Sheet open onClose={onClose} title={`${row.employee.name} · ${ymLabel(ym)}`} footer={<Button block size="lg" icon={<Save className="size-5" />} loading={busy} onClick={save}>{tr('حفظ')}</Button>}>
      <div className="space-y-3 pt-1">
        <div className="grid grid-cols-2 gap-3">
          {box('hours', tr('ساعات الشغل'), <Clock className="size-3.5" />)}
          {box('overtime', tr('ساعات زيادة'), <Plus className="size-3.5" />)}
          {box('vacation_days', tr('أيام إجازة'), <Palmtree className="size-3.5" />)}
          {box('sick_days', tr('أيام مرض'), <Stethoscope className="size-3.5" />)}
        </div>
        <Field label={tr('مكافأة أو إضافة (اختياري)')}><input className="field num" inputMode="decimal" value={f.bonus} onChange={(e) => setF({ ...f, bonus: e.target.value })} placeholder="0,00" /></Field>
        <Field label={tr('ملاحظة للمحاسب')}><textarea className="field" rows={2} value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} /></Field>
        {row.payslip && <div className="rounded-xl bg-emerald-50 p-3 text-sm text-emerald-800">{tr('ورقة الراتب موجودة:')} <span className="num font-bold">{fmtEur(row.payslip.employer_cost_cents ?? row.payslip.gross_cents ?? 0)}</span></div>}
      </div>
    </Sheet>
  );
}
