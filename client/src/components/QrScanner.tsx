// Reads the code that hangs at a work site: the camera opens inside the app, the code is found in the live picture.
// (The same code opens the app when it is scanned with the phone's own camera — see /t/s/:token.)
import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { X, CameraOff, ScanLine } from 'lucide-react';
import { lockScroll } from './ui';
import { tr } from '../lib/i18n';

/** The site key inside a scanned text (the link on the code ends in /t/s/<key>). */
export function siteTokenOf(text: string): string | null {
  const m = /\/t\/s\/([A-Za-z0-9_-]{8,40})\b/.exec(text.trim());
  return m ? m[1] : null;
}

type Detector = { detect(src: CanvasImageSource): Promise<{ rawValue: string }[]> };

export default function QrScanner({ onCode, onClose }: { onCode: (token: string) => void; onClose: () => void }) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [phase, setPhase] = useState<'starting' | 'live' | 'blocked'>('starting');
  const [wrong, setWrong] = useState(false);
  const found = useRef(false);
  // (the parent may hand over a new function on every render: the camera must not restart for that)
  const report = useRef(onCode);
  report.current = onCode;

  useEffect(() => lockScroll(), []);

  useEffect(() => {
    let cancelled = false;
    let stream: MediaStream | null = null;
    let timer = 0;
    (async () => {
      try {
        if (!navigator.mediaDevices?.getUserMedia) throw new Error('no camera');
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 } }, audio: false });
        if (cancelled) return stream.getTracks().forEach((t) => t.stop());
        const v = videoRef.current!;
        v.srcObject = stream;
        await v.play().catch(() => null);
        setPhase('live');

        const BD = (window as any).BarcodeDetector;
        let detector: Detector | null = null;
        try {
          if (BD && (await BD.getSupportedFormats?.())?.includes('qr_code')) detector = new BD({ formats: ['qr_code'] });
        } catch { /* fall through to the bundled reader */ }
        const jsQR = detector ? null : (await import('jsqr')).default;
        const canvas = document.createElement('canvas');
        const ctx = canvas.getContext('2d', { willReadFrequently: true })!;

        const look = async () => {
          if (cancelled || found.current) return;
          try {
            if (v.videoWidth) {
              let text = '';
              if (detector) text = (await detector.detect(v))[0]?.rawValue || '';
              else if (jsQR) {
                const scale = Math.min(1, 720 / Math.max(v.videoWidth, v.videoHeight));
                canvas.width = Math.round(v.videoWidth * scale);
                canvas.height = Math.round(v.videoHeight * scale);
                ctx.drawImage(v, 0, 0, canvas.width, canvas.height);
                const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
                text = jsQR(img.data, img.width, img.height, { inversionAttempts: 'dontInvert' })?.data || '';
              }
              if (text) {
                const token = siteTokenOf(text);
                if (token) {
                  found.current = true;
                  navigator.vibrate?.(60);
                  report.current(token);
                  return;
                }
                setWrong(true);
              }
            }
          } catch { /* one bad frame: look again */ }
          timer = window.setTimeout(look, 220);
        };
        look();
      } catch {
        if (!cancelled) setPhase('blocked');
      }
    })();
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      stream?.getTracks().forEach((t) => t.stop());
    };
  }, []);

  return createPortal(
    <div className="fixed inset-0 z-[70] flex flex-col bg-black text-white" role="dialog" aria-modal="true">
      <div className="safe-top flex items-center justify-between px-4 py-3">
        <div className="text-base font-bold">{tr('امسح رمز الموقع')}</div>
        <button type="button" onClick={onClose} aria-label={tr('إغلاق')} className="grid size-11 place-items-center rounded-full bg-white/15 active:bg-white/25">
          <X className="size-5" />
        </button>
      </div>
      <div className="relative min-h-0 flex-1 overflow-hidden">
        <video ref={videoRef} playsInline muted className="absolute inset-0 size-full object-cover" />
        {phase === 'live' && (
          <div className="pointer-events-none absolute inset-0 grid place-items-center">
            <div className="relative size-64 max-w-[72vw] rounded-3xl border-2 border-white/90 shadow-[0_0_0_100vmax_rgba(0,0,0,0.45)]">
              <div className="absolute inset-x-4 top-1/2 h-0.5 animate-pulse rounded-full bg-emerald-400" />
            </div>
          </div>
        )}
        {phase === 'blocked' && (
          <div className="absolute inset-0 grid place-items-center px-8 text-center">
            <div>
              <CameraOff className="mx-auto mb-3 size-10 opacity-80" />
              <div className="text-base font-semibold">{tr('ما قدرنا نفتح الكاميرا')}</div>
              <div className="mt-1 text-sm opacity-80">{tr('اسمح للتطبيق يستخدم الكاميرا من إعدادات التلفون، وجرّب مرة تانية.')}</div>
            </div>
          </div>
        )}
      </div>
      <div className="safe-bottom flex items-center justify-center gap-2 px-6 py-5 text-center text-sm opacity-90">
        <ScanLine className="size-4 shrink-0" />
        <span>{wrong ? tr('هالرمز مو رمز موقع شغل. دوّر على الرمز المعلّق بالموقع.') : tr('وجّه الكاميرا على الرمز المعلّق بموقع الشغل')}</span>
      </div>
    </div>,
    document.body,
  );
}
