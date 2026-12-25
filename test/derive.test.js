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

test('derive: bad recipes and bad swaps are refused, and a lost source blocks only its own italic', async () => {
  const t = { styleName: 'Medium' };
  assert.throws(() => normalizeDerived({ angle: 0 }, t), /angle/);
  assert.throws(() => normalizeDerived({ angle: 60 }, t), /angle/);
  assert.deepEqual(normalizeDerived({ angle: 9, swaps: ['zero=zero.slash'] }, t).swaps, [['zero', 'zero.slash']]);
  assert.throws(() => normalizeDerived({ angle: 9, swaps: [['zero', 'zero.slash'], ['zero.slash', 'zero.alt']] }, t), /more than one swap/);
  assert.throws(() => normalizeDerived({ angle: 9, swaps: ['zero=zero'] }, t), /itself/);
  assert.throws(() => normalizeDerived({ angle: 9, swaps: ['zero'] }, t), /two glyph names/);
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
  const e = await run('export ttf --propose');
  assert.deepEqual(e.fonts, ['Light', 'Bold', 'Light Italic']);
  await run('save');

  const again = createSession({ font: createSampleFont(), glyph: 'n' });
  const files = createFileService({ store, session: again, newSessionId: () => 'test0002' });
  await files.open({ project: session.files.projectId });
  assert.deepEqual(files.derive({ action: 'list' }).derived.map((d) => [d.styleName, d.from, d.angle]), [['Light Italic', 'Light', 9]]);
  assert.equal(geometry(again.font), geometry(session.font), 'the master reopens unchanged');

  const c = await run('derive clear Light');
  assert.equal(c.cleared, 'Light');
  assert.deepEqual((await run('export ttf --propose')).fonts, ['Light', 'Bold']);
  await assert.rejects(run('derive set Heavy --angle 9'), /no master or instance "Heavy"/);
});

test('derive: a swap exchanges drawings, advances and anchors; Unicode stays with the name and composites follow', async () => {
  const { tree, font } = await fixture();
  const before = JSON.stringify(font.glyphs);
  const regular = font.masters[0].id;
  font.settings = { font: { derivedStyles: { [regular]: { angle: 9, swaps: [['H', 'O']] } } }, agent: {} };
  for (const format of ['otf', 'ttf']) {
    const r = await compileFonts(font, { format, tree, srcDir: 'src', masters: true, now: Date.UTC(2026, 11, 12) });
    const up = parse(r.fonts.find((f) => f.target.styleName === 'Regular').bytes);
    const built = r.fonts.find((f) => f.target.styleName === 'Italic');
    const it = parse(built.bytes);
    assert.ok(built.notes.some((n) => /H and O swapped/.test(n)));
    // U+0048 still maps to the glyph named H, which now draws O, sheared, at O's advance.
    const H = it.charToGlyph('H');
    assert.equal(H.name, 'H');
    assert.equal(H.advanceWidth, up.charToGlyph('O').advanceWidth);
    const wantH = onCurve(up.charToGlyph('O')).map(([x, y]) => [x + y * TAN9, y]);
    for (const [x, y] of wantH) assert.ok(onCurve(H).some(([gx, gy]) => Math.abs(gy - y) <= 1 && Math.abs(gx - x) <= 1.5), `${format}: O's point (${x.toFixed(1)}, ${y}) under H`);
    assert.equal(it.charToGlyph('O').advanceWidth, up.charToGlyph('H').advanceWidth);
    // Hdup places H by name, so it follows the swap and draws O.
    const D = byName(it, 'Hdup');
    for (const [x, y] of onCurve(H)) assert.ok(onCurve(D).some(([dx, dy]) => dy === y && Math.abs(dx - (x + 50)) <= 1));
    // The upright is untouched.
    assert.ok(onCurve(up.charToGlyph('H')).some(([x, y]) => x === 50 && y === 700));
  }
  assert.equal(JSON.stringify(font.glyphs), before, 'the masters are untouched');
});

test('derive: a bad swap blocks only its own italic and names the glyphs', async () => {
  const { tree, font } = await fixture();
  const [regular, semi] = [font.masters[0].id, font.masters.find((m) => m.name === 'SemiBold').id];
  const skipped = [...(await import('../src/export/sources.js')).skipExportGlyphs(font)][0];
  const cases = [
    [[['H', 'zero.slash']], /names zero.slash, which this font does not have/],
    [[['H', skipped]], new RegExp(`names ${skipped}, which is left out of the export`)],
    [[['H', 'D']], /component cycle: H -> C -> H/],
    [[['.notdef', 'O']], /names .notdef, which stays glyph 0/],
  ];
  // C places H, D places C: after H=D, H draws D's drawing, which reaches H again through C.
  for (const [name, base] of [['C', 'H'], ['D', 'C']]) {
    const g = structuredClone(font.glyphs.Hdup);
    g.name = name; delete g.id;
    for (const l of Object.values(g.layers)) { l.glyph = name; l.components = l.components.map((c) => ({ ...c, base })); }
    font.glyphs[name] = g;
  }
  for (const [swaps, why] of cases) {
    font.settings = { font: { derivedStyles: { [regular]: { angle: 9, swaps }, [semi]: { angle: 9 } } }, agent: {} };
    const r = await compileFonts(font, { format: 'ttf', tree, srcDir: 'src', masters: true });
    assert.deepEqual(r.failed.map((f) => f.font), ['Italic']);
    assert.match(r.failed[0].reason, why);
    assert.ok(r.fonts.some((f) => f.target.styleName === 'SemiBold Italic'), 'the other italic still builds');
    assert.ok(r.fonts.some((f) => f.target.styleName === 'Regular'), 'the upright still builds');
  }
  // A smart part cannot be swapped: its placements are already drawn out.
  font.glyphs.O.axes = [{ name: 'Width', min: 0, max: 1 }];
  font.settings = { font: { derivedStyles: { [regular]: { angle: 9, swaps: [['H', 'O']] } } }, agent: {} };
  const r = await compileFonts(font, { format: 'ttf', tree, srcDir: 'src', only: 'Italic' }).catch((e) => ({ error: e }));
  assert.match(r.error?.message ?? r.failed?.[0]?.reason ?? '', /smart component/);
});

test('derive: the italic of a font with no .notdef gets a slanted box; swaps are set and refused on the command line', async () => {
  const { run, downloads } = setup();
  await assert.rejects(run('derive set Light --angle 9 --swap n=zero'), /zero, which this font does not have/);
  const s = await run('derive set Light --angle 9 --swap n=o');
  assert.deepEqual(s.recipe.swaps, [['n', 'o']]);
  const p = await run('derive preview Light --glyph n');
  assert.ok(p.nodes.length > 0);
  const r = await run('export ttf --only "Light Italic" --propose');
  await run(`accept ${r.proposal}`);
  const f = parse(downloads.at(-1).bytes);
  const box = onCurve(f.glyphs.get(0));
  assert.ok(box.length >= 4);
  // The box's corners: on the baseline-free outer rectangle, x grows with y by tan 9°.
  const ys = [...new Set(box.map(([, y]) => y))];
  const left = (y) => Math.min(...box.filter(([, by]) => by === y).map(([x]) => x));
  const [lo, hi] = [Math.min(...ys), Math.max(...ys)];
  assert.ok(Math.abs((left(hi) - left(lo)) - (hi - lo) * TAN9) <= 1, '.notdef is slanted with the rest');
  // U+006E draws o now (two contours, a bowl and its counter), and U+006F draws n (one).
  const contours = (g) => g.path.commands.filter((c) => c.type === 'M').length;
  assert.deepEqual([contours(f.charToGlyph('n')), contours(f.charToGlyph('o'))], [2, 1]);
});

test('derive: a swapped drawing that places its own partner keeps its shape (zero.slash built from zero)', async () => {
  const { tree, font } = await fixture();
  // Hdup is H placed 50 units right, like a zero.slash built from zero.
  font.settings = { font: { derivedStyles: { [font.masters[0].id]: { angle: 9, swaps: [['H', 'Hdup']] } } }, agent: {} };
  const r = await compileFonts(font, { format: 'otf', tree, srcDir: 'src', masters: true, now: Date.UTC(2026, 11, 12) });
  assert.deepEqual(r.failed, []);
  const up = parse(r.fonts.find((f) => f.target.styleName === 'Regular').bytes);
  const it = parse(r.fonts.find((f) => f.target.styleName === 'Italic').bytes);
  // U+0048 now draws the old Hdup: the old H, 50 units right, sheared, at Hdup's advance.
  const H = it.charToGlyph('H');
  assert.equal(H.advanceWidth, byName(up, 'Hdup').advanceWidth);
  for (const [x, y] of onCurve(up.charToGlyph('H'))) assert.ok(onCurve(H).some(([gx, gy]) => gy === y && Math.abs(gx - (x + 50 + y * TAN9)) <= 1));
  // And Hdup draws the old H.
  for (const [x, y] of onCurve(up.charToGlyph('H'))) assert.ok(onCurve(byName(it, 'Hdup')).some(([gx, gy]) => gy === y && Math.abs(gx - (x + y * TAN9)) <= 1));
});

test('derive: placements bound live to an anchor or width follow the swapped drawing', async () => {
  const { tree, font } = await fixture();
  const masters = font.masters.map((m) => m.id);
  const anchor = (name, x, y) => ({ id: `a-${name}`, name, x, y });
  for (const m of masters) {
    font.glyphs.H.layers[m].anchors = [anchor('top', 300, 700)];
    font.glyphs.O.layers[m].anchors = [anchor('top', 100, 900)];
    font.glyphs.q.layers[m].anchors = [anchor('_top', 0, 0)];
  }
  font.glyphs.Hq = {
    name: 'Hq', unicodes: [],
    layers: Object.fromEntries(masters.map((m) => [m, { glyph: 'Hq', masterId: m, width: font.glyphs.H.layers[m].width, paths: [], components: [
      { id: 'c1', base: 'H', transform: [1, 0, 0, 1, 0, 0], bind: { mode: 'live', width: true } },
      { id: 'c2', base: 'q', transform: [1, 0, 0, 1, 300, 700], bind: { mode: 'live', anchor: 'top' } },
    ] }])),
  };
  font.settings = { font: { derivedStyles: { [masters[0]]: { angle: 9, overlap: 'keep', swaps: [['H', 'O']] } } }, agent: {} };
  const r = await compileFonts(font, { format: 'otf', tree, srcDir: 'src', masters: true, now: Date.UTC(2026, 11, 12) });
  assert.deepEqual(r.failed, []);
  const up = parse(r.fonts.find((f) => f.target.styleName === 'Regular').bytes);
  const it = parse(r.fonts.find((f) => f.target.styleName === 'Italic').bytes);
  assert.equal(byName(it, 'Hq').advanceWidth, up.charToGlyph('O').advanceWidth, 'the bound width follows O');
  // q's outline moves with the anchor: from (300, 700) on H to (100, 900) on O, then sheared.
  const q = onCurve(up.charToGlyph('q'));
  const Hq = onCurve(byName(it, 'Hq'));
  for (const [x, y] of q) assert.ok(Hq.some(([gx, gy]) => gy === y + 900 && Math.abs(gx - (x + 100 + (y + 900) * TAN9)) <= 1), `q's point (${x}, ${y}) at O's top`);
});

test('derive: a .notdef left out of the export gives the italic a slanted box, not an upright one', async () => {
  const { tree, font } = await fixture();
  const i = font.designspace.extra.findIndex((x) => /public.skipExportGlyphs/.test(x));
  font.designspace.extra[i] = font.designspace.extra[i].replace(/(<key>public.skipExportGlyphs<\/key>\s*<array>)/, '$1<string>.notdef</string>');
  const { skipExportGlyphs } = await import('../src/export/sources.js');
  assert.ok(skipExportGlyphs(font).has('.notdef'));
  font.settings = { font: { derivedStyles: { [font.masters[0].id]: { angle: 9 } } }, agent: {} };
  const r = await compileFonts(font, { format: 'ttf', tree, srcDir: 'src', masters: true, now: Date.UTC(2026, 11, 12) });
  const box = (style) => onCurve(parse(r.fonts.find((f) => f.target.styleName === style).bytes).glyphs.get(0));
  const it = box('Italic');
  assert.notDeepEqual(it, box('Regular'));
  const ys = it.map(([, y]) => y);
  const left = (y) => Math.min(...it.filter(([, by]) => by === y).map(([x]) => x));
  const [lo, hi] = [Math.min(...ys), Math.max(...ys)];
  assert.ok(Math.abs((left(hi) - left(lo)) - (hi - lo) * TAN9) <= 1);
});

test('derive: a mirrored placement drawn in from a swap partner keeps its area under overlap removal', async () => {
  const { tree, font } = await fixture();
  // Hdup becomes a mirrored H overlapping an O: the swap draws the H in, still mirrored.
  for (const l of Object.values(font.glyphs.Hdup.layers)) l.components = [{ ...l.components[0], transform: [-1, 0, 0, 1, 600, 0] }, { id: 'cO', base: 'O', transform: [1, 0, 0, 1, 0, 0] }];
  const area = (g) => { let a = 0; const pts = []; for (const c of g.path.commands) { if (c.type === 'M') pts.push([[c.x, c.y]]); else if (c.x != null) pts.at(-1).push([c.x, c.y]); } for (const p of pts) for (let i = 0; i < p.length; i++) { const [x0, y0] = p[i], [x1, y1] = p[(i + 1) % p.length]; a += x0 * y1 - x1 * y0; } return Math.abs(a) / 2; };
  font.settings = { font: { derivedStyles: { [font.masters[0].id]: { angle: 9 } } }, agent: {} };
  const plain = parse((await compileFonts(font, { format: 'otf', tree, srcDir: 'src', only: 'Italic' })).fonts[0].bytes);
  font.settings.font.derivedStyles[font.masters[0].id].swaps = [['H', 'Hdup']];
  const swapped = parse((await compileFonts(font, { format: 'otf', tree, srcDir: 'src', only: 'Italic' })).fonts[0].bytes);
  // The on-curve polygon area is a stable proxy: the same drawing, sheared the same way, encloses the same polygon.
  assert.ok(Math.abs(area(swapped.charToGlyph('H')) - area(byName(plain, 'Hdup'))) < 1, 'the swapped H is the old Hdup, area for area');
});

test('derive: a binding that could not follow before the swap does not block the italic', async () => {
  const { tree, font } = await fixture();
  const masters = font.masters.map((m) => m.id);
  for (const m of masters) { font.glyphs.H.layers[m].anchors = [{ id: 'a1', name: 'top', x: 300, y: 700 }]; font.glyphs.O.layers[m].anchors = [{ id: 'a2', name: 'top', x: 100, y: 900 }]; }
  // q has no _top, so this placement never resolved, upright or italic.
  font.glyphs.Hq = { name: 'Hq', unicodes: [], layers: Object.fromEntries(masters.map((m) => [m, { glyph: 'Hq', masterId: m, width: 600, paths: [], components: [
    { id: 'c1', base: 'H', transform: [1, 0, 0, 1, 0, 0] }, { id: 'c2', base: 'q', transform: [1, 0, 0, 1, 300, 700], bind: { mode: 'live', anchor: 'top' } }] }])) };
  font.settings = { font: { derivedStyles: { [masters[0]]: { angle: 9, swaps: [['H', 'O']] } } }, agent: {} };
  const r = await compileFonts(font, { format: 'ttf', tree, srcDir: 'src', only: 'Italic' });
  assert.deepEqual(r.failed, []);
  assert.ok(r.notes.some((n) => /^Italic: 1 live placement stays where the drawing before the swap had it: Hq \(q has no _top anchor\)/.test(n)), r.notes.join('\n'));
  // A negative control: O loses its top, so the bound q can no longer follow H's drawing after the swap.
  for (const m of masters) { font.glyphs.q.layers[m].anchors = [{ id: 'a3', name: '_top', x: 0, y: 0 }]; delete font.glyphs.O.layers[m].anchors; }
  const bad = await compileFonts(font, { format: 'ttf', tree, srcDir: 'src', masters: true });
  assert.match(bad.failed.find((f) => f.font === 'Italic')?.reason ?? '', /Hq: nothing placed before q has a top anchor/);
});

test('a derive restore line keeps each name one word, quotes and spaces included (#705)', async () => {
  const { session, run } = setup();
  const { createModelTools } = await import('../src/tools/modelTools.js');
  const { registry } = await import('../src/kernel/index.js');
  const mt = createModelTools(registry);
  const recipes = () => JSON.stringify(session.font.settings?.font?.derivedStyles ?? null);
  await run('derive set Bold --angle 8 --style "Bold it\'s" --styleMapStyleName "bold italic" --ps "It\'s \\u0022B\\u0022 --on"');
  const named = recipes();
  assert.match(named, /"postscriptFontName":"It's \\"B\\" --on"/);
  await run(JSON.parse((await mt.dispatch(session, 'derive', { action: 'set', target: 'Bold', angle: 3 })).content).restore);
  assert.equal(recipes(), named);
});

test('derive as a model tool: set answers with a restore line that puts the recipe back exactly, and each call replays as its CLI line', async () => {
  const { session, run } = setup();
  const { createModelTools } = await import('../src/tools/modelTools.js');
  const { registry } = await import('../src/kernel/index.js');
  const mt = createModelTools(registry);
  const recipes = () => JSON.stringify(session.font.settings?.font?.derivedStyles ?? null);

  // From no recipe: restore clears it.
  const first = await mt.dispatch(session, 'derive', { action: 'set', target: 'Light', angle: 9, swaps: ['n=v'] });
  assert.ok(!first.isError, first.content);
  const r1 = JSON.parse(first.content);
  assert.equal(r1.restore, 'derive clear m-light');
  const set1 = recipes();

  // From a recipe: restore sets every field back.
  const r2 = JSON.parse((await mt.dispatch(session, 'derive', { action: 'set', target: 'Light', angle: 12, styleName: 'Light Slanted', swaps: [], overlap: 'keep', enabled: false })).content);
  assert.match(r2.restore, /^derive set m-light --angle 9 --style "Light Italic" --swap n=v --overlap remove --on$/);
  await run(r2.restore);
  assert.equal(recipes(), set1, 'the restore line puts the recipe back exactly');
  await run(r1.restore);
  assert.equal(recipes(), 'null');

  // The CLI spelling of a call does the same thing.
  const input = { action: 'set', target: 'Bold', angle: 10, styleName: 'Bold Oblique', swaps: ['o=v'], enabled: true };
  await mt.dispatch(session, 'derive', input);
  const viaTool = recipes();
  await run('derive clear Bold');
  await run(mt.cliLine('derive', input));
  assert.equal(recipes(), viaTool);

  // A preview leaves out the pane's SVGs, defaults to the glyph in view, and replays the same.
  session.state.glyph = 'o';
  const pin = { action: 'preview', target: 'Bold' };
  const p = JSON.parse((await mt.dispatch(session, 'derive', pin)).content);
  assert.equal(p.svg, undefined);
  assert.equal(p.glyph, 'o');
  const viaCli = await run(mt.cliLine('derive', pin));
  assert.equal(viaCli.glyph, 'o');
  assert.deepEqual(viaCli.nodes, p.nodes);

  // A clear with nothing to clear records nothing and offers no restore.
  const logged = session.state.log.length;
  const none = JSON.parse((await mt.dispatch(session, 'derive', { action: 'clear', target: 'Light' })).content);
  assert.equal(none.restore, undefined);
  assert.equal(session.state.log.length, logged);

  // Every change is in the session's record, as the line that does it.
  assert.deepEqual(session.state.log.filter((e) => e.tool === 'derive').map((e) => e.line.split(' --')[0]),
    ['derive set m-light', 'derive set m-light', 'derive set m-light', 'derive clear m-light', 'derive set m-bold', 'derive clear m-bold', 'derive set m-bold'], 'typed CLI lines are recorded too');

  // A style name that cannot be one CLI value is refused on both paths.
  for (const styleName of ['A "b" c', '--it', ' ']) {
    const bad = await mt.dispatch(session, 'derive', { action: 'set', target: 'Light', angle: 9, styleName });
    assert.ok(bad.isError && /style name/.test(bad.content), styleName);
  }
  // Spaces in a swap pair do not split the CLI line.
  const spaced = { action: 'set', target: 'Light', angle: 9, swaps: ['n = v'] };
  assert.equal(mt.cliLine('derive', spaced), 'derive set Light --angle 9 --swap n=v');
});

test('derive: a variable italic slants every master by the default master\'s recipe, swaps first, and names itself italic', async () => {
  const { compileVariable } = await import('../src/export/variable.js');
  const { tree, font: base } = await fixture();
  const withRecipe = (recipes) => ({ ...base, settings: { ...(base.settings ?? {}), font: { ...(base.settings?.font ?? {}), derivedStyles: recipes } } });
  assert.equal(await compileVariable(base, { tree, srcDir: 'src', italic: true }), null, 'no recipe on the default master, no variable italic');
  assert.equal(await compileVariable(withRecipe({ 'master.Regular': { angle: 9, enabled: false } }), { tree, srcDir: 'src', italic: true }), null, 'an off recipe builds nothing');

  const font = withRecipe({ 'master.Regular': { angle: 9, swaps: [['H', 'O']] }, 'master.Black': { angle: 12 } });
  const up = await compileVariable(font, { tree, srcDir: 'src', now: Date.UTC(2026, 11, 12) });
  const it = await compileVariable(font, { tree, srcDir: 'src', now: Date.UTC(2026, 11, 12), italic: true });
  assert.equal(it.font.fileName, 'Exp-Italic-VF.ttf');
  assert.ok(it.notes.some((n) => /Black's italic recipe differs/.test(n)), 'a master whose recipe differs is named');
  assert.deepEqual(it.font.instances, up.font.instances.map((s) => (/^(regular|roman|upright)$/i.test(s) ? 'Italic' : `${s} Italic`)));

  const fu = parse(up.font.bytes), fi = parse(it.font.bytes);
  // The fvar named instances themselves, through the name table.
  const { readSfnt } = await import('../src/export/sfnt.js');
  const fvarNames = (bytes, f) => {
    const t = readSfnt(bytes).tables.get('fvar');
    const dv = new DataView(t.buffer, t.byteOffset, t.byteLength);
    const [axesOff, axisCount, axisSize, count, size] = [dv.getUint16(4), dv.getUint16(8), dv.getUint16(10), dv.getUint16(12), dv.getUint16(14)];
    return Array.from({ length: count }, (_, i) => f.names.windows?.[dv.getUint16(axesOff + axisCount * axisSize + i * size)]?.en ?? f.names[dv.getUint16(axesOff + axisCount * axisSize + i * size)]?.en);
  };
  assert.deepEqual(fvarNames(it.font.bytes, fi), it.font.instances, 'fvar names the italic instances');
  assert.ok(fvarNames(it.font.bytes, fi).every((n) => /Italic$/.test(n)));
  assert.equal(fi.tables.post.italicAngle, -9);
  assert.equal(fi.tables.os2.fsSelection & 1, 1, 'fsSelection italic');
  assert.equal(fi.tables.head.macStyle & 2, 2, 'macStyle italic');
  assert.equal(fu.tables.post.italicAngle, 0, 'the upright stays upright');

  // At every master's location: the italic's H is the upright's O, slanted by 9°, with O's advance, and H keeps its code point.
  const glyph = (f, name) => { for (let i = 0; i < f.numGlyphs; i++) { const g = f.glyphs.get(i); if (g.name === name) return g; } return null; };
  for (const m of font.masters) {
    const loc = { wght: m.location.wght, wdth: m.location.wdth };
    const o = fu.variation.getTransform(glyph(fu, 'O'), loc);
    const h = fi.variation.getTransform(glyph(fi, 'H'), loc);
    assert.equal(h.advanceWidth, o.advanceWidth, `${m.name}: H carries O's advance`);
    const po = o.path.commands.filter((c) => c.x != null), ph = h.path.commands.filter((c) => c.x != null);
    assert.equal(ph.length, po.length, `${m.name}: same points`);
    const err = Math.max(...po.map((c, i) => Math.abs(ph[i].x - (c.x + c.y * TAN9)) + Math.abs(ph[i].y - c.y)));
    assert.ok(err <= 1.5, `${m.name}: H is O slanted, within rounding (off by ${err})`);
  }
  assert.ok(glyph(fi, 'H').unicodes.includes(0x48), 'H keeps U+0048');
});

test('derive: the variable italic takes a custom name, never fails the upright, and the upright stays the last build', async () => {
  const { compileVariable } = await import('../src/export/variable.js');
  const { tree, font: base } = await fixture();
  const withRecipe = (r) => ({ ...base, settings: { ...(base.settings ?? {}), font: { ...(base.settings?.font ?? {}), derivedStyles: { 'master.Regular': r } } } });
  const it = await compileVariable(withRecipe({ angle: 9, styleName: 'Slanted' }), { tree, srcDir: 'src', italic: true });
  assert.equal(it.font.fileName, 'Exp-Slanted-VF.ttf');
  assert.ok(it.font.instances.every((n) => /Slanted$/.test(n)), it.font.instances.join(', '));

  // Through the store: a swap that cannot be made leaves the upright built, with a note.
  const { session, run } = setup();
  await run('derive set Light --angle 9');
  // The op takes a recipe as given (derive set would refuse the missing glyph), so the export meets it.
  session.tools.edit([{ op: 'setDerivedStyle', args: { target: 'm-light', recipe: { angle: 9, swaps: [['n', 'gone']] } } }]);
  await run('save');
  const p = await run('export variable --propose');
  assert.match(p.notes.join(' '), /variable italic is built too/);
  const bad = await run(`accept ${p.proposal}`);
  assert.equal(bad.exported, 'StemmaTest-VF.ttf');
  assert.match(JSON.stringify(bad), /Not built: the variable italic: .*gone/);

  await run('derive set Light --angle 9 --swap none');
  const p2 = await run('export variable --propose');
  const good = await run(`accept ${p2.proposal}`);
  assert.equal(good.exported, 'StemmaTest-variable.zip');
  assert.deepEqual(good.builds.map((b) => b.fileName), ['StemmaTest-Italic-VF.ttf', 'StemmaTest-VF.ttf'], 'the upright is the last build');
  const c = await session.files.compare({ text: 'nov' });
  assert.equal(c.target.id, 'm-light', 'a bare compare checks the upright');
  assert.equal(c.differences, 0);
});


// STAT as written: the design axes by tag and name, the elided fallback name, and each axis value.
async function readStat(bytes) {
  const { readSfnt } = await import('../src/export/sfnt.js');
  const tables = readSfnt(bytes).tables;
  // The name table's Windows records (platform 3), by name ID.
  const nb = tables.get('name'), nv = new DataView(nb.buffer, nb.byteOffset, nb.byteLength), names = {};
  for (let i = 0; i < nv.getUint16(2); i++) {
    const o = 6 + i * 12;
    if (nv.getUint16(o) !== 3) continue;
    const at = nv.getUint16(4) + nv.getUint16(o + 10);
    names[nv.getUint16(o + 6)] = Array.from({ length: nv.getUint16(o + 8) / 2 }, (_, k) => String.fromCharCode(nv.getUint16(at + k * 2))).join('');
  }
  const name = (id) => names[id];
  const t = tables.get('STAT');
  const dv = new DataView(t.buffer, t.byteOffset, t.byteLength);
  const tag = (o) => String.fromCharCode(...t.subarray(o, o + 4));
  const fixed = (o) => dv.getInt32(o) / 65536;
  const [axisCount, axesOff, valueCount, valuesOff] = [dv.getUint16(6), dv.getUint32(8), dv.getUint16(12), dv.getUint32(14)];
  const fb = tables.get('fvar'), fv = new DataView(fb.buffer, fb.byteOffset, fb.byteLength);
  return {
    fvarAxes: Array.from({ length: fv.getUint16(8) }, (_, i) => String.fromCharCode(...fb.subarray(fv.getUint16(4) + i * fv.getUint16(10), fv.getUint16(4) + i * fv.getUint16(10) + 4))),
    version: [dv.getUint16(0), dv.getUint16(2)],
    axes: Array.from({ length: axisCount }, (_, i) => [tag(axesOff + i * 8), name(dv.getUint16(axesOff + i * 8 + 4)), dv.getUint16(axesOff + i * 8 + 6)]),
    fallback: name(dv.getUint16(18)),
    values: Array.from({ length: valueCount }, (_, i) => {
      const o = valuesOff + dv.getUint16(valuesOff + i * 2);
      const format = dv.getUint16(o);
      return { format, axis: dv.getUint16(o + 2), flags: dv.getUint16(o + 4), name: name(dv.getUint16(o + 6)), value: fixed(o + 8), ...(format === 3 ? { linked: fixed(o + 12) } : {}) };
    }),
  };
}

test('derive: STAT pairs the variable upright and italic through an ital axis value; an upright with no italic has no ital axis', async () => {
  const { compileVariable } = await import('../src/export/variable.js');
  const { tree, font: base } = await fixture();
  const withRecipe = (r) => ({ ...base, settings: { ...(base.settings ?? {}), font: { ...(base.settings?.font ?? {}), derivedStyles: { 'master.Regular': r } } } });
  const font = withRecipe({ angle: 9 });
  const plain = await readStat((await compileVariable(font, { tree, srcDir: 'src' })).font.bytes);
  assert.deepEqual(plain.axes.map((a) => a[0]), ['wght', 'wdth'], 'no italic built beside it, no ital axis');
  assert.ok(plain.values.every((v) => v.axis < 2), 'and no ital value');

  const up = await readStat((await compileVariable(font, { tree, srcDir: 'src', linkItalic: true })).font.bytes);
  const it = await readStat((await compileVariable(font, { tree, srcDir: 'src', italic: true })).font.bytes);
  for (const s of [up, it]) {
    assert.deepEqual(s.version, [1, 1]);
    assert.deepEqual(s.axes, [['wght', 'Weight', 0], ['wdth', 'Width', 1], ['ital', 'Italic', 2]], 'ital follows the design axes in both files');
    assert.equal(s.fallback, 'Regular', 'the elided fallback says Regular, in the italic too');
    assert.deepEqual(s.fvarAxes, ['wght', 'wdth'], 'ital is in STAT only, not a variation axis');
  }
  assert.deepEqual(up.values.filter((v) => v.axis === 2), [{ format: 3, axis: 2, flags: 2, name: 'Roman', value: 0, linked: 1 }], 'the upright: Roman, elidable, linked to ital 1');
  assert.deepEqual(it.values.filter((v) => v.axis === 2), [{ format: 1, axis: 2, flags: 0, name: 'Italic', value: 1 }], 'the italic: ital 1, named');

  assert.deepEqual(it.values.filter((v) => v.axis < 2), up.values.filter((v) => v.axis < 2), 'the italic names its weights and widths as the upright does');
  const slanted = await readStat((await compileVariable(withRecipe({ angle: 9, styleName: 'Slanted' }), { tree, srcDir: 'src', italic: true })).font.bytes);
  assert.deepEqual(slanted.values.filter((v) => v.axis === 2), [{ format: 1, axis: 2, flags: 0, name: 'Slanted', value: 1 }], 'the value takes what the recipe adds to the name');
  assert.equal(slanted.fallback, 'Regular');

  // Through the store: the upright links only when its italic was built.
  const { unzipTree } = await import('../src/store/zip.js');
  const { session, run, downloads } = setup();
  const exportUpright = async () => {
    const p = await run('export variable --propose');
    const a = await run(`accept ${p.proposal}`);
    const d = downloads.at(-1);
    const bytes = a.exported.endsWith('.zip') ? [...(await unzipTree(d.bytes))].find(([k]) => k.endsWith('StemmaTest-VF.ttf'))[1] : d.bytes;
    return readStat(bytes);
  };
  await run('derive set Light --angle 9');
  session.tools.edit([{ op: 'setDerivedStyle', args: { target: 'm-light', recipe: { angle: 9, swaps: [['n', 'gone']] } } }]);
  await run('save');
  assert.deepEqual((await exportUpright()).values.filter((v) => v.linked === 1), [], 'the italic failed, so the upright links to nothing');
  await run('derive set Light --angle 9 --swap none');
  const paired = await exportUpright();
  assert.equal(paired.values.find((v) => v.linked === 1)?.name, 'Roman', 'the italic was built, so the upright links to it');
  assert.deepEqual(paired.values.filter((v) => v.axis === 0).map((v) => [v.name, v.value, v.flags]), [['Light', 300, 0]], 'no instances: the default master names the default, Light, not Regular');
});

test('derive: STAT names weights and widths from the named instances; a word that belongs to no one axis names nothing', async () => {
  const { compileVariable } = await import('../src/export/variable.js');
  const { tree } = await fixture();
  const ds = new TextDecoder().decode(tree.get('src/Exp.designspace'));
  const t2 = new Map(tree);
  t2.set('src/Exp.designspace', new TextEncoder().encode(ds.replace('"Bold SemiCondensed"', '"Bold Display"').replace('"Heavy Condensed"', '"Heavy Display"')));
  const { font } = readSources(t2, 'src/Exp.designspace');
  const r = await compileVariable(font, { tree: t2, srcDir: 'src' });
  const s = await readStat(r.font.bytes);
  const byAxis = (k) => s.values.filter((v) => v.axis === k).map((v) => [v.name, v.value]);
  assert.deepEqual(byAxis(0), [['Regular', 400], ['Medium', 500], ['Bold', 700], ['Heavy', 800]], 'weight words still name weights');
  assert.deepEqual(byAxis(1), [['Normal', 100]], 'Display sits at two widths and two weights, so it names no width');
  assert.equal([...r.notes].filter((n) => /STAT has no name for wdth (75|85)\b/.test(n)).length, 2, r.notes.join('\n'));
});

test('derive: an italic named as its upright is refused, and a variable italic that adds a weight word to every instance is not built', async () => {
  const target = { styleName: 'Light' };
  for (const name of ['Light', 'light', 'Light Regular', 'Roman', 'Upright']) {
    assert.throws(() => normalizeDerived({ angle: 9, styleName: name }, target), /names the upright, not its italic/, name);
  }
  for (const name of ['Light Italic', 'Italic', 'Light Slanted', 'Oblique']) assert.equal(normalizeDerived({ angle: 9, styleName: name }, target).styleName, name);

  const { compileVariable } = await import('../src/export/variable.js');
  const { tree, font: base } = await fixture();
  const font = { ...base, settings: { ...(base.settings ?? {}), font: { ...(base.settings?.font ?? {}), derivedStyles: { 'master.Regular': { angle: 9, styleName: 'Bold Italic' } } } } };
  await assert.rejects(compileVariable(font, { tree, srcDir: 'src', italic: true }), /adds "Bold Italic" to every named instance, and "Bold" already names an upright style/);
});

test('derive: STAT names spaced weight names, links 400 only to a named 700, and gives a lone word to the axis it sits off the default on', async () => {
  const { statValuesFromInstances } = await import('../src/export/variable.js');
  const wght = [{ tag: 'wght', default: 400 }];
  const one = (names) => statValuesFromInstances(wght, names.map(([upright, v]) => ({ upright, coords: [v] })));
  const spaced = one([['Extra Light', 200], ['Light', 300], ['Regular', 400], ['Semi Bold', 600], ['Bold', 700], ['Extra Bold', 800], ['Bold Bold', 700]]);
  assert.deepEqual(spaced.values.map((v) => [v.name, v.value, v.flags, v.linkedValue]), [
    ['Extra Light', 200, 0, undefined], ['Light', 300, 0, undefined], ['Regular', 400, 2, 700], ['Semi Bold', 600, 0, undefined], ['Bold', 700, 0, undefined], ['Extra Bold', 800, 0, undefined],
  ]);
  const two = [{ tag: 'wght', default: 400 }, { tag: 'wdth', default: 100 }];
  const noBold = statValuesFromInstances(two, [{ upright: 'Light', coords: [300, 100] }, { upright: 'Regular', coords: [400, 100] }, { upright: 'Display', coords: [700, 75] }]);
  assert.ok(!noBold.values.some((v) => v.value === 700), 'Display names no weight');
  assert.equal(noBold.values.find((v) => v.value === 400).linkedValue, undefined, 'so Regular links to nothing');
  const opsz = statValuesFromInstances([{ tag: 'wght', default: 400 }, { tag: 'opsz', default: 12 }], [{ upright: 'Regular', coords: [400, 12] }, { upright: 'Bold', coords: [700, 12] }, { upright: 'Display', coords: [400, 72] }]);
  assert.deepEqual(opsz.values.filter((v) => v.axisIndex === 1).map((v) => [v.name, v.value]), [['Regular', 12], ['Display', 72]]);
});

test('derive: an italic of a two-word upright adds only its own words; an upright already named italic keeps its default', async () => {
  const { italicSuffix } = await import('../src/export/derive.js');
  assert.equal(italicSuffix('Text Regular', 'Text Italic'), 'Italic');
  assert.equal(italicSuffix('Light', 'Light Slanted'), 'Slanted');
  const stored = normalizeDerived({ angle: 9 }, { styleName: 'Bold Italic' });
  assert.equal(normalizeDerived(stored, { styleName: 'Bold Italic' }).styleName, 'Bold Italic', 'a stored default reads back');
});
