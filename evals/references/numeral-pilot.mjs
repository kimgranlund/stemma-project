// Rebuild the permitted #793 pilot offline. This path never opens the answer keys.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { canonicalJSON, digestOf } from '../../src/core/digest.js';
import { buildCollection, decodeImage, extractNumerals, ingestSpecimen, OBSERVATION_SCHEMA,
  specimenLocators, validateCollection } from '../../src/reference/index.js';
import { vocab } from '../../src/vocab/index.js';

const read = name => readFile(new URL('numeral-' + name, import.meta.url));
export const captures = JSON.parse(await read('captures.json'));
const reviews = JSON.parse(await read('reviews.json'));
const at = '2026-12-22T00:00:00Z';
const version = '15.0.0+stemma-mask.1-4x';
const accepted = (by, reason) => ({ status: 'accepted', disputed: false, at, by, reason });

// Coarse search regions, in twentieths of the ink bounds, y up. No inferred measurements.
const regions = {
  'upper-left': [0, 10, 12, 20], 'lower-left': [0, 0, 12, 10], body: [0, 0, 20, 20],
  foot: [1, 0, 20, 9], 'lower-loop': [0, 0, 19, 13], flag: [4, 10, 20, 20],
};

function annotate(row, { part: partId, present, absent, reason }) {
  const [x, y, right, top] = row.locator.box;
  const box = regions[partId].map((v, i) => i % 2 ? y + v * (top - y) / 20 : x + v * (right - x) / 20);
  row.parts.push({ id: partId, box });
  for (const label of [...present, ...absent]) {
    const evidence = { occurrenceId: row.id, partId, digest: row.locator.fileDigest };
    const reading = { revision: 1, producer: 'pilot panel', basis: 'judged', method: 'part inspection',
      methodVersion: '1', state: present.includes(label) ? 'present' : 'absent', evidence,
      review: accepted('pilot adjudicator', reason) };
    row.claims.push({ concept: 'specimen:' + label, partId, history: [reading] });
  }
}

// Factor the repeated #792 fields out of the 660 captures. Optional byte-for-byte
// source verification reruns shaping, outline bounds and 4x rasterisation.
async function fontDigit(sourceId, digit, font) {
  const { release, family: familyId, glyphCount, fileDigest, axes, boxes, glyphIds, rasters } = captures[sourceId];
  const instance = { familyId, styleId: sourceId, script: 'Latn', axes, features: {},
    form: null, spacing: null, alternate: 'default' };
  const render = { engine: 'HarfBuzz + Stemma', version, ppem: 250, hinting: false };
  const locator = { kind: 'font', fileDigest, faceIndex: 0, glyphId: glyphIds[digit], box: boxes[digit], render };
  const pin = { sourceId, release, instance, locator, glyphCount };
  const id = await digestOf(new TextEncoder().encode(canonicalJSON({ ...pin, digit })));
  if (font) {
    const { captureFontDigit } = await import('../../scripts/capture-font-digit.mjs');
    const got = await captureFontDigit({ sourceId, release, fileDigest, digit, familyId, styleId: sourceId,
      expectedGlyphId: locator.glyphId, at, ppem: render.ppem, permissions: { process: true } }, () => font);
    assert.deepEqual(got.pin, pin);
    assert.equal(got.observation.id, id);
    assert.equal(got.rasterDigest, rasters[digit]);
  }
  const identity = [{ revision: 1, character: digit, producer: 'capture-font-digit', basis: 'measured',
    method: 'shape Latn en LTR', methodVersion: version, evidence: { occurrenceId: id, partId: null, digest: fileDigest },
    review: accepted('pilot adjudicator', 'Checked shuffled visual reading against the mapped digit.') }];
  const row = { schema: OBSERVATION_SCHEMA, id, sourceId, release, instance, locator, identity, parts: [], claims: [] };
  for (const annotation of reviews.annotations) {
    if (annotation.source === sourceId && annotation.digit === digit) annotate(row, annotation);
  }
  return { row, pin };
}

async function sheet(styleId, { digest, labels }) {
  const { release, family: familyId } = captures[styleId];
  const sourceId = 'sheet-' + styleId;
  const bytes = await read(styleId + '.png');
  assert.equal(await digestOf(bytes), digest);
  const source = { title: familyId, url: null, note: styleId, captured: at.slice(0, 10),
    licence: 'OFL specimen graphic', how: 'Pillow, shuffled default numerals' };
  const page = ingestSpecimen(await decodeImage(bytes), { id: sourceId.toLowerCase(), source, hash: digest });
  for (const g of page.glyphs) g.character = labels[g.id];
  const locators = await specimenLocators(page);
  const decisions = new Map(page.glyphs.map(g => [g.id, { glyphId: g.id, role: 'digit', familyId, styleId,
    character: g.character, recordDigest: locators.get(g.id).recordDigest,
    ...accepted('pilot adjudicator', 'Two independent readings agree on the isolated crop.') }]));
  const result = await extractNumerals(page, { sourceId, release, at, vocab, images: [bytes], decode: decodeImage, reviews: decisions });
  assert.deepEqual(result.flags, []);
  assert.equal(result.observations.length, 10);
  return result;
}

export async function buildPilot(cache) {
  // Reviewed permissions cover this revision of the ledger only. Check before reading assets.
  const ledger = await read('sources.csv');
  assert.equal(await digestOf(ledger), 'sha256:489dbf6770d305558b2bf8a3b25646dc0a8a3ac823d56d99c70ffb82f5ebee24');
  const sources = new Map(), pins = new Map(), observations = [];
  const grant = (id, release, digest, redistribute) => sources.set(id, { release,
    assets: new Map([[digest, { store: true, process: true, display: true, redistribute }]]) });
  const lines = ledger.toString().trim().split('\n').slice(1);
  assert.equal(lines.length, Object.keys(captures).length);
  for (const [id, info] of Object.entries(captures)) {
    const line = lines.find(s => s.startsWith(id + ',' + info.family + ','));
    assert.ok(line?.includes(',' + info.fileDigest.slice(7) + ',') && line.includes(',yes,yes,yes,specimen graphics only,'));
    grant(id, info.release, info.fileDigest, false);
    const bytes = cache && await readFile(join(cache, id + '.ttf'));
    for (const digit of '0123456789') {
      const { row, pin } = await fontDigit(id, digit, bytes);
      observations.push(row);
      pins.set(row.id, pin);
    }
  }
  for (const [id, approved] of Object.entries(reviews.sheets)) {
    grant('sheet-' + id, captures[id].release, approved.digest, true);
    const result = await sheet(id, approved);
    observations.push(...result.observations);
    for (const [key, pin] of result.pins) pins.set(key, pin);
  }
  const methods = new Map(['part inspection', 'crop inspection', 'specimen glyph', 'local normal sections']
    .map(method => [method, new Set(['1'])]));
  methods.set('shape Latn en LTR', new Set([version]));
  const context = { pins, sources, methods, vocab, vocabularyVersion: 'specimen-787' };
  const { pin, files } = await buildCollection({ id: 'ornamental-numerals', version: '1', observations }, context);
  await validateCollection(files, pin, context);
  return { pin, files, context };
}
