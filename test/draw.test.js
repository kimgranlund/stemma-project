import { test } from 'node:test';
import assert from 'node:assert/strict';

import { evaluate } from '../src/core/expr.js';
import { measureFont } from '../src/draw/measure.js';
import { inkRuns, runWidths } from '../src/measure/ink.js';
import { pathDirection, pathRoles, masterById, everyLayer } from '../src/core/model.js';
import { checkGlyph } from '../src/core/checks.js';
import { createSampleFont } from '../src/data/sampleFont.js';
import { createSession } from '../src/agent/session.js';
import { runCommand } from '../src/agent/cli.js';

const layerOf = (font, glyph, master) => font.glyphs[glyph].layers[masterById(font, master).id];

test('evaluate: arithmetic with names, precedence and parentheses', () => {
  assert.equal(evaluate('W - stem/2', { W: 448, stem: 40 }), 428);
  assert.equal(evaluate('(a + b) * 2 - -1', { a: 1, b: 2 }), 7);
  assert.equal(evaluate('0.5*diag', { diag: 100 }), 50);
  assert.equal(evaluate(12, {}), 12);
});

test('evaluate: refuses unknown names and anything that is not arithmetic', () => {
  assert.throws(() => evaluate('W + nope', { W: 1 }), /nope/);
  assert.throws(() => evaluate('process.exit()', {}), /process|\./);
  assert.throws(() => evaluate('1 +', {}), /in "1 \+"/);
  assert.throws(() => evaluate('(1', {}), /in "\(1"/);
  for (const name of ['constructor', 'toString', '__proto__', 'hasOwnProperty']) {
    assert.throws(() => evaluate(`W + ${name}`, { W: 1 }), /unknown name/, `${name} is not a measurement`);
  }
});

test('inkRuns: stem widths along a line, by nonzero winding', () => {
  const font = createSampleFont();
  const light = layerOf(font, 'n', 'Light'), bold = layerOf(font, 'n', 'Bold');
  assert.deepEqual(runWidths(inkRuns(light, { y: 100 })).map(Math.round), [40, 40]);
  assert.deepEqual(runWidths(inkRuns(bold, { y: 100 })).map(Math.round), [110, 110]);
  assert.deepEqual(inkRuns(light, { y: -50 }), [], 'nothing below the baseline');
  assert.equal(inkRuns(light, { x: 100 }).length >= 1, true, 'vertical lines work too');
});

test('measureFont: the sample font, per master, and what it had to assume', () => {
  const font = createSampleFont();
  const light = measureFont(font, masterById(font, 'Light').id);
  const bold = measureFont(font, masterById(font, 'Bold').id);
  assert.equal(light.lower.stem, 40);
  assert.equal(bold.lower.stem, 110);
  assert.ok(bold.lower.roundStem > bold.lower.stem, 'round stems are heavier than straight ones');
  assert.ok(light.lower.os > 0, 'round letters overshoot');
  assert.equal(light.xh, 500);
  assert.ok(light.assumed.some((a) => /capitals/.test(a)), 'no capitals to measure, and it says so');
});

test('pathRoles: a counter is a path wholly inside another', () => {
  const font = createSampleFont();
  assert.deepEqual(pathRoles(layerOf(font, 'o', 'Light')), ['outer', 'counter']);
});

test('pathRoles: overlapping strokes are not read as counters', async () => {
  const s = createSession({ font: createSampleFont(), glyph: 'n' });
  // K's leg starts inside its arm, and N's diagonal starts inside its stems:
  // part of each path is inside another, but none is wholly inside.
  for (const ch of ['K', 'N']) {
    await runCommand(s, `draw ${ch}`);
    for (const m of ['Light', 'Bold']) {
      const layer = layerOf(s.font, ch, m);
      assert.deepEqual(pathRoles(layer), ['outer', 'outer', 'outer'], `${ch} ${m}: no stroke is a counter of another`);
    }
    assert.deepEqual(checkGlyph(s.font.glyphs[ch]).filter((w) => w.code === 'wrongDirection'), []);
  }
});

test('draw: every built-in letter compiles, is compatible and has no direction problems', async () => {
  const s = createSession({ font: createSampleFont(), glyph: 'n' });
  const { skeletons } = await runCommand(s, 'draw');
  for (const ch of skeletons) {
    await runCommand(s, `draw ${ch} --replace`);
    const bad = checkGlyph(s.font.glyphs[ch]).filter((w) => ['incompatible', 'wrongDirection', 'openPath'].includes(w.code));
    assert.deepEqual(bad, [], `${ch}: ${bad.map((w) => w.message).join('; ')}`);
  }
  assert.equal(s.tools.history().undo.length, skeletons.length, 'one undo step per letter');
});

test('decomposing a mirrored component keeps outer paths counter-clockwise', async () => {
  const s = createSession({ font: createSampleFont(), glyph: 'n' });
  const before = layerOf(s.font, 'o', 'Light').paths.map(pathDirection);
  await runCommand(s, `edit ${JSON.stringify([
    { op: 'createGlyph', args: { glyph: 'o.flip' } },
    { op: 'addComponent', args: { base: 'o', transform: [-1, 0, 0, 1, 600, 0] } },
    { op: 'decomposeComponents', args: {} },
  ])} -- Mirror o`);
  const after = layerOf(s.font, 'o.flip', 'Light').paths.map(pathDirection);
  assert.deepEqual(after, before);
  assert.deepEqual(checkGlyph(s.font.glyphs['o.flip']).filter((w) => w.code === 'wrongDirection'), []);
});

test('a mirrored component nested in an unmirrored one decomposes counter-clockwise', async () => {
  const s = createSession({ font: createSampleFont(), glyph: 'n' });
  const before = layerOf(s.font, 'o', 'Light').paths.map(pathDirection);
  await runCommand(s, `edit ${JSON.stringify([
    { op: 'createGlyph', args: { glyph: 'o.flip' } },
    { op: 'addComponent', args: { base: 'o', transform: [-1, 0, 0, 1, 600, 0] } },
    { op: 'createGlyph', args: { glyph: 'o.outer' } },
    { op: 'addComponent', args: { base: 'o.flip', x: 20 } },
    { op: 'decomposeComponents', args: {} },
  ])} -- Nest a mirrored o`);
  assert.deepEqual(layerOf(s.font, 'o.outer', 'Light').paths.map(pathDirection), before);
});

test('two mirrors cancel: a mirrored component inside a mirrored one keeps its direction', async () => {
  const s = createSession({ font: createSampleFont(), glyph: 'n' });
  const before = layerOf(s.font, 'o', 'Light').paths.map(pathDirection);
  await runCommand(s, `edit ${JSON.stringify([
    { op: 'createGlyph', args: { glyph: 'o.flip' } },
    { op: 'addComponent', args: { base: 'o', transform: [-1, 0, 0, 1, 600, 0] } },
    { op: 'createGlyph', args: { glyph: 'o.back' } },
    { op: 'addComponent', args: { base: 'o.flip', transform: [1, 0, 0, -1, 0, 500] } },
    { op: 'decomposeComponents', args: {} },
  ])} -- Mirror twice`);
  assert.deepEqual(layerOf(s.font, 'o.back', 'Light').paths.map(pathDirection), before);
});

test('drawing every letter keeps lowercase widths from n, not from l or i', async () => {
  // Measured on l or i, the width factor made a redrawn n as narrow as a stem
  // and its arch could not be stroked cleanly.
  const s = createSession({ font: createSampleFont(), glyph: 'n' });
  const { skeletons } = await runCommand(s, 'draw');
  for (const ch of skeletons) await runCommand(s, `draw ${ch} --replace`);
  for (const ch of ['n', 'h', 'm', 'u', 'r']) {
    const w = layerOf(s.font, ch, 'Bold');
    assert.ok(w.width > (ch === 'r' ? 250 : 400), `${ch} Bold is ${w.width} wide`);
    assert.deepEqual(checkGlyph(s.font.glyphs[ch]).map((x) => x.code), [], `${ch} has no check findings`);
  }
});

test('n, h, m, u and r drawn on the bare sample font pass check in both masters', async () => {
  for (const ch of ['n', 'h', 'm', 'u', 'r']) {
    const s = createSession({ font: createSampleFont(), glyph: 'n' });
    await runCommand(s, `draw ${ch} --replace`);
    assert.deepEqual(checkGlyph(s.font.glyphs[ch]).map((x) => `${x.code} ${x.master}`), [], `${ch} has no check findings`);
  }
});

test('component offsets round on commit like points do', async () => {
  const s = createSession({ font: createSampleFont(), glyph: 'n' });
  await runCommand(s, `edit ${JSON.stringify([
    { op: 'createGlyph', args: { glyph: 'o.copy' } },
    { op: 'addComponent', args: { base: 'o', x: 100.4, y: -20.6 } },
  ])} -- Place o`);
  const [c] = layerOf(s.font, 'o.copy', 'Light').components;
  assert.deepEqual(c.transform.slice(4), [100, -21]);
});

test('setSystem: draw reads the system spec before measuring, null clears a value, and bad values are refused', async () => {
  const session = createSession({ font: createSampleFont(), glyph: 'n' });
  await runCommand(session, 'edit [{"op":"setSystem","args":{"case":"lower","master":"Bold","values":{"stem":90}}}] -- Lighter Bold stems');
  const drawn = /** @type {any} */ (await runCommand(session, 'draw l'));
  assert.equal(drawn.measurements.Bold.stem, 90, 'Bold reads the spec');
  assert.notEqual(drawn.measurements.Light.stem, 90, 'Light still measures the font');
  await runCommand(session, 'edit [{"op":"setSystem","args":{"case":"lower","master":"Bold","values":{"stem":null}}}] -- Measure again');
  assert.equal(session.font.settings.font.system, undefined, 'clearing the last value clears the spec');
  await assert.rejects(runCommand(session, 'edit [{"op":"setSystem","args":{"values":{"stem":-4}}}]'), /0 or more/);
  await assert.rejects(runCommand(session, 'edit [{"op":"setSystem","args":{"curve":0.9}}]'), /0.45 to 0.75/);
  await assert.rejects(runCommand(session, 'edit [{"op":"setSystem","args":{"values":{"factor":0}}}]'), /more than 0/);
  await runCommand(session, 'undo');
  assert.equal(session.font.settings.font.system?.masters?.['m-bold']?.lower?.stem, 90, 'undo brings the spec back');
});

test('setSystem: a terminal caps free ends only; level cuts and ends inside another stroke keep their own cut', async () => {
  const session = createSession({ font: createSampleFont(), glyph: 'n' });
  const bounds = (/** @type {string} */ g) => {
    const pts = session.font.glyphs[g].layers['m-light'].paths.flatMap((/** @type {any} */ p) => p.points);
    return { xMax: Math.max(...pts.map((/** @type {any} */ q) => q.x)), yMin: Math.min(...pts.map((/** @type {any} */ q) => q.y)), yMax: Math.max(...pts.map((/** @type {any} */ q) => q.y)), n: pts.length };
  };
  const drawAll = async (/** @type {string} */ t) => {
    await runCommand(session, `edit [{"op":"setSystem","args":{"case":"upper","values":{"stem":60,"thin":60,"diag":60},"terminal":"${t}"}}] -- ${t} ends`);
    for (const g of ['H', 'L', 'E', 'V']) await runCommand(session, `draw ${g}${session.font.glyphs[g] ? ' --replace' : ''}`);
    return Object.fromEntries(['H', 'L', 'E', 'V'].map((g) => [g, bounds(g)]));
  };
  const butt = await drawAll('butt');
  const round = await drawAll('round');
  for (const g of ['H', 'L', 'E', 'V']) assert.deepEqual([round[g].yMin, round[g].yMax], [0, 700], `${g} stands on the baseline and reaches the cap height`);
  assert.equal(round.V.n, butt.V.n, 'the apex and the feet keep their cuts');
  assert.equal(round.L.xMax, butt.L.xMax + 30, "L's free bar end takes the round terminal");
  assert.equal(round.E.n, butt.E.n + 3 * 5, "each of E's three arms rounds its free end only, not the end inside the stem");
});

test('the system spec follows the masters: a new master takes its donor\'s, a deleted master\'s goes with it', async () => {
  const session = createSession({ font: createSampleFont(), glyph: 'n' });
  await runCommand(session, 'edit [{"op":"setSystem","args":{"case":"upper","master":"Bold","values":{"stem":150}}}] -- Bold spec');
  session.tools.edit([{ op: 'addMaster', args: { name: 'Black', location: { wght: 900 }, from: 'Bold' } }], { why: 'Black' });
  const sys = () => /** @type {any} */ (session.font.settings?.font?.system);
  const black = session.font.masters.find((m) => m.name === 'Black');
  assert.equal(sys().masters[black.id].upper.stem, 150);
  session.tools.edit([{ op: 'deleteMaster', args: { master: 'Bold' } }], { why: 'Drop Bold' });
  assert.equal(sys().masters['m-bold'], undefined);
  assert.equal(sys().masters[black.id].upper.stem, 150);
});

test('setSystem spur: a skeleton can run a bar past its stem by the spec\'s spur, 0 when the spec sets none', async () => {
  const sk = { case: 'upper', width: 0.41, sides: ['straight', 'straight'], strokes: [{ points: [['stem/2', 0], ['stem/2', 'H']], width: 'stem', cap: 'horizontal' }, { points: [['W - stem/2', 0], ['W - stem/2', 'H']], width: 'stem', cap: 'horizontal' }, { points: [['0 - spur', 'H*0.47'], ['W - stem/2', 'H*0.47']], width: 'thin', cap: 'butt' }] };
  const inkWidth = async (/** @type {string} */ edit) => {
    const session = createSession({ font: createSampleFont(), glyph: 'n' });
    if (edit) await runCommand(session, edit);
    await runCommand(session, `draw H --skeleton '${JSON.stringify(sk)}'`);
    const xs = session.font.glyphs.H.layers['m-light'].paths.flatMap((/** @type {any} */ p) => p.points.map((/** @type {any} */ q) => q.x));
    return Math.max(...xs) - Math.min(...xs);
  };
  const none = await inkWidth('');
  const spur = await inkWidth('edit [{"op":"setSystem","args":{"case":"upper","values":{"spur":60}}}] -- Bars run 60 past their stem');
  assert.equal(spur - none, 60);
});

test('setSystem counter: a straight letter written as stems plus a counter keeps its white when the pen changes', async () => {
  const sk = { case: 'upper', width: '2*stem + counter', sides: ['straight', 'straight'], strokes: [{ points: [['stem/2', 0], ['stem/2', 'H']], width: 'stem', cap: 'horizontal' }, { points: [['W - stem/2', 0], ['W - stem/2', 'H']], width: 'stem', cap: 'horizontal' }] };
  const gap = async (/** @type {string} */ values) => {
    const session = createSession({ font: createSampleFont(), glyph: 'n' });
    await runCommand(session, `edit [{"op":"setSystem","args":{"case":"upper","values":${values}}}] -- pen`);
    await runCommand(session, `draw H --skeleton '${JSON.stringify(sk)}'`);
    const xs = session.font.glyphs.H.layers['m-light'].paths.map((/** @type {any} */ p) => p.points.map((/** @type {any} */ q) => q.x)).map((v) => [Math.min(...v), Math.max(...v)]).sort((a, b) => a[0] - b[0]);
    return xs[1][0] - xs[0][1];
  };
  assert.equal(await gap('{"stem":100}'), 180, 'by default the counter is 1.8 stems');
  assert.equal(await gap('{"stem":100,"counter":250}'), 250);
  assert.equal(await gap('{"stem":140,"counter":250}'), 250, 'a heavier pen keeps the counter');
});

test('setSkeleton: draw keeps its skeleton with the glyph, undo takes it back with the strokes, and it saves and reloads', async () => {
  const { createMemoryFS } = await import('../src/store/fs.js');
  const { saveProject, loadProject } = await import('../src/store/project.js');
  const { glyphFileName } = await import('../src/store/glif.js');
  const { parseXML } = await import('../src/formats/xml.js');
  const session = createSession({ font: createSampleFont(), glyph: 'n' });
  await runCommand(session, 'draw H');
  const rec = /** @type {any} */ (session.font.glyphs.H.skeleton);
  assert.equal(rec.skeleton.case, 'upper', 'the built-in skeleton is kept');
  assert.deepEqual(Object.keys(rec.drawn).sort(), session.font.masters.map((m) => m.id).sort(), 'an outline hash per master');
  assert.equal(rec.values['m-bold'].stem, 110, 'the values draw used, per master, so a redraw can keep them');
  await assert.rejects(runCommand(session, `edit [{"op":"setSkeleton","args":{"glyph":"H","skeleton":${JSON.stringify(rec.skeleton)},"values":{"m-light":{"stem":"wide"}}}}]`), /values\.m-light\.stem is a number/);
  await runCommand(session, 'undo');
  assert.equal(session.font.glyphs.H, undefined, 'one undo step takes the glyph and its skeleton back');
  await runCommand(session, 'redo');
  assert.deepEqual(session.font.glyphs.H.skeleton, rec);

  const fs = createMemoryFS();
  await saveProject(fs, session.font);
  const glif = (await fs.list()).find((p) => p.endsWith(glyphFileName('H')) && !p.includes('Bold'));
  assert.ok(glif, 'H has a glif');
  const text = new TextDecoder().decode(await fs.read(/** @type {string} */ (glif)));
  assert.match(text, /com\.stemma\.skeleton/, 'the skeleton is in the glyph lib');
  // An editor that does not know the key still reads the outline: the contours are ordinary GLIF.
  assert.ok(parseXML(text).children.some((/** @type {any} */ el) => el.name === 'outline'));
  assert.match(text, /<contour/);
  const { font: back } = await loadProject(fs);
  assert.deepEqual(back.glyphs.H.skeleton, rec, 'the skeleton and its hashes come back as they were saved');
});

test('setSkeleton: a given skeleton is kept as given, null forgets it, and a malformed one is refused', async () => {
  const session = createSession({ font: createSampleFont(), glyph: 'n' });
  const sk = { case: 'upper', width: 'stem', sides: ['straight', 'straight'], strokes: [{ points: [['stem/2', 0], ['stem/2', 'H']], width: 'stem', cap: 'horizontal' }] };
  await runCommand(session, `draw I --skeleton '${JSON.stringify(sk)}'`);
  assert.deepEqual(/** @type {any} */ (session.font.glyphs.I.skeleton).skeleton, sk);
  await runCommand(session, 'edit [{"op":"setSkeleton","args":{"glyph":"I","skeleton":null}}] -- Forget');
  assert.equal(session.font.glyphs.I.skeleton, undefined);
  assert.ok(session.font.glyphs.I.layers['m-light'].paths.length, 'forgetting the skeleton leaves the outline');
  await assert.rejects(runCommand(session, 'edit [{"op":"setSkeleton","args":{"glyph":"I","skeleton":{"case":"upper"}}}]'), /strokes/);
});

test('a letter drawn over loses the live treatments of the outline that went, in every layer, says which, and undo brings them back', async () => {
  const trap = (/** @type {string} */ node, /** @type {any} */ at = {}) => ({ op: 'attachTreatment', glyph: 'v', args: { type: 'inkTrap', target: { node } }, ...at });
  const held = (/** @type {any} */ s) => everyLayer(s.font.glyphs.v).map((/** @type {any} */ [, l]) => (l.treatments ?? []).map((/** @type {any} */ t) => t.id).join());
  const smart = [{ op: 'addGlyphAxis', args: { glyph: 'v', name: 'Height', min: 0, max: 100 } }, { op: 'addSmartLayer', args: { glyph: 'v', location: { Height: 0 } } }];
  for (const [steps, before, ids] of /** @type {[any[], string[], string[]][]} */ ([
    [[trap('n6')], ['t1', 't1'], ['t1']],
    [[trap('n6', { master: 'Bold', allMasters: false }), trap('n3', { master: 'Bold', allMasters: false })], ['', 't1,t2'], ['t1', 't2']],
    [[trap('n6'), { op: 'addIntermediate', args: { glyph: 'v', master: 'Light', location: { wght: 500 }, copy: 'master' } }], ['t1', 't1', 't1'], ['t1']],
    [[{ op: 'addIntermediate', args: { glyph: 'v', master: 'Light', location: { wght: 500 }, copy: 'master' } }, trap('n6', { master: 'Light~i1', allMasters: false })], ['', '', 't1'], ['t1']],
    // A step for every master does not detach in a smart layer.
    [[...smart, trap('n6', { master: 'Light~s1', allMasters: false })], ['', '', 't1', ''], ['t1']],
    [[...smart, trap('n6'), ...['Light~s1', 'Bold~s1'].map((master) => trap('n6', { master, allMasters: false }))], ['t1', 't1', 't1', 't1'], ['t1']],
  ])) {
    const s = createSession({ font: createSampleFont(), glyph: 'v' });
    s.tools.edit(steps, { why: 'Traps' });
    assert.deepEqual(held(s), before, 'attached');
    assert.deepEqual((await runCommand(s, 'draw v --replace --propose')).detaches, ids);
    await runCommand(s, 'reject');
    const r = await runCommand(s, 'draw v --replace');
    assert.deepEqual(r.detached, ids);
    assert.deepEqual(r.warnings, []);
    assert.deepEqual(held(s), before.map(() => ''));
    assert.deepEqual((await runCommand(s, 'check v')).warnings.filter((/** @type {any} */ w) => w.code === 'treatmentSkipped'), []);
    await runCommand(s, 'undo');
    assert.deepEqual(held(s), before, 'undo');
  }
  const s = createSession({ font: createSampleFont(), glyph: 'v' });
  s.tools.edit([trap('n6')], { why: 'Trap' });
  const open = await runCommand(s, 'draw v --replace --propose');
  assert.deepEqual([open.detached, open.detaches], [undefined, ['t1']], 'a proposal has detached nothing yet');
  await runCommand(s, 'reject');
  await runCommand(s, 'undo');
  assert.equal('detached' in await runCommand(s, 'draw v --replace'), false, 'nothing to say');
});

test('a drawing on an intermediate layer alone is drawn over only with replace', async () => {
  const s = createSession({ font: createSampleFont(), glyph: 'v' });
  s.tools.edit([{ op: 'addIntermediate', args: { glyph: 'v', master: 'Light', location: { wght: 500 }, copy: 'master' } }, ...['Light', 'Bold'].map((master) => ({ op: 'deletePath', glyph: 'v', args: { path: 'p1' }, master, allMasters: false }))], { why: 'Only the intermediate' });
  const before = s.font;
  assert.deepEqual(everyLayer(before.glyphs.v).map(([, l]) => l.paths.length), [0, 0, 1]);
  await assert.rejects(runCommand(s, 'draw v'), /already has an outline/);
  assert.equal(s.font, before);
  await runCommand(s, 'draw v --replace');
  assert.deepEqual(everyLayer(s.font.glyphs.v).map(([, l]) => l.paths.length), [2, 2, 2]);
});

test('a letter whose masters hold different paths and components is drawn over in all of them', async () => {
  const font = createSampleFont();
  /** @type {any} */ (font.glyphs.v.layers['m-bold']).components = [{ id: 'c30', base: 'n', transform: [1, 0, 0, 1, 0, 0] }];
  const s = createSession({ font, glyph: 'v', master: 'm-light' });
  s.tools.edit([{ op: 'addRectangle', glyph: 'v', args: { x: 0, y: 0, width: 50, height: 50 }, master: 'Bold', allMasters: false }], { why: 'Bold only' });
  const [, extra] = s.font.glyphs.v.layers['m-bold'].paths;
  assert.ok(extra, 'Bold has one more');
  assert.deepEqual((await runCommand(s, 'draw v --replace')).warnings, []);
  assert.deepEqual(everyLayer(s.font.glyphs.v).map(([, l]) => [l.paths.length, l.components?.length ?? 0]), [[2, 0], [2, 0]]);
  assert.ok(!s.font.glyphs.v.layers['m-bold'].paths.some((p) => p.id === extra.id));
});

test('the diagonal is read where the strokes of v stand apart, so letters after a heavy v with a sharp point keep their weight', async () => {
  for (const [ch, kase, next] of [['v', 'lower', 'x'], ['V', 'upper', 'X']]) {
    const s = createSession({ font: createSampleFont(), glyph: 'n' });
    // One stroke down and up, its point raised so that the mitre ends near the baseline: solid at 0.35 of the height in Bold.
    // Its weight is 1.1 stems, not the 0.92 that is taken when nothing can be read.
    const sharp = { case: kase, width: 0.9, sides: ['diagonal', 'diagonal'], strokes: [{ points: [['stem*0.7', 'H'], ['W/2', 'stem*1.1'], ['W - stem*0.7', 'H']], width: 'stem*1.1', cap: 'horizontal' }] };
    const drawn = (await runCommand(s, `draw ${ch} --replace --skeleton '${JSON.stringify(sharp)}'`)).measurements;
    const bold = masterById(s.font, 'Bold'), H = kase === 'upper' ? bold.metrics.capHeight : bold.metrics.xHeight;
    assert.equal(inkRuns(layerOf(s.font, ch, 'Bold'), { y: H * 0.35 }, s.font).length, 1, 'one run, of both strokes');
    for (const m of s.font.masters) assert.ok(Math.abs(measureFont(s.font, m.id)[kase].diag - 1.1 * drawn[m.name].stem) < 1, `${ch} ${m.name}`);
    const after = (await runCommand(s, `draw ${next} --replace`)).measurements;
    for (const m of s.font.masters) assert.ok(Math.abs(after[m.name].diagonal - 1.1 * drawn[m.name].stem) < 1, `${next} ${m.name}`);
  }
  // Strokes that part only above 0.6 are read too, closer together.
  const late = createSession({ font: createSampleFont(), glyph: 'n' });
  const deep = { case: 'lower', width: 0.7, sides: ['diagonal', 'diagonal'], strokes: [{ points: [['stem*0.7', 'H'], ['W/2', 'stem*1.1'], ['W - stem*0.7', 'H']], width: 'stem*1.2', cap: 'horizontal' }] };
  await runCommand(late, `draw v --replace --skeleton '${JSON.stringify(deep)}'`);
  const boldLate = masterById(late.font, 'Bold');
  assert.equal(inkRuns(layerOf(late.font, 'v', 'Bold'), { y: boldLate.metrics.xHeight * 0.6 }, late.font).length, 1, 'one run at 0.6');
  assert.ok(Math.abs(measureFont(late.font, boldLate.id).lower.diag - 132) < 1.5, String(measureFont(late.font, boldLate.id).lower.diag));
  // One with nothing at the upper ray is not read, and stops nothing.
  const low = createSession({ font: createSampleFont(), glyph: 'v' });
  low.tools.edit([{ op: 'transformPoints', args: { matrix: [1, 0, 0, 0.5, 0, 0] } }], { why: 'Half as high' });
  const half = measureFont(low.font, masterById(low.font, 'Light').id);
  assert.equal(half.from['lower diagonal'], undefined);
  // A v that is one block at every height says nothing of its strokes: the stem does.
  const s = createSession({ font: createSampleFont(), glyph: 'v' });
  s.tools.edit([{ op: 'deletePath', args: { path: 'p1' } }, { op: 'addRectangle', args: { x: 0, y: 0, width: 300, height: 500 } }], { why: 'A block' });
  const m = measureFont(s.font, masterById(s.font, 'Light').id);
  assert.equal(m.lower.diag, Math.round(m.lower.stem * 0.92));
  assert.equal(m.from['lower diagonal'], undefined);
});
