# W2 — Bouquet I "Lilies in Letters" (`src/scenes/bouquetLetters.js`)

Read `docs/briefs/COMMON.md` first. Spec: §4 and §5.1 (follow them closely). Reference feel:
`assets-src/reference/ascii-lily-bouquet.png`.

## You own
`src/scenes/bouquetLetters.js` only.

## Build
- 7–9 lilies in a dome-shaped bouquet with a green leafy base; crimson red, hot pink, peach/salmon,
  white-cream, golden yellow. Use `lilyFlower`, `petalUV`, `leafBladePoints`, `fitBBox`, `buildOwnerMap`
  from core/geometry.js and `GlyphGrid`/`GlyphBatch`/`CellParticles` from core/glyphGrid.js.
- Per-cell shading exactly as §5.1 (t/d, throat→tip color, brightness → ramp glyph, midrib `| ! i`, edge
  darkening, freckles, ±8% lightness jitter). Stamens with anthers, stems, leaves.
- Fit to ~80% of the viewport; must look great in portrait 390×844 too (consider a taller layout there).
- p 0–0.55 assemble: particles-as-cells from scattered positions, delay = normalized distance from the
  bouquet center × 0.35 (blooms outward). NOTE: main.js shows your p = 0 state while the intro title scrolls
  away on top, so at p ≈ 0 the scattered characters should be sparse/dim enough not to fight the title
  (e.g. alpha ramps up as they travel).
- p 0.55–1 hold: shimmer (2–4% cells/frame, ±3 ramp steps), gentle 3D-ish sway (re-rasterize a flower's
  bbox at ~15 fps with simplex offset · 3 px), starfield ~120 dots. Static base + live overlay.
- Reduced motion: settled bouquet, no assemble/sway/shimmer (a simple fade-in with p is fine).
- Perf: bake the settled frame; during assembly draw particles with GlyphBatch (bucketed fillStyle).
