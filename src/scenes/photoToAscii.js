// The same bouquet/camera as Bouquet III. Only lit photo cells carry glyphs
// and strength-weighted backgrounds; the rest of this overlay is transparent.
import { createLayer, setupCanvas, GlyphGrid, RAMP, ensureFonts } from '../core/glyphGrid.js';
import { makeNoise, makeRng } from '../core/noise.js';
import { clamp01, smoothstep } from '../core/ease.js';
import { preload, getPhotoLayout } from './bouquetFibers.js';

const BACK = 0.45; // cell backing = glyph color x this

// Photo color -> legible glyph color: keep the hue, push saturation, lift lightness (with a floor).
function vivid(r, g, b, contrast) {
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
  let l = (mx + mn) / 510, sat = mx === mn ? 0 : (mx - mn) / (255 - Math.abs(mx + mn - 255));
  let hue = 0;
  if (mx !== mn) {
    const d = mx - mn;
    hue = mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
  }
  sat = Math.min(1, sat * 1.25 + 0.08);
  // lightness follows the stretched luminance (keeps the photo's tonal structure), with a floor
  l = Math.min(0.9, Math.max(0.3, 0.26 + 0.66 * contrast, l * 1.15));
  const c = (1 - Math.abs(2 * l - 1)) * sat, x = c * (1 - Math.abs((hue % 2 + 2) % 2 - 1)), m = l - c / 2;
  const hh = ((hue % 6) + 6) % 6;
  const [rr, gg, bb] = hh < 1 ? [c, x, 0] : hh < 2 ? [x, c, 0] : hh < 3 ? [0, c, x] : hh < 4 ? [0, x, c] : hh < 5 ? [x, 0, c] : [c, 0, x];
  return [rr, gg, bb].map(v => Math.round((v + m) * 255));
}

export function createScene(canvas, { seed, isMobile, reducedMotion }) {
  const rng = makeRng(seed).fork('photo-ascii');
  const noise = makeNoise(rng.fork('resolve').seed);
  let ctx, photos, photo, w = 0, h = 0, dpr = 1, p = 0, grid, ascii, backdrop, cells = [], lastP = -1;

  function rebuild() {
    if (!photo || !w || !h) return;
    // finer than the default grid so petal shapes survive (Bouquet I uses 7.5 / 5.5)
    grid = new GlyphGrid({ fontSize: isMobile ? 6 : 9, weight: 700, maxColors: 64 });
    grid.configure(w, h, dpr);
    const layout = getPhotoLayout(w, h, photos);
    // Sample at 4x4 subpixels per cell and average only the lit ones: point-sampling a downscaled
    // photo hits black specks inside the bouquet (holes) and greys out thin bright rims.
    const SS = 4, sw = grid.cols * SS, sh = grid.rows * SS;
    const sample = createLayer(sw, sh, 1, { willReadFrequently: true });
    sample.ctx.imageSmoothingQuality = 'high';
    sample.ctx.drawImage(photo, (layout.x - grid.ox) / grid.cw * SS, (layout.y - grid.oy) / grid.ch * SS,
      layout.width / grid.cw * SS, layout.height / grid.ch * SS);
    const sub = sample.ctx.getImageData(0, 0, sw, sh).data;
    const n = grid.cols * grid.rows;
    const pixels = new Uint8ClampedArray(n * 4);
    const luminance = new Float32Array(n), values = [];
    for (let row = 0; row < grid.rows; row++) for (let col = 0; col < grid.cols; col++) {
      let r = 0, g = 0, b = 0, lit = 0;
      for (let yy = 0; yy < SS; yy++) for (let xx = 0; xx < SS; xx++) {
        const k = ((row * SS + yy) * sw + col * SS + xx) * 4;
        if (Math.max(sub[k], sub[k + 1], sub[k + 2]) < 26) continue;
        r += sub[k]; g += sub[k + 1]; b += sub[k + 2]; lit++;
      }
      if (lit < SS * SS * 0.3) continue; // mostly background: a space
      const i = row * grid.cols + col, k = i * 4;
      pixels[k] = r / lit; pixels[k + 1] = g / lit; pixels[k + 2] = b / lit;
      const value = (0.2126 * pixels[k] + 0.7152 * pixels[k + 1] + 0.0722 * pixels[k + 2]) / 255;
      luminance[i] = Math.max(0.03, value); values.push(luminance[i]);
    }
    values.sort((a, b) => a - b);
    const low = values[Math.floor(values.length * 0.05)] ?? 0;
    const high = values[Math.floor(values.length * 0.95)] ?? 1;
    cells = [];
    let first = Infinity, last = -Infinity;
    for (let row = 0; row < grid.rows; row++) for (let col = 0; col < grid.cols; col++) {
      const i = row * grid.cols + col, k = i * 4, lum = luminance[i];
      if (!lum) continue; // Background cells stay spaces and never paint black.
      const contrast = Math.pow(clamp01((lum - low) / Math.max(0.01, high - low)), 0.8);
      // glyph density carries the (stretched) brightness; color is the photo's hue, saturated and lifted
      grid.set(i, RAMP[Math.round((0.12 + 0.88 * contrast) * (RAMP.length - 1))], ...vivid(pixels[k], pixels[k + 1], pixels[k + 2], contrast));
      const sweep = col / grid.cols * 0.32 + row / grid.rows * 0.68;
      const order = sweep * 0.58 + noise.n01(col * 0.105, row * 0.105) * 0.34
        + noise.n01(col * 2.7, row * 2.7) * 0.08;
      first = Math.min(first, order); last = Math.max(last, order);
      const x = Math.round(grid.cellX(col) * dpr) / dpr;
      const y = Math.round(grid.cellY(row) * dpr) / dpr;
      const right = Math.round((grid.cellX(col) + grid.cw) * dpr) / dpr;
      const bottom = Math.round((grid.cellY(row) + grid.ch) * dpr) / dpr;
      cells.push({ i, col, row, x, y, width: right - x, height: bottom - y,
        order, contrast });
    }
    grid.quantize();
    ascii = createLayer(w, h, dpr);
    backdrop = createLayer(w, h, dpr);
    // opaque black behind every lit cell (the photo/fibers must not muddy the ASCII); cells outside
    // the bouquet stay transparent from p = 0
    // Each cell's backing is its own color at ~24% (still opaque), so the petals read as color
    // fields at a distance and the glyphs add the texture.
    const pal = grid.quant.palette;
    const backs = Array.from({ length: grid.styles.length }, () => new Path2D());
    for (const cell of cells) {
      // hold the complete ASCII through p = .2; the last cell clears by ~.88
      cell.order = 0.2 + (cell.order - first) / Math.max(0.001, last - first) * 0.56;
      backs[grid.bucket[cell.i]].rect(cell.x, cell.y, cell.width, cell.height);
    }
    for (let b = 0; b < backs.length; b++) {
      const [r, g, bl] = pal[b];
      backdrop.ctx.fillStyle = `rgb(${Math.round(r * BACK)},${Math.round(g * BACK)},${Math.round(bl * BACK)})`;
      backdrop.ctx.fill(backs[b]);
    }
    grid.draw(ascii.ctx);
    lastP = -1;
  }

  return {
    async init() { await ensureFonts(); photos = await preload(); photo = photos.photo; rebuild(); },
    resize(W, H, DPR) { w = W; h = H; dpr = DPR; ctx = setupCanvas(canvas, w, h, dpr); rebuild(); },
    setProgress(v) { p = clamp01(v); },
    tick() {
      if (!ctx || !ascii || p === lastP) return;
      ctx.clearRect(0, 0, w, h);
      if (p < 0.9) {
        const fade = reducedMotion ? 1 - smoothstep(0.2, 0.9, p) : 1;
        // Remove the dark tiles before the tail of the glyph sweep. The late
        // unresolved letters can sit over petals without punching black holes.
        ctx.globalAlpha = fade * (1 - smoothstep(0.5, 0.74, p));
        ctx.drawImage(backdrop.canvas, 0, 0, w, h);
        ctx.globalAlpha = fade;
        ctx.drawImage(ascii.canvas, 0, 0, w, h);
        ctx.globalAlpha = 1;
        if (!reducedMotion && p > 0.2) {
          const paths = Array.from({ length: 8 }, () => new Path2D());
          for (const cell of cells) {
            const reveal = smoothstep(cell.order, cell.order + 0.14, p);
            if (reveal <= 0) continue;
            const bucket = Math.max(0, Math.min(7, Math.ceil(reveal * 8) - 1));
            paths[bucket].rect(cell.x, cell.y, cell.width, cell.height);
          }
          ctx.globalCompositeOperation = 'destination-out';
          ctx.fillStyle = '#000';
          for (let b = 0; b < paths.length; b++) { ctx.globalAlpha = (b + 1) / 8; ctx.fill(paths[b]); }
          ctx.globalCompositeOperation = 'source-over'; ctx.globalAlpha = 1;
        }
      }
      lastP = p;
    },
    start() { lastP = -1; },
    stop() {},
    destroy() { photos = photo = ascii = backdrop = grid = ctx = null; cells = []; },
  };
}
