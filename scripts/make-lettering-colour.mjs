// Writes evals/images/lettering-colour.png: seven diagonal words of three monoline strokes, side
// by side, red and blue in turn on white, drawn as test/specimenTool.test.js draws them, for the
// image-read-lettering agent case (a lettering crop reaches the model in colour, issue #335,
// docs/design/specimen-ingestion.md). Run it after changing the drawing, then update the case's
// sha256 (it prints it).
//
//   node scripts/make-lettering-colour.mjs
import { writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { encodePalettePNG } from '../src/reference/png.js';

const W = 400, H = 400, R = Math.SQRT1_2, idx = new Uint8Array(W * H).fill(2);
for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
  const px = x + 0.5 - W / 2, py = y + 0.5 - H / 2, t = (px + py) * R;
  for (let k = 0; k < 7; k++) {
    const s = (px - py) * R - (k - 3) * 50;
    if (Math.abs(s) >= 17 || t < -100 || t >= 100) continue;
    if (t < -94 || Math.abs(s) < 3 || Math.abs(s - 14) < 3 || Math.abs(s + 14) < 3) idx[y * W + x] = k % 2;
  }
}
const png = await encodePalettePNG(W, H, idx, [[200, 20, 30], [20, 40, 190], [255, 255, 255]]);
writeFileSync(new URL('../evals/images/lettering-colour.png', import.meta.url), png);
console.log(`evals/images/lettering-colour.png: ${W}×${H}, 3 colours, sha256:${createHash('sha256').update(png).digest('hex')}`);
