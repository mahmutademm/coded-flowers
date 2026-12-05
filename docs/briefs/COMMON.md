# Common rules for every workstream

Project: /home/mahmutademerginn/projects/flower (Vite + vanilla JS + Canvas 2D + GSAP). A love-gift website.
Read first: `docs/prds/coded-flowers.md` (owner's spec) and `docs/ARCHITECTURE.md` (lead's decisions,
ownership table, core API, screenshot harness). Skim `src/core/*.js` and `src/main.js` before writing code.

- Edit ONLY the files your brief says you own. Other agents are editing the other scene files right now.
- Do not edit `src/core/*`. Need something there? Write a local helper in your own file and mention it in
  your final message.
- Do not `git commit`. Do not add npm dependencies without saying so in your final message.
- Seeded randomness only (`makeRng(seed).fork('...')`, `makeNoise`). No `Math.random()` in visuals.
- Render in `tick()`; `setProgress()` only stores p. Never call getImageData per frame.
- Honour `reducedMotion` (settled frame, no assemble/sway/scramble; p may still drive simple fades) and
  `isMobile` (density/budgets).
- Quality bar: this is a gift and must look beautiful, not like a tech demo. Compare your screenshots to
  the owner's reference screenshots in `assets-src/reference/` for feel (never copy them).
- Verify in the browser with `node scripts/shot.mjs` (see ARCHITECTURE.md) at 1440×900 and 390×844, at
  several p values, and look at the PNGs. Use your own `--out shots/<ws>` folder. Zero console errors.
  Check perf with `--live --perf 4` (headless is software-rendered: aim for avg tick ≤ 8 ms desktop there).
- `npm run build` must pass.

Final message (keep it short): what you built, files changed, screenshot paths you checked, perf numbers,
known issues / anything the lead must wire up in main.js or core.
