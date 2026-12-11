import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, RotateCw, ScanLine, Maximize, X, Loader2, Palette, FileText, ImageIcon } from 'lucide-react';
import { detectOnBitmap, insetQuad, loadBitmap, orderQuad, renderScan, type Pt, type Quad, type ScanFilter } from '../lib/docscan';
import { cx, lockScroll } from './ui';
import { BrandMark } from './Brand';
import { tr } from '../lib/i18n';

const FILTER_KEY = 'gt-scan-filter';
export const readFilter = (): ScanFilter => {
  try {
    const v = localStorage.getItem(FILTER_KEY);
    if (v === 'color' || v === 'document' || v === 'original') return v;
  } catch { /* ignore */ }
  return 'color';
};

async function rotateBitmap(bmp: ImageBitmap): Promise<ImageBitmap> {
  const c = document.createElement('canvas');
  c.width = bmp.height;
  c.height = bmp.width;
  const ctx = c.getContext('2d')!;
  ctx.translate(c.width, 0);
  ctx.rotate(Math.PI / 2);
  ctx.drawImage(bmp, 0, 0);
  return createImageBitmap(c);
}

function previewOf(bmp: ImageBitmap, max = 1600) {
  const s = Math.min(1, max / Math.max(bmp.width, bmp.height));
  const c = document.createElement('canvas');
  c.width = Math.round(bmp.width * s);
  c.height = Math.round(bmp.height * s);
  c.getContext('2d')!.drawImage(bmp, 0, 0, c.width, c.height);
  return { canvas: c, scale: s, url: c.toDataURL('image/jpeg', 0.85) };
}

/**
 * Full-screen editor after taking a photo of a receipt: the app finds the paper, the user can move the four corners,
 * and gets back a straightened, cropped image of only the document.
 */
export default function ScanEditor({ file, onDone, onSkip, onCancel, position }: {
  file: File;
  onDone: (f: File) => void;
  onSkip: (f: File) => void;
  onCancel: () => void;
  position?: { index: number; total: number };
}) {
  const [bmp, setBmp] = useState<ImageBitmap | null>(null);
  const [preview, setPreview] = useState<{ canvas: HTMLCanvasElement; scale: number; url: string } | null>(null);
  const [quad, setQuad] = useState<Quad | null>(null);
  const [found, setFound] = useState(true);
  const [filter, setFilter] = useState<ScanFilter>(readFilter);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [drag, setDrag] = useState<number | null>(null);
  const [box, setBox] = useState({ w: 0, h: 0 });
  const stageRef = useRef<HTMLDivElement>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const loupeRef = useRef<HTMLCanvasElement>(null);

  // Load the photo (EXIF rotation applied) and find the document
  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const b = await loadBitmap(file);
        if (!alive) return;
        setBmp(b);
        setPreview(previewOf(b));
        const d = detectOnBitmap(b);
        setQuad(d.quad);
        setFound(d.found);
      } catch {
        if (alive) setFailed(true);
      }
    })();
    return () => { alive = false; };
  }, [file]);

  useEffect(() => {
    if (failed) onSkip(file);
  }, [failed]); // eslint-disable-line react-hooks/exhaustive-deps

  useLayoutEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setBox({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    setBox({ w: el.clientWidth, h: el.clientHeight });
    return () => ro.disconnect();
  }, []);

  useEffect(() => lockScroll(), []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onCancel(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onCancel]);

  const W = bmp?.width || 1;
  const H = bmp?.height || 1;
  const pad = 22;
  const scale = box.w && box.h ? Math.min((box.w - pad * 2) / W, (box.h - pad * 2) / H) : 0;

  const toImage = useCallback((clientX: number, clientY: number): Pt => {
    const r = svgRef.current!.getBoundingClientRect();
    return {
      x: Math.min(W, Math.max(0, ((clientX - r.left) / r.width) * W)),
      y: Math.min(H, Math.max(0, ((clientY - r.top) / r.height) * H)),
    };
  }, [W, H]);

  const drawLoupe = useCallback((p: Pt) => {
    const c = loupeRef.current;
    if (!c || !preview) return;
    const ctx = c.getContext('2d')!;
    const size = c.width;
    const zoom = 2.6;
    const src = preview.canvas;
    const sx = p.x * preview.scale;
    const sy = p.y * preview.scale;
    const half = size / (2 * zoom);
    ctx.fillStyle = '#111827';
    ctx.fillRect(0, 0, size, size);
    ctx.drawImage(src, sx - half, sy - half, half * 2, half * 2, 0, 0, size, size);
    ctx.strokeStyle = '#8ec0ff';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(size / 2, 0); ctx.lineTo(size / 2, size);
    ctx.moveTo(0, size / 2); ctx.lineTo(size, size / 2);
    ctx.stroke();
  }, [preview]);

  const onDown = (i: number) => (e: React.PointerEvent) => {
    e.preventDefault();
    (e.target as Element).setPointerCapture(e.pointerId);
    setDrag(i);
    if (quad) drawLoupe(quad[i]);
  };
  const onMove = (e: React.PointerEvent) => {
    if (drag === null || !quad) return;
    const p = toImage(e.clientX, e.clientY);
    const next = [...quad] as Quad;
    next[drag] = p;
    setQuad(next);
    setFound(true);
    drawLoupe(p);
  };
  const onUp = () => {
    if (drag === null || !quad) return;
    setDrag(null);
    // keep the corner order valid even if a corner was pulled across another one
    setQuad(orderQuad(quad));
  };

  const rotate = async () => {
    if (!bmp || !quad || busy) return;
    setBusy(true);
    try {
      const r = await rotateBitmap(bmp);
      const q = orderQuad(quad.map((p) => ({ x: bmp.height - p.y, y: p.x })));
      setBmp(r);
      setPreview(previewOf(r));
      setQuad(q);
    } finally {
      setBusy(false);
    }
  };

  const auto = () => {
    if (!bmp) return;
    const d = detectOnBitmap(bmp);
    setQuad(d.quad);
    setFound(d.found);
  };

  const apply = async () => {
    if (!bmp || !quad || busy) return;
    setBusy(true);
    try {
      try { localStorage.setItem(FILTER_KEY, filter); } catch { /* ignore */ }
      // let the spinner paint before the heavy work
      await new Promise((r) => setTimeout(r, 30));
      onDone(await renderScan(bmp, quad, filter, 0, file.name || 'beleg.jpg'));
    } catch {
      onSkip(file);
    } finally {
      setBusy(false);
    }
  };

  const handleR = scale ? 13 / scale : 0;
  const hitR = scale ? 30 / scale : 0;
  const stroke = scale ? 2.2 / scale : 0;
  const loupeLeft = drag !== null && quad && quad[drag].x < W / 2;

  return createPortal(
    <div className="fixed inset-0 z-[80] flex flex-col bg-gray-950 text-white" role="dialog" aria-modal="true" aria-label={tr('قص الإيصال')}>
      <div className="flex items-center gap-2 px-3 pt-[max(0.75rem,env(safe-area-inset-top))] pb-2">
        <button type="button" onClick={onCancel} aria-label={tr('إلغاء')} className="flex size-10 items-center justify-center rounded-full bg-white/10 active:scale-90"><X className="size-5" /></button>
        <div className="min-w-0 flex-1 text-center">
          <div className="text-[15px] font-bold">{tr('حدّد أطراف الإيصال')}</div>
          <div className="text-xs text-white/60">
            {!quad ? tr('عم دوّر على الورقة…') : found ? tr('اسحب النقاط لحواف الورقة إذا لازم') : tr('ما لقيت الورقة تلقائياً — حط النقاط على زوايا الورقة')}
            {position && position.total > 1 && <> · <span className="num">{position.index + 1}/{position.total}</span></>}
          </div>
        </div>
        <button type="button" onClick={() => onSkip(file)} className="rounded-full bg-white/10 px-3 py-2 text-xs font-semibold active:scale-95">{tr('بدون قص')}</button>
      </div>

      <div ref={stageRef} className="relative min-h-0 flex-1 touch-none select-none" onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp}>
        {preview && quad && scale > 0 && (
          <div className="absolute" style={{ left: (box.w - W * scale) / 2, top: (box.h - H * scale) / 2, width: W * scale, height: H * scale }}>
            <img src={preview.url} alt="" className="pointer-events-none size-full" draggable={false} />
            <svg ref={svgRef} viewBox={`0 0 ${W} ${H}`} className="absolute inset-0 size-full overflow-visible">
              <defs>
                <mask id="gt-scan-mask">
                  <rect x="0" y="0" width={W} height={H} fill="white" />
                  <polygon points={quad.map((p) => `${p.x},${p.y}`).join(' ')} fill="black" />
                </mask>
              </defs>
              <rect x="0" y="0" width={W} height={H} fill="rgb(3 7 18 / 0.55)" mask="url(#gt-scan-mask)" />
              <polygon points={quad.map((p) => `${p.x},${p.y}`).join(' ')} fill="rgb(0 99 241 / 0.12)" stroke="#5aa2ff" strokeWidth={stroke} strokeLinejoin="round" />
              {quad.map((p, i) => (
                <g key={i} onPointerDown={onDown(i)} style={{ cursor: 'grab', touchAction: 'none' }}>
                  <circle cx={p.x} cy={p.y} r={hitR} fill="transparent" />
                  <circle cx={p.x} cy={p.y} r={handleR} fill={drag === i ? '#0063f1' : 'white'} stroke="#0063f1" strokeWidth={stroke * 1.4} />
                </g>
              ))}
            </svg>
          </div>
        )}
        {(!preview || !quad) && !failed && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 text-white/70"><span className="rounded-3xl bg-white p-3 shadow-xl"><BrandMark size={52} /></span>{tr('لحظة…')}</div>
        )}
        <canvas ref={loupeRef} width={128} height={128}
          className={cx('pointer-events-none absolute top-3 size-32 rounded-full border-2 border-white shadow-2xl transition-opacity', loupeLeft ? 'right-3' : 'left-3', drag === null ? 'opacity-0' : 'opacity-100')} />
        {busy && <div className="absolute inset-0 flex items-center justify-center bg-gray-950/50"><span className="rounded-3xl bg-white p-3 shadow-xl"><BrandMark size={52} /></span></div>}
      </div>

      <div className="space-y-3 px-4 pt-3 pb-[max(1rem,env(safe-area-inset-bottom))]">
        <div className="flex items-center justify-center gap-2">
          <ToolButton onClick={auto} icon={<ScanLine className="size-5" />} label={tr('كشف تلقائي')} />
          <ToolButton onClick={() => bmp && setQuad(insetQuad(W, H, 0))} icon={<Maximize className="size-5" />} label={tr('كل الصورة')} />
          <ToolButton onClick={rotate} icon={<RotateCw className="size-5" />} label={tr('تدوير')} />
        </div>
        <div className="mx-auto flex max-w-sm gap-1 rounded-2xl bg-white/10 p-1" role="radiogroup" aria-label={tr('شكل الصورة')}>
          {([
            ['color', tr('ألوان'), Palette],
            ['document', tr('مستند'), FileText],
            ['original', tr('أصلي'), ImageIcon],
          ] as const).map(([v, label, Icon]) => (
            <button key={v} type="button" role="radio" aria-checked={filter === v} onClick={() => setFilter(v)}
              className={cx('flex flex-1 items-center justify-center gap-1.5 rounded-xl py-2 text-sm font-semibold transition', filter === v ? 'bg-white text-gray-900' : 'text-white/75')}>
              <Icon className="size-4" /> {label}
            </button>
          ))}
        </div>
        <button type="button" onClick={apply} disabled={!quad || busy}
          className="flex h-13 w-full items-center justify-center gap-2 rounded-2xl bg-brand-600 text-[17px] font-bold shadow-lg transition active:scale-[0.98] disabled:opacity-50">
          {busy ? <Loader2 className="size-5 animate-spin" /> : <Check className="size-5" />} {tr('قص واستعمل')}
        </button>
      </div>
    </div>,
    document.body,
  );
}

function ToolButton({ onClick, icon, label }: { onClick: () => void; icon: React.ReactNode; label: string }) {
  return (
    <button type="button" onClick={onClick} className="flex min-w-[5.5rem] flex-col items-center gap-1 rounded-2xl bg-white/10 px-3 py-2 text-xs font-semibold transition active:scale-95">
      {icon}
      {label}
    </button>
  );
}
