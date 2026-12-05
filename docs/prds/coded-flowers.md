# Coded Flowers: owner's spec (source of truth)

Read together with `docs/ARCHITECTURE.md`, which records the lead's implementation decisions
(fixed stage instead of per-section pins, solo harness, ownership). Where they differ, ARCHITECTURE.md wins.

## 0. Mission

Build a single-page website that's a love gift made of code. As the visitor scrolls, three bouquets of code-drawn flowers appear back to back. Each bouquet uses a different rendering technique. After the last bouquet, the flowers dissolve and one line appears:

> None of these flowers come close to *your* beauty.

(Use this exact wording. Put *your* in italics.)

Majestic classical music plays in the background the whole time (owner-supplied: `public/audio/music.mp3`).

Visual references (owner's screenshots in `assets-src/reference/`, never shipped, never copy frames/code):

- "ASCII Lily Bouquet" (`ascii-lily-bouquet.png`): a bouquet of lilies (red, pink, peach, white, yellow) drawn with thousands of tiny colored monospace characters on a black canvas with faint star dots. Source normalizes flower point-sets to the canvas (xmin/ymin/xmax/ymax bounding box).
- `lily.py` (`lily-py.png`): terminal-style animation. A green ASCII stem grows, then a pink-white lily opens petal by petal. Gold pollen floats around it. HUD reads `petals open 6/6 · flowers 1/3 · pollen 40 · letters 1,013 · t 12.10s`.
- "Coding virtual flowers" (`coding-virtual-flowers.png`): magenta stargazer lilies that look photographic but have glowing white hair-like filaments along every petal edge, painterly fiber texture, and faint horizontal motion-streak lines on black.

Recreate the techniques and the feel. Don't copy frames, code or audio from those videos.

## 1. Hard requirements

- Static site: Vite + vanilla JavaScript (ES modules), plain CSS, GSAP + ScrollTrigger. No React, no heavy 3D engine.
- Every flower is rendered live on `<canvas>`. No pre-rendered videos of the flowers.
- Sections play back to back while scrolling: gate, intro, Bouquet I, Bouquet II, transition, Bouquet III, finale.
- Music starts on the first tap/click and loops. It can be muted, and it swells at the finale.
- Works on desktop Chrome, Safari and Firefox, and on mobile Safari and Chrome (portrait). Responsive, honest performance budgets (§8).
- Respects prefers-reduced-motion.
- Deployed to a working Vercel production URL from a GitHub repo.

## 2. Experience storyboard

Scroll progress p ∈ [0,1] drives each scene's main animation. Small time-based "idle life" keeps running on top: shimmer, sway, twinkle, drifting pollen.

| # | Section | Scroll length | What happens |
|---|---|---|---|
| 0 | Gate (fixed overlay) | — | Black screen with tiny twinkling stars. Centered serif-italic line: "put your sound on — tap to open" and a small pulsing ✿ built from characters. Click/tap unlocks audio, fades the overlay out over 1.2 s and enables scrolling (overflow:hidden on body until then). |
| 1 | Intro | 100vh (not pinned) | Large serif title, mixed roman/italic: "I tried to find you flowers…" then next line "so I wrote some." A small "scroll" hint built from ASCII. |
| 2 | Bouquet I — "Lilies in Letters" | 250vh | 0–0.55: thousands of characters fly in from scattered random positions and assemble into the bouquet. 0.55–1: bouquet holds, characters shimmer (random glyph swaps), gentle 3D-ish sway. A title card fades in at the bottom: *bouquet i — lilies in letters*. |
| 3 | Bouquet II — "Garden, Growing" | 300vh | Terminal aesthetic with HUD. Three flowers grow one after another (flowers 1/3 → 3/3): stem draws upward, leaves unfurl, petals open one at a time, then pollen drifts. HUD counters update live. |
| 4 | Transition | 120vh | A real lily photo appears as colored ASCII and resolves cell by cell into the fiber render of Bouquet III. |
| 5 | Bouquet III — "Real Lilies, Rewritten" | 250vh | Photo-based stargazer lilies. Glowing white filaments grow out of every petal edge as p increases, fiber texture fades in, horizontal light streaks sweep slowly. Hairs sway with noise. |
| 6 | Finale | 200vh then free | Flowers break into drifting characters falling like petals. Final line assembles letter by letter with scramble-resolve. Music swells (gain 0.7 → 1.0 over 4 s). After it resolves: a soft ♡ made of characters and a tiny "replay" link back to the top. |

Between scenes, crossfade the canvases (opacity 0→1 over the first 10% of the incoming section) so nothing ever pops in.

## 3. Scene contract

```js
// scenes/*.js
export function createScene(canvas, { seed, isMobile, reducedMotion, shared }) {
  return {
    init: async () => {},        // load images, precompute geometry/strokes
    resize: (w, h, dpr) => {},   // rebuild grid/buffers
    setProgress: (p) => {},      // 0..1 from ScrollTrigger (scrubbed)
    tick: (tSeconds, dt) => {},  // idle animation; called only while active
    start: () => {}, stop: () => {},
    destroy: () => {},
  };
}
// optional: export function preload() {}  // main.js calls it during the gate (e.g. fetch photos)
```

main.js owns one requestAnimationFrame loop and calls tick only on visible scenes. Use a seeded RNG everywhere (core/noise.js) so the bouquets look identical on every load.

## 4. Shared technique — glyph-grid renderer (core/glyphGrid.js, already built)

- Fonts: self-hosted JetBrains Mono + Instrument Serif via @fontsource. `await ensureFonts()` before measuring.
- Cell size: `cw = measureText('M').width`, `ch = fs * 1.15`; fs ≈ 11px desktop, 7–8px mobile. cols = floor(W/cw), rows = floor(H/ch). Characters are taller than wide: correct the aspect when mapping images onto the grid (geometry tested at cell centers in pixel space is already correct).
- HiDPI: backing = CSS size × min(devicePixelRatio, 2), ctx.scale(dpr, dpr).
- Ramp (sparse → dense): `.'`^",:;Il!i><~+_-?][}{1)(|/tfjrxnuvczXYUJCLQ0OZmwqpdbkhao*#MW&8%B@$`. On black, brighter = denser.
- Color batching: quantize cell RGB into ~48–64 buckets, one fillStyle per bucket. Never set fillStyle per cell.
- Static base plus live overlay: bake the settled state offscreen once; each frame drawImage(base) then redraw only animating cells (shimmer ≈ 2–4% of cells per frame, plus cells in motion).
- Particles-as-cells: start (x,y), target (x,y), delay, char, color. Position = lerp(start, target, easeOutCubic(clamp((p − delay) / 0.45))). Float coords while moving; snap to grid once landed.

## 5. Bouquet techniques

### 5.1 Bouquet I — "Lilies in Letters" (procedural ASCII bouquet)

Look: 7–9 lilies in a dome-shaped bouquet with a green leafy base. Colors: crimson red, hot pink, peach/salmon, white-cream and golden yellow. Black background with sparse twinkling star dots.

Geometry (core/geometry.js has `lilyPetalPoints`, `petalUV`, `lilyFlower`, `leafBladePoints`, `fitBBox`, `buildOwnerMap`):

- Lily petal = lanceolate polygon in local coords, base (0,0), tip (0,−L). Half-width w(t) = W · sin(π · t^0.8) · (1 − 0.15t). Recurve: x += curl · L · t³ and y += back · L · t⁴. ~40 points per side.
- Lily flower = 6 petals 60° apart: 3 broader inner petals in front, 3 narrower outer sepals behind. Perspective tilt (scale local y by cos(tilt), own facing angle per flower) so the bouquet doesn't look flat. Random L, W, curl, rotation, tilt from the seeded RNG.
- Stamens: 6 thin curved lines from the center with anther blobs at the tips, in chars like `' | / \ o *` in amber/brown.
- Leaves and stems: long blade polygons and quadratic-curve stems in greens (#2f7d32 → #8bc34a), fanned out at the bottom.
- Normalize all point-sets with a bounding box, fit centered into ~80% of the viewport.

Rasterize (painter's algorithm, back to front) with ray-casting point-in-polygon at each cell center, per-polygon bbox reject, cell → owner map precomputed once per resize.

Shading per cell:
- t = normalized distance along the petal (base→tip), d = distance from the midrib (0 center, 1 edge).
- Color = mix(throatColor, tipColor, smoothstep(0.1, 0.8, t)). Throat pale yellow-white, tip = flower's main color.
- Brightness = 0.55 + 0.45 · (1 − d²), slight darkening at the very edge (d > 0.85) to outline each petal. Brightness picks the glyph. Midrib cells (d < 0.08) use `| ! i`.
- Stargazer freckles: t ∈ [0.15, 0.55] where noise(x,y) > 0.72 → dark crimson `•` or `.`.
- ±8% random lightness jitter per cell.

Animation: particles-as-cells assemble (delay = normalized distance from bouquet center × 0.35, blooms outward from the middle). Idle sway: shift each flower by simplex(t·0.2, flowerId) · 3px and re-rasterize only that flower's bbox at ~15 fps. Shimmer = random glyph swaps within ±3 ramp steps. Starfield ~120 dim dots (core/starfield.js).

### 5.2 Bouquet II — "Garden, Growing" (terminal-style growth animation)

Look: terminal window. Mono font, black background, slight phosphor glow (ctx.shadowBlur = 6 on the bright layer only). HUD top-left: `lily.js`, then `petals open 6/6   flowers 1/3   pollen 40`, then `letters 1,013`. Top-right: timer `t 12.10s`. Mixed garden: a pink-white lily, a deep-red rose and a peach tulip, growing one after another (flowers 1/3 → 2/3 → 3/3).

Growth timeline per flower (sub-progress q remapped from section progress, staggered):
- Stem (q 0–0.3): cubic Bézier from the base upward, revealed by arc length s ≤ q/0.3. Char from local slope: near-vertical `|`, leaning right `/`, leaning left `\`, near-horizontal `_` or `-`. Green, brightness varying along the stem.
- Leaves (q 0.2–0.45): 2–3 leaves unfurl from stem nodes, scale from 0 with easeOutBack, filled with `( ) ~ -` and `/\` in lighter greens.
- Bloom (q 0.4–0.85): petals open one at a time (HUD `petals open k/6`). Petal length L · easeOutBack(qi); angle rotates from closed bud (near vertical, overlapping) to open angle; recurve added late.
  - Lily: reuse the §5.1 petal.
  - Rose: concentric petals from polar spiral r = a + bθ, plus scalloped outer petals from rose curve r = R · |cos(kθ)|^0.5 at k = 2.5. Dense `@ % & 8` in the center, lighter chars outside.
  - Tulip: 3 cup-shaped petals (ellipse halves with pointed tips) that open slightly as they rise.
- Pollen (q 0.6–1): gold particles (`. · * '`) spawn at the anthers, drift up/outward with simplex-noise curl and slight fade. Counted in the HUD.

HUD: letters = count of non-space lit cells this frame, `toLocaleString()`. t = seconds since the section became active, 2 decimals. Plain fillText, dim gray #9aa0a6 labels, white numbers.

### 5.3 Transition — photo → colored ASCII

- Draw the lily photo onto an offscreen canvas at grid resolution (cols × rows, aspect-corrected). getImageData once.
- Per cell: average color → luminance 0.2126R + 0.7152G + 0.0722B → glyph from the ramp, filled with the cell's own color.
- With p, cells "resolve" in a noise-ordered sweep: each cell crossfades from glyph to the fiber render underneath (Bouquet III's canvas sits below). Optionally scramble glyphs before they settle.

### 5.4 Bouquet III — "Real Lilies, Rewritten" (photo → glowing filament render)

Input prep (`scripts/prepare-photos.mjs`, offline with sharp): 2–3 photos of magenta/pink stargazer lilies. Resize to long edge 1600, WebP q≈82 to `public/photos/`. If the background isn't dark, darken it (threshold mask / offline background removal), composite onto pure black. Arrange 2–3 lilies into a bouquet composition (runtime transforms or offline composite).

Runtime analysis (once, offscreen at ~700 px wide): luminance → 1-px Gaussian blur → Sobel gx, gy, magnitude m, direction θ. Mask = brightness above background threshold. Edge pixels = mask pixels with m > T_edge.

Layers, back to front:
1. Glow base: photo blurred (14px) at 35% alpha, then sharp photo at 85% alpha.
2. Interior fibers: 12–20k interior points; short stroke (6–14 px) along the edge tangent (θ + 90°). Color = sampled pixel ±10% lightness, lineWidth 0.8–1.4, alpha 0.35–0.6. Bake once offscreen.
3. Edge filaments (signature): for edge pixels (probability ∝ m) spawn a strand starting on the edge, pointing outward along the gradient normal (flip if it points into the mask), ±25° noise. Length 5–22 px × growth(p). Quadratic Bézier with a noise-bent control point. Near-white tinted 15% toward the local petal color, alpha 0.25–0.7, lineWidth 0.5–1.0, `globalCompositeOperation = 'lighter'`. Budget 10–14k strands desktop, 4–6k mobile. Each frame offset every tip by simplex(t·0.6, id) · 2px. Batch into a few Path2Ds by alpha bucket: ~6–8 stroke() calls per frame.
4. Motion streaks: 60–120 long thin horizontal lines (40–500 px) at random rows crossing the flowers, color sampled where they cross a petal (gray-white off-flower), alpha 0.04–0.14, 'lighter'. Drift sideways 0.2–1 px/frame, wrap around.
5. Optional vignette.

Scroll mapping: p 0–0.25 glow base up (handing off from the ASCII transition). p 0.15–0.6 filaments grow 0 → full. p 0.3–0.7 streaks fade in. p 0.7–1 hold with idle sway, then hand off to the finale.

Fallback: if frame time stays above 22 ms for 60 consecutive frames, halve the strand count automatically.

### 5.5 Finale — dissolve and the line

- Dissolve: take Bouquet III's current frame, sample it into lit grid cells, turn the cells into falling-petal particles: gravity 20–40 px/s², horizontal sway sin(t + phase) · 12px, slow rotation (swap glyphs as they "turn"), fade over 3–5 s.
- The line: "None of these flowers come close to your beauty." Instrument Serif, clamp(2.2rem → 5.5rem), cream #f6efe4, *your* italic, `text-shadow: 0 0 24px rgba(255,105,180,.35)`. Scramble-resolve: each letter cycles random glyphs for 300–700 ms then locks, staggered left to right over ~2.5 s. DOM `<h2>` with aria-label = full sentence.
- Music swell: at finale start, gain 0.7 → 1.0 over 4 s.
- After 2 s: a small ♡ assembled from characters and a "replay ↺" link (scrollTo(0), re-arm scenes).

## 6. Scroll orchestration

See ARCHITECTURE.md (fixed stage + tracks, scrub: 1, lazy init within 1 viewport, refresh after fonts and debounced 200 ms resize). Optional Lenis on desktop only.

## 7. Music (audio.js)

- Track at `public/audio/music.mp3` (present). If missing: silent fallback, site still runs.
- Create/resume AudioContext inside the gate's click handler; MediaElementSource → GainNode → destination; 3 s fade-in to 0.7; `swell(to=1, secs=4)`.
- All fades through the GainNode, never audio.volume (iOS ignores it).
- Mute: fixed bottom-right button (♪ / ♪̸, 44×44 px), ramps gain to 0 or back over 0.4 s, aria-pressed.
- visibilitychange: pause when hidden, resume when visible (only if it was playing).
- If play() rejects, keep the gate visible and show "tap again".

## 8. Budgets

- 60 fps desktop, ≥ 30 fps mid-range phone. Only the active scene ticks, one rAF loop, never getImageData per frame.
- Grid density: ~11 px desktop, ~7–8 px mobile. Strand budgets per §5.4. DPR cap 2.
- prefers-reduced-motion: no assemble, sway or scramble. Each bouquet shows its settled frame with a simple fade; finale line fades in.
- Lighthouse mobile: Performance ≥ 85, Accessibility ≥ 95. Zero console errors.
- Canvases role="img" + descriptive aria-label. Mute button aria-pressed.
- Meta: title "for you ✿", description, theme-color #000, og:image (Bouquet I screenshot, made in QA).
- Body background pure black everywhere.

## 11. Acceptance checklist

- [ ] Gate unlocks the music on first tap; loops with a 3 s fade-in. Mute works. Audio pauses when the tab is hidden.
- [ ] Three distinct bouquets back to back: I procedural ASCII lilies with assemble + shimmer, II terminal growing garden with live HUD, III photo-based lilies with glowing edge filaments + fiber texture + light streaks.
- [ ] Photo → ASCII → fiber transition is seamless, no blank frames between any sections.
- [ ] Finale line reads exactly "None of these flowers come close to your beauty.", scramble-resolves, music swells.
- [ ] Looks great at 1440×900 and 390×844; reduced-motion works.
- [ ] §8 performance + accessibility budgets met, zero console errors.
- [ ] GitHub repo exists, Vercel production URL live, pushes to main auto-deploy.
- [ ] CREDITS.md lists photo and music sources.
