# W1 — Shell: gate, audio, intro, cards, finale, mute, reduced motion, meta

Read `docs/briefs/COMMON.md` first. Spec: §2 (gate, intro, finale rows), §5.5, §6, §7, §8.

## You own
`index.html`, `src/main.js`, `src/audio.js`, `src/styles.css`, `src/scenes/finale.js`, `README.md`.
(Keep main.js's scene manager, SCENES config, solo harness and `window.__cf` working: other agents and QA
depend on `?solo=`, `?freeze`, `?skipgate`, `?rm=1` and `window.__cf.stats`.)

## Build
1. **Gate**: black, tiny twinkling stars (canvas, core/starfield.js), centered serif-italic
   "put your sound on — tap to open", and a small pulsing ✿ built from characters (a tiny multi-line ASCII
   flower in mono, gently pulsing; not a single emoji). Click/tap/Enter/Space unlocks audio, fades out over
   1.2 s, enables scrolling. If `play()` rejects: keep the gate, show "tap again". If the MP3 is missing or
   fails to load (404/decode error): silent fallback, open the site anyway, console.warn only (no console.error).
   Gate must be keyboard accessible and look intentional and lovely.
2. **audio.js**: harden the spec version: AudioContext created synchronously inside the gesture, 3 s fade to
   0.7, `swell(1, 4)`, mute ramp 0.4 s via GainNode only, `visibilitychange` pause/resume only if it was
   playing, expose `getState()` (context state, muted, paused, gain) for QA. Consider `preload` strategy for
   Lighthouse (6.5 MB file) without delaying playback after the tap.
3. **Intro**: large serif title, mixed roman/italic: "I tried to find you flowers…" / "so I wrote some.",
   and a small ASCII "scroll" hint (subtle animation, off for reduced motion). Typographically elegant.
4. **Title cards** (`#card-letters`, `#card-growing`, `#card-fibers`): fade in at the bottom while their
   bouquet holds (e.g. letters p 0.55–0.65 in, out near the end), driven from the scene progress in main.js.
5. **Finale** (`src/scenes/finale.js` + `#finale-ui` DOM): spec §5.5. Dissolve samples Bouquet III's current
   frame (`shared.canvases.fibers`, getImageData ONCE when the finale starts) into lit grid cells → falling
   petal particles (gravity 20–40 px/s², sway sin(t+phase)·12 px, glyph swaps as they turn, fade over 3–5 s).
   Bouquet III is still a stub right now; your code must work with whatever that canvas shows.
   The line: exact text "None of these flowers come close to your beauty." with *your* in `<em>`,
   scramble-resolve per letter (300–700 ms each, staggered over ~2.5 s, hand-rolled; keep the `<em>`),
   `aria-label` = full sentence, final textContent must equal the sentence exactly. Music `swell(1, 4)` at
   finale start. After resolve + 2 s: ♡ made of characters and "replay ↺" (scroll to top, re-arm finale and
   scenes). Scrolling back up then down again must replay cleanly. Reduced motion: no dissolve/scramble,
   line fades in.
6. **Mute button**: ♪ / ♪̸, 44×44, aria-pressed + aria-label, visible focus ring, unobtrusive.
7. **Meta + a11y**: title "for you ✿", description, theme-color #000, og tags (og.png comes later from QA).
   Body pure black everywhere, no white flash. Lighthouse a11y ≥ 95 (contrast of the small texts!).
8. Check crossfades + timings across the whole flow with `--flow` screenshots (other scenes are stubs or
   in progress; that's fine).

Optional: Lenis smooth scroll on desktop only (needs `npm i lenis`, say so) — skip if in doubt.
