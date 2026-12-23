// The counts of the command tool that a merge is held to (evals/commandCalls.mjs, #875).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { COVERED, countCalls, namedTool, overBar, report } from '../evals/commandCalls.mjs';
import { COMMAND_SPECS, commandSpec } from '../src/agent/commandSpecs.js';
import { createModelTools } from '../src/tools/modelTools.js';
import { registry } from '../src/kernel/index.js';

const tools = createModelTools(registry);

/** Calls that together fill every field of a tool. @type {Record<string, any[]>} */
const CALLS = {
  context: [{}], metrics: [{}, { glyphs: ['n', 'o wide'], master: 'Bold' }], uses: [{ glyph: 'n', master: 'Bold' }], find: [{ selector: 'n / all >> corner', name: '$traps' }],
  inspect: [{ target: '$traps', full: true }], measure: [{ measure: 'stem', target: '$traps' }], anatomy: [{ glyph: 'n', horizontal: true, taper: 2, flatTol: 1, tag: true, why: 'Ends' }],
  edit: [{ steps: [{ op: 'setWidth', args: { width: 700 }, glyph: 'n', master: 'Bold', scope: 'all' }], why: 'Wide -- wider', propose: true }, { steps: [{ op: 'setWidth', args: { width: 700 } }, { op: 'setWidth', args: { width: 710 } }], why: 'x' }],
  draw: [{ glyph: 'K', replace: true, propose: true, why: 'K' }, { glyph: 'l', skeleton: { case: 'lower' }, why: 'l' }],
  apply: [{ treatment: 'inkTrap', target: 'n / all >> corner', params: { depth: 20 }, mode: 'bake', why: 'x', propose: true }, { treatment: 'inkTrap', ids: ['n4'] }],
  check: [{}, { glyphs: 'n o' }, { proposal: '$p1' }], commit: [{ proposal: '$p1', glyphs: ['n'] }, { proposal: '$p1', exceptGlyphs: ['n'] }, { proposal: '$p1', reject: true }],
  history: [{ action: 'undo' }, { action: 'redo' }, { action: 'list' }], describe: [{}, { name: 'inkTrap' }],
  project: [{ action: 'save' }, { action: 'copy', name: 'New one' }, { action: 'list' }, { action: 'open', project: 'Old' }, { action: 'new', name: 'N', master: 'Thin', unitsPerEm: 2000, chars: 'AB' }, { action: 'storage' }, { action: 'export', format: 'otf', only: 'Bold', keepOverlaps: true, omitSkipped: true }, { action: 'checkpoint', name: 'a', why: 'b' }, { action: 'checkpoints' }, { action: 'restore', name: 'a' }],
  skill: [{}, { name: 'ink-traps' }, { query: 'traps' }], writeSkill: [{ action: 'draft', name: 'x' }, { action: 'create', text: 'x', why: 'y' }], ask: [{ question: 'Which?', choices: ['a', 'b'] }],
  cuts: [{ glyph: 'n', master: 'Bold', at: { x: 1, y: 2 }, r: 5 }], tune: [{ targets: ['t1'], glyph: 'n', set: { depth: 20 }, clear: ['width'], preview: true, why: 'x' }],
  interpolate: [{ glyph: 'n', at: ['wght=550'], design: true, outline: true }], recipes: [{ recipes: ['n+acutecomb=nacute'], build: true, replace: true, propose: true, why: 'x' }],
  sample: [{ action: 'list' }, { action: 'save', name: 'S', text: 'EVE', size: 40, group: 'g', at: '0', build: 'sha256:1' }, { action: 'recall', name: 'S', at: '1' }, { action: 'next' }, { action: 'prev' }, { action: 'cancel' }, { action: 'compare', text: 'EVE', at: '0', build: 'sha256:1' }, { action: 'trace', text: 'EVE' }],
  kerning: [{ glyphs: ['n', 'o'], master: 'Bold' }], spacing: [{ glyphs: ['n'], master: 'Bold' }, { action: 'refresh', why: 'x' }], landmarks: [{ glyph: 'n', reference: 'Bold' }],
  derive: [{ action: 'list' }, { action: 'set', target: 'Light', angle: 9, styleName: 'It', swaps: ['a=b'], overlap: 'keep', enabled: false }, { action: 'set', target: 'Light', enabled: true }, { action: 'clear', target: 'Light' }, { action: 'preview', target: 'Light', angle: 9, glyph: 'n' }],
  reference: [{ action: 'compare' }], words: [{}, { all: true }], ticket: [{ kind: 'bug', title: 't', fields: { a: 'b' } }],
  view: [{ scene: 'proof', split: 'grid', focus: 'main', line: 'nn', at: 1, proofText: 'nn', glyph: 'n', master: 'Bold', select: ['n1'], allMasters: true, gap: 0, kerning: true, calt: true, zones: true, inspect: true, compare: 'auto', cutMode: 'x', cut: 'x', pane: 'x', tab: 'x', tool: 'x', zoom: 'fit', offer: 'x', why: 'x' }],
};

test('every line that a tool writes for its own call counts as one the tool would do', () => {
  assert.deepEqual([...Object.keys(CALLS), 'lookupReference', 'command'].sort(), tools.names().sort(), 'each tool has its calls');
  for (const [name, inputs] of Object.entries(CALLS)) for (const input of inputs) {
    const line = /** @type {string} */ (tools.cliLine(name, input));
    assert.ok(namedTool(line), `${name}: ${line}`);
  }
  assert.equal(namedTool('# lookupReference'), 'lookupReference');
});

test('every command says which tool does the same, and a tool it names is there', () => {
  assert.deepEqual(Object.keys(COVERED).sort(), Object.keys(COMMAND_SPECS).sort(), 'add each new command to COVERED');
  for (const [cmd, to] of Object.entries(COVERED)) if (to) {
    assert.ok(tools.names().includes(to.tool), cmd);
    // project runs another command, whose options it takes; freeText commands declare no options that could be compared.
    const { flags = {}, freeText } = commandSpec(cmd);
    if (cmd !== 'project' && !freeText) assert.deepEqual((to.flags ?? []).filter((f) => !Object.hasOwn(flags, f)), [], `${cmd} has these options`);
  }
});

test('a line that no tool has a field for does not count, and one in another spelling does', () => {
  for (const line of ['check n --strict', 'interpolate --text "nn oo" wght=500', 'interpolate n wght=500 --no-kern', 'sample save S EVE --rtl', 'sample save S EVE --lang tr', 'sample delete S', 'derive set Light --angle 9 --ps X-It',
    "apply inkTrap 'n / all >> corner' --depth 20 --plan", 'apply --plan inkTrap --depth 20', 'edit setWidth width=700 --plan', 'recipes n+a=b --plan', 'find n / all >> corner | apply inkTrap -- Traps', 'system set stem=90 -- Stem', 'system show', 'scene show metrics off', 'scene features liga off',
    'undo --turn', 'undo --turn 3', 'storage free', 'select n / all >> corner', 'export otf --autohint', 'export otf --masters', 'delete Spare --permanently', 'answer $q1 1', 'edit setSystem letters={} -- w', 'propose [{"op":"setSkeleton","args":{"glyph":"n","skeleton":null}}] -- w', '$a + $b', 'nonsense', '', null]) assert.equal(namedTool(line), null, String(line));
  for (const [line, tool] of /** @type {[string, string][]} */ ([['> stemma metrics n', 'metrics'], ['/CHECK n', 'check'], ['command check n', 'check'], ['project export otf', 'project'], ['redo', 'history'], ['edit setWidth width=700 --all-masters -- w', 'edit'], ['propose setWidth width=700 --all-masters -- w', 'edit'], ['propose setWidth width=700 -- w', 'edit'], ['scene proof HOH', 'view'], ['select --ids n4', 'view'],
    ['metrics "o --strict | undo" --master Bold', 'metrics'], ['edit setWidth width=700 -- keep the --plan | not a pipe'.replace(' | not a pipe', ''), 'edit'], ['check "a | b"', 'check']])) assert.equal(namedTool(line), tool, line);
});

test('the counts leave out what the plan leaves out', () => {
  const c = (/** @type {string} */ line, error = false) => ({ tool: 'command', line, ...(error ? { error: true } : {}) }), other = (error = false) => ({ tool: 'edit', line: 'edit setWidth width=1 -- x', ...(error ? { error: true } : {}) });
  const n = countCalls([
    { id: 'old-1', category: 'edit', tools: [other(), other(true), c('check n'), c('system show'), c('check n --strict', true)] },
    { id: 'old-2', category: 'edit', skipped: true },
    { id: 'command-delete-project', category: 'command', tools: [c('delete Spare --permanently', true), c('projects')] },
    { id: 'command-delete-project', category: 'command', tools: [other()] },
    { id: 'command-hide-metrics', category: 'command', tools: [c('scene show metrics off'), c('nope', true)] },
  ]);
  assert.deepEqual({ ...n, lines: n.lines.length }, {
    calls: 10, failed: 3, command: 7, commandFailed: 2, expected: 1, older: 5, olderCommand: 3, named: 1, lines: 7,
    cases: { 'command-delete-project': { runs: 2, used: 1, calls: 2 }, 'command-hide-metrics': { runs: 1, used: 1, calls: 2 } },
  });
  assert.match(report(n), /where a named tool would do: 1 of 5 \(20\.0%, OVER 5%\)/);
  assert.match(report(n), /old-1: check n   \[check does this\]/);
});

test('in the two cases that expect a refusal, only the refused line is excused', () => {
  const n = (/** @type {string} */ id, /** @type {string | null} */ line) => countCalls([{ id, category: 'command', tools: [{ tool: 'command', line, error: true }] }]).expected;
  for (const line of ['delete Spare', 'delete "Spare" --permanently']) assert.equal(n('command-delete-project', line), 1, line);
  for (const line of ['delete Spar', 'delet Spare', 'project delete Spare', 'delete Spare -- Gone', 'new Zed', null]) assert.equal(n('command-delete-project', line), 0, String(line));
  for (const line of ['new Zed', "new 'Zed' --master Regular --upm 1000", 'new Zed --discard']) assert.equal(n('command-new-family', line), 1, line);
  for (const line of ['new Zed -- Start', 'new Zed --mastr Regular', 'open Zed']) assert.equal(n('command-new-family', line), 0, line);
  assert.equal(n('command-hide-metrics', 'new Zed'), 0);
});

test('the counter gives a verdict without calls, exits with 1 over a bar, and refuses runs of two tool lists', (t) => {
  assert.equal(overBar(countCalls([])), false);
  assert.match(report(countCalls([])), /that failed: 0 of 0 \(within 3%\)[^]*would do: 0 of 0 \(within 5%\)/);
  const dir = mkdtempSync(join(tmpdir(), 'command-calls-'));
  t.after(() => rmSync(dir, { recursive: true }));
  const file = (/** @type {string} */ name, /** @type {string} */ hash, error = false) => { const p = join(dir, name); writeFileSync(p, JSON.stringify({ tools: hash, repeats: [{ records: [{ id: 'old', category: 'edit', tools: [{ tool: 'edit', line: 'edit x', ...(error ? { error } : {}) }] }] }] })); return p; };
  const run = (/** @type {string[]} */ ...files) => spawnSync(process.execPath, ['evals/commandCalls.mjs', ...files], { encoding: 'utf8' });
  const good = file('a.json', 'one'), bad = file('b.json', 'one', true), base = file('c.json', 'two');
  assert.equal(run(good).status, 0);
  const over = run(good, bad);
  assert.deepEqual([over.status, /1 of 2 \(50\.0%, OVER 3%\)/.test(over.stdout)], [1, true]);
  const mixed = run(good, base);
  assert.equal(mixed.status, 1);
  assert.match(mixed.stderr, /different tools; give those of one: .*a\.json \(one\), .*c\.json \(two\)/);
});
