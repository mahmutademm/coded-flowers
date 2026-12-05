# Architecture + working rules (lead's decisions)

## Stage, tracks, progress

- All scene canvases are stacked in the fixed `#stage` (100vw × 100svh). DOM order = z order:
  `letters`, `growing`, `fibers`, `transition`, `finale`, then title cards and `#finale-ui`.
- The scrolling `<main>` holds the intro and one empty `.track` per scene (`#t-<key>`). Track height =
  scroll length from `SCENES` in `src/main.js` (letters 250, growing 300, transition 120, fibers 250,
  finale 200, then a 100svh tail so the finale can reach p = 1 and stay "free").
- This replaces per-section `pin: true`: the stage is always pinned, so there is no slide between
  sections and the transition can sit directly on top of Bouquet III. Progress p for a scene is the
  scrubbed (`scrub: 1`) progress of its track from `top top` to `bottom top`.
- Crossfade: a layer fades in over the first 10% of its own track; the previous layer is hidden once the
  incoming one is fully opaque. Bouquet I also pre-fades while the intro scrolls away (it shows its p = 0
  state, scattered characters).
- **Transition ↔ Bouquet III handoff:** once the transition layer is opaque, the fibers layer is made
  visible *underneath* it and ticks, with `fibers.setProgress(0)`. The transition canvas must draw
  unresolved cells over opaque black and clear resolved cells to transparent, so Bouquet III shows through.
  Therefore **Bouquet III at p = 0 must already show its glow base + fiber texture** (no filaments yet,
  maybe dimmer); its p 0–0.25 "glow base up" ramps from that handoff level to full. At transition p = 1
  every cell is resolved.
- **Finale ↔ Bouquet III:** the finale gets `shared.getScene('fibers')` / `shared.canvases.fibers` to
  sample Bouquet III's current frame for the dissolve. The fibers layer is hidden once the finale layer is
  opaque (10% into the finale track).
- Only visible layers tick (`start()`/`stop()` on visibility change). One rAF loop in main.js.
- Lazy init: a scene's `init()` + `resize()` runs when its track is within one viewport. Transition and
  finale also pull in fibers. Letters initializes during the gate. Optional `export function preload()`
  is called during the gate.

## Scene options

`createScene(canvas, { seed, isMobile, reducedMotion, shared })`
- `seed`: project seed (`DEFAULT_SEED` in core/noise.js). Derive with `makeRng(seed).fork('label')`.
- `isMobile`: width ≤ 760 or coarse pointer ≤ 1100. Use for density/budgets.
- `reducedMotion`: no assemble/sway/scramble; show the settled frame (still respond to p for fades).
- `shared.canvases.<key>`, `shared.getScene(key)`, `shared.ensureScene(key)`.

Render in `tick()`; `setProgress()` should only store p (it can be called many times per frame).
`resize(w, h, dpr)` receives CSS px and DPR already capped at 2 — use `setupCanvas()` from core/glyphGrid.js.

## Core modules (built in Phase 0; ask the lead before changing them)

- `core/noise.js`: `mulberry32`, `hashSeed`, `makeRng(seed)` (`range/int/pick/gauss/fork`), `makeNoise(seed)` (`n2/n3/fbm2/n01`), `DEFAULT_SEED`.
- `core/ease.js`: `clamp01`, `lerp`, `seg(v,a,b)` (sub-range → 0..1), `smoothstep`, easings incl. `easeOutCubic`, `easeOutBack`.
- `core/color.js`: hex/rgb/hsl, `mixRgb`, `shiftLightness`, `luminance`, `Quantizer` (median cut, cached nearest).
- `core/geometry.js`: `Affine`, `makePoly`, `inPoly`, `buildOwnerMap` (painter's, bbox-culled), `lilyPetalPoints`, `petalUV` (screen → t,d), `lilyFlower`, `leafBladePoints`, Bézier + `sampleCurve`/`pointAtLength`, `roseCurve`, `spiralCurve`, `fitBBox`, `slopeChar`.
- `core/glyphGrid.js`: `RAMP`, `ensureFonts`, `setupCanvas`, `createLayer`, `defaultFontSize`, `GlyphGrid` (configure/set/quantize/draw/bake/drawBase/litCount, coordinates), `GlyphBatch`, `CellParticles`.
- `core/starfield.js`: `createStarfield({seed,count})` → `draw(ctx,w,h,t,intensity)`.

If a workstream needs a core change, prefer a local helper inside its own scene file. If a core change is
truly needed, say so in your final message instead of editing core (other agents depend on it).

## Ownership (Phase 1) — never edit files you don't own

| WS | Owns |
|---|---|
| W1 Shell | `index.html`, `src/main.js`, `src/audio.js`, `src/styles.css`, `src/scenes/finale.js`, `public/og.png`, `README.md` |
| W2 Bouquet I | `src/scenes/bouquetLetters.js` |
| W3 Bouquet II | `src/scenes/bouquetGrowing.js` |
| W4 Photos + Transition + III | `scripts/prepare-photos.mjs`, `public/photos/*`, `assets-src/photos/*`, `src/scenes/photoToAscii.js`, `src/scenes/bouquetFibers.js`, `CREDITS.md` |

Do not run `git commit` (the lead commits). Do not run `npm install` for new packages without saying so in
your final message (dependencies are shared); `sharp`, `playwright`, `vite`, `gsap`, `simplex-noise` are installed.

## Checking your work in a browser

`scripts/shot.mjs` starts its own Vite server on a free port (parallel-safe) and drives headless Chromium:

```bash
node scripts/shot.mjs --scene letters --p 0,0.3,0.6,1 --t 3           # deterministic (?solo&freeze), both viewports
node scripts/shot.mjs --scene letters --p 0.8 --live --t 2 --perf 4    # live loop + frame/tick timing
node scripts/shot.mjs --scene transition --p 0.5                       # transition solo also renders fibers underneath
node scripts/shot.mjs --scene fibers --p 1 --rm                        # reduced motion
node scripts/shot.mjs --flow 0,0.2,0.4 --vp mobile                     # full page (?skipgate), scroll fractions
node scripts/shot.mjs --scene growing --p 0.5 --out shots/w3           # use your own --out folder
```

Screenshots land in `shots/` (gitignored); look at them (they're PNGs). The script exits 1 and prints
any console errors. Viewports: desktop 1440×900 @1x, mobile 390×844 @2x. Chromium's system libraries live
in `~/.local/pwlibs` and `scripts/browser.mjs` sets `LD_LIBRARY_PATH` — use `launchBrowser()` from it in
any Playwright script you write. `?freeze` steps `tick()` at 30 fps from 0 to t seconds before the shot,
so time-based effects are deterministic.

Note: headless Chromium uses software rendering, so perf numbers there are pessimistic; treat them as
relative, and aim for tick ≤ 8 ms desktop in headless.

## Browser compatibility notes

- `ctx.filter` (e.g. `'blur(14px)'`) is NOT supported in Safari < 18 — blur by drawing to a small canvas
  and scaling back up (or offline in prepare-photos), or feature-detect and fall back.
- `OffscreenCanvas` is fine in modern Safari, but `createLayer()` uses a detached `<canvas>` to be safe.
- Use `svh` units, not `vh`, for full-screen elements.
