// Monospace glyph-grid renderer shared by Bouquet I, Bouquet II and the transition.
//
// Quick start (inside a scene):
//   import { GlyphGrid, GlyphBatch, ensureFonts, setupCanvas, RAMP, defaultFontSize } from '../core/glyphGrid.js';
//   await ensureFonts();                                  // in init(): metrics are wrong before this
//   const grid = new GlyphGrid({ fontSize: defaultFontSize(isMobile) });
//   resize(w, h, dpr) { ctx = setupCanvas(canvas, w, h, dpr); grid.configure(w, h, dpr); ...fill cells...; grid.bake(); }
//   tick() { ctx.clearRect(0,0,w,h); grid.drawBase(ctx); /* overlay animated cells with a GlyphBatch */ }
//
// Cells are addressed by index i = row * cols + col. Draw coordinates: x = grid.textX(col),
// y = grid.textY(row) with textBaseline 'middle' (grid.applyFont(ctx) sets font, baseline, align).
import { Quantizer } from './color.js';
import { clamp01, easeOutCubic } from './ease.js';

/** Sparse -> dense. On black, brighter = denser = higher index. */
export const RAMP = ".'`^\",:;Il!i><~+_-?][}{1)(|/tfjrxnuvczXYUJCLQ0OZmwqpdbkhao*#MW&8%B@$";
export const MONO = '"JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, monospace';
export const SERIF = '"Instrument Serif", Georgia, "Times New Roman", serif';

/** Index of each ramp char, for shimmer swaps within ±k ramp steps. */
export const RAMP_INDEX = new Map([...RAMP].map((c, i) => [c, i]));

let fontsPromise = null;
/** Resolve once the self-hosted fonts are loaded. Always await before measuring text. */
export function ensureFonts() {
  if (!fontsPromise) {
    if (typeof document === 'undefined' || !document.fonts) return (fontsPromise = Promise.resolve());
    fontsPromise = Promise.all([
      document.fonts.load('400 11px "JetBrains Mono"'),
      document.fonts.load('700 11px "JetBrains Mono"'),
      document.fonts.load('400 32px "Instrument Serif"'),
      document.fonts.load('italic 400 32px "Instrument Serif"'),
    ])
      .catch(() => {})
      .then(() => document.fonts.ready);
  }
  return fontsPromise;
}

/** Spec font sizes: ~11px desktop, ~7–8px mobile. */
export function defaultFontSize(isMobile, w = typeof innerWidth !== 'undefined' ? innerWidth : 1440) {
  if (!isMobile) return w > 2200 ? 12 : 11;
  return w < 380 ? 7 : 8;
}

/** Size a canvas for HiDPI and return its 2D context scaled to CSS pixels. dpr should already be capped at 2. */
export function setupCanvas(canvas, w, h, dpr, opts) {
  const bw = Math.max(1, Math.round(w * dpr)), bh = Math.max(1, Math.round(h * dpr));
  if (canvas.width !== bw) canvas.width = bw;
  if (canvas.height !== bh) canvas.height = bh;
  const ctx = canvas.getContext('2d', opts);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return ctx;
}

/** Offscreen layer (a detached <canvas>, works in every target browser). */
export function createLayer(w, h, dpr, opts) {
  const canvas = document.createElement('canvas');
  const ctx = setupCanvas(canvas, w, h, dpr, opts);
  return { canvas, ctx, w, h, dpr };
}

// String cache so we never allocate per draw.
const CHARS = [];
export const charOf = (code) => CHARS[code] || (CHARS[code] = String.fromCharCode(code));

export class GlyphGrid {
  constructor({ fontSize = 11, fontFamily = MONO, weight = 400, lineHeight = 1.15, maxColors = 56 } = {}) {
    this.fontSize = fontSize;
    this.fontFamily = fontFamily;
    this.weight = weight;
    this.lineHeight = lineHeight;
    this.quant = new Quantizer(maxColors);
    this.cols = 0;
    this.rows = 0;
    this.base = null;
    this._buckets = null;
  }

  get font() {
    return `${this.weight} ${this.fontSize}px ${this.fontFamily}`;
  }

  /** Rebuild metrics and buffers for a viewport. Clears all cells. */
  configure(w, h, dpr, fontSize = this.fontSize) {
    this.w = w;
    this.h = h;
    this.dpr = dpr;
    this.fontSize = fontSize;
    const m = document.createElement('canvas').getContext('2d');
    m.font = this.font;
    this.cw = m.measureText('M').width;
    this.ch = fontSize * this.lineHeight;
    this.aspect = this.ch / this.cw; // cells are this many times taller than wide
    this.cols = Math.max(1, Math.floor(w / this.cw));
    this.rows = Math.max(1, Math.floor(h / this.ch));
    this.ox = (w - this.cols * this.cw) / 2;
    this.oy = (h - this.rows * this.ch) / 2;
    const n = (this.n = this.cols * this.rows);
    this.code = new Uint16Array(n); // 0 = empty cell
    this.rgb = new Uint8Array(n * 3);
    this.bucket = new Int16Array(n);
    this._buckets = null;
    return this;
  }

  // ---- coordinates (CSS px)
  cellX(c) { return this.ox + c * this.cw; }
  cellY(r) { return this.oy + r * this.ch; }
  cellCenterX(c) { return this.ox + (c + 0.5) * this.cw; }
  cellCenterY(r) { return this.oy + (r + 0.5) * this.ch; }
  /** Where fillText should draw a glyph for a cell (with applyFont's baseline 'middle'). */
  textX(c) { return this.ox + c * this.cw; }
  textY(r) { return this.oy + (r + 0.5) * this.ch; }
  colAt(x) { const c = Math.floor((x - this.ox) / this.cw); return c < 0 ? 0 : c >= this.cols ? this.cols - 1 : c; }
  rowAt(y) { const r = Math.floor((y - this.oy) / this.ch); return r < 0 ? 0 : r >= this.rows ? this.rows - 1 : r; }
  index(c, r) { return r * this.cols + c; }

  /** Set font, baseline and alignment on any context that draws this grid's glyphs. */
  applyFont(ctx) {
    ctx.font = this.font;
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
  }

  clear() {
    this.code.fill(0);
    this._buckets = null;
  }

  /** Set cell i to a glyph (string or char code) with color r,g,b. Pass ch = '' or 0 to clear. */
  set(i, ch, r, g, b) {
    this.code[i] = typeof ch === 'number' ? ch : ch ? ch.charCodeAt(0) : 0;
    const k = i * 3;
    this.rgb[k] = r; this.rgb[k + 1] = g; this.rgb[k + 2] = b;
    this._buckets = null;
  }

  setRC(c, r, ch, R, G, B) {
    if (c < 0 || r < 0 || c >= this.cols || r >= this.rows) return;
    this.set(r * this.cols + c, ch, R, G, B);
  }

  isLit(i) { return this.code[i] !== 0 && this.code[i] !== 32; }

  /** Count of non-space lit cells (e.g. the HUD "letters" counter). */
  litCount() {
    let n = 0;
    for (let i = 0; i < this.n; i++) if (this.code[i] !== 0 && this.code[i] !== 32) n++;
    return n;
  }

  /** Brightness 0..1 -> ramp glyph. */
  glyph(v, ramp = RAMP) {
    const i = Math.round(clamp01(v) * (ramp.length - 1));
    return ramp[i];
  }

  /** Build the color palette from all lit cells and assign each cell a bucket. Called by draw/bake automatically. */
  quantize() {
    const lit = [];
    for (let i = 0; i < this.n; i++) if (this.code[i]) lit.push(i);
    const rgb = new Uint8Array(lit.length * 3);
    for (let j = 0; j < lit.length; j++) {
      const k = lit[j] * 3;
      rgb[j * 3] = this.rgb[k]; rgb[j * 3 + 1] = this.rgb[k + 1]; rgb[j * 3 + 2] = this.rgb[k + 2];
    }
    this.quant.build(rgb, lit.length);
    const buckets = Array.from({ length: this.quant.size }, () => []);
    for (const i of lit) {
      const k = i * 3;
      const b = this.quant.index(this.rgb[k], this.rgb[k + 1], this.rgb[k + 2]);
      this.bucket[i] = b;
      buckets[b].push(i);
    }
    this._buckets = buckets;
    return this;
  }

  /** Bucket index for an arbitrary color in the current palette (quantize() must have run). */
  bucketOf(r, g, b) { return this.quant.index(r, g, b); }
  get styles() { return this.quant.styles; }

  /** Draw every lit cell, one fillStyle per color bucket. */
  draw(ctx) {
    if (!this._buckets) this.quantize();
    this.applyFont(ctx);
    const styles = this.quant.styles;
    const { code, cols } = this;
    for (let b = 0; b < this._buckets.length; b++) {
      const list = this._buckets[b];
      if (!list.length) continue;
      ctx.fillStyle = styles[b];
      for (let j = 0; j < list.length; j++) {
        const i = list[j];
        const c = i % cols, r = (i - c) / cols;
        ctx.fillText(charOf(code[i]), this.ox + c * this.cw, this.oy + (r + 0.5) * this.ch);
      }
    }
  }

  /** Render the current cells into the offscreen base layer (call once per settled state / resize). */
  bake() {
    if (!this.base || this.base.w !== this.w || this.base.h !== this.h || this.base.dpr !== this.dpr) {
      this.base = createLayer(this.w, this.h, this.dpr);
    }
    const { ctx } = this.base;
    ctx.clearRect(0, 0, this.w, this.h);
    this.draw(ctx);
    return this.base.canvas;
  }

  /** Blit the baked base layer (1:1 pixels when ctx is scaled by the same dpr). */
  drawBase(ctx, alpha = 1) {
    if (!this.base) return;
    if (alpha !== 1) ctx.globalAlpha = alpha;
    ctx.drawImage(this.base.canvas, 0, 0, this.w, this.h);
    if (alpha !== 1) ctx.globalAlpha = 1;
  }

  /** Clear one cell's rectangle on a context (used before overdrawing an animated cell over the base). */
  eraseCell(ctx, i, pad = 0.5) {
    const c = i % this.cols, r = (i - c) / this.cols;
    ctx.clearRect(this.ox + c * this.cw - pad, this.oy + r * this.ch - pad, this.cw + pad * 2, this.ch + pad * 2);
  }
}

/**
 * Per-frame batched glyph drawing for animated cells/particles.
 *   batch.add(styleKey, ch, x, y)   styleKey: css string, or a number you resolve in flush
 *   batch.flush(ctx, styles?)       styles: array mapping numeric keys -> css strings
 * One fillStyle per key; arrays are reused across frames (no per-frame garbage).
 */
export class GlyphBatch {
  constructor() {
    this.groups = new Map();
  }
  add(key, ch, x, y) {
    let g = this.groups.get(key);
    if (!g) this.groups.set(key, (g = { n: 0, ch: [], x: [], y: [] }));
    const n = g.n++;
    g.ch[n] = typeof ch === 'number' ? charOf(ch) : ch;
    g.x[n] = x;
    g.y[n] = y;
  }
  /** Total glyphs queued. */
  get size() {
    let s = 0;
    for (const g of this.groups.values()) s += g.n;
    return s;
  }
  flush(ctx, styles = null) {
    for (const [key, g] of this.groups) {
      if (!g.n) continue;
      ctx.fillStyle = styles && typeof key === 'number' ? styles[key] : key;
      for (let j = 0; j < g.n; j++) ctx.fillText(g.ch[j], g.x[j], g.y[j]);
      g.n = 0;
    }
  }
  reset() {
    for (const g of this.groups.values()) g.n = 0;
  }
}

/**
 * Particles-as-cells for assemble / dissolve.
 *   const P = new CellParticles(count);
 *   P.sx[i], P.sy[i]   start position (CSS px)      P.tx[i], P.ty[i]  target (CSS px, use grid.textX/textY)
 *   P.delay[i]         0..~0.55                     P.code[i]         glyph char code
 *   P.key[i]           color bucket index (into grid.styles)
 *   P.draw(ctx, p, batch, styles)   pos = lerp(start, target, easeOutCubic(clamp((p - delay) / dur)))
 * Returns the number of particles still in motion (0 once everything has landed).
 */
export class CellParticles {
  constructor(count, dur = 0.45) {
    this.count = count;
    this.dur = dur;
    this.sx = new Float32Array(count);
    this.sy = new Float32Array(count);
    this.tx = new Float32Array(count);
    this.ty = new Float32Array(count);
    this.delay = new Float32Array(count);
    this.code = new Uint16Array(count);
    this.key = new Int16Array(count);
  }
  /** Eased progress of particle i at scroll progress p (0..1). */
  progressOf(i, p) {
    return easeOutCubic(clamp01((p - this.delay[i]) / this.dur));
  }
  draw(ctx, p, batch, styles, { skipLanded = false } = {}) {
    let moving = 0;
    for (let i = 0; i < this.count; i++) {
      const k = easeOutCubic(clamp01((p - this.delay[i]) / this.dur));
      if (k >= 1) {
        if (!skipLanded) batch.add(this.key[i], this.code[i], this.tx[i], this.ty[i]);
        continue;
      }
      moving++;
      batch.add(this.key[i], this.code[i], this.sx[i] + (this.tx[i] - this.sx[i]) * k, this.sy[i] + (this.ty[i] - this.sy[i]) * k);
    }
    batch.flush(ctx, styles);
    return moving;
  }
}
