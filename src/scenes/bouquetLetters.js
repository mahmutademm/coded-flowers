// Bouquet I — a bouquet painted entirely with seeded, individually shaded characters.
import {
  Affine, lilyFlower, petalUV, leafBladePoints, fitBBox, buildOwnerMap,
  makePoly, inPoly, unionBBox, quadPoint,
} from '../core/geometry.js';
import {
  GlyphGrid, GlyphBatch, CellParticles, RAMP, RAMP_INDEX,
  ensureFonts, setupCanvas, createLayer,
} from '../core/glyphGrid.js';
import { makeRng, makeNoise } from '../core/noise.js';
import { mixRgb, shiftLightness } from '../core/color.js';
import { clamp01, smoothstep } from '../core/ease.js';
import { createStarfield } from '../core/starfield.js';

const COLORS = {
  crimson: [255, 24, 65], pink: [255, 43, 170], peach: [255, 144, 113],
  cream: [255, 251, 232], gold: [255, 216, 33],
};

// Thin polygons keep stems and stamens in the same painter's owner map as the petals.
function ribbon(points, radius) {
  const left = [], right = [];
  for (let k = 0; k < points.length; k += 2) {
    const a = Math.max(0, k - 2), b = Math.min(points.length - 2, k + 2);
    const dx = points[b] - points[a], dy = points[b + 1] - points[a + 1];
    const length = Math.hypot(dx, dy) || 1;
    left.push(points[k] - dy / length * radius, points[k + 1] + dx / length * radius);
    right.unshift(points[k + 1] - dx / length * radius);
    right.unshift(points[k] + dy / length * radius);
  }
  return makePoly([...left, ...right]);
}

export function createScene(canvas, { seed, isMobile, reducedMotion }) {
  const rng = makeRng(seed).fork('letters');
  const noise = makeNoise(rng.fork('surface').seed);
  const stars = createStarfield({ seed: rng.fork('sky').seed, count: 120, maxAlpha: 0.34 });
  const grid = new GlyphGrid({ maxColors: 64, weight: 700, lineHeight: 1 });
  const batch = new GlyphBatch();
  let ctx, w = 0, h = 0, p = 0, shapes = [], flowers = [], owners;
  let particles, particleStyles, liveLayer, liveCodes, liveKeys, lit = [], dirty;
  let jitter, sparkle, nextSway = -1, frame = 0, wasHolding = false;
  const uv = { t: 0, d: 0, side: 0 }, local = [0, 0];

  function makeBouquet() {
    const portrait = w / h < 0.75;
    // Back row, middle row, then the foreground flowers. Portrait has its own spacing.
    const layout = portrait ? [
      [-92, -180, 68, 'cream'], [0, -250, 58, 'peach'], [92, -180, 67, 'gold'],
      [0, -105, 85, 'crimson'], [-122, -40, 72, 'gold'], [120, -25, 77, 'pink'],
      [-62, 65, 85, 'pink'], [80, 100, 93, 'cream'], [-25, 180, 80, 'peach'],
    ] : [
      [-145, -220, 90, 'cream'], [0, -250, 90, 'peach'], [145, -215, 90, 'gold'],
      [0, -65, 126, 'crimson'], [-165, -50, 117, 'gold'], [170, -45, 115, 'pink'],
      [-105, 130, 132, 'pink'], [110, 135, 139, 'cream'], [0, 300, 120, 'peach'],
    ];
    const geometryRng = rng.fork(portrait ? 'portrait' : 'wide');
    const raw = [];
    flowers = layout.map(([cx, cy, L, color], id) => {
      const r = geometryRng.fork(`lily-${id}`);
      const flower = lilyFlower({
        cx, cy, L, W: L * r.range(0.23, 0.26), curl: r.range(0.035, 0.075),
        back: r.range(0.025, 0.065), tilt: id === 0 || id === 5 ? r.range(0.7, 0.82) : r.range(0.06, 0.28),
        facing: r.range(-0.16, 0.16), rotation: r.range(-0.38, 0.38),
        outerScale: { L: 1.04, W: 0.83 }, stamenLen: 0.24,
      }, r);
      return { ...flower, color: COLORS[color], throat: mixRgb([255, 255, 238], COLORS[color], 0.09),
        L, id, dx: 0, dy: 0 };
    });
    const baseY = portrait ? 360 : 490;
    flowers.forEach((f, id) => {
      const points = [], baseX = (id - 4) * 1.6;
      for (let k = 0; k <= 40; k++) {
        quadPoint([baseX, baseY], [f.center[0] * 0.2, baseY - 120], f.center, k / 40, local);
        points.push(...local);
      }
      raw.push({ poly: ribbon(points, portrait ? 1.9 : 2.7), type: 'stem' });
    });
    const leafRng = geometryRng.fork('leaves');
    for (let k = 0; k < 22; k++) {
      const side = k % 2 ? 1 : -1;
      const L = leafRng.range(portrait ? 95 : 125, portrait ? 195 : 225);
      const m = new Affine().translate(leafRng.range(-12, 12), baseY - leafRng.range(0, 75))
        .rotate(side * leafRng.range(0.18, 0.88));
      const params = { L, W: L * leafRng.range(0.055, 0.09), bend: -side * leafRng.range(0.07, 0.22) };
      raw.push({ poly: makePoly(m.applyFlat(leafBladePoints(params))), type: 'leaf', inv: m.invert(), params });
    }
    // Side blooms sit behind the complete red star; large pink/cream faces lead the dome.
    [0, 1, 2, 4, 5, 3, 6, 7, 8].map((id) => flowers[id]).forEach((flower) => {
      for (const petal of flower.petals) raw.push({
        poly: petal.poly, type: 'petal', inv: petal.inv, params: petal.params,
        inner: petal.kind === 'inner', flower,
      });
      // All six petals meet in a visible pale throat instead of six zero-width tips.
      const throat = [];
      for (let k = 0; k < 24; k++) {
        const angle = k * Math.PI / 12;
        throat.push(flower.center[0] + Math.cos(angle) * flower.L * 0.105,
          flower.center[1] + Math.sin(angle) * flower.L * 0.095);
      }
      raw.push({ poly: makePoly(throat), type: 'throat', flower });
      for (const stamen of flower.stamens) {
        raw.push({ poly: ribbon(stamen.pts, portrait ? 0.85 : 1.3), type: 'filament', flower });
        const points = [], [x, y] = stamen.anther;
        for (let k = 0; k < 16; k++) {
          const angle = k * Math.PI / 8;
          points.push(x + Math.cos(angle) * (portrait ? 2.8 : 4), y + Math.sin(angle) * (portrait ? 1.9 : 2.6));
        }
        raw.push({ poly: makePoly(points), type: 'anther', flower });
      }
    });
    const fit = fitBBox(unionBBox(raw.map((s) => s.poly.bbox)), w, h, portrait ? 0.86 : 0.85,
      { offsetY: -7 });
    shapes = raw.map((s) => {
      const poly = makePoly(fit.affine.applyFlat(s.poly.pts));
      const shape = { ...s, poly, baseBox: poly.bbox, bbox: { ...poly.bbox } };
      shape.inv = s.inv ? s.inv.clone().multiply(fit.affine.invert()) : null;
      shape.contains = (x, y) => inPoly(x - (s.flower?.dx || 0), y - (s.flower?.dy || 0), poly);
      return shape;
    });
    flowers.forEach((f) => {
      f.screenBox = unionBBox(shapes.filter((s) => s.flower === f).map((s) => s.bbox));
    });
  }

  function petalBehind(owner, x, y) {
    for (let k = owner - 1; k >= 0; k--) {
      const shape = shapes[k], box = shape.bbox;
      if (shape.type === 'petal' && x >= box.x0 && x <= box.x1 && y >= box.y0 && y <= box.y1 && shape.contains(x, y)) return true;
    }
    return false;
  }

  // Identical shader for the settled bake and the moving flower regions.
  function shade(i, owner, writeGrid) {
    if (!writeGrid) liveCodes[i] = 0;
    if (owner < 0) return;
    const shape = shapes[owner], c = i % grid.cols, r = (i - c) / grid.cols;
    const x = grid.cellCenterX(c) - (shape.flower?.dx || 0);
    const y = grid.cellCenterY(r) - (shape.flower?.dy || 0);
    let color, glyph;
    if (shape.type === 'petal') {
      shape.inv.apply(x, y, local);
      const coords = petalUV(local[0], local[1], shape.params, uv);
      if (!coords) return;
      const { t, d } = coords;
      color = mixRgb(shape.flower.throat, shape.flower.color, smoothstep(0.06, 0.43, t));
      const brightness = 0.55 + 0.45 * (1 - d * d);
      const edge = smoothstep(0.85, 1, d);
      const depth = shape.inner ? 1 : 0.93;
      // Preserve the hue's light on black; density carries most of the surface shading.
      color = color.map((v) => v * (0.9 + 0.1 * (1 - d * d)) * (1 - edge * 0.4) * depth);
      // Middle-to-dense ramp: a bright rib, folded sides, and lighter, recurved tips.
      const density = 0.5 + 0.36 * (brightness - 0.55) / 0.45
        + 0.1 * Math.sin(Math.PI * t) - 0.08 * t + (jitter[i] - 0.5) * 0.07;
      glyph = grid.glyph(density);
      if (d < 0.08) glyph = '|!i'[Math.floor(jitter[i] * 3)];
      if (t >= 0.19 && t <= 0.5 && noise.n01(local[0] * 0.31 + shape.flower.id * 9, local[1] * 0.36) > 0.84) {
        color = [149, 22, 68]; glyph = jitter[i] > 0.6 ? '•' : '.';
      }
      color = shiftLightness(color, (jitter[i] - 0.5) * 0.16);
      // Hide the owner beneath this fringe rather than drawing its color through the edge.
      // Pixel-space width keeps the overlap outline at least one cell at either resolution.
      const halfWidth = shape.params.W * Math.sin(Math.PI * Math.pow(t, 0.8)) * (1 - 0.15 * t);
      const edgePixels = (1 - d) * halfWidth / Math.hypot(shape.inv.a, shape.inv.c);
      if (t > 0.14 && (d > 0.88 || edgePixels < grid.cw) && petalBehind(owner,
        grid.cellCenterX(c), grid.cellCenterY(r))) {
        glyph = ' '; color = [0, 0, 0];
      }
    } else if (shape.type === 'leaf') {
      shape.inv.apply(x, y, local);
      const t = clamp01(-local[1] / shape.params.L);
      const halfWidth = shape.params.W * Math.pow(Math.sin(Math.PI * Math.pow(t, 0.85)), 0.9) * (1 - 0.25 * t);
      const rib = Math.abs(local[0] - shape.params.bend * shape.params.L * t * t) / Math.max(0.01, halfWidth);
      color = mixRgb([24, 92, 38], [139, 210, 76], clamp01(0.12 + 0.82 * (1 - rib * rib)));
      color = color.map((v) => v * (0.85 + jitter[i] * 0.15));
      glyph = rib < 0.1 ? '|' : grid.glyph(0.65 + 0.22 * (1 - rib) + jitter[i] * 0.1);
    } else if (shape.type === 'stem') {
      color = mixRgb([47, 125, 50], [139, 195, 74], jitter[i] * 0.6);
      glyph = '|/!i'[Math.floor(jitter[i] * 4)];
    } else if (shape.type === 'throat') {
      color = shape.flower.throat; glyph = grid.glyph(0.92 + jitter[i] * 0.08);
    } else if (shape.type === 'filament') {
      color = [248, 214, 128]; glyph = "'|/\\"[Math.floor(jitter[i] * 4)];
    } else {
      color = jitter[i] > 0.45 ? [179, 101, 34] : [232, 175, 63];
      glyph = jitter[i] > 0.6 ? '*' : 'o';
    }
    if (writeGrid) grid.set(i, glyph, ...color);
    else { liveCodes[i] = glyph.charCodeAt(0); liveKeys[i] = grid.bucketOf(...color); }
  }

  function rebuild(dpr) {
    const mobile = isMobile || w <= 760;
    grid.configure(w, h, dpr, mobile ? 5.5 : 7.5);
    const cellRng = rng.fork('cell-light');
    jitter = Float32Array.from({ length: grid.n }, () => cellRng());
    sparkle = Float32Array.from({ length: grid.n }, () => cellRng());
    makeBouquet(); owners = buildOwnerMap(grid, shapes);
    for (let i = 0; i < grid.n; i++) shade(i, owners[i], true);
    grid.bake();
    liveCodes = grid.code.slice(); liveKeys = grid.bucket.slice();
    dirty = new Uint8Array(grid.n);
    lit = Array.from({ length: grid.n }, (_, i) => i).filter((i) => grid.isLit(i));
    liveLayer = createLayer(w, h, dpr); grid.drawBase(liveLayer.ctx);
    particles = new CellParticles(lit.length, 0.45);
    const scatter = rng.fork('scatter'), centerX = w / 2, centerY = h * 0.46;
    let maxDistance = 1;
    for (const i of lit) maxDistance = Math.max(maxDistance,
      Math.hypot(grid.cellCenterX(i % grid.cols) - centerX, grid.textY(Math.floor(i / grid.cols)) - centerY));
    lit.forEach((i, j) => {
      const c = i % grid.cols, r = Math.floor(i / grid.cols);
      particles.tx[j] = grid.textX(c); particles.ty[j] = grid.textY(r);
      particles.sx[j] = scatter.range(-w * 0.15, w * 1.15);
      particles.sy[j] = scatter.range(-h * 0.15, h * 1.15);
      particles.delay[j] = Math.hypot(grid.cellCenterX(c) - centerX, grid.textY(r) - centerY) / maxDistance * 0.35;
      particles.code[j] = grid.code[i]; particles.key[j] = grid.bucket[i];
    });
    // Opacity is bucketed too: no per-character fillStyle changes during assembly.
    particleStyles = Array.from({ length: 12 }, (_, level) => grid.styles.map((style) =>
      style.replace('rgb(', 'rgba(').replace(')', `,${((level + 1) / 12).toFixed(3)})`))).flat();
    frame = 0; nextSway = -1; wasHolding = false;
  }

  function sway(t) {
    dirty.fill(0);
    const regions = [];
    for (const f of flowers) {
      f.dx = noise.n2(t * 0.2, f.id * 7.7) * 3;
      f.dy = noise.n2(t * 0.2 + 47, f.id * 7.7) * 1.6;
      const b = f.screenBox;
      regions.push({ c0: grid.colAt(b.x0 - 5), c1: grid.colAt(b.x1 + 5),
        r0: grid.rowAt(b.y0 - 4), r1: grid.rowAt(b.y1 + 4) });
    }
    for (const s of shapes) if (s.flower) {
      const { dx, dy } = s.flower, b = s.baseBox;
      s.bbox = { x0: b.x0 + dx, y0: b.y0 + dy, x1: b.x1 + dx, y1: b.y1 + dy };
    }
    const layerCtx = liveLayer.ctx;
    for (const region of regions) {
      buildOwnerMap(grid, shapes, owners, region);
      for (let r = region.r0; r <= region.r1; r++) dirty.fill(1, r * grid.cols + region.c0, r * grid.cols + region.c1 + 1);
      layerCtx.clearRect(grid.cellX(region.c0), grid.cellY(region.r0),
        (region.c1 - region.c0 + 1) * grid.cw, (region.r1 - region.r0 + 1) * grid.ch);
    }
    grid.applyFont(layerCtx);
    for (let i = 0; i < grid.n; i++) if (dirty[i]) {
      shade(i, owners[i], false);
      if (liveCodes[i]) batch.add(liveKeys[i], liveCodes[i], grid.textX(i % grid.cols), grid.textY(Math.floor(i / grid.cols)));
    }
    batch.flush(layerCtx, grid.styles);
  }

  function assemble() {
    grid.applyFont(ctx);
    // Map the complete delay + travel interval [0,.8] onto the scene's first 55%.
    const q = p / 0.55 * 0.8;
    for (let i = 0; i < particles.count; i++) {
      const k = particles.progressOf(i, q);
      // Only 1/19 of untouched particles are visible behind the opening title.
      if (k === 0 && i % 19 !== 0) continue;
      const alpha = k === 0 ? 0.085 : Math.max(0.09, smoothstep(0, 0.7, k));
      const level = Math.min(11, Math.floor(alpha * 12));
      batch.add(level * grid.styles.length + particles.key[i], particles.code[i],
        particles.sx[i] + (particles.tx[i] - particles.sx[i]) * k,
        particles.sy[i] + (particles.ty[i] - particles.sy[i]) * k);
    }
    batch.flush(ctx, particleStyles);
  }

  function shimmer() {
    grid.applyFont(ctx); ctx.fillStyle = '#000';
    // Seeded phases select about 3% of cells per frame, without accumulating changes.
    for (const i of lit) {
      if ((sparkle[i] + frame * 0.61803398875) % 1 >= 0.03 || !liveCodes[i]) continue;
      const index = RAMP_INDEX.get(String.fromCharCode(liveCodes[i]));
      if (index === undefined) continue;
      const step = Math.floor((sparkle[i] * 137 + frame * 0.381966) % 1 * 7) - 3;
      const c = i % grid.cols, r = Math.floor(i / grid.cols);
      ctx.fillRect(grid.cellX(c), grid.cellY(r), grid.cw, grid.ch);
      batch.add(liveKeys[i], RAMP[Math.max(0, Math.min(RAMP.length - 1, index + step))], grid.textX(c), grid.textY(r));
    }
    batch.flush(ctx, grid.styles);
  }

  return {
    init: ensureFonts,
    resize(W, H, dpr) { w = W; h = H; ctx = setupCanvas(canvas, w, h, dpr); rebuild(dpr); },
    setProgress(value) { p = clamp01(value); },
    tick(t) {
      if (!ctx || !particles) return;
      ctx.globalAlpha = 1; ctx.fillStyle = '#000'; ctx.fillRect(0, 0, w, h);
      stars.draw(ctx, w, h, reducedMotion ? 0 : t);
      if (reducedMotion) grid.drawBase(ctx);
      else if (p < 0.55) { assemble(); wasHolding = false; }
      else {
        if (!wasHolding || t >= nextSway) { sway(t); nextSway = t + 1 / 15; wasHolding = true; }
        ctx.drawImage(liveLayer.canvas, 0, 0, w, h); shimmer(); frame++;
      }
    },
    start() { nextSway = -1; }, stop() {},
    destroy() {
      grid.base = null; liveLayer = null; particles = null;
      shapes = []; flowers = []; lit = []; ctx = null;
    },
  };
}
