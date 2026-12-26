// What counts as loosening a limit (scripts/loosened.mjs), and which changes the browser jobs of the Check workflow skip (scripts/ci-scope.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { JUDGES, loosened } from '../scripts/loosened.mjs';
import { changesApp } from '../scripts/ci-scope.mjs';

const read = (/** @type {string} */ path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
/** @param {string} path @param {string | RegExp} from @param {string} to */
const changed = (path, from, to) => { const text = read(path), next = text.replace(from, to); assert.notEqual(next, text, `${path} holds ${from}`); return loosened(path, text, next); };

test('every file that judges is there, and only its code counts: not a comment, a blank line or an import', () => {
  for (const path of Object.keys(JUDGES)) {
    assert.equal(loosened(path, read(path), read(path)), null, path);
    if (/js$/.test(path)) assert.equal(loosened(path, `// held to 6 ms, BUDGET_MS\n\nimport { x } from './x.js';\n${read(path)}`, read(path)), null, path);
  }
  assert.equal(loosened('src/core/model.js', 'const A_MS = 1;', ''), null, 'any other file judges nothing');
});

test('a limit that is raised, dropped or passed over is said, in each file that has one', () => {
  for (const [path, from, to] of /** @type {[string, string | RegExp, string][]} */ ([
    ['test/budget.test.js', 'const BUDGET_MS = 4;', 'const BUDGET_MS = 5;'],
    ['test/budget.test.js', 'assert.ok(ms < budget,', 'assert.ok(true || ms < budget,'],
    ['test/budget.test.js', 'a.length >> 1', 'a.length >> 3'],
    ['test/budget.test.js', /\n *inside\(t, .*/, ''],
    ['test/budget.test.js', /\n(test\('[^']+'), \(/, '\n$1, { skip: true }, ('],
    ['test/splitCanvas.test.js', 'const BUDGET_MS = 4;', 'const BUDGET_MS = 8;'],
    ['test/splitCanvas.test.js', 'assert.ok(ms < BUDGET_MS,', 'assert.ok(ms < 9,'],
    ['test/fontImport.test.js', 'Math.max(25, 75 * perGlyph)', 'Math.max(2500, 75 * perGlyph)'],
    ['test/fontImport.test.js', 'sliceMs: 8', 'sliceMs: 80'],
    ['test/move-speed.test.js', 'median < 4', 'median < 40'],
    ['test/openFont.test.js', '- t < 2000', '- t < 20000'],
    ['test/presence.test.js', 'ms < 1,', 'ms < 10,'],
    ['scripts/perf-smoke.cjs', 'open: 5000', 'open: 9000'],
    ['scripts/browser-smoke.cjs', 'bench.frame > 4', 'bench.frame > 8'],
    ['scripts/smoke-frames.cjs', 'FRAME_GAP = 50', 'FRAME_GAP = 5000'],
    ['scripts/smoke-frames.cjs', 'g > FRAME_GAP', 'g > 9 * FRAME_GAP'],
    ['scripts/timing-smokes.mjs', 'if (code === SLOW)', 'while (code === SLOW)'],
    ['scripts/timing-smokes.mjs', "  ['scripts/perf-smoke.cjs', url],\n", ''],
    ['scripts/test.mjs', ", 'test/**/budget.test.js'", ''],
    ['evals/run.mjs', 'a.tolerance ?? 0.5', 'a.tolerance ?? 5'],
  ])) assert.match(changed(path, from, to) ?? '', /^changes (a|\d+) (lines? that judges? a time|limits?)$/, `${path}: ${from}`);
  assert.equal(changed('test/budget.test.js', /$/, "\ntest('one more', (t) => { inside(t, 'a new frame', 1, HELD_MS); });\n"), null, 'a new frame loosens nothing');
  assert.equal(changed('scripts/timing-smokes.mjs', "  ['scripts/perf-smoke.cjs', url],\n", "$&  ['scripts/new-smoke.cjs', url],\n"), null, 'nor does a new smoke');
});

test('a test that is skipped is said in every file, and in a file that does more only a limit counts', () => {
  const path = 'test/openFont.test.js';
  for (const to of ["test('$1', { skip: true }, ", "test.skip('$1', ", "test('$1', { todo: 'slow' }, "]) assert.equal(changed(path, /\btest\('([^']+)', /, to), 'skips a test', to);
  assert.equal(changed(path, /\btest\('([^']+)', /, "test('$1 again', "), null);
});

test('a test or smoke that holds a time to a limit is one of the files that judge, or is here with its reason', () => {
  // A guard against code that never ends, many times over what it takes, and not a budget; or no time of the app's.
  const NOT = ['test/diagnostics.test.js', 'test/geometry.test.js', 'test/lineNames.test.js', 'test/markdown.test.js', 'test/real-fonts-round2.test.js', 'test/store.test.js', 'test/treatments.test.js', 'test/unseen.test.js', 'test/loosened.test.js', 'test/prGuard.test.js', 'scripts/chat-composer-smoke.cjs'];
  const found = ['test', 'scripts'].flatMap((dir) => readdirSync(new URL(`../${dir}/`, import.meta.url)).map((f) => `${dir}/${f}`)).filter((p) => (/^test\/.*\.test\.js$/.test(p) || /smoke[^/]*\.cjs$/.test(p)) && /performance\.now\(\) *-|_MS\b|\bslow\(/.test(read(p)));
  assert.deepEqual(found.filter((p) => !Object.hasOwn(JUDGES, p) && !NOT.includes(p)), []);
});

test('an eval case that is changed or taken out is said, and a new one is not', () => {
  const path = 'evals/geometric.json', edit = (/** @type {(d: any) => void} */ fn) => { const d = JSON.parse(read(path)); fn(d); return loosened(path, read(path), JSON.stringify(d)); };
  assert.equal(edit((d) => { d.cases[3].request += ' please'; }), 'changes 1 eval case');
  for (const other of ['evals/agent.json', 'evals/agent-hard.json']) { const d = JSON.parse(read(other)); d.cases.pop(); assert.equal(loosened(other, read(other), JSON.stringify(d)), 'changes 1 eval case', other); }
  assert.equal(edit((d) => { d.cases.splice(0, 2); }), 'changes 2 eval cases');
  assert.equal(edit((d) => { d.defaults = { tolerance: 99 }; }), 'changes what every eval case starts from');
  assert.equal(edit((d) => { d.cases.reverse(); d.cases.push({ id: 'new' }); d.description = 'Other words'; d.fields = { more: 'A field said in words' }; }), null);
  const runs = JSON.parse(read('evals/replay-drift.json')), more = { ...runs, drift: [...runs.drift, { run: 'x.json', id: 'y', reason: 'z' }] };
  assert.equal(loosened('evals/replay-drift.json', JSON.stringify(runs), JSON.stringify(more)), 'lets 1 more recorded run drift');
  assert.equal(loosened('evals/replay-drift.json', JSON.stringify(more), JSON.stringify(runs)), null);
});

test('a lint baseline that lets more through is said, and one that shrinks is not', () => {
  const path = 'scripts/lint/baseline.json', at = (/** @type {any} */ v) => JSON.stringify(v), was = at({ types: { a: 2, b: 1 }, deps: {} });
  for (const now of [{ types: { a: 3, b: 1 }, deps: {} }, { types: { a: 1, c: 1 }, deps: {} }]) assert.equal(loosened(path, was, at(now)), 'lets 1 more violation through lint (types)');
  assert.equal(loosened(path, was, at({ types: { a: 2, b: 1 }, deps: { x: 1 }, more: { y: 1 } })), 'lets 2 more violations through lint (deps, more)');
  for (const now of [{ types: { a: 1 }, deps: {} }, {}]) assert.equal(loosened(path, was, at(now)), null);
});

test('a judging file that is gone or cannot be read counts', () => {
  for (const [base, head] of /** @type {[string | null, string | null][]} */ ([['{}', null], [null, '{}'], ['{}', 'no JSON'], ['[]', '{}']])) assert.match(loosened('evals/agent.json', base, head) ?? '', /could not be read/);
});

test('the browser jobs are skipped only where nothing changed that a browser shows', () => {
  const diff = (/** @type {string[]} */ ...parts) => parts.map((p) => `${p}\0`).join('');
  for (const paths of [['docs/design/a.md'], ['AGENTS.md', 'evals/agent.json', 'test/budget.test.js'], ['src/store/INDEX.md', 'src/ops/CONTEXT.md', '.claude/rules/ids.md'], ['test/INDEX.md', 'INDEX.md']]) assert.equal(changesApp(diff(...paths.flatMap((p) => ['M', p]))), false, paths.join());
  for (const path of ['src/ui/a.js', 'src/skills/builtin/a.md', 'gateway/system.md', 'gateway/INDEX.md', 'design-system/README.md', 'design-system/INDEX.md', 'bin/host.mjs', 'package.json', 'index.html', 'test/support/sse.js', 'test/fixtures/a.js', 'scripts/perf-smoke.cjs', '.github/workflows/check.yml', 'new/thing', 'src/skills/builtin/XINDEX.md']) assert.equal(changesApp(diff('M', 'docs/a.md', 'M', path)), true, path);
  // Removed, moved, or nothing that can be read.
  for (const text of [diff('D', 'docs/a.md'), diff('T', 'docs/a.md'), '', diff('M'), diff('R100', 'docs/a.md', 'docs/b.md')]) assert.equal(changesApp(text), true, JSON.stringify(text));
});
