// The Info, Log and Changes panels' pure models (src/ui/infoModel.js,
// src/ui/logModel.js), read on a deep-frozen font: a panel only reads.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSampleFont } from '../src/data/sampleFont.js';
import { measureLayer } from '../src/measure/index.js';
import { infoModel, glyphInfo } from '../src/ui/infoModel.js';
import { logLines, undoItems } from '../src/ui/logModel.js';
import { deepFreeze } from './support/freeze.js';
import { createSession } from '../src/agent/session.js';
import { runCommand } from '../src/agent/cli.js';

const font = deepFreeze(createSampleFont());
const [light, bold] = font.masters;
const layer = font.glyphs.n.layers[light.id];
const at = (selection) => infoModel({ font, glyph: 'n', master: light.id, layer, selection, measure: measureLayer });

test('the frozen font refuses writes, so these tests would catch a panel that writes', () => {
  assert.throws(() => { layer.paths[0].points[0].x = 1; }, TypeError);
});

test('with nothing selected, Info counts paths and nodes', () => {
  const m = at([]);
  assert.equal(m.kind, 'layer');
  assert.equal(m.paths, layer.paths.length);
  assert.equal(m.nodes, layer.paths.flatMap((p) => p.points).filter((p) => p.kind === 'node').length);
  assert.deepEqual(m.smart, []);
});

test('one node: its address, coordinates, measures and the same node in the other master', () => {
  const node = layer.paths[0].points.find((p) => p.kind === 'node');
  const m = at([node.id]);
  assert.equal(m.kind, 'one');
  assert.equal(m.address, `n/${light.name}/${layer.paths[0].id}/${node.id}`);
  assert.equal(m.point.x, Math.round(node.x * 100) / 100);
  assert.equal(m.rows[0][0], 'type');
  const other = font.glyphs.n.layers[bold.id].paths[0].points.find((p) => p.id === node.id);
  assert.deepEqual(m.others.find(([name]) => name === bold.name), [bold.name, `${Math.round(other.x * 100) / 100}, ${Math.round(other.y * 100) / 100}`]);
});

test('many points, or a point that is gone', () => {
  const ids = layer.paths[0].points.slice(0, 3).map((p) => p.id);
  assert.deepEqual(at(ids), { kind: 'many', count: 3, components: 0, byAgent: false, size: { width: 40, height: 390 } });
  assert.deepEqual(at(['nope']), { kind: 'none' });
});

test('Log keeps the last twelve lines; Changes lists undone steps, then the newest step first', () => {
  const log = Array.from({ length: 15 }, (_, i) => ({ tool: 'find', handle: `$${i}`, count: i, selector: 'all' }));
  const lines = logLines(log);
  assert.equal(lines.length, 12);
  assert.equal(lines.at(-1), 'find $14 (14): all');
  assert.deepEqual(undoItems({ undo: [{ label: 'a' }, { label: 'b', by: 'agent' }], redo: [{ label: 'c', by: 'mcp' }] }), [
    { label: 'c', who: 'MCP client', undone: true, current: false },
    { label: 'b', who: 'Agent', undone: false, current: true },
    { label: 'a', who: null, undone: false, current: false },
  ]);
  assert.deepEqual(undoItems({ undo: [{ label: 'a', by: 'person' }, { label: 'b', by: 'shell' }], redo: [] }).map((i) => i.who), [null, null], 'the designer\'s own steps stay unmarked');
});

test('one handle: its length and tension', () => {
  const handle = layer.paths[0].points.find((p) => p.kind === 'handle');
  const m = at([handle.id]);
  assert.equal(m.kind, 'one');
  assert.deepEqual(m.rows.map(([k]) => k), ['length', 'tension']);
  assert.match(m.rows[0][1], /^\d+(\.\d+)? u$/);
});

test('a layer with smart components gets a slider row per axis, at the placement values', async () => {
  const { readFile } = await import('node:fs/promises');
  const { createProjectStore } = await import('../src/store/store.js');
  const { createMemoryFS } = await import('../src/store/fs.js');
  const store = createProjectStore(createMemoryFS());
  const r = await store.importGlyphs({ bytes: await readFile(new URL('./fixtures/glyphs/GlyphsUnitTestSans3.glyphs', import.meta.url)), fileName: 'GlyphsUnitTestSans3.glyphs' });
  const f = deepFreeze(r.font);
  const master = f.masters[0].id;
  const m = infoModel({ font: f, glyph: 'h', master, layer: f.glyphs.h.layers[master], selection: [], measure: measureLayer });
  assert.ok(m.smart.length, 'h places a smart component');
  for (const row of m.smart) {
    const part = f.glyphs[row.base];
    assert.deepEqual(row.axes.map((a) => a.name), part.axes.map((a) => a.name));
    for (const a of row.axes) assert.ok(a.value >= a.min && a.value <= a.max && a.shown === Math.round(a.value * 100) / 100);
  }
});

test('info: the glyph line shows name, Unicode, sidebearings and width', () => {
  // Bold n has unequal sidebearings, so a line that swapped left and right would fail.
  assert.deepEqual(glyphInfo(font, 'n', font.glyphs.n.layers[bold.id]), { name: 'n', unicode: 'U+006E', left: '50', width: '600', right: '90', keys: { left: null, right: null } });
  const empty = { ...layer, paths: [], components: [] };
  assert.deepEqual([glyphInfo(font, 'n', empty).left, glyphInfo(font, 'n', empty).right], ['—', '—'], 'an empty layer has no sidebearings');
});

test('info: spacing links in words, made by setMetricsKey, the layer\'s own over the shared one', async () => {
  const s = createSession({ font: createSampleFont() });
  await runCommand(s, 'edit setMetricsKey glyph=n side=right key.glyph=o key.side=left key.factor=-0.5 key.offset=-10');
  await runCommand(s, 'edit setMetricsKey glyph=n side=left key.glyph=v');
  await runCommand(s, 'edit setMetricsKey glyph=n side=left key.value=60 master=Light');
  const keys = (m) => glyphInfo(s.font, 'n', s.font.glyphs.n.layers[m.id]).keys;
  assert.deepEqual(keys(light), { left: '60 u', right: "as o's left × −0.5 − 10" }, 'the source by name, not its id; a true minus on the factor');
  assert.deepEqual(keys(bold), { left: "as v's left", right: "as o's left × −0.5 − 10" }, 'a master without its own link shows the shared one');
});

test('info: several points selected give the size of their box', () => {
  const nodes = layer.paths[0].points.filter((p) => p.kind === 'node');
  const two = [nodes[0], nodes[1]];
  const m = at(two.map((p) => p.id));
  assert.equal(m.kind, 'many');
  assert.deepEqual(m.size, { width: Math.abs(two[1].x - two[0].x), height: Math.abs(two[1].y - two[0].y) });
  assert.equal(at([nodes[0].id]).kind, 'one', 'one point has coordinates, not a size');
});
