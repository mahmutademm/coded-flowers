# Credits

## Music

- Ludwig van Beethoven — Piano Sonata No. 8 in C minor "Pathétique", Op. 13, II. Adagio cantabile
  (composition: public domain). Performed by Ólafur Järvinen. File supplied by the site owner.

## Photos

- `assets-src/photos/Sunlit_Pink_Stargazer_Lily_Bouquet.webp` — supplied by the
  site owner for this project. Original photographer, source URL and license
  were not supplied; no additional stock photographs are used.
- `public/photos/stargazers.webp` and `stargazers-glow.webp` are cropped,
  black-background, color-adjusted derivatives of that owner-supplied photograph.
  The original contains the entire bouquet; no reference-video frames are used.
- The cached grayscale matte, `assets-src/photos/stargazers-mask.png`, was
  prepared locally with [IMG.LY background-removal-node](https://github.com/imgly/background-removal-js/tree/main/packages/node)
  1.4.5 (AGPL-3.0), installed only in a temporary directory. The checked-in
  Sharp script repairs the central bud and removes the vase, feathers the matte,
  and exports both WebPs. Run `npm run photos` to reproduce them. Neither the
  background-removal package nor its model is a site dependency or shipped asset.

## Fonts

- JetBrains Mono (SIL OFL 1.1), via @fontsource/jetbrains-mono.
- Instrument Serif (SIL OFL 1.1), via @fontsource/instrument-serif.

## Libraries

- GSAP + ScrollTrigger (GreenSock standard license, free), simplex-noise (MIT), Vite (MIT), sharp (Apache-2.0).
