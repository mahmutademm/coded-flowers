// Bouquet II — "Garden, Growing"  (W3 owns this file; spec §4, §5.2)
//
// A terminal-style garden: a pink-white lily, a deep-red rose and a peach tulip grow one after
// another while the visitor scrolls (p is scrubbed, also backwards). Per flower sub-progress q:
//   stem 0–0.3 (cubic Bézier, arc-length reveal, slope chars) · leaves 0.2–0.45 (easeOutBack unfurl)
//   bloom 0.4–0.85 (petals open one at a time) · pollen 0.6–1 (gold glyphs, curl-noise drift).
//
// Rendering
// - Geometry depends only on p, so the glyph grid is re-rasterized only when p (or the size) changes.
//   Cells are stored with a fixed-palette style id (one fillStyle per style, ~150 styles total).
// - Idle sway is applied at draw time as a per-row horizontal float shift per flower (no re-raster).
// - Phosphor glow: bright cells are drawn as small rects into a 1/4-res offscreen layer, which is
//   downscaled again and both are composited back with 'lighter' (no shadowBlur on fillText).
// - HUD: plain fillText, gray labels, white numbers. letters = lit cells + visible pollen this frame.
import { GlyphGrid, ensureFonts, setupCanvas, defaultFontSize, RAMP, MONO, charOf } from '../core/glyphGrid.js';
import { makeRng, makeNoise } from '../core/noise.js';
import { clamp01, lerp, seg, smoothstep, easeOutBack, easeOutCubic, easeInOutSine } from '../core/ease.js';
import { Affine, lilyPetalPoints, petalUV, leafBladePoints, bboxOf, cubicPoint, sampleCurve, pointAtLength } from '../core/geometry.js';

const TAU = Math.PI * 2;
const LV = 8; // brightness levels per hue
const GLOW_LEVEL = 5; // levels >= this glow
const RAMP_CODES = Uint16Array.from([...RAMP].map((c) => c.charCodeAt(0)));
const RL = RAMP_CODES.length;
// Curated sparse -> dense ramps per flower (0 = spec ramp, used by the lily and stems).
const toCodes = (str) => Uint16Array.from([...str].map((c) => c.charCodeAt(0)));
const RAMPS = [RAMP_CODES, toCodes(".-:;=+*xX#%&8@"), toCodes(".:-;=+*xo#%&@")];
const RAMP_ROSE = 1, RAMP_TULIP = 2;
/** Encoded ramp cell: (rampId << 7) | index. */
const rampEnc = (id, b, lo, hi) => (id << 7) | Math.round(lerp(lo, hi, clamp01(b)) * (RAMPS[id].length - 1));
const rampCode = (e) => RAMPS[e >> 7][e & 127];
const CC = (s) => s.charCodeAt(0);
const C = { pipe: CC('|'), slash: CC('/'), back: CC('\\'), dash: CC('-'), under: CC('_'), lpar: CC('('), rpar: CC(')'), tilde: CC('~'), star: CC('*'), o: CC('o'), dot: CC('.'), comma: CC(','), quote: CC("'"), colon: CC(':'), bang: CC('!'), i: CC('i'), at: CC('@'), pct: CC('%'), amp: CC('&'), eight: CC('8'), v: CC('v') };
const ROSE_CORE = [C.at, C.pct, C.amp, C.eight];
const POLLEN_CH = ['.', '·', '*', "'"];

// Growth windows on section progress p (staggered, slightly overlapping).
const Q_RANGE = [
  [0.03, 0.42], // lily
  [0.28, 0.66], // rose
  [0.5, 0.88], // tulip
];
const PETALS_TOTAL = [6, 6, 3]; // rose: spiral heart + 5 scalloped outer petals
const DRAW_ORDER = [1, 2, 0]; // back -> front

/* ------------------------------------------------------------------ helpers */

/** Slope char for a screen direction (y down): | / \ - */
function slopeCode(dx, dy) {
  const a = (Math.abs(Math.atan2(dy, dx)) * 180) / Math.PI;
  if (a > 66 && a < 114) return C.pipe;
  if (a < 22 || a > 158) return C.dash;
  return dx * dy < 0 ? C.slash : C.back;
}

/** Outline char for a closed curve around a center: ( ) on the sides, - _ top/bottom, / \ diagonals. */
function roundCode(px, py, tx, ty) {
  const r = Math.hypot(px, py) || 1;
  if (Math.abs(px) / r > 0.82) return px < 0 ? C.lpar : C.rpar;
  const ch = slopeCode(tx, ty);
  return ch === C.dash && py > 0 ? C.under : ch;
}

/** Cheap integer hash -> [0,1). */
function hash01(a, b = 0) {
  let h = Math.imul(a ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul(b + 0x632be5ab, 0xc2b2ae35);
  h ^= h >>> 15;
  h = Math.imul(h, 0x2c1b3c6d);
  h ^= h >>> 12;
  return (h >>> 0) / 4294967296;
}

const rampIdx = (b, lo, hi) => Math.round(lerp(lo, hi, clamp01(b)) * (RL - 1));
const levelOf = (b) => Math.max(0, Math.min(LV - 1, Math.round(clamp01(b) * (LV - 1))));
const wrapPi = (a) => Math.atan2(Math.sin(a), Math.cos(a));

/** Tulip petal half-width: rounded cup bottom, pointed tip. */
const tulipWidth = (W, t) => {
  if (t < 0.42) {
    const k = (0.42 - t) / 0.42;
    return W * Math.sqrt(Math.max(0, 1 - k * k));
  }
  return W * (1 - Math.pow((t - 0.42) / 0.58, 1.25));
};

/* ------------------------------------------------------------------ palettes */

function buildPalettes() {
  const styles = [], level = [], pal = {};
  const add = (name, hues) => {
    pal[name] = styles.length;
    for (const c of hues) {
      for (let l = 0; l < LV; l++) {
        const k = 0.3 + 0.7 * Math.pow(l / (LV - 1), 0.85);
        const w = Math.max(0, (l - 5) / 2) * 0.2;
        const r = c[0] * k, g = c[1] * k, b = c[2] * k;
        styles.push(`rgb(${Math.round(r + (255 - r) * w)},${Math.round(g + (255 - g) * w)},${Math.round(b + (255 - b) * w)})`);
        level.push(l);
      }
    }
  };
  add('lily', [[150, 196, 120], [255, 244, 218], [255, 204, 222], [246, 132, 178], [176, 36, 82]]);
  add('rose', [[120, 150, 70], [140, 10, 30], [192, 22, 48], [228, 50, 72], [255, 108, 118]]);
  add('tulip', [[176, 196, 112], [255, 222, 150], [255, 178, 128], [250, 144, 112], [222, 102, 96]]);
  add('stem', [[40, 118, 56], [72, 176, 84], [126, 220, 120]]);
  add('leaf', [[50, 132, 62], [108, 196, 96], [168, 232, 128]]);
  add('stamen', [[232, 190, 110], [214, 120, 48]]);
  add('soil', [[96, 76, 54], [70, 120, 66]]);
  return { styles, level: Uint8Array.from(level), pal };
}

/* ------------------------------------------------------------------ layout */

/** HUD metrics shared by the layout (keep flowers clear of it) and drawHud. */
function hudMetrics(w, h) {
  const fs = w / h < 0.85 || w < 600 ? 11 : 13;
  const m = w < 600 || h < 500 ? 16 : 26;
  return { fs, m, lh: Math.round(fs * 1.65) };
}
const hudBottom = (w, h) => {
  const { fs, m, lh } = hudMetrics(w, h);
  return m + lh * 2 + fs;
};

function buildLayout(w, h, rng) {
  const portrait = w / h < 0.85;
  const r = rng.fork(portrait ? 'portrait' : 'landscape');
  let S, gy, cx, F;
  if (!portrait) {
    gy = h * 0.905;
    S = Math.min(h, w * 0.62, (gy - hudBottom(w, h) - 12) / 0.81); // lily top clears the HUD
    cx = w * 0.5;
    F = [
      { kind: 'lily', base: [cx + 0.0 * S, gy], head: [cx - 0.015 * S, gy - 0.565 * S], size: 0.255 * S },
      { kind: 'rose', base: [cx - 0.1 * S, gy], head: [cx - 0.36 * S, gy - 0.34 * S], size: 0.13 * S },
      { kind: 'tulip', base: [cx + 0.11 * S, gy], head: [cx + 0.35 * S, gy - 0.27 * S], size: 0.19 * S },
    ];
  } else {
    gy = h * 0.92;
    S = Math.min(w, h * 0.5, (gy - hudBottom(w, h) - 12) / 1.6);
    cx = w * 0.5;
    F = [
      { kind: 'lily', base: [cx + 0.01 * S, gy], head: [cx + 0.04 * S, gy - 1.27 * S], size: 0.35 * S },
      { kind: 'rose', base: [cx - 0.13 * S, gy], head: [cx - 0.25 * S, gy - 0.76 * S], size: 0.195 * S },
      { kind: 'tulip', base: [cx + 0.15 * S, gy], head: [cx + 0.27 * S, gy - 0.56 * S], size: 0.28 * S },
    ];
  }
  const leafSets = {
    lily: [
      { u: 0.3, side: 1, L: 0.58, W: 0.15, rot: 0.78, bend: 0.3 },
      { u: 0.5, side: -1, L: 0.52, W: 0.14, rot: -0.72, bend: 0.32 },
    ],
    rose: [
      { u: 0.5, side: -1, L: 0.8, W: 0.24, rot: -0.85, bend: 0.22 },
      { u: 0.7, side: 1, L: 0.66, W: 0.22, rot: 0.8, bend: 0.2 },
    ],
    tulip: [
      { u: 0.03, side: 1, L: 0.95, W: 0.18, rot: 0.42, bend: 0.3 },
      { u: 0.2, side: -1, L: 0.75, W: 0.17, rot: -0.3, bend: 0.25 },
    ],
  };
  const flowers = F.map((f, id) => {
    const [bx, by] = f.base;
    let ax = f.head[0], ay = f.head[1];
    if (f.kind === 'rose') ay += f.size * 0.5;
    const H = by - ay;
    const p0 = [bx, by];
    const p1 = [bx + (ax - bx) * 0.05 + r.range(-0.02, 0.02) * H, by - H * 0.38];
    const p2 = [ax + (bx - ax) * 0.22 + r.range(-0.03, 0.03) * H, ay + H * 0.3];
    const p3 = [ax, ay];
    const curve = sampleCurve((t, o) => cubicPoint(p0, p1, p2, p3, t, o), 220);
    const leaves = leafSets[f.kind].map((l, j) => ({
      ...l,
      L: l.L * f.size * r.range(0.92, 1.08),
      W: l.W * f.size * r.range(0.92, 1.08),
      rot: l.rot + r.range(-0.08, 0.08),
      start: 0.2 + j * 0.065,
    }));
    const flower = { id, kind: f.kind, base: f.base, head: [f.head[0], f.head[1]], attach: p3, size: f.size, curve, leaves, H };
    flower.phase = r.range(0, TAU);
    flower.freq = r.range(0.5, 0.75);
    if (f.kind === 'lily') {
      const fr = r.fork('lily');
      const L = f.size, W = L * 0.235;
      flower.tilt = 0.4;
      flower.facing = fr.range(-0.08, 0.08);
      const rot = Math.PI / 6 + fr.range(-0.06, 0.06);
      const petals = [];
      for (let k = 0; k < 3; k++) {
        petals.push({ kind: 'outer', angle: rot + Math.PI / 3 + (k * TAU) / 3 + fr.range(-0.08, 0.08), L: L * 1.02 * fr.range(0.94, 1.06), W: W * 0.74 * fr.range(0.92, 1.08), curl: 0.1 * fr.sign() * fr.range(0.6, 1.3), back: 0.14 * fr.range(0.7, 1.3) });
      }
      for (let k = 0; k < 3; k++) {
        petals.push({ kind: 'inner', angle: rot + (k * TAU) / 3 + fr.range(-0.08, 0.08), L: L * fr.range(0.95, 1.05), W: W * fr.range(0.94, 1.06), curl: 0.09 * fr.sign() * fr.range(0.6, 1.3), back: 0.12 * fr.range(0.7, 1.3) });
      }
      // opening order alternates outer/inner around the flower
      const order = [0, 3, 1, 4, 2, 5];
      order.forEach((pi, k) => (petals[pi].openSlot = k));
      flower.petals = petals;
      flower.stamens = Array.from({ length: 6 }, (_, k) => {
        const a = -0.62 + k * 0.25 + fr.range(-0.06, 0.06);
        return { angle: a, len: L * 0.4 * fr.range(0.88, 1.12) * (1 - Math.abs(a) * 0.25), bend: Math.sign(a) * fr.range(0.25, 0.5) };
      });
    } else if (f.kind === 'rose') {
      flower.squash = 0.84;
      flower.rot = r.range(0, TAU);
    } else {
      flower.W = f.size * 0.3;
    }
    return flower;
  });

  // ground: soil dots + grass tufts around the gathering point
  const ground = [];
  const gr = r.fork('ground');
  const spread = portrait ? w * 0.46 : S * 0.55;
  const nTufts = portrait ? 14 : 22;
  for (let k = 0; k < nTufts; k++) {
    const u = gr.range(-1, 1);
    const x = cx + Math.sign(u) * Math.pow(Math.abs(u), 1.3) * spread;
    const blades = [];
    const nb = gr.int(1, 3);
    for (let b = 0; b < nb; b++) blades.push({ dx: (b - (nb - 1) / 2) * gr.range(3, 6), lean: gr.range(-0.6, 0.6), len: gr.range(0.018, 0.05) * S * (1.2 - Math.abs(u) * 0.6) });
    ground.push({ x, blades, start: 0.02 + Math.abs(u) * 0.12 + gr.range(0, 0.05) });
  }
  const soil = [];
  for (let k = 0; k < (portrait ? 40 : 70); k++) {
    const u = gr.range(-1, 1);
    soil.push({ x: cx + u * spread * 1.15, row: gr.int(0, 1), ch: gr.pick([C.dot, C.comma, C.under, C.dot, C.quote]), b: gr.range(0.25, 0.6) });
  }
  return { portrait, S, gy, cx, flowers, ground, soil };
}

/* ------------------------------------------------------------------ scene */

export function createScene(canvas, { seed, isMobile, reducedMotion }) {
  const rng = makeRng(seed).fork('growing');
  const nz = makeNoise(rng.fork('noise').seed);
  const { styles, level: styleLevel, pal } = buildPalettes();
  const NS = styles.length;

  let ctx = null, w = 0, h = 0;
  let grid = null, L = null; // layout
  let p = 0, rasterP = -1;
  let tStart = null;
  let glow1 = null, glow2 = null;

  // cell buffers
  let code, sty, fidA, ridx, lit, nLit = 0;
  let order = new Int32Array(0), counts = new Int32Array(NS + 1), offs = new Int32Array(NS + 1);
  let shift = new Float32Array(0);
  const hud = { petals: 0, petalsTotal: 6, flowers: 0, pollen: 0, letters: 0 };
  const anchors = [[], [], []]; // per flower: flat [x, y, ...] pollen sources (unshifted)
  const qs = [0, 0, 0];

  /* ---------- pollen */
  const POLLEN_N = (isMobile ? [28, 20, 18] : [40, 28, 24]);
  const pollen = POLLEN_N.map((n, f) => {
    const pr = rng.fork('pollen' + f);
    const P = {
      n, x: new Float32Array(n), y: new Float32Array(n), age: new Float32Array(n), life: new Float32Array(n),
      alive: new Uint8Array(n), delay: new Float32Array(n), drift: new Float32Array(n), ch: new Uint8Array(n),
      sx: new Float32Array(n), sy: new Float32Array(n), sa: new Float32Array(n), warm: new Uint8Array(n), id: new Uint16Array(n),
    };
    for (let i = 0; i < n; i++) {
      P.life[i] = pr.range(3.2, 6.5);
      P.delay[i] = pr.range(0, 1);
      P.age[i] = -P.delay[i] * P.life[i];
      P.drift[i] = pr.range(-1, 1);
      P.ch[i] = pr.int(0, 3);
      P.warm[i] = pr.chance(0.4) ? 1 : 0;
      P.id[i] = f * 100 + i;
      // static (reduced-motion) offsets: a soft cloud above/around the source
      const a = -Math.PI / 2 + pr.range(-1.3, 1.3);
      const d = Math.pow(pr.range(0.15, 1), 0.8);
      P.sx[i] = Math.cos(a) * d;
      P.sy[i] = Math.sin(a) * d;
      P.sa[i] = pr.range(0.35, 0.9) * (1 - d * 0.5);
    }
    return P;
  });

  /* ---------- grid ops */
  function clearCells() {
    for (let k = 0; k < nLit; k++) code[lit[k]] = 0;
    nLit = 0;
  }
  function put(c, r, ch, s, f, ri = -1) {
    if (c < 0 || r < 0 || c >= grid.cols || r >= grid.rows) return;
    const i = r * grid.cols + c;
    if (!code[i]) lit[nLit++] = i;
    code[i] = ch;
    sty[i] = s;
    fidA[i] = f;
    ridx[i] = ri;
  }
  const putXY = (x, y, ch, s, f, ri) => {
    const c = Math.floor((x - grid.ox) / grid.cw), r = Math.floor((y - grid.oy) / grid.ch);
    put(c, r, ch, s, f, ri);
  };
  /** Iterate cell centers inside a bbox. */
  function forCells(b, fn) {
    const c0 = Math.max(0, Math.floor((b.x0 - grid.ox) / grid.cw)), c1 = Math.min(grid.cols - 1, Math.floor((b.x1 - grid.ox) / grid.cw));
    const r0 = Math.max(0, Math.floor((b.y0 - grid.oy) / grid.ch)), r1 = Math.min(grid.rows - 1, Math.floor((b.y1 - grid.oy) / grid.ch));
    for (let r = r0; r <= r1; r++) {
      const y = grid.oy + (r + 0.5) * grid.ch;
      for (let c = c0; c <= c1; c++) fn(c, r, grid.ox + (c + 0.5) * grid.cw, y);
    }
  }

  /* ---------- stems + leaves */
  const tmpP = { x: 0, y: 0, angle: 0 };
  function rasterStem(f, q) {
    const reveal = easeInOutSine(seg(q, 0, 0.3));
    if (reveal <= 0) return 0;
    const cv = f.curve, total = cv.total, sRev = reveal * total;
    const step = Math.min(grid.cw, grid.ch) * 0.35;
    const w0 = grid.cw * (L.portrait ? 2.1 : 2.3), w1 = grid.cw * 1.0;
    const base = pal.stem;
    // flanks first, then the core line on top
    for (let pass = 0; pass < 2; pass++) {
      for (let s = 0; s <= sRev; s += step) {
        pointAtLength(cv, s, tmpP);
        const u = s / total;
        const dx = Math.cos(tmpP.angle), dy = Math.sin(tmpP.angle);
        const n = nz.n2(s * 0.025, f.id * 7.1);
        const b = 0.55 + 0.25 * n;
        if (pass === 0) {
          const half = lerp(w0, w1, u) * 0.5;
          if (half < grid.cw * 0.55) continue;
          for (const sgn of [-1, 1]) {
            const x = tmpP.x - dy * half * sgn, y = tmpP.y + dx * half * sgn;
            const bb = b * 0.75;
            const ri = rampIdx(bb, 0.25, 0.6);
            putXY(x, y, RAMP_CODES[ri], base + 0 * LV + levelOf(bb), f.id, ri);
          }
        } else {
          putXY(tmpP.x, tmpP.y, slopeCode(dx, dy), base + 1 * LV + levelOf(b + 0.1), f.id, -1);
        }
      }
    }
    if (reveal < 1) {
      pointAtLength(cv, sRev, tmpP);
      putXY(tmpP.x, tmpP.y, C.star, base + 2 * LV + LV - 1, f.id, -1);
    }
    return reveal;
  }

  function rasterLeaf(f, leaf, lq) {
    const node = pointAtLength(f.curve, leaf.u * f.curve.total, { x: 0, y: 0, angle: 0 });
    // stem tangent pointing up -> rotation of the local up vector
    const stemRot = Math.atan2(-Math.cos(node.angle), Math.sin(node.angle)) + Math.PI;
    const rot = lerp(wrapPi(stemRot) + leaf.side * 0.12, leaf.rot, easeOutCubic(lq));
    const sc = Math.max(0.001, easeOutBack(lq));
    const Ll = leaf.L * sc, Wl = leaf.W * sc * (0.5 + 0.5 * easeOutCubic(lq)), bend = leaf.side * leaf.bend;
    const M = new Affine().translate(node.x, node.y).rotate(rot);
    const inv = M.invert();
    const bb = bboxOf(M.applyFlat(leafBladePoints({ L: Ll, W: Wl, bend, n: 10 })));
    const base = pal.leaf;
    const tmp = [0, 0];
    forCells(bb, (c, r, x, y) => {
      inv.apply(x, y, tmp);
      const t = -tmp[1] / Ll;
      if (t <= 0 || t >= 1) return;
      const mx = bend * Ll * t * t;
      const wd = Wl * Math.pow(Math.sin(Math.PI * Math.pow(t, 0.85)), 0.9) * (1 - 0.25 * t);
      if (wd <= 0.5) return;
      const dd = (tmp[0] - mx) / wd, ad = Math.abs(dd);
      if (ad > 1) return;
      let ch, s;
      if (ad < 0.17 && t > 0.06 && t < 0.92) {
        const lx = 2 * bend * Ll * t, ly = -Ll; // local tangent -> midrib slope char
        ch = slopeCode(M.a * lx + M.c * ly, M.b * lx + M.d * ly);
        s = base + 2 * LV + 5;
      } else if (ad > 0.7) {
        // edge: which side is it on screen?
        const sg = Math.sign(dd);
        const ax = M.c * -1, ay = M.d * -1; // screen axis (local up)
        if (Math.abs(ax) < Math.abs(ay) * 0.7) {
          ch = M.a * sg < 0 ? C.lpar : C.rpar;
        } else {
          // follow the edge contour: d/dt of (mx ± w(t), -L t)
          const e = 0.02, t2 = Math.min(1, t + e);
          const w2 = Wl * Math.pow(Math.sin(Math.PI * Math.pow(t2, 0.85)), 0.9) * (1 - 0.25 * t2);
          const lx = 2 * bend * Ll * t + sg * (w2 - wd) / e, ly = -Ll;
          ch = slopeCode(M.a * lx + M.c * ly, M.b * lx + M.d * ly);
          if (ch === C.dash && M.b * sg > 0) ch = C.under;
        }
        s = base + 1 * LV + 5;
      } else {
        ch = C.tilde;
        s = base + 0 * LV + levelOf(0.45 + 0.3 * (1 - ad));
      }
      put(c, r, ch, s, f.id, -1);
    });
  }

  /* ---------- petals (lily + tulip share the §5.1 petal machinery) */
  const uvOut = { t: 0, d: 0, side: 0 };
  function rasterPetal(M, params, shade) {
    const inv = M.invert();
    const bb = bboxOf(M.applyFlat(lilyPetalPoints({ ...params, n: 14 })));
    const pad = 2;
    bb.x0 -= pad; bb.y0 -= pad; bb.x1 += pad; bb.y1 += pad;
    const tmp = [0, 0];
    // screen direction of the petal axis (for midrib chars)
    const ax = -M.c, ay = -M.d;
    const mid = slopeCode(ax, ay);
    forCells(bb, (c, r, x, y) => {
      inv.apply(x, y, tmp);
      const res = petalUV(tmp[0], tmp[1], params, uvOut);
      if (!res || res.d > 1) return;
      shade(c, r, x, y, res.t, res.d, res.side, mid);
    });
  }

  function rasterLily(f, q) {
    const bud = easeOutCubic(seg(q, 0.27, 0.42));
    if (bud <= 0) return 0;
    const qb = seg(q, 0.4, 0.85);
    const [cx, cy] = f.head;
    const base = pal.lily;
    let open = 0;
    // back -> front: outer sepals then inner petals
    for (const pt of f.petals) {
      const k = pt.openSlot;
      const qi = seg(qb, k * 0.13, k * 0.13 + 0.35);
      if (qi >= 1) open++;
      const o = easeOutCubic(qi);
      const len = pt.L * (0.42 * bud + 0.58 * easeOutBack(qi));
      if (len < 2) continue;
      const closed = wrapPi(pt.angle) * 0.1;
      const ang = lerp(closed, wrapPi(pt.angle), o);
      const tiltE = f.tilt * o;
      const params = {
        L: len,
        W: pt.W * (len / pt.L) * (0.62 + 0.38 * o),
        curl: pt.curl * seg(qi, 0.55, 1),
        back: pt.back * seg(qi, 0.6, 1),
      };
      const M = new Affine().translate(cx, cy).rotate(f.facing).scale(1, Math.cos(tiltE)).rotate(ang);
      const depth = pt.kind === 'outer' ? 0.8 : 1;
      rasterPetal(M, params, (c, r, x, y, t, d, side, mid) => {
        // calm shading (as Bouquet I): brightness from the midrib distance, dense glyph family,
        // pale throat only in the inner quarter, pink beyond, a darker (not sparser) rim
        let b = (0.55 + 0.45 * (1 - d * d)) * (0.9 + 0.1 * (1 - t)) * depth;
        b *= 1 + (hash01(c * 131 + r, 7) - 0.5) * 0.08;
        const tt = t + (hash01(c, r) - 0.5) * 0.1;
        let hue = tt < 0.24 ? 1 : tt < 0.42 ? 2 : 3;
        if (o < 0.45 && t > 0.3) hue = 0; // green-tinged bud
        let ch, ri = -1;
        if (d > 0.84) {
          b *= 0.6;
          ri = rampIdx(0.5 + 0.12 * hash01(c * 3, r), 0, 1);
          ch = RAMP_CODES[ri];
        } else if (mid !== C.dash && d < 0.09 && t > 0.12 && t < 0.88) {
          ch = mid;
          b = Math.min(1, b + 0.06);
        } else if (o > 0.6 && t > 0.24 && t < 0.5 && d < 0.6 && nz.n2(x * 0.09 + f.id, y * 0.09) > 0.72) {
          ch = C.dot; // a few stargazer freckles
          hue = 4;
          b = 0.7;
        } else {
          ri = rampIdx(b, 0.62, 1);
          ch = RAMP_CODES[ri];
        }
        put(c, r, ch, base + hue * LV + levelOf(b), f.id, ri);
      });
    }
    // stamens + anthers (in front)
    const sq = seg(qb, 0.5, 0.92);
    const an = anchors[f.id];
    an.length = 0;
    if (sq > 0) {
      const fm = new Affine().translate(cx, cy).rotate(f.facing).scale(1, Math.cos(f.tilt));
      const tmp = [0, 0], prev = [0, 0];
      for (const st of f.stamens) {
        const m = fm.clone().rotate(st.angle);
        const len = st.len * easeOutCubic(sq);
        const steps = Math.max(3, Math.ceil(len / (grid.ch * 0.35)));
        m.apply(0, 0, prev);
        for (let i = 1; i <= steps; i++) {
          const u = i / steps;
          m.apply(st.bend * len * u * u, -len * u, tmp);
          if (u > 0.3) putXY(tmp[0], tmp[1], u < 0.6 ? C.quote : slopeCode(tmp[0] - prev[0], tmp[1] - prev[1]), pal.stamen + 0 * LV + 5, f.id, -1);
          prev[0] = tmp[0]; prev[1] = tmp[1];
        }
        if (sq > 0.85) {
          putXY(tmp[0], tmp[1], hash01(st.angle * 1000) < 0.5 ? C.o : C.star, pal.stamen + 1 * LV + 7, f.id, -1);
          an.push(tmp[0], tmp[1]);
        }
      }
    }
    if (!an.length) an.push(cx, cy - f.size * 0.2);
    return open;
  }

  function rasterTulip(f, q) {
    const bud = easeOutCubic(seg(q, 0.27, 0.42));
    if (bud <= 0) return 0;
    const qb = seg(q, 0.4, 0.85);
    const [cx, cy] = f.head;
    const base = pal.tulip;
    let open = 0;
    const defs = [
      { sgn: -1, slot: 0 },
      { sgn: 1, slot: 1 },
      { sgn: 0, slot: 2 },
    ];
    for (const dfn of defs) {
      const qk = seg(qb, dfn.slot * 0.22, dfn.slot * 0.22 + 0.56);
      if (qk >= 1) open++;
      const o = easeOutCubic(qk);
      const len = f.size * (0.5 * bud + 0.5 * easeOutBack(qk)) * (dfn.sgn ? 1 : 0.9);
      if (len < 2) continue;
      const Wp = f.W * (len / f.size) * (dfn.sgn ? 0.86 : 1.04) * (0.72 + 0.28 * o);
      const ang = dfn.sgn * (0.1 + 0.2 * o);
      const ox = dfn.sgn * f.W * (0.1 + 0.14 * o);
      const params = { L: len, W: Wp, curl: dfn.sgn * 0.16 * o, back: 0, widthFn: tulipWidth };
      const M = new Affine().translate(cx + ox, cy).rotate(ang);
      const depth = dfn.sgn ? 0.74 : 1;
      rasterPetal(M, params, (c, r, x, y, t, d, side, mid) => {
        const streak = 0.08 * Math.sin(d * side * 9 + t * 3 + dfn.slot * 2);
        let b = (0.3 + 0.62 * (1 - Math.pow(d, 1.4)) + streak) * (0.9 + 0.1 * t) * depth;
        b *= 1 + (hash01(c * 71 + r, 3) - 0.5) * 0.14;
        let hue = t < 0.22 ? 1 : t > 0.72 ? 3 : 2;
        if (hash01(c, r + 5) < 0.25) hue = Math.max(1, hue - 1);
        if (d > 0.84) hue = 4;
        if (o < 0.3 && t > 0.3) hue = 0;
        let ch, ri = -1;
        if (d > 0.86 && (!dfn.sgn || side === dfn.sgn)) {
          // outline on the cup silhouette only: screen-side of this edge
          const ex = M.a * side;
          ch = Math.abs(ex) > 0.3 ? (ex < 0 ? C.lpar : C.rpar) : C.pipe;
          b *= 0.85;
        } else if (!dfn.sgn && d < 0.07 && t > 0.15 && t < 0.85) {
          ch = mid;
        } else {
          ri = rampEnc(RAMP_TULIP, b, 0.05, 1);
          ch = rampCode(ri);
        }
        put(c, r, ch, base + hue * LV + levelOf(b), f.id, ri);
      });
    }
    const an = anchors[f.id];
    an.length = 0;
    an.push(cx, cy - f.size * 0.78, cx - f.W * 0.4, cy - f.size * 0.7, cx + f.W * 0.4, cy - f.size * 0.7);
    return open;
  }

  function rasterRose(f, q) {
    const bud = easeOutCubic(seg(q, 0.27, 0.42));
    if (bud <= 0) return 0;
    const qb = seg(q, 0.4, 0.85);
    const [cx, cy] = f.head;
    const R = f.size;
    const heartQ = seg(qb, 0, 0.3);
    const Rh = R * 0.74 * (0.45 * bud + 0.55 * easeOutBack(heartQ));
    const sq = lerp(1.3, f.squash, easeOutCubic(heartQ)); // tall bud -> 3/4 view
    const lobeR = new Float32Array(5);
    let open = heartQ >= 1 ? 1 : 0;
    for (let k = 0; k < 5; k++) {
      const lq = seg(qb, 0.25 + k * 0.13, 0.25 + k * 0.13 + 0.28);
      if (lq >= 1) open++;
      lobeR[k] = lq > 0 ? R * (0.55 + 0.45 * easeOutBack(lq)) : 0;
    }
    const base = pal.rose;
    const seg5 = TAU / 5;
    const heartR = (th) => Rh * (1 + 0.05 * Math.sin(5 * th + f.rot * 2));
    // scalloped outer petals: r = R·(0.8 + 0.2·|cos(2.5θ)|^0.5), five shallow lobes
    const outerR = (th) => {
      const pm = (((th - f.rot + Math.PI / 5) % TAU) + TAU) % TAU;
      const k = Math.floor(pm / seg5) % 5;
      const pl = pm - k * seg5 - Math.PI / 5;
      return lobeR[k] * (0.8 + 0.2 * Math.pow(Math.abs(Math.cos(2.5 * pl)), 0.5));
    };
    const lift = Rh * 0.2; // 3/4 view: the inner spiral sits higher than the outline center
    const ext = Math.max(Rh, R * 1.12) + 2;
    const bb = { x0: cx - ext, x1: cx + ext, y0: cy - ext * sq, y1: cy + ext * sq };
    const bud0 = heartQ <= 0;
    const turns = 2.1;
    forCells(bb, (c, r, x, y) => {
      const dx = x - cx, dy = (y - cy) / sq;
      const rr = Math.hypot(dx, dy);
      const th = Math.atan2(dy, dx);
      const rh = heartR(th);
      if (rr <= rh) {
        // heart: spiral r = a + bθ as negative space between curled petals
        const ey = dy + lift * (1 - rr / rh);
        const rs = Math.hypot(dx, ey) / Math.max(1, Rh);
        const ts = Math.atan2(ey, dx);
        let ch, b, hue, ri = -1;
        if (rs < 0.2) {
          ch = ROSE_CORE[Math.floor(hash01(c * 17 + r, 11) * 4)];
          b = 0.5 + 0.15 * hash01(c, r);
          hue = 1;
        } else {
          const fpos = (((rs * turns - (ts - f.rot) / TAU) % 1) + 1) % 1;
          if (fpos < 0.17) {
            if (rr > rh - grid.cw) return; // keep the silhouette solid-ish at the very edge
            ch = C.dot;
            b = 0.25;
            hue = 1;
          } else {
            const e = smoothstep(0.17, 0.95, fpos);
            b = (0.38 + 0.6 * e) * (0.82 + 0.18 * rs);
            hue = e > 0.72 ? 4 : e > 0.35 ? 3 : 2;
            ri = rampEnc(RAMP_ROSE, b, 0.25, 1);
            ch = rampCode(ri);
          }
        }
        if (bud0 && rr / rh > 0.5 && dy > rh * 0.25) { hue = 0; b = 0.55; } // green sepals hugging the bud
        put(c, r, ch, base + hue * LV + levelOf(b), f.id, ri);
        return;
      }
      const ro = outerR(th);
      if (rr > ro || ro <= rh) return;
      const u = (rr - rh) / Math.max(1, ro - rh);
      const b = 0.26 + 0.3 * u;
      const ri = rampEnc(RAMP_ROSE, b * hash01(c, r * 3) * 1.4, 0, 0.36);
      put(c, r, rampCode(ri), base + 2 * LV + levelOf(b), f.id, ri);
    });
    // rims: outer scallop outline + heart outline
    const prev = [0, 0];
    const stepPx = grid.cw * 0.45;
    const n = Math.max(24, Math.ceil((R * TAU) / stepPx));
    for (let pass = 0; pass < 2; pass++) {
      let has = false;
      for (let i = 0; i <= n; i++) {
        const th = (i / n) * TAU;
        const rr = pass ? heartR(th) : outerR(th);
        if (rr <= 0 || (pass === 0 && rr <= heartR(th) * 1.05)) { has = false; continue; }
        const x = cx + rr * Math.cos(th), y = cy + rr * Math.sin(th) * sq;
        // heart rim only on the lower half (petal lips curling toward the viewer)
        if (has && (pass === 0 || Math.sin(th) > 0.15)) {
          const ch = roundCode(x - cx, (y - cy) / sq, x - prev[0], y - prev[1]);
          putXY(x, y, ch, base + (pass ? 4 : 3) * LV + (pass ? 6 : 5), f.id, -1);
        }
        prev[0] = x; prev[1] = y; has = true;
      }
    }
    const an = anchors[f.id];
    an.length = 0;
    an.push(cx, cy - Rh * sq * 0.4, cx - Rh * 0.3, cy - Rh * sq * 0.1, cx + Rh * 0.3, cy - Rh * sq * 0.1);
    return open;
  }

  function rasterGround(p) {
    const base = pal.soil;
    for (const s of L.soil) {
      put(Math.floor((s.x - grid.ox) / grid.cw), grid.rowAt(L.gy) + 1 + s.row, s.ch, base + levelOf(s.b), 3, -1);
    }
    const tmp = { x: 0, y: 0 };
    for (const tf of L.ground) {
      const g = easeOutCubic(seg(p, tf.start, tf.start + 0.14));
      if (g <= 0) continue;
      for (const bl of tf.blades) {
        const len = bl.len * g;
        const steps = Math.max(1, Math.ceil(len / (grid.ch * 0.6)));
        for (let i = 0; i <= steps; i++) {
          const u = i / steps;
          tmp.x = tf.x + bl.dx + bl.lean * len * u * u;
          tmp.y = L.gy - len * u;
          const ch = i === steps && steps > 1 ? C.quote : slopeCode(bl.lean * 2 * u + 0.0001, -1);
          putXY(tmp.x, tmp.y, ch, base + 1 * LV + levelOf(0.35 + 0.3 * u), 3, -1);
        }
      }
    }
  }

  /* ---------- full raster for the current p */
  function rasterize() {
    clearCells();
    rasterGround(p);
    let curFlower = 0, flowersN = 0;
    for (let f = 0; f < 3; f++) {
      qs[f] = seg(p, Q_RANGE[f][0], Q_RANGE[f][1]);
      if (qs[f] > 0) flowersN++;
      if (qs[f] > 0.27) curFlower = f; // HUD petals follow the flower that is budding / blooming
    }
    const opened = [0, 0, 0];
    for (const fi of DRAW_ORDER) {
      const f = L.flowers[fi], q = qs[fi];
      anchors[fi].length = 0;
      if (q <= 0) continue;
      rasterStem(f, q);
      for (const leaf of f.leaves) {
        const lq = seg(q, leaf.start, leaf.start + 0.16);
        if (lq > 0 && seg(q, 0, 0.3) * 1.02 >= leaf.u) rasterLeaf(f, leaf, lq);
      }
      opened[fi] = f.kind === 'lily' ? rasterLily(f, q) : f.kind === 'rose' ? rasterRose(f, q) : rasterTulip(f, q);
    }
    hud.flowers = flowersN;
    hud.petals = opened[curFlower];
    hud.petalsTotal = PETALS_TOTAL[curFlower];
    // bucket cells by style (counting sort; no allocation)
    counts.fill(0);
    for (let k = 0; k < nLit; k++) counts[sty[lit[k]]]++;
    let acc = 0;
    for (let s = 0; s < NS; s++) { offs[s] = acc; acc += counts[s]; }
    offs[NS] = acc;
    const fill = offs.slice(0, NS);
    for (let k = 0; k < nLit; k++) { const i = lit[k]; order[fill[sty[i]]++] = i; }
    rasterP = p;
  }

  /* ---------- sway table: shift[f * rows + r] in px */
  function updateSway(t) {
    const rows = grid.rows;
    if (reducedMotion) { shift.fill(0); return; }
    const A = L.portrait ? 1.8 : 2.8;
    for (let f = 0; f < 4; f++) {
      let baseY, top, amp;
      if (f < 3) {
        const fl = L.flowers[f];
        baseY = fl.base[1];
        top = fl.head[1] - fl.size;
        amp = A * (Math.sin(t * fl.freq + fl.phase) * 0.75 + nz.n2(t * 0.25, f * 3.3) * 0.5);
      } else {
        baseY = L.gy;
        top = L.gy - L.S * 0.06;
        amp = A * 0.6 * Math.sin(t * 0.9 + 1.3);
      }
      const span = Math.max(1, baseY - top);
      for (let r = 0; r < rows; r++) {
        const hy = clamp01((baseY - grid.cellCenterY(r)) / span);
        shift[f * rows + r] = amp * Math.pow(hy, 1.6);
      }
    }
  }

  /* ---------- pollen update + draw */
  const tmpCurl = [0, 0];
  function curl(x, y, t, out) {
    const e = 6, s = 0.006;
    const n1 = nz.n3(x * s, (y + e) * s, t * 0.12), n2 = nz.n3(x * s, (y - e) * s, t * 0.12);
    const n3 = nz.n3((x + e) * s, y * s, t * 0.12), n4 = nz.n3((x - e) * s, y * s, t * 0.12);
    out[0] = (n1 - n2) / (2 * e * s);
    out[1] = -(n3 - n4) / (2 * e * s);
    return out;
  }
  function updatePollen(t, dt) {
    let visible = 0;
    const amp = L.S * (L.portrait ? 0.05 : 0.035);
    const rise = L.S * (L.portrait ? 0.035 : 0.022);
    for (let f = 0; f < 3; f++) {
      const P = pollen[f];
      const an = anchors[f];
      const active = an.length ? Math.round(P.n * seg(qs[f], 0.6, 1)) : 0;
      for (let i = 0; i < P.n; i++) {
        if (i >= active) {
          P.alive[i] = 0;
          P.age[i] = -P.delay[i] * P.life[i];
          continue;
        }
        if (reducedMotion) { visible++; continue; }
        P.age[i] += dt;
        if (P.age[i] < 0) continue;
        if (!P.alive[i] || P.age[i] > P.life[i]) {
          const a = Math.floor(hash01(P.id[i], Math.floor(t * 10)) * (an.length / 2)) * 2;
          P.x[i] = an[a] + (hash01(P.id[i] * 3, Math.floor(t * 7)) - 0.5) * grid.cw * 2;
          P.y[i] = an[a + 1] + (hash01(P.id[i] * 5, Math.floor(t * 7)) - 0.5) * grid.ch;
          P.age[i] = P.alive[i] ? P.age[i] - P.life[i] : 0;
          P.alive[i] = 1;
        }
        curl(P.x[i], P.y[i], t + P.id[i] * 0.01, tmpCurl);
        P.x[i] += (tmpCurl[0] * amp * 0.5 + P.drift[i] * amp * 0.25) * dt;
        P.y[i] += (tmpCurl[1] * amp * 0.5 - rise) * dt;
        visible++;
      }
    }
    hud.pollen = visible;
  }

  function pollenAlpha(P, i) {
    const k = P.age[i] / P.life[i];
    return smoothstep(0, 0.1, k) * (1 - smoothstep(0.55, 1, k));
  }

  function drawPollen(c2, g1c, t) {
    const gold = 'rgb(255,206,112)', pale = 'rgb(255,232,170)';
    for (let pass = 0; pass < 2; pass++) {
      c2.fillStyle = pass ? pale : gold;
      for (let f = 0; f < 3; f++) {
        const P = pollen[f], an = anchors[f];
        if (!an.length) continue;
        const active = Math.round(P.n * seg(qs[f], 0.6, 1));
        for (let i = 0; i < active; i++) {
          if (P.warm[i] !== pass) continue;
          let x, y, a;
          if (reducedMotion) {
            const ai = (i % (an.length / 2)) * 2;
            const spread = L.S * (L.portrait ? 0.16 : 0.12);
            x = an[ai] + P.sx[i] * spread;
            y = an[ai + 1] + P.sy[i] * spread;
            a = P.sa[i];
          } else {
            if (!P.alive[i] || P.age[i] < 0) continue;
            x = P.x[i]; y = P.y[i]; a = pollenAlpha(P, i);
          }
          if (a <= 0.02) continue;
          const tw = reducedMotion ? 0 : Math.floor(t * 3 + P.id[i] * 0.37) % 9 === 0 ? 2 : 0;
          c2.globalAlpha = a;
          c2.fillText(POLLEN_CH[(P.ch[i] + tw) & 3], x, y);
          if (g1c) {
            g1c.fillStyle = c2.fillStyle;
            g1c.globalAlpha = a;
            g1c.fillRect(x - grid.cw * 0.2, y - grid.ch * 0.3, grid.cw * 1.2, grid.ch * 0.6);
          }
        }
      }
    }
    c2.globalAlpha = 1;
    if (g1c) g1c.globalAlpha = 1;
  }

  /* ---------- HUD */
  function drawHud(elapsed) {
    const { fs, m, lh } = hudMetrics(w, h);
    const gray = '#9aa0a6', white = '#ffffff';
    ctx.textBaseline = 'top';
    ctx.textAlign = 'left';
    ctx.font = `700 ${fs}px ${MONO}`;
    ctx.fillStyle = white;
    ctx.fillText('lily.js', m, m);
    ctx.font = `400 ${fs}px ${MONO}`;
    const cwH = ctx.measureText('M').width;
    const pairs = (y, items) => {
      let x = m;
      for (const [label, val] of items) {
        ctx.fillStyle = gray;
        ctx.fillText(label, x, y);
        x += (label.length + 1) * cwH;
        ctx.fillStyle = white;
        ctx.fillText(val, x, y);
        x += (val.length + 3) * cwH;
      }
    };
    pairs(m + lh, [
      ['petals open', `${hud.petals}/${hud.petalsTotal}`],
      ['flowers', `${hud.flowers}/3`],
      ['pollen', String(hud.pollen)],
    ]);
    pairs(m + lh * 2, [['letters', hud.letters.toLocaleString('en-US')]]);
    const tv = `${elapsed.toFixed(2)}s`;
    ctx.textAlign = 'right';
    ctx.fillStyle = white;
    ctx.fillText(tv, w - m, m);
    ctx.fillStyle = gray;
    ctx.fillText('t ', w - m - tv.length * cwH, m);
  }

  /* ---------- frame */
  function render(t, dt) {
    if (p !== rasterP) rasterize();
    updateSway(t);
    updatePollen(t, dt);

    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = 1;
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, w, h);

    const g1c = glow1.ctx;
    g1c.setTransform(1, 0, 0, 1, 0, 0);
    g1c.clearRect(0, 0, glow1.canvas.width, glow1.canvas.height);
    g1c.setTransform(glow1.k, 0, 0, glow1.k, 0, 0);

    grid.applyFont(ctx);
    const { cols, cw, ch, ox, oy, rows } = grid;
    const flickRate = reducedMotion ? 0 : 0.018;
    const tb = Math.floor(t * 9);
    const phosphor = reducedMotion ? 1 : 0.95 + 0.05 * (0.5 + 0.5 * nz.n2(t * 2.3, 9.1));
    ctx.globalAlpha = phosphor;
    for (let s = 0; s < NS; s++) {
      const a = offs[s], e = offs[s + 1];
      if (a === e) continue;
      ctx.fillStyle = styles[s];
      const glows = styleLevel[s] >= GLOW_LEVEL;
      if (glows) g1c.fillStyle = styles[s];
      for (let k = a; k < e; k++) {
        const i = order[k];
        const c = i % cols, r = (i - c) / cols;
        const x = ox + c * cw + shift[fidA[i] * rows + r];
        const y = oy + (r + 0.5) * ch;
        let cc = code[i];
        if (flickRate && ridx[i] >= 0 && hash01(i, tb) < flickRate) {
          const e = ridx[i], ramp = RAMPS[e >> 7], n = ramp.length;
          const j = (e & 127) + (hash01(i * 7, tb) < 0.5 ? -1 : 1) * (e >> 7 ? 1 : 2);
          cc = ramp[j < 0 ? 0 : j >= n ? n - 1 : j];
        }
        ctx.fillText(charOf(cc), x, y);
        if (glows) g1c.fillRect(x, y - ch * 0.32, cw * 0.9, ch * 0.64);
      }
    }
    ctx.globalAlpha = 1;
    drawPollen(ctx, g1c, t);

    // phosphor glow: 1/4-res layer + a further-downscaled copy, composited additively
    const g2c = glow2.ctx;
    g2c.clearRect(0, 0, glow2.canvas.width, glow2.canvas.height);
    g2c.drawImage(glow1.canvas, 0, 0, glow2.canvas.width, glow2.canvas.height);
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    ctx.imageSmoothingEnabled = true;
    ctx.globalAlpha = 0.5;
    ctx.drawImage(glow1.canvas, 0, 0, w, h);
    ctx.globalAlpha = 0.6;
    ctx.drawImage(glow2.canvas, 0, 0, w, h);
    ctx.restore();

    hud.letters = nLit + hud.pollen;
    drawHud(Math.max(0, t - (tStart ?? t)));
  }

  function makeGlowLayer(k) {
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.ceil(w * k));
    canvas.height = Math.max(1, Math.ceil(h * k));
    const c2 = canvas.getContext('2d');
    c2.imageSmoothingEnabled = true;
    return { canvas, ctx: c2, k };
  }

  return {
    init: async () => {
      await ensureFonts();
    },
    resize: (W, H, DPR) => {
      w = W; h = H;
      ctx = setupCanvas(canvas, w, h, DPR);
      grid = new GlyphGrid({ fontSize: defaultFontSize(isMobile, w) });
      grid.configure(w, h, DPR);
      const n = grid.cols * grid.rows;
      code = new Uint16Array(n);
      sty = new Uint16Array(n);
      fidA = new Uint8Array(n);
      ridx = new Int16Array(n);
      lit = new Int32Array(n);
      order = new Int32Array(n);
      nLit = 0;
      shift = new Float32Array(4 * grid.rows);
      L = buildLayout(w, h, rng);
      glow1 = makeGlowLayer(0.25);
      glow2 = makeGlowLayer(0.1);
      for (const P of pollen) P.alive.fill(0);
      rasterP = -1;
    },
    setProgress: (v) => { p = v; },
    tick: (t, dt) => {
      if (!ctx || !grid) return;
      if (tStart === null) tStart = t;
      render(t, Math.min(0.1, Math.max(0, dt || 0)));
    },
    start: () => { tStart = null; },
    stop: () => {},
    destroy: () => { glow1 = glow2 = null; },
  };
}
