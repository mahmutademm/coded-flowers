// Geometry: affine transforms, polygons, point-in-polygon, petals/leaves/stems, curves, bbox fitting.
//
// Conventions
// - Points are FLAT arrays: [x0, y0, x1, y1, ...] (Float32Array or number[]). Faster than [[x,y]].
// - Screen space is CSS pixels, y down. Petal local space: base at (0,0), tip at (0,-L).
// - Rasterizing by testing CELL CENTERS IN PIXEL SPACE means the glyph aspect (cells taller than
//   wide) is handled automatically: never scale geometry by the cell aspect yourself.
import { clamp01 } from './ease.js';

/* ------------------------------------------------------------------ Affine */

/** 2x3 affine matrix in canvas order: x' = a*x + c*y + e, y' = b*x + d*y + f. Methods mutate + return this. */
export class Affine {
  constructor(a = 1, b = 0, c = 0, d = 1, e = 0, f = 0) {
    this.a = a; this.b = b; this.c = c; this.d = d; this.e = e; this.f = f;
  }
  clone() { return new Affine(this.a, this.b, this.c, this.d, this.e, this.f); }
  /** this = this * m (m applied first, then this) */
  multiply(m) {
    const { a, b, c, d, e, f } = this;
    this.a = a * m.a + c * m.b;
    this.b = b * m.a + d * m.b;
    this.c = a * m.c + c * m.d;
    this.d = b * m.c + d * m.d;
    this.e = a * m.e + c * m.f + e;
    this.f = b * m.e + d * m.f + f;
    return this;
  }
  translate(x, y) { return this.multiply(new Affine(1, 0, 0, 1, x, y)); }
  rotate(rad) { const c = Math.cos(rad), s = Math.sin(rad); return this.multiply(new Affine(c, s, -s, c, 0, 0)); }
  scale(sx, sy = sx) { return this.multiply(new Affine(sx, 0, 0, sy, 0, 0)); }
  invert() {
    const { a, b, c, d, e, f } = this;
    const det = a * d - b * c || 1e-12;
    return new Affine(d / det, -b / det, -c / det, a / det, (c * f - d * e) / det, (b * e - a * f) / det);
  }
  /** Apply to a point; writes into out (array of length >= 2) and returns it. */
  apply(x, y, out = [0, 0]) {
    out[0] = this.a * x + this.c * y + this.e;
    out[1] = this.b * x + this.d * y + this.f;
    return out;
  }
  /** Transform a flat point array into a new Float32Array. */
  applyFlat(pts) {
    const o = new Float32Array(pts.length);
    for (let i = 0; i < pts.length; i += 2) {
      o[i] = this.a * pts[i] + this.c * pts[i + 1] + this.e;
      o[i + 1] = this.b * pts[i] + this.d * pts[i + 1] + this.f;
    }
    return o;
  }
  /** Use on a canvas: m.setOn(ctx) (multiplies onto current transform). */
  setOn(ctx) { ctx.transform(this.a, this.b, this.c, this.d, this.e, this.f); }
}

/* ------------------------------------------------------------------ BBox + polygons */

export function bboxOf(pts) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (let i = 0; i < pts.length; i += 2) {
    const x = pts[i], y = pts[i + 1];
    if (x < x0) x0 = x;
    if (x > x1) x1 = x;
    if (y < y0) y0 = y;
    if (y > y1) y1 = y;
  }
  return { x0, y0, x1, y1 };
}

export function unionBBox(boxes) {
  const u = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
  for (const b of boxes) {
    if (b.x0 < u.x0) u.x0 = b.x0;
    if (b.y0 < u.y0) u.y0 = b.y0;
    if (b.x1 > u.x1) u.x1 = b.x1;
    if (b.y1 > u.y1) u.y1 = b.y1;
  }
  return u;
}

/**
 * Fit a bbox centered into a W x H viewport using frac of it (default 80%).
 * Returns { s, tx, ty, affine } with x' = x*s + tx. Uniform scale keeps true aspect.
 */
export function fitBBox(box, W, H, frac = 0.8, { offsetX = 0, offsetY = 0 } = {}) {
  const bw = box.x1 - box.x0 || 1, bh = box.y1 - box.y0 || 1;
  const s = Math.min((W * frac) / bw, (H * frac) / bh);
  const tx = W / 2 - ((box.x0 + box.x1) / 2) * s + offsetX;
  const ty = H / 2 - ((box.y0 + box.y1) / 2) * s + offsetY;
  return { s, tx, ty, affine: new Affine(s, 0, 0, s, tx, ty) };
}

/** Polygon object with cached bbox: { pts, bbox }. */
export function makePoly(pts) {
  const p = pts instanceof Float32Array ? pts : Float32Array.from(pts);
  return { pts: p, bbox: bboxOf(p) };
}

/** Ray-casting point-in-polygon on a flat point array. */
export function inPolyRaw(x, y, pts) {
  let inside = false;
  const n = pts.length;
  for (let i = 0, j = n - 2; i < n; j = i, i += 2) {
    const xi = pts[i], yi = pts[i + 1], xj = pts[j], yj = pts[j + 1];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** Point-in-polygon with bbox reject. poly = makePoly(...) */
export function inPoly(x, y, poly) {
  const b = poly.bbox;
  if (x < b.x0 || x > b.x1 || y < b.y0 || y > b.y1) return false;
  return inPolyRaw(x, y, poly.pts);
}

/**
 * Painter's-algorithm owner map. shapes are ordered BACK -> FRONT; each needs
 * { bbox, contains(x, y) }. For every cell whose center lies inside a shape, later
 * (front) shapes overwrite earlier ones. Only cells inside each shape's bbox are tested.
 *
 *   const owner = buildOwnerMap(grid, shapes);  // Int32Array(cols*rows), -1 = empty
 *
 * grid needs cols, rows, cellCenterX(col), cellCenterY(row), colAt(x), rowAt(y) (GlyphGrid has these).
 * Pass `into` to reuse an array, and `region` {c0,r0,c1,r1} to update only part of the grid.
 */
export function buildOwnerMap(grid, shapes, into = null, region = null) {
  const { cols, rows } = grid;
  const owner = into && into.length === cols * rows ? into : new Int32Array(cols * rows);
  const R = region || { c0: 0, r0: 0, c1: cols - 1, r1: rows - 1 };
  for (let r = R.r0; r <= R.r1; r++) owner.fill(-1, r * cols + R.c0, r * cols + R.c1 + 1);
  for (let s = 0; s < shapes.length; s++) {
    const sh = shapes[s];
    const b = sh.bbox;
    const c0 = Math.max(R.c0, grid.colAt(b.x0)), c1 = Math.min(R.c1, grid.colAt(b.x1));
    const r0 = Math.max(R.r0, grid.rowAt(b.y0)), r1 = Math.min(R.r1, grid.rowAt(b.y1));
    for (let r = r0; r <= r1; r++) {
      const y = grid.cellCenterY(r);
      for (let c = c0; c <= c1; c++) {
        if (sh.contains(grid.cellCenterX(c), y)) owner[r * cols + c] = s;
      }
    }
  }
  return owner;
}

/* ------------------------------------------------------------------ Lily petal */

/** Petal half-width profile from the spec: w(t) = W·sin(π·t^0.8)·(1 − 0.15t). */
export const petalHalfWidth = (W, t) => W * Math.sin(Math.PI * Math.pow(t, 0.8)) * (1 - 0.15 * t);

/**
 * Lanceolate lily petal in LOCAL space (base (0,0), tip (0,-L)).
 * curl bends x by curl·L·t³; back pulls y back by back·L·t⁴ (recurved tip).
 * Returns a closed flat polygon (n points per side).
 */
export function lilyPetalPoints({ L, W, curl = 0, back = 0, n = 40, widthFn = petalHalfWidth }) {
  const right = [], left = [];
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    const w = widthFn(W, t);
    const mx = curl * L * t * t * t;
    const my = -L * t + back * L * t * t * t * t;
    right.push(mx + w, my);
    left.push(mx - w, my);
  }
  const pts = new Float32Array(right.length + left.length);
  pts.set(right, 0);
  // left side reversed so the polygon is closed
  for (let i = left.length - 2, k = right.length; i >= 0; i -= 2, k += 2) {
    pts[k] = left[i];
    pts[k + 1] = left[i + 1];
  }
  return pts;
}

/**
 * Inverse-map a LOCAL petal point to (t, d): t = 0 base .. 1 tip along the (bent) midline,
 * d = 0 on the midrib .. 1 at the edge (>1 outside). Solves the recurve with Newton steps.
 * Writes into out = {t, d, side} and returns it, or returns null when clearly outside.
 */
export function petalUV(lx, ly, { L, W, curl = 0, back = 0, widthFn = petalHalfWidth }, out = { t: 0, d: 0, side: 0 }) {
  // y(t) = -L t + back L t^4  -> solve y(t) = ly
  let t = clamp01(-ly / L);
  for (let k = 0; k < 4; k++) {
    const f = -L * t + back * L * t * t * t * t - ly;
    const fp = -L + 4 * back * L * t * t * t;
    if (Math.abs(fp) < 1e-6) break;
    t -= f / fp;
  }
  if (t < -0.02 || t > 1.02) return null;
  // reject non-converged solutions (point far beyond the tip or behind the base)
  if (Math.abs(-L * t + back * L * t * t * t * t - ly) > 0.02 * L) return null;
  t = clamp01(t);
  const w = widthFn(W, t);
  const dx = lx - curl * L * t * t * t;
  out.t = t;
  out.d = w > 1e-6 ? Math.abs(dx) / w : 2;
  out.side = dx >= 0 ? 1 : -1;
  return out;
}

/**
 * One lily flower in screen (or bouquet) space.
 *
 *   const f = lilyFlower({ cx, cy, L, W, curl, back, tilt, facing, rotation }, rng)
 *   f.petals[i] = { kind: 'outer'|'inner', angle, params:{L,W,curl,back}, m: Affine (local->screen),
 *                   inv: Affine (screen->local), poly: {pts,bbox}, contains(x,y), uv(x,y,out) }
 *   f.stamens[i] = { pts: Float32Array polyline (screen), anther: [x, y] }
 *   f.center = [cx, cy]; f.bbox
 * Petals are ordered back -> front (outer sepals first, then inner petals).
 *
 * Perspective: local petal -> rotate by its angle -> scale y by cos(tilt) -> rotate by facing -> translate.
 */
export function lilyFlower(
  {
    cx = 0, cy = 0, L = 100, W = 22, curl = 0.08, back = 0.12,
    tilt = 0.5, facing = 0, rotation = 0, outerScale = { L: 1.02, W: 0.72 },
    innerOffset = Math.PI / 3, n = 40, stamenLen = 0.55,
  } = {},
  rng = Math.random,
) {
  const r = typeof rng === 'function' ? rng : Math.random;
  const flowerM = new Affine().translate(cx, cy).rotate(facing).scale(1, Math.cos(tilt));
  const petals = [];
  const make = (kind, angle, params) => {
    const m = flowerM.clone().rotate(angle);
    const inv = m.invert();
    const poly = makePoly(m.applyFlat(lilyPetalPoints({ ...params, n })));
    const tmp = [0, 0];
    const uvOut = { t: 0, d: 0, side: 0 };
    return {
      kind, angle, params, m, inv, poly, bbox: poly.bbox,
      contains: (x, y) => inPoly(x, y, poly),
      /** screen point -> {t,d,side} or null */
      uv(x, y, out = uvOut) {
        inv.apply(x, y, tmp);
        const res = petalUV(tmp[0], tmp[1], params, out);
        return res && res.d <= 1 ? res : null;
      },
    };
  };
  const jit = (a) => 1 + (r() - 0.5) * 2 * a;
  for (let k = 0; k < 3; k++) {
    const a = rotation + innerOffset + (k * 2 * Math.PI) / 3 + (r() - 0.5) * 0.15;
    petals.push(make('outer', a, { L: L * outerScale.L * jit(0.06), W: W * outerScale.W * jit(0.08), curl: curl * jit(0.4) * (r() < 0.5 ? -1 : 1), back: back * jit(0.3) }));
  }
  for (let k = 0; k < 3; k++) {
    const a = rotation + (k * 2 * Math.PI) / 3 + (r() - 0.5) * 0.15;
    petals.push(make('inner', a, { L: L * jit(0.05), W: W * jit(0.06), curl: curl * jit(0.4) * (r() < 0.5 ? -1 : 1), back: back * jit(0.3) }));
  }
  // stamens: 6 thin curved filaments with anthers, in flower space
  const stamens = [];
  for (let k = 0; k < 6; k++) {
    const a = rotation + (k * Math.PI) / 3 + Math.PI / 6 + (r() - 0.5) * 0.3;
    const len = L * stamenLen * jit(0.12);
    const bend = (r() - 0.5) * 0.5;
    const pts = [];
    const m = flowerM.clone().rotate(a);
    const tmp = [0, 0];
    for (let i = 0; i <= 12; i++) {
      const t = i / 12;
      m.apply(bend * len * t * t, -len * t, tmp);
      pts.push(tmp[0], tmp[1]);
    }
    stamens.push({ pts: Float32Array.from(pts), anther: [pts[pts.length - 2], pts[pts.length - 1]] });
  }
  const bbox = unionBBox(petals.map((p) => p.bbox));
  return { petals, stamens, center: [cx, cy], bbox, matrix: flowerM };
}

/* ------------------------------------------------------------------ Leaves + stems */

/** Leaf blade polygon in local space (base (0,0), tip at (bend·L, -L)), pointed both ends. */
export function leafBladePoints({ L, W, bend = 0.2, n = 30 }) {
  const right = [], left = [];
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    // centerline: quadratic from (0,0) via (0,-L/2) to (bend L, -L)
    const mx = bend * L * t * t;
    const my = -L * t;
    // normal of centerline
    const tx = 2 * bend * L * t, ty = -L;
    const tl = Math.hypot(tx, ty) || 1;
    const nx = -ty / tl, ny = tx / tl;
    const w = W * Math.pow(Math.sin(Math.PI * Math.pow(t, 0.85)), 0.9) * (1 - 0.25 * t);
    right.push(mx + nx * w, my + ny * w);
    left.push(mx - nx * w, my - ny * w);
  }
  const pts = new Float32Array(right.length + left.length);
  pts.set(right, 0);
  for (let i = left.length - 2, k = right.length; i >= 0; i -= 2, k += 2) {
    pts[k] = left[i];
    pts[k + 1] = left[i + 1];
  }
  return pts;
}

export const quadPoint = (p0, p1, p2, t, out = [0, 0]) => {
  const u = 1 - t;
  out[0] = u * u * p0[0] + 2 * u * t * p1[0] + t * t * p2[0];
  out[1] = u * u * p0[1] + 2 * u * t * p1[1] + t * t * p2[1];
  return out;
};

export const cubicPoint = (p0, p1, p2, p3, t, out = [0, 0]) => {
  const u = 1 - t;
  const a = u * u * u, b = 3 * u * u * t, c = 3 * u * t * t, d = t * t * t;
  out[0] = a * p0[0] + b * p1[0] + c * p2[0] + d * p3[0];
  out[1] = a * p0[1] + b * p1[1] + c * p2[1] + d * p3[1];
  return out;
};

/** Derivative (tangent) of a cubic Bézier. */
export const cubicTangent = (p0, p1, p2, p3, t, out = [0, 0]) => {
  const u = 1 - t;
  out[0] = 3 * u * u * (p1[0] - p0[0]) + 6 * u * t * (p2[0] - p1[0]) + 3 * t * t * (p3[0] - p2[0]);
  out[1] = 3 * u * u * (p1[1] - p0[1]) + 6 * u * t * (p2[1] - p1[1]) + 3 * t * t * (p3[1] - p2[1]);
  return out;
};

/**
 * Sample any parametric curve fn(t, out) at n+1 points with a cumulative arc-length table.
 *   const c = sampleCurve((t, o) => cubicPoint(p0, p1, p2, p3, t, o), 200);
 *   c.pts (flat), c.len (Float32Array cumulative), c.total
 *   pointAtLength(c, s) -> { x, y, angle }  (angle = tangent direction in radians)
 */
export function sampleCurve(fn, n = 128) {
  const pts = new Float32Array((n + 1) * 2);
  const len = new Float32Array(n + 1);
  const o = [0, 0];
  for (let i = 0; i <= n; i++) {
    fn(i / n, o);
    pts[i * 2] = o[0];
    pts[i * 2 + 1] = o[1];
    if (i > 0) len[i] = len[i - 1] + Math.hypot(o[0] - pts[i * 2 - 2], o[1] - pts[i * 2 - 1]);
  }
  return { pts, len, total: len[n], n };
}

export function pointAtLength(c, s, out = { x: 0, y: 0, angle: 0 }) {
  const { pts, len, n } = c;
  if (s <= 0) s = 0;
  if (s >= c.total) s = c.total;
  let lo = 0, hi = n;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (len[mid] < s) lo = mid; else hi = mid;
  }
  const seglen = len[hi] - len[lo] || 1;
  const k = (s - len[lo]) / seglen;
  const x0 = pts[lo * 2], y0 = pts[lo * 2 + 1], x1 = pts[hi * 2], y1 = pts[hi * 2 + 1];
  out.x = x0 + (x1 - x0) * k;
  out.y = y0 + (y1 - y0) * k;
  out.angle = Math.atan2(y1 - y0, x1 - x0);
  return out;
}

/** Polar curve r = rFn(θ) as a flat polyline around (cx, cy). */
export function polarCurve(rFn, theta0, theta1, n, cx = 0, cy = 0) {
  const pts = new Float32Array((n + 1) * 2);
  for (let i = 0; i <= n; i++) {
    const th = theta0 + ((theta1 - theta0) * i) / n;
    const r = rFn(th);
    pts[i * 2] = cx + r * Math.cos(th);
    pts[i * 2 + 1] = cy + r * Math.sin(th);
  }
  return pts;
}

/** Rose curve r = R·|cos(kθ)|^0.5 (scalloped outer petals). Closed over 0..4π for half-integer k. */
export const roseCurve = (R, k = 2.5, n = 400, cx = 0, cy = 0, exp = 0.5) =>
  polarCurve((th) => R * Math.pow(Math.abs(Math.cos(k * th)), exp), 0, Math.PI * 4, n, cx, cy);

/** Archimedean spiral r = a + bθ (rose center). */
export const spiralCurve = (a, b, turns = 3, n = 300, cx = 0, cy = 0) =>
  polarCurve((th) => a + b * th, 0, Math.PI * 2 * turns, n, cx, cy);

/** Distance from point to segment (useful for stroke rasterizing). */
export function distToSegment(px, py, x0, y0, x1, y1) {
  const dx = x1 - x0, dy = y1 - y0;
  const l2 = dx * dx + dy * dy || 1e-9;
  const t = clamp01(((px - x0) * dx + (py - y0) * dy) / l2);
  return Math.hypot(px - (x0 + t * dx), py - (y0 + t * dy));
}

/**
 * Character for a line direction (for stems, stamens, filaments drawn in glyphs).
 * angle in radians (screen space, y down).
 */
export function slopeChar(angle) {
  // normalize to direction-agnostic [0, π)
  let a = angle % Math.PI;
  if (a < 0) a += Math.PI;
  const deg = (a * 180) / Math.PI;
  if (deg < 22.5 || deg >= 157.5) return '-';
  if (deg < 67.5) return '\\'; // going down-right on screen
  if (deg < 112.5) return '|';
  return '/';
}
