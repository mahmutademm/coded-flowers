// Sparse twinkling star dots on black. ~120 stars, each with its own twinkle phase.
//
//   const stars = createStarfield({ seed, count: 120 });
//   tick: stars.draw(ctx, w, h, t, intensity)
//   reducedMotion: pass t = 0 (static field)
import { makeRng } from './noise.js';

const LEVELS = 6; // alpha buckets -> at most 6 fillStyle changes per frame

export function createStarfield({ seed = 1, count = 120, color = [210, 215, 255], maxAlpha = 0.55, sizeRange = [0.6, 1.6] } = {}) {
  const rng = makeRng(seed).fork('stars');
  const stars = Array.from({ length: count }, () => ({
    x: rng(),
    y: rng(),
    s: sizeRange[0] + (sizeRange[1] - sizeRange[0]) * Math.pow(rng(), 2),
    phase: rng() * Math.PI * 2,
    speed: 0.4 + rng() * 1.6,
    base: 0.25 + rng() * 0.75,
  }));
  const styles = Array.from({ length: LEVELS }, (_, i) => `rgba(${color[0]},${color[1]},${color[2]},${(((i + 1) / LEVELS) * maxAlpha).toFixed(3)})`);
  const buckets = Array.from({ length: LEVELS }, () => []);

  return {
    stars,
    draw(ctx, w, h, t = 0, intensity = 1) {
      if (intensity <= 0) return;
      for (const b of buckets) b.length = 0;
      for (const st of stars) {
        const tw = 0.5 + 0.5 * Math.sin(t * st.speed + st.phase);
        const a = st.base * (0.35 + 0.65 * tw * tw) * intensity;
        const lv = Math.min(LEVELS - 1, Math.floor(a * LEVELS));
        if (lv < 0) continue;
        buckets[lv].push(st);
      }
      for (let lv = 0; lv < LEVELS; lv++) {
        const list = buckets[lv];
        if (!list.length) continue;
        ctx.fillStyle = styles[lv];
        for (const st of list) ctx.fillRect(st.x * w, st.y * h, st.s, st.s);
      }
    },
  };
}
