// Contextual alternates (calt): the rule on the glyphs, the editor's evaluator and trace, and the
// GSUB that export writes, checked against HarfBuzz through test/fixtures/alternates/expected.json
// (python3 scripts/make-alternates-fixture.py).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { caltRule, applyCalt, caltFeatureText, checkPairs } from '../src/core/alternates.js';
import { textToGlyphs, defaultProofText } from '../src/core/text.js';
import { registry } from '../src/ops/index.js';
import { runStepsOnFont } from '../src/core/compose.js';
import { createSession } from '../src/agent/session.js';
import { runCommand } from '../src/agent/cli.js';
import { readSfnt } from '../src/export/sfnt.js';
import { compileFonts } from '../src/export/compile.js';
import { compileVariable } from '../src/export/variable.js';
import { buildAlternatesFonts, baseFont, withRule, roundTrip, FIXTURES, TEXTS, NOW } from './support/alternates.js';

const expected = JSON.parse(await readFile(new URL('./fixtures/alternates/expected.json', import.meta.url), 'utf8'));
const built = await buildAlternatesFonts();

const shape = (font, text, opts) => applyCalt(font, textToGlyphs(font, text, undefined, { spans: true }), { master: font.masters[0].id, ...opts });
const names = (font, text, opts) => shape(font, text, opts).runs.map((r) => r.glyph ?? (r.space ? 'space' : '?'));

test('the GSUB built today is the table HarfBuzz shaped for the fixture, and the font order is the same', () => {
  for (const key of Object.keys(FIXTURES)) {
    for (const format of ['otf', 'ttf']) {
      const exp = expected.fonts[`${key}.${format}`];
      const gsub = readSfnt(built[key][format]).tables.get('GSUB');
      assert.ok(gsub, `${key}.${format} has a GSUB table`);
      assert.equal(createHash('sha256').update(gsub).digest('hex'), exp.gsubSha256, `${key}.${format}: GSUB changed since the fixture was shaped; rerun scripts/make-alternates-fixture.py and check the results`);
    }
  }
});

test('the editor evaluator gives the glyphs and advances HarfBuzz gives, calt on and off, in OTF and TTF', () => {
  let compared = 0;
  for (const key of Object.keys(FIXTURES)) {
    const { font } = built[key];
    for (const format of ['otf', 'ttf']) {
      const exp = expected.fonts[`${key}.${format}`];
      for (const text of TEXTS) {
        for (const calt of [true, false]) {
          const hbNoKern = exp.cases[text][`calt=${+calt} kern=0`];
          const hbKern = exp.cases[text][`calt=${+calt} kern=1`];
          const ours = shape(font, text, { enabled: calt });
          const where = `${key}.${format} "${text}" calt=${calt}`;
          assert.deepEqual(ours.runs.map((r) => r.glyph ?? 'space'), hbNoKern.map((g) => g.glyph), where);
          assert.deepEqual(ours.runs.map((r) => r.advance), hbNoKern.map((g) => g.xAdvance), `${where}: advances before kerning`);
          assert.deepEqual(hbKern.map((g) => g.glyph), hbNoKern.map((g) => g.glyph), `${where}: kern does not change the glyphs`);
          assert.deepEqual(ours.trace.map((t) => t.span[0]), hbNoKern.map((g) => g.cluster), `${where}: clusters`);
          compared++;
        }
      }
    }
  }
  assert.equal(compared, 2 * 2 * TEXTS.length * 2);
});

test('the approved cases: class mode, repeat mode, a breaking period, BOOKKEEPER, the cedilla', () => {
  const cls = built.class.font, rep = built.repeat.font;
  assert.deepEqual(names(cls, 'BC'), ['B', 'C.ss01']);
  assert.deepEqual(names(cls, 'BBB'), ['B', 'B.ss01', 'B'], 'the third B sees B.ss01, which is not a default');
  assert.deepEqual(names(cls, 'B.C'), ['B', 'period', 'C']);
  assert.deepEqual(names(cls, 'BÇ'), ['B', 'Ccedilla.ss01'], 'Ç keeps its cedilla');
  assert.deepEqual(names(rep, 'BC'), ['B', 'C'], 'repeat mode needs the same letter');
  assert.deepEqual(names(rep, 'BOOKKEEPER'), ['B', 'O', 'O.ss01', 'K', 'K.ss01', 'E', 'E.ss01', 'P', 'E', 'R']);
  // Kerning still applies with calt: HarfBuzz with kern on moves B by -40 before the period.
  assert.deepEqual(expected.fonts['class.ttf'].cases['B.']['calt=1 kern=1'].map((g) => g.xAdvance), [520, 240]);
});

test('an alternate 20 units wider moves every following origin by 20, before kerning, and the text stays the same', () => {
  const font = built.class.font;
  const on = shape(font, 'BCB'), off = shape(font, 'BCB', { enabled: false });
  assert.deepEqual(on.runs.map((r) => r.glyph), ['B', 'C.ss01', 'B']);
  assert.equal(on.runs[2].x - off.runs[2].x, 20);
  assert.equal(on.runs[1].x, off.runs[1].x);
  assert.deepEqual(on.runs.map((r) => r.span), off.runs.map((r) => r.span));
});

test('the trace names each span, its context, the rule and the result; turned off, it changes nothing', () => {
  const font = built.class.font;
  const before = font.glyphs;
  const { trace } = shape(font, 'B.BC');
  assert.deepEqual(trace.map((t) => [t.span, t.input, t.context, t.rule, t.output]), [
    [[0, 1], 'B', null, null, 'B'],
    [[1, 2], 'period', 'B', null, 'period'],
    [[2, 3], 'B', 'period', null, 'B'],
    [[3, 4], 'C', 'B', 'calt', 'C.ss01'],
  ]);
  const off = shape(font, 'B.BC', { enabled: false });
  assert.ok(off.trace.every((t) => t.rule === null && t.output === t.input));
  assert.equal(font.glyphs, before, 'the proof does not change the font');
  assert.match(caltFeatureText(caltRule(font)), /sub \[B C Ccedilla\] \[B C Ccedilla\]' by \[B\.ss01 C\.ss01 Ccedilla\.ss01\];/);
});

test('the rule is saved on the glyphs and read back in order; reordering both lists together keeps the pairs', () => {
  const font = withRule(baseFont('T'), ['C', 'B'], 'class');
  const again = roundTrip(font).font;
  assert.deepEqual(caltRule(again).pairs, [{ default: 'B', alternate: 'B.ss01' }, { default: 'C', alternate: 'C.ss01' }]);
  assert.deepEqual(caltRule(withRule(baseFont('T'), ['B', 'C'], 'class')).pairs, caltRule(font).pairs);
  // A rename of the alternate keeps the pairing: the rule holds its id.
  const r = runStepsOnFont(registry, again, 'm1', [{ op: 'renameGlyph', args: { name: 'C.ss01', to: 'C.alt' } }], {});
  assert.deepEqual(caltRule(r.font).pairs.find((p) => p.default === 'C'), { default: 'C', alternate: 'C.alt' });
});

test('invalid rules are refused and change nothing', () => {
  const font = baseFont('T');
  const set = (args) => runStepsOnFont(registry, font, 'm1', [{ op: 'setAlternates', args }], {});
  assert.throws(() => set({ defaults: ['B', 'C'], alternates: ['B.ss01'] }), /same length/);
  assert.throws(() => set({ defaults: ['B', 'B'], alternates: ['B.ss01', 'C.ss01'] }), /listed twice as a default/);
  assert.throws(() => set({ defaults: ['B', 'B.ss01'], alternates: ['B.ss01', 'C.ss01'] }), /must not overlap/);
  assert.throws(() => set({ defaults: ['B'], alternates: ['nope'] }), /no glyph nope/);
  assert.throws(() => set({ defaults: ['B'], alternates: ['space'] }), /space is empty/);
  assert.throws(() => set({ defaults: [], alternates: [] }), /setAlternates/);
  assert.equal(caltRule(font), null);
  assert.deepEqual(checkPairs(font, ['C', 'Ccedilla'], ['Ccedilla.ss01', 'C.ss01']).review.length, 2);
});

test('in a session the rule is one undo step; a permuted C and Ccedilla becomes a proposal to review', () => {
  const s = createSession({ font: baseFont('T'), glyph: 'B' });
  const r = s.tools.edit([{ op: 'setAlternates', args: { defaults: ['B', 'C'], alternates: ['B.ss01', 'C.ss01'] } }], { why: 'Alternate repeated capitals' });
  assert.equal(r.applied, true);
  assert.equal(caltRule(s.font).pairs.length, 2);
  s.tools.history('undo');
  assert.equal(caltRule(s.font), null, 'undo takes the rule and its pairs back together');
  s.tools.history('redo');
  assert.equal(caltRule(s.font).pairs.length, 2);

  const before = s.font;
  const p = s.tools.edit([{ op: 'setAlternates', args: { defaults: ['C', 'Ccedilla'], alternates: ['Ccedilla.ss01', 'C.ss01'] } }], { why: 'Swap' });
  assert.ok(p.proposal, 'a pairing whose names do not match is a proposal');
  assert.match(p.reason, /C -> Ccedilla\.ss01/);
  assert.equal(s.font, before, 'nothing changes until it is accepted');
  s.tools.commit(p.proposal, { reject: true });

  // The CLI spells it through edit, and deleteAlternates takes it out.
  runCommand(s, 'edit deleteAlternates -- No alternates');
  assert.equal(caltRule(s.font), null);
  runCommand(s, 'edit setAlternates defaults=O,K,E alternates=O.ss01,K.ss01,E.ss01 mode=repeat -- BOOKKEEPER alternates');
  assert.equal(caltRule(s.font).mode, 'repeat');
});

test('export refuses a rule it cannot build as shown', async () => {
  const ok = roundTrip(withRule(baseFont('T'), ['B', 'C'], 'class'));
  const fail = async (font, tree) => (await compileFonts(font, { format: 'ttf', tree, srcDir: 'src', now: NOW })).failed.map((f) => f.reason).join('\n');
  // features.fea with its own calt
  const fea = new Map(ok.tree);
  const ufo = ok.font.masters[0].ufo.dir;
  fea.set(`src/${ufo}/features.fea`, 'feature calt {\n  sub B by B.ss01;\n} calt;\n');
  assert.match(await fail(ok.font, fea), /features\.fea defines calt too/);
  // a commented-out calt block is not a definition
  fea.set(`src/${ufo}/features.fea`, '# feature calt { sub B by B.ss01; } calt;\n');
  assert.equal(await fail(ok.font, fea), '');
  // an alternate left out of export
  const skip = { ...ok.font, masters: ok.font.masters.map((m) => ({ ...m, ufo: { ...m.ufo, lib: { ...m.ufo.lib, 'public.skipExportGlyphs': ['C.ss01'] } } })) };
  assert.match(await fail(skip, ok.tree), /C\.ss01 is not in this font/);
  // an alternate deleted after the rule was set
  const gone = { ...ok.font, glyphs: { ...ok.font.glyphs } };
  delete gone.glyphs['B.ss01'];
  assert.match(await fail(gone, ok.tree), /no longer in the font/);
});

test('the variable font carries the same calt lookup', async () => {
  const { font, tree } = roundTrip(withRule(baseFont('AltClass', { twoMasters: true }), FIXTURES.class.defaults, 'class'));
  const v = await compileVariable(font, { tree, srcDir: 'src', now: NOW });
  const gsub = readSfnt(v.font.bytes).tables.get('GSUB');
  assert.equal(createHash('sha256').update(gsub).digest('hex'), expected.fonts['class.ttf'].gsubSha256);
  assert.match(v.notes.join('\n'), /contextual alternates \(calt\) from the rule set in Stemma/);
});

test('the CLI turns the proof simulation on and off and prints the trace of a text', async () => {
  const s = createSession({ font: withRule(baseFont('T'), ['O', 'K', 'E'], 'repeat'), glyph: 'B' });
  const t = await runCommand(s, 'scene trace BOOKKEEPER');
  assert.equal(t.changed, 3);
  assert.equal(t.simulated, true);
  assert.deepEqual(t.rows.filter((r) => r.rule).map((r) => [r.span[0], r.output, r.context]), [[2, 'O.ss01', 'O'], [4, 'K.ss01', 'K'], [6, 'E.ss01', 'E']]);
  assert.deepEqual((await runCommand(s, 'scene features calt off')).proofFeatures, { calt: false });
  const before = s.font;
  assert.equal((await runCommand(s, 'scene trace BOOKKEEPER')).changed, 0, 'off shows the text unshaped');
  assert.equal(s.font, before, 'the switch never changes the font');
  await assert.rejects(async () => runCommand(s, 'scene features liga off'), /calt only/);
  assert.deepEqual((await runCommand(s, 'scene features calt')).proofFeatures, { calt: false }, 'with no on or off it reports');
  assert.equal((await runCommand(s, 'scene trace')).text, defaultProofText(s.font, s.glyphsInView()), "with no proof text it traces the Proof's default text");
  assert.deepEqual((await runCommand(s, 'scene trace BxO')).missing, ['x']);
  await runCommand(s, 'scene proof BOOK');
  assert.equal((await runCommand(s, 'scene trace')).text, 'BOOK');
});

test('#69: the agent traces from chat through the sample tool, and its CLI line replays to the same trace', async () => {
  const { createModelTools } = await import('../src/tools/modelTools.js');
  const tools = createModelTools(registry);
  const s = createSession({ font: withRule(baseFont('T'), ['O', 'K', 'E'], 'repeat'), glyph: 'B' });
  const input = { action: 'trace', text: 'BOOKKEEPER' };
  const r = JSON.parse((await tools.dispatch(s, 'sample', input)).content);
  assert.equal(r.changed, 3);
  assert.equal(r.simulated, true);
  const line = tools.cliLine('sample', input);
  assert.equal(line, 'scene trace "BOOKKEEPER"');
  for (const text of ['"BOOK"', "'OO'", 'B O  O', 'B"O']) {
    const one = { action: 'trace', text };
    assert.equal((await runCommand(s, tools.cliLine('sample', one))).text, text, `round trip of ${text}`);
  }
  assert.equal(tools.cliLine('sample', { action: 'trace', text: '' }), 'scene trace', 'an empty text is no text');
  assert.deepEqual(await runCommand(s, line), r);
  // With no text, the Proof's own; with the switch off, unshaped; no store is needed for any of it.
  await runCommand(s, 'scene proof BOOK');
  assert.equal(JSON.parse((await tools.dispatch(s, 'sample', { action: 'trace' })).content).text, 'BOOK');
  await runCommand(s, 'scene features calt off');
  const off = JSON.parse((await tools.dispatch(s, 'sample', { action: 'trace' })).content);
  assert.deepEqual([off.enabled, off.changed], [false, 0]);
  assert.equal(tools.cliLine('sample', { action: 'trace' }), 'scene trace');
});
