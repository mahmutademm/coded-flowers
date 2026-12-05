// Audio (W1 owns): unlock on gesture, GainNode fades, mute, visibility pause.
// Minimal working version from the spec; W1 hardens it (retry, mute ramp, visibility, missing file).
const SRC = '/audio/music.mp3';

const audio = new Audio(SRC);
audio.loop = true;
audio.preload = 'auto';
audio.crossOrigin = 'anonymous';

let ctx = null;
let gain = null;
let muted = false;

export function getState() {
  return { context: ctx ? ctx.state : 'none', muted, paused: audio.paused, gain: gain ? gain.gain.value : 0 };
}

export async function unlockAudio() {
  if (!ctx) {
    ctx = new (window.AudioContext || window.webkitAudioContext)();
    const src = ctx.createMediaElementSource(audio);
    gain = ctx.createGain();
    gain.gain.value = 0;
    src.connect(gain).connect(ctx.destination);
  }
  await ctx.resume();
  await audio.play();
  gain.gain.cancelScheduledValues(ctx.currentTime);
  gain.gain.setValueAtTime(gain.gain.value, ctx.currentTime);
  gain.gain.linearRampToValueAtTime(muted ? 0 : 0.7, ctx.currentTime + 3);
}

export function swell(to = 1, secs = 4) {
  if (!ctx || !gain || muted) return;
  gain.gain.cancelScheduledValues(ctx.currentTime);
  gain.gain.setValueAtTime(gain.gain.value, ctx.currentTime);
  gain.gain.linearRampToValueAtTime(to, ctx.currentTime + secs);
}

export function setMuted(m) {
  muted = m;
  if (!ctx || !gain) return;
  gain.gain.cancelScheduledValues(ctx.currentTime);
  gain.gain.setValueAtTime(gain.gain.value, ctx.currentTime);
  gain.gain.linearRampToValueAtTime(m ? 0 : 0.7, ctx.currentTime + 0.4);
}
