// Bouquet III — Real Lilies, Rewritten  (W4 owns this file; spec §5.4)
// STUB: implements the scene contract with a placeholder so the page runs end to end.
//
// Scene contract (main.js calls these):
//   init()               async, once (lazy, ~1 viewport before the section). Load/precompute here.
//   resize(w, h, dpr)    CSS px size of the full-viewport canvas + capped DPR. Rebuild buffers.
//   setProgress(p)       0..1 scrubbed scroll progress. Store it; render in tick().
//   tick(t, dt)          every rAF while the layer is visible. t = seconds since page load.
//   start() / stop()     layer became visible / hidden.
//   destroy()
// Options: { seed, isMobile, reducedMotion, shared }
//   shared.canvases.<key>  all scene canvases; shared.getScene(key); shared.ensureScene(key)
import { setupCanvas } from '../core/glyphGrid.js';
import { createStarfield } from '../core/starfield.js';

export function createScene(canvas, { seed, isMobile, reducedMotion, shared }) {
  let ctx = null, w = 0, h = 0, p = 0;
  const stars = createStarfield({ seed });
  return {
    init: async () => {},
    resize: (W, H, dpr) => {
      w = W; h = H;
      ctx = setupCanvas(canvas, w, h, dpr);
    },
    setProgress: (v) => { p = v; },
    tick: (t) => {
      if (!ctx) return;
      ctx.fillStyle = '#000';
      ctx.fillRect(0, 0, w, h);
      stars.draw(ctx, w, h, reducedMotion ? 0 : t);
      ctx.fillStyle = '#f6efe4';
      ctx.font = '400 22px "JetBrains Mono", monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('Bouquet III — Real Lilies, Rewritten', w / 2, h / 2 - 16);
      ctx.fillStyle = '#9aa0a6';
      ctx.fillText('stub · p ' + p.toFixed(3), w / 2, h / 2 + 18);
    },
    start: () => {},
    stop: () => {},
    destroy: () => {},
  };
}
