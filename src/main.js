// Boot, gate, scroll wiring and the scene manager. W1 (shell) owns this file after Phase 0.
//
// Architecture
// - Every scene canvas lives in the fixed #stage (stacked layers). This replaces per-section
//   pinning: the stage is always pinned, and each scroll "track" section only supplies scroll
//   length. Progress p for a scene = scrubbed (scrub: 1) progress through its track.
// - Crossfade: a scene's layer fades 0 -> 1 over the first 10% of its track. The previous layer
//   is hidden once the incoming one is fully opaque. Only visible layers tick.
// - Fibers (Bouquet III) sits UNDER the transition layer and is already visible while the
//   transition resolves into it (fibers.setProgress(0) during the transition).
// - One requestAnimationFrame loop for everything.
//
// URL flags (dev/QA)
//   ?solo=<key>&p=0.5        render one scene alone at progress p (live loop)
//   &t=4&freeze              step tick() deterministically from 0 to t seconds, then stop (screenshots)
//   ?skipgate                open without the gate/audio (QA screenshots of the full flow)
//   ?rm=1                    force prefers-reduced-motion
//   ?mobile=1                force isMobile
import { gsap } from 'gsap';
import { ScrollTrigger } from 'gsap/ScrollTrigger';
import '@fontsource/jetbrains-mono/400.css';
import '@fontsource/jetbrains-mono/700.css';
import '@fontsource/instrument-serif/400.css';
import '@fontsource/instrument-serif/400-italic.css';
import './styles.css';

import { ensureFonts } from './core/glyphGrid.js';
import { DEFAULT_SEED } from './core/noise.js';
import { createStarfield } from './core/starfield.js';
import { seg } from './core/ease.js';
import * as audio from './audio.js';
import * as Letters from './scenes/bouquetLetters.js';
import * as Growing from './scenes/bouquetGrowing.js';
import * as Transition from './scenes/photoToAscii.js';
import * as Fibers from './scenes/bouquetFibers.js';
import * as Finale from './scenes/finale.js';

gsap.registerPlugin(ScrollTrigger);
ScrollTrigger.config({ ignoreMobileResize: true });

/** Scroll timeline, in time order. vh = scroll length of the track. */
export const SCENES = [
  { key: 'letters', vh: 250, mod: Letters },
  { key: 'growing', vh: 300, mod: Growing },
  { key: 'transition', vh: 120, mod: Transition },
  { key: 'fibers', vh: 250, mod: Fibers },
  { key: 'finale', vh: 200, mod: Finale },
];

const params = new URLSearchParams(location.search);
const SOLO = params.get('solo');
const FREEZE = params.has('freeze');
const reducedMotion = params.get('rm') === '1' || matchMedia('(prefers-reduced-motion: reduce)').matches;
const isMobile =
  params.get('mobile') === '1' || matchMedia('(max-width: 760px), (pointer: coarse) and (max-width: 1100px)').matches;
const capDpr = () => Math.min(window.devicePixelRatio || 1, 2);

const stage = document.getElementById('stage');
const S = {}; // key -> state
const canvases = {};
for (const def of SCENES) {
  canvases[def.key] = document.querySelector(`.layer[data-scene="${def.key}"]`);
}

const shared = {
  canvases,
  getScene: (key) => (S[key] ? S[key].scene : null),
  ensureScene: (key) => ensureInit(key),
};

for (const def of SCENES) {
  const canvas = canvases[def.key];
  const scene = def.mod.createScene(canvas, { seed: DEFAULT_SEED, isMobile, reducedMotion, shared });
  S[def.key] = {
    def,
    key: def.key,
    canvas,
    scene,
    track: document.getElementById(`t-${def.key}`),
    p: 0,
    fade: 0,
    opacity: -1,
    active: false,
    ready: false,
    initPromise: null,
  };
}

// ---------------------------------------------------------------- stats (QA reads window.__cf.stats)
const stats = {};
function recordStat(key, ms) {
  const s = stats[key] || (stats[key] = { n: 0, sum: 0, max: 0, over22: 0, last: 0 });
  s.n++;
  s.sum += ms;
  s.last = ms;
  if (ms > s.max) s.max = ms;
  if (ms > 22) s.over22++;
}

// ---------------------------------------------------------------- init / resize
let W = 0, H = 0, DPR = 1;
function measure() {
  const r = stage.getBoundingClientRect();
  W = Math.round(r.width) || innerWidth;
  H = Math.round(r.height) || innerHeight;
  DPR = capDpr();
}

/** Lazy init: init() once, then size it. Also pulls in scenes it depends on. */
function ensureInit(key) {
  const s = S[key];
  if (!s) return Promise.resolve();
  if (key === 'transition' || key === 'finale') ensureInit('fibers');
  if (!s.initPromise) {
    s.initPromise = (async () => {
      await ensureFonts();
      await s.scene.init();
      if (!W) measure();
      s.scene.resize(W, H, DPR);
      s.scene.setProgress(s.p);
      s.ready = true;
      updateLayers();
    })().catch((err) => {
      console.error(`[scene ${key}] init failed`, err);
    });
  }
  return s.initPromise;
}

let resizeTimer = 0;
function onResize() {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => {
    const pw = W, ph = H, pd = DPR;
    measure();
    if (pw === W && ph === H && pd === DPR) return;
    for (const s of Object.values(S)) if (s.ready) s.scene.resize(W, H, DPR);
    if (!SOLO) ScrollTrigger.refresh();
  }, 200);
}

// ---------------------------------------------------------------- layers
let introQ = 0; // progress of the intro scrolling away (pre-fades Bouquet I)

function setActive(s, on) {
  if (s.active === on) return;
  s.active = on;
  if (on) s.scene.start();
  else s.scene.stop();
}

function updateLayers() {
  const order = SCENES.map((d) => S[d.key]);
  for (const s of order) s.fade = s.p > 0 ? seg(s.p, 0, 0.1) : 0;
  // Bouquet II's first frames are mostly black (the stems haven't started), so ease it in: Bouquet I stays
  // readable underneath for longer instead of dipping to black mid-crossfade.
  if (S.growing.p > 0) S.growing.fade = Math.pow(seg(S.growing.p, 0, 0.12), 2);
  // Bouquet I's scattered p = 0 glyphs fade up while the intro text is still leaving (no dead black stretch)
  S.letters.fade = Math.max(S.letters.fade, seg(introQ, 0.15, 0.7));
  // fibers is revealed under the transition once the transition layer is fully opaque
  const fibersUnder = S.transition.fade >= 1 ? 1 : 0;

  for (let i = 0; i < order.length; i++) {
    const s = order[i];
    const next = order[i + 1];
    let op = s.fade;
    if (s.key === 'fibers') op = Math.max(op, fibersUnder);
    const covered = next && next.fade >= 1 && !(s.key === 'transition' && next.key === 'fibers' && next.p < 0.1);
    if (covered) op = 0;
    if (s.key === 'fibers' && S.finale.fade >= 1) op = 0;
    applyOpacity(s, op);
  }
  updateCards();
  updateProgress();
}

// ---------------------------------------------------------------- progress hint (three ✿, aria-hidden)
const progressEl = document.getElementById('progress');
const progressDots = progressEl ? [...progressEl.querySelectorAll('i')] : [];
const progressKeys = ['letters', 'growing', 'fibers'];
let progressOn = null;
const progressF = [-1, -1, -1];
function updateProgress() {
  if (!progressEl) return;
  const on = introQ > 0.3 && S.finale.p <= 0;
  if (on !== progressOn) {
    progressOn = on;
    progressEl.classList.toggle('is-on', on);
  }
  for (let i = 0; i < 3; i++) {
    const f = Math.round(S[progressKeys[i]].p * 100) / 100;
    if (f !== progressF[i]) {
      progressF[i] = f;
      progressDots[i].style.setProperty('--f', String(f));
    }
  }
}

// ---------------------------------------------------------------- title cards
// [in start, in end, out start, out end] in the scene's own p: fade in while the bouquet holds.
const CARD_TIMING = {
  letters: [0.58, 0.66, 0.92, 0.985],
  growing: [0.76, 0.82, 0.95, 0.99],
  fibers: [0.7, 0.78, 0.93, 0.985],
};
const cards = Object.fromEntries(
  Object.keys(CARD_TIMING).map((k) => [k, { el: document.getElementById(`card-${k}`), k: -1 }]),
);
function updateCards() {
  for (const key in cards) {
    const c = cards[key];
    if (!c.el) continue;
    const [a, b, d, e] = CARD_TIMING[key];
    const p = S[key].p;
    let k = seg(p, a, b) * (1 - seg(p, d, e));
    k = Math.round(k * 1000) / 1000;
    if (k === c.k) continue;
    c.k = k;
    c.el.style.opacity = String(k);
    c.el.style.visibility = k > 0.001 ? 'visible' : 'hidden';
    c.el.style.transform = reducedMotion ? 'none' : `translateY(${((1 - k) * 10).toFixed(2)}px)`;
  }
}

function applyOpacity(s, op) {
  const visible = op > 0.001 && s.ready;
  if (op !== s.opacity) {
    s.opacity = op;
    s.canvas.style.opacity = String(op);
    s.canvas.style.visibility = op > 0.001 ? 'visible' : 'hidden';
  }
  setActive(s, visible);
}

// ---------------------------------------------------------------- scroll wiring
function wireScroll() {
  for (const def of SCENES) {
    const s = S[def.key];
    s.track.style.height = `${def.vh}svh`;
    const proxy = { p: 0 };
    gsap.to(proxy, {
      p: 1,
      ease: 'none',
      scrollTrigger: {
        trigger: s.track,
        start: 'top top',
        end: 'bottom top',
        scrub: reducedMotion ? true : 1,
      },
      onUpdate: () => {
        s.p = proxy.p;
        if (s.ready) s.scene.setProgress(s.p);
        if (def.key === 'transition' && S.fibers.ready && S.fibers.p === 0) S.fibers.scene.setProgress(0);
        updateLayers();
      },
    });
    // lazy init when the track is within one viewport of entering
    ScrollTrigger.create({
      trigger: s.track,
      start: 'top 200%',
      end: 'bottom top',
      onToggle: (st) => st.isActive && ensureInit(def.key),
    });
  }
  ScrollTrigger.create({
    trigger: '#intro',
    start: 'top top',
    end: 'bottom top',
    onUpdate: (st) => {
      introQ = st.progress;
      updateLayers();
    },
  });
}

// ---------------------------------------------------------------- rAF loop
let rafId = 0, lastT = 0;
const T0 = performance.now();
function frame(now) {
  const t = (now - T0) / 1000;
  const dt = Math.min(0.1, lastT ? t - lastT : 1 / 60);
  lastT = t;
  if (gateFx) drawGate(t);
  for (const def of SCENES) {
    const s = S[def.key];
    if (!s.active) continue;
    const a = performance.now();
    s.scene.tick(t, dt);
    recordStat(def.key, performance.now() - a);
  }
  rafId = requestAnimationFrame(frame);
}

// ---------------------------------------------------------------- gate, mute, replay
const gate = document.getElementById('gate');
const gateBtn = document.getElementById('gate-btn');
const gateRetry = document.getElementById('gate-retry');
const muteBtn = document.getElementById('mute');
const scrollEl = document.getElementById('scroll');
const introEl = document.getElementById('intro');
const veil = document.getElementById('veil');
let opened = false;
let unlocking = false;

// gate starfield: drawn by the main rAF loop until the gate is gone
let gateFx = null;
function setupGateStars() {
  const c = document.getElementById('gate-stars');
  if (!c) return;
  const dpr = capDpr();
  const w = innerWidth, h = innerHeight;
  c.width = Math.round(w * dpr);
  c.height = Math.round(h * dpr);
  const ctx = c.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const stars = gateFx ? gateFx.stars : createStarfield({ seed: DEFAULT_SEED ^ 0x9e3779b9, count: isMobile ? 110 : 190, maxAlpha: 0.7, sizeRange: [0.5, 1.5] });
  gateFx = { ctx, w, h, stars };
  drawGate(0);
}
function drawGate(t) {
  const { ctx, w, h, stars } = gateFx;
  ctx.clearRect(0, 0, w, h);
  stars.draw(ctx, w, h, reducedMotion ? 0 : t * 0.8, 1);
}

function setInert(on) {
  for (const el of [scrollEl, muteBtn, stage]) if (el) el.inert = on;
}

function openSite(instant = false) {
  if (opened) return;
  opened = true;
  if (instant) gate.style.display = 'none';
  gate.classList.add('is-hidden');
  setTimeout(() => {
    gate.style.display = 'none';
    gateFx = null;
  }, 1300);
  document.body.classList.remove('is-locked');
  document.body.classList.add('is-open');
  setInert(false);
  if (introEl && document.activeElement === gateBtn) introEl.focus({ preventScroll: true });
  ScrollTrigger.refresh();
}

function activateGate() {
  if (opened || unlocking) return;
  unlocking = true;
  gate.classList.add('is-busy');
  // unlockAudio() creates/resumes the AudioContext and calls play() synchronously, inside the gesture.
  audio.unlockAudio().then((r) => {
    unlocking = false;
    gate.classList.remove('is-busy');
    if (!r.ok) {
      gateRetry.hidden = false;
      return;
    }
    openSite();
  });
}

function setMuted(m) {
  muteBtn.setAttribute('aria-pressed', String(m));
  muteBtn.querySelector('.mute__glyph').textContent = m ? '♪̸' : '♪';
  audio.setMuted(m);
}

function wireGate() {
  gateBtn.addEventListener('click', activateGate);
  // Enter / Space anywhere while the gate is up (the button itself handles its own keys)
  document.addEventListener('keydown', (e) => {
    if (opened || e.target === gateBtn) return;
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      activateGate();
    }
  });
  // start buffering on intent, or a moment after load (keeps the 6.5 MB file out of the page load)
  // Start buffering on intent only (keyboard focus / press), never on a timer: a post-load fetch of the
  // 6.5 MB track can land inside Lighthouse's trace and wreck the simulated mobile metrics. No hover
  // either: the gate button covers the viewport, so 'pointerenter' fires on load under a resting pointer.
  // The tap itself also starts it (unlockAudio sets preload = 'auto' and calls play()).
  for (const ev of ['focus', 'pointerdown', 'touchstart']) gateBtn.addEventListener(ev, audio.preload, { once: true, passive: true });
  document.addEventListener('keydown', audio.preload, { once: true, passive: true });

  audio.onUnavailable(() => (muteBtn.hidden = true));
  muteBtn.addEventListener('click', () => setMuted(muteBtn.getAttribute('aria-pressed') !== 'true'));
  document.getElementById('finale-replay').addEventListener('click', replay);
}

/** Back to the top and re-arm every scene (the finale re-arms itself when its layer hides). */
function replay(e) {
  if (e) e.preventDefault();
  veil.classList.add('is-on');
  setTimeout(() => {
    window.scrollTo(0, 0);
    ScrollTrigger.update();
    // finish the scrub tweens now so no layer flashes through its in-between states
    for (const st of ScrollTrigger.getAll()) {
      const tw = st.getTween && st.getTween();
      if (tw) tw.progress(1);
    }
    updateLayers();
    audio.settle(3);
    document.body.classList.remove('is-open');
    void document.body.offsetWidth; // restart the intro entrance
    document.body.classList.add('is-open');
    if (introEl) introEl.focus({ preventScroll: true });
    setTimeout(() => veil.classList.remove('is-on'), 200);
  }, reducedMotion ? 60 : 750);
}

// ---------------------------------------------------------------- solo harness
async function runSolo(key) {
  document.body.classList.add('is-solo', `solo-${key}`);
  if (FREEZE) document.body.classList.add('is-freeze');
  document.body.classList.remove('is-locked');
  const p = Math.min(1, Math.max(0, parseFloat(params.get('p') ?? '1')));
  const tEnd = parseFloat(params.get('t') ?? '2');
  measure();
  const deps = key === 'transition' ? ['fibers', 'transition'] : key === 'finale' ? ['fibers', 'finale'] : [key];
  for (const k of deps) await ensureInit(k);
  for (const k of deps) {
    const s = S[k];
    s.p = k === key ? p : k === 'fibers' && key === 'transition' ? 0 : 1;
    s.scene.setProgress(s.p);
    const showUnder = k === 'fibers' && key === 'transition';
    const op = k === key || showUnder ? 1 : 0;
    s.opacity = op;
    s.canvas.style.opacity = String(op);
    s.canvas.style.visibility = op ? 'visible' : 'hidden';
    if (op || k === 'fibers') setActive(s, true);
  }
  if (FREEZE) {
    const dt = 1 / 30;
    const steps = Math.max(1, Math.round(Math.min(tEnd, 30) / dt));
    for (let i = 0; i <= steps; i++) for (const k of deps) if (S[k].active) S[k].scene.tick(i * dt, dt);
    window.__cf.soloReady = true;
  } else {
    rafId = requestAnimationFrame(frame);
    requestAnimationFrame(() => requestAnimationFrame(() => (window.__cf.soloReady = true)));
  }
}

// ---------------------------------------------------------------- boot
window.__cf = {
  S,
  SCENES,
  stats,
  audio,
  soloReady: false,
  reducedMotion,
  isMobile,
  freeze: FREEZE,
  finale: () => (S.finale.scene.getState ? S.finale.scene.getState() : null),
  replay: () => replay(),
};
window.addEventListener('resize', onResize);
if (reducedMotion) document.body.classList.add('rm');

async function boot() {
  measure();
  if (SOLO && S[SOLO]) return runSolo(SOLO);

  if ('scrollRestoration' in history) history.scrollRestoration = 'manual';
  window.scrollTo(0, 0);
  wireGate();
  wireScroll();
  if (!params.has('skipgate')) {
    setInert(true);
    setupGateStars();
    window.addEventListener('resize', () => gateFx && setupGateStars());
  }
  // Preload during the gate: fonts, photos, and Bouquet I (first thing on screen).
  for (const def of SCENES) if (typeof def.mod.preload === 'function') def.mod.preload();
  await ensureFonts();
  ScrollTrigger.refresh();
  ensureInit('letters');
  rafId = requestAnimationFrame(frame);
  if (params.has('skipgate')) openSite(true);
}

boot();
