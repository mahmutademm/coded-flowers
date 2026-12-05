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
  S.letters.fade = Math.max(S.letters.fade, seg(introQ, 0.35, 1));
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
  for (const def of SCENES) {
    const s = S[def.key];
    if (!s.active) continue;
    const a = performance.now();
    s.scene.tick(t, dt);
    recordStat(def.key, performance.now() - a);
  }
  rafId = requestAnimationFrame(frame);
}

// ---------------------------------------------------------------- gate + mute (W1 expands)
function openSite() {
  const gate = document.getElementById('gate');
  gate.classList.add('is-hidden');
  setTimeout(() => (gate.style.display = 'none'), 1300);
  document.body.classList.remove('is-locked');
  ScrollTrigger.refresh();
}

function wireGate() {
  const btn = document.getElementById('gate-btn');
  btn.addEventListener('click', async () => {
    try {
      await audio.unlockAudio();
    } catch (err) {
      // TODO(W1): keep the gate visible and show "tap again" when play() rejects.
      console.warn('[audio] unlock failed', err);
    }
    openSite();
  });
  const mute = document.getElementById('mute');
  mute.addEventListener('click', () => {
    const m = mute.getAttribute('aria-pressed') !== 'true';
    mute.setAttribute('aria-pressed', String(m));
    mute.setAttribute('aria-label', m ? 'Unmute music' : 'Mute music');
    mute.textContent = m ? '♪̸' : '♪';
    audio.setMuted(m);
  });
}

// ---------------------------------------------------------------- solo harness
async function runSolo(key) {
  document.body.classList.add('is-solo');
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
window.__cf = { S, SCENES, stats, audio, soloReady: false, reducedMotion, isMobile };
window.addEventListener('resize', onResize);

async function boot() {
  measure();
  if (SOLO && S[SOLO]) return runSolo(SOLO);

  wireGate();
  wireScroll();
  // Preload during the gate: fonts, photos, and Bouquet I (first thing on screen).
  for (const def of SCENES) if (typeof def.mod.preload === 'function') def.mod.preload();
  await ensureFonts();
  ScrollTrigger.refresh();
  ensureInit('letters');
  rafId = requestAnimationFrame(frame);
  if (params.has('skipgate')) openSite();
}

boot();
