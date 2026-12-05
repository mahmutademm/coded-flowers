// Bouquet III: the owner's lilies, drawn again as light and fine threads.
import { createLayer, setupCanvas } from '../core/glyphGrid.js';
import { makeNoise, makeRng } from '../core/noise.js';
import { clamp01, seg, smoothstep } from '../core/ease.js';
import { Quantizer } from '../core/color.js';

const PHOTO = `${import.meta.env.BASE_URL}photos/stargazers.webp`;
const GLOW = `${import.meta.env.BASE_URL}photos/stargazers-glow.webp`;
const ANALYSIS_WIDTH = 700;
let photosPromise;

function decode(src) {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.decoding = 'async';
    image.onload = async () => {
      try { await image.decode(); } catch { /* onload already confirms a usable image */ }
      resolve(image);
    };
    image.onerror = () => reject(new Error(`Could not load bouquet photo: ${src}`));
    image.src = src;
  });
}

// Shared, decoded source: the transition uses exactly the same pixels and camera.
export function preload() {
  if (!photosPromise) photosPromise = Promise.all([decode(PHOTO), decode(GLOW)])
    .then(([photo, glow]) => ({ photo, glow, bounds: bouquetBounds(photo) }));
  return photosPromise;
}

// Normalized bounding box of the lit (non-black) bouquet inside the padded photo.
function bouquetBounds(photo) {
  const sw = 256, sh = Math.max(1, Math.round(sw * photo.naturalHeight / photo.naturalWidth));
  const layer = createLayer(sw, sh, 1, { willReadFrequently: true });
  layer.ctx.drawImage(photo, 0, 0, sw, sh);
  const px = layer.ctx.getImageData(0, 0, sw, sh).data;
  let x0 = sw, y0 = sh, x1 = 0, y1 = 0;
  for (let y = 0; y < sh; y++) for (let x = 0; x < sw; x++) {
    const k = (y * sw + x) * 4;
    if (Math.max(px[k], px[k + 1], px[k + 2]) <= 28) continue;
    if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
  }
  if (x1 <= x0 || y1 <= y0) return { x0: 0, y0: 0, x1: 1, y1: 1 };
  return { x0: x0 / sw, y0: y0 / sh, x1: (x1 + 1) / sw, y1: (y1 + 1) / sh };
}

// One camera for Bouquet III and the transition: both call this with the same photo, so every
// ASCII cell resolves onto the fiber render exactly underneath it.
export function getPhotoLayout(w, h, photos) {
  const { photo, bounds: bb } = photos;
  const aspect = photo.naturalWidth / photo.naturalHeight;
  let width;
  let x, y;
  if (w / h < 0.8) {
    // Portrait: the visible bouquet (not the padded photo) spans ~94% of the width, a bit above center.
    const bw = bb.x1 - bb.x0, bh = (bb.y1 - bb.y0) / aspect;
    width = Math.min(w * 0.94 / bw, h * 0.74 / bh);
    const height = width / aspect;
    x = w / 2 - (bb.x0 + bb.x1) / 2 * width;
    y = h * 0.45 - (bb.y0 + bb.y1) / 2 * height;
  } else {
    // The source includes black padding: 95% image height puts the visible
    // desktop bouquet at about 83% of the viewport.
    width = Math.min(w * 0.84, h * 0.95 * aspect);
    x = (w - width) / 2;
    y = (h - width / aspect) * 0.42;
  }
  const height = width / aspect;
  return { x, y, width, height, bouquetWidth: (bb.x1 - bb.x0) * width };
}

function analyze(photo) {
  const width = ANALYSIS_WIDTH;
  const height = Math.round(width * photo.naturalHeight / photo.naturalWidth);
  const layer = createLayer(width, height, 1, { willReadFrequently: true });
  layer.ctx.drawImage(photo, 0, 0, width, height);
  const pixels = layer.ctx.getImageData(0, 0, width, height).data;
  const count = width * height;
  const lum = new Float32Array(count), mask = new Uint8Array(count);
  const gx = new Float32Array(count), gy = new Float32Array(count), magnitude = new Float32Array(count);
  const channels = Array.from({ length: 3 }, () => new Float32Array(count));
  const edgeClass = new Uint8Array(count);
  for (let i = 0; i < count; i++) {
    const k = i * 4;
    lum[i] = (0.2126 * pixels[k] + 0.7152 * pixels[k + 1] + 0.0722 * pixels[k + 2]) / 255;
    mask[i] = Math.max(pixels[k], pixels[k + 1], pixels[k + 2]) > 24 ? 1 : 0;
  }
  // Blur RGB independently before Sobel: two similarly bright overlapping
  // petals can still have a strong magenta/cream color boundary.
  for (let y = 1; y < height - 1; y++) for (let x = 1; x < width - 1; x++) {
    const i = y * width + x;
    for (let c = 0; c < 3; c++) {
      channels[c][i] = (pixels[(i - width - 1) * 4 + c] + 2 * pixels[(i - width) * 4 + c] + pixels[(i - width + 1) * 4 + c]
        + 2 * pixels[(i - 1) * 4 + c] + 4 * pixels[i * 4 + c] + 2 * pixels[(i + 1) * 4 + c]
        + pixels[(i + width - 1) * 4 + c] + 2 * pixels[(i + width) * 4 + c] + pixels[(i + width + 1) * 4 + c]) / (16 * 255);
    }
  }
  const interior = [];
  for (let y = 2; y < height - 2; y++) for (let x = 2; x < width - 2; x++) {
    const i = y * width + x;
    if (!mask[i]) continue;
    if (lum[i] > 0.07) interior.push(i);
    for (const channel of channels) {
      const dx = (channel[i - width + 1] + 2 * channel[i + 1] + channel[i + width + 1]
        - channel[i - width - 1] - 2 * channel[i - 1] - channel[i + width - 1]) / 4;
      const dy = (channel[i + width - 1] + 2 * channel[i + width] + channel[i + width + 1]
        - channel[i - width - 1] - 2 * channel[i - width] - channel[i - width + 1]) / 4;
      const m = Math.hypot(dx, dy);
      if (m > magnitude[i]) { gx[i] = dx; gy[i] = dy; magnitude[i] = m; }
    }
  }
  const pools = { inner: { edges: [], weights: [], totalWeight: 0 }, outer: { edges: [], weights: [], totalWeight: 0 } };
  for (let y = 4; y < height - 4; y++) for (let x = 4; x < width - 4; x++) {
    const i = y * width + x, k = i * 4, m = magnitude[i];
    if (!mask[i]) continue;
    const petal = pixels[k] > 110 && pixels[k] > pixels[k + 1] * 1.02
      && pixels[k + 1] > 55 && pixels[k + 2] > pixels[k + 1] * 0.86;
    const leaf = pixels[k + 1] > pixels[k] * 1.12 && pixels[k + 1] > 65;
    const outer = !mask[i - 3] || !mask[i + 3] || !mask[i - 3 * width] || !mask[i + 3 * width];
    if ((!petal && !(outer && leaf)) || m < (outer ? 0.12 : 0.065)) continue;
    // Thin the band along its normal, retaining connected overlap contours.
    const dx = Math.round(gx[i] / m), dy = Math.round(gy[i] / m);
    if (m < magnitude[i + dy * width + dx] || m < magnitude[i - dy * width - dx]) continue;
    // Small dark freckles have little coherent gradient along their tangent.
    const tx = -dy * 2, ty = dx * 2;
    const before = i - ty * width - tx, after = i + ty * width + tx;
    const coherence = Math.abs(gx[before] * gx[after] + gy[before] * gy[after])
      / Math.max(0.0001, magnitude[before] * magnitude[after]);
    if (!outer && coherence < 0.72) continue;
    const pool = outer ? pools.outer : pools.inner;
    pool.edges.push(i);
    pool.totalWeight += Math.pow(m, 0.8) * (petal ? 1 : 0.18);
    pool.weights.push(pool.totalWeight);
    edgeClass[i] = outer ? 1 : 2;
  }
  return { width, height, pixels, lum, mask, gx, gy, magnitude, interior, pools, edgeClass };
}

function weightedEdge(pool, rng) {
  const target = rng() * pool.totalWeight;
  let lo = 0, hi = pool.weights.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (pool.weights[mid] < target) lo = mid + 1; else hi = mid;
  }
  return pool.edges[lo];
}

function makeStrands(data, count, rng) {
  const groups = Array.from({ length: 8 }, () => []);
  const tint = Array.from({ length: 8 }, () => [0, 0, 0, 0]);
  const { width, height, lum, mask, gx, gy, pixels, pools } = data;
  const at = (x, y) => Math.max(0, Math.min(height - 1, Math.round(y))) * width
    + Math.max(0, Math.min(width - 1, Math.round(x)));
  const tileCols = Math.ceil(width / 8), density = new Uint16Array(tileCols * Math.ceil(height / 8));
  const silhouetteCap = Math.max(6, Math.round(count / 12000 * 16));
  let outerCount = 0;
  for (let id = 0; id < count; id++) {
    // At least two thirds of the budget belongs to overlapping petal edges.
    let pool = id % 3 === 0 && pools.outer.edges.length ? pools.outer : pools.inner;
    if (!pool.edges.length) pool = pools.outer;
    if (!pool.edges.length) break;
    let i = weightedEdge(pool, rng);
    if (pool === pools.outer) {
      let tile;
      for (let attempt = 0; attempt < 24; attempt++) {
        tile = Math.floor(i % width / 8) + Math.floor(i / width / 8) * tileCols;
        if (density[tile] < silhouetteCap) break;
        i = weightedEdge(pool, rng);
      }
      tile = Math.floor(i % width / 8) + Math.floor(i / width / 8) * tileCols;
      if (density[tile] >= silhouetteCap && pools.inner.edges.length) i = weightedEdge(pools.inner, rng);
      else { density[tile]++; outerCount++; }
    }
    const x = i % width, y = Math.floor(i / width);
    let theta = Math.atan2(-gy[i], -gx[i]);
    const nx = Math.cos(theta), ny = Math.sin(theta);
    const ahead = at(x + nx * 4, y + ny * 4), behind = at(x - nx * 4, y - ny * 4);
    if ((!mask[behind] && mask[ahead]) || (mask[ahead] === mask[behind] && lum[ahead] > lum[behind])) theta += Math.PI;
    theta += rng.range(-25, 25) * Math.PI / 180;
    const length = rng.range(10, 30), vx = Math.cos(theta) * length, vy = Math.sin(theta) * length;
    const bend = rng.range(-0.32, 0.32);
    // Sample just inside the boundary too, so white rims inherit the petal pink.
    let colorAt = i, saturation = -1;
    for (const sample of [i, ahead, behind]) {
      const k = sample * 4, sat = pixels[k] - pixels[k + 1];
      if (mask[sample] && pixels[k + 2] > pixels[k + 1] * 0.8 && sat > saturation) {
        colorAt = sample; saturation = sat;
      }
    }
    const k = colorAt * 4, r = pixels[k], g = pixels[k + 1], b = pixels[k + 2];
    const colorBucket = g > r ? 3 : g < r * 0.55 ? 0 : g < r * 0.84 ? 1 : 2;
    const bucket = colorBucket * 2 + rng.int(0, 1);
    tint[bucket][0] += r; tint[bucket][1] += g; tint[bucket][2] += b; tint[bucket][3]++;
    groups[bucket].push(x + rng.range(-0.65, 0.65), y + rng.range(-0.65, 0.65), vx, vy,
      vx * 0.48 - vy * bend, vy * 0.48 + vx * bend, id * 0.173);
  }
  const colors = tint.map(([r, g, b, n]) => [r, g, b].map(v => Math.round(255 * 0.68 + v / Math.max(1, n) * 0.32)).join(','));
  return { groups: groups.map(group => new Float32Array(group)), colors, outerCount };
}

function bakeInterior(data, count, rng) {
  const { width, height, pixels, gx, gy, interior } = data;
  const layer = createLayer(width, height, 2);
  const rgb = new Uint8Array(interior.length * 3);
  for (let j = 0; j < interior.length; j++) {
    const k = interior[j] * 4;
    rgb.set(pixels.subarray(k, k + 3), j * 3);
  }
  const palette = new Quantizer(56).build(rgb);
  const paths = Array.from({ length: palette.size }, () => new Path2D());
  for (let j = 0; j < count && interior.length; j++) {
    const i = interior[rng.int(0, interior.length - 1)], k = i * 4;
    const x = i % width, y = Math.floor(i / width);
    const theta = Math.atan2(gy[i], gx[i]) + Math.PI / 2 + rng.range(-0.18, 0.18);
    const length = rng.range(6, 14), dx = Math.cos(theta) * length, dy = Math.sin(theta) * length;
    const light = rng.range(0.9, 1.1);
    const b = palette.index(Math.min(255, pixels[k] * light), Math.min(255, pixels[k + 1] * light), Math.min(255, pixels[k + 2] * light));
    paths[b].moveTo(x - dx * 0.5, y - dy * 0.5);
    paths[b].quadraticCurveTo(x + dy * 0.12, y - dx * 0.12, x + dx * 0.5, y + dy * 0.5);
  }
  layer.ctx.lineWidth = 0.9;
  layer.ctx.globalAlpha = 0.46;
  for (let b = 0; b < paths.length; b++) {
    layer.ctx.strokeStyle = palette.styles[b];
    layer.ctx.stroke(paths[b]);
  }
  // Clip strokes at the silhouette. Interior fibers never paint across the black.
  const alpha = createLayer(width, height, 1);
  const image = alpha.ctx.createImageData(width, height);
  for (let i = 0; i < data.mask.length; i++) image.data[i * 4 + 3] = data.mask[i] * 255;
  alpha.ctx.putImageData(image, 0, 0);
  layer.ctx.globalAlpha = 1;
  layer.ctx.globalCompositeOperation = 'destination-in';
  layer.ctx.drawImage(alpha.canvas, 0, 0, width, height);
  layer.ctx.globalCompositeOperation = 'source-over';
  return layer.canvas;
}

export function createScene(canvas, { seed, isMobile, reducedMotion }) {
  const rng = makeRng(seed).fork('bouquet-fibers');
  const noise = makeNoise(rng.fork('sway').seed);
  let ctx, w = 0, h = 0, p = 0, dpr = 1, photos, data, interior, base, layout;
  let lastStep = -1, strands = [], strandColors = [], outerStrands = 0, streaks = [], stride = 1, slowFrames = 0, lastStaticP = -1, lastTickAt = 0;
  const strandBudget = isMobile ? 6000 : 12000;
  // Hair density follows the on-screen bouquet size (desktop: 12k strands over ~840 px).
  let drawFrac = 1, hairLength = 1, hairAlpha = 1;

  function rebuild() {
    if (!data || !w || !h) return;
    layout = getPhotoLayout(w, h, photos);
    layout.scale = layout.width / data.width;
    const size = clamp01(layout.bouquetWidth / 840);
    const want = Math.max(3000, Math.min(strandBudget, Math.round(12000 * Math.pow(size, 1.1))));
    drawFrac = want / strandBudget;
    hairLength = Math.pow(size, 0.6);
    hairAlpha = 0.72 + 0.28 * size;
    base = createLayer(w, h, dpr);
    const b = base.ctx, { x, y, width, height } = layout;
    b.globalAlpha = 0.35;
    b.drawImage(photos.glow, x, y, width, height);
    b.globalAlpha = 0.85;
    b.globalCompositeOperation = 'screen';
    b.drawImage(photos.photo, x, y, width, height);
    b.globalAlpha = 1;
    b.globalCompositeOperation = 'source-over';
    b.drawImage(interior, x, y, width, height);
    const srng = rng.fork('streaks');
    streaks = Array.from({ length: isMobile ? 64 : 96 }, () => {
      const i = data.interior[srng.int(0, data.interior.length - 1)], k = i * 4;
      return { x: srng.range(-0.5, 1.5), y: Math.floor(i / data.width) / data.height,
        length: srng.range(40, isMobile ? 220 : 500), speed: srng.range(12, 38),
        alpha: srng.range(0.08, 0.16), color: `rgb(${Math.round(170 + data.pixels[k] * 0.33)},${Math.round(170 + data.pixels[k + 1] * 0.33)},${Math.round(180 + data.pixels[k + 2] * 0.29)})` };
    });
    // A few broader threads cross the petals above the fine background lines.
    // Bake tapered ends and soft 3px edges once, without ctx.filter/shadowBlur.
    const arng = rng.fork('accent-streaks');
    const accentCount = isMobile ? 7 : 11;
    for (let j = 0; j < accentCount; j++) {
      const row = 0.30 + j / (accentCount - 1) * 0.46;
      let i = data.interior[0];
      for (let attempt = 0; attempt < 200; attempt++) {
        const candidate = data.interior[arng.int(0, data.interior.length - 1)], k = candidate * 4;
        if (Math.abs(Math.floor(candidate / data.width) / data.height - row) < 0.035
          && data.pixels[k] > data.pixels[k + 1] * 1.15) { i = candidate; break; }
      }
      const k = i * 4;
      const color = `${Math.round(205 + data.pixels[k] * 0.19)},${Math.round(205 + data.pixels[k + 1] * 0.19)},${Math.round(210 + data.pixels[k + 2] * 0.17)}`;
      const sprite = createLayer(512, 3, 1);
      const fade = sprite.ctx.createLinearGradient(0, 0, 512, 0);
      fade.addColorStop(0, `rgba(${color},0)`);
      fade.addColorStop(0.18, `rgba(${color},1)`);
      fade.addColorStop(0.72, `rgba(${color},1)`);
      fade.addColorStop(1, `rgba(${color},0)`);
      sprite.ctx.fillStyle = fade;
      for (let y = 0; y < 3; y++) {
        sprite.ctx.globalAlpha = y === 1 ? 1 : 0.28;
        sprite.ctx.fillRect(0, y, 512, 1);
      }
      streaks.push({ y: row, length: arng.range(isMobile ? 180 : 380, isMobile ? 300 : 650),
        center: arng.range(0.35, 0.65), phase: arng.range(0, Math.PI * 2),
        alpha: arng.range(0.18, 0.22), sprite: sprite.canvas });
    }
    lastStaticP = -1;
  }

  return {
    async init() {
      photos = await preload();
      data = analyze(photos.photo);
      interior = bakeInterior(data, isMobile ? 12000 : 18000, rng.fork('interior'));
      const geometry = makeStrands(data, strandBudget, rng.fork('edges'));
      strands = geometry.groups; strandColors = geometry.colors; outerStrands = geometry.outerCount;
      rebuild();
    },
    resize(W, H, DPR) {
      w = W; h = H; dpr = DPR;
      ctx = setupCanvas(canvas, w, h, dpr);
      rebuild();
    },
    setProgress(v) { p = clamp01(v); },
    tick(t) {
      if (!ctx || !base) return;
      if (reducedMotion && lastStaticP === p) return;
      // Mobile: while p is still, the slow 2 px sway redraws at 30 fps (halves fill cost on phones).
      if (isMobile && lastStaticP === p) {
        const step = Math.floor(t * 30);
        if (step === lastStep) return;
        lastStep = step;
      }
      const started = performance.now();
      const frameMs = lastTickAt ? started - lastTickAt : 0;
      lastTickAt = started;
      const growth = reducedMotion ? 1 : smoothstep(0.15, 0.6, p);
      const time = reducedMotion ? 0 : t;
      const strandScale = growth * hairLength / layout.scale; // screen-px hair length
      ctx.globalCompositeOperation = 'source-over';
      ctx.globalAlpha = 1;
      ctx.fillStyle = '#000';
      ctx.fillRect(0, 0, w, h);
      ctx.globalAlpha = 0.82 + 0.18 * smoothstep(0, 0.25, p);
      ctx.drawImage(base.canvas, 0, 0, w, h);
      ctx.globalAlpha = 1;
      if (growth > 0) {
        ctx.save();
        ctx.translate(layout.x, layout.y);
        ctx.scale(layout.scale, layout.scale);
        ctx.globalCompositeOperation = 'lighter';
        for (let b = 0; b < strands.length; b++) {
          const group = strands[b], path = new Path2D();
          const end = Math.floor(group.length / 7 * drawFrac) * 7;
          for (let i = 0; i < end; i += 7 * stride) {
            const x = group[i], y = group[i + 1];
            const sway = reducedMotion ? 0 : noise.n2(time * 0.6, group[i + 6]) * 2 / layout.scale;
            path.moveTo(x, y);
            path.quadraticCurveTo(x + group[i + 4] * strandScale - sway * 0.25,
              y + group[i + 5] * strandScale + sway * 0.25,
              x + group[i + 2] * strandScale + sway, y + group[i + 3] * strandScale + sway * 0.55);
          }
          const alpha = (b % 2 ? 0.50 : 0.28) * Math.min(1, growth * 3) * hairAlpha;
          ctx.strokeStyle = `rgba(${strandColors[b]},${alpha})`;
          ctx.lineWidth = (b % 2 ? 0.65 : 0.4) / layout.scale;
          ctx.stroke(path);
        }
        ctx.restore();
      }
      const streakAlpha = reducedMotion ? 1 : seg(p, 0.3, 0.7);
      if (streakAlpha > 0) {
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.lineWidth = 0.55;
        for (const streak of streaks) {
          const y = layout.y + streak.y * layout.height;
          ctx.globalAlpha = streak.alpha * streakAlpha;
          if (streak.sprite) {
            // Slow sideways travel stays over the flowers; reduced motion freezes it.
            const drift = Math.sin(time * 0.11 + streak.phase) * layout.width * 0.16;
            const x = layout.x + layout.width * streak.center - streak.length / 2 + drift;
            ctx.drawImage(streak.sprite, x, y - 1.5, streak.length, 3);
            continue;
          }
          const wrap = w + streak.length * 2;
          const x = ((streak.x * w + time * streak.speed) % wrap + wrap) % wrap - streak.length;
          ctx.strokeStyle = streak.color;
          ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x + streak.length, y); ctx.stroke();
        }
        ctx.restore();
      }
      // Protect slow devices without a second RAF or changing the deterministic geometry.
      // (mobile redraws at 30 fps while p is still, so its normal gap between drawn frames is ~33 ms)
      const slowGap = isMobile && lastStaticP === p ? 45 : 22;
      if (performance.now() - started > 22 || (frameMs > slowGap && frameMs < 200)) slowFrames++; else slowFrames = 0;
      if (slowFrames >= 60 && stride < 4) { stride *= 2; slowFrames = 0; }
      lastStaticP = p;
    },
    getLayout: () => layout,
    getState: () => ({ ready: !!base, strands: Math.ceil(strandBudget * drawFrac / stride), stride, silhouetteStrands: Math.ceil(outerStrands / stride), progress: p }),
    start() { lastStaticP = -1; slowFrames = 0; lastTickAt = 0; },
    stop() { slowFrames = 0; lastTickAt = 0; },
    destroy() { base = interior = data = photos = null; strands = []; streaks = []; ctx = null; },
  };
}
