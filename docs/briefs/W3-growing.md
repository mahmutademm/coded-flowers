# W3 — Bouquet II "Garden, Growing" (`src/scenes/bouquetGrowing.js`)

Read `docs/briefs/COMMON.md` first. Spec: §4 and §5.2 (follow closely). Reference feel:
`assets-src/reference/lily-py.png` (terminal lily with HUD).

## You own
`src/scenes/bouquetGrowing.js` only.

## Build
- Terminal aesthetic on black, mono font, HUD top-left (`lily.js`, `petals open k/6   flowers n/3   pollen N`,
  `letters 1,013`) and timer top-right `t 12.10s` (seconds since the section became active, i.e. since
  `start()`; 2 decimals). Labels #9aa0a6, numbers white. Keep the HUD inside safe margins on mobile.
- Three flowers grow one after another, staggered over p: pink-white lily, deep-red rose, peach tulip.
  Per flower sub-progress q: stem (cubic Bézier, arc-length reveal, slope chars `| / \ _ -`), leaves
  (easeOutBack unfurl, `( ) ~ - /\`), bloom (petals open one at a time, easeOutBack length, bud→open angle,
  late recurve), pollen (gold `. · * '` from anthers, simplex curl drift, fade). Rose = spiral r = a + bθ +
  rose curve r = R·|cos(2.5θ)|^0.5, dense `@ % & 8` center. Tulip = 3 cup petals, open slightly.
  Lily = reuse the §5.1 petal (core/geometry.js).
- Composition must work at 1440×900 and portrait 390×844 (e.g. staggered heights / overlapping on mobile).
  When all three are grown it should read as a small bouquet/garden, not three isolated diagrams.
- Phosphor glow on the bright layer only. WARNING: `shadowBlur` on thousands of `fillText` calls is very
  slow. Instead draw the bright glyphs to an offscreen layer and composite a blurred copy (downscale →
  upscale, or one `drawImage` with shadow) with 'lighter'.
- Time-based idle life: pollen drift, subtle flicker/sway. Scroll p drives growth (scrubbed, also backwards).
- HUD letters = count of non-space lit cells this frame, `toLocaleString('en-US')`.
- Reduced motion: show the grown garden for the current p with no sway; pollen static or very slow.
