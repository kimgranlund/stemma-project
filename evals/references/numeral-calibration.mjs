// Independent analytical controls for the image sampler (#793). These test
// widths on a constructed 7. Real font eligibility is a separate question.
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { digestOf } from '../../src/core/digest.js';
import { ingestSpecimen, decodeImage, encodePalettePNG, extractNumerals } from '../../src/reference/index.js';
import { vocab } from '../../src/vocab/index.js';

// Each pair gives a distinct expected ratio. The second scale is a repeat,
// never another member of the primary cohort.
export const calibrationKeys = [
  ...[22, 26, 34, 38, 46, 58].flatMap(diameter => [6, 8, 10, 12].map(stroke => ({ diameter, stroke }))),
  { diameter: 34, stroke: 8, control: 'clipped' },
  { diameter: 34, stroke: 8, control: 'detached' },
];

async function read({ diameter, stroke, control }, scale) {
  const w = 192 * scale, h = 192 * scale, ink = new Uint8Array(w * h);
  const cx = control === 'clipped' ? 7 : 38, cy = 44;
  for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
    const x = (i + 0.5) / scale, y = (j + 0.5) / scale;
    const bulb = Math.hypot(x - cx, y - cy) <= diameter / 2;
    const bar = x >= (control === 'detached' ? 80 : cx) && x < 160 && Math.abs(y - cy) < stroke / 2;
    const leg = y >= cy && y < 174 && Math.abs(x - 150 + (y - cy) / 2) < 10;
    if (bulb || bar || leg) ink[j * w + i] = 1;
  }
  const bytes = await encodePalettePNG(w, h, ink, [[255, 255, 255], [0, 0, 0]]);
  const source = { title: 'Calibration 7', url: null, captured: '2026-12-22', licence: 'test fixture',
    how: 'analytic disc and bar', note: 'Synthetic, generated locally' };
  const page = ingestSpecimen(await decodeImage(bytes), { id: 'seven', source, hash: await digestOf(bytes) });
  for (const g of page.glyphs) g.character = '7';
  const { observations, flags } = await extractNumerals(page, { images: [bytes], decode: decodeImage,
    sourceId: page.id, release: null, vocab, at: '2026-12-22T00:00:00Z' });
  const balls = observations.flatMap(o => o.claims).filter(c => c.concept === 'specimen:ball-terminal');
  const samples = balls.map(c => c.history[0].measurement).filter(Boolean);
  if (!samples.length) return { withheld: flags[0]?.reason ?? (balls.length ? 'no stable sample' : 'no bulb detected') };
  const [sample] = samples;
  const [x, y] = sample.diameterAt;
  if (samples.length !== 1 || Math.hypot(x / scale - cx, y / scale - cy) > diameter / 2) {
    return { invalid: 'extra or misplaced sample', samples };
  }
  const ratio = sample.diameter / sample.stroke;
  return { sample, ratio, error: control ? null : Math.abs(ratio / (diameter / stroke) - 1) };
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b), n = sorted.length;
  return n ? (sorted[Math.floor((n - 1) / 2)] + sorted[Math.floor(n / 2)]) / 2 : null;
}

export async function calibration() {
  const cases = [];
  for (const key of calibrationKeys) {
    const primary = await read(key, 1), repeat = await read(key, 2);
    const drift = primary.ratio && repeat.ratio ? Math.abs(repeat.ratio / primary.ratio - 1) : null;
    cases.push({ ...key, expected: key.control ? null : key.diameter / key.stroke, primary, repeat, drift });
  }
  const pairs = cases.filter(c => !c.control && c.drift !== null);
  const errors = median(pairs.map(c => c.primary.error));
  const repeatErrors = median(pairs.map(c => c.repeat.error));
  const controls = cases.filter(c => c.control).every(c => c.primary.withheld && c.repeat.withheld);
  const passed = controls && pairs.length >= 20 && errors <= 0.05 && repeatErrors <= 0.05
    && pairs.every(c => c.drift <= 0.05) && cases.every(c => !c.primary.invalid && !c.repeat.invalid);
  return { cases, eligible: pairs.length, median: errors, repeatMedian: repeatErrors, controls, passed };
}

// Independent fontTools screen. Recount unique glyphs and optionally replay
// rejected marks with #792. Neither repeated features nor probes are positives.
export async function screenFonts(screen, captures, cache) {
  const reasons = () => screen.gates.map(() => 0);
  const defaults = reasons(), alternates = reasons(), unique = new Map();
  for (const source of Object.keys(captures)) {
    const stages = screen.defaults[source];
    if (!/^[0-4]{10}$/.test(stages)) throw new Error('Missing screen for ' + source);
    for (const stage of stages) defaults[stage]++;
  }
  for (const [source, digit, gid, tag, stage] of screen.alternates) {
    const key = [source, digit, gid].join('/');
    if (unique.has(key) || captures[source].glyphIds[digit] === gid || !Number.isInteger(alternates[stage])) throw new Error('Duplicate screen: ' + key);
    unique.set(key, { tag, stage });
    alternates[stage]++;
  }
  for (const { source, digit, glyph, ball } of screen.probes) {
    const { fileDigest, family, release, glyphIds } = captures[source];
    const alternate = unique.get([source, digit, glyph].join('/'));
    const stage = alternate?.stage ?? Number(screen.defaults[source][digit]);
    if (stage !== 4 || (!alternate && glyphIds[digit] !== glyph)) throw new Error('Unexpected probe: ' + source);
    if (cache) {
      const { captureFontDigit } = await import('../../scripts/capture-font-digit.mjs');
      const result = await captureFontDigit({ sourceId: source, familyId: family, styleId: source, fileDigest,
        release, digit, expectedGlyphId: glyph, ppem: 250, at: '2026-12-22T00:00:00Z', ball,
        features: alternate ? { [alternate.tag]: 1 } : {}, permissions: { process: true } },
      () => readFile(join(cache, source + '.ttf')));
      if (!result.withheld) throw new Error('Review newly eligible probe: ' + source + '/' + digit);
    }
  }
  return { defaults, alternates, probes: screen.probes.length, eligible: 0, median: null };
}
