// Live document scanner, like the scanner apps (Notes, Adobe Scan, Lens): the camera opens inside the app, the
// paper is found in the live picture and outlined, and as soon as the phone is held still for a moment the photo
// is taken by itself, already cropped to the paper and straightened. The shutter button takes it right away.
// Without camera access (old browser, permission refused) the phone's own camera is used instead, and the editor
// crops after the photo.
import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { X, Zap, ZapOff, Loader2, CameraOff } from 'lucide-react';
import { detectDocument, detectOnBitmap, renderScan, type Quad } from '../lib/docscan';
import { readFilter } from './ScanEditor';
import { cx, lockScroll } from './ui';
import { BrandMark } from './Brand';
import { tr } from '../lib/i18n';

const SMALL = 320; // the live picture is checked on a copy this size, about 8 times a second
const STEADY_MS = 900; // the paper has to stay still this long before the photo is taken by itself
const MOVE_TOLERANCE = 0.02; // allowed corner movement between two checks, as a share of the picture diagonal

type Props = {
  /** cropped = true: only the paper, straightened. false: the whole photo (no paper found), the editor should crop. */
  onFile: (file: File, cropped: boolean) => void;
  /** Use the phone's own camera instead (called from a tap, so the file picker may open). */
  onFallback: () => void;
  onClose: () => void;
};

const stamp = () => new Date().toISOString().slice(0, 19).replace(/[-:T]/g, '');

function smooth(prev: Quad | null, next: Quad, diag: number): Quad {
  if (!prev) return next;
  const far = Math.max(...next.map((p, i) => Math.hypot(p.x - prev[i].x, p.y - prev[i].y))) / diag > 0.08;
  if (far) return next;
  return next.map((p, i) => ({ x: prev[i].x * 0.4 + p.x * 0.6, y: prev[i].y * 0.4 + p.y * 0.6 })) as Quad;
}

export default function LiveScanner({ onFile, onFallback, onClose }: Props) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const busy = useRef(false);
  const live = useRef<{ last: Quad | null; since: number }>({ last: null, since: 0 });
  const takeRef = useRef<(auto: boolean) => void>(() => undefined);
  const [phase, setPhase] = useState<'starting' | 'live' | 'blocked' | 'saving'>('starting');
  const [quad, setQuad] = useState<Quad | null>(null);
  const [steady, setSteady] = useState(0);
  const [stage, setStage] = useState({ w: 0, h: 0 });
  const [video, setVideo] = useState({ w: 0, h: 0 });
  const [torch, setTorch] = useState<boolean | null>(null); // null: the camera has no light the browser can use
  const [flash, setFlash] = useState(false);

  useEffect(() => lockScroll(), []);

  const stopCamera = () => {
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
  };

  // Start the back camera
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          audio: false,
          video: { facingMode: { ideal: 'environment' }, width: { ideal: 2560 }, height: { ideal: 1440 } },
        });
        if (cancelled) { stream.getTracks().forEach((t) => t.stop()); return; }
        streamRef.current = stream;
        const v = videoRef.current;
        if (!v) return;
        v.srcObject = stream;
        await v.play().catch(() => null);
        const caps = (stream.getVideoTracks()[0]?.getCapabilities?.() || {}) as { torch?: boolean };
        if (caps.torch) setTorch(false);
        setPhase('live');
      } catch {
        if (!cancelled) setPhase('blocked');
      }
    })();
    return () => { cancelled = true; stopCamera(); };
  }, []);

  // Sizes: the screen area and the camera picture (it changes when the phone is turned)
  useEffect(() => {
    const el = stageRef.current;
    const v = videoRef.current;
    if (!el || !v) return;
    const ro = new ResizeObserver(() => setStage({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    setStage({ w: el.clientWidth, h: el.clientHeight });
    const onSize = () => setVideo({ w: v.videoWidth, h: v.videoHeight });
    v.addEventListener('loadedmetadata', onSize);
    v.addEventListener('resize', onSize);
    return () => { ro.disconnect(); v.removeEventListener('loadedmetadata', onSize); v.removeEventListener('resize', onSize); };
  }, []);

  // Take the photo: the exact frame, the paper found again on it, cropped and straightened
  takeRef.current = async () => {
    const v = videoRef.current;
    if (busy.current || !v || !v.videoWidth) return;
    busy.current = true;
    setPhase('saving');
    setFlash(true);
    setTimeout(() => setFlash(false), 250);
    try { navigator.vibrate?.(25); } catch { /* not on iPhone */ }
    const c = document.createElement('canvas');
    c.width = v.videoWidth;
    c.height = v.videoHeight;
    c.getContext('2d')!.drawImage(v, 0, 0);
    const lastLive = live.current.last;
    stopCamera();
    try {
      const bmp = await createImageBitmap(c);
      const found = detectOnBitmap(bmp);
      const q = found.found ? found.quad : lastLive;
      if (q) {
        onFile(await renderScan(bmp, q, readFilter(), 0, `beleg_${stamp()}`), true);
      } else {
        const blob: Blob | null = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.92));
        if (!blob) throw new Error('no photo');
        onFile(new File([blob], `beleg_${stamp()}.jpg`, { type: 'image/jpeg', lastModified: Date.now() }), false);
      }
    } catch {
      busy.current = false;
      setPhase('blocked');
    }
  };

  // Look for the paper in the live picture
  useEffect(() => {
    if (phase !== 'live') return;
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return;
    let timer = 0;
    let stopped = false;
    const step = () => {
      if (stopped) return;
      const v = videoRef.current;
      if (v && v.readyState >= 2 && v.videoWidth) {
        const s = SMALL / Math.max(v.videoWidth, v.videoHeight);
        const w = Math.max(1, Math.round(v.videoWidth * s));
        const h = Math.max(1, Math.round(v.videoHeight * s));
        if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
        ctx.drawImage(v, 0, 0, w, h);
        const found = detectDocument(ctx.getImageData(0, 0, w, h).data, w, h);
        const now = performance.now();
        const st = live.current;
        if (found) {
          const q = found.quad.map((p) => ({ x: p.x / s, y: p.y / s })) as Quad;
          const diag = Math.hypot(v.videoWidth, v.videoHeight);
          const last = st.last;
          const moved = last ? Math.max(...q.map((p, i) => Math.hypot(p.x - last[i].x, p.y - last[i].y))) / diag : 1;
          if (moved > MOVE_TOLERANCE) st.since = now;
          st.last = q;
          setQuad((prev) => smooth(prev, q, diag));
          const progress = Math.min(1, (now - st.since) / STEADY_MS);
          setSteady(progress);
          if (progress >= 1) { takeRef.current(true); return; }
        } else {
          st.last = null;
          st.since = now;
          setQuad(null);
          setSteady(0);
        }
      }
      timer = window.setTimeout(step, 120);
    };
    step();
    return () => { stopped = true; clearTimeout(timer); };
  }, [phase]);

  const toggleTorch = async () => {
    const track = streamRef.current?.getVideoTracks()[0];
    if (!track || torch === null) return;
    try {
      await track.applyConstraints({ advanced: [{ torch: !torch } as MediaTrackConstraintSet] });
      setTorch(!torch);
    } catch { setTorch(null); }
  };

  // camera pixels → screen pixels (the picture is shown whole, centred)
  const fit = video.w && stage.w ? (() => {
    const s = Math.min(stage.w / video.w, stage.h / video.h);
    return { s, ox: (stage.w - video.w * s) / 2, oy: (stage.h - video.h * s) / 2 };
  })() : null;
  const points = quad && fit ? quad.map((p) => `${p.x * fit.s + fit.ox},${p.y * fit.s + fit.oy}`).join(' ') : '';
  const locked = steady > 0.35;

  const hint = phase === 'starting' ? tr('عم نفتح الكاميرا…')
    : phase === 'saving' ? tr('عم نجهّز الصورة…')
      : !quad ? tr('وجّه الكاميرا على الإيصال أو الورقة')
        : tr('ثبّت التلفون… بتنصوّر لحالها');

  return createPortal(
    <div className="fixed inset-0 z-[90] flex flex-col bg-black text-white" role="dialog" aria-modal="true" aria-label={tr('ماسح المستندات')}>
      <div ref={stageRef} className="relative min-h-0 flex-1 overflow-hidden">
        <video ref={videoRef} playsInline muted autoPlay className="absolute inset-0 size-full object-contain" />
        {points && phase === 'live' && (
          <svg className="pointer-events-none absolute inset-0 size-full" viewBox={`0 0 ${stage.w} ${stage.h}`} preserveAspectRatio="none">
            <polygon points={points} fill={locked ? 'rgba(16,185,129,0.22)' : 'rgba(0,99,241,0.2)'} stroke={locked ? '#10b981' : '#5aa2ff'} strokeWidth={3} strokeLinejoin="round" />
          </svg>
        )}
        <div className={cx('pointer-events-none absolute inset-0 bg-white transition-opacity duration-300', flash ? 'opacity-80' : 'opacity-0')} />
        <div className="absolute inset-x-0 top-0 flex items-center justify-between px-3 pt-[max(0.75rem,env(safe-area-inset-top))]">
          <button type="button" onClick={() => { stopCamera(); onClose(); }} aria-label={tr('إغلاق')} className="flex size-11 items-center justify-center rounded-full bg-black/45 backdrop-blur">
            <X className="size-5.5" />
          </button>
          <div className="mx-2 min-w-0 flex-1 text-center">
            <span className="inline-block max-w-full truncate rounded-full bg-black/55 px-3.5 py-1.5 text-sm font-semibold backdrop-blur">{hint}</span>
          </div>
          {torch !== null ? (
            <button type="button" onClick={toggleTorch} aria-label={tr('الضو')} className={cx('flex size-11 items-center justify-center rounded-full backdrop-blur', torch ? 'bg-amber-400 text-gray-900' : 'bg-black/45')}>
              {torch ? <Zap className="size-5" /> : <ZapOff className="size-5" />}
            </button>
          ) : <span className="size-11" />}
        </div>
        {phase === 'starting' || phase === 'saving' ? (
          <div className="absolute inset-0 flex items-center justify-center"><span className="rounded-3xl bg-white p-3 shadow-xl"><BrandMark size={52} /></span></div>
        ) : null}
        {phase === 'blocked' && (
          <div className="absolute inset-0 flex items-center justify-center p-6">
            <div className="w-full max-w-sm rounded-3xl bg-white p-5 text-center text-gray-900">
              <CameraOff className="mx-auto size-9 text-gray-400" />
              <div className="mt-3 font-bold">{tr('ما قدرنا نفتح الكاميرا جوّا البرنامج')}</div>
              <p className="mt-1 text-sm text-gray-500">{tr('اسمح للبرنامج يستعمل الكاميرا من إعدادات المتصفح، أو صوّر بكاميرا التلفون وبعدين حدّد الأطراف.')}</p>
              <div className="mt-4 grid gap-2">
                <button type="button" onClick={onFallback} className="h-12 rounded-2xl bg-brand-600 font-bold text-white">{tr('صوّر بكاميرا التلفون')}</button>
                <button type="button" onClick={onClose} className="h-11 rounded-2xl bg-gray-100 font-semibold text-gray-700">{tr('إلغاء')}</button>
              </div>
            </div>
          </div>
        )}
      </div>
      <div className="flex items-center justify-center bg-black pb-[max(1.25rem,env(safe-area-inset-bottom))] pt-4">
        <button type="button" disabled={phase !== 'live'} onClick={() => takeRef.current(false)} aria-label={tr('صوّر')}
          className="relative flex size-[4.5rem] items-center justify-center rounded-full border-4 border-white/90 transition active:scale-95 disabled:opacity-40">
          <svg className="absolute inset-[-6px] size-[calc(100%+12px)] -rotate-90" viewBox="0 0 100 100" aria-hidden="true">
            <circle cx="50" cy="50" r="47" fill="none" stroke="#10b981" strokeWidth="5" strokeLinecap="round"
              strokeDasharray={`${Math.round(steady * 295)} 295`} className="transition-[stroke-dasharray] duration-100" />
          </svg>
          <span className="size-[3.6rem] rounded-full bg-white" />
        </button>
      </div>
    </div>,
    document.body,
  );
}
