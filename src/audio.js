// Audio (W1 owns): unlock on the gate gesture, GainNode fades, mute, swell, visibility pause.
//
//   unlockAudio()     call SYNCHRONOUSLY from the gesture handler (creates/resumes the AudioContext and
//                     calls play() before any await). Resolves { ok, silent, pending? }:
//                       ok: true, silent: false   music is playing (3 s fade-in to LEVEL)
//                       ok: true, silent: true    file missing / undecodable: open the site without music
//                       ok: false                 play() was blocked (NotAllowedError): keep the gate, ask again
//                       pending: true             play() is still buffering after PLAY_TIMEOUT ms (slow network);
//                                                 the fade-in starts on 'playing'
//   swell(to, secs)   ramp the target level (finale: 0.7 -> 1.0 over 4 s)
//   settle(secs)      ramp back to LEVEL (replay / leaving the finale)
//   setMuted(m)       0.4 s ramp to 0 or back to the current level
//   getState()        for QA: { context, muted, paused, gain, level, unlocked, failed }
//
// All fades go through the GainNode, never audio.volume (iOS ignores it). If Web Audio is unavailable we
// fall back to the element alone (no fades).
const SRC = '/audio/music.mp3';
const LEVEL = 0.7;
const FADE_IN = 3;
const MUTE_RAMP = 0.4;
const PLAY_TIMEOUT = 1500;

let el = null;
let ctx = null;
let gain = null;
let muted = false;
let level = LEVEL; // target gain when not muted
let unlocked = false;
let failed = false; // file missing / decode error: silent fallback
let wasPlaying = false; // for visibilitychange
let fadedIn = false;
const failListeners = [];

function warn(...a) {
  console.warn('[audio]', ...a);
}

function element() {
  if (el) return el;
  el = new Audio();
  el.loop = true;
  // Lighthouse: don't pull the 6.5 MB file during page load. preload() upgrades this after load / on intent.
  el.preload = 'none';
  el.crossOrigin = 'anonymous';
  el.src = SRC;
  el.addEventListener('error', () => {
    const code = el.error ? el.error.code : 0;
    if (!failed) warn(`music unavailable (media error ${code}); continuing without sound`);
    markFailed();
  });
  el.addEventListener('playing', () => fadeIn());
  return el;
}

/** Start buffering the track (after window load, or on gate hover/focus). Never delays the tap. */
export function preload() {
  const a = element();
  if (failed || a.preload === 'auto') return;
  a.preload = 'auto';
  try {
    a.load();
  } catch {
    /* ignore */
  }
}

function markFailed() {
  if (failed) return;
  failed = true;
  for (const fn of failListeners) fn();
}

/** Called once if the track turns out to be missing/undecodable (e.g. to hide the mute button). */
export function onUnavailable(fn) {
  if (failed) fn();
  else failListeners.push(fn);
}

function now() {
  return ctx ? ctx.currentTime : 0;
}

function rampTo(v, secs) {
  if (!ctx || !gain) {
    if (el) el.muted = v === 0;
    return;
  }
  const g = gain.gain;
  const t = now();
  if (typeof g.cancelAndHoldAtTime === 'function') g.cancelAndHoldAtTime(t);
  else {
    const cur = g.value;
    g.cancelScheduledValues(t);
    g.setValueAtTime(cur, t);
  }
  g.linearRampToValueAtTime(v, t + Math.max(0.01, secs));
}

function fadeIn() {
  if (fadedIn) return;
  fadedIn = true;
  rampTo(muted ? 0 : level, FADE_IN);
}

function buildGraph(a) {
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!AC) return;
  try {
    ctx = new AC();
    const src = ctx.createMediaElementSource(a);
    gain = ctx.createGain();
    gain.gain.value = 0;
    src.connect(gain).connect(ctx.destination);
  } catch (err) {
    warn('Web Audio unavailable, using the element alone', err);
    ctx = null;
    gain = null;
  }
}

/** Must be called synchronously inside the user gesture. */
export function unlockAudio() {
  const a = element();
  if (failed) return Promise.resolve({ ok: true, silent: true });
  if (!ctx) buildGraph(a);
  // Both calls happen synchronously in the gesture (iOS Safari loses activation after an await).
  const resumed = ctx && ctx.state !== 'running' ? ctx.resume().catch(() => {}) : Promise.resolve();
  a.preload = 'auto';
  let playPromise;
  try {
    playPromise = a.play();
  } catch (err) {
    playPromise = Promise.reject(err);
  }
  if (!playPromise || typeof playPromise.then !== 'function') playPromise = Promise.resolve();

  const result = Promise.all([resumed, playPromise]).then(
    () => {
      unlocked = true;
      fadeIn();
      return { ok: true, silent: false };
    },
    (err) => {
      const name = err && err.name;
      if (name === 'NotAllowedError') {
        warn('play() blocked, waiting for another tap');
        return { ok: false, silent: false };
      }
      if (name === 'AbortError' && !failed) {
        // load interrupted (e.g. src reset); treat like a block so the user can tap again
        return { ok: false, silent: false };
      }
      markFailed();
      warn(`music could not play (${name || err}); continuing without sound`);
      return { ok: true, silent: true };
    },
  );
  // Slow network: don't hold the gate hostage while the first chunk buffers.
  const timeout = new Promise((res) => setTimeout(() => res({ ok: true, silent: false, pending: true }), PLAY_TIMEOUT));
  return Promise.race([result, timeout]).then((r) => {
    if (r.pending) unlocked = true;
    return r;
  });
}

export function swell(to = 1, secs = 4) {
  level = to;
  if (!muted && fadedIn) rampTo(level, secs);
}

export function settle(secs = 3) {
  if (level === LEVEL) return;
  level = LEVEL;
  if (!muted && fadedIn) rampTo(level, secs);
}

export function setMuted(m) {
  muted = !!m;
  if (fadedIn || !ctx) rampTo(muted ? 0 : level, MUTE_RAMP);
}

export function isMuted() {
  return muted;
}

export function isAvailable() {
  return !failed;
}

export function getState() {
  return {
    context: ctx ? ctx.state : 'none',
    muted,
    paused: el ? el.paused : true,
    gain: gain ? +gain.gain.value.toFixed(3) : 0,
    level,
    unlocked,
    failed,
  };
}

// Pause while the tab is hidden; resume only if it was playing.
document.addEventListener('visibilitychange', () => {
  if (!el || !unlocked || failed) return;
  if (document.hidden) {
    wasPlaying = !el.paused;
    if (wasPlaying) el.pause();
    if (ctx && ctx.state === 'running') ctx.suspend().catch(() => {});
  } else if (wasPlaying) {
    wasPlaying = false;
    const resume = ctx ? ctx.resume().catch(() => {}) : Promise.resolve();
    resume.then(() => el.play()).catch((err) => warn('resume after visibility failed', err && err.name));
  }
});
