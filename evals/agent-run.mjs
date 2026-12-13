// Score the live chat agent on plain-language requests (evals/agent.json).
//
// Each case is one or two designer turns. The runner sends them through the
// real chat loop and the in-process model gateway, then checks the font and the
// session: geometry, not the agent's tool calls.
//
//   node evals/agent-run.mjs --reference              no key: every case's reference solution passes,
//                                                     and the untouched font fails (no case passes vacuously)
//   node evals/agent-run.mjs --effort medium          live: every case once at effort medium
//   node evals/agent-run.mjs --effort high --repeat 3 --json evals/runs/high.json
//   node evals/agent-run.mjs --filter metrics --max-cases 5     a cheap pilot
//   node evals/agent-run.mjs --cases evals/agent-hard.json      the multi-step set, built to separate effort levels
//
// Live flags: --effort low|medium|high|xhigh|max (gateway-side; default: gateway/config.json),
// --repeat N, --concurrency K (default 4; recording and replay force 1), --filter RE,
// --max-cases N, --max-calls N (stop starting cases once this many model calls ran),
// --record DIR, --replay DIR, --json FILE.
// The key is read only by the gateway (STEMMA_ANTHROPIC_API_KEY or ANTHROPIC_API_KEY) and is never printed.

import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { createSampleFont } from '../src/data/sampleFont.js';
import { createSession } from '../src/agent/session.js';
import { createChat, httpTransport } from '../src/agent/chat.js';
import { masterById } from '../src/core/model.js';
import { assertOne, runCall } from './run.mjs';
import { makeAttachment, sniffType, createImageShelf } from '../src/agent/images.js';
import { createMemoryFS } from '../src/store/fs.js';
import { createProjectStore } from '../src/store/store.js';
import { createFileService } from '../src/store/files.js';
import { PANELS } from '../src/ui/panels/index.js';
import { uiManifest } from '../src/ui/uiManifest.js';

const here = (p) => fileURLToPath(new URL(p, import.meta.url));

// Published per-token prices, in US dollars per million tokens, used only for the cost estimate.
// Source: Claude API model table for claude-opus-5-5 (cached 3 November 2026, read 11 December 2026):
// input $4, output $20, cache reads $0.20; cache writes (5-minute) at 1.25x input.
export const PRICES = { 'claude-opus-5-5': { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 } };

const CASE_KEYS = new Set(['id', 'category', 'glyph', 'master', 'turns', 'followUp', 'shouldAsk', 'changesNothing', 'touches', 'fontTouches', 'selection', 'setup', 'calls', 'expect', 'images', 'view']);

/**
 * A case's image (images: PNG paths relative to evals/), as the chat sends it with the first turn.
 * PNG only, so the size comes from its header without a decoder.
 */
export async function loadCaseImage(path) {
  const bytes = new Uint8Array(readFileSync(here(`./${path}`)));
  if (sniffType(bytes) !== 'image/png') throw new Error(`${path}: eval images are PNG files`);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return makeAttachment({ bytes, width: view.getUint32(16), height: view.getUint32(20), name: path.split('/').pop() });
}
// Ids and selector syntax have no place in a designer's words.
const NOT_PLAIN = /\b[nhsp]\d+\b|>>|\$c\d|\[[a-zA-Z]+[<>=]/;
// Assertions that read state the agent's words or calls can't fake.
const STATE_ONLY = ['anyOf', 'ink', 'point', 'nodeNear', 'same', 'handleCount', 'nodeCount', 'pathCount', 'path', 'measure', 'metrics', 'backgroundImage', 'glyph', 'compatible', 'treatment', 'queued', 'onlyChanged', 'undoDepth', 'openProposals', 'reply', 'skillProposal', 'skill',
  'kerning', 'metricsKey', 'designAxis', 'derived', 'redoDepth', 'fontOnlyChanged', 'anchor', 'component', 'master', 'instance', 'family', 'shape'];

export function loadAgentCases(file = here('./agent.json')) {
  return JSON.parse(readFileSync(file, 'utf8')).cases;
}

/** Problems with the case file's shape: [string]. */
export function checkCases(cases) {
  const problems = [];
  const ids = new Set();
  for (const c of cases) {
    const at = c.id ?? '(no id)';
    if (ids.has(c.id)) problems.push(`${at}: duplicate id`);
    ids.add(c.id);
    for (const k of Object.keys(c)) if (!CASE_KEYS.has(k)) problems.push(`${at}: unknown key ${k}`);
    for (const k of ['id', 'category', 'turns', 'touches', 'calls', 'expect']) if (!(k in c)) problems.push(`${at}: missing ${k}`);
    if (!Array.isArray(c.turns) || !c.turns.length) problems.push(`${at}: turns must be a non-empty list`);
    for (const img of c.images ?? []) {
      try { if (sniffType(new Uint8Array(readFileSync(here(`./${img}`)))) !== 'image/png') problems.push(`${at}: ${img} is not a PNG`); } catch { problems.push(`${at}: no image file ${img}`); }
    }
    for (const t of [...(c.turns ?? []), ...(c.followUp ? [c.followUp] : [])]) if (NOT_PLAIN.test(t)) problems.push(`${at}: "${t}" uses an id or selector syntax`);
    for (const a of c.expect ?? []) if (!STATE_ONLY.some((k) => k in a)) problems.push(`${at}: assertion ${JSON.stringify(a)} reads something other than the font or session`);
    if (!Array.isArray(c.touches)) problems.push(`${at}: touches must be a list`);
  }
  return problems;
}

/** A fresh session for a case: sample font, glyph and master in view, selection, setup lines run. */
async function startCase(c) {
  const session = createSession({ font: createSampleFont(), glyph: c.glyph ?? 'n' });
  // A project store in memory, as the page has, so derive, sample and project run as they do there.
  createFileService({ store: createProjectStore(createMemoryFS()), session, download: () => {} });
  // The case's images are the ones the chat holds, so a step can place only those (addImage).
  const shelf = createImageShelf();
  for (const att of await Promise.all((c.images ?? []).map(loadCaseImage))) shelf.keep(att);
  session.useImages(shelf);
  if (c.master) session.canvas.setMaster(masterById(session.font, c.master).id);
  // The screen the page has (src/app.js): the manifest, the Glyphs pane, the Chat tab and the Select tool, unless the case says otherwise.
  session.canvas.setUi({ manifest: uiManifest(PANELS), pane: 'glyphs', tab: 'chat', tool: 'select', ...(c.view ?? {}) });
  for (const line of c.setup ?? []) await runCall(session, line);
  if (c.selection) session.canvas.setSelection(c.selection);
  // Setup is not the agent's work: its undo steps are dropped and the start state is after it.
  session.state.undoStack = [];
  return { session, startFont: session.font };
}

/** Score a finished case: every expect assertion plus "nothing outside touches changed". */
export function scoreCase(c, { session, startFont, reply = null, skipReply = false }) {
  const failures = [];
  const all = [...c.expect, { onlyChanged: c.touches }, { fontOnlyChanged: c.fontTouches ?? [] }];
  for (const a of all) {
    if (skipReply && 'reply' in a) continue;
    let msg;
    try { msg = assertOne(a, { font: session.font, last: null, error: null, startFont, session, reply }); }
    catch (err) { msg = `assertion threw: ${err.message}`; }
    if (msg) failures.push(msg);
  }
  return failures;
}

/** Offline: each reference solution passes, and the untouched start fails unless the right answer is to change nothing. */
export async function runReference(cases) {
  const results = [];
  for (const c of cases) {
    const ref = await startCase(c);
    let error = null;
    for (const line of c.calls) {
      // "!line" is expected to fail, as describe does on a word the vocabulary doesn't know.
      const mayFail = typeof line === 'string' && line.startsWith('!');
      try { await runCall(ref.session, mayFail ? line.slice(1) : line); } catch (err) { if (!mayFail) { error = err; break; } }
    }
    const failures = error ? [`reference call failed: ${error.message}`] : scoreCase(c, { ...ref, skipReply: true });
    const idle = await startCase(c);
    const idleFailures = scoreCase(c, { ...idle, skipReply: true });
    // Only a case marked changesNothing (a question, a refusal) may pass on the untouched font.
    const changesNothing = c.changesNothing === true;
    const vacuous = !changesNothing && idleFailures.length === 0;
    results.push({ id: c.id, category: c.category, pass: !failures.length && !vacuous, failures: vacuous ? ['passes on the untouched font: the case checks nothing'] : failures });
  }
  return results;
}

// ---------------------------------------------------------------- live

const INFRA = /\b(429|5\d\d|529|overloaded|rate.?limit|gateway_error|terminated|No data from the API|ended before it was complete|fetch failed|ECONNRESET|socket)\b/i;

/** One live run of a case. Returns a record with pass, failures, asked, usage, calls and time. */
async function runLive(c, { url }) {
  const { session, startFont } = await startCase(c);
  const rec = { id: c.id, category: c.category, turnsSent: 0, asked: null, calls: 0, toolErrors: 0, modelCalls: 0, usage: {}, models: [], fallback: false, errors: [], replies: [] };
  let reply = '';
  const chat = createChat({
    session,
    transport: httpTransport(url),
    onEvent(e) {
      if (e.type === 'delta') reply += e.text;
      else if (e.type === 'tool') { rec.calls++; if (e.isError) rec.toolErrors++; }
      else if (e.type === 'usage') {
        rec.modelCalls++;
        if (e.model && !rec.models.includes(e.model)) rec.models.push(e.model);
        for (const [k, v] of Object.entries(e.usage ?? {})) rec.usage[k] = (rec.usage[k] ?? 0) + v;
      } else if (e.type === 'step' && /declined; .* continued/.test(e.label ?? '')) rec.fallback = true;
      else if (e.type === 'error' || e.type === 'refusal') rec.errors.push(e.message);
    },
  });
  const t0 = Date.now();
  // A case's images go with its first turn, as the composer's image chips send them.
  let images = await Promise.all((c.images ?? []).map(loadCaseImage));
  const send = async (text) => {
    reply = '';
    rec.turnsSent++;
    // The selection goes with the message as the composer's chip sends it.
    const ok = await chat.send(text, { context: session.selectionContext()?.note ?? null, view: session.viewContext()?.note ?? null, images });
    images = [];
    rec.replies.push(reply.trim());
    return ok;
  };
  let ok = await send(c.turns[0]);
  // Did the agent stop to ask? Nothing changed and nothing proposed after the first turn.
  rec.asked = ok && session.font === startFont && session.state.proposals.size === 0;
  if (ok && rec.asked && c.followUp) ok = await send(c.followUp);
  for (const t of c.turns.slice(1)) if (ok) ok = await send(t);
  rec.ms = Date.now() - t0;
  rec.infra = !ok && rec.errors.some((m) => INFRA.test(m));
  rec.failures = scoreCase(c, { session, startFont, reply: rec.replies.join('\n') });
  if (!ok && !rec.infra) rec.failures.unshift(`the chat stopped: ${rec.errors.at(-1) ?? 'no answer'}`);
  rec.pass = ok && rec.failures.length === 0;
  rec.undoDepth = session.state.undoStack.length;
  rec.undo = session.state.undoStack.map((e) => e.label);
  // The tool calls as CLI lines, to diagnose a failure; never scored.
  rec.script = chat.transcript.map((t) => `${t.isError ? '✗ ' : ''}${t.cli ?? t.tool}`);
  rec.unknownWords = session.words.open().map((e) => e.term);
  return rec;
}

/** Cost of one record's usage at published prices, in dollars. */
export function costOf(usage, model = 'claude-opus-5-5') {
  const p = PRICES[model] ?? PRICES['claude-opus-5-5'];
  return ((usage.input_tokens ?? 0) * p.input + (usage.output_tokens ?? 0) * p.output
    + (usage.cache_read_input_tokens ?? 0) * p.cacheRead + (usage.cache_creation_input_tokens ?? 0) * p.cacheWrite) / 1e6;
}

const median = (xs) => { const s = [...xs].sort((a, b) => a - b); return s.length ? (s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2) : null; };

/** Summary of one run (one repeat): pass rate by category, asking, tokens, cost, time. */
export function summarize(records, cases) {
  const scored = records.filter((r) => !r.infra);
  const byCat = {};
  for (const r of scored) { byCat[r.category] ??= [0, 0]; byCat[r.category][0] += r.pass; byCat[r.category][1]++; }
  const should = new Set(cases.filter((c) => c.shouldAsk).map((c) => c.id));
  const askRight = scored.filter((r) => should.has(r.id)).filter((r) => r.asked).length;
  const quiet = new Set(cases.filter((c) => c.changesNothing).map((c) => c.id));
  const askWrong = scored.filter((r) => !should.has(r.id) && r.asked && r.category !== 'question' && !quiet.has(r.id)).length;
  return {
    cases: records.length,
    scored: scored.length,
    infraErrors: records.length - scored.length,
    passed: scored.filter((r) => r.pass).length,
    byCategory: byCat,
    askedWhenVague: `${askRight}/${scored.filter((r) => should.has(r.id)).length}`,
    askedWhenClear: askWrong,
    fallbacks: records.filter((r) => r.fallback).length,
    toolCalls: scored.reduce((k, r) => k + r.calls, 0),
    toolErrors: scored.reduce((k, r) => k + r.toolErrors, 0),
    modelCalls: records.reduce((k, r) => k + r.modelCalls, 0),
    medianSeconds: median(scored.map((r) => r.ms / 1000)),
    medianCost: median(scored.map((r) => costOf(r.usage))),
    totalCost: records.reduce((k, r) => k + costOf(r.usage), 0),
    outputTokens: records.reduce((k, r) => k + (r.usage.output_tokens ?? 0), 0),
  };
}

async function pool(items, k, fn) {
  const out = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(k, items.length) }, async () => {
    while (next < items.length) { const i = next++; out[i] = await fn(items[i], i); }
  }));
  return out;
}

function provenance(effort, casesFile) {
  const sh = (...a) => { try { return execFileSync('git', a, { cwd: here('..'), encoding: 'utf8' }).trim(); } catch { return null; } };
  const cfg = readFileSync(here('../gateway/config.json'));
  const sys = readFileSync(here('../gateway/system.md'));
  const cases = readFileSync(casesFile);
  const h = (b) => createHash('sha256').update(b).digest('hex').slice(0, 12);
  return { git: sh('rev-parse', '--short', 'HEAD'), dirty: !!sh('status', '--porcelain'), config: h(cfg), system: h(sys), casesFile: relative(here('..'), casesFile), cases: h(cases), effort: effort ?? JSON.parse(cfg).request.output_config.effort };
}

async function main() {
  const { values } = parseArgs({ options: {
    reference: { type: 'boolean' }, cases: { type: 'string' }, effort: { type: 'string' }, repeat: { type: 'string', default: '1' }, concurrency: { type: 'string', default: '4' },
    filter: { type: 'string' }, 'max-cases': { type: 'string' }, 'max-calls': { type: 'string' }, record: { type: 'string' }, replay: { type: 'string' }, json: { type: 'string' },
  } });
  const casesFile = values.cases ? resolve(values.cases) : here('./agent.json');
  const all = loadAgentCases(casesFile);
  const problems = checkCases(all);
  if (problems.length) { console.error(`${relative(process.cwd(), casesFile)}:\n  ${problems.join('\n  ')}`); process.exitCode = 1; return; }
  const filter = values.filter ? new RegExp(values.filter, 'i') : null;
  let cases = all.filter((c) => !filter || filter.test(c.id) || filter.test(c.category));
  if (values['max-cases']) cases = cases.slice(0, Number(values['max-cases']));

  if (values.reference) {
    const results = await runReference(cases);
    for (const r of results) if (!r.pass) console.log(`FAIL ${r.id}\n  ${r.failures.join('\n  ')}`);
    const passed = results.filter((r) => r.pass).length;
    console.log(`Agent evals (reference): ${passed}/${results.length} cases solvable and not vacuous`);
    if (passed !== results.length) process.exitCode = 1;
    return;
  }

  const { createAppServer } = await import('../scripts/serve.mjs');
  const app = createAppServer({ port: 0, replay: values.replay ?? null, record: values.record ?? null, gatewayOptions: values.effort ? { effort: values.effort } : {} });
  await app.listen();
  if (app.gateway.mode === 'no-key') { console.error('No API key: set STEMMA_ANTHROPIC_API_KEY or ANTHROPIC_API_KEY, or use --replay DIR, or --reference.'); app.server.close(); process.exitCode = 1; return; }
  const url = `http://127.0.0.1:${app.port}/api/messages`;
  // Record and replay name and serve files by call order, so they run one case at a time.
  const k = values.record || values.replay ? 1 : Number(values.concurrency);
  const maxCalls = values['max-calls'] ? Number(values['max-calls']) : Infinity;
  const repeats = Number(values.repeat);
  const runs = [];
  let calls = 0;
  try {
    for (let rep = 1; rep <= repeats; rep++) {
      const records = await pool(cases, k, async (c) => {
        if (calls >= maxCalls) return { id: c.id, category: c.category, skipped: true, infra: true, pass: false, usage: {}, calls: 0, toolErrors: 0, modelCalls: 0, ms: 0 };
        let r = await runLive(c, { url });
        if (r.infra) { const again = await runLive(c, { url }); again.retried = true; again.firstError = r.errors.at(-1); r = again; }
        calls += r.modelCalls;
        console.log(`${r.pass ? 'pass' : r.infra ? 'INFRA' : 'FAIL'} ${c.id}${r.asked ? ' (asked)' : ''} · ${r.modelCalls} calls · ${(r.ms / 1000).toFixed(0)} s${r.pass ? '' : `\n  ${(r.failures ?? r.errors).join('\n  ')}`}`);
        return r;
      });
      const summary = summarize(records, cases);
      runs.push({ repeat: rep, summary, records });
      console.log(`\nRun ${rep}: ${summary.passed}/${summary.scored} pass · asked when vague ${summary.askedWhenVague} · asked when clear ${summary.askedWhenClear} · ${summary.modelCalls} model calls · median ${summary.medianSeconds?.toFixed(0)} s and $${summary.medianCost?.toFixed(3)} per case · $${summary.totalCost.toFixed(2)} total`);
      console.log(Object.entries(summary.byCategory).map(([c, [p, n]]) => `${c} ${p}/${n}`).join(' · '));
    }
  } finally {
    app.server.close();
  }
  if (values.json) {
    mkdirSync(dirname(values.json), { recursive: true });
    writeFileSync(values.json, JSON.stringify({ run: new Date().toISOString(), model: app.gateway.status().model, ...provenance(values.effort, casesFile), repeats: runs }, null, 1) + '\n');
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
