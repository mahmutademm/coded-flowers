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
    .then(([photo, glow]) => ({ photo, glow }));
  return photosPromise;
}

export function getPhotoLayout(w, h, isMobile, sourceWidth, sourceHeight) {
  const aspect = sourceWidth / sourceHeight;
  // The source includes black padding: 95% image height puts the visible
  // desktop bouquet at about 83% of the viewport. Keep the mobile camera.
  const width = Math.min(w * (isMobile ? 1.38 : 0.84), h * (isMobile ? 0.70 : 0.95) * aspect);
  const height = width / aspect;
  return { x: (w - width) / 2, y: (h - height) * (isMobile ? 0.43 : 0.42), width, height,
    scale: width / sourceWidth };
}

function analyze(photo) {
  const width = ANALYSIS_WIDTH;
  const height = Math.round(width * photo.naturalHeight / photo.naturalWidth);
  const layer = createLayer(width, height, 1, { willReadFrequently: true });
  layer.ctx.drawImage(photo, 0, 0, width, height);
  const pixels = layer.ctx.getImageData(0, 0, width, height).data;
  const count = width * height;
  const lum = new Float32Array(count), blur = new Float32Array(count), mask = new Uint8Array(count);
  const gx = new Float32Array(count), gy = new Float32Array(count), magnitude = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    const k = i * 4;
    lum[i] = (0.2126 * pixels[k] + 0.7152 * pixels[k + 1] + 0.0722 * pixels[k + 2]) / 255;
    mask[i] = Math.max(pixels[k], pixels[k + 1], pixels[k + 2]) > 24 ? 1 : 0;
  }
  // Separable-equivalent 1px Gaussian; no browser filter support needed.
  for (let y = 1; y < height - 1; y++) for (let x = 1; x < width - 1; x++) {
    const i = y * width + x;
    blur[i] = (lum[i - width - 1] + 2 * lum[i - width] + lum[i - width + 1]
      + 2 * lum[i - 1] + 4 * lum[i] + 2 * lum[i + 1]
      + lum[i + width - 1] + 2 * lum[i + width] + lum[i + width + 1]) / 16;
  }
  const interior = [], edges = [], weights = [];
  let totalWeight = 0;
  for (let y = 2; y < height - 2; y++) for (let x = 2; x < width - 2; x++) {
    const i = y * width + x, k = i * 4;
    if (!mask[i]) continue;
    gx[i] = (blur[i - width + 1] + 2 * blur[i + 1] + blur[i + width + 1]
      - blur[i - width - 1] - 2 * blur[i - 1] - blur[i + width - 1]) / 4;
    gy[i] = (blur[i + width - 1] + 2 * blur[i + width] + blur[i + width + 1]
      - blur[i - width - 1] - 2 * blur[i - width] - blur[i - width + 1]) / 4;
    const m = magnitude[i] = Math.hypot(gx[i], gy[i]);
    if (lum[i] > 0.07) interior.push(i);
    // Bright petal rims, including overlapping petals. Reject the dark freckles so
    // hairs describe the petals rather than turning every spot into a white burr.
    const petal = pixels[k] > 145 && pixels[k] > pixels[k + 1] * 1.02
      && pixels[k + 1] > 115 && pixels[k + 2] > pixels[k + 1] * 0.9;
    const leafRim = pixels[k + 1] > 60 && pixels[k + 1] > pixels[k] * 1.12 && m > 0.17;
    const awayX = Math.max(0, Math.min(width - 1, Math.round(x - gx[i] / (m || 1) * 6)));
    const awayY = Math.max(0, Math.min(height - 1, Math.round(y - gy[i] / (m || 1) * 6)));
    const away = awayY * width + awayX;
    // A pink-to-white color band inside a petal is not its boundary. Require
    // a real silhouette or a darker overlapping surface beyond the bright rim.
    const rim = !mask[away] || pixels[away * 4] < pixels[k] - 65;
    if (m > 0.105 && rim && (petal || leafRim)) {
      edges.push(i);
      totalWeight += Math.pow(m, 1.35) * (petal ? 1 : 0.18);
      weights.push(totalWeight);
    }
  }
  return { width, height, pixels, lum, mask, gx, gy, magnitude, interior, edges, weights, totalWeight };
}

function weightedEdge(data, rng) {
  const target = rng() * data.totalWeight;
  let lo = 0, hi = data.weights.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (data.weights[mid] < target) lo = mid + 1; else hi = mid;
  }
  return data.edges[lo];
}

function makeStrands(data, count, rng) {
  const groups = Array.from({ length: 8 }, () => []);
  const { width, height, lum, mask, gx, gy, pixels } = data;
  const at = (x, y) => Math.max(0, Math.min(height - 1, Math.round(y))) * width
    + Math.max(0, Math.min(width - 1, Math.round(x)));
  if (!data.edges.length) return groups;
  for (let id = 0; id < count; id++) {
    const i = weightedEdge(data, rng), x = i % width, y = Math.floor(i / width);
    // Sobel points toward light: start by turning it toward the darker side.
    let theta = Math.atan2(-gy[i], -gx[i]);
    const nx = Math.cos(theta), ny = Math.sin(theta);
    const ahead = at(x + nx * 3, y + ny * 3), behind = at(x - nx * 3, y - ny * 3);
    if ((!mask[behind] && mask[ahead]) || (mask[ahead] === mask[behind] && lum[ahead] > lum[behind])) theta += Math.PI;
    theta += rng.range(-25, 25) * Math.PI / 180;
    const length = 5 + Math.pow(rng(), 1.8) * 17, vx = Math.cos(theta) * length, vy = Math.sin(theta) * length;
    const bend = rng.range(-0.28, 0.28);
    const green = pixels[i * 4 + 1] > pixels[i * 4] ? 1 : 0;
    const bucket = rng.int(0, 3) * 2 + green;
    // Packed per strand: root, tip vector, control vector, stable noise id.
    groups[bucket].push(x + rng.range(-0.7, 0.7), y + rng.range(-0.7, 0.7), vx, vy,
      vx * 0.48 - vy * bend, vy * 0.48 + vx * bend, id * 0.173);
  }
  return groups.map((group) => new Float32Array(group));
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
  let strands = [], streaks = [], stride = 1, slowFrames = 0, lastStaticP = -1, lastTickAt = 0;
  const strandBudget = isMobile ? 5000 : 12000;

  function rebuild() {
    if (!data || !w || !h) return;
    layout = getPhotoLayout(w, h, isMobile, data.width, data.height);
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
        alpha: srng.range(0.04, 0.105), color: `rgb(${Math.round(170 + data.pixels[k] * 0.33)},${Math.round(170 + data.pixels[k + 1] * 0.33)},${Math.round(180 + data.pixels[k + 2] * 0.29)})` };
    });
    // A few broader threads cross the petals above the fine background lines.
    // Bake tapered ends and soft 3px edges once, without ctx.filter/shadowBlur.
    const arng = rng.fork('accent-streaks');
    const accentCount = isMobile ? 3 : 5;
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
        alpha: arng.range(0.14, 0.18), sprite: sprite.canvas });
    }
    lastStaticP = -1;
  }

  return {
    async init() {
      photos = await preload();
      data = analyze(photos.photo);
      interior = bakeInterior(data, isMobile ? 12000 : 18000, rng.fork('interior'));
      strands = makeStrands(data, strandBudget, rng.fork('edges'));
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
      const started = performance.now();
      const frameMs = lastTickAt ? started - lastTickAt : 0;
      lastTickAt = started;
      const growth = reducedMotion ? 1 : smoothstep(0.15, 0.6, p);
      const time = reducedMotion ? 0 : t;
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
          for (let i = 0; i < group.length; i += 7 * stride) {
            const x = group[i], y = group[i + 1];
            const sway = reducedMotion ? 0 : noise.n2(time * 0.6, group[i + 6]) * 2;
            path.moveTo(x, y);
            path.quadraticCurveTo(x + group[i + 4] * growth - sway * 0.25,
              y + group[i + 5] * growth + sway * 0.25,
              x + group[i + 2] * growth + sway, y + group[i + 3] * growth + sway * 0.55);
          }
          const alpha = (0.26 + (b >> 1) * 0.125) * Math.min(1, growth * 3);
          // 85% white, 15% local-petal tint, grouped with the alpha buckets.
          ctx.strokeStyle = b % 2 ? `rgba(238,248,219,${alpha})` : `rgba(255,227,241,${alpha})`;
          ctx.lineWidth = (0.5 + (b >> 1) * 0.12) / Math.max(0.85, layout.scale);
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
      if (performance.now() - started > 22 || (frameMs > 22 && frameMs < 200)) slowFrames++; else slowFrames = 0;
      if (slowFrames >= 60 && stride < 4) { stride *= 2; slowFrames = 0; }
      lastStaticP = p;
    },
    getLayout: () => layout,
    getState: () => ({ ready: !!base, strands: Math.ceil(strandBudget / stride), stride, progress: p }),
    start() { lastStaticP = -1; slowFrames = 0; lastTickAt = 0; },
    stop() { slowFrames = 0; lastTickAt = 0; },
    destroy() { base = interior = data = photos = null; strands = []; streaks = []; ctx = null; },
  };
}
