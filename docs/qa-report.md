# QA report: Coded Flowers

Independent QA run. Build under test: fresh `vite build` (qa/dist) of commit `e300637` (includes the final Bouquet I rework), served by Vite `preview()`.
Script: `node qa/qa.mjs` (flags: `--url <live url>`, `--only static,gate,flow,perf,rm,lh`, `--skip`, `--no-build`, `--lh-block`).
Raw numbers: `qa/results.json`. Screenshots: `qa/shots/`. Lighthouse JSON: `qa/lh/`.
Headless Chromium is software-rendered, so timings are pessimistic.

Result of the final full run: **73 checks, 66 pass, 7 fail**. Of the 7 failures, 6 are real defects and 1 (Lighthouse) is flaky. See the defect list.

## §11 checklist

| §11 item | Verdict | Evidence |
|---|---|---|
| Gate unlocks music on first tap | PASS | AudioContext `running` and `paused === false` 57–72 ms after click (desktop and mobile) |
| 3 s fade-in, loop | PASS | gain 0.05 → 0.22 → 0.45 → 0.67 → 0.70 at 0.25/1/2/3/3.7 s, monotone. `loop = true` set in `audio.js` (not observed across a wrap) |
| Mute works | PASS | `aria-pressed` false→true→false. Gain 0.146 at 150 ms, 0 at 750 ms. Unmute returns to 0.70. Element keeps playing (gain-only mute) |
| Pauses when tab hidden | PASS | hidden → `paused: true`, context `suspended`. Visible → `paused: false`, `running` (simulated by overriding `hidden`/`visibilityState`) |
| Gate: overlay fades out, scroll locked until tap | PASS | wheel ignored before tap; gate `display:none` at about 1.4 s; wheel scrolls after |
| Three distinct bouquets back to back | PASS | I: assembling ASCII lilies, legible at both viewports. II: terminal garden with live HUD. III: photo lilies with filaments, fiber texture and streaks. See `qa/shots/flow-*` |
| Transition seamless, no blank frames between any sections | **FAIL** | Dead black stretch between intro and Bouquet I (defect 3). Growing→transition→fibers is clean. Letters→growing has a brief dark dip, but not black |
| Finale line exact, scramble-resolves, music swells | PASS | `textContent` exactly equals the sentence. One `<em>` with text "your", italic. `<h2>` with matching `aria-label`. Resolves about 2.1 s after reaching the end. Gain 1.0 (level 1) on both viewports |
| Heart + replay | PASS | ♡ (227 chars) and replay link (111×44) appear. Replay → scrollY 0, veil gone, level back to 0.7, no stray layers. Finale re-arms and resolves again |
| Looks great at 1440×900 and 390×844 | PASS, with caveats | see defects 3–5 |
| Reduced motion works | PASS | each bouquet shows a settled frame. Finale line fades in with exact text. Finale canvas is static (no drift) |
| Zero console errors | PASS | 0 console errors, 0 page errors, 0 HTTP ≥ 400 over all runs. 0 warnings. Only `music.mp3 net::ERR_ABORTED`, a benign aborted range request |
| Performance: tick and frame time | PASS | see table below |
| Lighthouse mobile Perf ≥ 85 | **FLAKY** | 73 in one run, 97 in the next two (defect 1) |
| Lighthouse mobile A11y ≥ 95 | PASS | 100 (best-practices 100, SEO 100) |
| Meta: title, description, theme-color, og:image | **FAIL** | title/description/theme-color OK. `/og.png` does not exist (defect 2) |
| Canvases `role=img` + `aria-label`, body black, mute 44×44 | PASS | |
| GitHub / Vercel / CREDITS.md | not tested | needs the live URL: `node qa/qa.mjs --url <vercel url>` |

## Performance (headless, software rendered)

Frame time was 16.7 ms (60 fps) at p95 in every section on both viewports, scrolling and idle. One exception: mobile `letters`/idle had p95 33.3 ms (avg 18.0). It did not repeat on desktop, and the earlier pre-rework run on mobile was 16.7. Treat it as a one-off hiccup to re-check.

Avg and max scene tick ms (scroll / idle). Flag thresholds are avg tick > 8 ms and p95 frame > 33 ms; only the one p95 above trips.

| Section | Desktop scroll | Desktop idle | Mobile scroll | Mobile idle |
|---|---|---|---|---|
| intro (letters pre-fade) | 0.37 / 1.3 | 0.35 / 0.6 | 0.48 / 2.2 | 0.44 / 1.0 |
| letters | 2.23 / 5.6 | **4.21 / 6.5** | 1.93 / 3.9 | **3.67 / 4.8** |
| growing | 1.69 / 3.0 | 1.28 / 1.8 | 1.34 / 5.4 | 0.91 / 1.4 |
| transition (+fibers underneath) | 0.90 / 2.5 | 0.00 / 0.1 | 0.43 / 1.1 | 0.00 / 0.1 |
| fibers | 0.99 / 2.9 | 1.20 / 2.0 | 0.43 / 1.4 | 0.47 / 0.9 |
| finale | 1.63 / 3.7 | 0.19 / 0.5 | 0.80 / 1.8 | 0.16 / 0.5 |

Note: Bouquet I idle tick (about 4 ms) is about 2× the pre-rework value (2.1 ms) and the highest of any scene. It is still under the 8 ms budget.

## Screenshots

- Full-flow shots, 27 per viewport, ≥ 3 inside every section: `qa/shots/flow-<desktop|mobile>-<section>-pNN.png`.
- Fine sweep (every 6 svh, whole page): `qa/shots/sweep-<vp>/*.jpg`. Contact sheets: `qa/shots/sheet-<vp>-N.png`.
- Real-gate run (gate, fade, before finale, line, ♡ + replay, after replay): `qa/shots/gate-<vp>-*.png`.
- Reduced motion: `qa/shots/rm-<vp>-*.png`.
- og:image candidate (1200×630 from the final Bouquet I): `qa/og-candidate.png`.

## Defects (prioritized)

1. **Lighthouse mobile Performance is flaky: 73 vs 97 (spec needs ≥ 85). Fix before shipping.**
   - Files: `src/audio.js` (`preload()`), `src/main.js` (`wireGate`: `later = () => setTimeout(audio.preload, 2500)`).
   - What happens: about 2.5 s after load the page starts fetching the 6.3 MB `music.mp3` (observed range `bytes=0-`, 206). When that lands inside the Lighthouse trace window, Lighthouse's simulated mobile throttling makes LCP and TTI 33.3 s, so Performance is 73. When the trace ends first, the score is 97 (306 KiB, LCP 2.0 s).
   - Repro: `node qa/qa.mjs --only lh --no-build`, a few times. Run 1 gave 73; runs 2 and 3 gave 97. Observed (unthrottled) LCP was 144 ms in the bad run. PageSpeed Insights waits longer, so it is likely to hit the bad case.
   - Suggested fix: drop the timer. Preload the music only on gate intent (`pointerenter`/`focus`/`touchstart`, already wired) or on tap.
   - Check with: `node qa/qa.mjs --only lh --no-build --lh-block` (blocks `music.mp3`) as the reference score.

2. **`public/og.png` does not exist.** `index.html` points `og:image` and `twitter:image` at `/og.png`.
   - Result: the URL returns the SPA fallback (200, `text/html`), so social previews are broken. The spec says it is made in QA.
   - A 1200×630 candidate from the final Bouquet I is at `qa/og-candidate.png`. Copy it to `public/og.png`. I was told not to touch `public/`.
   - Repro: `curl -sI <base>/og.png`. Static check S1.

3. **Dead black stretch between the intro and Bouquet I.** About 0.8 svh of scroll with nothing on screen.
   - Desktop: intro text is gone by about intro p 0.6 (y ≈ 540). Bouquet I's scattered particles are invisible until about letters p 0.15 (y ≈ 1240). Frames with 0 lit pixels at intro p 0.66–0.96 and letters p 0.01–0.13. Mobile is the same (y 510 → 1020).
   - Where: `src/main.js` `updateLayers` (`S.letters.fade = max(…, seg(introQ, 0.35, 1))`) plus Bouquet I's p ≈ 0 particle alpha in `src/scenes/bouquetLetters.js`. Particles at p ≈ 0 are too dim to see even when the layer is opaque.
   - Fix idea: start the pre-fade earlier and/or raise the scattered-particle alpha at p = 0, or shorten the intro track.
   - Repro: `?skipgate`, scroll to y = 540 … 1240 at 1440×900. See `qa/shots/sheet-desktop-0.png`, rows 2–4.

4. **Finale dissolve starts with a visible jump.** Between finale p ≈ 0.07 and 0.12 the fully bright Bouquet III is replaced by the particle snapshot. Sweep frame diff is 17 on desktop and 24/255 on mobile, the largest in the page and about 2× anything else. It is not a pop-in (no black frame), but it is the roughest handoff. See `qa/shots/sheet-desktop-4.png` last rows. File: `src/scenes/finale.js` (`begin`/`capture`).

5. **Title cards collide with other UI and artwork (small).**
   - Mobile Bouquet III: "real lilies, rewritten" runs about 13 px under the mute button (`#card-fibers` vs `#mute`; `qa/shots/flow-mobile-fibers-p97.png`). Mobile Bouquet II is within a few px.
   - Desktop Bouquet I: the card sits on top of the leaf base (`qa/shots/flow-desktop-letters-p80.png`).
   - Fix: cap the card width or nudge it up on mobile; keep clear of the bottom-right 44 px button.

6. **Letters→growing crossfade has a dim dip.** Bouquet I fades to near black for about 3 sweep frames (`growing` p 0.09–0.13: mean luma < 2) before the stem is visible. Not blank and arguably intended, but it reads as a gap. Low priority.

7. **Bouquet I idle tick doubled and one mobile p95 hiccup.** Idle tick is 4.2 ms desktop and 3.7 ms mobile (was ≈ 2.1 ms before the rework); the one p95 of 33.3 ms (avg 18) at mobile letters/idle did not repeat on desktop. Within budget, but re-run after any further change to `bouquetLetters.js`.

8. **Subjective: Bouquet II lily petals read chaotic** at the end state (`qa/shots/flow-desktop-growing-p97.png`). The rose and tulip read well. Already known to the lead.

## Not tested

- Real iOS Safari / Firefox (Chromium only).
- GitHub repo, Vercel production URL, auto-deploy, `CREDITS.md` content. Rerun against the live site with `node qa/qa.mjs --url <vercel url>`.
- `loop` across the track end, and audio output itself (headless has no sink; state is read from the AudioContext/element).
- Autoplay rejection path ("tap again"): not triggered, since Chromium is launched with autoplay allowed.

## Notes for the lead

- `qa/dist/` and `qa/lh/` are ignored via `qa/.gitignore`. `qa/shots/` is about 76 MB of PNG/JPG: do not commit it. The root `.gitignore` ignores `shots/` but not `qa/shots/`; add `qa/shots/` there.
- Lighthouse runs against Playwright's Chromium via `--remote-debugging-port` and `--port`. `chrome-launcher` cannot start Chrome on this WSL box.
