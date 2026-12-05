// The same bouquet/camera as Bouquet III. Unresolved cells are opaque black
// plus colored type; resolving a cell reveals the live canvas underneath.
import { createLayer, setupCanvas, GlyphGrid, RAMP, ensureFonts, defaultFontSize } from '../core/glyphGrid.js';
import { makeNoise, makeRng } from '../core/noise.js';
import { clamp01, smoothstep } from '../core/ease.js';
import { preload, getPhotoLayout } from './bouquetFibers.js';

export function createScene(canvas, { seed, isMobile, reducedMotion }) {
  const rng = makeRng(seed).fork('photo-ascii');
  const noise = makeNoise(rng.fork('resolve').seed);
  let ctx, photo, w = 0, h = 0, dpr = 1, p = 0, grid, ascii, cells = [], lastP = -1;

  function rebuild() {
    if (!photo || !w || !h) return;
    grid = new GlyphGrid({ fontSize: defaultFontSize(isMobile, w), maxColors: 56 });
    grid.configure(w, h, dpr);
    const layout = getPhotoLayout(w, h, isMobile, photo.naturalWidth, photo.naturalHeight);
    // Sample at cell resolution, correcting the non-square character aspect.
    const sample = createLayer(grid.cols, grid.rows, 1, { willReadFrequently: true });
    sample.ctx.drawImage(photo, (layout.x - grid.ox) / grid.cw, (layout.y - grid.oy) / grid.ch,
      layout.width / grid.cw, layout.height / grid.ch);
    const pixels = sample.ctx.getImageData(0, 0, grid.cols, grid.rows).data;
    cells = [];
    for (let row = 0; row < grid.rows; row++) for (let col = 0; col < grid.cols; col++) {
      const i = row * grid.cols + col, k = i * 4;
      const r = pixels[k], g = pixels[k + 1], b = pixels[k + 2];
      const lum = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
      if (lum > 0.025) grid.set(i, RAMP[Math.min(RAMP.length - 1, Math.floor(Math.pow(lum, 0.78) * (RAMP.length - 1)))], r, g, b);
      // A broad diagonal sweep broken by coherent noise, with per-cell grain.
      const sweep = col / grid.cols * 0.32 + row / grid.rows * 0.68;
      const order = clamp01(sweep * 0.58 + noise.n01(col * 0.105, row * 0.105) * 0.34
        + noise.n01(col * 2.7, row * 2.7) * 0.08);
      // Pixel-snapped shared boundaries prevent hairline seams at DPR 1 or 2.
      const x = Math.round(grid.cellX(col) * dpr) / dpr;
      const y = Math.round(grid.cellY(row) * dpr) / dpr;
      const right = Math.round((grid.cellX(col) + grid.cw) * dpr) / dpr;
      const bottom = Math.round((grid.cellY(row) + grid.ch) * dpr) / dpr;
      cells.push({ x, y, width: right - x, height: bottom - y, order: 0.035 + order * 0.82 });
    }
    // Static opaque black + colored ASCII. Resolution only removes its cells.
    ascii = createLayer(w, h, dpr);
    ascii.ctx.fillStyle = '#000'; ascii.ctx.fillRect(0, 0, w, h);
    grid.draw(ascii.ctx);
    lastP = -1;
  }

  return {
    async init() {
      await ensureFonts();
      ({ photo } = await preload());
      rebuild();
    },
    resize(W, H, DPR) { w = W; h = H; dpr = DPR; ctx = setupCanvas(canvas, w, h, dpr); rebuild(); },
    setProgress(v) { p = clamp01(v); },
    tick() {
      if (!ctx || !ascii || p === lastP) return;
      ctx.clearRect(0, 0, w, h);
      if (p < 1) {
        ctx.globalAlpha = reducedMotion ? 1 - smoothstep(0, 1, p) : 1;
        ctx.drawImage(ascii.canvas, 0, 0, w, h);
        ctx.globalAlpha = 1;
        if (!reducedMotion && p > 0) {
          // Quantized fade masks keep this to eight fill() calls, with no per-frame
          // readback, glyph rasterization or per-cell changes to fillStyle.
          const paths = Array.from({ length: 8 }, () => new Path2D());
          for (const cell of cells) {
            const reveal = smoothstep(cell.order, cell.order + 0.13, p);
            if (reveal <= 0) continue;
            const bucket = Math.max(0, Math.min(7, Math.ceil(reveal * 8) - 1));
            paths[bucket].rect(cell.x, cell.y, cell.width, cell.height);
          }
          ctx.globalCompositeOperation = 'destination-out';
          ctx.fillStyle = '#000';
          for (let b = 0; b < paths.length; b++) { ctx.globalAlpha = (b + 1) / 8; ctx.fill(paths[b]); }
          // Resolve the sub-cell border left by the centered grid as well.
          ctx.globalAlpha = smoothstep(0.84, 1, p);
          ctx.fillRect(0, 0, w, grid.oy); ctx.fillRect(0, h - grid.oy, w, grid.oy);
          ctx.fillRect(0, 0, grid.ox, h); ctx.fillRect(w - grid.ox, 0, grid.ox, h);
          ctx.globalCompositeOperation = 'source-over'; ctx.globalAlpha = 1;
        }
      }
      lastP = p;
    },
    start() { lastP = -1; },
    stop() {},
    destroy() { photo = ascii = grid = ctx = null; cells = []; },
  };
}
