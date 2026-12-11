/**
 * Document scanner: finds the paper (receipt, invoice, letter) in a photo, lets the user move the four corners,
 * then cuts it out and straightens it (perspective correction). Pure functions on RGBA arrays, so they can be tested
 * without a browser; the canvas glue is at the end of the file.
 */
export type Pt = { x: number; y: number };
/** Corners in image pixels, always in the order top-left, top-right, bottom-right, bottom-left. */
export type Quad = [Pt, Pt, Pt, Pt];

const dist = (a: Pt, b: Pt) => Math.hypot(a.x - b.x, a.y - b.y);
const cross = (o: Pt, a: Pt, b: Pt) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);

export function polygonArea(p: Pt[]) {
  let s = 0;
  for (let i = 0; i < p.length; i++) {
    const a = p[i];
    const b = p[(i + 1) % p.length];
    s += a.x * b.y - b.x * a.y;
  }
  return Math.abs(s) / 2;
}

/** Puts four points into the order TL, TR, BR, BL (by angle around their centre, then rotated so TL comes first). */
export function orderQuad(pts: Pt[]): Quad {
  const c = { x: pts.reduce((s, p) => s + p.x, 0) / pts.length, y: pts.reduce((s, p) => s + p.y, 0) / pts.length };
  const sorted = [...pts].sort((a, b) => Math.atan2(a.y - c.y, a.x - c.x) - Math.atan2(b.y - c.y, b.x - c.x));
  // atan2 order from −π: top-left area first in screen coordinates (y down) is the smallest x+y
  let start = 0;
  for (let i = 1; i < 4; i++) if (sorted[i].x + sorted[i].y < sorted[start].x + sorted[start].y) start = i;
  const q = [0, 1, 2, 3].map((i) => sorted[(start + i) % 4]);
  // make sure it runs clockwise on screen (TL → TR → BR → BL)
  if (cross(q[0], q[1], q[2]) < 0) return [q[0], q[3], q[2], q[1]];
  return q as Quad;
}

export function isConvex(q: Quad) {
  let sign = 0;
  for (let i = 0; i < 4; i++) {
    const c = cross(q[i], q[(i + 1) % 4], q[(i + 2) % 4]);
    if (Math.abs(c) < 1e-9) return false;
    const s = Math.sign(c);
    if (sign && s !== sign) return false;
    sign = s;
  }
  return true;
}

function angles(q: Quad) {
  return q.map((p, i) => {
    const a = q[(i + 3) % 4];
    const b = q[(i + 1) % 4];
    const v1 = { x: a.x - p.x, y: a.y - p.y };
    const v2 = { x: b.x - p.x, y: b.y - p.y };
    const cos = (v1.x * v2.x + v1.y * v2.y) / (Math.hypot(v1.x, v1.y) * Math.hypot(v2.x, v2.y) || 1);
    return (Math.acos(Math.max(-1, Math.min(1, cos))) * 180) / Math.PI;
  });
}

export function insetQuad(w: number, h: number, f = 0.04): Quad {
  const dx = w * f;
  const dy = h * f;
  return [{ x: dx, y: dy }, { x: w - dx, y: dy }, { x: w - dx, y: h - dy }, { x: dx, y: h - dy }];
}

// ───────────── image helpers ─────────────
function boxBlur(src: Float32Array, w: number, h: number, r: number): Float32Array {
  if (r < 1) return src;
  // integral image
  const I = new Float64Array((w + 1) * (h + 1));
  for (let y = 0; y < h; y++) {
    let row = 0;
    for (let x = 0; x < w; x++) {
      row += src[y * w + x];
      I[(y + 1) * (w + 1) + x + 1] = I[y * (w + 1) + x + 1] + row;
    }
  }
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const y0 = Math.max(0, y - r);
    const y1 = Math.min(h, y + r + 1);
    for (let x = 0; x < w; x++) {
      const x0 = Math.max(0, x - r);
      const x1 = Math.min(w, x + r + 1);
      const sum = I[y1 * (w + 1) + x1] - I[y0 * (w + 1) + x1] - I[y1 * (w + 1) + x0] + I[y0 * (w + 1) + x0];
      out[y * w + x] = sum / ((y1 - y0) * (x1 - x0));
    }
  }
  return out;
}

function otsu(v: Float32Array): number {
  let min = Infinity;
  let max = -Infinity;
  for (const x of v) { if (x < min) min = x; if (x > max) max = x; }
  if (max - min < 1e-6) return max;
  const bins = 256;
  const hist = new Float64Array(bins);
  const scale = (bins - 1) / (max - min);
  for (const x of v) hist[Math.round((x - min) * scale)]++;
  const total = v.length;
  let sumAll = 0;
  for (let i = 0; i < bins; i++) sumAll += i * hist[i];
  let sumB = 0;
  let wB = 0;
  let best = 0;
  let thr = 0;
  for (let i = 0; i < bins; i++) {
    wB += hist[i];
    if (!wB) continue;
    const wF = total - wB;
    if (!wF) break;
    sumB += i * hist[i];
    const mB = sumB / wB;
    const mF = (sumAll - sumB) / wF;
    const between = wB * wF * (mB - mF) * (mB - mF);
    if (between > best) { best = between; thr = i; }
  }
  return min + thr / scale;
}

function morph(mask: Uint8Array, w: number, h: number, r: number, dilate: boolean): Uint8Array {
  // separable square structuring element
  const tmp = new Uint8Array(w * h);
  const out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let v = dilate ? 0 : 1;
      for (let k = -r; k <= r; k++) {
        const xx = x + k;
        const m = xx < 0 || xx >= w ? (dilate ? 0 : 1) : mask[y * w + xx];
        if (dilate ? m : !m) { v = dilate ? 1 : 0; break; }
      }
      tmp[y * w + x] = v;
    }
  }
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let v = dilate ? 0 : 1;
      for (let k = -r; k <= r; k++) {
        const yy = y + k;
        const m = yy < 0 || yy >= h ? (dilate ? 0 : 1) : tmp[yy * w + x];
        if (dilate ? m : !m) { v = dilate ? 1 : 0; break; }
      }
      out[y * w + x] = v;
    }
  }
  return out;
}

/** Background pixels not reachable from the image border are holes (text, stamps) → filled. */
function fillHoles(mask: Uint8Array, w: number, h: number) {
  const seen = new Uint8Array(w * h);
  const stack: number[] = [];
  const push = (i: number) => { if (!mask[i] && !seen[i]) { seen[i] = 1; stack.push(i); } };
  for (let x = 0; x < w; x++) { push(x); push((h - 1) * w + x); }
  for (let y = 0; y < h; y++) { push(y * w); push(y * w + w - 1); }
  while (stack.length) {
    const i = stack.pop()!;
    const x = i % w;
    const y = (i / w) | 0;
    if (x > 0) push(i - 1);
    if (x < w - 1) push(i + 1);
    if (y > 0) push(i - w);
    if (y < h - 1) push(i + w);
  }
  for (let i = 0; i < mask.length; i++) if (!mask[i] && !seen[i]) mask[i] = 1;
}

/** Largest connected foreground region, preferring regions that cover the centre of the photo. */
function bestComponent(mask: Uint8Array, w: number, h: number) {
  const label = new Int32Array(w * h).fill(-1);
  let best: { id: number; score: number; area: number; touches: number } | null = null;
  let id = 0;
  const stack: number[] = [];
  const cx0 = w * 0.3;
  const cx1 = w * 0.7;
  const cy0 = h * 0.3;
  const cy1 = h * 0.7;
  for (let s = 0; s < mask.length; s++) {
    if (!mask[s] || label[s] !== -1) continue;
    let area = 0;
    let centre = 0;
    let left = 0;
    let right = 0;
    let top = 0;
    let bottom = 0;
    label[s] = id;
    stack.push(s);
    while (stack.length) {
      const i = stack.pop()!;
      const x = i % w;
      const y = (i / w) | 0;
      area++;
      if (x >= cx0 && x <= cx1 && y >= cy0 && y <= cy1) centre++;
      if (x === 0) left = 1;
      if (x === w - 1) right = 1;
      if (y === 0) top = 1;
      if (y === h - 1) bottom = 1;
      const nb = [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, y > 0 ? i - w : -1, y < h - 1 ? i + w : -1];
      for (const n of nb) if (n >= 0 && mask[n] && label[n] === -1) { label[n] = id; stack.push(n); }
    }
    const touches = left + right + top + bottom;
    const score = area * (1 + (3 * centre) / (w * h * 0.16)) * (touches >= 3 ? 0.35 : 1);
    if (!best || score > best.score) best = { id, score, area, touches };
    id++;
  }
  return best ? { label, ...best } : null;
}

function convexHull(points: Pt[]): Pt[] {
  const p = [...points].sort((a, b) => a.x - b.x || a.y - b.y);
  if (p.length < 3) return p;
  const lower: Pt[] = [];
  for (const q of p) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], q) <= 0) lower.pop();
    lower.push(q);
  }
  const upper: Pt[] = [];
  for (let i = p.length - 1; i >= 0; i--) {
    const q = p[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], q) <= 0) upper.pop();
    upper.push(q);
  }
  upper.pop();
  lower.pop();
  return lower.concat(upper);
}

/** Keeps at most `max` hull points, removing the ones that change the shape least. */
function simplifyHull(hull: Pt[], max = 40): Pt[] {
  const h = [...hull];
  while (h.length > max) {
    let k = 0;
    let least = Infinity;
    for (let i = 0; i < h.length; i++) {
      const a = h[(i - 1 + h.length) % h.length];
      const b = h[i];
      const c = h[(i + 1) % h.length];
      const area = Math.abs(cross(a, b, c));
      if (area < least) { least = area; k = i; }
    }
    h.splice(k, 1);
  }
  return h;
}

/** Biggest quadrilateral with corners on the hull (brute force on ≤ 40 points = ≤ 91 390 tries). */
function maxQuad(hull: Pt[]): Quad | null {
  const n = hull.length;
  if (n < 4) return null;
  let best = -1;
  let bi: number[] = [];
  for (let i = 0; i < n - 3; i++) {
    for (let j = i + 1; j < n - 2; j++) {
      for (let k = j + 1; k < n - 1; k++) {
        for (let l = k + 1; l < n; l++) {
          const a = polygonArea([hull[i], hull[j], hull[k], hull[l]]);
          if (a > best) { best = a; bi = [i, j, k, l]; }
        }
      }
    }
  }
  return orderQuad(bi.map((i) => hull[i]));
}

function plausible(q: Quad, w: number, h: number, minFrac: number, maxFrac: number) {
  if (!isConvex(q)) return false;
  const frac = polygonArea(q) / (w * h);
  if (frac < minFrac || frac > maxFrac) return false;
  const a = angles(q);
  if (a.some((x) => x < 28 || x > 152)) return false;
  const sides = q.map((p, i) => dist(p, q[(i + 1) % 4]));
  return Math.min(...sides) > Math.min(w, h) * 0.12;
}

/** Bright, colourless, compact region above threshold `t` → its corners, or null. */
function paperQuad(blurred: Float32Array, t: number, w: number, h: number): Quad | null {
  const n = w * h;
  let mask: Uint8Array = new Uint8Array(n);
  for (let i = 0; i < n; i++) mask[i] = blurred[i] > t ? 1 : 0;
  mask = morph(mask, w, h, 1, false);
  mask = morph(mask, w, h, 1, true);
  mask = morph(mask, w, h, 2, true);
  mask = morph(mask, w, h, 2, false);
  fillHoles(mask, w, h);
  const comp = bestComponent(mask, w, h);
  if (!comp || comp.area < n * 0.06 || comp.area > n * 0.97 || comp.touches >= 3) return null;
  let inS = 0;
  let inN = 0;
  let outS = 0;
  let outN = 0;
  for (let i = 0; i < n; i++) {
    if (comp.label[i] === comp.id) { inS += blurred[i]; inN++; } else { outS += blurred[i]; outN++; }
  }
  if (!inN || !outN || inS / inN - outS / outN < 14) return null;
  const pts: Pt[] = [];
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (comp.label[i] !== comp.id) continue;
      if (x === 0 || y === 0 || x === w - 1 || y === h - 1 || comp.label[i - 1] !== comp.id || comp.label[i + 1] !== comp.id
        || comp.label[i - w] !== comp.id || comp.label[i + w] !== comp.id) pts.push({ x: x + 0.5, y: y + 0.5 });
    }
  }
  const q = maxQuad(simplifyHull(convexHull(pts)));
  if (!q) return null;
  const fill = comp.area / polygonArea(q);
  return plausible(q, w, h, 0.08, 0.985) && fill > 0.86 && fill < 1.2 ? q : null;
}

/**
 * Finds the document in a (small) RGBA image. Returns the corners in that image's pixels, or null when nothing
 * paper-like is found (then the editor starts with a frame slightly inside the photo).
 */
export function detectDocument(rgba: Uint8ClampedArray, w: number, h: number): { quad: Quad; method: 'paper' | 'edges' } | null {
  const n = w * h;
  // Paper is bright and colourless: lightness minus saturation separates it from most tables and hands
  const score = new Float32Array(n);
  const gray = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const r = rgba[i * 4];
    const g = rgba[i * 4 + 1];
    const b = rgba[i * 4 + 2];
    const l = 0.299 * r + 0.587 * g + 0.114 * b;
    const sat = Math.max(r, g, b) - Math.min(r, g, b);
    gray[i] = l;
    score[i] = l - 0.9 * sat;
  }
  const r = Math.max(1, Math.round(Math.min(w, h) / 140));
  const blurred = boxBlur(score, w, h, r);
  // First split: everything vs. the darkest group. If that only separated ink from paper+table, split the bright part again.
  const t1 = otsu(blurred);
  const tries = [t1];
  const bright = blurred.filter((v) => v > t1);
  if (bright.length > n * 0.2) tries.push(otsu(bright));
  for (const t of tries) {
    const found = paperQuad(blurred, t, w, h);
    if (found) return { quad: found, method: 'paper' };
  }

  // Fallback: the strongest edges of the smoothed paper map (thin text strokes fade, the sheet border stays)
  const g = boxBlur(score, w, h, Math.max(2, r + 1));
  const mag = new Float32Array(n);
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      const gx = g[i - w + 1] + 2 * g[i + 1] + g[i + w + 1] - g[i - w - 1] - 2 * g[i - 1] - g[i + w - 1];
      const gy = g[i + w - 1] + 2 * g[i + w] + g[i + w + 1] - g[i - w - 1] - 2 * g[i - w] - g[i - w + 1];
      mag[i] = Math.hypot(gx, gy);
    }
  }
  const sorted = Float32Array.from(mag).sort();
  const thr = sorted[Math.floor(n * 0.9)];
  if (thr <= 12) return null;
  const marginX = Math.max(2, w * 0.015);
  const marginY = Math.max(2, h * 0.015);
  const pts: Pt[] = [];
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      if (mag[y * w + x] < thr || x < marginX || y < marginY || x > w - marginX || y > h - marginY) continue;
      pts.push({ x, y });
    }
  }
  if (pts.length < 50) return null;
  const q = maxQuad(simplifyHull(convexHull(pts)));
  if (q && plausible(q, w, h, 0.18, 0.93) && edgeSupport(q, mag, w, h, thr) >= 0.35) return { quad: q, method: 'edges' };
  return null;
}

/**
 * A real sheet has a clear border all around, and calmer areas just inside and just outside of it.
 * Returns the weakest side's border score minus the edge density next to it (texture like wood scores ~0).
 */
function edgeSupport(q: Quad, mag: Float32Array, w: number, h: number, thr: number) {
  const c = { x: q.reduce((t, p) => t + p.x, 0) / 4, y: q.reduce((t, p) => t + p.y, 0) / 4 };
  const d = Math.max(4, Math.min(w, h) * 0.05);
  const support = (a: Pt, b: Pt, shift: number) => {
    const len = dist(a, b) || 1;
    let nx = -(b.y - a.y) / len;
    let ny = (b.x - a.x) / len;
    const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    if ((c.x - mid.x) * nx + (c.y - mid.y) * ny < 0) { nx = -nx; ny = -ny; } // normal points inward
    let hit = 0;
    let n = 0;
    const N = 30;
    for (let k = 2; k < N - 1; k++) {
      const t = k / N;
      let best = 0;
      let valid = false;
      for (let o = -2; o <= 2; o++) {
        const x = Math.round(a.x + (b.x - a.x) * t + nx * (shift + o));
        const y = Math.round(a.y + (b.y - a.y) * t + ny * (shift + o));
        if (x < 1 || y < 1 || x >= w - 1 || y >= h - 1) continue;
        valid = true;
        best = Math.max(best, mag[y * w + x]);
      }
      if (!valid) continue;
      n++;
      if (best >= thr * 0.6) hit++;
    }
    return n ? hit / n : 0;
  };
  let worst = 1;
  for (let s = 0; s < 4; s++) {
    const a = q[s];
    const b = q[(s + 1) % 4];
    const side = support(a, b, 0);
    const near = Math.max(support(a, b, d), support(a, b, -d));
    worst = Math.min(worst, side - near * 0.9);
  }
  return worst;
}

// ───────────── perspective ─────────────
/** 3×3 matrix (row-major, h33 = 1) mapping output pixels (u, v) of a w×h rectangle to source pixels. */
export function homography(q: Quad, w: number, h: number): number[] {
  const dst = [{ x: 0, y: 0 }, { x: w, y: 0 }, { x: w, y: h }, { x: 0, y: h }];
  const A: number[][] = [];
  const B: number[] = [];
  for (let i = 0; i < 4; i++) {
    const { x: u, y: v } = dst[i];
    const { x, y } = q[i];
    A.push([u, v, 1, 0, 0, 0, -u * x, -v * x]); B.push(x);
    A.push([0, 0, 0, u, v, 1, -u * y, -v * y]); B.push(y);
  }
  // Gaussian elimination with partial pivoting
  for (let c = 0; c < 8; c++) {
    let p = c;
    for (let r = c + 1; r < 8; r++) if (Math.abs(A[r][c]) > Math.abs(A[p][c])) p = r;
    [A[c], A[p]] = [A[p], A[c]];
    [B[c], B[p]] = [B[p], B[c]];
    for (let r = 0; r < 8; r++) {
      if (r === c) continue;
      const f = A[r][c] / A[c][c];
      for (let k = c; k < 8; k++) A[r][k] -= f * A[c][k];
      B[r] -= f * B[c];
    }
  }
  return [...B.map((b, i) => b / A[i][i]), 1];
}

/** Output size of the straightened document (keeps the real proportions, at most `maxSide` px). */
export function outputSize(q: Quad, maxSide = 2400, maxPixels = 7_000_000) {
  let w = Math.max(dist(q[0], q[1]), dist(q[3], q[2]));
  let h = Math.max(dist(q[0], q[3]), dist(q[1], q[2]));
  const s = Math.min(1, maxSide / Math.max(w, h), Math.sqrt(maxPixels / (w * h)));
  w = Math.max(1, Math.round(w * s));
  h = Math.max(1, Math.round(h * s));
  return { w, h };
}

/** Cuts the quad out of the source RGBA and straightens it (bilinear sampling). */
export function warp(src: Uint8ClampedArray, sw: number, sh: number, q: Quad, ow: number, oh: number): Uint8ClampedArray {
  const H = homography(q, ow, oh);
  const out = new Uint8ClampedArray(ow * oh * 4);
  for (let v = 0; v < oh; v++) {
    for (let u = 0; u < ow; u++) {
      const uu = u + 0.5;
      const vv = v + 0.5;
      const d = H[6] * uu + H[7] * vv + 1;
      let x = (H[0] * uu + H[1] * vv + H[2]) / d - 0.5;
      let y = (H[3] * uu + H[4] * vv + H[5]) / d - 0.5;
      if (x < 0) x = 0; else if (x > sw - 1) x = sw - 1;
      if (y < 0) y = 0; else if (y > sh - 1) y = sh - 1;
      const x0 = x | 0;
      const y0 = y | 0;
      const x1 = x0 < sw - 1 ? x0 + 1 : x0;
      const y1 = y0 < sh - 1 ? y0 + 1 : y0;
      const fx = x - x0;
      const fy = y - y0;
      const i00 = (y0 * sw + x0) * 4;
      const i10 = (y0 * sw + x1) * 4;
      const i01 = (y1 * sw + x0) * 4;
      const i11 = (y1 * sw + x1) * 4;
      const o = (v * ow + u) * 4;
      for (let c = 0; c < 3; c++) {
        const top = src[i00 + c] + (src[i10 + c] - src[i00 + c]) * fx;
        const bot = src[i01 + c] + (src[i11 + c] - src[i01 + c]) * fx;
        out[o + c] = top + (bot - top) * fy;
      }
      out[o + 3] = 255;
    }
  }
  return out;
}

export type ScanFilter = 'color' | 'document' | 'original';

/** 'color' = stretch contrast per channel (shadows lighter, paper whiter); 'document' = black on white, shadows removed. */
export function applyFilter(px: Uint8ClampedArray, w: number, h: number, mode: ScanFilter) {
  if (mode === 'original') return px;
  const n = w * h;
  if (mode === 'color') {
    for (let c = 0; c < 3; c++) {
      const hist = new Uint32Array(256);
      for (let i = 0; i < n; i++) hist[px[i * 4 + c]]++;
      let lo = 0;
      let hi = 255;
      let acc = 0;
      for (let i = 0; i < 256; i++) { acc += hist[i]; if (acc > n * 0.01) { lo = i; break; } }
      acc = 0;
      for (let i = 255; i >= 0; i--) { acc += hist[i]; if (acc > n * 0.04) { hi = i; break; } }
      if (hi - lo < 20) continue;
      const k = 255 / (hi - lo);
      for (let i = 0; i < n; i++) {
        const v = (px[i * 4 + c] - lo) * k;
        px[i * 4 + c] = v < 0 ? 0 : v > 255 ? 255 : v;
      }
    }
    return px;
  }
  // document: divide by the estimated paper brightness (removes shadows), then darken the ink
  const gray = new Float32Array(n);
  for (let i = 0; i < n; i++) gray[i] = 0.299 * px[i * 4] + 0.587 * px[i * 4 + 1] + 0.114 * px[i * 4 + 2];
  const bg = boxBlur(gray, w, h, Math.max(8, Math.round(Math.min(w, h) / 18)));
  for (let i = 0; i < n; i++) {
    const ratio = gray[i] / Math.max(bg[i], 1);
    let v = 255 - (1 - Math.min(ratio, 1)) * 255 * 2.2;
    v = v < 0 ? 0 : v > 255 ? 255 : v;
    px[i * 4] = px[i * 4 + 1] = px[i * 4 + 2] = v;
  }
  return px;
}

export function rotate90(px: Uint8ClampedArray, w: number, h: number, turns: number) {
  const t = ((turns % 4) + 4) % 4;
  if (!t) return { px, w, h };
  let cur = px;
  let cw = w;
  let ch = h;
  for (let k = 0; k < t; k++) {
    const out = new Uint8ClampedArray(cur.length);
    for (let y = 0; y < ch; y++) {
      for (let x = 0; x < cw; x++) {
        const si = (y * cw + x) * 4;
        const nx = ch - 1 - y;
        const ny = x;
        const di = (ny * ch + nx) * 4;
        out[di] = cur[si]; out[di + 1] = cur[si + 1]; out[di + 2] = cur[si + 2]; out[di + 3] = cur[si + 3];
      }
    }
    cur = out;
    [cw, ch] = [ch, cw];
  }
  return { px: cur, w: cw, h: ch };
}

// ───────────── browser glue ─────────────
export async function loadBitmap(file: Blob): Promise<ImageBitmap> {
  return createImageBitmap(file, { imageOrientation: 'from-image' } as ImageBitmapOptions);
}

export function bitmapPixels(bmp: ImageBitmap, maxSide: number) {
  const s = Math.min(1, maxSide / Math.max(bmp.width, bmp.height));
  const w = Math.max(1, Math.round(bmp.width * s));
  const h = Math.max(1, Math.round(bmp.height * s));
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d', { willReadFrequently: true })!;
  ctx.drawImage(bmp, 0, 0, w, h);
  return { data: ctx.getImageData(0, 0, w, h).data, w, h, scale: s, canvas: c };
}

/** Detects the document on a small copy and returns the corners in full-image pixels. */
export function detectOnBitmap(bmp: ImageBitmap): { quad: Quad; found: boolean } {
  const small = bitmapPixels(bmp, 360);
  const r = detectDocument(small.data, small.w, small.h);
  if (!r) return { quad: insetQuad(bmp.width, bmp.height), found: false };
  const k = 1 / small.scale;
  // tiny outward push so the paper edge is not cut off
  const c = { x: r.quad.reduce((s, p) => s + p.x, 0) / 4, y: r.quad.reduce((s, p) => s + p.y, 0) / 4 };
  const quad = r.quad.map((p) => {
    const dx = p.x - c.x;
    const dy = p.y - c.y;
    const len = Math.hypot(dx, dy) || 1;
    const push = 0.6;
    return { x: Math.min(bmp.width, Math.max(0, (p.x + (dx / len) * push) * k)), y: Math.min(bmp.height, Math.max(0, (p.y + (dy / len) * push) * k)) };
  }) as Quad;
  return { quad, found: true };
}

/** Straightened, filtered, rotated JPEG of the selected area. */
export async function renderScan(bmp: ImageBitmap, quad: Quad, filter: ScanFilter, turns: number, name: string): Promise<File> {
  const src = bitmapPixels(bmp, 3000);
  const q = quad.map((p) => ({ x: p.x * src.scale, y: p.y * src.scale })) as Quad;
  const { w, h } = outputSize(q);
  let px = warp(src.data, src.w, src.h, q, w, h);
  px = applyFilter(px, w, h, filter);
  const rot = rotate90(px, w, h, turns);
  const c = document.createElement('canvas');
  c.width = rot.w;
  c.height = rot.h;
  const ctx = c.getContext('2d')!;
  const img = ctx.createImageData(rot.w, rot.h);
  img.data.set(rot.px);
  ctx.putImageData(img, 0, 0);
  const blob: Blob | null = await new Promise((res) => c.toBlob(res, 'image/jpeg', filter === 'document' ? 0.85 : 0.9));
  if (!blob) throw new Error('scan failed');
  const base = name.replace(/\.[^.]+$/, '') || 'beleg';
  return new File([blob], `${base}_scan.jpg`, { type: 'image/jpeg', lastModified: Date.now() });
}
