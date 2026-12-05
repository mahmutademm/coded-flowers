// Color helpers. Colors are plain [r, g, b] arrays with 0..255 channels unless noted.
import { clamp } from './ease.js';

export function hexToRgb(hex) {
  let h = hex.replace('#', '');
  if (h.length === 3) h = h.split('').map((c) => c + c).join('');
  const n = parseInt(h, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

export function rgbToHex([r, g, b]) {
  return '#' + ((1 << 24) | (clampByte(r) << 16) | (clampByte(g) << 8) | clampByte(b)).toString(16).slice(1);
}

export const clampByte = (v) => (v < 0 ? 0 : v > 255 ? 255 : Math.round(v));

export function rgbStr([r, g, b], a = 1) {
  return a >= 1
    ? `rgb(${clampByte(r)},${clampByte(g)},${clampByte(b)})`
    : `rgba(${clampByte(r)},${clampByte(g)},${clampByte(b)},${a})`;
}

/** Linear mix of two rgb colors. */
export function mixRgb(a, b, t, out = [0, 0, 0]) {
  out[0] = a[0] + (b[0] - a[0]) * t;
  out[1] = a[1] + (b[1] - a[1]) * t;
  out[2] = a[2] + (b[2] - a[2]) * t;
  return out;
}

/** Multiply brightness (keeps hue). f=1 unchanged, <1 darker, >1 brighter (clamped). */
export function scaleRgb(c, f, out = [0, 0, 0]) {
  out[0] = clampByte(c[0] * f);
  out[1] = clampByte(c[1] * f);
  out[2] = clampByte(c[2] * f);
  return out;
}

/** h in [0,360), s,l in [0,1] -> [r,g,b] */
export function hslToRgb(h, s, l) {
  h = ((h % 360) + 360) % 360;
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = l - c / 2;
  let r = 0, g = 0, b = 0;
  if (h < 60) [r, g, b] = [c, x, 0];
  else if (h < 120) [r, g, b] = [x, c, 0];
  else if (h < 180) [r, g, b] = [0, c, x];
  else if (h < 240) [r, g, b] = [0, x, c];
  else if (h < 300) [r, g, b] = [x, 0, c];
  else [r, g, b] = [c, 0, x];
  return [(r + m) * 255, (g + m) * 255, (b + m) * 255];
}

/** [r,g,b] -> [h (0..360), s (0..1), l (0..1)] */
export function rgbToHsl([r, g, b]) {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h;
  if (max === r) h = (g - b) / d + (g < b ? 6 : 0);
  else if (max === g) h = (b - r) / d + 2;
  else h = (r - g) / d + 4;
  return [h * 60, s, l];
}

/** Shift HSL lightness by delta (-1..1), e.g. jitter ±0.08. */
export function shiftLightness(c, delta) {
  const [h, s, l] = rgbToHsl(c);
  return hslToRgb(h, s, clamp(l + delta, 0, 1));
}

/** Rec. 709 relative luminance on 0..255 input -> 0..1 */
export const luminance = (r, g, b) => (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;

/**
 * Adaptive color quantizer (median cut) for fillStyle batching.
 *
 *   const q = new Quantizer(56);
 *   q.build(rgbArray, count)   // rgbArray = Uint8Array/number[] packed r,g,b,r,g,b...
 *   const idx = q.index(r, g, b);   // bucket index 0..q.size-1 (cached on 15-bit key)
 *   ctx.fillStyle = q.styles[idx];
 *
 * Build once per settled frame (or per resize). index() is O(1) after the first lookup of a color.
 */
export class Quantizer {
  constructor(maxColors = 56) {
    this.maxColors = maxColors;
    this.palette = []; // [[r,g,b], ...]
    this.styles = []; // css strings
    this.cache = new Int16Array(32768).fill(-1);
  }

  get size() {
    return this.palette.length;
  }

  build(rgb, count = rgb.length / 3) {
    this.cache.fill(-1);
    // Histogram on 15-bit keys to keep median cut fast even for 50k cells.
    const hist = new Map();
    for (let i = 0; i < count; i++) {
      const k = ((rgb[i * 3] >> 3) << 10) | ((rgb[i * 3 + 1] >> 3) << 5) | (rgb[i * 3 + 2] >> 3);
      hist.set(k, (hist.get(k) || 0) + 1);
    }
    const colors = [];
    for (const [k, n] of hist) colors.push([((k >> 10) & 31) * 8 + 4, ((k >> 5) & 31) * 8 + 4, (k & 31) * 8 + 4, n]);
    if (colors.length === 0) {
      this.palette = [[255, 255, 255]];
      this.styles = ['rgb(255,255,255)'];
      return this;
    }
    let boxes = [colors];
    while (boxes.length < this.maxColors) {
      // split the box with the largest (range * population)
      let best = -1, bestScore = -1, bestCh = 0;
      for (let b = 0; b < boxes.length; b++) {
        const box = boxes[b];
        if (box.length < 2) continue;
        let pop = 0;
        const lo = [255, 255, 255], hi = [0, 0, 0];
        for (const c of box) {
          pop += c[3];
          for (let ch = 0; ch < 3; ch++) {
            if (c[ch] < lo[ch]) lo[ch] = c[ch];
            if (c[ch] > hi[ch]) hi[ch] = c[ch];
          }
        }
        for (let ch = 0; ch < 3; ch++) {
          const score = (hi[ch] - lo[ch]) * Math.sqrt(pop);
          if (score > bestScore) { bestScore = score; best = b; bestCh = ch; }
        }
      }
      if (best < 0 || bestScore <= 0) break;
      const box = boxes[best].sort((a, b) => a[bestCh] - b[bestCh]);
      let total = 0;
      for (const c of box) total += c[3];
      let acc = 0, cut = 1;
      for (let i = 0; i < box.length; i++) {
        acc += box[i][3];
        if (acc >= total / 2) { cut = Math.max(1, Math.min(box.length - 1, i + 1)); break; }
      }
      boxes.splice(best, 1, box.slice(0, cut), box.slice(cut));
    }
    this.palette = boxes.map((box) => {
      let r = 0, g = 0, b = 0, n = 0;
      for (const c of box) { r += c[0] * c[3]; g += c[1] * c[3]; b += c[2] * c[3]; n += c[3]; }
      return [r / n, g / n, b / n];
    });
    this.styles = this.palette.map((c) => rgbStr(c));
    return this;
  }

  index(r, g, b) {
    const k = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
    const hit = this.cache[k];
    if (hit >= 0) return hit;
    let best = 0, bd = Infinity;
    const p = this.palette;
    for (let i = 0; i < p.length; i++) {
      const dr = p[i][0] - r, dg = p[i][1] - g, db = p[i][2] - b;
      // weighted distance (green matters most to the eye)
      const d = 2 * dr * dr + 4 * dg * dg + 3 * db * db;
      if (d < bd) { bd = d; best = i; }
    }
    this.cache[k] = best;
    return best;
  }
}

/** Fixed uniform 4x4x4 = 64 bucket fallback when you don't want to build a palette. */
export function uniformBucket(r, g, b) {
  return ((r >> 6) << 4) | ((g >> 6) << 2) | (b >> 6);
}
export const UNIFORM_STYLES = Array.from({ length: 64 }, (_, i) =>
  rgbStr([((i >> 4) & 3) * 85, ((i >> 2) & 3) * 85, (i & 3) * 85]),
);
