#!/usr/bin/env node
// Rebuild the owner's bouquet with Sharp only. The checked-in grayscale mask is
// an offline IMG.LY matte (see CREDITS); no model, download or ML runtime ships.
import sharp from 'sharp';
import { mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const source = fileURLToPath(new URL('../assets-src/photos/', import.meta.url));
const destination = fileURLToPath(new URL('../public/photos/', import.meta.url));
await mkdir(destination, { recursive: true });
const { data: pixels, info } = await sharp(`${source}/Sunlit_Pink_Stargazer_Lily_Bouquet.webp`)
  .removeAlpha().raw().toBuffer({ resolveWithObject: true });
const { width, height } = info;
const mask = await sharp(`${source}/stargazers-mask.png`).greyscale().raw().toBuffer();
if (mask.length !== width * height) throw new Error('The source photo and matte must have the same dimensions.');

// Retouch the false-negative green bud. Follow the underside of the foreground
// blossom to cut out the glass vase without taking its pale, recurved petals.
const repairs = Buffer.from(`<svg width="${width}" height="${height}" xmlns="http://www.w3.org/2000/svg">
 <path fill="white" d="M630 333 Q640 279 672 232 Q691 272 704 346 L680 347 Z"/>
</svg>`);
const repair = await sharp(repairs).ensureAlpha().raw().toBuffer();
const cropMask = Buffer.from(`<svg width="${width}" height="${height}" xmlns="http://www.w3.org/2000/svg">
 <rect width="100%" height="100%" fill="white"/>
 <path fill="black" d="M510 720 L541 732 L546 770 Q549 817 588 840 Q606 838 627 803 L657 762 L677 753 L706 778 L742 825 L752 1254 L500 1254 Z"/>
 <rect y="935" width="100%" height="319" fill="black"/>
</svg>`);
const trimmed = await sharp(cropMask).removeAlpha().greyscale().blur(0.6).raw().toBuffer();
const rgba = Buffer.alloc(width * height * 4);
for (let i = 0; i < mask.length; i++) {
  const k = i * 3, j = i * 4;
  let r = pixels[k], g = pixels[k + 1], b = pixels[k + 2];
  const pink = r > g * 1.1 && b > g * 0.65 ? Math.max(0, (r - g) / 255) : 0;
  // Bring the sun-warmed pink toward stargazer magenta; preserve pale margins.
  b = Math.min(255, b + pink * 65); g = Math.max(0, g - pink * 24);
  if (g > r * 1.04) { r *= 0.77; g *= 0.8; b *= 0.85; }
  rgba[j] = r; rgba[j + 1] = g; rgba[j + 2] = b;
  const alpha = Math.max(mask[i], repair[j + 3]);
  // Eliminate low-confidence wall haze and feather the remaining matte.
  const clean = alpha < 22 ? 0 : Math.min(255, (alpha - 22) * 255 / 216);
  rgba[j + 3] = Math.round(clean * trimmed[i] / 255);
  const x = i % width, y = Math.floor(i / width);
  // Glass highlights between the two lower petals are warm beige; neither the
  // pink/white petals nor green foliage share this color in this small region.
  if (y > 725 && x > 515 && x < 745 && pixels[k] > pixels[k + 1] * 1.05
    && pixels[k + 2] < pixels[k + 1] * 0.86) rgba[j + 3] = 0;
}
// Materialize before extract/resize: Sharp deliberately reorders resize ahead of
// operations such as joinChannel, which would misalign a full-resolution matte.
const cutout = await sharp(rgba, { raw: { width, height, channels: 4 } })
  .flatten({ background: '#000' }).png().toBuffer();
const framed = await sharp(cutout).extract({ left: 80, top: 0, width: 1100, height: 960 })
  .extend({ top: 32, bottom: 32, left: 32, right: 32, background: '#000' }).png().toBuffer();
const large = await sharp(framed).resize({ width: 1600, height: 1600, fit: 'inside' }).png().toBuffer();
await sharp(large).webp({ quality: 82, effort: 6 }).toFile(`${destination}/stargazers.webp`);
// 14 px at the 700 px analysis scale. Baked blur works on Safari <18 too.
await sharp(large).blur(32).resize({ width: 800 }).webp({ quality: 82, effort: 6 })
  .toFile(`${destination}/stargazers-glow.webp`);
console.log('Prepared public/photos/stargazers.webp (1600px) and stargazers-glow.webp (800px).');
