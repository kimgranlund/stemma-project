// Score the live chat agent on plain-language requests (evals/agent.json).
//
// Each case is one or two designer turns. The runner sends them through the
// real chat loop and the in-process model gateway, then checks the font and the
// session. Synthetic phrase cases also require evidence before permission to edit.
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
// --record DIR, --replay DIR, --json FILE, --max-cost USD with --spend-log FILE (evals/spend.mjs: no model
// call starts that could take the total in FILE over USD; give every run that shares the cap the same FILE,
// and the first of them --start-log, which begins it).
// The key is read only by the gateway (STEMMA_ANTHROPIC_API_KEY or ANTHROPIC_API_KEY) and is never printed.

import { readFileSync, writeFileSync, mkdirSync, readdirSync } from 'node:fs';
import { dirname, relative, resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { createSampleFont } from '../src/data/sampleFont.js';
import { createSession } from '../src/agent/session.js';
import { createChat, httpTransport } from '../src/agent/chat.js';
import { runCommand, commandEcho } from '../src/agent/cli.js';
import { isHeldMark } from '../src/agent/scriptFile.js';
import { masterById } from '../src/core/model.js';
import { assertOne, runCall } from './run.mjs';
import { modelView } from './modelView.mjs';
import { makeAttachment, sniffType, createImageShelf } from '../src/agent/images.js';
import { backgroundImageHashes } from '../src/core/backgroundImage.js';
import { createMemoryFS } from '../src/store/fs.js';
import { createProjectStore } from '../src/store/store.js';
import { createFileService } from '../src/store/files.js';
import { setupLookup } from './lookupFixture.mjs';
import { createSpend, SPEND_STOP } from './spend.mjs';
import { createGateway, loadConfig } from '../gateway/gateway.mjs';
import { LOOKUP_SUMMARY } from '../src/tools/lookupSchema.js';
import { PANELS } from '../src/ui/panels/index.js';
import { uiManifest } from '../src/ui/uiManifest.js';
import { registry } from '../src/kernel/index.js';
import { createModelTools } from '../src/tools/modelTools.js';

const here = (p) => fileURLToPath(new URL(p, import.meta.url));

// Published per-token prices, in US dollars per million tokens, used only for the cost estimate.
// Source: platform.claude.com/docs/en/about-claude/pricing (checked 22 December 2026): cache writes
// (5-minute) at 1.25x input; cache reads at 0.05x, and 0.1x on Haiku 5.5, Opus 5 and Opus 4.8. Opus 5.5 and Sonnet 5.5 cost the same
// as their 5.6 versions. Opus 5 and Opus 4.8 are here because they can take over a request that Opus 5.5 or 5.6
// declines (.../refusals-and-fallback/reference/fallback-models, checked the same day). Haiku 5.5 costs five times as much for a request whose prompt is over 100,000 tokens. A
// record sums its requests, so it can't tell which were; they are priced as under it (in the run of 22 December
// 2026 no case averaged over 32,000 a request).
const OPUS = { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 };
const OPUS_5 = { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25 };
const SONNET = { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 };
const HAIKU = { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125 };
export const PRICES = { 'claude-opus-5-6': OPUS, 'claude-sonnet-5-6': SONNET, 'claude-opus-5-5': OPUS, 'claude-opus-5': OPUS_5, 'claude-opus-4-8': OPUS_5, 'claude-sonnet-5-5': SONNET, 'claude-haiku-5-5': HAIKU };

const CASE_KEYS = new Set(['id', 'category', 'glyph', 'master', 'turns', 'followUp', 'shouldAsk', 'mayAsk', 'changesNothing', 'touches', 'fontTouches', 'selection', 'setup', 'calls', 'expect', 'images', 'view', 'lookupFixture', 'firstInterpretation']);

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
const STATE_ONLY = ['anyOf', 'ballStudy', 'edgeOffset', 'ink', 'point', 'nodeNear', 'same', 'handleCount', 'nodeCount', 'pathCount', 'path', 'measure', 'metrics', 'backgroundImage', 'matchesImage', 'glyph', 'compatible', 'checks', 'treatment', 'queued', 'ticket', 'onlyChanged', 'undoDepth', 'openProposals', 'reply', 'called', 'skillProposal', 'skill',
  'kerning', 'metricsKey', 'designAxis', 'derived', 'redoDepth', 'fontOnlyChanged', 'anchor', 'component', 'master', 'instance', 'family', 'shape', 'screen', 'reference', 'fontInfo', 'featuresFromNames', 'system', 'project'];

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
    if (c.firstInterpretation && (!c.lookupFixture || c.calls?.[0]?.tool !== 'lookupReference' ||
        c.calls[0].input?.action !== 'interpret' || !Array.isArray(c.firstInterpretation) || !c.firstInterpretation.some(a => 'result' in a))) {
      problems.push(`${at}: firstInterpretation needs a synthetic phrase lookup as the first call and assertions on its answer`);
    }
    if (c.mayAsk && c.shouldAsk) problems.push(`${at}: mayAsk goes without shouldAsk`);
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

// Only the synthetic cases opt in. Observe a successful interpretation in memory,
// keeping just the line number of its redacted marker. Typed searches, refusals and
// guesses of the right dimensions cannot stand in for the requested evidence.
function observeInterpretation(c, session) {
  if (!c.firstInterpretation) return null;
  const startFont = session.font;
  const lookup = session.tools.lookupReference;
  const probe = {
    line: null,
    failures: ['Missing first request boundary'],
    finish(reply) {
      session.tools.lookupReference = lookup;
      const { undoStack, redoStack, proposals } = session.state;
      const failures = [];
      if (!probe.line) failures.push('No successful interpretation with the requested evidence');
      if (session.font !== startFont || undoStack.length || redoStack.length || proposals.size) {
        failures.push('First request changed the font, history or proposals before permission');
      }
      if (reply !== undefined) {
        for (const a of c.firstInterpretation.filter(a => 'reply' in a)) {
          const failure = assertOne(a, { reply });
          if (failure) failures.push(failure);
        }
      }
      probe.failures = failures;
    },
  };
  const expected = c.firstInterpretation.filter(a => 'result' in a);
  // The fixture requests the quoted phrase. Ignore only superficial spelling
  // differences, so another unsupported letter cannot satisfy the Q case.
  const phrase = text => text.trim().replace(/[?!.]$/, '').replace(/\s+/g, ' ').toLowerCase();
  session.tools.lookupReference = async input => {
    const last = await lookup(input);
    if (input.action === 'interpret' && phrase(input.phrase) === phrase(c.calls[0].input.phrase) &&
        expected.every(a => !assertOne(a, { last }))) {
      probe.line = session.scriptLength() + 1;
    }
    return last;
  };
  return probe;
}

/** The files each case's session has written, by session, so that a case can be scored on what is saved. @type {WeakMap<object, Map<string, Uint8Array>>} */
const savedFiles = new WeakMap();

/** A fresh session for a case: sample font, glyph and master in view, selection, setup lines run. */
export async function startCase(c) {
  const session = createSession({ font: createSampleFont(), glyph: c.glyph ?? 'n' });
  // A project store in memory, as the page has, so derive, sample and project run as they do there.
  const fs = createMemoryFS();
  savedFiles.set(session, fs.files);
  const store = createProjectStore(fs);
  createFileService({ store, session, download: () => {} });
  if (c.lookupFixture === true) await setupLookup(session, store);
  // The case's images are held as the composer holds a message's images while its first turn runs
  // (issue #276), so a step can place only those (addImage) and the same-turn case is exercised.
  const shelf = createImageShelf();
  for (const att of await Promise.all((c.images ?? []).map(loadCaseImage))) shelf.hold(att);
  session.useImages(shelf);
  if (c.master) session.canvas.setMaster(masterById(session.font, c.master).id);
  // The screen the page has (src/app.js): the manifest, the Glyphs pane, the Chat tab and the Select tool, unless the case says otherwise.
  session.canvas.setUi({ manifest: uiManifest(PANELS), pane: 'glyphs', tab: 'chat', tool: 'select', ...(c.view ?? {}) });
  // Setup is the case's start, not the agent's work, so it stays out of the session script.
  for (const line of c.setup ?? []) await (typeof line === 'string' ? runCommand(session, line, { record: false }) : runCall(session, line));
  if (c.selection) session.canvas.setSelection(c.selection);
  // Setup is not the agent's work: its undo steps are dropped and the start state is after it.
  session.state.undoStack = [];
  return { session, startFont: session.font, shelf, interpretation: observeInterpretation(c, session) };
}

/** One reading of an anyOf without what it asks of the reply. A reading that asks nothing else is kept, so it fails: it can't pass on nothing. */
const withoutReplies = (group) => {
  const rest = [group].flat().filter((x) => !('reply' in x));
  return rest.length ? rest : group;
};

/** Score a finished case: every expect assertion plus "nothing outside touches changed". */
export function scoreCase(c, { session, startFont, interpretation, reply = null, tools = [], skipReply = false }) {
  const failures = c.firstInterpretation ? [...(interpretation?.failures ?? ['Missing interpretation'])] : [];
  const all = [...c.expect, { onlyChanged: c.touches }, { fontOnlyChanged: c.fontTouches ?? [] }];
  for (const given of all) {
    if (skipReply && 'reply' in given) continue;
    const a = skipReply && 'anyOf' in given ? { ...given, anyOf: given.anyOf.map(withoutReplies) } : given;
    let msg;
    try { msg = assertOne(a, { font: session.font, last: null, error: null, startFont, session, reply, tools, files: savedFiles.get(session) }); }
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
      // So is a call with fails: true, such as a designer's step the agent is refused.
      const mayFail = typeof line === 'string' ? line.startsWith('!') : line.fails === true;
      try { await runCall(ref.session, typeof line === 'string' && mayFail ? line.slice(1) : line); } catch (err) { if (!mayFail) { error = err; break; } }
      if (line === c.calls[0]) ref.interpretation?.finish();
    }
    const failures = error ? [`reference call failed: ${error.message}`] : scoreCase(c, { ...ref, tools: c.calls, skipReply: true });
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
/** What the screen shows, as one string: a view request changes it and leaves the font alone. */
export function viewKey(session) {
  const st = session.state;
  return JSON.stringify([st.scene, st.split, st.focus, st.glyph, st.master, st.proofText, st.proofKerning, st.proofFeatures, st.showZones, !!st.inspect, [...(st.hidden ?? [])], st.allMasters, [...st.selection], st.ui?.pane, st.ui?.tab, st.ui?.tool]);
}

/**
 * One tool call as a record keeps it: the tool the model called, the line it made and whether it failed. The script holds
 * the line alone, and a line reads the same whichever tool ran it (docs/design/chat-commands.md, "The tool"). A lookup's
 * words stay out of the records, whichever tool ran it, also of one that failed.
 * @param {{ name: string, cli?: string | null, isError?: boolean }} e the chat's 'tool' event
 */
export const callRecord = (e) => ({ tool: e.name, line: e.name === 'lookupReference' ? LOOKUP_SUMMARY : e.cli ? commandEcho(e.cli) : null, ...(e.isError ? { error: true } : {}) });

async function runLive(c, { url, spend = null }) {
  const { session, startFont, shelf, interpretation } = await startCase(c);
  const rec = { id: c.id, category: c.category, turnsSent: 0, asked: null, calls: 0, toolErrors: 0, tools: [], modelCalls: 0, usage: {}, models: [], fallback: false, errors: [], replies: [] };
  let reply = '';
  const chat = createChat({
    session,
    transport: spend ? spend.guard(httpTransport(url), c.id) : httpTransport(url),
    onEvent(e) {
      if (e.type === 'delta') reply += e.text;
      else if (e.type === 'tool') { rec.calls++; if (e.isError) rec.toolErrors++; rec.tools.push(callRecord(e)); }
      else if (e.type === 'usage') {
        rec.modelCalls++;
        if (e.model && !rec.models.includes(e.model)) rec.models.push(e.model);
        for (const [k, v] of Object.entries(e.usage ?? {})) rec.usage[k] = (rec.usage[k] ?? 0) + v;
      } else if (e.type === 'step' && /declined; .* continued/.test(e.label ?? '')) rec.fallback = true;
      else if (e.type === 'error' || e.type === 'refusal') rec.errors.push(e.message);
    },
  });
  const startView = viewKey(session);
  const startQuestions = session.state.questions.size;
  const t0 = Date.now();
  // A case's images go with its first turn, as the composer's image chips send them.
  let images = await Promise.all((c.images ?? []).map(loadCaseImage));
  const send = async (text) => {
    reply = '';
    rec.turnsSent++;
    // The selection goes with the message as the composer's chip sends it.
    const ok = await chat.send(text, { context: session.selectionContext()?.note ?? null, view: session.viewContext()?.note ?? null, images });
    shelf.settle(images, { kept: ok, used: backgroundImageHashes(session.font) });
    images = [];
    rec.replies.push(reply.trim());
    return ok;
  };
  let ok = await send(c.turns[0]);
  if (interpretation) {
    interpretation.finish(rec.replies[0]);
    rec.interpretedLine = interpretation.line;
    rec.firstTurnLines = session.scriptLength();
  }
  // Did the agent stop to ask? Nothing changed and nothing proposed after the first turn, and either it
  // put a question to the designer or the view is as it was. A view request changes the screen, not the
  // font, so a changed view with no question is not asking; a question asked while pointing at the
  // candidates (a selection) is (#398).
  const questioned = session.state.questions.size > startQuestions;
  rec.asked = ok && session.font === startFont && session.state.proposals.size === 0 && (questioned || viewKey(session) === startView);
  if (ok && rec.asked && c.followUp) ok = await send(c.followUp);
  for (const t of c.turns.slice(1)) if (ok) ok = await send(t);
  rec.ms = Date.now() - t0;
  // A case the cap cut short says nothing about the chat, so it is not scored.
  rec.skipped = rec.errors.some((m) => m.startsWith(SPEND_STOP)) || undefined;
  rec.infra = rec.skipped || (!ok && rec.errors.some((m) => INFRA.test(m)));
  rec.failures = scoreCase(c, { session, startFont, interpretation, reply: rec.replies.join('\n'), tools: rec.tools });
  if (!ok && !rec.infra) rec.failures.unshift(`the chat stopped: ${rec.errors.at(-1) ?? 'no answer'}`);
  rec.pass = ok && rec.failures.length === 0;
  rec.undoDepth = session.state.undoStack.length;
  rec.undo = session.state.undoStack.map((e) => e.label);
  // The session script: every call as a CLI line, with the view lines it read, failed calls as
  // "# failed" comments. --replay-runs replays it on a fresh case to check transcripts replay.
  rec.script = session.scriptText().split('\n').filter(Boolean);
  rec.unknownWords = session.words.open().map((e) => e.term);
  return rec;
}

/**
 * Replay one recorded record's script on a fresh case: failed calls must fail again and the rest
 * must run. Returns the session, its start font and what did not replay. runReplays compares the
 * undo steps and words; evals/grade-runs.mjs scores the case on the result.
 * @param {any} c the case
 * @param {any} r the record
 */
export async function replayRecord(c, r) {
  const { session, startFont, interpretation } = await startCase(c);
  const failures = [];
  const finish = () => interpretation?.finish(r.replies?.[0] ?? '');
  // A script recorded before "# request:" lines: the case's turns stand in for the requests.
  if (!r.script.some((l) => l.startsWith('# request:'))) session.words.note([...c.turns, c.followUp ?? ''].join(' '));
  for (const [i, raw] of r.script.entries()) {
    // A lookup turn has no request brackets. Recheck the public case phrase
    // at the matching redacted marker and check the font before the next turn.
    if (i === r.firstTurnLines) finish();
    if (interpretation && i < r.firstTurnLines && i + 1 === r.interpretedLine && raw === LOOKUP_SUMMARY) {
      try { await runCall(session, c.calls[0]); } catch { failures.push('Synthetic phrase failed on replay'); }
    }
    const failed = raw.match(/^(?:✗ |# failed \([^)]*\): )(.*)$/);
    // Comments run nothing, except the request brackets, which set the word queue's request, and
    // "# ids" lines, which give the next act the glyph ids the live run minted, and the mark of an act held for
    // what its request had changed: a live run's calls carry their request's number, a replay's do not.
    if (!failed && raw.startsWith('#') && !/^#\s*(request:|end of request|ids\s)/.test(raw) && !isHeldMark(raw)) continue;
    const line = failed ? failed[1] : raw;
    let err = null;
    // Every act in a recorded run is the agent's, so each line replays under the agent's row of the
    // caller policy (src/core/policy.js): a script recorded before held calls were written with
    // --propose still holds them, as the live run did.
    try { await session.asAgent(() => runCommand(session, line, { record: false })); } catch (x) { err = x; }
    if (err && !failed) { failures.push(`${line} failed on replay: ${err.message}`); break; }
    if (!err && failed) failures.push(`${line} failed live but ran on replay`);
  }
  if (r.firstTurnLines === r.script.length) finish();
  return { session, startFont, interpretation, failures };
}

/**
 * Replay the recorded runs: each record's script, line by line on a fresh start of its case, must
 * leave the same undo steps and the same unknown words the live run left, and every line the live
 * run ran must run again (a line a call failed on, "✗ " in older runs and "# failed" now, must fail
 * again). That checks the transcript replays, whatever the case asks today: a case can change after
 * its run was recorded. A record whose case is gone is skipped and counted.
 * @param {string} dir @param {Map<string, any[]>} casesByFile
 */
export async function runReplays(dir, casesByFile) {
  const out = { replayed: 0, passed: 0, skipped: 0, failures: [] };
  for (const f of readdirSync(dir).filter((x) => x.endsWith('.json')).sort()) {
    const run = JSON.parse(readFileSync(join(dir, f), 'utf8'));
    const cases = casesByFile.get(run.casesFile ?? 'evals/agent.json');
    for (const rep of run.repeats ?? []) {
      for (const r of rep.records ?? []) {
        const c = cases?.find((x) => x.id === r.id);
        if (!Array.isArray(r.script) || !Array.isArray(r.undo) || r.infra) continue;
        if (!c) { out.skipped++; continue; }
        const { session, failures } = await replayRecord(c, r);
        const undo = session.state.undoStack.map((e) => e.label);
        if (!failures.length && JSON.stringify(undo) !== JSON.stringify(r.undo)) failures.push(`undo steps ${JSON.stringify(undo)}, live ${JSON.stringify(r.undo)}`);
        const words = session.words.open().map((e) => e.term);
        if (!failures.length && r.unknownWords && JSON.stringify(words) !== JSON.stringify(r.unknownWords)) failures.push(`unknown words ${JSON.stringify(words)}, live ${JSON.stringify(r.unknownWords)}`);
        out.replayed++;
        if (failures.length) out.failures.push({ run: f, repeat: rep.repeat, id: r.id, failures });
        else out.passed++;
      }
    }
  }
  return out;
}

/** Cost of one record's usage at the model's published prices, in dollars; null for a model with no price here. */
export function costOf(usage, model) {
  const p = Object.hasOwn(PRICES, model) ? PRICES[model] : undefined;
  if (!p) return null;
  return ((usage.input_tokens ?? 0) * p.input + (usage.output_tokens ?? 0) * p.output
    + (usage.cache_read_input_tokens ?? 0) * p.cacheRead + (usage.cache_creation_input_tokens ?? 0) * p.cacheWrite) / 1e6;
}

const median = (xs) => { const s = [...xs].sort((a, b) => a - b); return s.length ? (s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2) : null; };

/**
 * Summary of one run (one repeat): pass rate by category, asking, tokens, cost, time. Every record is
 * priced as the run's model, also one where a fallback model answered part of it. The costs are null
 * for a model with no price.
 */
export function summarize(records, cases, model) {
  const priced = Object.hasOwn(PRICES, model);
  const scored = records.filter((r) => !r.infra);
  const byCat = {};
  for (const r of scored) { byCat[r.category] ??= [0, 0]; byCat[r.category][0] += r.pass; byCat[r.category][1]++; }
  const should = new Set(cases.filter((c) => c.shouldAsk).map((c) => c.id));
  const askRight = scored.filter((r) => should.has(r.id)).filter((r) => r.asked).length;
  // Asking is no fault in a question or refusal, nor where the case accepts it beside doing the work (mayAsk).
  const quiet = new Set(cases.filter((c) => c.changesNothing || c.mayAsk).map((c) => c.id));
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
    medianCost: priced ? median(scored.map((r) => costOf(r.usage, model))) : null,
    totalCost: priced ? records.reduce((k, r) => k + costOf(r.usage, model), 0) : null,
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

/** The cap for live runs on a model: what one call can cost at most, from the gateway's config and the prices above. */
async function capOn(cap, log, start, model) {
  if (!Object.hasOwn(PRICES, model)) throw new Error(`--max-cost: no price for ${model}, so its cost cannot be capped`);
  const cfg = loadConfig(), all = Object.values(PRICES);
  // A model that costs more can take the call over, so a call is held at the dearest prices here.
  const p = createGateway(cfg).body([], { model }).fallbacks ? { output: Math.max(...all.map((x) => x.output)), cacheWrite: Math.max(...all.map((x) => x.cacheWrite)) } : PRICES[model];
  const fixedBytes = Buffer.byteLength(cfg.system + JSON.stringify(createModelTools(registry).definitions()));
  return createSpend({
    cap, log, start,
    price: costOf,
    most: { output: cfg.request.max_tokens * p.output / 1e6, input: p.cacheWrite / 1e6, fixedBytes },
  });
}

async function provenance(effort, casesFile) {
  const sh = (...a) => { try { return execFileSync('git', a, { cwd: here('..'), encoding: 'utf8' }).trim(); } catch { return null; } };
  const cfg = readFileSync(here('../gateway/config.json'));
  const cases = readFileSync(casesFile);
  const h = (b) => createHash('sha256').update(b).digest('hex').slice(0, 12);
  const view = await modelView(here('..'));
  return { git: sh('rev-parse', '--short', 'HEAD'), dirty: sh('status', '--porcelain') !== '', config: view.config, system: view.system, tools: view.tools, skills: view.skills, casesFile: relative(here('..'), casesFile), cases: h(cases), effort: effort ?? JSON.parse(cfg).request.output_config.effort };
}

async function main() {
  const { values } = parseArgs({ options: {
    reference: { type: 'boolean' }, cases: { type: 'string' }, effort: { type: 'string' }, repeat: { type: 'string', default: '1' }, concurrency: { type: 'string', default: '4' },
    filter: { type: 'string' }, 'max-cases': { type: 'string' }, 'max-calls': { type: 'string' }, 'max-cost': { type: 'string' }, 'spend-log': { type: 'string' }, 'start-log': { type: 'boolean' }, record: { type: 'string' }, replay: { type: 'string' }, json: { type: 'string' }, 'replay-runs': { type: 'string' },
  } });
  const casesFile = values.cases ? resolve(values.cases) : here('./agent.json');
  const all = loadAgentCases(casesFile);
  const problems = checkCases(all);
  if (problems.length) { console.error(`${relative(process.cwd(), casesFile)}:\n  ${problems.join('\n  ')}`); process.exitCode = 1; return; }
  const filter = values.filter ? new RegExp(values.filter, 'i') : null;
  let cases = all.filter((c) => !filter || filter.test(c.id) || filter.test(c.category));
  if (values['max-cases']) cases = cases.slice(0, Number(values['max-cases']));

  if (values['replay-runs']) {
    const casesByFile = new Map(['evals/agent.json', 'evals/agent-hard.json'].map((f) => [f, loadAgentCases(here(`../${f}`))]));
    const r = await runReplays(resolve(values['replay-runs']), casesByFile);
    const known = JSON.parse(readFileSync(here('./replay-drift.json'), 'utf8')).drift;
    const isDrift = (x) => known.some((k) => k.run === x.run && k.id === x.id);
    const drift = r.failures.filter(isDrift);
    r.failures = r.failures.filter((x) => !isDrift(x));
    for (const x of r.failures) console.log(`FAIL ${x.run} #${x.repeat} ${x.id}\n  ${x.failures.join('\n  ')}`);
    if (drift.length) console.log(`${drift.length} known drift (evals/replay-drift.json): ${[...new Set(drift.map((x) => x.id))].join(', ')}`);
    r.replayed -= drift.length;
    console.log(`Recorded runs (replayed): ${r.passed}/${r.replayed} recorded transcripts replay to the same undo steps and unknown words${r.skipped ? `; ${r.skipped} skipped (case gone)` : ''}`);
    if (r.failures.length) process.exitCode = 1;
    return;
  }
  if (values.reference) {
    const results = await runReference(cases);
    for (const r of results) if (!r.pass) console.log(`FAIL ${r.id}\n  ${r.failures.join('\n  ')}`);
    const passed = results.filter((r) => r.pass).length;
    console.log(`Agent evals (reference): ${passed}/${results.length} cases solvable and not vacuous`);
    if (passed !== results.length) process.exitCode = 1;
    return;
  }

  if (!values['max-cost'] !== !values['spend-log']) { console.error('--max-cost and --spend-log go together: the log is what the cap is counted on.'); process.exitCode = 1; return; }
  if (values['start-log'] && !values['spend-log']) { console.error('--start-log goes with --max-cost and --spend-log.'); process.exitCode = 1; return; }
  const { createAppServer } = await import('../scripts/serve.mjs');
  const app = createAppServer({ port: 0, replay: values.replay ?? null, record: values.record ?? null, gatewayOptions: values.effort ? { effort: values.effort } : {} });
  await app.listen();
  if (app.gateway.mode === 'no-key') { console.error('No API key: set STEMMA_ANTHROPIC_API_KEY or ANTHROPIC_API_KEY, or use --replay DIR, or --reference.'); app.server.close(); process.exitCode = 1; return; }
  const url = `http://127.0.0.1:${app.port}/api/messages`;
  // Record and replay name and serve files by call order, so they run one case at a time.
  const k = values.record || values.replay ? 1 : Number(values.concurrency);
  const maxCalls = values['max-calls'] ? Number(values['max-calls']) : Infinity;
  const repeats = Number(values.repeat);
  const model = app.gateway.status().model;
  let spend = null;
  if (values['max-cost']) {
    try { spend = await capOn(Number(values['max-cost']), resolve(values['spend-log']), !!values['start-log'], model); } catch (err) { console.error(err.message); app.server.close(); process.exitCode = 1; return; }
  }
  const runs = [];
  let calls = 0;
  try {
    for (let rep = 1; rep <= repeats; rep++) {
      const records = await pool(cases, k, async (c) => {
        if (calls >= maxCalls || spend?.stopped) return { id: c.id, category: c.category, skipped: true, infra: true, pass: false, usage: {}, calls: 0, toolErrors: 0, modelCalls: 0, ms: 0 };
        let r = await runLive(c, { url, spend });
        if (r.infra && !r.skipped) { const again = await runLive(c, { url, spend }); again.retried = true; again.firstError = r.errors.at(-1); r = again; }
        calls += r.modelCalls;
        console.log(`${r.pass ? 'pass' : r.skipped ? 'CUT' : r.infra ? 'INFRA' : 'FAIL'} ${c.id}${r.asked ? ' (asked)' : ''} · ${r.modelCalls} calls · ${(r.ms / 1000).toFixed(0)} s${r.pass ? '' : `\n  ${(r.failures ?? r.errors).join('\n  ')}`}`);
        return r;
      });
      const summary = summarize(records, cases, model);
      runs.push({ repeat: rep, summary, records });
      const cut = records.filter((r) => r.skipped).length;
      console.log(`\nRun ${rep}: ${summary.passed}/${summary.scored} pass${cut ? ` · ${cut} of ${records.length} not run or cut short` : ''} · asked when vague ${summary.askedWhenVague} · asked when clear ${summary.askedWhenClear} · ${summary.modelCalls} model calls · ${summary.scored ? `median ${summary.medianSeconds.toFixed(0)} s per case · ` : ''}${summary.totalCost === null ? `no price for ${model}` : `${summary.scored ? `median $${summary.medianCost.toFixed(3)} per case · ` : ''}$${summary.totalCost.toFixed(2)} total`}`);
      console.log(Object.entries(summary.byCategory).map(([c, [p, n]]) => `${c} ${p}/${n}`).join(' · '));
    }
  } finally {
    app.server.close();
  }
  // The run file first: what follows reads the spend log, and the records are paid for whatever that says.
  if (values.json) {
    mkdirSync(dirname(values.json), { recursive: true });
    writeFileSync(values.json, JSON.stringify({ run: new Date().toISOString(), model, ...(await provenance(values.effort, casesFile)), repeats: runs }, null, 1) + '\n');
  }
  if (spend) {
    const cut = runs.flatMap((r) => r.records.filter((x) => x.skipped).map((x) => `${x.id} (run ${r.repeat})`));
    let line;
    try { const { spent, held } = spend.total(); line = `Spend log: $${(spent + held).toFixed(2)} of $${values['max-cost']}`; } catch (err) { line = err.message; process.exitCode = 1; }
    console.log(`${line}${cut.length ? `. The cap stopped the run; not run or cut short: ${cut.join(', ')}` : ''}`);
    if (cut.length) process.exitCode = 1;
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
