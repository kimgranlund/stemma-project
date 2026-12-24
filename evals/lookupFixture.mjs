// The same isolated synthetic digit and approved measurement for both #796 runners.
import { canonicalJSON } from '../src/core/digest.js';
import { lineNearest } from '../src/core/geometry.js';
import { polygonsOf } from '../src/reference/raster.js';
import { buildCollection, OBSERVATION_SCHEMA } from '../src/reference/index.js';
import { files, vocab } from '../src/vocab/index.js';
import { digest } from './references/phrases-v1/fixture.mjs';
import { runCommand } from '../src/agent/cli.js';

export async function setupLookup(session, store) {
  const id = 'example-two', sourceId = 'synthetic-terminal', release = '1';
  const fileDigest = digest('synthetic terminal fixture v1');
  const locator = { kind: 'font', fileDigest, faceIndex: 0, glyphId: 1, box: [0, 0, 80, 100],
    render: { engine: 'synthetic', version: '1', ppem: null, hinting: false } };
  const instance = { familyId: 'example', styleId: 'regular', script: 'Latn', form: 'lining',
    spacing: 'tabular', alternate: 'default', axes: {}, features: {} };
  const source = { sourceId, release, locator, instance };
  const rights = { store: true, process: true, display: false, redistribute: false };
  // Today's vocabulary, not the copy the sealed phrases keep (#906).
  const context = { vocab, vocabularyVersion: digest(canonicalJSON(files)), methods: new Map([['inspection', new Set(['1'])]]),
    pins: new Map([[id, { ...source, glyphCount: 2 }]]),
    sources: new Map([[sourceId, { release, assets: new Map([[fileDigest, rights]]) }]]) };
  const reading = partId => ({ revision: 1, producer: 'fixture', method: 'inspection', methodVersion: '1',
    evidence: { occurrenceId: id, partId, digest: fileDigest },
    review: { status: 'accepted', disputed: false, by: 'tester', at: '2026-12-22T00:00:00Z', reason: 'synthetic' } });
  const partId = 'top';
  const measurement = { unit: 'fontUnit', axis: 'y-up', diameter: 16, stroke: 10, diameterAt: [20, 80], strokeAt: [30, 70] };
  const row = { schema: OBSERVATION_SCHEMA, id, ...source,
    identity: [{ ...reading(null), character: '2', basis: 'judged' }],
    parts: [{ id: partId, box: [0, 50, 80, 100] }],
    claims: [{ concept: 'specimen:ball-terminal', partId,
      history: [{ ...reading(partId), basis: 'measured', state: 'present', measurement }] }] };
  const approved = await buildCollection({ id: 'terminal-study', version: '1', observations: [row] }, context);
  session.numerals.connect(store, pin => pin.digest === approved.pin.digest ? context : null);
  await session.numerals.install(approved);

  // The target stroke differs from the reference stroke and between masters.
  const setup = [
    'edit [{"op":"createGlyphs","args":{"chars":"235"}}] -- Make the test numerals',
    'view --glyph two',
    'edit [{"op":"addRectangle","args":{"x":100,"y":80,"width":{"Light":60,"Bold":100},"height":300}}] -- Draw the test stems',
  ];
  for (const line of setup) await runCommand(session, line, { record: false });
  session.state.undoStack = [];
}

// Check the resulting circles, including the curves between extrema. Drawing the
// source dimensions or using a single radius for both masters must fail.
export function checkBallStudy({ glyph, cx, cy, ratio }, { startFont, font }) {
  for (const { id, name } of startFont.masters) {
    const before = startFont.glyphs[glyph].layers[id];
    const after = font.glyphs[glyph].layers[id];
    const stem = before.paths[0];
    const kept = after.paths.find(p => p.id === stem.id);
    if (JSON.stringify(kept) !== JSON.stringify(stem) || before.width !== after.width) return name + ' stem or width changed';
    const ball = after.paths.find(p => p.id !== stem.id);
    if (after.paths.length !== 2 || !ball?.closed) return name + ' needs one added closed path';
    const xs = stem.points.map(p => p.x);
    const radius = (Math.max(...xs) - Math.min(...xs)) * ratio / 2;
    const [outline] = polygonsOf([ball], 32);
    if (!outline || outline.some(p => Math.abs(Math.hypot(p.x - cx, p.y - cy) - radius) > 1)) {
      return name + ' needs a circular ball of radius ' + radius;
    }
    // Four extrema alone also describe a diamond. Check the inside of
    // every edge and require one circuit with no backtracking.
    let angle = 0, travel = 0;
    for (const [i, a] of outline.entries()) {
      const b = outline[(i + 1) % outline.length];
      if (lineNearest(a, b, { x: cx, y: cy }).distance < radius - 1) return name + ' cuts inside the ball';
      const start = Math.atan2(a.y - cy, a.x - cx), end = Math.atan2(b.y - cy, b.x - cx);
      const turn = Math.atan2(Math.sin(end - start), Math.cos(end - start));
      angle += turn;
      travel += Math.abs(turn);
    }
    if (Math.abs(Math.abs(angle) - Math.PI * 2) > 1e-6 || travel - Math.abs(angle) > 1e-6) {
      return name + ' must trace the ball exactly once';
    }
    for (const [x, y] of [[cx - radius, cy], [cx + radius, cy], [cx, cy - radius], [cx, cy + radius]]) {
      if (!outline.some(p => Math.hypot(p.x - x, p.y - y) <= 1)) return name + ' missing ball extreme at ' + [x, y];
    }
  }
  return null;
}
