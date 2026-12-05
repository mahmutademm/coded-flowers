// Seeded randomness + simplex noise. Use these everywhere so every load looks identical.
import { createNoise2D, createNoise3D } from 'simplex-noise';

/** mulberry32: tiny fast seeded PRNG. Returns () => float in [0,1). */
export function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Hash a string (or number) into a 32-bit seed. Use to derive sub-seeds: hashSeed(`${seed}:petals`). */
export function hashSeed(input) {
  const s = String(input);
  let h = 2166136261 >>> 0;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/**
 * Convenience RNG wrapper.
 *   const rng = makeRng(seed);
 *   rng() / rng.next()      float [0,1)
 *   rng.range(a, b)         float [a,b)
 *   rng.int(a, b)           integer [a,b] inclusive
 *   rng.pick(arr)           random element
 *   rng.sign()              -1 or 1
 *   rng.gauss(mean, sd)     normal distribution
 *   rng.chance(p)           boolean
 *   rng.fork(label)         independent child RNG (stable regardless of call order elsewhere)
 */
export function makeRng(seed) {
  const base = typeof seed === 'number' ? seed >>> 0 : hashSeed(seed);
  const r = mulberry32(base);
  const rng = () => r();
  rng.seed = base;
  rng.next = r;
  rng.range = (a, b) => a + (b - a) * r();
  rng.int = (a, b) => Math.floor(a + (b - a + 1) * r());
  rng.pick = (arr) => arr[Math.floor(r() * arr.length)];
  rng.sign = () => (r() < 0.5 ? -1 : 1);
  rng.chance = (p) => r() < p;
  rng.gauss = (mean = 0, sd = 1) => {
    let u = 0, v = 0;
    while (u === 0) u = r();
    while (v === 0) v = r();
    return mean + sd * Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
  };
  rng.fork = (label) => makeRng(hashSeed(`${base}:${label}`));
  return rng;
}

/**
 * Seeded simplex noise. Outputs are in [-1, 1].
 *   const nz = makeNoise(seed);
 *   nz.n2(x, y); nz.n3(x, y, z);
 *   nz.fbm2(x, y, octaves)   fractal sum, roughly [-1,1]
 *   nz.n01(x, y)             2D noise remapped to [0,1]
 */
export function makeNoise(seed) {
  const s = typeof seed === 'number' ? seed >>> 0 : hashSeed(seed);
  const n2 = createNoise2D(mulberry32(s));
  const n3 = createNoise3D(mulberry32(hashSeed(`${s}:3d`)));
  return {
    n2,
    n3,
    n01: (x, y) => 0.5 + 0.5 * n2(x, y),
    fbm2(x, y, octaves = 4, lacunarity = 2, gain = 0.5) {
      let amp = 0.5, freq = 1, sum = 0, norm = 0;
      for (let i = 0; i < octaves; i++) {
        sum += amp * n2(x * freq, y * freq);
        norm += amp;
        amp *= gain;
        freq *= lacunarity;
      }
      return sum / norm;
    },
  };
}

/** Project-wide default seed. Scenes receive `seed` via options; derive from it with rng.fork(). */
export const DEFAULT_SEED = 20261205;
