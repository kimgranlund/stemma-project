import { test } from 'node:test';
import assert from 'node:assert/strict';

import { componentPaths, layerBounds } from '../src/core/model.js';
import { checkCompatibility } from '../src/core/checks.js';
import { readGlif, writeGlif } from '../src/store/glif.js';
import { createSampleFont } from '../src/data/sampleFont.js';
import { createSession } from '../src/agent/session.js';
import { runCommand } from '../src/agent/cli.js';
import { createMemoryFS } from '../src/store/fs.js';
import { saveProject, loadProject } from '../src/store/project.js';

const build = async (s, steps, why = 'build') => runCommand(s, `edit ${JSON.stringify(steps)} -- ${why}`);

test('glif: a component with a transform reads into the model and writes back', () => {
  const src = '<glyph name="Aacute" format="2"><advance width="600"/><outline><component base="A" identifier="c4"/><component base="acutecomb" xScale="0.9" yScale="0.9" xOffset="300" yOffset="120"/></outline></glyph>';
  const { layer } = readGlif(src, 'm1');
  assert.deepEqual(layer.components, [
    { id: 'c4', base: 'A', transform: [1, 0, 0, 1, 0, 0] },
    { id: 'c5', base: 'acutecomb', transform: [0.9, 0, 0, 0.9, 300, 120] },
  ]);
  assert.equal(layer.seq, 5, 'new ids come after the highest id in use');
  const out = writeGlif({ name: 'Aacute', unicodes: [] }, layer);
  assert.match(out, /<component base="acutecomb" xScale="0.9" yScale="0.9" xOffset="300" yOffset="120" identifier="c5"\/>/);
  assert.deepEqual(readGlif(out, 'm1').layer.components, layer.components);
});

test('componentPaths flattens nested components with their transforms composed', async () => {
  const s = createSession({ font: createSampleFont() });
  await build(s, [{ op: 'createGlyph', args: { name: 'v.one' } }, { op: 'addComponent', args: { base: 'v', x: 100 } }]);
  await build(s, [{ op: 'createGlyph', args: { name: 'v.two' } }, { op: 'addComponent', args: { base: 'v.one', x: 10, y: 5 } }]);
  const layer = s.font.glyphs['v.two'].layers['m-light'];
  const paths = componentPaths(layer, s.font);
  assert.equal(paths.length, 1);
  assert.match(paths[0].id, /^c\d+:c\d+:p\d+$/);
  assert.deepEqual(layerBounds(layer, s.font), { xMin: 110, yMin: 5, xMax: 610, yMax: 505 });
  assert.equal(layerBounds(layer), null, 'without the font a layer of components draws nothing');
});

test('a component cycle through another glyph is refused', async () => {
  const s = createSession({ font: createSampleFont() });
  await build(s, [{ op: 'createGlyph', args: { name: 'a1' } }, { op: 'addComponent', args: { base: 'o' } }]);
  await assert.rejects(build(s, [{ op: 'addComponent', glyph: 'o', args: { base: 'a1' } }]), /loop/);
});

test('undoing a rename puts the components back on the old name', async () => {
  const s = createSession({ font: createSampleFont() });
  await build(s, [{ op: 'createGlyph', args: { name: 'o.copy' } }, { op: 'addComponent', args: { base: 'o' } }]);
  await runCommand(s, 'edit renameGlyph name=o to=o.ss01 -- Rename');
  assert.equal(s.font.glyphs['o.copy'].layers['m-bold'].components[0].base, 'o.ss01');
  await runCommand(s, 'undo');
  assert.equal(s.font.glyphs['o.copy'].layers['m-bold'].components[0].base, 'o');
});

test('compatibility checks compare components across masters', () => {
  const a = { paths: [], components: [{ id: 'c1', base: 'A', transform: [1, 0, 0, 1, 0, 0] }] };
  const b = { paths: [], components: [] };
  assert.equal(checkCompatibility({ m1: a, m2: b })[0].code, 'incompatible');
  assert.deepEqual(checkCompatibility({ m1: a, m2: { ...a } }), []);
});

test('the canvas outline and render include components', async () => {
  const s = createSession({ font: createSampleFont() });
  await build(s, [{ op: 'createGlyph', args: { name: 'o.copy' } }, { op: 'addComponent', args: { base: 'o' } }]);
  assert.equal(s.state.glyph, 'o.copy');
  assert.equal(s.live().layer.paths.length, 2);
  assert.match(s.tools.render(), /d="M/);
  assert.equal(s.tools.context().components[0].base, 'o');
});

test('components save to UFO and open again', async () => {
  const s = createSession({ font: createSampleFont() });
  await build(s, [{ op: 'createGlyph', args: { name: 'o.copy' } }, { op: 'addComponent', args: { base: 'o', x: { Light: 10, Bold: 20 } } }]);
  const fs = createMemoryFS();
  await saveProject(fs, s.font);
  const { font } = await loadProject(fs);
  assert.deepEqual(font.glyphs['o.copy'].layers['m-bold'].components, s.font.glyphs['o.copy'].layers['m-bold'].components);
  assert.equal(font.glyphs['o.copy'].layers['m-bold'].components[0].transform[4], 20);
});
