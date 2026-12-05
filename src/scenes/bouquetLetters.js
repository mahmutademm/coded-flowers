// Bouquet I — "Lilies in Letters" (spec §4, §5.1). Owner: W3 (rework of W2's version).
//
// A dome of ten lilies painted with tiny bold glyphs, each lily a solid six-point star.
//
// Pipeline (once per resize)
// 1. Geometry: lilies (core lilyFlower), stems + leaf blades, fitted to ~84% of the viewport.
// 2. Every lily is rasterized ON ITS OWN into a small cell list (its petals are never carved away by
//    other lilies). Inside a lily: throat disc, 3 outer sepals, 3 inner petals, stamens on top.
//    Stems + leaves form one more "base" layer behind all lilies.
// 3. Layers are composited back -> front into the GlyphGrid (top owner per cell). Where a lily's edge
//    lies over something behind it, that edge cell is darkened (1-cell outline on the FRONT petal).
//    The composite drives the color palette (quantizer), the particle targets and the shimmer.
// 4. Each layer is baked to its own small offscreen canvas with a black backing under its glyphs,
//    so at draw time a lily simply occludes whatever is behind it.
//
// Per frame
// - p < 0.55: particles-as-cells assemble from scattered positions (alpha-bucketed batches).
// - p >= 0.55: starfield + layers drawn back -> front, each lily offset by a slow simplex sway
//   (snapped to device pixels so glyphs stay crisp), then ~3% shimmer glyph swaps on top.
// - reduced motion: settled layers with a simple fade on p; no assemble, sway or shimmer.
import {
  Affine, lilyFlower, lilyPetalPoints, petalUV, leafBladePoints, fitBBox, makePoly, inPoly, unionBBox, quadPoint, bboxOf,
} from '../core/geometry.js';
import { GlyphGrid, GlyphBatch, RAMP, RAMP_INDEX, ensureFonts, setupCanvas, createLayer, charOf } from '../core/glyphGrid.js';
import { makeRng, makeNoise } from '../core/noise.js';
import { mixRgb } from '../core/color.js';
import { clamp01, smoothstep, seg, easeOutCubic } from '../core/ease.js';
import { createStarfield } from '../core/starfield.js';

const COLORS = {
  crimson: { tip: [226, 18, 52], deep: [150, 6, 34] },
  pink: { tip: [255, 52, 168], deep: [196, 22, 120] },
  peach: { tip: [255, 156, 108], deep: [240, 108, 74] },
  cream: { tip: [255, 232, 206], deep: [246, 182, 168] },
  gold: { tip: [255, 198, 28], deep: [232, 148, 10] },
};
const THROAT = [255, 247, 196];
const FRECKLED = new Set(['crimson', 'pink']);
const ASSEMBLE_END = 0.55;
let BACKING = 0.18;
const HOLD_FPS = 15; // the settled bouquet redraws (sway + shimmer + twinkle) at this rate
const SHIMMER_FRAC = 0.04; // cells swapped per redraw (≈ 2.5–3% of lit cells per 60 fps frame-equivalent)

// Landscape layout in design units: [cx, cy, L, color]. Index = id; DRAW_ORDER = back -> front.
const LAYOUT = [
  [-175, -195, 100, 'cream'],
  [-5, -268, 100, 'peach'],
  [168, -205, 100, 'gold'],
  [262, -40, 96, 'pink'],
  [-262, -30, 96, 'gold'],
  [-8, -105, 124, 'crimson'],
  [-150, 62, 118, 'pink'],
  [148, 55, 116, 'cream'],
  [222, 205, 92, 'crimson'],
  [-12, 192, 116, 'peach'],
];
const DRAW_ORDER = [1, 0, 2, 4, 3, 5, 6, 7, 8, 9];

// Thin polygon around a polyline (stems).
function ribbon(points, radius) {
  const left = [], right = [];
  for (let k = 0; k < points.length; k += 2) {
    const a = Math.max(0, k - 2), b = Math.min(points.length - 2, k + 2);
    const dx = points[b] - points[a], dy = points[b + 1] - points[a + 1];
    const len = Math.hypot(dx, dy) || 1;
    left.push(points[k] - (dy / len) * radius, points[k + 1] + (dx / len) * radius);
    right.unshift(points[k + 1] - (dx / len) * radius);
    right.unshift(points[k] + (dy / len) * radius);
  }
  return makePoly([...left, ...right]);
}

function slopeChar(dx, dy) {
  const a = (Math.abs(Math.atan2(dy, dx)) * 180) / Math.PI;
  if (a > 66 && a < 114) return '|';
  if (a < 22 || a > 158) return '-';
  return dx * dy < 0 ? '/' : '\\';
}

const scale = (c, k) => [c[0] * k, c[1] * k, c[2] * k];
const clampC = (c) => [Math.max(0, Math.min(255, c[0])), Math.max(0, Math.min(255, c[1])), Math.max(0, Math.min(255, c[2]))];

export function createScene(canvas, { seed, isMobile, reducedMotion }) {
  const rng = makeRng(seed).fork('letters');
  const noise = makeNoise(rng.fork('surface').seed);
  const stars = createStarfield({ seed: rng.fork('sky').seed, count: 120, maxAlpha: 0.34 });
  const grid = new GlyphGrid({ maxColors: 96, weight: 700, lineHeight: 1 });
  const batch = new GlyphBatch();
  const backBatch = new GlyphBatch(); // reused as a per-bucket rect list for shimmer backings
  let ctx = null, w = 0, h = 0, dpr = 1, p = 0;
  let layers = []; // [{ id, canvas, x0, y0, cells:Int32Array, codes, keys, flower }] base first, then DRAW_ORDER
  let compLayer = null; // Int16Array: layer index owning each composite cell (-1 none)
  let lit = null, shimmerCells = null, shimmerIdx = null, frame = 0, lastStep = -1;
  let particles = null, particleStyles = null, glow = null, backingStyles = [];
  const uv = { t: 0, d: 0, side: 0 }, local = [0, 0];

  /* ------------------------------------------------------------ geometry */
  function buildGeometry() {
    const portrait = w / h < 0.8;
    const gr = rng.fork(portrait ? 'portrait' : 'wide');
    // layout centroid: every lily is pulled 8% toward it to close the gaps inside the dome
    const mx = LAYOUT.reduce((a, l) => a + l[0], 0) / LAYOUT.length, my = LAYOUT.reduce((a, l) => a + l[1], 0) / LAYOUT.length;
    const flowers = LAYOUT.map(([x0, y0, L, color], id) => {
      const x = mx + (x0 - mx) * 0.92, y = my + (y0 - my) * 0.92;
      const cx = (portrait ? 0.52 : 0.8) * x, cy = (portrait ? 1.22 : 0.8) * y, LL = (portrait ? 1.06 : 1.18) * L;
      const r = gr.fork(`lily-${id}`);
      const f = lilyFlower({
        cx, cy, L: LL, W: LL * r.range(0.235, 0.26), curl: r.range(0.07, 0.13), back: r.range(0.05, 0.1),
        tilt: r.range(0.08, 0.38), facing: r.range(-0.5, 0.5), rotation: r.range(-0.5, 0.5),
        outerScale: { L: 1.03, W: 0.86 }, stamenLen: 0.56,
      }, r);
      return { ...f, id, L: LL, colorName: color, col: COLORS[color] };
    });
    // stems converge to one gathering point below the dome; leaves fan out of it
    const baseY = portrait ? 500 : 360;
    const stems = [];
    flowers.forEach((f, k) => {
      const pts = [];
      const bx = (k - 4.5) * 1.8;
      for (let i = 0; i <= 40; i++) {
        quadPoint([bx, baseY], [f.center[0] * 0.25, baseY - 140], f.center, i / 40, local);
        pts.push(local[0], local[1]);
      }
      stems.push({ poly: ribbon(pts, 2.6) });
    });
    const lr = gr.fork('leaves');
    const leaves = [];
    for (let k = 0; k < 26; k++) {
      const side = k % 2 ? 1 : -1;
      const spread = lr.range(0.08, 1.0);
      const L = lr.range(150, 250) * (1.1 - spread * 0.3);
      const m = new Affine().translate(lr.range(-14, 14), baseY - lr.range(0, 40)).rotate(side * spread * 1.0);
      const params = { L, W: L * lr.range(0.08, 0.12), bend: -side * lr.range(0.05, 0.25) };
      leaves.push({ m, params, spread });
    }
    leaves.sort((a, b) => b.spread - a.spread); // outer blades at the back

    // back filler inside the dome (drawn behind every lily): outward-pointing leaves + closed buds,
    // so no black voids show between the blooms
    const fr = gr.fork('filler');
    const ccx = flowers.reduce((a, f) => a + f.center[0], 0) / flowers.length;
    const ccy = flowers.reduce((a, f) => a + f.center[1], 0) / flowers.length;
    const meanL = flowers.reduce((a, f) => a + f.L, 0) / flowers.length;
    const filler = [];
    // backmost: a dim foliage mass filling the dome's interior
    const spanX = Math.max(...flowers.map((f) => Math.abs(f.center[0] - ccx)));
    const spanY = Math.max(...flowers.map((f) => Math.abs(f.center[1] - ccy)));
    filler.push({ kind: 'foliage', cx: ccx, cy: ccy, rx: spanX * 0.85, ry: spanY * 0.8 });
    for (let k = 0; k < 20; k++) {
      const a = (k / 20) * Math.PI * 2 + fr.range(-0.2, 0.2);
      const rad = fr.range(0.05, 0.55);
      const ox = ccx + Math.cos(a) * rad * spanX, oy = ccy + Math.sin(a) * rad * spanY;
      const L = meanL * fr.range(0.9, 1.35) * (portrait ? 0.75 : 1);
      // local blade tip is (0,-L): rotate so it points away from the centroid
      const rot = Math.atan2(Math.cos(a), -Math.sin(a)) + fr.range(-0.35, 0.35);
      const m = new Affine().translate(ox, oy).rotate(rot);
      filler.push({ kind: 'leaf', m, params: { L, W: L * fr.range(0.13, 0.17), bend: fr.range(-0.15, 0.15) } });
    }
    const budColors = ['pink', 'cream', 'peach', 'gold', 'crimson', 'pink'];
    for (let k = 0; k < budColors.length; k++) {
      const a = fr.range(0, Math.PI * 2);
      const rad = fr.range(0.45, 0.85);
      const ox = ccx + Math.cos(a) * rad * spanX, oy = ccy + Math.sin(a) * rad * spanY;
      const L = meanL * fr.range(0.55, 0.7);
      const rot = Math.atan2(Math.cos(a), -Math.sin(a)) * 0.6 + fr.range(-0.3, 0.3); // buds lean upward-out
      const m = new Affine().translate(ox, oy).rotate(rot);
      filler.push({ kind: 'bud', m, params: { L, W: L * 0.16, curl: 0, back: 0 }, col: COLORS[budColors[k]] });
    }
    return { flowers, stems, leaves, filler, portrait };
  }

  /* ------------------------------------------------------------ raster helpers */
  function cellRange(b) {
    return {
      c0: Math.max(0, grid.colAt(b.x0)), c1: Math.min(grid.cols - 1, grid.colAt(b.x1)),
      r0: Math.max(0, grid.rowAt(b.y0)), r1: Math.min(grid.rows - 1, grid.rowAt(b.y1)),
    };
  }

  /** A layer under construction: dense local arrays over its cell rect. */
  function makeLocal(R) {
    const lw = R.c1 - R.c0 + 1, lh = R.r1 - R.r0 + 1;
    return { R, lw, lh, code: new Uint16Array(lw * lh), rgb: new Float32Array(lw * lh * 3), part: new Int16Array(lw * lh).fill(-1) };
  }
  function lput(Lc, c, r, ch, rgb, part) {
    if (c < Lc.R.c0 || c > Lc.R.c1 || r < Lc.R.r0 || r > Lc.R.r1) return;
    const k = (r - Lc.R.r0) * Lc.lw + (c - Lc.R.c0);
    Lc.code[k] = typeof ch === 'number' ? ch : ch.charCodeAt(0);
    Lc.rgb[k * 3] = rgb[0]; Lc.rgb[k * 3 + 1] = rgb[1]; Lc.rgb[k * 3 + 2] = rgb[2];
    Lc.part[k] = part;
  }

  const jit = (c, r, s = 0) => {
    let x = Math.imul(c + 1, 374761393) ^ Math.imul(r + 7, 668265263) ^ Math.imul(s + 3, 2246822519);
    x = Math.imul(x ^ (x >>> 13), 1274126177);
    return ((x ^ (x >>> 16)) >>> 0) / 4294967296;
  };
  const glyphAt = (g) => RAMP[Math.round(clamp01(g) * (RAMP.length - 1))];

  /** Fill isolated empty cells (numeric misses of petalUV) from a filled neighbour. */
  function fillHoles(Lc) {
    const { lw, lh, code, rgb, part } = Lc;
    for (let pass = 0; pass < 2; pass++) {
      for (let r = 1; r < lh - 1; r++) {
        for (let c = 1; c < lw - 1; c++) {
          const k = r * lw + c;
          if (code[k]) continue;
          const nb = [k - 1, k + 1, k - lw, k + lw];
          let cnt = 0, src = -1;
          for (const q of nb) if (code[q] && part[q] < 90) { cnt++; src = q; }
          if (cnt < 3) continue;
          code[k] = code[src];
          rgb[k * 3] = rgb[src * 3]; rgb[k * 3 + 1] = rgb[src * 3 + 1]; rgb[k * 3 + 2] = rgb[src * 3 + 2];
          part[k] = part[src];
        }
      }
    }
  }

  /* ------------------------------------------------------------ lily */
  function rasterLily(f, fit) {
    // screen-space parts, back -> front within the flower
    const parts = [];
    const fa = fit.affine, finv = fa.invert();
    // throat disc fills the gap where the six petal bases meet
    const tr = f.L * 0.15;
    const [fcx, fcy] = f.center;
    const cS = fa.apply(fcx, fcy, [0, 0]);
    parts.push({ kind: 'throat', bbox: { x0: cS[0] - tr * fit.s, x1: cS[0] + tr * fit.s, y0: cS[1] - tr * fit.s, y1: cS[1] + tr * fit.s } });
    for (const pt of f.petals) {
      const inv = pt.inv.clone().multiply(finv);
      const pts = fa.applyFlat(pt.poly.pts);
      // screen direction of the petal axis, for the midrib glyph
      const m = fa.clone().multiply(pt.m);
      parts.push({ kind: 'petal', inner: pt.kind === 'inner', inv, params: pt.params, bbox: bboxOf(pts), vertical: slopeChar(-m.c, -m.d) === '|' });
    }
    const box = unionBBox(parts.map((q) => q.bbox));
    box.x0 -= 4; box.y0 -= 4; box.x1 += 4; box.y1 += 4;
    const Lc = makeLocal(cellRange(box));
    const col = f.col;
    const freckled = FRECKLED.has(f.colorName);
    for (let r = Lc.R.r0; r <= Lc.R.r1; r++) {
      const y = grid.cellCenterY(r);
      for (let c = Lc.R.c0; c <= Lc.R.c1; c++) {
        const x = grid.cellCenterX(c);
        // front -> back: first hit wins
        for (let k = parts.length - 1; k >= 0; k--) {
          const q = parts[k], b = q.bbox;
          if (x < b.x0 || x > b.x1 || y < b.y0 || y > b.y1) continue;
          const j = jit(c, r, f.id);
          if (q.kind === 'throat') {
            const d = Math.hypot(x - cS[0], y - cS[1]) / (tr * fit.s);
            if (d > 1) continue;
            const color = mixRgb(THROAT, [255, 255, 235], 1 - d);
            lput(Lc, c, r, glyphAt(0.86 + j * 0.12), scale(color, 0.92 + 0.08 * (1 - d)), k);
            break;
          }
          q.inv.apply(x, y, local);
          const res = petalUV(local[0], local[1], q.params, uv);
          if (!res || res.d > 1) continue;
          const { t, d } = res;
          // color: pale-yellow throat only in the inner ~25% of t, saturated hue beyond, deeper tip
          let color = mixRgb(THROAT, col.tip, smoothstep(0.06, 0.28, t));
          // deeper, more saturated toward the edges and the tip; a lighter streak along the midrib
          color = mixRgb(color, col.deep, clamp01(smoothstep(0.45, 1, d) * 0.55 + smoothstep(0.6, 1, t) * 0.3));
          color = mixRgb(color, [255, 255, 255], (1 - smoothstep(0, 0.35, d)) * 0.22 * smoothstep(0.1, 0.3, t));
          let shade = 0.7 + 0.3 * (1 - d * d);
          shade *= 1 + 0.06 * Math.sin(d * res.side * 9.4 + t * 2); // faint lengthwise veins
          if (d > 0.85) shade *= 0.72; // darker edge band (still drawn, never empty)
          if (!q.inner) shade *= 0.9; // sepals sit a little deeper
          shade *= 1 + (j - 0.5) * 0.16; // ±8% lightness jitter
          let g = 0.55 + 0.4 * (1 - d * d) - (d > 0.85 ? 0.14 : 0) + (jit(r, c, 9) - 0.5) * 0.06;
          let ch;
          if (q.vertical && d < 0.08 && t > 0.1 && t < 0.92) {
            ch = '|!i'[Math.floor(j * 3)];
            shade = Math.min(1.1, shade * 1.06);
          } else if (freckled && t > 0.15 && t < 0.55 && d < 0.72 &&
            noise.n2(local[0] / (f.L * 0.07) + f.id * 13, local[1] / (f.L * 0.07)) > 0.62) {
            ch = j > 0.5 ? '•' : '.';
            color = [118, 8, 38];
            shade = 1;
          } else {
            ch = glyphAt(g);
          }
          lput(Lc, c, r, ch, clampC(scale(color, shade)), k);
          break;
        }
      }
    }
    fillHoles(Lc);
    // stamens on top: filaments + amber anthers
    const tmp = [0, 0], prev = [0, 0];
    for (const st of f.stamens) {
      const n = st.pts.length / 2;
      for (let i = 1; i < n; i++) {
        fa.apply(st.pts[i * 2], st.pts[i * 2 + 1], tmp);
        fa.apply(st.pts[i * 2 - 2], st.pts[i * 2 - 1], prev);
        if (i < n * 0.32) continue;
        lput(Lc, grid.colAt(tmp[0]), grid.rowAt(tmp[1]), slopeChar(tmp[0] - prev[0], tmp[1] - prev[1]), [214, 238, 160], 90);
      }
      const a = fa.apply(st.anther[0], st.anther[1], [0, 0]);
      const ac = grid.colAt(a[0]), ar = grid.rowAt(a[1]);
      const j = jit(ac, ar, 5);
      lput(Lc, ac, ar, '@', [226, 120, 28], 91);
      lput(Lc, ac + (j > 0.5 ? 1 : -1), ar, j > 0.3 ? '@' : '0', [150, 62, 18], 91);
    }
    return Lc;
  }

  /* ------------------------------------------------------------ stems + leaves */
  function rasterBase(geo, fit) {
    const fa = fit.affine, finv = fa.invert();
    const parts = [];
    for (const fl of geo.filler) {
      if (fl.kind === 'foliage') {
        const c0 = fa.apply(fl.cx, fl.cy, [0, 0]);
        const rx = fl.rx * fit.s, ry = fl.ry * fit.s;
        const poly = makePoly([c0[0] - rx, c0[1] - ry, c0[0] + rx, c0[1] - ry, c0[0] + rx, c0[1] + ry, c0[0] - rx, c0[1] + ry]);
        parts.push({ kind: 'foliage', cx: c0[0], cy: c0[1], rx, ry, poly, bbox: poly.bbox });
        continue;
      }
      const local = fl.kind === 'bud' ? lilyPetalPoints({ ...fl.params, n: 12 }) : leafBladePoints({ ...fl.params, n: 16 });
      const pts = fa.applyFlat(fl.m.applyFlat(local));
      parts.push({ kind: fl.kind, inv: fl.m.invert().multiply(finv), params: fl.params, bbox: bboxOf(pts), poly: makePoly(pts), col: fl.col, dim: 0.72 });
    }
    for (const lf of geo.leaves) {
      const pts = fa.applyFlat(lf.m.applyFlat(leafBladePoints({ ...lf.params, n: 16 })));
      parts.push({ kind: 'leaf', inv: lf.m.invert().multiply(finv), params: lf.params, bbox: bboxOf(pts), poly: makePoly(pts) });
    }
    for (const st of geo.stems) {
      const poly = makePoly(fa.applyFlat(st.poly.pts));
      parts.push({ kind: 'stem', poly, bbox: poly.bbox });
    }
    const box = unionBBox(parts.map((q) => q.bbox));
    const Lc = makeLocal(cellRange(box));
    for (let r = Lc.R.r0; r <= Lc.R.r1; r++) {
      const y = grid.cellCenterY(r);
      for (let c = Lc.R.c0; c <= Lc.R.c1; c++) {
        const x = grid.cellCenterX(c);
        for (let k = parts.length - 1; k >= 0; k--) {
          const q = parts[k], b = q.bbox;
          if (x < b.x0 || x > b.x1 || y < b.y0 || y > b.y1) continue;
          if (!inPoly(x, y, q.poly)) continue;
          const j = jit(c, r, 77);
          if (q.kind === 'foliage') {
            // soft-edged ellipse of dark leafy texture (sits behind everything)
            const ex = (x - q.cx) / q.rx, ey = (y - q.cy) / q.ry;
            const e = ex * ex + ey * ey + noise.n2(x * 0.05, y * 0.05) * 0.18;
            if (e > 1) continue;
            const v = 0.5 + 0.5 * noise.n2(x * 0.03 + 11, y * 0.045);
            const color = scale(mixRgb([20, 66, 32], [64, 128, 56], v), 0.55 + j * 0.15);
            const ch = v > 0.62 ? '/\\|'[Math.floor(j * 3)] : glyphAt(0.45 + 0.35 * v);
            lput(Lc, c, r, ch, clampC(color), k);
          } else if (q.kind === 'stem') {
            lput(Lc, c, r, '|!/l'[Math.floor(j * 4)], mixRgb([47, 125, 50], [139, 195, 74], j * 0.7), k);
          } else if (q.kind === 'bud') {
            // closed lily bud: green base blushing into its flower color toward the tip
            q.inv.apply(x, y, local);
            const res = petalUV(local[0], local[1], q.params, uv);
            if (!res) continue;
            const { t, d } = res;
            let color = mixRgb([96, 168, 70], q.col.tip, smoothstep(0.3, 0.75, t));
            color = scale(color, (0.7 + 0.3 * (1 - d * d)) * (d > 0.8 ? 0.7 : 1) * q.dim * (0.92 + j * 0.16));
            lput(Lc, c, r, d < 0.12 ? '|' : glyphAt(0.62 + 0.3 * (1 - d) + j * 0.05), clampC(color), k);
          } else {
            q.inv.apply(x, y, local);
            const P = q.params;
            const t = clamp01(-local[1] / P.L);
            const hw = P.W * Math.pow(Math.sin(Math.PI * Math.pow(t, 0.85)), 0.9) * (1 - 0.25 * t);
            const rib = clamp01(Math.abs(local[0] - P.bend * P.L * t * t) / Math.max(0.01, hw));
            let color = mixRgb([30, 104, 44], [146, 214, 84], clamp01(0.15 + 0.8 * (1 - rib * rib) - 0.2 * t));
            color = scale(color, (rib > 0.85 ? 0.7 : 1) * (0.88 + j * 0.16) * (q.dim || 1));
            const ch = rib < 0.12 ? '|' : glyphAt(0.6 + 0.3 * (1 - rib) + j * 0.06);
            lput(Lc, c, r, ch, clampC(color), k);
          }
          break;
        }
      }
    }
    return Lc;
  }

  /* ------------------------------------------------------------ build */
  function rebuild() {
    const mobile = isMobile || w <= 760;
    grid.configure(w, h, dpr, mobile ? 5.5 : 7.5);
    BACKING = mobile ? 0.24 : 0.18; // tiny glyphs leave more black between them
    const geo = buildGeometry();
    // fit everything (petal polys + leaves + stems) into ~84% of the viewport
    const boxes = [];
    for (const f of geo.flowers) boxes.push(f.bbox);
    for (const lf of geo.leaves) boxes.push(bboxOf(lf.m.applyFlat(leafBladePoints({ ...lf.params, n: 8 }))));
    for (const fl of geo.filler) if (fl.m) boxes.push(bboxOf(fl.m.applyFlat(leafBladePoints({ ...fl.params, n: 8 }))));
    const fit = fitBBox(unionBBox(boxes), w, h, geo.portrait ? 0.88 : 0.86, { offsetY: h * 0.01 });

    const locals = [{ Lc: rasterBase(geo, fit), flower: null }];
    for (const id of DRAW_ORDER) locals.push({ Lc: rasterLily(geo.flowers[id], fit), flower: geo.flowers[id] });

    // composite back -> front with front-petal outlines where an edge lies over something behind
    grid.clear();
    const n = grid.n;
    compLayer = new Int16Array(n).fill(-1);
    const cols = grid.cols;
    locals.forEach(({ Lc, flower }, li) => {
      const { R, lw, lh, code, rgb, part } = Lc;
      for (let lr = 0; lr < lh; lr++) {
        for (let lc = 0; lc < lw; lc++) {
          const k = lr * lw + lc;
          if (!code[k]) continue;
          const c = R.c0 + lc, r = R.r0 + lr;
          if (flower) {
            let outline = false;
            const pk = part[k];
            for (let dd = 0; dd < 4 && !outline; dd++) {
              const nc = lc + (dd === 0 ? 1 : dd === 1 ? -1 : 0), nr = lr + (dd === 2 ? 1 : dd === 3 ? -1 : 0);
              const inside = nc >= 0 && nr >= 0 && nc < lw && nr < lh;
              const nk = nr * lw + nc;
              if (inside && code[nk]) {
                // inner petal over an outer sepal of the same lily
                if (pk < 90 && part[nk] < pk && part[nk] >= 1) outline = true;
              } else {
                const gc = c + (nc - lc), gr = r + (nr - lr);
                if (gc >= 0 && gr >= 0 && gc < cols && gr < grid.rows && compLayer[gr * cols + gc] >= 0) outline = true;
              }
            }
            if (outline && pk < 90) {
              rgb[k * 3] *= 0.38; rgb[k * 3 + 1] *= 0.38; rgb[k * 3 + 2] *= 0.38;
              part[k] = 99; // marks an outline cell (darker backing too)
            }
          }
          const i = r * cols + c;
          grid.set(i, code[k], rgb[k * 3], rgb[k * 3 + 1], rgb[k * 3 + 2]);
          compLayer[i] = li;
        }
      }
    });
    grid.quantize();
    backingStyles = grid.quant.palette.map((c) => `rgb(${(c[0] * BACKING) | 0},${(c[1] * BACKING) | 0},${(c[2] * BACKING) | 0})`);

    // bake one small canvas per layer (black backing under lily glyphs so they occlude)
    layers = locals.map(({ Lc, flower }, li) => {
      const { R, lw, lh, code, rgb, part } = Lc;
      const x0 = grid.cellX(R.c0) - 2, y0 = grid.cellY(R.r0) - 2;
      const L = createLayer(lw * grid.cw + 4, lh * grid.ch + 4, dpr);
      const lctx = L.ctx;
      lctx.translate(-x0, -y0);
      // tinted backing (cell color x0.2) under every glyph: petals read as solid shapes and a
      // lily occludes whatever lies behind it. Grouped by palette bucket.
      const groups = new Map();
      for (let k = 0; k < code.length; k++) {
        if (!code[k]) continue;
        const b = grid.bucketOf(rgb[k * 3] | 0, rgb[k * 3 + 1] | 0, rgb[k * 3 + 2] | 0);
        // outline + stamen cells get a weaker backing (keyed apart from the normal one)
        const key = part[k] >= 90 ? b + 10000 : b;
        let g = groups.get(key);
        if (!g) groups.set(key, (g = []));
        g.push(k);
      }
      for (const [key, list] of groups) {
        const weak = key >= 10000;
        const c = grid.quant.palette[weak ? key - 10000 : key];
        const kb = weak ? BACKING * 0.55 : BACKING;
        lctx.fillStyle = `rgb(${(c[0] * kb) | 0},${(c[1] * kb) | 0},${(c[2] * kb) | 0})`;
        lctx.beginPath();
        for (const k of list) {
          const c = R.c0 + (k % lw), r = R.r0 + Math.floor(k / lw);
          lctx.rect(grid.cellX(c) - 0.3, grid.cellY(r) - 0.3, grid.cw + 0.6, grid.ch + 0.6);
        }
        lctx.fill();
      }
      grid.applyFont(lctx);
      for (let k = 0; k < code.length; k++) {
        if (!code[k]) continue;
        const c = R.c0 + (k % lw), r = R.r0 + Math.floor(k / lw);
        batch.add(grid.bucketOf(rgb[k * 3] | 0, rgb[k * 3 + 1] | 0, rgb[k * 3 + 2] | 0), code[k], grid.textX(c), grid.textY(r));
      }
      batch.flush(lctx, grid.styles);
      return { canvas: L.canvas, x0, y0, w: lw * grid.cw + 4, h: lh * grid.ch + 4, flower, li, dx: 0, dy: 0 };
    });

    // baked bloom: composite cells as rects in a 1/4-res layer, plus a 1/10-res copy (soft halo)
    const g1 = document.createElement('canvas');
    g1.width = Math.max(1, Math.ceil(w / 4)); g1.height = Math.max(1, Math.ceil(h / 4));
    const g1c = g1.getContext('2d');
    g1c.scale(0.25, 0.25);
    const styles = grid.styles;
    for (let b = 0; b < styles.length; b++) {
      g1c.fillStyle = styles[b];
      g1c.beginPath();
      for (let i = 0; i < n; i++) {
        if (!grid.code[i] || grid.bucket[i] !== b) continue;
        const c = i % cols, r = (i - c) / cols;
        g1c.rect(grid.cellX(c), grid.cellY(r), grid.cw, grid.ch);
      }
      g1c.fill();
    }
    const g2 = document.createElement('canvas');
    g2.width = Math.max(1, Math.ceil(w / 10)); g2.height = Math.max(1, Math.ceil(h / 10));
    const g2c = g2.getContext('2d');
    g2c.imageSmoothingEnabled = true;
    g2c.drawImage(g1, 0, 0, g2.width, g2.height);
    // pre-blend both glow passes into one 1/4-res canvas: a single additive blit per frame
    const gm = document.createElement('canvas');
    gm.width = g1.width; gm.height = g1.height;
    const gmc = gm.getContext('2d');
    gmc.imageSmoothingEnabled = true;
    gmc.globalCompositeOperation = 'lighter';
    gmc.globalAlpha = 0.2;
    gmc.drawImage(g1, 0, 0);
    gmc.globalAlpha = 0.22;
    gmc.drawImage(g2, 0, 0, gm.width, gm.height);
    glow = gm;

    // lit composite cells -> particles + shimmer
    const litList = [];
    for (let i = 0; i < n; i++) if (grid.isLit(i)) litList.push(i);
    lit = Int32Array.from(litList);
    // shimmer candidates: ramp-glyph cells in a seeded random order; each step swaps one slice
    const sr = rng.fork('cell-light');
    const cand = [];
    for (const i of lit) {
      const idx = RAMP_INDEX.get(charOf(grid.code[i]));
      if (idx !== undefined) cand.push(i);
    }
    for (let k = cand.length - 1; k > 0; k--) {
      const m = Math.floor(sr() * (k + 1));
      const tmp = cand[k]; cand[k] = cand[m]; cand[m] = tmp;
    }
    shimmerCells = Int32Array.from(cand);
    shimmerIdx = Int8Array.from(cand, (i) => RAMP_INDEX.get(charOf(grid.code[i])));
    buildParticles();
    frame = 0;
  }

  function buildParticles() {
    const count = lit.length;
    particles = {
      count, sx: new Float32Array(count), sy: new Float32Array(count), tx: new Float32Array(count), ty: new Float32Array(count),
      delay: new Float32Array(count), code: new Uint16Array(count), key: new Int16Array(count),
    };
    const scatter = rng.fork('scatter');
    const cx = w / 2, cy = h * 0.46;
    let maxD = 1;
    for (let j = 0; j < count; j++) {
      const i = lit[j], c = i % grid.cols, r = (i - c) / grid.cols;
      maxD = Math.max(maxD, Math.hypot(grid.cellCenterX(c) - cx, grid.cellCenterY(r) - cy));
    }
    for (let j = 0; j < count; j++) {
      const i = lit[j], c = i % grid.cols, r = (i - c) / grid.cols;
      particles.tx[j] = grid.textX(c);
      particles.ty[j] = grid.textY(r);
      particles.sx[j] = scatter.range(-w * 0.15, w * 1.15);
      particles.sy[j] = scatter.range(-h * 0.15, h * 1.15);
      particles.delay[j] = (Math.hypot(grid.cellCenterX(c) - cx, grid.cellCenterY(r) - cy) / maxD) * 0.35;
      particles.code[j] = grid.code[i];
      particles.key[j] = grid.bucket[i];
    }
    // opacity is bucketed too: no per-character fillStyle changes during assembly
    const S = grid.styles;
    particleStyles = [];
    for (let level = 0; level < 12; level++) {
      const a = ((level + 1) / 12).toFixed(3);
      for (const s of S) particleStyles.push(s.replace('rgb(', 'rgba(').replace(')', `,${a})`));
    }
  }

  /* ------------------------------------------------------------ frame parts */
  function assemble() {
    grid.applyFont(ctx);
    const q = (p / ASSEMBLE_END) * 0.8; // delay (≤0.35) + travel (0.45) fit in the first 55%
    const P = particles, NS = grid.styles.length;
    const rest = 0.28 + 0.12 * seg(p, 0, 0.2); // resting alpha of not-yet-moving glyphs
    for (let j = 0; j < P.count; j++) {
      const k = easeOutCubic(clamp01((q - P.delay[j]) / 0.45));
      // before they move, 1 in 5 is visible: sparse but present while the intro title scrolls away
      if (k === 0 && j % 5 !== 0) continue;
      const alpha = k === 0 ? rest : Math.max(rest, smoothstep(0, 0.7, k));
      const level = Math.min(11, Math.floor(alpha * 12));
      batch.add(level * NS + P.key[j], P.code[j], P.sx[j] + (P.tx[j] - P.sx[j]) * k, P.sy[j] + (P.ty[j] - P.sy[j]) * k);
    }
    batch.flush(ctx, particleStyles);
  }

  function updateSway(t, amp) {
    for (const L of layers) {
      if (!L.flower || !amp) { L.dx = 0; L.dy = 0; continue; }
      const id = L.flower.id;
      // device-pixel snapped so the baked glyphs are never resampled
      L.dx = Math.round(noise.n2(t * 0.2, id * 7.7) * 3 * amp * dpr) / dpr;
      L.dy = Math.round(noise.n2(t * 0.2 + 47, id * 7.7) * 1.5 * amp * dpr) / dpr;
    }
  }

  function drawLayers(glowAmt = 1) {
    for (const L of layers) ctx.drawImage(L.canvas, L.x0 + L.dx, L.y0 + L.dy, L.w, L.h);
    drawGlow(glowAmt);
  }

  function drawGlow(k) {
    if (!glow || k <= 0) return;
    const a = ctx.globalAlpha;
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    ctx.imageSmoothingEnabled = true;
    ctx.globalAlpha = a * k;
    ctx.drawImage(glow, 0, 0, w, h);
    ctx.restore();
  }

  function shimmer() {
    grid.applyFont(ctx);
    const cols = grid.cols;
    const N = shimmerCells.length;
    const size = Math.ceil(N * SHIMMER_FRAC);
    const start = (frame * size) % Math.max(1, N);
    for (let q = 0; q < size; q++) {
      const j = (start + q) % N;
      const i = shimmerCells[j];
      const L = layers[compLayer[i]];
      const c = i % cols, r = (i - c) / cols;
      const step = ((j * 7 + frame * 3) % 7) - 3;
      // repaint the cell with its own backing tint (batched per bucket), then the swapped glyph
      backBatch.add(grid.bucket[i], 0, grid.cellX(c) + L.dx - 0.3, grid.cellY(r) + L.dy - 0.3);
      batch.add(grid.bucket[i], RAMP[Math.max(0, Math.min(RAMP.length - 1, shimmerIdx[j] + step))], grid.textX(c) + L.dx, grid.textY(r) + L.dy);
    }
    for (const [key, g] of backBatch.groups) {
      if (!g.n) continue;
      ctx.fillStyle = backingStyles[key];
      ctx.beginPath();
      for (let k = 0; k < g.n; k++) ctx.rect(g.x[k], g.y[k], grid.cw + 0.6, grid.ch + 0.6);
      ctx.fill();
      g.n = 0;
    }
    batch.flush(ctx, grid.styles);
  }

  return {
    init: ensureFonts,
    resize(W, H, DPR) {
      w = W; h = H; dpr = DPR;
      ctx = setupCanvas(canvas, w, h, dpr);
      rebuild();
      lastStep = -1;
    },
    setProgress(v) { p = clamp01(v); },
    tick(t) {
      if (!ctx || !particles) return;
      // settled states only redraw when something visible changed: the canvas keeps its pixels
      const holding = reducedMotion || p >= ASSEMBLE_END;
      if (holding) {
        const step = reducedMotion ? Math.round(p * 400) : Math.floor(t * HOLD_FPS);
        if (step === lastStep) return;
        lastStep = step;
      } else {
        lastStep = -1;
      }
      ctx.globalAlpha = 1;
      ctx.fillStyle = '#000';
      ctx.fillRect(0, 0, w, h);
      stars.draw(ctx, w, h, reducedMotion ? 0 : t);
      if (reducedMotion) {
        updateSway(t, 0);
        ctx.globalAlpha = 0.25 + 0.75 * seg(p, 0, 0.4);
        drawLayers();
        ctx.globalAlpha = 1;
      } else if (p < ASSEMBLE_END) {
        // last stretch: the baked layers (tinted backing + glow) fade in under the landing glyphs
        const k = seg(p, 0.42, ASSEMBLE_END);
        if (k > 0) {
          updateSway(t, 0);
          ctx.globalAlpha = k;
          drawLayers(1);
          ctx.globalAlpha = 1;
        }
        assemble();
      } else {
        updateSway(t, seg(p, ASSEMBLE_END, 0.7));
        drawLayers();
        shimmer();
        frame++;
      }
    },
    start() { lastStep = -1; },
    stop() {},
    destroy() { layers = []; particles = null; lit = null; ctx = null; },
  };
}
