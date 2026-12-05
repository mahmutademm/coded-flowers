# Coded Flowers: independent design and accessibility review

## Context
This is a read-only review of the love-gift scroll site, done after QA (`docs/qa-report.md`). No project files were changed.

Sources:
- the PRD, ARCHITECTURE.md and the QA report
- every shot in `qa/shots/` (flow, gate and rm, both viewports, contact sheets 2 and 3)
- the owner's references in `assets-src/reference/`
- `index.html`, `src/styles.css`, `src/main.js` and parts of `src/scenes/finale.js`

Contrast ratios come from real pixels in the QA shots. Text color is the brightest 1% of a region; background is the darkest 10%. The WCAG formula was run in a sharp script in the scratchpad.

QA defects are skipped here because other agents are fixing them: Lighthouse flake, og.png, the intro→I dead gap, the finale dissolve jump, card collisions, the I→II dip, Bouquet I perf, and the Bouquet II lily.

## Findings (most impactful first)

1. **The finale line jumps up about 97 px when the ♡ and replay appear.** This happens at the climax.
   - Files: `src/styles.css` (`.finale-ui` uses `place-content:center`; `.finale-after[hidden]{display:none}`) and `finale.js` (`afterEl.hidden = false`).
   - Evidence: the line's top is at y≈365 in `flow-desktop-finale-p55` and y≈268 in `p97`. The grid re-centers once `.finale-after` takes up space.
   - Fix: reserve the space from the start. Keep `.finale-after` in layout with `visibility:hidden; opacity:0` instead of `display:none`. Or position it absolutely under the line (`top: 100%` of a wrapper around the line).

2. **The line resolves on top of the densest part of the dissolve, so it can't be read while it forms.**
   - Evidence: `flow-desktop-finale-p30` and `flow-mobile-finale-p30`.
   - The scramble glyphs (`.ch::after`: pink mono, 0.46em) look the same as the falling particles. On mobile the second line reads as "co  c$0 \5 -<".
   - Files: `finale.js` (`LINE_AT = 1.1`, `DISSOLVE = 2.6`, the "soft warm glow") and `styles.css` (`.finale-line .ch::after`).
   - Fix:
     - Start the line after most cells have left: `LINE_AT` ≈ 2.2–2.4 s.
     - Or draw a stronger radial dark scrim behind the line box in `tick`, e.g. `rgba(0,0,0,.55)` ellipse.
     - Make the scramble glyphs cream at about 0.45 opacity, so they read as "the sentence forming" and not as more debris.

3. **Reduced motion: the finale line fades in over the still-bright Bouquet III.**
   - Evidence: `rm-mobile-finale-p5`. The line sits on pink and white petals. Cream on petal pink is about 3.5:1. Against the white filament edges it is about 1.1:1, so it fails WCAG 1.4.3.
   - File: `finale.js`. In reduced motion, `snapAlpha = 1 − seg(el, 0.2, 1.8)`, but the line fade starts at once (`lineDoneAt = 1.6 − LINE_AT`).
   - Fix: hold the line's `is-in` until `snapAlpha < 0.2` (el ≈ 1.5 s), or make the snapshot fade faster (0.2→0.9 s).
   - Also: `.finale-after.is-in` still runs the `after-in` translateY. Add it to the reduced-motion blocks in `styles.css`.

4. **The ♡, which is the emotional sign-off, is tiny and faint.**
   - At 8 px mono it is about 110×95 px on desktop, around 1% of the viewport.
   - The fill cells are at 0.5 opacity. Mid-fade it samples at 1.6:1 (`gate-desktop-4-finale-after`), where it is nearly invisible.
   - The cusp has a stray `**` at the top center (`rm-mobile-finale-line`, row 3).
   - Files: `styles.css` (`.finale-heart`) and `finale.js` (heart builder, `R=12, C=23`).
   - Fix:
     - Use `font-size: clamp(9px, 1vw, 13px)` and fill opacity 0.7.
     - Shorten the transition delays so it reads as a whole within about 1 s.
     - Clamp the cusp rows so the two lobes meet cleanly.

5. **Bouquet III filaments do not match the reference.** They read as a frosty fur rim on the outer silhouette only.
   - The reference has fine, long, glowing hairs along every petal edge, including where petals overlap. Its horizontal streaks are clearly visible.
   - Ours: no hairs on the inner petal edges, and the streaks are almost invisible (`flow-desktop-fibers-p97` compared with `coding-virtual-flowers.png`). White hairs on the photo's white petal rims also blend into the rims.
   - File: `src/scenes/bouquetFibers.js`.
   - Fix:
     - Run Sobel on chroma (or the max of the per-channel RGB gradients), not only luminance, so petal-over-petal edges are found.
     - Lower `T_edge` inside the mask and cap the silhouette strands per area.
     - Make strands 10–30 px long and 0.4–0.8 px wide, tinted 25–35% toward the petal color.
     - Raise streak alpha to 0.08–0.22, with about 10% brighter "hero" streaks.

6. **The photo→ASCII reveal doesn't read as lilies.**
   - Evidence: `flow-desktop-transition-p10` and contact sheet 3, rows 1–2.
   - For about 50 svh the ASCII is a dim, even field of dense alphanumerics. The flower shapes are lost and the colors are muddy. This is meant to be the "photo becomes code" moment.
   - File: `src/scenes/photoToAscii.js`.
   - Fix:
     - Stretch luminance contrast inside the mask (5th–95th percentile) before the ramp lookup, with gamma about 0.8.
     - Brighten and saturate the cell colors (lightness ×1.3, with a floor).
     - Render background cells as spaces.
     - Hold a fully bright ASCII frame for p 0–0.2 before the sweep starts.

7. **Late in the sweep, unresolved transition cells punch black boxes into the bouquet.**
   - Evidence: `flow-desktop-transition-p70`, the stem area and bottom right (about x 600–990, y 650–800). The opaque black cell backgrounds read as holes in the Bouquet III render.
   - File: `photoToAscii.js`.
   - Fix: give the cell background the same alpha as the cell's glyph and color strength. Make cells outside the photo mask transparent from p = 0. Make sure the last 10% of cells resolve by about p 0.9.

8. **Bouquet I versus its reference: there are black voids at the center, and every lily is a flat face-on star.**
   - Evidence: `flow-desktop-letters-p80`, a void near (700–790, 420–480). `flow-mobile-letters-p80` has voids near y 700–760 and 1050.
   - The reference is a dense, overlapping dome of recurved lilies with no gaps.
   - File: `bouquetLetters.js`.
   - Fix: paint a back layer of leaves, buds or filler over the bouquet hull before the flowers. Pull the flower centers about 8% toward the centroid. Give 2–3 lilies a strong tilt (side or trumpet view).
   - W3 just reworked this scene, so treat this as owner-judgment.

9. **Mobile Bouquet III is cropped on both sides while about 45% of the screen height is empty.**
   - Evidence: `flow-mobile-fibers-p97`. Petals are cut at x=0 and x=390. The bands from 0 to about 180 px and from about 600 to 844 CSS px are black.
   - The transition grid has the same framing (`flow-mobile-transition-p10`).
   - Files: `bouquetFibers.js` (portrait fit) and `photoToAscii.js` (same transform).
   - Fix: in portrait, fit to about 0.94 of the width and sit slightly above center. Or use a portrait-specific arrangement that is taller than wide.

10. **The Bouquet II title card is fully on screen for only about 15 svh.**
    - In `src/main.js`, `CARD_TIMING.growing = [0.84,0.9,0.95,0.99]`, so it is fully visible only for p 0.90–0.95 of 300 svh.
    - For comparison, the letters card gets about 65 svh and the fibers card about 37 svh. Most viewers will miss Bouquet II's name.
    - Fix: `[0.76,0.82,0.95,0.99]` gives about 39 svh.

11. **Line breaks and verbs in the copy.**
    - Mobile intro breaks as "I tried to find / you flowers…", which splits "find you" and weakens the "flowers…" beat (`flow-mobile-intro-p00`). Fix in `index.html`/`styles.css`: wrap "I tried to find you" in a `nowrap` span so "flowers…" drops to its own line.
    - The mobile gate's second line starts with a dash ("— tap to open"). Fix: move the dash into the first `.nb` span ("put your sound on —") or drop it on narrow screens.
    - The desktop gate says "tap" to mouse users. Fix: swap to "click to open" under `@media (hover:hover) and (pointer:fine)`, either with two spans or one neutral verb.

12. **Make "your" echo the intro's "so" (optional, owner's call).**
    - The intro gives "so" a pink italic glow (`.intro__l2 em`). The finale's key word "your" is only italic cream, so the arc's emphasis doesn't come back where it matters most.
    - Fix: `.finale-line em{ text-shadow: 0 0 28px rgba(255,105,180,.6) }`, plus a faint tint such as `#ffe3ef` if the owner accepts moving off pure cream. This keeps the spec's italic.

13. **Screen-reader users can't reach the story or the climax line.**
    - The canvases, cards and `#finale-ui` stay `visibility:hidden` until their scroll position. Reading linearly gives the gate button, the intro h1, and then nothing. The finale sentence is never announced unless the viewport happens to be there.
    - Fix:
      - Add visually hidden `<h2>` + `<p>` inside each `.track` in `index.html` (bouquet name and a one-line description), and a hidden copy of the finale sentence in `#t-finale`.
      - Set the visual `#finale-line` to `aria-hidden="true"` to avoid a duplicate.
      - Make the canvases `aria-hidden` once the text carries the meaning.

14. **There's no sense of progress over about 13 screens of scroll, and the scrollbar is hidden.**
    - `styles.css` has `html{scrollbar-width:none}` and `::-webkit-scrollbar{display:none}`. On desktop the viewer has no idea how far away the climax is.
    - Fix: add a tiny `aria-hidden` indicator, e.g. three ✿ glyphs stacked at the right edge, each filling (pink) as its bouquet completes. Or restore a thin styled scrollbar. Optionally trim `growing` from 300 to about 260 svh.

15. **Focus rings are thin on the two main controls.**
    - The gate's `.gate__inner` outline is 1px at 55% cream, and `.finale-replay` is 1px at 60%. The mute button uses 2px solid.
    - Fix: use `outline: 2px solid var(--cream); outline-offset: 4px` for both, to match the mute button and meet WCAG 2.4.13.

### Contrast that passes (measured on real pixels, fully faded in)
| Element | Ratio |
|---|---|
| Card name | 18.4:1 |
| Card number | 8.9:1 |
| HUD label | 15.6:1 |
| Gate dash | 9.2:1 |
| Replay | 6.45:1 on the plum background |
| Mute glyph | 5.5:1 |

The intro scroll hint and drip are decorative and `aria-hidden`.

The only failures that count are #3 (reduced-motion line over petals) and #4 (the heart mid-fade). Card over artwork is QA defect 5.

## Verification (for whoever implements)
- Run `node scripts/shot.mjs --flow 0.80,0.84,0.88,0.92,0.96,1 --vp both --out shots/review`. Check that the finale line keeps the same y from p55 to p97 and is readable at p30.
- Run `node scripts/shot.mjs --scene finale --p 0.05,1 --rm --out shots/review` and check that the line appears only once the bouquet has faded.
- Run `node scripts/shot.mjs --scene transition --p 0.1,0.7 --out shots/review`: the ASCII should read as lilies, with no black blocks at 0.7.
- Run `node scripts/shot.mjs --scene fibers --p 1 --vp mobile --out shots/review`: there should be no side crop.
- Re-run `node qa/qa.mjs --only flow,rm,lh --no-build`. A11y must stay at 100 and there must be no console errors.
