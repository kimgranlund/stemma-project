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
//
// The shell acts as the shell caller (src/core/policy.js: everything direct, like the designer at the
// keyboard); an MCP client as the mcp caller, whose edits and exports are proposals; --ci as the ci caller,
// which is refused whatever would change the font or its folder, and whose export writes into --out. Past making a new folder, nothing is written to
// the folder until a save (a `save` line, or --save at the end; --save is skipped when a line failed, unless
// --save-anyway). Exit status: 0; 1 when a line failed; 2 for a usage error (an unknown flag, a missing script).

import { parseArgs } from 'node:util';
import { readFile } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import { commandEcho } from '../src/agent/cli.js';
import { openHost } from './host.mjs';
import { oneLine, printable, printableJson, problemLines } from './terminal.mjs';
import { initCi, runProjectEvals, proofAgainst, WORKFLOW_PATH } from './ci.mjs';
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
  stemma proof FOLDER.stemma --against BASE.stemma [--out DIR] [--json]

Lines come from -e, then --script, then stdin; with none and a terminal, a prompt.
A line is a Stemma command: help lists them, man <op or command> explains one.
Nothing is written to the folder until a save line or --save; --save is skipped
when a line failed, and --save-anyway saves regardless.
--ci runs every line as CI: it reads, checks (check all --strict fails on any
warning) and exports into --out, and is refused whatever would change the font.
An export that builds only some of its fonts fails under --ci and writes none.
eval and proof run as CI too; none of the three writes the .stemma folder.
What an eval case exports goes into --out, or a temporary folder without it.`;

/** Print a text for a person on stdout, safe for a terminal. @param {string} text */
const say = (text) => process.stdout.write(`${printable(text)}\n`);
/** The same on stderr, which holds everything that is not a result. @param {string} text */
const tell = (text) => process.stderr.write(`${printable(text)}\n`);
/** Say on stderr what opening a folder found; where names the folder when a command can open several. @param {import('../src/store/openingReport.js').OpeningProblem[]} problems @param {string} [where] */
const tellFound = (problems, where = '') => { for (const line of problemLines(problems)) tell(`stemma: ${where && `${oneLine(where)}: `}${line}`); };

/** Print why, then the usage, and exit 2. @param {string} why @returns {never} */
function usageError(why) {
  tell(`stemma: ${why}\n${USAGE}`);
  process.exit(2);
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
      force: { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
    },
  });
} catch (err) { usageError(/** @type {Error} */ (err).message); }
const { values, positionals } = parsed;

// A first word that is no .stemma folder names what to do, as mcp does.
const verb = ['mcp', 'init', 'eval', 'proof'].includes(positionals[0]) ? positionals[0] : null;
const mcp = verb === 'mcp';
const folder = verb ? positionals[1] : positionals[0];
if (values.help || (!folder && verb !== 'init') || positionals.length > (verb ? 2 : 1)) {
  (values.help ? console.log : console.error)(USAGE);
  process.exit(values.help ? 0 : 2);
}
// CI never writes the folder, so the flags that do are a usage error, said before anything opens.
const ci = !!values.ci || verb === 'eval' || verb === 'proof';
if (values.ci && mcp) usageError('--ci goes with command lines, not with mcp: an MCP client already only proposes');
if (ci) for (const flag of ['save', 'save-anyway', 'new', 'from']) if (values[flag]) usageError(`--${flag} writes the folder, which ${verb ?? '--ci'} never does; leave it out`);

/** Run one of the CI verbs and exit: 0, 1 when an eval case failed, 2 for a usage error (a folder that is missing or no project included). */
async function runVerb() {
  try {
    if (verb === 'init') {
      if (!values.ci) usageError('init writes a CI workflow; say stemma init --ci [DIR]');
      const r = await initCi(folder ?? '.', { force: !!values.force, onOpened: (problems, path) => tellFound(problems, path) });
      if (values.json) process.stdout.write(`${JSON.stringify(r)}\n`);
      else say(`wrote ${oneLine(r.wrote)}\n${r.fonts.map((f) => `  ${oneLine(f.path)}: check --strict, evals, export otf ttf${f.variable ? ' variable' : ''}, proof`).join('\n')}\nStemma pinned to ${r.stemmaRef}; pushes to ${r.branch} run it.\nRead it, change what you like, and commit it.`);
      for (const note of r.notes) tell(`stemma: ${note}`);
      process.exit(0);
    }
    if (verb === 'eval') {
      const r = await runProjectEvals(folder, { out: values.out ?? null, onOpened: (problems) => tellFound(problems) });
      if (values.json) for (const x of r.results) process.stdout.write(`${JSON.stringify(x)}\n`);
      else {
        // A failure can run over several lines; each stays indented, so a case's own words never stand where the summary does.
        for (const x of r.results) if (!x.pass) say([`FAIL ${oneLine(x.id)} (${oneLine(x.file)})`, ...x.failures.map((f) => printable(f).replaceAll('\n', '\n    '))].join('\n  '));
        say(r.cases ? `Project evals: ${r.cases - r.failed}/${r.cases} pass` : `Project evals: no cases in ${folder}/eval/cases; add one as eval/cases/NAME.json`);
      }
      for (const p of r.exported) tell(`wrote ${p}`);
      process.exit(r.failed ? 1 : 0);
    }
    if (!values.against) usageError('proof needs the folder to compare with: --against BASE.stemma (a second checkout, of the base branch)');
    const r = await proofAgainst({ folder, against: values.against, out: values.out ?? 'proof', onOpened: (problems, opened) => tellFound(problems, opened === folder ? '' : opened) });
    if (values.json) process.stdout.write(`${JSON.stringify(r)}\n`);
    else say(`${r.changed.length} of ${r.compared} glyph drawings differ from ${values.against}; see ${r.index}`);
    process.exit(0);
  } catch (err) {
    tell(`stemma: ${/** @type {any} */ (err).message}`);
    process.exit(2);
  }
}
if (verb && !mcp) await runVerb();

/** Print a result as the app's command box does, or as one JSON line. @param {string} line @param {any} r @param {string | null} error */
function show(line, r, error) {
  line = commandEcho(line);
  if (values.json) { process.stdout.write(`${JSON.stringify(error ? { line, error } : { line, result: r ?? null })}\n`); return; }
  if (error) { tell(`✗ ${line}\n  ${error}`); return; }
  if (r == null) return;
  if (typeof r === 'string') say(r);
  else process.stdout.write(`${printableJson(r)}\n`);
}

// The script is read before the folder is opened, so a missing one is a usage error that touches nothing.
/** @type {string[]} */
let scriptLines = [];
if (values.script && !mcp) {
  try { scriptLines = (await readFile(values.script, 'utf8')).split('\n'); } catch (err) { usageError(`--script ${values.script}: ${/** @type {any} */ (err).code === 'ENOENT' ? 'no such file' : /** @type {Error} */ (err).message}`); }
}

let host;
try {
  host = await openHost({ folder, from: values.from ?? null, family: values.new ?? null, surface: mcp ? 'mcp' : 'claude-code', caller: mcp ? 'mcp' : ci ? 'ci' : 'shell', out: values.out ?? process.cwd() });
} catch (err) {
  tell(`stemma: ${/** @type {any} */ (err).message}`);
  process.exit(2);
}
if (!values.json && !mcp) tell(`${oneLine(host.opened.opened)}: ${host.opened.glyphs} glyphs, masters ${host.opened.masters.map(oneLine).join(', ')}${host.opened.created ? ` (made ${host.folder})` : ''}`);
// Said in every mode, on stderr: stdout holds only results (--json) and protocol messages (mcp).
tellFound(host.opened.problems);

if (mcp) {
  // One process, one session: $c and $p handles last as long as the server. An MCP host has no canvas, so
  // it also gets picture, a PNG of a glyph (src/doors/pictureTool.js); the chat's tool list does not.
  const server = createMcpServer({ session: host.session, tools: createModelTools(registry), extraTools: [createPictureTool()], log: tell });
  const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
  rl.on('line', async (line) => {
    const out = await server.handleLine(line);
    if (out) process.stdout.write(`${out}\n`);
  });
  rl.on('close', () => {
    if (host.files.dirty()) tell('stemma mcp: unsaved changes were dropped; an MCP client saves with project action save.');
  });
} else {
  let failed = false;
  /** Run one line and print what it returned. @param {string} line */
  const one = async (line) => {
    if (!line.trim()) return;
    try { show(line, await host.run(line), null); } catch (err) { failed = true; show(line, null, String(/** @type {any} */ (err)?.message ?? err)); }
  };
  const lines = [...(values.eval ?? [])];
  lines.push(...scriptLines);
  if (lines.length) for (const l of lines) await one(l);
  else if (process.stdin.isTTY) {
    const rl = createInterface({ input: process.stdin, output: process.stdout, prompt: 'stemma> ' });
    rl.prompt();
    // At the prompt a mistyped line is answered and retyped, so it does not hold back --save at the end.
    for await (const l of rl) { if (/^(exit|quit)$/.test(l.trim())) break; await one(l); failed = false; rl.prompt(); }
    rl.close();
  } else {
    for await (const l of createInterface({ input: process.stdin, crlfDelay: Infinity })) await one(l);
  }
  const skipped = values.save && !values['save-anyway'] && failed;
  if (values['save-anyway'] || (values.save && !failed)) await one('save');
  if (skipped) tell(`stemma: --save skipped because a line failed, so nothing in ${host.folder} was written; fix it and run again, or use --save-anyway.`);
  else if (!ci && host.files.dirty()) tell(`stemma: unsaved changes in ${host.folder} were not written; add a save line or --save.`);
  for (const p of host.exported) tell(`wrote ${p}`);
  process.exit(failed ? 1 : 0);
}
