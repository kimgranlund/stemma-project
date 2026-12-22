// Replay the held-out sheets and score isolation separately from blinded crop reading (#793).
import { readFile } from 'node:fs/promises';
import { digestOf } from '../../src/core/digest.js';
import { decodeImage, ingestSpecimen } from '../../src/reference/index.js';

const area = ([left, top, right, bottom]) => Math.max(0, right - left) * Math.max(0, bottom - top);

function overlaps(a, b) {
  const intersection = area([Math.max(a[0], b[0]), Math.max(a[1], b[1]), Math.min(a[2], b[2]), Math.min(a[3], b[3])]);
  return intersection > 0 && intersection / (area(a) + area(b) - intersection) >= 0.5;
}

// Maximum cardinality at IoU >= 0.5. Reassign an earlier pair if another
// proposal fits it. Labels never influence which boxes match.
export function match(targets, proposals) {
  const pairs = new Map();
  function place(i, visited) {
    for (const [j, box] of proposals.entries()) {
      if (visited.has(j) || !overlaps(targets[i], box)) continue;
      visited.add(j);
      if (!pairs.has(j) || place(pairs.get(j), visited)) {
        pairs.set(j, i);
        return true;
      }
    }
    return false;
  }
  for (const i of targets.keys()) place(i, new Set());
  return [...pairs].map(([j, i]) => [i, j]);
}

// Each opaque grayscale sheet divides exactly into 5 × 5 blocks.
function degrade(image) {
  const width = image.width / 5, height = image.height / 5;
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    let sum = 0;
    for (let i = 0; i < 5; i++) for (let j = 0; j < 5; j++) {
      sum += image.rgba[((5 * y + i) * image.width + 5 * x + j) * 4];
    }
    const v = Math.round(sum / 25);
    rgba.set([v, v, v, 255], (y * width + x) * 4);
  }
  return { width, height, rgba };
}

function score(total, id, boxes, image, scale, readings) {
  const source = { url: null, note: 'OFL sheet', title: id, licence: 'OFL', how: 'rendered', captured: '2026-12-22' };
  const { glyphs } = ingestSpecimen(image, { id: id.toLowerCase(), source });
  const proposals = glyphs.map(g => g.box.map(v => v * scale));
  const pairs = new Map(match(Object.values(boxes), proposals));
  const digits = Object.keys(boxes);
  const expected = new Map([...pairs].map(([i, j]) => [j, digits[i]]));
  total.targets += digits.length;
  total.proposals += proposals.length;
  total.matched += pairs.size;
  for (const [i, digit] of digits.entries()) {
    if (!pairs.has(i)) total.failures.push({ id, digit, reason: 'missed' });
  }
  for (const [j, box] of proposals.entries()) {
    const key = `${id}-${scale}-${glyphs[j].id}`;
    const reading = readings[key];
    // Changed crops need fresh readings, even if the glyph id survived.
    const label = reading?.box?.length === 4 && box.every((v, k) => v === reading.box[k]) ? reading.a : null;
    const digit = expected.get(j);
    if (!expected.has(j)) total.failures.push({ key, box, label, reason: 'extra' });
    else if (!label) total.failures.push({ key, box, digit, reason: 'unread crop' });
    else if (digit !== label) total.failures.push({ key, digit, label, reason: 'label' });
    else total.correct++;
  }
}

export async function isolation(sheets, readings) {
  const empty = () => ({ targets: 0, proposals: 0, matched: 0, correct: 0, failures: [] });
  const clean = empty(), degraded = empty();
  for (const [id, { sha256, boxes }] of Object.entries(sheets)) {
    if (!/^F\d{3}$/.test(id)) throw new Error('unknown sheet id');
    const bytes = await readFile(new URL(`numeral-${id}.png`, import.meta.url));
    if (await digestOf(bytes) !== `sha256:${sha256}`) throw new Error(`sheet ${id} changed`);
    const image = await decodeImage(bytes);
    score(clean, id, boxes, image, 1, readings);
    score(degraded, id, boxes, degrade(image), 5, readings);
  }
  for (const total of [clean, degraded]) {
    total.f1 = 2 * total.matched / (total.targets + total.proposals || 1);
    total.accuracy = total.correct / (total.matched || 1);
  }
  return { clean, degraded };
}
