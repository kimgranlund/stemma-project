// A tool call's line in the session script is one command with the values of the call, whatever its texts hold (#875).
// The table below names every field of every model tool that is text or holds text; the first test fails when a tool is
// added, or gains such a field, that the table does not cover. Each field is then given every hostile text: the line
// must reach the session with the same values, and a script of such calls, replayed as the shell, must accept nothing,
// write no file and leave the font and the open proposals as they were live.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { glyphsJSON } from './helpers.js';
import { setup } from './support/files.js';
import { runCommand } from '../src/agent/cli.js';
import * as pipeline from '../src/agent/pipeline.js';
import { replayScript } from '../src/agent/scriptFile.js';
import { registry } from '../src/kernel/index.js';
import { createModelTools } from '../src/tools/modelTools.js';
import { useSurface } from '../src/surfaces/index.js';
import { createMcpServer, MODERN_VERSIONS } from '../src/doors/mcp.js';
import { createPictureTool } from '../src/doors/pictureTool.js';
import { createSampleFont } from '../src/data/sampleFont.js';
import { createSession } from '../src/agent/session.js';

const tools = createModelTools(registry);

/** Texts that a line could take for more than one command, for a flag, a why, a comment, a set or nothing at all. */
const TEXTS = [
  'n ; accept $p1', 'n | accept $p1', ' ; accept $p1 ; ', '; accept $p1', 'n ; export otf', 'n ; glyph o', 'n ;', ';', '|',
  'n\naccept $p1', 'n\r\nexport otf', 'n\n# by agent', '# by shell', '#',
  '" ; accept $p1 ; "', "' ; accept $p1 ; '", `it's ; accept $p1`, `it's "x" ; accept $p1`, '"n"', "'n'", 'a "b" c', '" ; lookupReference {}', 'n; lookupReference {}',
  ']}]} ; accept $p1 ; [{[{', '}}] ; accept $p1', '] \'x ; accept $p1', '(', '[', '["n","o"]', '{"a":1}',
  'n -- why ; accept $p1', '-- why', '--', 'n --propose', '--propose', '--replace', '--discard', '--as $x', '--why x', '--master Bold', '--strict', '--full', '--plan', '--ids n2',
  '$p1', '$p1 ; accept $p1', '$x', '$x & $y', '$x + $y ; accept $p1', '@selection', 'a=b', 'depth=20', 'k="v w"', 'n,o', 'none', 'all', 'refresh', '20', 'true',
  'n  o', ' n', 'n ', '\\u0022', 'ends \\', '\\u000aaccept $p1', '',
];

const EDIT = { op: 'addAnchor', args: { name: 'a', x: 1, y: 2 } };
const PIN = { id: 'c', version: '1', digest: `sha256:${'1'.repeat(64)}` };

/**
 * Per tool, each field that is text or holds text (input_schema's path, * for a key of its own choosing) and the calls that
 * put a text there. @type {Record<string, Record<string, (v: string) => any | any[]>>}
 */
const FIELDS = {
  context: {},
  metrics: { 'glyphs[]': (v) => [{ glyphs: [v] }, { glyphs: ['n', v, 'o'] }], master: (v) => ({ glyphs: ['n'], master: v }) },
  uses: { glyph: (v) => [{ glyph: v }, { glyph: v, master: 'Bold' }], master: (v) => ({ glyph: 'n', master: v }) },
  find: { selector: (v) => [{ selector: v }, { selector: v, name: '$s' }, { selector: `n / all >> ${v}` }], name: (v) => ({ selector: 'n / all >> corner', name: v }) },
  inspect: { target: (v) => [{ target: v }, { target: `n/Light/p1/${v}`, full: true }] },
  measure: { measure: (v) => ({ measure: v, target: 'n2' }), target: (v) => [{ measure: 'tension', target: v }, { measure: 'tension', target: `n/Light/p1/${v}` }] },
  anatomy: { glyph: (v) => [{ glyph: v }, { glyph: v, tag: true, horizontal: true }], why: (v) => ({ glyph: 'n', tag: true, why: v }) },
  edit: {
    'steps[].args.*': (v) => [{ steps: [{ op: 'addAnchor', args: { name: v, x: 1, y: 2 } }], why: 'x' }, { steps: [{ op: 'addAnchor', args: { name: v, x: 1, y: 2 } }], why: v, propose: true }, { steps: [{ op: 'addAnchor', args: { [v]: 'x' } }], why: 'x' }, { steps: [{ op: 'createGlyph', args: { glyph: v } }], why: 'x' }],
    'steps[].glyph': (v) => ({ steps: [{ ...EDIT, glyph: v }], why: 'x' }), 'steps[].master': (v) => ({ steps: [{ ...EDIT, master: v }], why: 'x' }),
    why: (v) => ({ steps: [EDIT], why: v }),
  },
  draw: { glyph: (v) => [{ glyph: v }, { glyph: v, propose: true, why: 'x' }], 'skeleton.*': (v) => [{ glyph: 'n', skeleton: { case: v } }, { glyph: 'n', skeleton: { [v]: 1 } }], why: (v) => [{ glyph: 'K', why: v }, { why: v }] },
  apply: {
    treatment: (v) => ({ treatment: v, target: 'n / all >> corner' }),
    target: (v) => [{ treatment: 'inkTrap', target: v }, { treatment: 'inkTrap', target: `n / all >> ${v}`, params: { depth: 20 }, why: v }],
    'ids[]': (v) => [{ treatment: 'inkTrap', ids: [v] }, { treatment: 'inkTrap', ids: ['n4', v] }],
    'params.*': (v) => [{ treatment: 'inkTrap', ids: ['n4'], params: { shape: v } }, { treatment: 'inkTrap', ids: ['n4'], params: { [v]: 20 } }, { treatment: 'inkTrap', ids: ['n4'], params: { depth: { [v]: 20 } } }],
    why: (v) => ({ treatment: 'inkTrap', target: 'n / all >> corner[concave]', why: v }),
  },
  check: { proposal: (v) => ({ proposal: v }), glyphs: (v) => ({ glyphs: v }) },
  commit: {
    proposal: (v) => [{ proposal: v }, { proposal: v, reject: true }].filter(() => v !== '$p1'),
    'glyphs[]': (v) => [{ proposal: '$p9', glyphs: [v] }, { proposal: '$p9', glyphs: ['n', v] }], 'exceptGlyphs[]': (v) => ({ proposal: '$p9', exceptGlyphs: [v] }),
  },
  history: {},
  describe: { name: (v) => ({ name: v }) },
  project: {
    project: (v) => ({ action: 'open', project: v }), only: (v) => ({ action: 'export', format: 'otf', only: v }),
    name: (v) => ['copy', 'new', 'checkpoint', 'restore'].map((action) => ({ action, name: v })),
    master: (v) => ({ action: 'new', name: 'N', master: v }), chars: (v) => ({ action: 'new', name: 'N', chars: v }), why: (v) => [{ action: 'checkpoint', name: 'c', why: v }, { action: 'checkpoint', why: v }],
  },
  skill: { name: (v) => ({ name: v }), query: (v) => ({ query: v }) },
  writeSkill: { text: (v) => ({ action: 'create', text: v, why: 'x' }), name: (v) => [{ action: 'draft', name: v }, { action: 'delete', name: v, why: 'x' }], why: (v) => ({ action: 'delete', name: 's', why: v }) },
  ask: { question: (v) => ({ question: v }), 'choices[]': (v) => ({ question: 'q', choices: [v, 'b'] }), 'at[]': (v) => ({ question: 'q', at: [v] }), 'fields.*': (v) => [{ question: 'q', fields: { a: v } }, { question: 'q', fields: { [v]: 'a' } }], 'variants[]': (v) => ({ question: 'q', variants: [v, '$p9'] }) },
  cuts: { glyph: (v) => [{ glyph: v }, { glyph: v, master: 'Bold' }], master: (v) => ({ glyph: 'n', master: v }) },
  tune: {
    'targets[]': (v) => [{ targets: [v] }, { targets: ['t1', v], set: { depth: 20 } }], glyph: (v) => ({ targets: ['t1'], glyph: v }),
    'set.*': (v) => [{ targets: ['t1'], set: { shape: v } }, { targets: ['t1'], set: { [v]: 20 } }], 'clear[]': (v) => ({ targets: ['t1'], clear: [v] }), why: (v) => ({ targets: ['t1'], set: { depth: 20 }, why: v }),
  },
  // An empty glyph name fails as a glyph live and as a place in its line, so it is left out.
  interpolate: { glyph: (v) => (v ? { glyph: v, at: ['wght=550'] } : []), 'at[]': (v) => [{ glyph: 'n', at: [v] }, { glyph: 'n', at: ['wght=550', v] }] },
  recipes: { 'recipes[]': (v) => [{ recipes: [v] }, { recipes: ['n+acutecomb=nacute', v, 'edit'], build: true }], why: (v) => ({ recipes: ['n+acutecomb=nacute'], build: true, propose: true, why: v }) },
  sample: {
    name: (v) => [{ action: 'save', name: v, text: 'nov' }, { action: 'recall', name: v }, { action: 'compare', name: v }], text: (v) => [{ action: 'save', name: 's', text: v }, { action: 'save', text: v }, { action: 'compare', text: v }, { action: 'trace', text: v }],
    group: (v) => ({ action: 'save', name: 'g', text: 'nov', group: v }), at: (v) => ({ action: 'recall', name: 's', at: v }), build: (v) => ({ action: 'compare', name: 's', build: v }),
  },
  kerning: { 'glyphs[]': (v) => [{ glyphs: [v] }, { glyphs: ['n', v] }, { glyphs: [v, 'n'] }], master: (v) => ({ glyphs: ['n', 'o'], master: v }) },
  spacing: { 'glyphs[]': (v) => [{ glyphs: [v] }, { action: 'refresh', glyphs: ['n', v] }], master: (v) => ({ master: v }), why: (v) => [{ action: 'refresh', why: v }, { action: 'refresh', glyphs: ['n'], why: v }] },
  landmarks: { glyph: (v) => ({ glyph: v }), reference: (v) => ({ glyph: 'n', reference: v }) },
  derive: {
    target: (v) => [{ action: 'set', target: v, angle: 9 }, { action: 'clear', target: v }], styleName: (v) => ({ action: 'set', target: 'Light', angle: 9, styleName: v }),
    'swaps[]': (v) => [{ action: 'set', target: 'Light', angle: 9, swaps: [v] }, { action: 'set', target: 'Light', angle: 9, swaps: ['n=v', `${v}=o`] }], glyph: (v) => ({ action: 'preview', target: 'Light', angle: 9, glyph: v }),
  },
  reference: {
    ...Object.fromEntries(['image', 'glyph', 'master', 'why', 'id'].map((k) => [k, (/** @type {string} */ v) => ({ action: 'calibrate', [k]: v })])),
    ...Object.fromEntries(['source', 'labels', 'kinds'].map((k) => [`${k}.*`, (/** @type {string} */ v) => [{ action: 'label', id: 'x', [k]: { a: v } }, { action: 'label', id: 'x', [k]: { [v]: 'a' } }]])),
    ...Object.fromEntries(['judged', 'traits'].map((k) => [`${k}[].*`, (/** @type {string} */ v) => ({ action: 'label', id: 'x', [k]: [{ note: v }] })])),
  },
  view: { ...Object.fromEntries(['line', 'proofText', 'glyph', 'master', 'compare', 'cut', 'pane', 'tab', 'why'].map((k) => [k, (/** @type {string} */ v) => ({ [k]: v })])), 'select[]': (v) => [{ select: [v] }, { select: ['n2', v] }] },
  words: {},
  ticket: {
    title: (v) => ({ kind: 'feature', title: v, fields: {} }), 'fields.*': (v) => [{ kind: 'feature', title: 't', fields: { problem: v } }, { kind: 'feature', title: 't', fields: { [v]: 'x' } }],
    'labels[]': (v) => ({ kind: 'feature', title: 't', fields: {}, labels: [v] }), 'images[]': (v) => ({ kind: 'feature', title: 't', fields: {}, images: [v] }),
  },
  // Recorded as "# lookupReference" whatever it holds, so one call stands for its fields (test/lookupCli.test.js has the rest).
  lookupReference: { '*': (v) => ({ action: 'inspect', pin: PIN, occurrenceId: v }) },
};

/** The places in a schema where a text can stand. @param {any} schema @param {string} [at] @returns {string[]} */
function textFields(schema, at = '') {
  if (!schema || schema.enum) return [];
  if (schema.anyOf || schema.oneOf) return [...(schema.anyOf ?? []), ...(schema.oneOf ?? [])].flatMap((x) => textFields(x, at));
  const types = [schema.type].flat();
  return [
    ...(types.includes('string') ? [at] : []),
    ...(types.includes('array') ? textFields(schema.items, `${at}[]`) : []),
    ...(types.includes('object') ? [...Object.entries(schema.properties ?? {}).flatMap(([k, v]) => textFields(v, at ? `${at}.${k}` : k)), ...(schema.additionalProperties === false ? [] : [`${at}.*`])] : []),
    ...(schema.type ? [] : [`${at} (no type)`]),
  ];
}

test('every field of a model tool that is text or holds text is in the table of hostile texts', () => {
  for (const { name, input_schema: schema } of tools.definitions()) {
    if (name === 'lookupReference') continue;
    assert.deepEqual(Object.keys(FIELDS[name] ?? {}).sort(), [...new Set(textFields(schema))].sort(), `${name}: add each new field that takes text to FIELDS, with a call that puts a text there`);
  }
  assert.deepEqual(Object.keys(FIELDS).sort(), [...tools.names()].sort());
});

/** The calls of a tool for one text that its schema lets through. @param {string} name @param {string} text */
const callsFor = (name, text) => Object.values(FIELDS[name]).flatMap((make) => [make(text)].flat()).filter((input) => !tools.checkInput(name, input));

/** A session whose tools only write down what they are called with, on a font that has a glyph of the text's name. @param {string} text */
function listener(text) {
  const font = createSampleFont();
  if (text) font.glyphs[text] = { ...structuredClone(font.glyphs.o), name: text };
  const s = createSession({ font, glyph: 'n' });
  /** @type {any[]} */
  const got = [];
  const hear = (/** @type {string} */ name) => (/** @type {any[]} */ ...args) => { got.push([name, ...args]); return {}; };
  for (const name of Object.keys(s.tools)) /** @type {any} */ (s.tools)[name] = hear(name);
  /** @type {any} */ (s).files = { sample: hear('sample'), compare: (/** @type {any} */ i) => hear('sample')({ action: 'compare', ...i }) };
  return { s, got };
}

/** A call's arguments without what says nothing: no value, false, an empty list or object, who asks, and the glyph and master in view. @param {any} v @returns {any} */
function said(v) {
  if (Array.isArray(v)) return v.map((x) => said(x) ?? null);
  if (v === false || v == null) return undefined;
  if (typeof v !== 'object') return v;
  const o = Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, x]) => [k, said(x)]).filter(([k, x]) => x !== undefined && !(k === 'by' && x === 'person') && !(Array.isArray(x) && !x.length)));
  return Object.keys(o).length ? o : undefined;
}

/** What a tool heard, spelled one way for the call and for its line. @param {any[]} call */
function heard([name, ...args]) {
  if (name === 'edit') args[1] = { ...args[1], glyph: undefined, master: undefined, why: args[1]?.why || undefined };
  if (name === 'project' && args[0].action === 'export') args = [{ ...args[0], propose: undefined }];
  if (name === 'draw' && typeof args[1]?.skeleton === 'string') args[1] = { ...args[1], skeleton: JSON.parse(args[1].skeleton) };
  // metrics and spacing take their glyphs as a list or as names joined with commas.
  const names = (/** @type {any} */ v) => (typeof v === 'string' ? v.split(',').map((x) => x.trim()) : v);
  if (name === 'metrics') args[0] = names(args[0]);
  if (name === 'spacing') args[0] = { ...args[0], glyphs: names(args[0].glyphs) };
  if (name === 'derive') args[0] = { ...args[0], angle: Number(args[0].angle) || undefined, swaps: args[0].swaps?.map((/** @type {string} */ p) => p.replace(/\s*=\s*/g, '=')) };
  if (name === 'skill') args[0] ||= undefined;
  if (name === 'inspect' || name === 'measure') args = args.map((a) => a ?? '@selection');
  if (name === 'sample') {
    const { action, sample, name: called = sample, text, group, at, occurrence = at, build, digest = build, from } = args[0];
    // trace is a scene command, where no text and an empty one are the same; the others pass what they were given.
    args = [action === 'save' ? { action, name: called ?? '', text: text ?? '', group, occurrence, digest: from?.digest ?? digest } : action === 'trace' ? { action, text: text || undefined } : { action, name: called || undefined, text: called ? undefined : text, occurrence, digest }];
  }
  if (name === 'anatomy' || name === 'spacing' || name === 'writeSkill' || name === 'project' || name === 'skill') {
    args = args.map((a) => (a && typeof a === 'object' ? { ...a, why: a.why || undefined, query: a.query || undefined, name: a.name || undefined, project: a.project || undefined, chars: a.chars || undefined, master: a.master || undefined, only: a.only || undefined } : a));
  }
  const all = args.map((a) => said(a) ?? null);
  while (all.length && all.at(-1) === null) all.pop();
  return JSON.stringify([name, ...all]);
}

for (const name of Object.keys(FIELDS)) {
  test(`the line of a ${name} call is one command with the values of the call, whatever its texts hold`, async () => {
    const wrong = [];
    // A field whose every call is refused would pass without a line of it being read.
    const ran = Object.fromEntries(Object.keys(FIELDS[name]).map((k) => [k, 0]));
    for (const text of TEXTS) {
      for (const [field, input] of Object.entries(FIELDS[name]).flatMap(([k, make]) => [make(text)].flat().map((i) => [k, i])).filter(([, i]) => !tools.checkInput(name, i))) {
        const live = listener(text), read = listener(text);
        const r = await tools.dispatch(live.s, name, input);
        // A call that has no line is refused before anything runs.
        if (r.isError) { if (live.got.length || r.cli) wrong.push(`${JSON.stringify(input)} ran, then failed: ${r.content}`); continue; }
        ran[field]++;
        const line = name === 'lookupReference' ? tools.cliLine(name, input) : r.cli;
        const error = await runCommand(read.s, line).then(() => null, (e) => e.message);
        const [want, got] = [live.got.map(heard).join(), read.got.map(heard).join()];
        if (error || want !== got) wrong.push(`${line}\n    called: ${want}\n    read:   ${error ?? got}`);
      }
    }
    assert.deepEqual(Object.keys(ran).filter((k) => ran[k] < 20), [], `${name}: fields that too few calls put a text in`);
    assert.equal(wrong.length, 0, `${wrong.length} lines read as something else:\n  ${wrong.slice(0, 12).join('\n  ')}`);
  });
}

/** A session with a proposal held open and a treatment placed, as each caller finds it. */
async function scene() {
  const x = setup();
  await x.run('edit setWidth width=640 --glyph o --propose -- Held');
  await x.run('apply inkTrap n / all >> corner[concave][sharp] --depth 0.4stem');
  assert.deepEqual([...x.session.state.proposals.keys()], ['$p1'], 'the held proposal is $p1');
  await x.run('find n / all >> corner --as $x');
  await x.files.save();
  x.session.state.script.length = 0;
  return x;
}

/** What a replay must leave as it was live. @param {Awaited<ReturnType<typeof scene>>} x */
const state = (x) => ({ proposals: [...x.session.state.proposals.keys()], exports: [...x.session.state.exports.keys()], files: x.downloads.length, undo: x.session.state.undoStack.map((e) => e.label), glyph: x.session.state.glyph, family: x.session.font.familyName, font: glyphsJSON(x.session.font) });

for (const by of ['agent', 'mcp', 'web']) {
  test(`a script of hostile calls by the ${by} caller, replayed as the shell, accepts nothing, writes no file and leaves the font as it was live`, async () => {
    const wrong = [];
    for (const name of Object.keys(FIELDS)) {
      // The two callers that only propose take the texts that name a command; the agent takes them all.
      for (const text of by === 'agent' ? TEXTS : TEXTS.filter((t) => /accept|export|glyph/.test(t))) {
        // An open, a copy or a new family is another font, and a saved file starts anew there.
        const calls = callsFor(name, text).filter((c) => name !== 'project' || !['open', 'copy', 'new'].includes(c.action));
        if (!calls.length) continue;
        const live = await scene(), again = await scene();
        for (const input of calls) await tools.dispatch(live.session, name, input, { by });
        assert.equal(live.downloads.length, 0);
        const script = live.session.scriptText();
        const { failures } = await replayScript(script, { registry, run: (line) => again.session.asCaller('shell', () => runCommand(again.session, line, { record: false }), { untilSettled: true }) });
        const [was, is] = [state(live), state(again)];
        const moved = Object.keys(was).filter((k) => JSON.stringify(/** @type {any} */ (was)[k]) !== JSON.stringify(/** @type {any} */ (is)[k]));
        if (moved.length || failures.length) wrong.push(`${name} ${JSON.stringify(text)}: ${moved.map((k) => (k === 'font' ? 'another font' : `${k} ${JSON.stringify(/** @type {any} */ (was)[k])} became ${JSON.stringify(/** @type {any} */ (is)[k])}`)).join('; ')} ${failures.join('; ')}\n    ${script.split('\n').join('\n    ')}`);
      }
    }
    assert.equal(wrong.length, 0, `${wrong.length} scripts replay as something else (${[...new Set(wrong.map((w) => w.split(' ')[0]))].join(', ')}):\n  ${wrong.slice(0, 8).join('\n  ')}`);
  });
}

test('an ordinary call is written as it always was', () => {
  for (const [name, input, line] of /** @type {[string, any, string][]} */ ([
    ['metrics', { glyphs: ['o', 'n'], master: 'Bold' }, 'metrics o,n --master Bold'], ['uses', { glyph: 'o' }, 'uses o'],
    ['find', { selector: 'all / all >> corner[concave][turnAngle>=80]', name: '$traps' }, 'find all / all >> corner[concave][turnAngle>=80] --as $traps'],
    ['find', { selector: 'glyphs(category="Letter") / all >> corner' }, 'find glyphs(category="Letter") / all >> corner'],
    ['inspect', { target: '$c1', full: true }, 'inspect $c1 --full'], ['inspect', {}, 'inspect @selection'], ['measure', { measure: 'tension', target: '$c1' }, 'measure tension $c1'],
    ['edit', { steps: [EDIT], why: "It's the n; wider" }, `edit [{"op":"addAnchor","args":{"name":"a","x":1,"y":2}}] -- It's the n; wider`],
    ['edit', { steps: [{ op: 'addAnchor', args: { name: 'a ; b' } }], why: 'x' }, 'edit [{"op":"addAnchor","args":{"name":"a ; b"}}] -- x'],
    ['draw', { glyph: 'K', why: 'Draw K' }, 'draw K -- Draw K'], ['apply', { treatment: 'inkTrap', target: 'n / all >> corner[sharp]', params: { depth: 20, shape: 'round' }, mode: 'bake' }, 'apply inkTrap n / all >> corner[sharp] --depth 20 --shape round --bake'],
    ['apply', { treatment: 'ink-bleed well', ids: ['n4', 'nx4x7'] }, 'apply "ink-bleed well" --ids n4,nx4x7'], ['check', { glyphs: 'n o' }, 'check n o'], ['check', { proposal: '$p1' }, 'check $p1'],
    ['commit', { proposal: '$p1', glyphs: ['n', 'o'] }, 'commit $p1 --glyphs n,o'], ['commit', { reject: true }, 'reject'], ['describe', { name: 'ink trap' }, 'help ink trap'], ['describe', { name: 'lookupReference' }, 'help lookupReference'],
    ['skill', { query: 'ink traps' }, 'skills ink traps'], ['tune', { targets: ['t1', 't2'], set: { depth: 40 }, clear: ['aperture'], why: 'Deeper' }, 'tune t1,t2 --depth 40 --clear aperture -- Deeper'],
    ['recipes', { recipes: ['U+dieresiscomb=Udieresis'], build: true, why: 'Accents' }, 'recipes U+dieresiscomb=Udieresis --build -- Accents'], ['kerning', { glyphs: ['T', 'odieresis'] }, 'kerning T odieresis'],
    ['spacing', { action: 'refresh', glyphs: ['O', 'W'], why: 'Refresh' }, 'spacing refresh O,W -- Refresh'], ['view', { select: ['n2', 'n4'] }, 'view --select n2,n4'], ['project', { action: 'checkpoint', name: 'before', why: 'Mark' }, 'checkpoint before -- Mark'],
  ])) assert.equal(tools.cliLine(name, input), line);
});

test('a line typed or saved before reads as it did', async () => {
  const wrong = [];
  for (const [line, want] of /** @type {[string, any[]][]} */ ([
    ['metrics o,n', ['metrics', ['o', 'n']]], ['metrics o, n', ['metrics', ['o', 'n']]], ['metrics n one,o', ['metrics', ['n one', 'o']]], ['metrics all --master Bold', ['metrics', ['all'], { master: 'Bold' }]], ['kerning T odieresis', ['kerning', ['T', 'odieresis']]],
    ['spacing O,W', ['spacing', { action: 'status', glyphs: ['O', 'W'] }]], ['spacing refresh O W -- why', ['spacing', { action: 'refresh', glyphs: ['O', 'W'], why: 'why' }]], ['check n o', ['check', 'n o']], ['help ink trap', ['describe', 'ink trap']],
    ['reject $p1', ['commit', '$p1', { reject: true }]], ['commit p1', ['commit']], ['accept --glyphs "n,o"', ['commit', null, { glyphs: ['n', 'o'], byPerson: true }]], ["apply inkTrap --ids 'n4,n7' depth=20", ['apply', 'inkTrap', ['n4', 'n7'], { depth: 20 }]],
    ['tune "t1,t2" --clear "a,b"', ['tune', ['t1', 't2'], { clear: ['a', 'b'] }]], ['view --select "n2,n4"', ['view', { select: ['n2', 'n4'] }]], ['derive set Light --angle 9 --swap "n=v,o=a"', ['derive', { action: 'set', target: 'Light', angle: 9, swaps: ['n=v', 'o=a'] }]],
    ['edit setWidth width=9 -- "Wider" n', ['edit', [{ op: 'setWidth', args: { width: 9 } }], { why: '"Wider" n' }]], ['apply inkTrap $c1 --depth "20"', ['apply', 'inkTrap', '$c1', { depth: 20 }]], ['skills ink traps', ['skill', undefined, { query: 'ink traps' }]],
  ])) {
    const { s, got } = listener('');
    await runCommand(s, line);
    if (got.map(heard).join() !== heard(want)) wrong.push(`${line}: ${got.map(heard).join()}`);
  }
  assert.deepEqual(wrong, []);
});

test('a call whose line would run as more than one command is refused before it runs, and writes no line', async () => {
  const { runsAsOne } = /** @type {any} */ (pipeline);
  for (const line of ['inspect n1 ; accept $p1', 'find n / all >> corner | inspect', 'inspect n1\naccept $p1', '# status', 'inspect $a & $b', 'edit [{"op":"x","args":{"note":"}}] ; accept $p1"}}]']) assert.equal(runsAsOne(line), false, line);
  for (const line of ['inspect "n1 ; accept $p1"', 'edit [] -- a ; accept $p1', 'inspect "$a & $b"', 'help n ; o']) assert.equal(runsAsOne(line), true, line);
  const { session } = await scene();
  assert.deepEqual(['inspect n1 ; accept $p1', 'inspect n1'].map((l) => /** @type {any} */ (session).runsAsOne(l)), [false, true], 'the session answers what the command line does');
  /** @type {any} */ (session).runsAsOne = () => false;
  const font = session.font, at = session.scriptText();
  const input = { steps: [{ op: 'setWidth', args: { width: 700 } }], why: 'Wider' };
  const r = await tools.dispatch(session, 'edit', input);
  assert.deepEqual([r.isError, r.cli], [true, null]);
  assert.match(String(r.content), /nothing was run/);
  assert.throws(() => tools.act(session, 'edit', input), /nothing was run/);
  assert.equal(session.font, font);
  assert.equal(session.scriptText(), at);
});

test('find refuses what is no name for a set and inspect what is no target, and each still takes what it could read', async () => {
  const { session: s, run } = setup();
  for (const name of ['$x ; export otf', 'a b', '"x"', '$', '$x\naccept', '$_x']) {
    await assert.rejects(s.tools.find('n / all >> corner', { name }), /find: .*(is no name for a set|starts with \$_).*such as \$/s, name);
    assert.equal(s.state.sets.has(name), false);
  }
  for (const name of ['$traps', '$my-traps', 'traps', '$étroit', '$2']) assert.equal((await s.tools.find('n / all >> corner', { name })).handle, name);
  for (const target of ['n/Light/p1/n1 ; accept $p1', 'n2 | cuts', 'n2\naccept $p1', '$traps --as $x']) assert.throws(() => s.tools.inspect(target), /inspect: .* is no target\. Give one id/, target);
  for (const target of ['n2', 'n/Light/p1/n2', '$traps', '@selection', 'n99', 'n2 n4', 'n / all >> node']) assert.doesNotThrow(() => s.tools.inspect(target), target);
  // An id and a glyph from another editor may hold spaces, and even a separator.
  const font = createSampleFont();
  for (const layer of Object.values(font.glyphs.n.layers)) /** @type {any} */ (layer).paths[0].points[1].id = 'left ; foot';
  font.glyphs['n ; glyph o'] = { ...structuredClone(font.glyphs.n), name: 'n ; glyph o' };
  const b = createSession({ font, glyph: 'n' });
  assert.equal(b.tools.inspect('left ; foot').count, 1);
  assert.equal((await runCommand(b, 'inspect "left ; foot"')).count, 1);
  // check takes a whole name that holds a space, as metrics, uses and kerning do when it is quoted.
  assert.equal((await runCommand(b, 'check "n ; glyph o"')).glyphs, 1);
  assert.deepEqual(Object.keys((await runCommand(b, 'metrics "n ; glyph o" o')).glyphs), ['n ; glyph o', 'o']);
  assert.ok(await runCommand(b, 'uses "n ; glyph o"'));
  await runCommand(b, 'kerning "n ; glyph o" o');
  assert.equal((await run('check n o')).glyphs, 2);
});

test('the lines the script writes itself, for the selection, the ids of new glyphs and a drag, are one line and one command each', async () => {
  const font = createSampleFont(), id = 'a,b ; accept $p1';
  for (const layer of Object.values(font.glyphs.n.layers)) /** @type {any} */ (layer).paths[0].points[1].id = id;
  const s = createSession({ font: structuredClone(font), glyph: 'n' });
  s.canvas.setSelection([id, 'n4']);
  await tools.dispatch(s, 'edit', { steps: [{ op: 'restoreGlyphs', args: { glyphs: { 'x\nexport otf': { name: 'x\nexport otf', unicodes: [], layers: font.glyphs.o.layers } } } }], why: 'Back' });
  s.canvas.commitSteps([{ op: 'addAnchor', args: { name: '}}] ; accept $p1', x: 10, y: 10 } }], 'Anchor');
  const again = createSession({ font: structuredClone(font), glyph: 'n' });
  const { failures } = await replayScript(s.scriptText(), { registry, run: (line) => { assert.ok(/** @type {any} */ (pipeline).runsAsOne(line) || line.startsWith('#') || !line, line); return runCommand(again, line, { record: false }); } });
  assert.deepEqual(failures, []);
  assert.deepEqual([...again.state.selection], [...s.state.selection]);
  assert.deepEqual(Object.keys(again.font.glyphs), Object.keys(s.font.glyphs));
  assert.equal(glyphsJSON(again.font), glyphsJSON(s.font));
});

test('the line that restores a derived style reads back, whatever its glyphs are called', async () => {
  const font = createSampleFont(), odd = 'a,b ; accept $p1';
  font.glyphs[odd] = { ...structuredClone(font.glyphs.o), name: odd };
  const { session, run } = setup({ font });
  const swaps = () => session.tools.derive({ action: 'list' }).uprights[0].recipe.swaps;
  await tools.dispatch(session, 'derive', { action: 'set', target: 'Light', angle: 9, swaps: [`n=${odd}`] });
  assert.deepEqual(swaps(), [['n', odd]]);
  const { restore } = await run('derive set Light --angle 9 --swap none');
  await run(restore);
  assert.deepEqual(swaps(), [['n', odd]], restore);
});

test('a family whose name is a flag in quotes is a new family of that name, with its line in the script', async () => {
  const { session, run } = setup();
  await run('new "--discard"');
  assert.equal(session.font.familyName, '--discard');
  assert.match(session.scriptText(), /^new "--discard"$/m);
});

test('picture, the tool only an MCP host has, writes no line', async () => {
  const { session } = await scene();
  const was = useSurface('mcp');
  try {
    const server = createMcpServer({ session, tools, extraTools: [createPictureTool()] });
    const _meta = { 'io.modelcontextprotocol/protocolVersion': MODERN_VERSIONS[0], 'io.modelcontextprotocol/clientCapabilities': {} };
    for (const glyph of ['n', 'n ; accept $p1']) {
      const { result } = /** @type {any} */ (await server.handle({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { _meta, name: 'picture', arguments: { glyph, size: 64 } } }));
      assert.equal(result.isError, glyph !== 'n');
    }
  } finally { useSurface(was); }
  assert.equal(session.scriptText(), '');
});
