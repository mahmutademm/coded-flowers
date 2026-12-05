# QA — independent verification (you did not write any scene)

Project: /home/mahmutademerginn/projects/flower. Read `docs/prds/coded-flowers.md` (spec, esp. §2, §7, §8, §11)
and `docs/ARCHITECTURE.md` (stage/track model, URL flags, `window.__cf`, screenshot harness, browser launcher).

## You own
`qa/` (create it) and `docs/qa-report.md`. Do NOT edit anything in `src/`, `index.html`, `public/` or `scripts/`.
Do not git commit.

## Do
Write `qa/qa.mjs` (Playwright; use `launchBrowser()` from `scripts/browser.mjs`). It accepts `--url <base>` so it
can later run against the live Vercel URL; by default it runs against a fresh `npm run build` served by Vite's
`preview()` API on a free port. It must:
1. Gate: load `/` (no flags), click the gate button, then assert `window.__cf.audio.getState().context === 'running'`
   and music playing (paused === false) within ~5 s. Toggle mute: aria-pressed flips, gain ramps toward 0; toggle
   back. Simulate tab hide if feasible (override document.visibilityState/hidden + dispatch visibilitychange) and
   check paused, then visible again → playing.
2. Full flow at 1440×900 and 390×844 (`?skipgate` is fine for screenshots; also one run through the real gate):
   scroll through the whole page in steps; screenshots at ≥3 scroll positions inside EVERY section (intro,
   letters, growing, transition, fibers, finale) → `qa/shots/`. Look at them and flag blank/black frames between
   sections, pop-ins, or broken layouts.
3. Finale: scroll to the end, wait for the reveal, assert `#finale-line` textContent ===
   "None of these flowers come close to your beauty." exactly, "your" inside `<em>`, aria-label matches, and the
   audio level swelled toward 1.0 (getState().level / gain). Replay link scrolls to top.
4. Console: zero console errors and zero page errors across all runs (list warnings separately).
5. Frame time: per section, measure rAF deltas (performance.now()) while slowly scrolling through it and while
   idling inside it; also read `window.__cf.stats` (per-scene tick ms). Report avg/p95 frame ms and avg/max tick
   ms per section per viewport. Headless is software-rendered: flag avg tick > 8 ms or p95 frame > 33 ms.
6. Reduced motion (`reducedMotion: 'reduce'` context): screenshots of each bouquet settled + finale line visible.
7. Lighthouse mobile on the preview build (`npx -y lighthouse@12`, `--chrome-path` = Playwright's Chromium in
   ~/.cache/ms-playwright, `--chrome-flags="--headless=new --no-sandbox"`, LD_LIBRARY_PATH set like
   scripts/browser.mjs does). Need Performance ≥ 85, Accessibility ≥ 95.

Note: Bouquet I (`src/scenes/bouquetLetters.js`) is being reworked by another agent right now; include it, but
expect it to change (the lead will rerun your script later). Use your own build output dir if a concurrent
build could collide (e.g. `vite build --outDir qa/dist`).

## Report
Write `docs/qa-report.md`: pass/fail table vs the §11 checklist items you can test, numbers, screenshot paths,
and a prioritized list of concrete defects (file + what's wrong + how to reproduce). Final message: short summary
+ the defect list.
