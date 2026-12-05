// Finale — dissolve and the line  (W1 owns this file; spec §5.5)
//
// While the finale layer fades in (p 0 → 0.1) it mirrors Bouquet III's live canvas (one drawImage per frame),
// so the crossfade is pixel-identical. Then:
//   1. At p = ERODE_FROM (layer opaque; main.js hides Bouquet III and its canvas keeps its last frame), copy
//      that frame into an offscreen layer and sample it ONCE at grid resolution (one getImageData on a small
//      canvas) into lit cells.
//   2. Dissolve, driven by scroll: erosion = max so far of seg(p, ERODE_FROM, ERODE_TO). Each cell has a
//      threshold (noise + grain, outer cells first); once erosion passes it, the cell is cut out of the
//      snapshot and becomes a falling petal glyph (time-based): gravity 20–40 px/s², sway sin(t+phase)·12 px,
//      glyph swaps as it turns, fades over 3–5 s. Stopping the scroll pauses the break-up; nothing jumps.
//   3. The line (DOM #finale-line) scramble-resolves letter by letter; the real letters hold the layout
//      the whole time (transparent until they lock) and the cycling glyph is drawn over them via ::after,
//      so textContent always equals the sentence and nothing reflows.
//   4. Music swells (0.7 -> 1.0 over 4 s). Resolve + 2 s: a ♡ made of characters and "replay ↺".
// Leaving the finale (layer hidden -> stop()) re-arms everything, so scrolling up and down replays cleanly.
// Reduced motion: no dissolve or scramble; the snapshot fades out and the line fades in.
//
// Time is the tick() clock (t seconds), so ?freeze renders are deterministic.
import { setupCanvas, createLayer, RAMP, MONO, GlyphBatch, defaultFontSize } from '../core/glyphGrid.js';
import { createStarfield } from '../core/starfield.js';
import { makeRng, makeNoise } from '../core/noise.js';
import { clamp01, seg, TAU } from '../core/ease.js';
import { Quantizer } from '../core/color.js';
import * as audio from '../audio.js';

export const LINE = 'None of these flowers come close to your beauty.';
const EM_WORD = 'your';

// scroll mapping (finale p)
const ERODE_FROM = 0.1; // = the layer's fade-in end: nothing breaks before Bouquet III is fully covered
const ERODE_TO = 0.38;
// erosion at which the line starts (time-based from there): after most cells have left, and in reduced
// motion after the snapshot has faded out (rm snapAlpha reaches 0 at erosion 0.7)
const LINE_ERO = 0.8;
const LINE_AT = 0.2; // seconds after that
const LINE_SPREAD = 1.9; // left-to-right stagger of the letter starts (+ 0.3–0.7 s each, ≈ 2.5 s total)
const AFTER_DELAY = 2; // heart + replay after the line resolves
const ALPHA_LEVELS = 8;
const SCRAMBLE = '!<>-_\\/[]{}=+*^?#%&@$~:;0123456789';
const STICK = '|/-\\'; // edge-on petal, by rotation angle
const FALL = ".'`,:;~-+*oa%@"; // face-on petal glyphs, sparse -> dense
const AMBIENT_GLYPHS = ".',*`~";

// tiny integer hash -> [0,1) for frame-rate-independent, deterministic glyph cycling
function hash01(a, b) {
  let h = (Math.imul(a, 374761393) + Math.imul(b, 668265263)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

export function createScene(canvas, { seed, isMobile, reducedMotion, shared }) {
  const rngRoot = makeRng(seed).fork('finale');
  const noise = makeNoise(rngRoot.fork('noise').seed);
  const stars = createStarfield({ seed: rngRoot.fork('stars').seed, count: isMobile ? 90 : 150, maxAlpha: 0.5 });
  const batch = new GlyphBatch();

  let ctx = null, w = 0, h = 0, dpr = 1, p = 0;
  // glyph grid for sampling
  let fs = 11, cw = 6.6, ch = 12.65, cols = 0, rows = 0, ox = 0, oy = 0;

  // run state
  let started = false, t0 = 0, attempts = 0, lastT = 0;
  let captured = false, ero = 0, lineT0 = -1;
  let snap = null; // offscreen copy of Bouquet III's frame
  let snapAlpha = 1;
  let P = null; // particles
  let clearOrder = null, clearPtr = 0; // cells cut out of the snapshot, sorted by delay
  let styles = null, nColors = 1;
  let ambient = null;
  let swelled = false;

  // ------------------------------------------------------------- DOM (line, heart, replay)
  const ui = document.getElementById('finale-ui');
  const lineEl = document.getElementById('finale-line');
  const afterEl = document.getElementById('finale-after');
  const heartEl = document.getElementById('finale-heart');
  let letters = []; // { el, start, end, lastStep }
  let lineDoneAt = 0;
  let lineState = 'idle'; // idle | running | done
  let afterShown = false, beatOn = false, afterShownAt = 0;
  let uiOpacity = -1;

  function buildLine() {
    if (!lineEl) return;
    lineEl.textContent = '';
    lineEl.setAttribute('aria-label', LINE);
    letters = [];
    const emStart = LINE.indexOf(` ${EM_WORD} `) + 1;
    const emEnd = emStart + EM_WORD.length;
    let em = null;
    const total = LINE.replace(/ /g, '').length;
    const rng = rngRoot.fork('line');
    let k = 0;
    for (let i = 0; i < LINE.length; i++) {
      const c = LINE[i];
      if (i === emStart) {
        em = document.createElement('em');
        lineEl.appendChild(em);
      }
      const parent = em || lineEl;
      if (c === ' ') parent.appendChild(document.createTextNode(' '));
      else {
        const span = document.createElement('span');
        span.className = 'ch is-wait';
        span.textContent = c;
        parent.appendChild(span);
        const start = (LINE_SPREAD * k) / Math.max(1, total - 1) + rng.range(0, 0.12);
        letters.push({ el: span, start, end: start + rng.range(0.3, 0.7), lastStep: -1, state: 0 });
        k++;
      }
      if (i === emEnd - 1) em = null;
    }
    lineDoneAt = Math.max(...letters.map((l) => l.end));
    lineEl.classList.toggle('is-fade', reducedMotion);
    lineEl.classList.remove('is-in');
    lineState = 'idle';
  }

  // ♡ made of characters: an outline of '*' around a soft ':' / '·' interior. Shape = the classic
  // parametric heart x = 16 sin³t, y = 13 cos t − 5 cos 2t − 2 cos 3t − cos 4t (deep enough cusp to read
  // at 12 rows), supersampled per cell; columns are 1.47 units wide to undo the glyph aspect.
  function buildHeart() {
    if (!heartEl) return;
    const poly = [];
    for (let i = 0; i < 160; i++) {
      const t = (i / 160) * TAU;
      poly.push([16 * Math.sin(t) ** 3, 13 * Math.cos(t) - 5 * Math.cos(2 * t) - 2 * Math.cos(3 * t) - Math.cos(4 * t)]);
    }
    const inPoly = (x, y) => {
      let o = false;
      for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
        const [xi, yi] = poly[i], [xj, yj] = poly[j];
        if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) o = !o;
      }
      return o;
    };
    const R = 12, C = 23, yTop = 12.8, yBot = -17.6, xs = 1.47;
    const cells = new Uint8Array(R * C);
    for (let r = 0; r < R; r++)
      for (let c = 0; c < C; c++) {
        let cov = 0;
        for (let sy = 0; sy < 3; sy++)
          for (let sx = 0; sx < 3; sx++)
            if (inPoly((c + (sx + 0.5) / 3 - C / 2) * xs, yTop - ((r + (sy + 0.5) / 3) * (yTop - yBot)) / R)) cov++;
        cells[r * C + c] = cov >= 4 ? 1 : 0;
      }
    const inside = (c, r) => c >= 0 && r >= 0 && c < C && r < R && cells[r * C + c] === 1;
    let html = '';
    for (let r = 0; r < R; r++) {
      let line = '';
      for (let c = 0; c < C; c++) {
        if (!inside(c, r)) {
          line += ' ';
          continue;
        }
        const dx = c - (C - 1) / 2, dy = (r - R * 0.4) * 2;
        const sideOut = !inside(c - 1, r) || !inside(c + 1, r) || !inside(c, r + 1);
        let edge = sideOut || !inside(c, r - 1);
        // the cusp: cells open only upward next to the centre would read as a flat '***'; let the lobes meet
        // in a single 'v' instead
        const cusp = edge && !sideOut && Math.abs(dx) <= 1;
        if (cusp && dx !== 0) edge = false;
        const delay = ((Math.sqrt(dx * dx + dy * dy) / 13) * 0.55).toFixed(2); // whole heart within ~0.6 s
        const g = cusp && dx === 0 ? 'v' : edge ? '*' : (r + c) % 2 ? ':' : '·';
        line += `<i class="${edge ? 'e' : 'f'}" style="transition-delay:${delay}s">${g}</i>`;
      }
      html += line.replace(/\s+$/, '') + (r < R - 1 ? '\n' : '');
    }
    heartEl.innerHTML = html;
  }

  function resetDom() {
    buildLine();
    if (afterEl) {
      afterEl.hidden = true;
      afterEl.classList.remove('is-in');
    }
    if (heartEl) heartEl.classList.remove('is-in', 'is-beat');
    afterShown = false;
    beatOn = false;
    setUi(0);
  }

  function setUi(op) {
    if (!ui || op === uiOpacity) return;
    uiOpacity = op;
    ui.style.opacity = String(op);
    ui.style.visibility = op > 0.001 ? 'visible' : 'hidden';
  }

  function updateLine(el) {
    if (!letters.length || lineT0 < 0) return;
    el -= lineT0; // line clock
    if (reducedMotion) {
      if (lineState === 'idle' && el >= 0) {
        for (const l of letters) l.el.className = 'ch is-done';
        lineEl.classList.add('is-in');
        lineState = 'done';
        lineDoneAt = 1.6 - LINE_AT; // fade time, so the heart follows ~2 s after it
      }
      return;
    }
    const lt = el - LINE_AT;
    if (lt < 0) return;
    if (lineState === 'idle') lineState = 'running';
    if (lineState === 'done') return;
    let allDone = true;
    for (let i = 0; i < letters.length; i++) {
      const l = letters[i];
      if (lt >= l.end) {
        if (l.state !== 2) {
          l.state = 2;
          l.el.className = 'ch is-done';
          l.el.removeAttribute('data-g');
        }
        continue;
      }
      allDone = false;
      if (lt < l.start) continue;
      if (l.state === 0) {
        l.state = 1;
        l.el.className = 'ch';
      }
      const step = Math.floor(lt / 0.06);
      if (step !== l.lastStep) {
        l.lastStep = step;
        l.el.setAttribute('data-g', SCRAMBLE[Math.floor(hash01(i + 1, step) * SCRAMBLE.length)]);
      }
    }
    if (allDone) lineState = 'done';
  }

  function updateAfter(el) {
    if (lineT0 < 0) return;
    el -= lineT0;
    if (afterShown || lineState !== 'done' || !afterEl) {
      if (afterShown && !beatOn && !reducedMotion && el > afterShownAt + 1.8) {
        beatOn = true;
        heartEl && heartEl.classList.add('is-beat');
      }
      return;
    }
    const at = (reducedMotion ? 0 : LINE_AT) + lineDoneAt + AFTER_DELAY;
    if (el < at) return;
    afterShown = true;
    afterShownAt = el;
    afterEl.hidden = false;
    afterEl.classList.add('is-in');
    // next frame so the per-glyph transitions run
    requestAnimationFrame(() => heartEl && heartEl.classList.add('is-in'));
    if (window.__cf && window.__cf.freeze) heartEl && heartEl.classList.add('is-in');
  }
  // ------------------------------------------------------------- grid + sampling
  function configureGrid() {
    fs = defaultFontSize(isMobile, w);
    const m = document.createElement('canvas').getContext('2d');
    m.font = `400 ${fs}px ${MONO}`;
    cw = m.measureText('M').width || fs * 0.6;
    ch = fs * 1.15;
    cols = Math.max(1, Math.floor(w / cw));
    rows = Math.max(1, Math.floor(h / ch));
    ox = (w - cols * cw) / 2;
    oy = (h - rows * ch) / 2;
  }

  /** Copy + sample Bouquet III's current frame. Returns false if there is nothing to sample yet. */
  function capture() {
    const src = shared.canvases && shared.canvases.fibers;
    if (!src || src.width < 2 || src.height < 2) return false;

    // one small read: 2×2 samples per cell, averaged
    const sw = cols * 2, sh = rows * 2;
    const tmp = document.createElement('canvas');
    tmp.width = sw;
    tmp.height = sh;
    const tctx = tmp.getContext('2d', { willReadFrequently: true });
    tctx.fillStyle = '#000';
    tctx.fillRect(0, 0, sw, sh);
    const kx = src.width / w, ky = src.height / h;
    tctx.drawImage(src, ox * kx, oy * ky, cols * cw * kx, rows * ch * ky, 0, 0, sw, sh);
    const data = tctx.getImageData(0, 0, sw, sh).data;

    const lit = [];
    const rgb = [];
    const val = [];
    let cx = 0, cy = 0;
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        let R = 0, G = 0, B = 0;
        for (let yy = 0; yy < 2; yy++)
          for (let xx = 0; xx < 2; xx++) {
            const k = ((r * 2 + yy) * sw + c * 2 + xx) * 4;
            R += data[k]; G += data[k + 1]; B += data[k + 2];
          }
        R /= 4; G /= 4; B /= 4;
        const mx = Math.max(R, G, B);
        if (mx < 34) continue;
        const i = r * cols + c;
        lit.push(i);
        // lift colors so glyphs read on black (glyphs cover less area than pixels)
        const boost = Math.min(2.4, 215 / mx);
        rgb.push(Math.min(255, R * boost), Math.min(255, G * boost), Math.min(255, B * boost));
        val.push(mx / 255);
        cx += c; cy += r;
      }
    }
    if (!lit.length) return false;
    cx /= lit.length; cy /= lit.length;

    // snapshot copy (drawn as the intact frame, then cut cell by cell)
    snap = createLayer(w, h, dpr);
    snap.ctx.drawImage(src, 0, 0, w, h);
    snapAlpha = 1;

    // palette
    const q = new Quantizer(isMobile ? 24 : 36);
    q.build(new Uint8Array(rgb), lit.length);
    nColors = q.size;
    styles = [];
    for (let lv = 0; lv < ALPHA_LEVELS; lv++) {
      const a = ((lv + 1) / ALPHA_LEVELS).toFixed(3);
      for (let ci = 0; ci < nColors; ci++) {
        const [r, g, b] = q.palette[ci];
        styles.push(`rgba(${r | 0},${g | 0},${b | 0},${a})`);
      }
    }

    // delays: noise order, outer cells a little earlier
    let maxD = 1;
    for (const i of lit) {
      const c = i % cols, r = (i - c) / cols;
      const dx = (c - cx) * cw, dy = (r - cy) * ch;
      maxD = Math.max(maxD, Math.sqrt(dx * dx + dy * dy));
    }
    const n = lit.length;
    const delay = new Float32Array(n);
    const jit = rngRoot.fork('delay');
    for (let j = 0; j < n; j++) {
      const i = lit[j];
      const c = i % cols, r = (i - c) / cols;
      const dx = (c - cx) * cw, dy = (r - cy) * ch;
      const radial = Math.sqrt(dx * dx + dy * dy) / maxD;
      // fine-grained erosion from the outside in (noise + grain), not big jigsaw blobs
      const nz = noise.n01(c * 0.16, r * 0.16 * (ch / cw));
      delay[j] = clamp01(0.36 * nz + 0.46 * (1 - radial) + 0.18 * jit()); // erosion threshold 0..1
    }
    clearOrder = Array.from({ length: n }, (_, j) => j).sort((a, b) => delay[a] - delay[b]);
    clearOrder = { idx: clearOrder.map((j) => lit[j]), at: Float32Array.from(clearOrder.map((j) => delay[j])) };
    clearPtr = 0;

    // particles (budgeted)
    const cap = isMobile ? 1900 : 4200;
    const keep = Math.min(1, cap / n);
    const rng = rngRoot.fork('petals');
    const pick = [];
    for (let j = 0; j < n; j++) if (rng() < keep) pick.push(j);
    const m = pick.length;
    P = {
      n: m,
      x0: new Float32Array(m), y0: new Float32Array(m), thr: new Float32Array(m), dt: new Float32Array(m).fill(-1), jd: new Float32Array(m),
      vx: new Float32Array(m), vy: new Float32Array(m), g: new Float32Array(m),
      om: new Float32Array(m), ph: new Float32Array(m), amp: new Float32Array(m),
      rs: new Float32Array(m), rp: new Float32Array(m), life: new Float32Array(m),
      k: new Uint8Array(m), col: new Uint16Array(m),
    };
    for (let a = 0; a < m; a++) {
      const j = pick[a];
      const i = lit[j];
      const c = i % cols, r = (i - c) / cols;
      P.x0[a] = ox + c * cw;
      P.y0[a] = oy + (r + 0.5) * ch;
      P.thr[a] = delay[j];
      P.vx[a] = rng.range(-9, 9);
      P.vy[a] = rng.range(-16, 5); // a little lift as it lets go
      P.g[a] = rng.range(20, 40);
      P.om[a] = rng.range(0.8, 1.7);
      P.ph[a] = rng.range(0, TAU);
      P.amp[a] = 12 * rng.range(0.75, 1.15);
      P.rs[a] = rng.range(0.5, 1.5) * rng.sign();
      P.rp[a] = rng.range(0, TAU);
      P.life[a] = rng.range(3, 5);
      P.jd[a] = rng.range(0, 0.45); // a freed glyph rests in its cell briefly before it lets go
      P.k[a] = Math.max(2, Math.min(FALL.length - 1, Math.round(Math.pow(val[j], 0.7) * (FALL.length - 1))));
      P.col[a] = q.index(rgb[j * 3] | 0, rgb[j * 3 + 1] | 0, rgb[j * 3 + 2] | 0);
    }
    return true;
  }

  function buildAmbient() {
    const rng = rngRoot.fork('ambient');
    const n = isMobile ? 18 : 34;
    const pal = ['255,143,196', '246,239,228', '255,182,193', '255,210,122'];
    ambient = Array.from({ length: n }, () => ({
      x: rng(),
      off: rng() * 2000,
      v: rng.range(10, 24),
      amp: rng.range(8, 22),
      om: rng.range(0.3, 0.8),
      ph: rng.range(0, TAU),
      g: AMBIENT_GLYPHS[rng.int(0, AMBIENT_GLYPHS.length - 1)],
      style: `rgba(${pal[rng.int(0, pal.length - 1)]},${rng.range(0.2, 0.45).toFixed(2)})`,
    }));
  }

  function begin(t) {
    started = true;
    t0 = t;
    if (!swelled) {
      audio.swell(1, 4);
      swelled = true;
    }
    if (!letters.length) buildLine();
  }

  /** Freeze + sample Bouquet III once the finale covers it. Retries a few frames if it isn't drawn yet. */
  function tryCapture() {
    if (capture() || attempts++ >= 20) captured = true;
  }

  function rearm() {
    started = false;
    captured = false;
    ero = 0;
    lineT0 = -1;
    attempts = 0;
    snap = null;
    P = null;
    clearOrder = null;
    clearPtr = 0;
    resetDom();
    if (swelled) {
      audio.settle(3);
      swelled = false;
    }
  }

  // ------------------------------------------------------------- render
  function drawParticles(el) {
    if (!P) return;
    const { n } = P;
    let alive = 0;
    for (let a = 0; a < n; a++) {
      if (P.dt[a] < 0) {
        if (P.thr[a] > ero) { alive++; continue; }
        P.dt[a] = el + P.jd[a];
      }
      const tau = el - P.dt[a];
      if (tau < 0) {
        // freed but still resting in its cell
        alive++;
        batch.add((ALPHA_LEVELS - 1) * nColors + P.col[a], FALL[P.k[a]], P.x0[a], P.y0[a]);
        continue;
      }
      const life = P.life[a];
      if (tau >= life) continue;
      alive++;
      const u = tau / life;
      const alpha = Math.pow(1 - u, 1.35);
      const lv = Math.min(ALPHA_LEVELS - 1, Math.floor(alpha * ALPHA_LEVELS));
      if (lv < 0) continue;
      const x = P.x0[a] + P.vx[a] * tau + P.amp[a] * (Math.sin(P.om[a] * tau + P.ph[a]) - Math.sin(P.ph[a]));
      const y = P.y0[a] + P.vy[a] * tau + 0.5 * P.g[a] * tau * tau;
      if (y > h + 20) continue;
      // "turning": edge-on -> a thin stroke tilted by the rotation, face-on -> a petal glyph whose density
      // follows the source brightness and thins out as it fades
      const rot = P.rp[a] + P.rs[a] * tau;
      const face = Math.abs(Math.cos(rot));
      let g;
      if (face < 0.34) {
        const ang = ((rot % Math.PI) + Math.PI) % Math.PI;
        g = STICK[Math.floor((ang / Math.PI) * 4) & 3];
      } else g = FALL[Math.max(0, Math.round(P.k[a] * (0.3 + 0.7 * alpha)))];
      batch.add(lv * nColors + P.col[a], g, x, y);
    }
    // bold and a touch larger than the grid, so a freed glyph covers the hole it leaves in the image
    ctx.font = `700 ${(fs * 1.12).toFixed(1)}px ${MONO}`;
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    batch.flush(ctx, styles);
    if (!alive) P = null;
  }

  function drawAmbient(t, el) {
    const k = reducedMotion ? 0 : seg(ero, 0.75, 1);
    if (k <= 0) return;
    if (!ambient) buildAmbient();
    ctx.globalAlpha = k;
    ctx.font = `400 ${fs + 1}px ${MONO}`;
    const span = h + 40;
    for (const a of ambient) {
      const y = ((a.off + t * a.v) % span) - 20;
      const x = a.x * w + a.amp * Math.sin(t * a.om + a.ph);
      ctx.fillStyle = a.style;
      ctx.fillText(a.g, x, y);
    }
    ctx.globalAlpha = 1;
  }

  function render(t) {
    const el = started ? t - t0 : 0;
    ctx.globalCompositeOperation = 'source-over';
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, w, h);
    stars.draw(ctx, w, h, reducedMotion ? 0 : t, 0.25 + 0.75 * ero);

    // before erosion: mirror Bouquet III's live frame exactly (the layer is still fading in over it)
    if (!captured) {
      const src = shared.canvases && shared.canvases.fibers;
      if (src && src.width > 1) ctx.drawImage(src, 0, 0, w, h);
      return;
    }

    // soft warm glow behind the line (the dark scrim goes on top of the particles, see drawScrim)
    const glow = lineT0 < 0 ? 0 : seg(el - lineT0, LINE_AT, LINE_AT + 2.5);
    if (glow > 0) {
      const gr = ctx.createRadialGradient(w / 2, h / 2, 0, w / 2, h / 2, Math.max(w, h) * 0.55);
      gr.addColorStop(0, `rgba(255,105,180,${(0.07 * glow).toFixed(3)})`);
      gr.addColorStop(1, 'rgba(255,105,180,0)');
      ctx.fillStyle = gr;
      ctx.fillRect(0, 0, w, h);
    }

    if (snap) {
      if (reducedMotion) {
        snapAlpha = 1 - seg(ero, 0, 0.7);
      } else {
        if (clearOrder) {
          const { idx, at } = clearOrder;
          const sctx = snap.ctx;
          while (clearPtr < idx.length && at[clearPtr] <= ero) {
            const i = idx[clearPtr++];
            const c = i % cols, r = (i - c) / cols;
            sctx.clearRect(ox + c * cw - 0.5, oy + r * ch - 0.5, cw + 1, ch + 1);
          }
        }
        // the intact image dims a little as it erodes, then the remainder fades
        snapAlpha = (1 - 0.3 * seg(ero, 0, 0.8)) * (1 - seg(ero, 0.8, 1));
      }
      if (snapAlpha > 0) {
        ctx.globalAlpha = snapAlpha;
        ctx.drawImage(snap.canvas, 0, 0, w, h);
        ctx.globalAlpha = 1;
      } else snap = null;
    }

    if (!reducedMotion) drawParticles(el);
    drawScrim(el);
    drawAmbient(t, el);
  }

  // A soft dark ellipse behind the line box so the sentence reads while debris still falls behind it.
  let lineBox = null;
  function measureLine() {
    if (!lineEl) return;
    const r = lineEl.getBoundingClientRect();
    const c = canvas.getBoundingClientRect();
    lineBox = r.width ? { x: r.left - c.left + r.width / 2, y: r.top - c.top + r.height / 2, rx: r.width * 0.68, ry: r.height * 0.95 } : null;
  }
  function drawScrim(el) {
    if (lineT0 < 0) return;
    const k = seg(el - lineT0, 0, 0.6);
    if (k <= 0) return;
    if (!lineBox) measureLine();
    if (!lineBox) return;
    const { x, y, rx, ry } = lineBox;
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(rx, ry);
    const gr = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
    gr.addColorStop(0, `rgba(0,0,0,${(0.6 * k).toFixed(3)})`);
    gr.addColorStop(0.6, `rgba(0,0,0,${(0.42 * k).toFixed(3)})`);
    gr.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = gr;
    ctx.fillRect(-1, -1, 2, 2);
    ctx.restore();
  }

  // ------------------------------------------------------------- contract
  return {
    init: async () => {
      buildHeart();
      resetDom();
    },
    resize: (W, H, D) => {
      w = W; h = H; dpr = D;
      ctx = setupCanvas(canvas, w, h, dpr);
      configureGrid();
      ambient = null;
      lineBox = null;
      if (started) {
        // drop the in-flight dissolve (its cells were laid out for the old size); keep the line as-is
        snap = null;
        P = null;
        clearOrder = null;
      }
    },
    setProgress: (v) => {
      p = v;
    },
    tick: (t) => {
      if (!ctx) return;
      lastT = t;
      if (!started && p > 0) begin(t);
      const el = started ? t - t0 : 0;
      if (started && !captured && p >= ERODE_FROM) tryCapture();
      if (captured) {
        ero = Math.max(ero, seg(p, ERODE_FROM, ERODE_TO));
        if (lineT0 < 0 && ero >= LINE_ERO) {
          lineT0 = el;
          lineBox = null;
        }
      }
      setUi(started ? seg(p, 0, 0.1) : 0);
      if (started) {
        updateLine(el);
        updateAfter(el);
      }
      render(t);
    },
    start: () => {},
    stop: () => {
      if (started) rearm();
      setUi(0);
    },
    destroy: () => {
      rearm();
    },
    // for QA / main.js
    getState: () => ({ started, captured, erosion: +ero.toFixed(3), t: started ? lastT - t0 : 0, particles: P ? P.n : 0, line: lineState, after: afterShown }),
    rearm,
  };
}
