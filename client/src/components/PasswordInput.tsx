import React, { useState } from 'react';
import { Eye, EyeOff } from 'lucide-react';
import { cx } from './ui';
import { tr } from '../lib/i18n';

/** A password field with an eye to show what was typed (every password field of the app is this one). */
export default function PasswordInput({ className, ...rest }: Omit<React.InputHTMLAttributes<HTMLInputElement>, 'type'>) {
  const [show, setShow] = useState(false);
  return (
    <div className="relative" dir="ltr">
      <input {...rest} type={show ? 'text' : 'password'} dir="ltr" className={cx('field !pr-12', className)} autoCapitalize="off" autoCorrect="off" spellCheck={false} />
      <button type="button" tabIndex={-1} onClick={() => setShow((v) => !v)} aria-label={show ? tr('خبّي كلمة السر') : tr('فرجيني كلمة السر')} aria-pressed={show}
        className="group absolute inset-y-0 right-0 flex w-12 items-center justify-center rounded-r-xl text-gray-400 transition hover:text-brand-600">
        {show ? <EyeOff className="icon-pop size-5" /> : <Eye className="icon-pop size-5" />}
      </button>
    </div>
  );
}
