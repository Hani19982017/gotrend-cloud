// The alarm card: a reminder came due while the app is open. Rings with the chosen ringtone until "OK", snooze or
// open (a minute at most), vibrates on phones that can.
import React, { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { BellRing, Clock, ExternalLink, Volume2 } from 'lucide-react';
import { Button } from './ui';
import { tr } from '../lib/i18n';
import { audioReady, onAlarm, playRingtone, snooze, unlockAudio, type Alarm } from '../lib/alarm';

export default function AlarmOverlay() {
  const [queue, setQueue] = useState<Alarm[]>([]);
  const [silent, setSilent] = useState(false);
  const stop = useRef<() => void>(() => {});
  const nav = useNavigate();
  const current = queue[0];

  useEffect(() => onAlarm((a) => setQueue((q) => (q.some((x) => x.key === a.key) ? q : [...q, a]))), []);

  useEffect(() => {
    if (!current) return;
    stop.current = playRingtone(undefined, true);
    setSilent(!audioReady());
    try { navigator.vibrate?.([500, 200, 500, 200, 900]); } catch { /* no vibration here */ }
    return () => {
      stop.current();
      try { navigator.vibrate?.(0); } catch { /* fine */ }
    };
  }, [current]);

  if (!current) return null;
  const next = () => setQueue((q) => q.slice(1));
  const sound = () => {
    unlockAudio();
    stop.current();
    stop.current = playRingtone(undefined, true);
    setSilent(false);
  };

  return (
    <div className="fixed inset-0 z-[95] flex items-end justify-center bg-gray-950/55 p-4 backdrop-blur-sm sm:items-center" role="alertdialog" aria-modal="true" aria-label={current.title}>
      <div className="w-full max-w-sm animate-fade-up rounded-3xl bg-white p-6 text-center shadow-2xl">
        <div className="mx-auto mb-3 flex size-16 items-center justify-center rounded-full bg-brand-50 text-brand-600">
          <BellRing className="size-8 animate-[wiggle_0.9s_ease-in-out_infinite]" />
        </div>
        <div className="text-lg font-bold text-gray-900" dir="auto">{current.title}</div>
        {current.body && <p className="mt-1 text-[15px] leading-relaxed text-gray-600" dir="auto">{current.body}</p>}
        {silent && (
          <button type="button" onClick={sound} className="mx-auto mt-3 flex items-center gap-1.5 rounded-xl bg-amber-50 px-3 py-2 text-sm font-semibold text-amber-800">
            <Volume2 className="size-4" /> {tr('اضغط لتسمع الرنة')}
          </button>
        )}
        <div className="mt-5 grid gap-2">
          <Button block onClick={next}>{tr('تمام')}</Button>
          <div className="grid grid-cols-2 gap-2">
            <Button variant="secondary" icon={<Clock className="size-4.5" />} onClick={() => { snooze(current, 10); next(); }}>{tr('بعد ١٠ دقايق')}</Button>
            <Button variant="secondary" icon={<ExternalLink className="size-4.5" />} disabled={!current.url} onClick={() => { const u = current.url; next(); if (u) nav(u); }}>{tr('افتح')}</Button>
          </div>
        </div>
      </div>
    </div>
  );
}
