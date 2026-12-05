# Coded Flowers ✿

A love gift made of code: three bouquets of code-drawn flowers that appear as you scroll, then one line.

- **Bouquet I — Lilies in Letters:** procedural lilies rasterized into thousands of colored monospace glyphs.
- **Bouquet II — Garden, Growing:** a terminal-style garden that grows stem by stem, petal by petal, with a live HUD.
- **Bouquet III — Real Lilies, Rewritten:** a photo of stargazer lilies re-rendered with fiber strokes and glowing edge filaments.

Built with Vite, vanilla JS, Canvas 2D and GSAP ScrollTrigger.

## Develop

```bash
npm install
npm run dev        # http://localhost:5173
npm run build && npm run preview
```

Dev flags: `?skipgate`, `?solo=<letters|growing|transition|fibers|finale>&p=0.5`, `?rm=1` (reduced motion).
Screenshots: `node scripts/shot.mjs --scene letters --p 0,0.5,1`.

## Swap the music

Replace `public/audio/music.mp3`, then push.
