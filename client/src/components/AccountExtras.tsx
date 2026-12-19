import React, { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Bell, Mail, Trash2, Send, Music, Volume2, VolumeX, Check } from 'lucide-react';
import { api, downloadFrom } from '../lib/api';
import type { AuthState } from '../lib/types';
import { Button, Card, Field, Sheet, cx, useAsync, useUi } from './ui';
import { tr } from '../lib/i18n';
import { NotifyCard } from '../pages/Reminders';
import { isNative, nativeAlarmsAllowed, syncNativeAlarms } from '../lib/native';
import { pushState, disablePush, type PushState } from '../lib/push';
import { RINGTONES, playRingtone, ringtone, setRingtone, unlockAudio, type RingtoneId } from '../lib/alarm';
import { stopDeviceNotifications } from '../lib/session';
import PasswordInput from './PasswordInput';

/** Settings → Notifications: phone alarms / browser push, test, ringtone, morning e-mail. */
export function NotificationSettings() {
  const qc = useQueryClient();
  const { run, busy } = useAsync();
  const { toast } = useUi();
  const s = useQuery<{ digest: boolean; emailReady: boolean }>({ queryKey: ['notify-settings'], queryFn: () => api('/notifications/settings') });
  const [state, setState] = useState<PushState | 'native-on' | 'native-off' | null>(null);
  const [tone, setTone] = useState<RingtoneId>(ringtone());
  useEffect(() => {
    if (isNative()) nativeAlarmsAllowed().then((ok) => setState(ok ? 'native-on' : 'native-off'));
    else pushState().then(setState);
  }, []);
  const test = () => run(async () => {
    if (isNative()) {
      await syncNativeAlarms();
      toast(tr('التنبيهات على التلفون محدّثة'));
    } else {
      const r = await api<{ devices: number }>('/push/test', { method: 'POST' });
      toast(r.devices ? tr('انبعت إشعار تجربة لـ {0} جهاز', [r.devices]) : tr('ما في جهاز مفعّل عليه الإشعارات'), r.devices ? 'success' : 'error');
    }
  });
  const toggleDigest = (v: boolean) => run(async () => {
    await api('/notifications/settings', { method: 'PUT', body: { digest: v } });
    qc.invalidateQueries({ queryKey: ['notify-settings'] });
  }, tr('انحفظ'));
  const pickTone = (id: RingtoneId) => {
    unlockAudio();
    setTone(id);
    setRingtone(id);
    playRingtone(id);
  };
  const on = state === 'on' || state === 'native-on';
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent : '';
  const blockedHelp = /iphone|ipad/i.test(ua)
    ? tr('آيفون: الإعدادات ← الإشعارات ← NIVO SMART ← اسمح بالإشعارات.')
    : /android/i.test(ua)
      ? tr('أندرويد: اضغط على القفل 🔒 جنب عنوان الموقع ← الأذونات ← الإشعارات ← اسمح. أو من إعدادات التلفون ← التطبيقات ← Chrome ← الإشعارات.')
      : tr('بالكمبيوتر: اضغط على القفل 🔒 جنب عنوان الموقع ← الإشعارات ← اسمح، وبعدين حدّث الصفحة.');
  return (
    <div className="space-y-4">
      <NotifyCard />
      {state === 'denied' && (
        <Card className="space-y-1.5 border-amber-200 bg-amber-50/60 p-4 text-sm text-amber-900">
          <div className="font-bold">{tr('الإشعارات ممنوعة على هالجهاز')}</div>
          <p className="leading-relaxed">{blockedHelp}</p>
        </Card>
      )}
      {on && (
        <Card className="flex flex-wrap items-center gap-3 p-4">
          <span className="flex size-11 shrink-0 items-center justify-center rounded-2xl bg-emerald-50 text-emerald-600"><Bell className="size-5.5" /></span>
          <div className="min-w-0 flex-1">
            <div className="font-bold">{tr('التنبيهات شغالة على هالجهاز')}</div>
            <div className="text-sm text-gray-500">{tr('بتوصلك بوقت المواعيد، يوم استحقاق الفواتير، وقبل آخر يوم لإلغاء العقود.')}</div>
          </div>
          <div className="flex gap-2">
            <Button size="sm" variant="soft" loading={busy} icon={<Send className="size-4" />} onClick={test}>{tr('جرّب')}</Button>
            {!isNative() && <Button size="sm" variant="ghost" onClick={() => disablePush().then(setState)}>{tr('وقّف')}</Button>}
          </div>
        </Card>
      )}
      {!isNative() && (
        <Card className="space-y-3 p-4">
          <div className="flex items-center gap-3">
            <span className="flex size-11 shrink-0 items-center justify-center rounded-2xl bg-brand-50 text-brand-600"><Music className="size-5.5" /></span>
            <div className="min-w-0 flex-1">
              <div className="font-bold">{tr('نغمة الرنين')}</div>
              <div className="text-sm text-gray-500">{tr('بترن والبرنامج مفتوح. ولما يكون مسكّر، الإشعار بيجي بصوت التلفون نفسه.')}</div>
            </div>
          </div>
          <div className="grid grid-cols-2 gap-2 min-[420px]:grid-cols-3">
            {RINGTONES.map((id) => (
              <button key={id} type="button" onClick={() => pickTone(id)} aria-pressed={tone === id}
                className={cx('flex min-h-12 items-center gap-2 rounded-xl px-3 py-2 text-start text-sm font-semibold ring-1 transition',
                  tone === id ? 'bg-brand-50 text-brand-700 ring-2 ring-brand-600' : 'bg-white text-gray-800 ring-gray-200 hover:bg-gray-50')}>
                {id === 'none' ? <VolumeX className="size-4.5 shrink-0" /> : <Volume2 className="size-4.5 shrink-0" />}
                <span className="min-w-0 leading-tight">{toneLabel(id)}</span>
                {tone === id && <Check className="ms-auto size-4 shrink-0" />}
              </button>
            ))}
          </div>
          <p className="text-xs text-gray-500">{tr('كبسة على النغمة بتسمّعك ياها.')}</p>
        </Card>
      )}
      <Card className="flex flex-wrap items-center gap-3 p-4">
        <span className="flex size-11 shrink-0 items-center justify-center rounded-2xl bg-sky-50 text-sky-600"><Mail className="size-5.5" /></span>
        <div className="min-w-0 flex-1">
          <div className="font-bold">{tr('إيميل الصبح')}</div>
          <div className="text-sm text-gray-500">{s.data?.emailReady === false ? tr('إرسال الإيميلات مو مفعّل على الخادم لسا.') : tr('كل يوم الساعة ٧ إيميل فيه اللي عليك اليوم والمتأخر (بس إذا في شي).')}</div>
        </div>
        <label className="inline-flex cursor-pointer items-center gap-2">
          <input type="checkbox" className="size-5 accent-brand-600" checked={!!s.data?.digest} disabled={busy || !s.data} onChange={(e) => toggleDigest(e.target.checked)} />
        </label>
      </Card>
    </div>
  );
}

function toneLabel(id: RingtoneId) {
  return {
    classic: tr('رنة التلفون'),
    bell: tr('جرس'),
    digital: tr('منبّه رقمي'),
    chime: tr('نغمة ناعمة'),
    pulse: tr('نبضات'),
    none: tr('بدون صوت'),
  }[id];
}

/** Settings → Account: delete the whole company (owner only). Apple requires this inside the app. */
export function DeleteAccountCard() {
  const auth = useQuery<AuthState>({ queryKey: ['auth'], queryFn: () => api('/auth/state') });
  const { run, busy } = useAsync();
  const [open, setOpen] = useState(false);
  const [f, setF] = useState({ password: '', confirm: '' });
  if (auth.data?.user?.role !== 'owner') return null;
  const del = () => run(async () => {
    // the word was typed in the screen's language and checked above; the server knows it in three languages
    await api('/auth/delete-account', { body: { password: f.password, confirm: 'DELETE' } });
    await stopDeviceNotifications();
    window.location.href = '/login';
  });
  return (
    <Card className="border-red-100 p-4">
      <div className="text-[15px] font-bold text-red-700">{tr('حذف الحساب')}</div>
      <p className="mt-1 text-sm text-gray-600">{tr('بينحذف حساب الشركة مع كل الإيصالات والفواتير والمستندات والمستخدمين، والاشتراك بيتلغى. ما في رجعة.')}</p>
      <div className="mt-3 flex flex-wrap gap-2">
        <Button size="sm" variant="secondary" onClick={() => downloadFrom('/backup', 'NIVO_Sicherung.zip')}>{tr('نزّل نسخة أول')}</Button>
        <Button size="sm" variant="danger" icon={<Trash2 className="size-4" />} onClick={() => setOpen(true)}>{tr('حذف الحساب')}</Button>
      </div>
      <Sheet open={open} onClose={() => setOpen(false)} title={tr('حذف الحساب نهائياً؟')}
        footer={<Button block variant="danger" loading={busy} disabled={!f.password || f.confirm.trim() !== tr('حذف')} onClick={del}>{tr('احذف كل شي')}</Button>}>
        <div className="space-y-3.5 pt-1">
          <p className="text-sm text-gray-600">{tr('القانون بيطلب تحتفظ بالفواتير والإيصالات لسنين. نزّل نسخة كاملة قبل الحذف.')}</p>
          <Field label={tr('كلمة السر')}><PasswordInput autoComplete="current-password" value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} /></Field>
          <Field label={tr('اكتب «{0}» للتأكيد', [tr('حذف')])}><input className="field" value={f.confirm} onChange={(e) => setF({ ...f, confirm: e.target.value })} /></Field>
        </div>
      </Sheet>
    </Card>
  );
}
