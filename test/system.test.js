// The system command: show, set and redraw the system spec draw builds from (src/agent/systemTools.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { createSampleFont } from '../src/data/sampleFont.js';
import { createSession } from '../src/agent/session.js';
import { runCommand } from '../src/agent/cli.js';

const fresh = () => createSession({ font: createSampleFont(), glyph: 'n' });
/** The last edit the session logged: its steps and its label. @param {any} s */
const lastEdit = (s) => { const e = s.state.log.filter((/** @type {any} */ x) => x.tool === 'edit').at(-1); return JSON.stringify({ steps: e.steps, why: e.why }); };
/** Every master's paths as plain data. @param {any} s @param {string} g */
const outline = (s, g) => JSON.stringify(s.font.masters.map((/** @type {any} */ m) => s.font.glyphs[g].layers[m.id].paths.map((/** @type {any} */ p) => [p.closed, p.points.map((/** @type {any} */ q) => [q.kind, q.nodeType, q.x, q.y])])));

// An H whose body is its counter and two stems, so the counter sets its inner white.
const H = { case: 'upper', width: 'counter + 2*stem', sides: ['straight', 'straight'], strokes: [
  { points: [['stem/2', 0], ['stem/2', 'H']], width: 'stem', cap: 'horizontal' },
  { points: [['W - stem/2', 0], ['W - stem/2', 'H']], width: 'stem', cap: 'horizontal' },
  { points: [['stem/2', 'H*0.5'], ['W - stem/2', 'H*0.5']], width: 'thin', cap: 'butt' },
] };

test('system set makes the same step as the raw setSystem edit', async () => {
  const a = fresh(), b = fresh();
  await runCommand(a, 'system set stem=118 counter=161 --case upper --master Bold -- Heavier capitals');
  await runCommand(b, 'edit [{"op":"setSystem","args":{"case":"upper","master":"Bold","values":{"stem":118,"counter":161}}}] -- Heavier capitals');
  assert.equal(lastEdit(a), lastEdit(b));
  assert.deepEqual(a.font.settings.font.system, b.font.settings.font.system);
  // With no why the step is the same too, but its label says what was set.
  const c = fresh(), d = fresh();
  await runCommand(c, 'system set curve=0.6 terminal=round thin=null');
  await runCommand(d, 'edit [{"op":"setSystem","args":{"values":{"thin":null},"curve":0.6,"terminal":"round"}}]');
  assert.deepEqual(JSON.parse(lastEdit(c)), { ...JSON.parse(lastEdit(d)), why: 'Set thin=null curve=0.6 terminal=round in the system spec' });
});

test('system set refuses what setSystem does not take, with the names it does', async () => {
  const s = fresh();
  await assert.rejects(runCommand(s, 'system set stme=100'), /no value stme\. Values: stem, thin/);
  await assert.rejects(runCommand(s, 'system set stem=wide'), /not a number/);
  await assert.rejects(runCommand(s, 'system set stem'), /not name=value/);
  await assert.rejects(runCommand(s, 'system set'), /at least one/);
  await assert.rejects(runCommand(s, 'system show --case middle'), /upper, lower or both/);
});

test('system show says where each value comes from', async () => {
  const s = fresh();
  await runCommand(s, 'system set counter=161 --case upper');
  const r = /** @type {any} */ (await runCommand(s, 'system show'));
  assert.deepEqual(r.masters.Light.upper.counter, { value: 161, from: 'system spec' });
  assert.deepEqual(r.masters.Light.lower.stem, { value: 40, from: 'measured on n' });
  assert.equal(r.masters.Bold.lower.counter.from, 'default: 1.8 stems');
  assert.match(r.masters.Light.upper.stem.from, /^assumed: capitals: measured on the lowercase/, 'the sample font has no capitals to measure');
  assert.deepEqual(r.curve, { value: 0.56, from: 'default' });
  const upper = /** @type {any} */ (await runCommand(s, 'system show --case upper'));
  assert.deepEqual(Object.keys(upper.masters.Light), ['upper']);
});

test('system set then redraw equals a fresh draw under the new spec, node for node, as one undo step', async () => {
  const I = { case: 'upper', width: 'stem', sides: ['straight', 'straight'], strokes: [{ points: [['stem/2', 0], ['stem/2', 'H']], width: 'stem', cap: 'horizontal' }] };
  const a = fresh();
  await runCommand(a, `draw H --skeleton '${JSON.stringify(H)}'`);
  await runCommand(a, `draw I --skeleton '${JSON.stringify(I)}'`);
  await runCommand(a, 'system set counter=180 stem=70 --case upper -- Wider counter');
  const r = /** @type {any} */ (await runCommand(a, 'system redraw'));
  assert.deepEqual(r.redrawn, ['H', 'I']);
  assert.deepEqual(r.skipped, []);

  const b = fresh();
  await runCommand(b, 'system set counter=180 stem=70 --case upper -- Wider counter');
  await runCommand(b, `draw H --skeleton '${JSON.stringify(H)}'`);
  await runCommand(b, `draw I --skeleton '${JSON.stringify(I)}'`);
  for (const g of ['H', 'I']) assert.equal(outline(a, g), outline(b, g), `${g} redrawn matches ${g} drawn fresh`);
  assert.deepEqual(a.font.glyphs.H.skeleton, b.font.glyphs.H.skeleton, 'the kept values and hashes match a fresh draw too');

  const before = outline(a, 'H');
  await runCommand(a, 'undo');
  assert.notEqual(outline(a, 'H'), before, 'one undo takes the whole redraw back');
  await runCommand(a, 'undo');
  assert.equal(a.font.settings.font.system, undefined);
});

test('system redraw keeps the values a glyph was drawn with: order does not matter, and redrawing again changes nothing', async () => {
  // O measures its width factor on H; drawn first, it keeps the factor it was drawn with.
  const s = fresh();
  await runCommand(s, 'draw n --replace');
  await runCommand(s, 'draw o --replace');
  await runCommand(s, 'draw O');
  await runCommand(s, `draw H --skeleton '${JSON.stringify(H)}'`);
  const drawn = ['n', 'o', 'O', 'H'].map((g) => outline(s, g));
  await runCommand(s, 'system redraw');
  assert.deepEqual(['n', 'o', 'O', 'H'].map((g) => outline(s, g)), drawn, 'with no spec change a redraw gives the letters as drawn');
  await runCommand(s, 'system set counter=300 --case upper');
  await runCommand(s, 'system redraw');
  const once = ['n', 'o', 'O', 'H'].map((g) => outline(s, g));
  assert.notEqual(once[3], drawn[3], 'H follows the spec');
  assert.equal(once[2], drawn[2], 'O kept its own values: the counter is not one of them');
  for (let k = 0; k < 3; k++) await runCommand(s, 'system redraw');
  assert.deepEqual(['n', 'o', 'O', 'H'].map((g) => outline(s, g)), once, 'redrawing again and again does not drift');
});

test('system redraw: an empty master added since drawing counts as edited; respacing does not, with rounding on or off', async () => {
  const s = fresh();
  await runCommand(s, 'draw I');
  s.tools.edit([{ op: 'addMaster', args: { name: 'Black', location: { wght: 900 }, copy: 'empty' } }], { why: 'Black' });
  const r = /** @type {any} */ (await runCommand(s, 'system redraw'));
  assert.deepEqual(r.skipped, [{ glyph: 'I', masters: ['Black'], reason: 'edited since drawn' }]);

  const f = /** @type {any} */ (createSampleFont());
  const t = createSession({ font: { ...f, settings: { ...f.settings, font: { ...f.settings?.font, rounding: { enabled: false, grid: 1 } } } }, glyph: 'n' });
  // Curves and diagonals put their points off whole units, where a hash read to a thousandth flipped.
  const letters = ['O', 'V', 'A', 'X', 'Y', 'v', 'x', 'u'];
  for (const g of letters) await runCommand(t, `draw ${g}${t.font.glyphs[g] ? ' --replace' : ''}`);
  for (const left of ['33.3', '7.1', '12.34567891', '50.0000005']) {
    for (const g of letters) await runCommand(t, `edit setSidebearings left=${left} --glyph ${g} -- Respace`);
    const { editedSinceDrawn } = await import('../src/core/skeleton.js');
    for (const g of letters) assert.deepEqual(editedSinceDrawn(t.font.glyphs[g], t.font), [], `${g} respaced to ${left} is not an edit of its drawing`);
  }
});

test('drawing a letter again leaves its anchors on it: still when nothing changed, with the left edge when that moved', async () => {
  const s = fresh();
  await runCommand(s, 'draw H');
  await runCommand(s, 'edit addAnchor name=top x=300 y=700 --glyph H --every-master -- Anchor');
  const at = () => s.font.masters.map((/** @type {any} */ m) => s.font.glyphs.H.layers[m.id].anchors.map((/** @type {any} */ a) => [a.x, a.y]));
  for (const line of ['system redraw H', 'system redraw', 'draw H --replace']) {
    await runCommand(s, line);
    assert.deepEqual(at(), [[[300, 700]], [[300, 700]]], line);
  }
  await runCommand(s, 'system set sbStraight=95 --case upper --master Light');
  await runCommand(s, 'system redraw H');
  assert.deepEqual(at(), [[[315, 700]], [[300, 700]]], 'the left edge moved from 80 to 95 in Light alone');
  // Spaced by hand, the letter goes back to the spec's left edge and takes the anchor along.
  await runCommand(s, 'edit setSidebearings left=120 --glyph H --master Bold --this-master -- Looser');
  assert.deepEqual(at()[1], [[370, 700]]);
  await runCommand(s, 'system redraw H');
  assert.deepEqual(at()[1], [[300, 700]]);
  // An empty letter has no edge: an anchor put there first stays where it was put.
  await runCommand(s, 'edit createGlyph glyph=E width=500 -- New');
  await runCommand(s, 'edit addAnchor name=top x=250 y=700 --glyph E --every-master -- Anchor');
  await runCommand(s, 'draw E --replace');
  assert.deepEqual(s.font.masters.map((/** @type {any} */ m) => s.font.glyphs.E.layers[m.id].anchors[0].x), [250, 250]);
  // One made of components has the edge that they draw: here H's own, set 40 further in.
  await runCommand(s, 'edit createGlyph glyph=I width=700 -- New');
  await runCommand(s, 'edit addComponent base=H x=40 --glyph I --every-master -- Made of H');
  await runCommand(s, 'edit addAnchor name=top x=250 y=700 --glyph I --every-master -- Anchor');
  const edge = (/** @type {any} */ m) => Math.min(...s.font.glyphs.H.layers[m.id].paths.flatMap((/** @type {any} */ p) => p.points.map((/** @type {any} */ q) => q.x))) + 40;
  const was = s.font.masters.map(edge);
  await runCommand(s, 'draw I --replace');
  s.font.masters.forEach((/** @type {any} */ m, /** @type {number} */ i) => {
    const l = s.font.glyphs.I.layers[m.id];
    assert.equal(l.anchors[0].x - 250, Math.min(...l.paths.flatMap((/** @type {any} */ p) => p.points.map((/** @type {any} */ q) => q.x))) - was[i]);
  });
});

test('anchors stay while the left edge does, on a coarse grid and with rounding off', async () => {
  // On a coarse grid the edge lands on the grid and not where the spec asks, most of all in a diagonal.
  for (const rounding of [{ enabled: true, grid: 10 }, { enabled: true, grid: 5 }, { enabled: false, grid: 1 }]) {
    for (const [letter, value] of /** @type {[string, number][]} */ ([['V', 5], ['V', 85], ['O', 83], ['H', 84]])) {
      const f = /** @type {any} */ (createSampleFont());
      const s = createSession({ font: { ...f, settings: { ...f.settings, font: { ...f.settings?.font, rounding } } }, glyph: 'n' });
      await runCommand(s, `system set ${{ V: 'sbDiagonal', O: 'sbRound', H: 'sbStraight' }[letter]}=${value} --case upper`);
      await runCommand(s, `draw ${letter}${s.font.glyphs[letter] ? ' --replace' : ''}`);
      await runCommand(s, `edit addAnchor name=top x=300 y=700 --glyph ${letter} --every-master -- Anchor`);
      const at = () => s.font.masters.map((/** @type {any} */ m) => s.font.glyphs[letter].layers[m.id].anchors[0].x);
      for (let i = 0; i < 3; i++) await runCommand(s, `draw ${letter} --replace`);
      for (const x of at()) assert.ok(Math.abs(x - 300) < 1e-6, `${letter} ${value}, grid ${rounding.enabled ? rounding.grid : 'off'}: ${at()}`);
    }
  }
  // The spec asks for 84, the edge lands on 80 where it was, so an anchor off the grid (from before the grid was set) stays.
  const s = fresh();
  await runCommand(s, 'system set sbDiagonal=80 --case upper');
  await runCommand(s, 'draw V');
  await runCommand(s, 'edit addAnchor name=top x=303 y=700 --glyph V --every-master -- Anchor');
  const t = createSession({ font: { ...s.font, settings: { ...s.font.settings, font: { ...s.font.settings.font, rounding: { enabled: true, grid: 10 } } } }, glyph: 'n' });
  await runCommand(t, 'system set sbDiagonal=84 --case upper');
  await runCommand(t, 'draw V --replace');
  assert.deepEqual(t.font.masters.map((/** @type {any} */ m) => t.font.glyphs.V.layers[m.id].anchors[0].x), [303, 303]);
});

test('system redraw keeps live treatments where the points stay, and skips a glyph whose points do not', async () => {
  const s = fresh();
  await runCommand(s, 'draw H');
  await runCommand(s, "apply inkTrap 'H / all >> corner[concave]' --depth 20");
  assert.ok(s.font.glyphs.H.layers['m-light'].treatments?.length, 'H has ink traps');
  await runCommand(s, 'system set stem=60 --case upper');
  assert.deepEqual((await runCommand(s, 'system redraw')).redrawn, ['H'], 'its points move in place, and the traps stay on them');
  assert.ok(s.font.glyphs.H.layers['m-light'].treatments?.length);
  // Edited by hand, it would be drawn afresh, without them.
  await runCommand(s, `edit moveNodes ids=${s.font.glyphs.H.layers['m-light'].paths[0].points[0].id} dx=0 dy=-9 --glyph H -- By hand`);
  const r = /** @type {any} */ (await runCommand(s, 'system redraw'));
  assert.deepEqual(r.redrawn, []);
  assert.deepEqual(r.skipped.map((/** @type {any} */ x) => [x.glyph, x.reason]), [['H', 'live treatments']]);
  await assert.rejects(runCommand(s, 'system redraw H --fresh'), /live treatments .*bake or detach/);
  await assert.rejects(runCommand(s, 'system redraw --propose'), /no --propose/);
  // One that a smart or intermediate layer alone has counts as well.
  for (const [layer, ...steps] of [['Light~i1', { op: 'addIntermediate', args: { glyph: 'H', master: 'Light', location: { wght: 500 }, copy: 'master' } }],
    ['Light~s1', { op: 'addGlyphAxis', args: { glyph: 'H', name: 'Height', min: 0, max: 100 } }, { op: 'addSmartLayer', args: { glyph: 'H', location: { Height: 0 } } }]]) {
    const own = fresh();
    await runCommand(own, 'draw H');
    own.tools.edit([...steps, { op: 'attachTreatment', glyph: 'H', args: { type: 'roundCorner', target: { node: own.font.glyphs.H.layers['m-light'].paths[0].points[0].id }, params: { radius: 2 } }, master: layer, allMasters: false }], { why: 'x' });
    assert.deepEqual((await runCommand(own, 'system redraw')).skipped.map((/** @type {any} */ x) => [x.glyph, x.masters]), [['H', [layer]]]);
  }
});

test('system redraw skips a glyph edited by hand and names it; by name it keeps the edit, and --fresh draws over it', async () => {
  const s = fresh();
  await runCommand(s, `draw H --skeleton '${JSON.stringify(H)}'`);
  await runCommand(s, 'draw I');
  const node = s.font.glyphs.I.layers['m-bold'].paths[0].points.find((/** @type {any} */ p) => p.kind === 'node');
  await runCommand(s, `edit [{"op":"moveNodes","glyph":"I","master":"Bold","args":{"ids":["${node.id}"],"dx":0,"dy":-20}}] -- Hand edit`);
  // Spacing again is not an edit of the drawing.
  await runCommand(s, 'edit setSidebearings left=90 --glyph H -- Respace');
  await runCommand(s, 'system set counter=180 --case upper');
  const edited = outline(s, 'I');
  const r = /** @type {any} */ (await runCommand(s, 'system redraw'));
  assert.deepEqual(r.redrawn, ['H']);
  assert.deepEqual(r.skipped, [{ glyph: 'I', masters: ['Bold'], reason: 'edited since drawn' }]);
  assert.match(r.note, /I \(edited since drawn in Bold\)/);
  assert.equal(outline(s, 'I'), edited, 'the hand edit is kept');
  const named = /** @type {any} */ (await runCommand(s, 'system redraw I'));
  assert.deepEqual([named.redrawn, named.corrected], [['I'], ['I']]);
  const y = () => s.font.glyphs.I.layers['m-bold'].paths[0].points.find((/** @type {any} */ p) => p.id === node.id).y;
  assert.equal(y(), -20, 'the hand edit is on the new drawing');
  assert.deepEqual((await runCommand(s, 'system redraw I --fresh')).drawnOver, ['I']);
  assert.notEqual(outline(s, 'I'), edited);
  await assert.rejects(runCommand(s, 'system redraw n'), /n has no stored skeleton/);
  await assert.rejects(runCommand(s, 'system redraw Q'), /no glyph Q/);
});

test('system redraw --plan changes nothing; with nothing drawn it says so', async () => {
  const s = fresh();
  const none = /** @type {any} */ (await runCommand(s, 'system redraw'));
  assert.deepEqual(none.redrawn, []);
  assert.match(none.note, /no glyph has a stored skeleton/);
  await runCommand(s, 'draw I');
  await runCommand(s, 'system set stem=90 --case upper');
  const before = outline(s, 'I');
  await runCommand(s, 'system redraw --plan');
  assert.equal(outline(s, 'I'), before);
});

test('a kept skeleton survives a save and reopen with rounding off, drops null fields, and loses a deleted master', async () => {
  const { createMemoryFS } = await import('../src/store/fs.js');
  const { saveProject, loadProject } = await import('../src/store/project.js');
  const { editedSinceDrawn } = await import('../src/core/skeleton.js');
  const f = /** @type {any} */ (createSampleFont());
  const s = createSession({ font: { ...f, settings: { ...f.settings, font: { ...f.settings?.font, rounding: { enabled: false, grid: 1 } } } }, glyph: 'n' });
  for (const g of ['A', 'O', 'V']) await runCommand(s, `draw ${g}`);
  const fs = createMemoryFS();
  await saveProject(fs, s.font);
  const { font: back } = await loadProject(fs);
  for (const g of ['A', 'O', 'V']) assert.deepEqual(editedSinceDrawn(back.glyphs[g], back), [], `${g} is still as drawn after reopening`);

  const t = fresh();
  const sk = { case: 'upper', width: 'stem', top: null, sides: ['straight', 'straight'], strokes: [{ points: [['stem/2', 0], ['stem/2', 'H']], width: 'stem', cap: null }] };
  await runCommand(t, `draw I --skeleton '${JSON.stringify(sk)}'`);
  const kept = /** @type {any} */ (t.font.glyphs.I.skeleton);
  assert.equal('top' in kept.skeleton, false);
  assert.equal('cap' in kept.skeleton.strokes[0], false);
  t.tools.edit([{ op: 'deleteMaster', args: { master: 'Bold' } }], { why: 'Drop Bold' });
  const after = /** @type {any} */ (t.font.glyphs.I.skeleton);
  assert.deepEqual([Object.keys(after.values), Object.keys(after.drawn)], [['m-light'], ['m-light']]);
});

test('system redraw never becomes a proposal: a caller the policy would hold is refused, and nothing is logged', async () => {
  const s = fresh();
  await runCommand(s, 'draw H');
  await runCommand(s, 'draw I');
  await runCommand(s, 'system set stem=60 --case upper');
  const before = outline(s, 'H');
  const logged = s.state.log.length;
  // An MCP client's edits are held for review (src/core/policy.js).
  await assert.rejects(Promise.resolve().then(() => s.asCaller('mcp', () => s.tools.system('redraw'))), /held as a proposal.*The designer can run it/);
  assert.equal(outline(s, 'H'), before);
  assert.equal(s.state.log.length, logged, 'a refused redraw logs nothing');
  assert.equal(s.state.proposals.size, 0);
  const plan = /** @type {any} */ (await Promise.resolve().then(() => s.asCaller('mcp', () => s.tools.system('redraw', { plan: true }))));
  assert.deepEqual(plan.redrawn, ['H', 'I'], 'a plan, which changes nothing, is shown to any caller');
  assert.equal(outline(s, 'H'), before);
});

test('system redraw --case limits it; bad flags and options are refused', async () => {
  const s = fresh();
  await runCommand(s, 'draw H');
  await runCommand(s, 'draw l');
  await runCommand(s, 'system set stem=60 thin=60 --case both');
  const r = /** @type {any} */ (await runCommand(s, 'system redraw --case upper'));
  assert.deepEqual(r.redrawn, ['H']);
  await assert.rejects(runCommand(s, 'system redraw --master Bold'), /--master does not apply/);
  await assert.rejects(runCommand(s, 'system set stem=50 --case'), /--case needs a value/);
  await assert.rejects(runCommand(s, 'system set stem=50 --case --master Bold'), /--case needs a value/);
  await assert.rejects(runCommand(s, 'system set stem=0x10'), /not a number/);
  await assert.rejects(runCommand(s, 'system set stem=1e9'), /not a number/);
  assert.throws(() => s.tools.system('redraw', /** @type {any} */ ({ glyph: 'H' })), /no option glyph/);
  assert.throws(() => s.tools.system('redraw', /** @type {any} */ ({ glyphs: 5 })), /list of glyph names/);
  assert.ok(s.tools.system('show', /** @type {any} */ (null)).masters, 'null options read as none');
  assert.match(/** @type {any} */ (await runCommand(s, 'system redraw H --case lower')).note, /no lowercase glyph named has a stored skeleton/);
  const named = /** @type {any} */ (s.tools.system('redraw', { glyphs: 'H l' }));
  assert.deepEqual([named.unchanged, named.redrawn], [['H'], ['l']], 'glyphs as a string is a list of names');
});

test('with a grid of 0.1, respacing is not an edit of the drawing', async () => {
  const { editedSinceDrawn } = await import('../src/core/skeleton.js');
  const f = /** @type {any} */ (createSampleFont());
  const t = createSession({ font: { ...f, settings: { ...f.settings, font: { ...f.settings?.font, rounding: { enabled: true, grid: 0.1 } } } }, glyph: 'n' });
  const letters = ['O', 'V', 'A', 'v', 'x'];
  for (const g of letters) await runCommand(t, `draw ${g}${t.font.glyphs[g] ? ' --replace' : ''}`);
  for (const left of ['33.3', '7.1', '12.4', '61.7']) {
    for (const g of letters) await runCommand(t, `edit setSidebearings left=${left} --glyph ${g} -- Respace`);
    for (const g of letters) assert.deepEqual(editedSinceDrawn(t.font.glyphs[g], t.font), [], `${g} respaced to ${left} on a 0.1 grid is not an edit`);
  }
});
