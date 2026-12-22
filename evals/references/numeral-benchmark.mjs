// Offline audit of the frozen #793 keys. Never pass evaluator inputs to the index.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { canonicalJSON } from '../../src/core/digest.js';
import { confirmedDetail } from '../../src/reference/index.js';
import { calibration, calibrationKeys, screenFonts } from './numeral-calibration.mjs';
import { isolation } from './numeral-isolation.mjs';
import { buildPilot, captures } from './numeral-pilot.mjs';

const load = async name => JSON.parse(await readFile(new URL('numeral-' + name + '.json', import.meta.url)));
export const keys = await load('keys'), crops = await load('crops');
const hash = value => createHash('sha256').update(value).digest('hex');
const digits = '0123456789';
const family = name => /^(Almendra|Bungee|Cormorant|Lobster|Ribeye)\b/.exec(name)?.[1] ?? name;
const facets = ['ball-terminal', 'inward-curl', 'swash-terminal', 'observed-inline'];

export function auditSplit(sources, held) {
  const seen = new Map(), groups = new Set(), reserved = new Set();
  for (const id of held) assert.ok(sources[id]);
  for (const [id, row] of Object.entries(sources)) {
    const group = family(row.family), test = held.includes(id);
    groups.add(group);
    if (test) reserved.add(group);
    for (const key of [group, row.fileDigest, ...row.rasters]) {
      if (seen.has(key)) assert.equal(test, seen.get(key), 'family or identical release crosses the split: ' + id);
      seen.set(key, test);
    }
  }
  return { families: groups.size, heldFamilies: reserved.size };
}

// Visual readings precede any comparison to the original rendering order.
function auditReadings() {
  const { alpha, beta, development, adjudications, held } = keys;
  for (const id of Object.keys(captures)) {
    const test = held.includes(id);
    assert.equal(test, Boolean(alpha[id] && beta[id]));
    assert.equal(!test, Boolean(development[id]));
    const order = [...digits].sort((a, b) => hash(id + ':' + a) < hash(id + ':' + b) ? -1 : 1);
    const first = test ? alpha[id].digits : development[id];
    assert.equal(first.length, 10);
    if (test) assert.equal(beta[id].digits.length, 10);
    for (const [i, d] of order.entries()) {
      const dispute = test && first[i] !== beta[id].digits[i];
      assert.equal(dispute, Boolean(adjudications[id]?.[i + 1]));
      assert.equal(dispute ? adjudications[id][i + 1] : first[i], d);
    }
    const sheet = keys.sheets[id];
    if (sheet) {
      assert.ok(test);
      const sorted = Object.keys(sheet.boxes).sort((a, b) => sheet.boxes[a][0] - sheet.boxes[b][0]);
      assert.deepEqual(sorted, order);
    }
  }
  for (const reading of Object.values(crops)) assert.equal(reading.a, reading.b);
}

const has = (row, part, label, state) => row.claims.some(c => {
  const last = c.history.at(-1);
  return c.partId === part && c.concept === 'specimen:' + label && last.state === state
    && last.review.status === 'accepted' && !last.review.disputed && last.basis !== 'stated';
});

// Check answerability, without scoring any ranker or granting unreviewed proposals.
function auditKeys(rows) {
  const { queries, briefs, gates } = keys;
  assert.equal(queries.length, 30);
  assert.equal(queries.filter(q => q.relevant.length).length, 20);
  assert.equal(new Set(queries.map(q => q.prompt)).size, 30);
  for (const q of queries) {
    const matches = rows.filter(r => (!q.source || r.sourceId === q.source)
      && confirmedDetail(r, q.digit, q.part, q.present.map(c => 'specimen:' + c))
      && q.absent.every(c => has(r, q.part, c, 'absent')));
    assert.deepEqual(matches.map(r => r.sourceId).sort(), q.relevant, q.prompt);
  }
  assert.equal(briefs.length, 10);
  assert.equal(new Set(briefs.map(b => b.prompt)).size, 10);
  assert.deepEqual(new Set(briefs.map(b => b.digit)), new Set('235'));
  for (const b of briefs) {
    assert.ok(b.ratioToStroke > 0 && ['ball diameter', 'inline width'].includes(b.target));
    assert.equal(b.relativeTolerance, gates.relativeTolerance);
  }
}

export function auditCollection(files) {
  const parse = path => JSON.parse(new TextDecoder().decode(files.get(path)));
  const manifest = parse('manifest.json');
  const split = auditSplit(captures, keys.held);
  assert.ok(split.families >= 20 && split.heldFamilies >= 5);
  const sources = new Map(manifest.sources.map(s => [s.id, s]));
  const held = [], styles = new Set(), counts = { image: 0, font: 0 }, pending = {};
  const occurrences = new Set();
  for (const entry of manifest.observations) {
    const row = parse(entry.path), digit = row.identity.at(-1).character;
    const { styleId, familyId } = row.instance;
    const image = row.locator.kind === 'image';
    const source = sources.get(entry.sourceId);
    assert.equal(entry.sourceId, image ? 'sheet-' + styleId : styleId);
    assert.equal(captures[styleId].family, familyId);
    assert.equal(source.digest, image ? 'sha256:' + keys.sheets[styleId].sha256 : captures[styleId].fileDigest);
    assert.deepEqual(source.permissions, { store: true, process: true, display: true, redistribute: image });
    assert.ok(confirmedDetail(row, digit));
    const key = entry.sourceId + ':' + digit;
    assert.ok(!occurrences.has(key));
    occurrences.add(key);
    if (image) {
      assert.ok(keys.held.includes(styleId));
      const reading = crops[styleId + '-1-' + row.locator.glyphId];
      assert.equal(digit, reading.a);
      assert.deepEqual(row.locator.box, reading.box);
      for (const c of row.claims) {
        assert.equal(c.history.at(-1).review.status, 'pending');
        pending[c.concept] = (pending[c.concept] ?? 0) + 1;
      }
    }
    counts[row.locator.kind]++;
    styles.add(styleId);
    if (keys.held.includes(styleId)) held.push(row);
  }
  assert.equal(styles.size, Object.keys(captures).length);
  assert.ok(styles.size >= 50 && occurrences.size >= 500);
  assert.equal(counts.image, 10 * Object.keys(keys.sheets).length);
  assert.ok(counts.image > 0 && held.length === counts.image + keys.held.length * 10);
  for (const d of digits) assert.equal(manifest.coverage[d].count, sources.size);
  const evidence = {};
  for (const d of '235') {
    const rows = held.filter(r => r.identity.at(-1).character === d);
    evidence[d] = {};
    for (const facet of facets) {
      const byState = ['present', 'absent'].map(state =>
        rows.filter(r => r.parts.some(p => has(r, p.id, facet, state))).length);
      assert.ok(byState.every(n => n > 0));
      evidence[d][facet] = byState;
    }
  }
  const curled = held.filter(r => confirmedDetail(r, '2', 'upper-left', ['specimen:ball-terminal', 'specimen:inward-curl']));
  const curledFamilies = [...new Set(curled.map(r => family(r.instance.familyId)))].sort();
  assert.ok(curledFamilies.length >= 3);
  auditKeys(held);
  return { ...split, styles: styles.size, ...counts, held: held.length, curledFamilies, evidence, pending };
}

export async function benchmark(cache) {
  const screen = await load('screen');
  const keyDigest = hash(canonicalJSON({ keys, crops, calibrationKeys, screen }));
  auditReadings();
  const { files, pin } = await buildPilot(cache);
  const collection = auditCollection(files);
  const { clean, degraded } = await isolation(keys.sheets, crops);
  const ratios = await calibration();
  assert.ok(clean.f1 >= keys.gates.f1 && clean.accuracy >= keys.gates.accuracy);
  assert.ok(ratios.passed);
  const fonts = await screenFonts(screen, captures, cache);
  return { keyDigest, pin, collection, clean, degraded, ratios, fonts };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  console.log(JSON.stringify(await benchmark(process.argv[2]), null, 2));
}
