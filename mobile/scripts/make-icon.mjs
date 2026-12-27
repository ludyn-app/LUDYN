// Makes the Android adaptive icon's foreground from the LUDYN logo (assets/branding/icon.png: three books on ivory).
// The ivory is keyed out (each pixel is unmixed against it,
// so the books' soft edges stay soft), and the books are scaled and centred so that every corner of them lies inside
// the safe circle: 66 dp of the 108 dp canvas, which every launcher mask (circle, squircle, rounded square) keeps.
// The background is the logo's own ivory, #FBF6EC (app.json). Reads one file, writes one; downloads nothing.
//   node scripts/make-icon.mjs
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const Jimp = require('jimp-compact');
const here = (path) => fileURLToPath(new URL(path, import.meta.url));

const SOURCE = here('../../assets/branding/icon.png');
const OUT = here('../assets/icon-foreground.png');
const SIZE = 1024;
const SAFE_RADIUS = (SIZE * 33) / 108;
/** The books' half-diagonal in the output: 92% of the safe radius, a margin for the soft edges. */
const TARGET_REACH = SAFE_RADIUS * 0.92;
const BG = { r: 0xfb, g: 0xf6, b: 0xec };
const INKS = [
  { r: 0x18, g: 0x3b, b: 0x3e },
  { r: 0xee, g: 0x56, b: 0x38 },
];

const dist = (a, b) => Math.hypot(a.r - b.r, a.g - b.g, a.b - b.b);

const logo = await Jimp.read(SOURCE);
const { width, height } = logo.bitmap;
let x0 = width;
let y0 = height;
let x1 = -1;
let y1 = -1;
logo.scan(0, 0, width, height, function (x, y, i) {
  const d = this.bitmap.data;
  const c = { r: d[i], g: d[i + 1], b: d[i + 2] };
  // Each edge pixel is a mix of the ivory and one ink: take the ink whose ivory-to-ink line passes closest to the
  // pixel, and alpha is how far along that line it sits. (Picking the ink nearest in colour was wrong: a pale edge of a
  // dark book is nearer the orange, which left an orange rim round the dark books.)
  const { ink, alpha } = INKS.map((one) => {
    const d = { r: one.r - BG.r, g: one.g - BG.g, b: one.b - BG.b };
    const along = ((c.r - BG.r) * d.r + (c.g - BG.g) * d.g + (c.b - BG.b) * d.b) / (d.r * d.r + d.g * d.g + d.b * d.b);
    const a = Math.max(0, Math.min(1, along));
    const off = dist(c, { r: BG.r + a * d.r, g: BG.g + a * d.g, b: BG.b + a * d.b });
    return { ink: one, alpha: a, off };
  }).reduce((best, one) => (one.off < best.off ? one : best));
  d[i] = ink.r;
  d[i + 1] = ink.g;
  d[i + 2] = ink.b;
  d[i + 3] = Math.round(alpha * 255);
  if (alpha > 0.05) {
    x0 = Math.min(x0, x);
    y0 = Math.min(y0, y);
    x1 = Math.max(x1, x);
    y1 = Math.max(y1, y);
  }
});
const reach = Math.hypot((x1 - x0 + 1) / 2, (y1 - y0 + 1) / 2);
const scale = TARGET_REACH / reach;
const scaled = logo.clone().resize(Math.round(width * scale), Math.round(height * scale), Jimp.RESIZE_BILINEAR);
const cx = ((x0 + x1 + 1) / 2) * scale;
const cy = ((y0 + y1 + 1) / 2) * scale;
const canvas = new Jimp(SIZE, SIZE, 0x00000000);
canvas.composite(scaled, Math.round(SIZE / 2 - cx), Math.round(SIZE / 2 - cy));

// Check what was written: every visible pixel inside the safe circle.
let far = 0;
canvas.scan(0, 0, SIZE, SIZE, function (x, y, i) {
  if (this.bitmap.data[i + 3] > 12) far = Math.max(far, Math.hypot(x + 0.5 - SIZE / 2, y + 0.5 - SIZE / 2));
});
if (far > SAFE_RADIUS) throw new Error(`the books reach ${far.toFixed(1)} px from the centre, past the safe circle (${SAFE_RADIUS.toFixed(1)})`);
await canvas.writeAsync(OUT);
console.log(`books ${x1 - x0 + 1}x${y1 - y0 + 1} px in the logo, scaled ${scale.toFixed(3)}; farthest visible pixel ${far.toFixed(1)} px from the centre, safe circle ${SAFE_RADIUS.toFixed(1)} px (${((far / SAFE_RADIUS) * 100).toFixed(1)}%)`);
console.log(`wrote ${OUT}`);
