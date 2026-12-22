// Read-only phrase parity (#824). Run --dev while building. Full scoring requires a clean commit.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { writeCollectionApproval } from '../../src/agent/collectionApprovals.js';
import { NUMERAL_GRAMMAR } from '../../src/agent/numeralPhrase.js';
import { createSession } from '../../src/agent/session.js';
import { createSampleFont } from '../../src/data/sampleFont.js';
import { buildCollection, checkReferenceAnswer } from '../../src/reference/index.js';
import { createMemoryFS } from '../../src/store/fs.js';
import { createProjectStore } from '../../src/store/store.js';
import { createModelTools } from '../../src/tools/modelTools.js';
import { vocab } from '../../src/vocab/index.js';
import { snapshot } from '../../test/fixtures/hostCollection.js';
import { browserLookups } from './lookup-browser.mjs';
import { lookupBatch, marker } from './lookup-process.mjs';
import { audit, loadSuite } from './phrase-benchmark.mjs';
import { withWorker } from './phrase-host.mjs';
import { bytes, pages } from './phrase-proof.mjs';
import { digest, fixtureContext } from './phrases-v1/fixture.mjs';

const git = (...args) => execFileSync('git', args, { cwd: new URL('../../', import.meta.url), encoding: 'utf8' }).trim();
const dev = process.argv.includes('--dev');
assert.deepEqual(process.argv.slice(2), dev ? ['--dev'] : []);
if (!dev) assert.equal(git('status', '--porcelain'), '', 'Commit the integrated candidate before scoring.');
const revision = git('rev-parse', 'HEAD');
const manifest = await readFile(new URL('phrases-v1/pins.json', import.meta.url));
const seal = digest(manifest);
assert.equal(seal, 'sha256:1c47202fad45345ece584690b8af7258cd3c29e0dc0e0bda89a7d9b9a1ab12e2');
const suite = await loadSuite();
const pins = dev ? JSON.parse(manifest) : await audit(suite);
const cases = suite.split.filter(row => !dev || row.split === 'dev');
const context = fixtureContext();
const pilot = await buildCollection({ id: 'phrase-suite', version: '1', observations: suite.observations }, context);
assert.equal(pilot.pin.digest, pins.collection);
const approval = writeCollectionApproval(pilot.pin, context);
const report = { revision, devOnly: dev, seal, collection: pilot.pin.digest, splits: {}, doors: {} };

// Only the original phrase goes into a request. No case ids, keys or split labels cross a door.
const interpret = phrase => ({ action: 'interpret', phrase });
const inputs = cases.map(({ id }) => interpret(suite.phrases.find(p => p.id === id).phrase));
const quoted = interpret('Find 2 with "' + marker + ' | edit ; undo" é 🌿');
const boundary = interpret('Find 2 with ' + 'é'.repeat(250));
assert.equal(Buffer.byteLength(boundary.phrase), 512);
inputs.push(quoted, boundary);

const session = createSession({ font: createSampleFont(), glyph: 'n' });
session.numerals.connect(createProjectStore(createMemoryFS()), () => context);
await session.numerals.install(pilot);
const state = () => JSON.stringify([session.font, [...session.state.selection], session.state.undoStack,
  session.state.redoStack, session.words.toJSON()]);
const before = state(), tools = createModelTools(session.registry);
const unwrap = ({ isError, content, cli }) => {
  assert.equal(isError, false, content);
  assert.equal(cli, '# lookupReference');
  return JSON.parse(content);
};

// Check the complete series in the session and chat. Other doors get the same first page and
// continuation signal. Static scripts cannot know a new session's random continuation tokens.
async function run(door) {
  const chat = door === 'chat', streams = [];
  for (const input of inputs) {
    const stream = [];
    let args = input;
    do {
      const reply = chat ? await tools.dispatch(session, 'lookupReference', args) : await session.tools.lookupReference(args);
      const answer = chat ? unwrap(reply) : reply;
      assert.equal(state(), before);
      assert.ok(!JSON.stringify(reply).includes(marker));
      measure(door, answer, reply);
      assert.ok(stream.length <= suite.observations.length);
      stream.push(answer);
      args = answer.cursor ? { ...input, cursor: answer.cursor } : null;
    } while (args);
    streams.push(stream);
  }
  return streams;
}

const baseline = await run('session');
const expected = baseline.map(stream => stream[0]);
assert.equal(expected.at(-2).request.intent, 'unsupported');
assert.equal(expected.at(-1).request.intent, 'clarify');

// Reuse #823's exhaustive witness, revision and diagnostic checks in a separate worker.
// Compare flattened groups because a larger snapshot can change the page break.
await withWorker(pins, async open => {
  const host = await open(suite.observations);
  for (const [index, { id, split }] of cases.entries()) {
    const key = suite.keys.find(k => k.id === id);
    const { request, question } = expected[index];
    assert.deepEqual(request, key.request, id);
    const counts = report.splits[split] ??= { cases: 0, groups: 0, pages: 0 };
    const stream = baseline[index];
    counts.cases++;
    counts.pages += stream.length;
    if (['find', 'compare'].includes(request.intent)) {
      const proof = await pages(host, suite.observations, key, request, 'confirmed', 3, () => {});
      const snapshot = stream[0].snapshot;
      const { pin } = pilot;
      assert.deepEqual(snapshot, {
        project: expected.find(a => a.snapshot).snapshot.project, projectRevision: String(session.font.rev ?? 0),
        collection: pin, grammar: NUMERAL_GRAMMAR.replace('/', '-'), vocabulary: pins.vocabulary,
        permissions: String(session.numerals.revision), review: pin.digest, method: pin.digest, index: pin.digest,
      });
      for (const page of stream) {
        assert.ok(page.confirmed.length || stream.length === 1);
        checkReferenceAnswer(page, { request, snapshot, mode: 'confirmed', limit: 3 }, vocab);
        assert.deepEqual(page.missing, proof[0].missing);
        assert.deepEqual(page.unresolved, proof[0].unresolved);
      }
      const groups = stream.flatMap(page => page.confirmed);
      assert.deepEqual(groups, proof.flatMap(page => page.confirmed), id);
      counts.groups += groups.length;
    } else {
      const result = { request };
      if (request.intent === 'clarify') {
        assert.match(question, /^[^?]+\?$/);
        result.question = question;
      }
      if (request.intent === 'define') result.definition = vocab.describe(request.concept);
      assert.deepEqual(stream, [result], id);
    }
  }
});

function durable(answer) {
  if (!answer.snapshot) return answer;
  const { project, projectRevision, ...snapshot } = answer.snapshot;
  assert.ok(project && projectRevision);
  return { ...answer, snapshot, cursor: !!answer.cursor };
}

// JSON body bytes, including escaping and the JSON-RPC envelope but excluding newline delimiters.
function measure(door, answer, wrapper) {
  const stats = report.doors[door] ??= {
    cases: cases.length, controls: inputs.length - cases.length, responses: 0, largestAnswer: 0, largestWrapperOverhead: 0,
  };
  const size = bytes(answer);
  assert.ok(size <= 4096);
  stats.responses++;
  stats.largestAnswer = Math.max(stats.largestAnswer, size);
  stats.largestWrapperOverhead = Math.max(stats.largestWrapperOverhead, bytes(wrapper) - size);
}

function verify(door, answers, wrappers) {
  assert.equal(answers.length, inputs.length);
  const binding = answers.find(a => a.snapshot).snapshot;
  for (const [i, answer] of answers.entries()) {
    if (answer.snapshot) assert.deepEqual(answer.snapshot, binding);
    assert.deepEqual(durable(answer), durable(expected[i]), door + ' case ' + i);
    measure(door, answer, wrappers[i]);
  }
}

const chat = await run('chat');
assert.deepEqual(chat.map(s => s.map(durable)), baseline.map(s => s.map(durable)));
assert.ok(!session.scriptText().includes(marker));
const web = await browserLookups(pilot, approval, inputs, marker);
verify('WebMCP', web.map(unwrap), web);

const base = await mkdtemp(join(tmpdir(), 'stemma-interpret-'));
try {
  const { cli, first, folder, files } = await lookupBatch(base, pilot, approval, inputs, verify);
  const command = input => 'lookupReference ' + JSON.stringify(input);
  const index = first.findIndex(row => row.result.cursor);
  assert.ok(index >= 0);
  const { cursor, snapshot: prior, confirmed } = first[index].result;
  const citation = { action: 'inspect', pin: prior.collection, occurrenceId: confirmed[0].hits[0].occurrenceId };
  const invalid = [command({ ...inputs[index], cursor }), command({ ...citation, snapshot: prior }),
    command({ ...citation, pin: { ...citation.pin, version: 'other' } }),
    command(interpret(boundary.phrase + '?')), command({ ...quoted, characters: ['2'] }),
    command({ ...quoted, action: 'search', characters: ['2'] }), command({ ...quoted, [marker]: true }),
    command(quoted) + ' | edit setWidth width=822', command(quoted).slice(0, -1)];
  for (const [door, replies] of await cli(invalid, 1)) {
    assert.equal(replies.length, invalid.length);
    assert.match(replies[0].error, /stale-reference/);
    assert.match(replies[3].error, /512/);
    assert.ok(replies.every(r => r.line === '# lookupReference' && r.error && !r.result), door);
    report.doors[door].refusals = replies.length;
  }
  assert.deepEqual(await snapshot(folder), files);
} finally {
  await rm(base, { recursive: true, force: true });
}
console.log(JSON.stringify(report, null, 2));
