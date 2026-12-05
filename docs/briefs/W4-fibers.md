# W4 — Photo pipeline + Transition + Bouquet III

Read `docs/briefs/COMMON.md` first. Spec: §5.3, §5.4 (follow closely), plus the "Transition ↔ Bouquet III
handoff" and "Finale ↔ Bouquet III" notes in docs/ARCHITECTURE.md. Reference feel:
`assets-src/reference/coding-virtual-flowers.png` (glowing white hair-like filaments on every petal edge,
painterly fibers, faint horizontal streaks on black). This is the hardest, most important effect.

## You own
`scripts/prepare-photos.mjs`, `assets-src/photos/*`, `public/photos/*`, `src/scenes/photoToAscii.js`,
`src/scenes/bouquetFibers.js`, `CREDITS.md` (photo section).

## Photos
- Owner photo: `assets-src/photos/Sunlit_Pink_Stargazer_Lily_Bouquet.webp` (1254², pink stargazers in a
  glass vase on a bright warm-beige room background). Use it as the main source.
- The background must become pure black. Hard part: white petal margins vs a cream wall, so simple
  saturation thresholds will eat petal edges. Options: color-distance from a background model + border
  flood fill + morphology + feathered alpha; or an offline ML background remover in a throwaway dir (e.g.
  `@imgly/background-removal-node`; say so if you install anything). Crop out the vase/table if it reads better.
  The cut-out quality decides the filament effect, so check it visually.
- Optionally source 1–2 more stargazer photos (dark backgrounds preferred) to strengthen the composition or
  the transition: Wikimedia Commons (API via curl) or Pexels/Unsplash. Allowed licenses: CC0 / public domain /
  CC BY / CC BY-SA / Pexels / Unsplash license. Never Pinterest or unlicensed images, never frames from the
  reference videos. Record every source URL, author and license in CREDITS.md.
- `scripts/prepare-photos.mjs` (sharp): originals in `assets-src/photos/` → long edge 1600, WebP q≈82,
  black background → `public/photos/`. Must be re-runnable (`npm run photos`).

## Bouquet III (`bouquetFibers.js`)
Spec §5.4: runtime analysis once (~700 px wide: luminance, blur, Sobel, mask, edges), glow base (no
`ctx.filter`: Safari < 18 lacks it; blur by downscale/upscale or bake a blurred variant offline), baked
interior fibers along edge tangents, edge filaments (outward normals ±25°, quadratic, 'lighter', budgets
10–14k desktop / 4–6k mobile, tips sway simplex(t·0.6,id)·2 px, batched Path2D by alpha bucket ≈ 6–8
strokes/frame), motion streaks, vignette, scroll mapping, auto-halve strands if >22 ms for 60 frames.
p = 0 must already show glow base + fibers (dimmer is fine) because it sits under the transition.
Export `preload()` that starts fetching/decoding the photos (main.js calls it during the gate). Make it look
like the reference: luminous, delicate, hairy edges, rich magenta.

## Transition (`photoToAscii.js`)
Spec §5.3. Use the SAME image + SAME layout/transform as Bouquet III so each ASCII cell resolves into the
fiber render exactly underneath it (share the layout between your two files, e.g. a small exported helper
in bouquetFibers.js or via `shared.getScene('fibers')`). Unresolved cells: colored glyph over opaque black.
Resolved cells: transparent. Noise-ordered sweep with optional scramble before settling. p = 1 → fully
transparent. Fade the transition's own glyph layer in at p ≈ 0 from Bouquet II (main.js already crossfades
the layer opacity over the first 10%).

Verify `--scene transition` (renders fibers underneath) and `--scene fibers` at p 0, 0.2, 0.5, 0.8, 1 at
both viewports, plus `--live --perf 4` for fibers.
