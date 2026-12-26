#!/usr/bin/env node
// The stemma binary: the shell door and the MCP door to one Stemma session on a .stemma folder
// (docs/design/agent-tool-api.md, "Doors"). Every line is a Stemma command line, the same one the app's
// command box and the session script use, run through runCommand on the one operation registry.
//
//   stemma Brisa.stemma -e 'find n / all >> corner[concave][sharp] --as $traps' -e 'apply inkTrap $traps --depth 0.5stem' -e save
//   stemma Brisa.stemma --script fix.stemma-script --json
//   echo 'check all' | stemma Brisa.stemma
//   stemma Brisa.stemma                       a prompt, when stdin is a terminal
//   stemma New.stemma --new "New Family" -e save
//   stemma Brisa.stemma --from Brisa.glyphs -e save
//   stemma mcp Brisa.stemma                   an MCP server over stdio
//   stemma Brisa.stemma --ci -e 'check all --strict'   every line as the ci caller: reads, checks and exports only
//   stemma init --ci [DIR]                    write a GitHub Actions workflow for the fonts in a repository
//   stemma eval Brisa.stemma [--out DIR]      the project's own eval cases (eval/cases/*.json), as ci
//   stemma proof Brisa.stemma --against base/Brisa.stemma --out proof    SVG specimens of what differs, as ci
//   stemma triage Brisa.ufo                   every file that keeps a font from opening, and what to do (bin/triage.mjs)
//
// The shell acts as the shell caller (src/core/policy.js: everything direct, like the designer at the
// keyboard); an MCP client as the mcp caller, whose edits and exports are proposals; --ci as the ci caller,
// which is refused whatever would change the font or its folder, and whose export writes into --out. Past making a new folder, nothing is written to
// the folder until a save (a `save` line, or --save at the end; --save is skipped when a line failed, unless
// --save-anyway). Exit status: 0; 1 when a line failed; 2 for a usage error (an unknown flag, a missing script) or a script whose header it cannot read or is of a newer format.

import { parseArgs } from 'node:util';
import { readFile } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import { commandEcho } from '../src/agent/cli.js';
import { readScriptHeader } from '../src/agent/scriptFile.js';
import { openHost } from './host.mjs';
import { oneLine, printable, printableJson, problemLines, problemsForClient } from './terminal.mjs';
import { initCi, runProjectEvals, proofAgainst, WORKFLOW_PATH } from './ci.mjs';
import { triage, triageText } from './triage.mjs';
import { createMcpServer } from '../src/doors/mcp.js';
import { createPictureTool } from '../src/doors/pictureTool.js';
import { createModelTools } from '../src/tools/modelTools.js';
import { registry } from '../src/kernel/index.js';

const USAGE = `Usage:
  stemma FOLDER.stemma [-e LINE]... [--script FILE] [--json] [--save | --save-anyway] [--out DIR]
  stemma FOLDER.stemma --new "Family Name" | --from FONT   (make the folder)
  stemma mcp FOLDER.stemma [--new "Family Name" | --from FONT]
  stemma FOLDER.stemma --ci [-e LINE]... [--script FILE] [--json] [--out DIR]
  stemma init --ci [DIR] [--force]                          (write ${WORKFLOW_PATH})
  stemma eval FOLDER.stemma [--out DIR] [--json]            (the cases in eval/cases/*.json)
  stemma proof FOLDER.stemma --against BASE.stemma [--allow-missing] [--out DIR] [--json]
  stemma triage FONT [--json]                               (why a font will not open: every bad file)

Lines come from -e, then --script, then stdin; with none and a terminal, a prompt.
A line is a Stemma command: help lists them, man <op or command> explains one.
Nothing is written to the folder until a save line or --save; --save is skipped
when a line failed, and --save-anyway saves regardless.
--ci runs every line as CI: it reads, checks (check all --strict fails on any
warning) and exports into --out, and is refused whatever would change the font.
An export that builds only some of its fonts fails under --ci and writes none;
so does one that leaves out an instance Stemma can't place, and one built from
damaged files: a value that cannot be read (NaN, 7OO, empty), whatever stands
in, a listed glyph file that is missing, or masters of different units per em.
eval and proof run as CI too; none of the three writes the .stemma folder.
proof fails when BASE is missing or holds no project; with --allow-missing the
font is taken as new and every drawing as added.
What an eval case exports goes into --out, or a temporary folder without it.
triage takes whatever the folder or --from can be, writes nothing, and exits 1
when a file stops the font from opening, 0 when it opens.`;

// A write to a pipe can wait in this process until its reader catches up, and process.exit drops what waits. So
// nothing here calls process.exit but finish, which waits for both streams first. A command's writes also go one
// after another, stdout and stderr together: with 2>&1 the two share a pipe, and a full one would mix their lines.
// An MCP server's do not wait for each other, or a client that never reads the log would get no answers.
let inTurn = true;
/** Settles when the writes so far have been handed over. */
let written = Promise.resolve();
/** @param {NodeJS.WriteStream} stream @param {string} text */
function write(stream, text) {
  if (!inTurn) stream.write(text);
  else written = written.then(() => new Promise((next) => { stream.write(text, () => next()); }));
}
// A reader that has closed its end (| head) gets no more, and the lines still run: a save after them still saves.
for (const stream of [process.stdout, process.stderr]) stream.on('error', (/** @type {NodeJS.ErrnoException} */ err) => { if (err.code !== 'EPIPE') throw err; });
/** Exit once stdout and stderr have been read or closed. @param {number} code @returns {Promise<never>} */
async function finish(code) {
  await written;
  for (const stream of [process.stdout, process.stderr]) await new Promise((next) => { stream.write('', () => next(null)); });
  process.exit(code);
}

/** Print a text for a person on stdout, safe for a terminal. @param {string} text */
const say = (text) => write(process.stdout, `${printable(text)}\n`);
/** The same on stderr, which holds everything that is not a result. @param {string} text */
const tell = (text) => write(process.stderr, `${printable(text)}\n`);
/** Say on stderr what opening a folder found, how many problems first; where names the folder when a command can open several. @param {import('../src/store/openingReport.js').OpeningProblem[]} problems @param {string} [where] */
const tellFound = (problems, where = '') => {
  if (!problems.length) return;
  const lines = [`opening the font found ${problems.length} problem${problems.length === 1 ? '' : 's'}:`, ...problemLines(problems)];
  tell(lines.map((line) => `stemma: ${where && `${oneLine(where)}: `}${line}`).join('\n'));
};

/** Print why, then the usage, and exit 2. @param {string} why @returns {Promise<never>} */
async function usageError(why) {
  tell(`stemma: ${why}\n${USAGE}`);
  await finish(2);
}

/** @type {any} */
let parsed;
try {
  parsed = parseArgs({
    allowPositionals: true,
    options: {
      eval: { type: 'string', short: 'e', multiple: true },
      script: { type: 'string' },
      json: { type: 'boolean' },
      save: { type: 'boolean' },
      'save-anyway': { type: 'boolean' },
      out: { type: 'string' },
      new: { type: 'string' },
      from: { type: 'string' },
      ci: { type: 'boolean' },
      against: { type: 'string' },
      'allow-missing': { type: 'boolean' },
      force: { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
    },
  });
} catch (err) { await usageError(/** @type {Error} */ (err).message); }
const { values, positionals } = parsed;

// A first word that is no .stemma folder names what to do, as mcp does.
const verb = ['mcp', 'init', 'eval', 'proof', 'triage'].includes(positionals[0]) ? positionals[0] : null;
const mcp = verb === 'mcp';
inTurn = !mcp;
const folder = verb ? positionals[1] : positionals[0];
if (values.help || (!folder && verb !== 'init') || positionals.length > (verb ? 2 : 1)) {
  write(values.help ? process.stdout : process.stderr, `${USAGE}\n`);
  await finish(values.help ? 0 : 2);
}
// CI never writes the folder, so the flags that do are a usage error, said before anything opens.
const ci = !!values.ci || verb === 'eval' || verb === 'proof' || verb === 'triage';
if (values.ci && mcp) await usageError('--ci goes with command lines, not with mcp: an MCP client already only proposes');
if (ci) for (const flag of ['save', 'save-anyway', 'new', 'from']) if (values[flag]) await usageError(`--${flag} writes the folder, which ${verb ?? '--ci'} never does; leave it out`);
// A flag of one command, given to another, would change nothing and look as if it had.
for (const [flag, owner] of [['against', 'proof'], ['allow-missing', 'proof'], ['force', 'init']]) {
  if (values[flag] !== undefined && verb !== owner) await usageError(`--${flag} belongs to stemma ${owner === 'init' ? 'init --ci' : owner}, and ${verb ? `stemma ${verb}` : 'a run of command lines'} does not use it; leave it out`);
}

if (verb === 'triage') for (const flag of ['eval', 'script', 'out']) if (values[flag] !== undefined) await usageError(`--${flag} goes with command lines, and stemma triage runs none and writes nothing; leave it out`);

/** Run one of the CI verbs and exit: 0, 1 when an eval case failed or a font that triage looks at does not open, 2 for a usage error (a folder that is missing or no project included). */
async function runVerb() {
  try {
    if (verb === 'init') {
      if (!values.ci) await usageError('init writes a CI workflow; say stemma init --ci [DIR]');
      const r = await initCi(folder ?? '.', { force: !!values.force, onOpened: (problems, path) => tellFound(problems, path) });
      if (values.json) write(process.stdout, `${JSON.stringify(r)}\n`);
      else say(`wrote ${oneLine(r.wrote)}\n${r.fonts.map((f) => `  ${oneLine(f.path)}: check --strict, evals, export otf ttf${f.variable ? ' variable' : ''}, proof`).join('\n')}\nStemma pinned to ${r.stemmaRef}; pushes to ${r.branch} run it.\nRead it, change what you like, and commit it.`);
      for (const note of r.notes) tell(`stemma: ${note}`);
      await finish(0);
    }
    if (verb === 'eval') {
      const r = await runProjectEvals(folder, { out: values.out ?? null, onOpened: (problems) => tellFound(problems) });
      if (values.json) for (const x of r.results) write(process.stdout, `${JSON.stringify(x)}\n`);
      else {
        // A failure can run over several lines; each stays indented, so a case's own words never stand where the summary does.
        for (const x of r.results) if (!x.pass) say([`FAIL ${oneLine(x.id)} (${oneLine(x.file)})`, ...x.failures.map((f) => printable(f).replaceAll('\n', '\n    '))].join('\n  '));
        say(r.cases ? `Project evals: ${r.cases - r.failed}/${r.cases} pass` : `Project evals: no cases in ${folder}/eval/cases; add one as eval/cases/NAME.json`);
      }
      for (const p of r.exported) tell(`wrote ${p}`);
      await finish(r.failed ? 1 : 0);
    }
    if (verb === 'triage') {
      const r = await triage(folder);
      if (values.json) write(process.stdout, `${JSON.stringify(r)}\n`);
      else say(triageText(r));
      await finish(r.opens ? 0 : 1);
    }
    if (!values.against) await usageError('proof needs the folder to compare with: --against BASE.stemma (a second checkout, of the base branch)');
    const r = await proofAgainst({ folder, against: values.against, out: values.out ?? 'proof', allowMissing: !!values['allow-missing'], onOpened: (problems, opened) => tellFound(problems, opened === folder ? '' : opened) });
    if (values.json) write(process.stdout, `${JSON.stringify(r)}\n`);
    else if (r.hasBase) say(`${r.changed.length} of ${r.compared} glyph drawings differ from ${values.against}; see ${r.index}`);
    else say(`no project at ${values.against}, so the font is taken as new: ${r.changed.length} glyph drawings added; see ${r.index}`);
    await finish(0);
  } catch (err) {
    tell(`stemma: ${/** @type {any} */ (err).message}`);
    await finish(2);
  }
}
if (verb && !mcp) await runVerb();

/** Print a result as the app's command box does, or as one JSON line. @param {string} line @param {any} r @param {string | null} error */
function show(line, r, error) {
  line = commandEcho(line);
  if (values.json) { write(process.stdout, `${JSON.stringify(error ? { line, error } : { line, result: r ?? null })}\n`); return; }
  if (error) { tell(`✗ ${line}\n  ${error}`); return; }
  if (r == null) return;
  if (typeof r === 'string') say(r);
  else write(process.stdout, `${printableJson(r)}\n`);
}

// The script is read before the folder is opened, so a missing one is a usage error that touches nothing.
// So is a script of a format newer than this Stemma reads: its marks would be taken for comments, and an act held for review applied.
/** @type {string[]} */
let scriptLines = [];
/** The format a script's header gives, or null without one. @type {number | null} */
let scriptFormat = null;
if (values.script && !mcp) {
  try { scriptLines = (await readFile(values.script, 'utf8')).split('\n'); } catch (err) { await usageError(`--script ${values.script}: ${/** @type {any} */ (err).code === 'ENOENT' ? 'no such file' : /** @type {Error} */ (err).message}`); }
  try { scriptFormat = readScriptHeader(scriptLines.join('\n'))?.format ?? null; } catch (err) { await usageError(`--script ${values.script}: ${/** @type {Error} */ (err).message}`); }
}

// What an open found that the MCP client has not been told yet: the folder's first open, and each time a save reads it again.
/** @type {{ problems: import('../src/store/openingReport.js').OpeningProblem[], imported: boolean }[]} */
let untold = [];
/** @param {import('../src/store/openingReport.js').OpeningProblem[]} problems @param {boolean} [imported] the open brought the font in with --from */
const foundOnOpen = (problems, imported = false) => {
  // Said in every mode, on stderr: stdout holds only results (--json) and protocol messages (mcp).
  tellFound(problems);
  if (!mcp) return;
  // One the folder still has is told once, with the later open. One it no longer has stays: a save may have written
  // the font without it, or it was in the file --from read.
  const again = new Set(problems.map((p) => JSON.stringify(p)));
  untold = [...untold.map((o) => ({ ...o, problems: o.problems.filter((p) => !again.has(JSON.stringify(p))) })), { problems, imported }];
};

let host;
try {
  host = await openHost({ folder, from: values.from ?? null, family: values.new ?? null, surface: mcp ? 'mcp' : 'claude-code', caller: mcp ? 'mcp' : ci ? 'ci' : 'shell', out: values.out ?? process.cwd(), onSlowKeep: () => tell('stemma: comparing the files on disk with what this save writes, once for each open, to keep what it would lose.'), onStopped: (text) => tell(`stemma: ${oneLine(text)}`), onReread: (problems) => foundOnOpen(problems) });
} catch (err) {
  tell(`stemma: ${/** @type {any} */ (err).message}`);
  await finish(2);
}
if (!values.json && !mcp) tell(`${oneLine(host.opened.opened)}: ${host.opened.glyphs} glyphs, masters ${host.opened.masters.map(oneLine).join(', ')}${host.opened.created ? ` (made ${host.folder})` : ''}`);
foundOnOpen(host.opened.problems, !!values.from);

/**
 * The lines of a stream, ended by a line feed with or without a carriage return before it, as --script reads its file.
 * node:readline also ends one at U+2028, U+2029 and a lone carriage return, which a quoted name or an MCP message may hold.
 * @param {NodeJS.ReadStream} input
 */
async function* linesOf(input) {
  let rest = '';
  for await (const chunk of input.setEncoding('utf8')) {
    const parts = String(chunk).split('\n');
    parts[0] = rest + parts[0];
    rest = /** @type {string} */ (parts.pop());
    for (const line of parts) yield line.replace(/\r$/, '');
  }
  if (rest) yield rest.replace(/\r$/, '');
}

if (mcp) {
  // One process, one session: $c and $p handles last as long as the server. An MCP host has no canvas, so
  // it also gets picture, a PNG of a glyph (src/doors/pictureTool.js); the chat's tool list does not.
  const server = createMcpServer({ session: host.session, tools: createModelTools(registry), extraTools: [createPictureTool()], log: tell, notices: () => untold.splice(0).flatMap((o) => problemsForClient(o.problems, o) ?? []) });
  const answer = async (/** @type {string} */ line) => {
    const out = await server.handleLine(line);
    if (out) write(process.stdout, `${out}\n`);
  };
  // With nobody to answer, the server ends as it does when its stdin closes.
  process.stdout.on('error', () => { process.exitCode = 1; process.stdin.destroy(); });
  /** The lines not answered yet. @type {Set<Promise<void>>} */
  const answers = new Set();
  try { for await (const line of linesOf(process.stdin)) { const a = answer(line).finally(() => answers.delete(a)); answers.add(a); } } catch (err) { if (/** @type {any} */ (err).code !== 'ERR_STREAM_PREMATURE_CLOSE') throw err; }
  await Promise.all(answers); // a save still running when the client left decides what is said here
  const { unsaved, stopped } = host.folderState();
  if (stopped) tell(`stemma mcp: a save did not finish, so not all changes are in ${host.folder}; the rest were dropped.`);
  else if (unsaved) tell('stemma mcp: unsaved changes were dropped; an MCP client saves with project action save.');
} else {
  let failed = false;
  /** Run one line and print what it returned. @param {string} line @param {{ replay?: boolean }} [opts] */
  const one = async (line, opts = {}) => {
    if (!line.trim()) return;
    try { show(line, await host.run(line, opts), null); } catch (err) { failed = true; show(line, null, String(/** @type {any} */ (err)?.message ?? err)); }
  };
  /** Run a script's line. Format 1 was written while every caller was judged as the agent is now, so each act runs under that row, as in replayScript. @param {string} line @param {number | null} format */
  const scripted = async (line, format) => {
    // A text whose header names a format is a saved script, and its lines are a replay's (runCommand); without one they are live.
    const replay = format !== null;
    if (format === 1 && line.trim() && !line.trim().startsWith('#')) await host.run('# by agent', { replay });
    await one(line, { replay });
  };
  const given = values.eval ?? [];
  if (given.length || scriptLines.length) {
    for (const l of given) await one(l);
    for (const l of scriptLines) await scripted(l, scriptFormat);
  }
  else if (process.stdin.isTTY) {
    await written; // the prompt writes to the terminal itself; waited for first, since a line typed before the loop below reads would be lost
    const rl = createInterface({ input: process.stdin, output: process.stdout, prompt: 'stemma> ' });
    rl.prompt();
    // At the prompt a mistyped line is answered and retyped, so it does not hold back --save at the end.
    for await (const l of rl) { if (/^(exit|quit)$/.test(l.trim())) break; await one(l); failed = false; await written; rl.prompt(); }
    rl.close();
  } else {
    // A script can be piped in too: its first line that is not blank says its format.
    /** @type {number | null | undefined} */
    let format;
    for await (const l of linesOf(process.stdin)) {
      if (format === undefined && l.trim()) {
        try { format = readScriptHeader(l)?.format ?? null; } catch (err) { tell(`stemma: ${/** @type {Error} */ (err).message}`); await finish(2); }
      }
      await scripted(l, format ?? null);
    }
  }
  const skipped = values.save && !values['save-anyway'] && failed;
  if (values['save-anyway'] || (values.save && !failed)) await one('save');
  const { unsaved, stopped, wrote } = host.folderState();
  if (skipped) tell(`stemma: --save skipped because a line failed, so ${!stopped && !wrote ? `nothing in ${host.folder} was written` : unsaved ? `not all changes are in ${host.folder}` : `it wrote nothing more to ${host.folder}`}; fix it and run again, or use --save-anyway.`);
  else if (stopped) tell(`stemma: a save did not finish, so not all changes are in ${host.folder}; make sure it can be written, and run again.`);
  else if (!ci && unsaved) tell(`stemma: unsaved changes in ${host.folder} were not written; add a save line or --save.`);
  for (const p of host.exported) tell(`wrote ${p}`);
  await finish(failed ? 1 : 0);
}
