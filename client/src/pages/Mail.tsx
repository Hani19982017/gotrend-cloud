import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Inbox, Send, Trash2, FileEdit, Archive, ShieldAlert, Folder as FolderIcon, Search, Paperclip, Reply, ReplyAll, Forward, PenSquare,
  ArrowRight, Download, Eye, MailOpen, RefreshCw, ReceiptText, X, Settings as SettingsIcon, ImageOff,
} from 'lucide-react';
import { api, ApiError, downloadFrom } from '../lib/api';
import type { MailFolder, MailList, MailMessage, MailAddress, Folder } from '../lib/types';
import { FOLDERS, fileSize, todayIso, parseAmount, currencySymbol } from '../lib/format';
import { Button, Card, Empty, ErrorBox, Field, IconButton, Loading, PageHeader, Sheet, cx, useUi, Chips } from '../components/ui';
import { tr, dateLocale } from '../lib/i18n';

const ROLE_ICON: Record<MailFolder['role'], React.ComponentType<{ className?: string }>> = {
  inbox: Inbox, sent: Send, drafts: FileEdit, archive: Archive, junk: ShieldAlert, trash: Trash2, other: FolderIcon,
};
const ROLE_LABEL: Record<MailFolder['role'], string> = {
  inbox: tr('الوارد'), sent: tr('المرسل'), drafts: tr('المسودات'), archive: tr('الأرشيف'), junk: tr('البريد المزعج'), trash: tr('المحذوفات'), other: '',
};
const folderName = (f: MailFolder) => ROLE_LABEL[f.role] || f.name;
const who = (list: MailAddress[]) => list.map((a) => a.name || a.address).join(', ') || '—';
const locale = dateLocale;

function shortDate(iso: string) {
  if (!iso) return '';
  const d = new Date(iso);
  const today = new Date();
  const same = d.toDateString() === today.toDateString();
  return new Intl.DateTimeFormat(locale, same ? { hour: '2-digit', minute: '2-digit' } : { day: 'numeric', month: 'short' }).format(d);
}
const longDate = (iso: string) => (iso ? new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(iso)) : '');

export type Compose = { mode: 'new' | 'reply' | 'replyAll' | 'forward'; folder?: string; uid?: number; to?: string; subject?: string; text?: string; signed?: boolean };

export default function MailPage() {
  const [sp, setSp] = useSearchParams();
  const folder = sp.get('folder') || 'INBOX';
  const uid = sp.get('uid') ? Number(sp.get('uid')) : null;
  const q = sp.get('q') || '';
  const page = Number(sp.get('page')) || 1;
  const [search, setSearch] = useState(q);
  const [compose, setCompose] = useState<Compose | null>(sp.get('to') ? { mode: 'new', to: sp.get('to') || '' } : null);
  const qc = useQueryClient();

  const list = useQuery<MailList>({
    queryKey: ['mail', 'list', folder, page, q],
    queryFn: () => api(`/mail/messages?${new URLSearchParams({ folder, page: String(page), ...(q ? { q } : {}) })}`),
    refetchInterval: 60_000,
    retry: false,
  });

  const setParam = (p: Record<string, string | null>) => {
    const next = new URLSearchParams(sp);
    for (const [k, v] of Object.entries(p)) (v === null ? next.delete(k) : next.set(k, v));
    setSp(next);
  };
  const refresh = () => {
    qc.invalidateQueries({ queryKey: ['mail'] });
    qc.invalidateQueries({ queryKey: ['mail-unread'] });
  };

  const notConfigured = list.error instanceof ApiError && list.error.status === 409;
  if (notConfigured) {
    return (
      <div className="animate-fade-up">
        <PageHeader title={tr('الإيميل')} />
        <Card>
          <Empty icon={<MailOpen className="size-6" />} title={tr('إيميل الشركة مو مربوط لسا')}
            text={tr('اربط info@go-trend-marketing.de مرة وحدة، وبعدها بتشوف الإيميلات هون وبتبعت الفواتير مباشرة من البرنامج.')}
            action={<Link to="/settings/email"><Button icon={<SettingsIcon className="size-5" />}>{tr('ربط الإيميل')}</Button></Link>} />
        </Card>
      </div>
    );
  }

  const folders = list.data?.folders || [];
  const items = list.data?.items || [];

  return (
    <div className="animate-fade-up">
      <PageHeader title={tr('الإيميل')} subtitle={list.data ? folderName(list.data.folder) : undefined}
        actions={<>
          <IconButton label={tr('تحديث')} onClick={refresh}><RefreshCw className={cx('size-5', list.isFetching && 'animate-spin')} /></IconButton>
          <Button size="sm" icon={<PenSquare className="size-4" />} onClick={() => setCompose({ mode: 'new' })}>{tr('رسالة جديدة')}</Button>
        </>} />

      <div className="flex gap-1.5 overflow-x-auto pb-3 scrollbar-none">
        {folders.filter((f) => f.role !== 'other' || f.total > 0).map((f) => {
          const Icon = ROLE_ICON[f.role];
          return (
            <button key={f.path} type="button" onClick={() => setParam({ folder: f.path, uid: null, page: null, q: null })}
              className={cx('group inline-flex shrink-0 items-center gap-1.5 rounded-full border px-3.5 py-2 text-sm font-semibold transition',
                f.path === folder ? 'border-brand-600 bg-brand-600 text-white' : 'border-gray-200 bg-white text-gray-700 hover:border-gray-300')}>
              <Icon className="icon-pop size-4" /> {folderName(f)}
              {f.unseen > 0 && f.role !== 'trash' && <span className={cx('num rounded-full px-1.5 text-[11px] leading-5', f.path === folder ? 'bg-white/25' : 'bg-rose-500 text-white')}>{f.unseen}</span>}
            </button>
          );
        })}
      </div>

      <div className="lg:grid lg:grid-cols-[minmax(0,22rem)_minmax(0,1fr)] lg:gap-5">
        <div className={cx(uid !== null && 'hidden lg:block')}>
          <form className="relative mb-3" onSubmit={(e) => { e.preventDefault(); setParam({ q: search.trim() || null, page: null, uid: null }); }}>
            <Search className="pointer-events-none absolute inset-y-0 start-3.5 my-auto size-4.5 text-gray-400" />
            <input className="field !ps-10" type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder={tr('دوّر بالإيميلات…')} />
          </form>
          {list.isLoading ? <Loading /> : list.error ? <ErrorBox error={list.error} /> : items.length === 0 ? (
            <Card><Empty icon={<Inbox className="size-6" />} title={q ? tr('ما لقيت شي') : tr('ما في رسائل هون')} /></Card>
          ) : (
            <Card className="divide-y divide-gray-100 overflow-hidden">
              {items.map((m) => (
                <button key={m.uid} type="button" onClick={() => setParam({ uid: String(m.uid) })}
                  className={cx('flex w-full items-start gap-3 px-3.5 py-3 text-start transition hover:bg-gray-50', uid === m.uid && 'bg-brand-50/70')}>
                  <span className={cx('mt-2 size-2 shrink-0 rounded-full', m.seen ? 'bg-transparent' : 'bg-brand-600')} />
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-2">
                      <span className={cx('min-w-0 flex-1 truncate text-[15px]', m.seen ? 'text-gray-700' : 'font-bold text-gray-900')} dir="auto">
                        {list.data?.folder.role === 'sent' || list.data?.folder.role === 'drafts' ? `${tr('إلى')}: ${who(m.to)}` : who(m.from)}
                      </span>
                      <span className="num shrink-0 text-xs text-gray-400">{shortDate(m.date)}</span>
                    </span>
                    <span className={cx('mt-0.5 flex items-center gap-1.5 text-sm', m.seen ? 'text-gray-500' : 'font-semibold text-gray-800')}>
                      {m.answered && <Reply className="size-3.5 shrink-0 text-gray-400" />}
                      <span className="truncate" dir="auto">{m.subject || tr('(بدون موضوع)')}</span>
                      {m.attachment && <Paperclip className="size-3.5 shrink-0 text-gray-400" />}
                    </span>
                  </span>
                </button>
              ))}
            </Card>
          )}
          {list.data && list.data.pages > 1 && (
            <div className="mt-3 flex items-center justify-between text-sm">
              <Button size="sm" variant="secondary" disabled={page <= 1} onClick={() => setParam({ page: String(page - 1), uid: null })}>{tr('الأحدث')}</Button>
              <span className="num text-gray-500">{page} / {list.data.pages}</span>
              <Button size="sm" variant="secondary" disabled={page >= list.data.pages} onClick={() => setParam({ page: String(page + 1), uid: null })}>{tr('الأقدم')}</Button>
            </div>
          )}
        </div>

        <div className={cx(!uid && 'hidden lg:block')}>
          {uid ? (
            <MessageView key={`${folder}#${uid}`} folder={folder} uid={uid} isTrash={list.data?.folder.role === 'trash'}
              onBack={() => setParam({ uid: null })} onCompose={setCompose} onChanged={refresh} />
          ) : (
            <Card className="hidden h-64 items-center justify-center text-sm text-gray-400 lg:flex">{tr('اختار رسالة لتقراها')}</Card>
          )}
        </div>
      </div>

      {compose && <ComposeSheet c={compose} onClose={() => setCompose(null)} onSent={refresh} />}
    </div>
  );
}

function MessageView({ folder, uid, isTrash, onBack, onCompose, onChanged }: {
  folder: string; uid: number; isTrash: boolean; onBack: () => void; onCompose: (c: Compose) => void; onChanged: () => void;
}) {
  const { toast, confirm } = useUi();
  const qc = useQueryClient();
  const m = useQuery<MailMessage>({ queryKey: ['mail', 'msg', folder, uid], queryFn: () => api(`/mail/message?folder=${encodeURIComponent(folder)}&uid=${uid}`), staleTime: 5 * 60_000 });
  const [saveAtt, setSaveAtt] = useState<MailMessage['attachments'][number] | null>(null);

  useEffect(() => {
    if (m.data) {
      qc.invalidateQueries({ queryKey: ['mail', 'list'] });
      qc.invalidateQueries({ queryKey: ['mail-unread'] });
    }
  }, [m.data?.uid]); // eslint-disable-line react-hooks/exhaustive-deps

  if (m.isLoading) return <Loading />;
  if (m.error || !m.data) return <><Button variant="ghost" size="sm" onClick={onBack} icon={<ArrowRight className="flip-ltr size-4" />}>{tr('رجوع')}</Button><ErrorBox error={m.error} /></>;
  const msg = m.data;
  const base = `/api/mail/attachment?folder=${encodeURIComponent(folder)}&uid=${uid}`;

  const trash = async () => {
    if (!(await confirm({ title: tr('حذف الرسالة؟'), text: tr('بتروح على مجلد المحذوفات بالإيميل، وفيك ترجّعها من هناك.'), confirm: tr('حذف'), danger: true }))) return;
    try {
      await api('/mail/trash', { body: { folder, uid } });
      toast(tr('انحذفت الرسالة'));
      onChanged();
      onBack();
    } catch (e: any) {
      toast(e.message, 'error');
    }
  };
  const unread = async () => {
    await api('/mail/flags', { body: { folder, uid, seen: false } }).catch(() => null);
    onChanged();
    onBack();
  };

  return (
    <Card className="overflow-hidden">
      <div className="flex items-center gap-1 border-b border-gray-100 px-2 py-1.5">
        <IconButton label={tr('رجوع')} onClick={onBack} className="lg:hidden"><ArrowRight className="flip-ltr size-5" /></IconButton>
        <IconButton label={tr('رد')} onClick={() => onCompose({ mode: 'reply', folder, uid })}><Reply className="size-5" /></IconButton>
        <IconButton label={tr('رد على الكل')} onClick={() => onCompose({ mode: 'replyAll', folder, uid })}><ReplyAll className="size-5" /></IconButton>
        <IconButton label={tr('إعادة توجيه')} onClick={() => onCompose({ mode: 'forward', folder, uid })}><Forward className="size-5" /></IconButton>
        <span className="flex-1" />
        <IconButton label={tr('علّمها غير مقروءة')} onClick={unread}><MailOpen className="size-5" /></IconButton>
        {!isTrash && <IconButton label={tr('حذف')} onClick={trash} className="text-red-600 hover:bg-red-50"><Trash2 className="size-5" /></IconButton>}
      </div>
      <div className="px-4 pt-4">
        <h2 className="text-lg font-bold leading-snug text-gray-900" dir="auto">{msg.subject || tr('(بدون موضوع)')}</h2>
        <div className="mt-2 text-sm">
          <div className="font-semibold text-gray-800" dir="auto">{who(msg.from)} <span className="font-normal text-gray-400" dir="ltr">{msg.from[0]?.address && `<${msg.from[0].address}>`}</span></div>
          <div className="text-xs text-gray-500" dir="auto">{tr('إلى')}: {who(msg.to)}{msg.cc.length > 0 && <> · {tr('نسخة')}: {who(msg.cc)}</>}</div>
          <div className="num mt-0.5 text-xs text-gray-400">{longDate(msg.date)}</div>
        </div>
      </div>
      {msg.attachments.length > 0 && (
        <div className="flex flex-wrap gap-2 px-4 pt-3">
          {msg.attachments.map((a) => {
            const isImg = /^image\/(png|jpe?g|gif|webp)$/i.test(a.contentType);
            const receiptable = isImg || /pdf/i.test(a.contentType);
            return (
              <div key={a.index} className="flex items-center gap-1 rounded-xl border border-gray-200 bg-gray-50 py-1 ps-3 pe-1 text-sm">
                <Paperclip className="size-3.5 shrink-0 text-gray-400" />
                <span className="max-w-[12rem] truncate font-semibold" dir="ltr">{a.filename || 'anhang'}</span>
                <span className="text-xs text-gray-400">{fileSize(a.size)}</span>
                {isImg && <a className="flex size-8 items-center justify-center rounded-lg text-gray-600 hover:bg-white" href={`${base}&index=${a.index}&view=1`} target="_blank" rel="noreferrer" aria-label={tr('عرض')}><Eye className="size-4" /></a>}
                <button type="button" className="flex size-8 items-center justify-center rounded-lg text-gray-600 hover:bg-white" aria-label={tr('تحميل')}
                  onClick={() => downloadFrom(`/mail/attachment?folder=${encodeURIComponent(folder)}&uid=${uid}&index=${a.index}`, a.filename || 'anhang').catch((e) => toast(e.message, 'error'))}><Download className="size-4" /></button>
                {receiptable && <button type="button" onClick={() => setSaveAtt(a)} className="flex h-8 items-center gap-1 rounded-lg bg-brand-50 px-2 text-xs font-bold text-brand-700 hover:bg-brand-100"><ReceiptText className="size-3.5" /> {tr('حفظ كإيصال')}</button>}
              </div>
            );
          })}
        </div>
      )}
      {msg.blockedImages > 0 && <div className="mx-4 mt-3 flex items-center gap-1.5 rounded-xl bg-gray-50 px-3 py-2 text-xs text-gray-500"><ImageOff className="size-3.5" /> {tr('{0} صورة من الإنترنت ما انعرضت (حماية من التتبع)', [msg.blockedImages])}</div>}
      <div className="p-4">
        {msg.html ? <HtmlBody html={msg.html} /> : <pre className="whitespace-pre-wrap break-words font-sans text-[15px] leading-relaxed text-gray-800" dir="auto">{msg.text}</pre>}
      </div>
      {saveAtt && <SaveAsEntry folder={folder} uid={uid} msg={msg} att={saveAtt} onClose={() => setSaveAtt(null)} />}
    </Card>
  );
}

function HtmlBody({ html }: { html: string }) {
  const ref = useRef<HTMLIFrameElement>(null);
  const [h, setH] = useState(320);
  const doc = useMemo(() => `<!doctype html><html><head><meta charset="utf-8"><base target="_blank"><style>
    html,body{margin:0;padding:0;background:#fff;color:#111827;font:15px/1.55 system-ui,-apple-system,'Segoe UI',sans-serif;word-wrap:break-word;overflow-wrap:anywhere}
    img{max-width:100%;height:auto} table{max-width:100%} a{color:#0063f1} blockquote{margin:0 0 0 6px;padding-left:10px;border-left:3px solid #e5e7eb;color:#4b5563}
  </style></head><body dir="auto">${html}</body></html>`, [html]);
  const measure = () => {
    const b = ref.current?.contentDocument?.documentElement;
    if (b) setH(Math.min(4000, Math.max(120, b.scrollHeight + 8)));
  };
  return <iframe ref={ref} title="mail" sandbox="allow-popups allow-popups-to-escape-sandbox allow-same-origin" srcDoc={doc} onLoad={measure} className="w-full rounded-xl border-0" style={{ height: h }} />;
}

const ENTRY_TARGETS: Folder[] = ['purchase', 'subscription', 'other', 'income', 'loan'];

function SaveAsEntry({ folder, uid, msg, att, onClose }: { folder: string; uid: number; msg: MailMessage; att: MailMessage['attachments'][number]; onClose: () => void }) {
  const { toast } = useUi();
  const qc = useQueryClient();
  const nav = useNavigate();
  const [f, setF] = useState({ entryFolder: 'purchase' as Folder, date: msg.date ? msg.date.slice(0, 10) : todayIso(), vendor: msg.from[0]?.name || msg.from[0]?.address?.split('@')[1] || '', amount: '', notes: '' });
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    try {
      const r = await api<{ entry: { id: number } }>('/mail/attachment-to-entry', {
        body: { folder, uid, index: att.index, entryFolder: f.entryFolder, date: f.date, vendor: f.vendor, amount: parseAmount(f.amount) ?? 0, description: msg.subject, notes: f.notes },
      });
      qc.invalidateQueries({ queryKey: ['month'] });
      toast(tr('انحفظ بالشهر — كمّل التفاصيل'));
      nav(`/entry/${r.entry.id}`);
    } catch (e: any) {
      toast(e.message, 'error');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Sheet open onClose={onClose} title={tr('حفظ المرفق كإيصال')} footer={<Button block loading={busy} onClick={save} icon={<ReceiptText className="size-5" />}>{tr('حفظ بالشهر')}</Button>}>
      <div className="space-y-3.5 pt-1">
        <div className="flex items-center gap-2 rounded-xl bg-gray-50 px-3 py-2 text-sm"><Paperclip className="size-4 text-gray-400" /><span className="truncate font-semibold" dir="ltr">{att.filename}</span></div>
        <Field label={tr('المجلد')} group>
          <Chips value={f.entryFolder} onChange={(v) => setF({ ...f, entryFolder: v })} options={FOLDERS.filter((x) => ENTRY_TARGETS.includes(x.key)).map((x) => ({ value: x.key, label: x.short }))} />
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label={tr('التاريخ')}><input type="date" className="field" value={f.date} onChange={(e) => setF({ ...f, date: e.target.value })} /></Field>
          <Field label={`${tr('المبلغ')} ${currencySymbol()}`}><input className="field num text-left" dir="ltr" inputMode="decimal" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} placeholder="0,00" /></Field>
        </div>
        <Field label={f.entryFolder === 'income' ? tr('العميل') : f.entryFolder === 'loan' ? tr('من مين القرض؟') : tr('من وين؟ (المتجر / الشركة)')}>
          <input className="field" dir="auto" value={f.vendor} onChange={(e) => setF({ ...f, vendor: e.target.value })} />
        </Field>
        <Field label={tr('ملاحظة للمحاسب')}><textarea className="field" rows={2} value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} /></Field>
      </div>
    </Sheet>
  );
}

type Draft = { to: string; cc: string; subject: string; text: string; attachments: { index: number; filename: string; size: number }[] };

export function ComposeSheet({ c, onClose, onSent }: { c: Compose; onClose: () => void; onSent?: () => void }) {
  const { toast, confirm } = useUi();
  const [d, setD] = useState<Draft>({ to: c.to || '', cc: '', subject: c.subject || '', text: c.text || '', attachments: [] });
  const [keep, setKeep] = useState<number[]>([]);
  const [files, setFiles] = useState<File[]>([]);
  const [loading, setLoading] = useState(c.mode !== 'new');
  const [busy, setBusy] = useState(false);
  const [showCc, setShowCc] = useState(false);

  useEffect(() => {
    if (c.mode === 'new' || !c.folder || !c.uid) return;
    api<Draft>(`/mail/draft?${new URLSearchParams({ mode: c.mode, folder: c.folder, uid: String(c.uid) })}`)
      .then((r) => { setD(r); setKeep(r.attachments.map((a) => a.index)); if (r.cc) setShowCc(true); })
      .catch((e) => toast(e.message, 'error'))
      .finally(() => setLoading(false));
  }, [c]); // eslint-disable-line react-hooks/exhaustive-deps

  const title = { new: tr('رسالة جديدة'), reply: tr('رد'), replyAll: tr('رد على الكل'), forward: tr('إعادة توجيه') }[c.mode];

  const close = async () => {
    const dirty = c.mode === 'new' ? Boolean(d.to || d.subject || d.text.trim() || files.length) : false;
    if (dirty && !(await confirm({ title: tr('تسكير بدون إرسال؟'), text: tr('الرسالة ما رح تنحفظ.'), confirm: tr('تسكير'), danger: true }))) return;
    onClose();
  };

  const send = async () => {
    if (!d.to.trim()) return toast(tr('اكتب لمين بدك تبعت'), 'error');
    if (!d.subject.trim()) return toast(tr('اكتب موضوع الإيميل'), 'error');
    setBusy(true);
    try {
      const fd = new FormData();
      fd.append('to', d.to);
      fd.append('cc', d.cc);
      fd.append('subject', d.subject);
      fd.append('text', d.text);
      if ((c.mode === 'reply' || c.mode === 'replyAll') && c.folder && c.uid) { fd.append('replyFolder', c.folder); fd.append('replyUid', String(c.uid)); }
      if (c.mode === 'forward' && c.folder && c.uid) { fd.append('forwardFolder', c.folder); fd.append('forwardUid', String(c.uid)); fd.append('forwardKeep', keep.join(',')); }
      for (const f of files) fd.append('files', f);
      if (c.signed) fd.append('noSignature', '1');
      const r = await api<{ savedToSent: boolean }>('/mail/send', { form: fd });
      toast(r.savedToSent ? tr('انبعت الإيميل ✓') : tr('انبعت الإيميل (بس ما انحفظت نسخة بالمرسل)'), r.savedToSent ? 'success' : 'info');
      onSent?.();
      onClose();
    } catch (e: any) {
      toast(e.message, 'error');
    } finally {
      setBusy(false);
    }
  };

  const pick = () => {
    const input = document.createElement('input');
    input.type = 'file';
    input.multiple = true;
    input.onchange = () => setFiles((p) => [...p, ...Array.from(input.files || [])].slice(0, 10));
    input.click();
  };

  return (
    <Sheet open wide onClose={close} title={title}
      footer={<div className="flex gap-2">
        <Button variant="secondary" onClick={pick} icon={<Paperclip className="size-4.5" />} className="shrink-0">{tr('إرفاق')}</Button>
        <Button block loading={busy} disabled={loading} onClick={send} icon={<Send className="size-4.5" />}>{tr('إرسال')}</Button>
      </div>}>
      {loading ? <Loading /> : (
        <div className="space-y-3 pt-1">
          <Field label={tr('إلى')} hint={!showCc ? <button type="button" className="font-semibold text-brand-600" onClick={() => setShowCc(true)}>{tr('+ نسخة (CC)')}</button> : undefined}>
            <input className="field" dir="ltr" type="text" inputMode="email" autoComplete="email" value={d.to} onChange={(e) => setD({ ...d, to: e.target.value })} placeholder="name@firma.de" />
          </Field>
          {showCc && <Field label={tr('نسخة (CC)')}><input className="field" dir="ltr" value={d.cc} onChange={(e) => setD({ ...d, cc: e.target.value })} /></Field>}
          <Field label={tr('الموضوع')}><input className="field" dir="auto" value={d.subject} onChange={(e) => setD({ ...d, subject: e.target.value })} /></Field>
          <Field label={tr('الرسالة')} hint={c.signed ? undefined : tr('التوقيع من الإعدادات بينضاف تلقائياً تحت الرسالة')}>
            <textarea className="field min-h-[14rem]" dir="auto" rows={10} value={d.text} onChange={(e) => setD({ ...d, text: e.target.value })} />
          </Field>
          {(d.attachments.length > 0 || files.length > 0) && (
            <div className="flex flex-wrap gap-2">
              {d.attachments.map((a) => (
                <label key={`o${a.index}`} className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-gray-200 px-3 py-1.5 text-sm">
                  <input type="checkbox" checked={keep.includes(a.index)} onChange={(e) => setKeep((k) => (e.target.checked ? [...k, a.index] : k.filter((x) => x !== a.index)))} />
                  <span className="max-w-[12rem] truncate" dir="ltr">{a.filename}</span>
                </label>
              ))}
              {files.map((f, i) => (
                <span key={`n${i}`} className="inline-flex items-center gap-1 rounded-xl bg-gray-100 py-1.5 ps-3 pe-1 text-sm">
                  <Paperclip className="size-3.5 text-gray-400" /><span className="max-w-[12rem] truncate" dir="ltr">{f.name}</span>
                  <button type="button" aria-label={tr('شيل')} onClick={() => setFiles((x) => x.filter((_, j) => j !== i))} className="flex size-6 items-center justify-center rounded-full hover:bg-gray-200"><X className="size-3.5" /></button>
                </span>
              ))}
            </div>
          )}
        </div>
      )}
    </Sheet>
  );
}
