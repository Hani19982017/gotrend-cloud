import React from 'react';
import { Link } from 'react-router-dom';
import { FileText, AlertTriangle, Paperclip, HandCoins, StickyNote } from 'lucide-react';
import type { Entry } from '../lib/types';
import { fmtDate, fmtDayMonth, methodLabel } from '../lib/format';
import { Money, cx } from './ui';
import { tr } from '../lib/i18n';

export function Thumb({ entry, className }: { entry: Entry; className?: string }) {
  const f = entry.files[0];
  if (!f && entry.folder === 'loan') {
    return (
      <div className={cx('flex size-12 shrink-0 items-center justify-center rounded-xl bg-teal-50 text-teal-600', className)}>
        <HandCoins className="size-5" />
      </div>
    );
  }
  if (!f) {
    return (
      <div className={cx('flex size-12 shrink-0 items-center justify-center rounded-xl bg-amber-50 text-amber-500', className)}>
        <AlertTriangle className="size-5" />
      </div>
    );
  }
  if (f.mime.startsWith('image/') && !f.mime.includes('hei')) {
    return <img src={`/api/files/${f.id}`} alt="" loading="lazy" className={cx('size-12 shrink-0 rounded-xl object-cover ring-1 ring-gray-200', className)} />;
  }
  return (
    <div className={cx('flex size-12 shrink-0 items-center justify-center rounded-xl bg-red-50 text-red-500', className)}>
      <FileText className="size-5" />
    </div>
  );
}

export default function EntryRow({ entry, income }: { entry: Entry; income?: boolean }) {
  return (
    <Link to={`/entry/${entry.id}`} className="flex items-center gap-3 p-3.5 transition hover:bg-gray-50 active:bg-gray-100">
      <Thumb entry={entry} />
      <div className="min-w-0 flex-1">
        <div className="truncate font-semibold text-gray-900">{entry.vendor || entry.description || tr('بدون اسم')}</div>
        <div className="flex items-center gap-1.5 text-xs text-gray-500">
          <span>{fmtDayMonth(entry.date)}</span>
          {entry.folder === 'loan' ? (
            <><span>·</span><span>{entry.loan_kind === 'repaid' ? tr('دفعة رجعت') : tr('قرض مستلم')}</span>{entry.due_date && <><span>·</span><span>{tr('لغاية {0}', [fmtDate(entry.due_date)])}</span></>}</>
          ) : entry.folder !== 'bank' && <><span>·</span><span>{methodLabel(entry.payment_method)}</span></>}
          {entry.files.length > 1 && <><span>·</span><Paperclip className="size-3" /><span className="num">{entry.files.length}</span></>}
          {!entry.files.length && entry.folder !== 'loan' && <span className="font-semibold text-amber-600">{tr('· بدون إيصال')}</span>}
          {entry.notes?.trim() && <StickyNote className="size-3.5 text-amber-500" aria-label={tr('في ملاحظة للمحاسب')} />}
        </div>
      </div>
      {entry.amount_cents > 0 && <Money cents={entry.loan_kind === 'repaid' ? -entry.amount_cents : entry.amount_cents} className={cx('font-bold', income ? 'text-emerald-700' : entry.folder === 'loan' ? 'text-teal-700' : 'text-gray-900')} />}
    </Link>
  );
}
