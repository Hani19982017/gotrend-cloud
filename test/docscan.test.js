// Document scanner (camera → crop to the paper edges) on synthetic photos. Run: npm test
// Imports the browser module directly; needs Node ≥ 22.18 (TypeScript types are stripped automatically).
import { test } from 'node:test';
import assert from 'node:assert/strict';

const scan = await import('../client/src/lib/docscan.ts').catch(() => null);
const skip = !scan && 'Node without TypeScript support (needs ≥ 22.18)';

/** Photo of a table (wood, colour or grey) with a white sheet (any quadrilateral), dark text lines, light falloff and noise. */
function render(w, h, quad, { bg = [140, 98, 60], paper = [245, 243, 238], noise = 18, lines = true, shadow = 0.25, texture = 18 } = {}) {
  const px = new Uint8ClampedArray(w * h * 4);
  const inside = (x, y) => {
    let sign = 0;
    for (let i = 0; i < 4; i++) {
      const a = quad[i];
      const b = quad[(i + 1) % 4];
      const s = Math.sign((b.x - a.x) * (y - a.y) - (b.y - a.y) * (x - a.x));
      if (s && sign && s !== sign) return false;
      if (s) sign = s;
    }
    return true;
  };
  let seed = 7;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      let c;
      if (inside(x, y)) {
        c = [...paper];
        if (lines && y % 14 < 3 && x % 50 < 38) c = [40, 40, 50];
        if (shadow) c = c.map((v) => v * (1 - shadow * (x / w)));
      } else {
        const wood = texture * Math.sin(x / 9 + Math.sin(y / 40) * 3);
        c = bg.map((v) => v + wood);
      }
      for (let k = 0; k < 3; k++) px[i + k] = c[k] + (rnd() - 0.5) * noise;
      px[i + 3] = 255;
    }
  }
  return px;
}

const CASES = [
  { name: 'straight on wood', w: 300, h: 400, q: [{ x: 50, y: 60 }, { x: 250, y: 55 }, { x: 255, y: 350 }, { x: 45, y: 345 }] },
  { name: 'perspective', w: 360, h: 480, q: [{ x: 90, y: 70 }, { x: 290, y: 95 }, { x: 330, y: 430 }, { x: 30, y: 400 }] },
  { name: 'rotated 30°', w: 400, h: 400, q: [{ x: 140, y: 40 }, { x: 330, y: 150 }, { x: 240, y: 330 }, { x: 50, y: 220 }] },
  { name: 'small receipt', w: 300, h: 400, q: [{ x: 110, y: 90 }, { x: 190, y: 92 }, { x: 192, y: 300 }, { x: 108, y: 298 }] },
  { name: 'light table, soft light', w: 300, h: 400, q: [{ x: 40, y: 50 }, { x: 260, y: 40 }, { x: 270, y: 360 }, { x: 30, y: 350 }], bg: [200, 196, 188], shadow: 0.08, texture: 8, noise: 10 },
  { name: 'blue background', w: 320, h: 420, q: [{ x: 60, y: 40 }, { x: 270, y: 70 }, { x: 250, y: 390 }, { x: 40, y: 360 }], bg: [40, 70, 150] },
  { name: 'grey desk', w: 320, h: 420, q: [{ x: 70, y: 60 }, { x: 260, y: 50 }, { x: 270, y: 370 }, { x: 60, y: 380 }], bg: [150, 150, 152] },
  { name: 'dark desk', w: 320, h: 420, q: [{ x: 50, y: 60 }, { x: 270, y: 50 }, { x: 275, y: 370 }, { x: 45, y: 380 }], bg: [35, 32, 30] },
];

for (const c of CASES) {
  test(`finds the paper edges: ${c.name}`, { skip }, () => {
    const r = scan.detectDocument(render(c.w, c.h, c.q, c), c.w, c.h);
    assert.ok(r, 'document found');
    const want = scan.orderQuad(c.q);
    const err = Math.max(...r.quad.map((p, i) => Math.hypot(p.x - want[i].x, p.y - want[i].y)));
    assert.ok(err < Math.min(c.w, c.h) * 0.04, `largest corner error ${err.toFixed(1)} px`);
  });
}

// Hard photos (paper as bright as the table): better no automatic crop (the user drags the corners) than a wrong one
for (const c of [
  { name: 'light table, strong shadow', bg: [200, 196, 188], shadow: 0.25 },
  { name: 'white paper on a white desk', bg: [236, 236, 236], paper: [250, 250, 250], shadow: 0, texture: 0, noise: 10 },
]) {
  test(`hard photo is never cropped wrongly: ${c.name}`, { skip }, () => {
    const q = [{ x: 40, y: 50 }, { x: 260, y: 40 }, { x: 270, y: 360 }, { x: 30, y: 350 }];
    const r = scan.detectDocument(render(300, 400, q, c), 300, 400);
    if (!r) return;
    const want = scan.orderQuad(q);
    const err = Math.max(...r.quad.map((p, i) => Math.hypot(p.x - want[i].x, p.y - want[i].y)));
    assert.ok(err < 12, `wrong crop: corner error ${err.toFixed(1)} px`);
  });
}

test('no paper in the photo → nothing is cropped automatically', { skip }, () => {
  const off = [{ x: -10, y: -10 }, { x: -5, y: -10 }, { x: -5, y: -5 }, { x: -10, y: -5 }];
  assert.equal(scan.detectDocument(render(300, 400, off), 300, 400), null);
});

test('straightening keeps the picture: a full-frame rectangle maps onto itself', { skip }, () => {
  const src = render(200, 200, [{ x: 0, y: 0 }, { x: 199, y: 0 }, { x: 199, y: 199 }, { x: 0, y: 199 }], { lines: false, shadow: false, noise: 0 });
  const q = [{ x: 0, y: 0 }, { x: 200, y: 0 }, { x: 200, y: 200 }, { x: 0, y: 200 }];
  const { w, h } = scan.outputSize(q);
  assert.ok(Math.abs(w - 200) <= 2 && Math.abs(h - 200) <= 2, `${w}×${h}`);
  const out = scan.warp(src, 200, 200, q, w, h);
  assert.deepEqual([out[0], out[1], out[2]], [245, 243, 238]);
});
