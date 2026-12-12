// A derived italic sibling, sheared at export from the same source (issue #85).
// Fonts are read back with opentype.js, independent of Stemma's table writers.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { readSources } from '../src/store/ufo.js';
import { compileFonts } from '../src/export/compile.js';
import { normalizeDerived } from '../src/export/derive.js';
import * as opentype from '../src/vendor/opentype/opentype.min.mjs';
import { setup } from './support/files.js';
import { createSession } from '../src/agent/session.js';
import { createSampleFont } from '../src/data/sampleFont.js';
import { createFileService } from '../src/store/files.js';

const FIXTURE = fileURLToPath(new URL('./fixtures/export/', import.meta.url));
async function readDir(dir, prefix = '') {
  const out = [];
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const p = prefix ? `${prefix}/${e.name}` : e.name;
    if (e.isDirectory()) out.push(...(await readDir(join(dir, e.name), p)));
    else out.push([p, new Uint8Array(await readFile(join(dir, e.name)))]);
  }
  return out;
}
async function fixture() {
  const tree = new Map((await readDir(FIXTURE)).map(([p, d]) => [`src/${p}`, d]));
  const { font } = readSources(tree, 'src/Exp.designspace');
  return { tree, font };
}
const parse = (b) => opentype.parse(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength));
const onCurve = (g) => g.path.commands.filter((c) => c.x != null).map((c) => [c.x, c.y]);
const byName = (f, name) => { for (let i = 0; i < f.numGlyphs; i++) { const g = f.glyphs.get(i); if (g.name === name) return g; } return null; };
const geometry = (font) => JSON.stringify(Object.entries(font.glyphs).map(([n, g]) => [n, Object.entries(g.layers).map(([m, l]) => [m, l.width, l.paths])]));
const TAN9 = Math.tan((9 * Math.PI) / 180);

async function build(font, tree, format, only) {
  const r = await compileFonts(font, { format, tree, srcDir: 'src', only, now: Date.UTC(2026, 11, 12) });
  assert.deepEqual(r.failed, []);
  return r.fonts[0];
}

test('derive: a 9° italic of Regular moves each point by y × tan 9°, keeps the baseline and the advances', async () => {
  const { tree, font } = await fixture();
  const before = JSON.stringify(font.glyphs);
  font.settings = { font: { derivedStyles: { [font.masters[0].id]: { angle: 9 } } }, agent: {} };
  for (const format of ['otf', 'ttf']) {
    const upright = parse((await build(font, tree, format, 'Regular')).bytes);
    const built = await build(font, tree, format, 'Italic');
    const italic = parse(built.bytes);
    assert.equal(built.target.kind, 'derived');
    const uH = upright.charToGlyph('H'), iH = italic.charToGlyph('H');
    assert.equal(iH.advanceWidth, uH.advanceWidth, 'advances stay through the shear');
    const want = onCurve(uH).map(([x, y]) => [x + y * TAN9, y]);
    const got = onCurve(iH);
    assert.equal(got.length, want.length);
    for (const [x, y] of want) assert.ok(got.some(([gx, gy]) => gy === y && Math.abs(gx - x) <= 1), `${format}: a point at (${x.toFixed(1)}, ${y}) in the italic H`);
    // The stem corner at y 700 moves 111 units; its baseline foot stays.
    assert.ok(got.some(([x, y]) => y === 700 && x === 161));
    assert.ok(got.some(([x, y]) => y === 0 && x === 50));
    // A composite of H (Hdup, offset 50) is decomposed and sheared, its advance unchanged.
    const iD = byName(italic, 'Hdup');
    assert.equal(iD.advanceWidth, byName(upright, 'Hdup').advanceWidth);
    for (const [x, y] of got) assert.ok(onCurve(iD).some(([dx, dy]) => dy === y && Math.abs(dx - (x + 50)) <= 1));
  }
  assert.equal(JSON.stringify(font.glyphs), before, 'the masters are untouched');
});

test('derive: names, style map and italic flags link the italic to its upright; a rebuild is byte for byte the same', async () => {
  const { tree, font } = await fixture();
  const semi = font.masters.find((m) => m.name === 'SemiBold');
  font.settings = { font: { derivedStyles: { [font.masters[0].id]: { angle: 9 }, [semi.id]: { angle: 9 } } }, agent: {} };
  const r = await compileFonts(font, { format: 'otf', tree, srcDir: 'src', masters: true, now: Date.UTC(2026, 11, 12) });
  const byStyle = Object.fromEntries(r.fonts.map((f) => [f.target.styleName, parse(f.bytes)]));
  assert.deepEqual(Object.keys(byStyle).sort(), ['Black', 'BlackCondensed', 'Condensed', 'Italic', 'Regular', 'SemiBold', 'SemiBold Italic']);
  const n = (f, id) => f.names.windows?.[{ 1: 'fontFamily', 2: 'fontSubfamily', 6: 'postScriptName', 16: 'preferredFamily', 17: 'preferredSubfamily' }[id]]?.en ?? f.names[{ 1: 'fontFamily', 2: 'fontSubfamily', 6: 'postScriptName', 16: 'preferredFamily', 17: 'preferredSubfamily' }[id]]?.en;
  const I = byStyle.Italic, R = byStyle.Regular, SI = byStyle['SemiBold Italic'], S = byStyle.SemiBold;
  assert.equal(n(I, 1), n(R, 1), 'Italic shares the family with Regular');
  assert.equal(n(I, 2), 'Italic');
  assert.equal(n(SI, 1), n(S, 1), 'SemiBold Italic links to SemiBold');
  assert.equal(n(SI, 2), 'Italic');
  assert.equal(n(SI, 17), 'SemiBold Italic');
  assert.notEqual(n(I, 6), n(R, 6));
  assert.match(n(SI, 6), /SemiBoldItalic$/);
  for (const f of [I, SI]) {
    assert.equal(f.tables.post.italicAngle, -9);
    assert.equal(f.tables.os2.fsSelection & 1, 1, 'fsSelection ITALIC');
    assert.equal(f.tables.os2.fsSelection & 0x40, 0, 'not REGULAR');
    assert.equal(f.tables.head.macStyle & 2, 2, 'macStyle italic');
    assert.ok(f.tables.hhea.caretSlopeRun > 0);
  }
  assert.equal(R.tables.post.italicAngle, 0, 'the upright stays upright');
  assert.equal(S.tables.os2.usWeightClass, SI.tables.os2.usWeightClass);

  const again = await compileFonts(font, { format: 'otf', tree, srcDir: 'src', only: 'Italic', now: Date.UTC(2026, 11, 12) });
  const first = r.fonts.find((f) => f.target.styleName === 'Italic');
  assert.deepEqual(again.fonts[0].bytes, first.bytes, 'rebuilding does not shear a second time');
});

test('derive: bad recipes are refused, swaps wait for the policy decision, and a lost source blocks only its own italic', async () => {
  const t = { styleName: 'Medium' };
  assert.throws(() => normalizeDerived({ angle: 0 }, t), /angle/);
  assert.throws(() => normalizeDerived({ angle: 60 }, t), /angle/);
  assert.throws(() => normalizeDerived({ angle: 9, swaps: [['zero', 'zero.slash']] }, t), /swaps are not built yet/);
  assert.throws(() => normalizeDerived({ angle: 9, overlap: 'sometimes' }, t), /overlap/);
  assert.equal(normalizeDerived({ angle: 9 }, t).styleName, 'Medium Italic');
  assert.equal(normalizeDerived({ angle: 9 }, { styleName: 'Regular' }).styleName, 'Italic');

  const { tree, font } = await fixture();
  font.settings = { font: { derivedStyles: { 'instance:Gone': { angle: 9 }, [font.masters[0].id]: { angle: 9 } } }, agent: {} };
  const r = await compileFonts(font, { format: 'ttf', tree, srcDir: 'src', masters: true });
  assert.ok(r.fonts.some((f) => f.target.styleName === 'Italic'), 'the valid italic still builds');
  assert.ok(r.notes.some((x) => /instance:Gone/.test(x)));
});

test('derive: set, preview and clear through the CLI; the recipe is saved and reopened; preview never touches the master', async () => {
  const { session, run, store } = setup();
  const master = JSON.stringify(session.font.glyphs);
  const p = await run('derive preview Light --angle 9 --glyph n');
  assert.equal(p.angle, 9);
  const light = session.font.glyphs.n.layers['m-light'];
  const node = light.paths[0].points.find((q) => q.kind === 'node' && q.y > 300);
  assert.ok(p.nodes.some((q) => Math.abs(q.y - node.y) < 0.01 && Math.abs(q.x - (node.x + node.y * TAN9)) < 0.01));
  assert.equal(JSON.stringify(session.font.glyphs), master, 'a preview changes nothing');
  assert.equal(session.font.settings?.font?.derivedStyles, undefined, 'and keeps no recipe');

  const s = await run('derive set Light --angle 9 --style "Light Italic"');
  assert.equal(s.builds.styleName, 'Light Italic');
  const e = await run('export ttf');
  assert.deepEqual(e.fonts, ['Light', 'Bold', 'Light Italic']);
  await run('save');

  const again = createSession({ font: createSampleFont(), glyph: 'n' });
  const files = createFileService({ store, session: again, newSessionId: () => 'test0002' });
  await files.open({ project: session.files.projectId });
  assert.deepEqual(files.derive({ action: 'list' }).derived.map((d) => [d.styleName, d.from, d.angle]), [['Light Italic', 'Light', 9]]);
  assert.equal(geometry(again.font), geometry(session.font), 'the master reopens unchanged');

  const c = await run('derive clear Light');
  assert.equal(c.cleared, 'Light');
  assert.deepEqual((await run('export ttf')).fonts, ['Light', 'Bold']);
  await assert.rejects(run('derive set Heavy --angle 9'), /no master or instance "Heavy"/);
});
