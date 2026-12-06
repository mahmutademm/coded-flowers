# Coded Flowers ✿

A love gift made of code: three bouquets of code-drawn flowers that appear as you scroll, then one line.

- **Bouquet I — Lilies in Letters:** procedural lilies rasterized into thousands of colored monospace glyphs.
- **Bouquet II — Garden, Growing:** a terminal-style garden that grows stem by stem, petal by petal, with a live HUD.
- **Bouquet III — Real Lilies, Rewritten:** a photo of stargazer lilies re-rendered with fiber strokes and glowing edge filaments.

Built with Vite, vanilla JS, Canvas 2D and GSAP ScrollTrigger.

**Live:** https://coded-flowers.vercel.app

## Develop

```bash
npm install
npm run dev        # http://localhost:5173
npm run build && npm run preview
```

Dev flags: `?skipgate`, `?solo=<letters|growing|transition|fibers|finale>&p=0.5` (add `&t=4&freeze` for a
deterministic frame), `?rm=1` (reduced motion), `?mobile=1`.
Screenshots: `node scripts/shot.mjs --scene letters --p 0,0.5,1` (see `docs/ARCHITECTURE.md`).
QA hooks: `window.__cf.stats` (tick timings), `window.__cf.audio.getState()`, `window.__cf.finale()`,
`window.__cf.replay()`.

## How it flows

Gate (tap / click / Enter starts the music) → intro → Bouquet I → Bouquet II → photo-to-ASCII transition →
Bouquet III → finale: the last bouquet crumbles into falling characters, the line resolves letter by
letter, the music swells, then a ♡ and "replay ↺". With `prefers-reduced-motion`, bouquets show their
settled frames and the finale line simply fades in.

## Swap the music

Replace `public/audio/music.mp3`, then push. The track is not fetched during page load (it starts
buffering a moment after load, or when the gate is hovered/tapped). If the file is missing or can't be
decoded, the site opens silently and the mute button hides.
