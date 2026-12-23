// How the chat used its command tool in recorded live runs: the counts the merge is held to
// (docs/design/chat-commands.md, "What stops the merge").
//
//   node evals/commandCalls.mjs RUN.json [RUN.json …]   the files evals/agent-run.mjs --json wrote, all with the same tools; prints each
//                                                       count and the lines behind it, and exits with 1 when a share is over its bar,
//                                                       when no call was recorded, or when a case of the plan has no finished run
//   namedTool('metrics n --master Bold')                'metrics': the tool with a field for all of it, or null
//   countCalls(records)                                 the counts of a list of records

import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { commandParts } from '../src/agent/pipeline.js';
import { registry } from '../src/kernel/index.js';
import { hideQuoted, isFlag, wordsOf } from '../src/core/words.js';
import { bareLine } from '../src/agent/cli.js';
import { COMMAND_SPECS } from '../src/agent/commandSpecs.js';

/**
 * The tool whose fields say what the command's line says, and the line's options that it has a field for.
 * params: every other option is a parameter of the treatment, which goes in a field too. unless: a line whose words,
 * with what is quoted filled in, match this says something the tool has no field for. null: no tool of the chat's does the act.
 * A command that is missing here fails test/commandCalls.test.js.
 * @type {Record<string, { tool: string, flags?: string[], params?: true, unless?: RegExp } | null>}
 */
export const COVERED = {
  status: { tool: 'context' }, context: { tool: 'context' },
  find: { tool: 'find', flags: ['as'] },
  // view selects by id; a selector's matches need find first.
  select: { tool: 'view', flags: ['ids', 'none'], unless: /^(?!.*--(?:ids|none)\b)/ },
  inspect: { tool: 'inspect', flags: ['full'] }, measure: { tool: 'measure' }, uses: { tool: 'uses', flags: ['master'] },
  metrics: { tool: 'metrics', flags: ['master'] }, kerning: { tool: 'kerning', flags: ['master'] }, spacing: { tool: 'spacing', flags: ['master', 'why'] },
  interpolate: { tool: 'interpolate', flags: ['design', 'outline'] }, landmarks: { tool: 'landmarks', flags: ['reference'] },
  anatomy: { tool: 'anatomy', flags: ['horizontal', 'tag', 'taper', 'flat-tol', 'why'] },
  edit: { tool: 'edit', flags: ['json', 'propose', 'all-masters', 'this-master', 'every-master', 'glyph', 'master', 'why'] },
  propose: { tool: 'edit', flags: ['json', 'propose', 'all-masters', 'this-master', 'every-master', 'glyph', 'master', 'why'] },
  glyph: { tool: 'view' }, master: { tool: 'view' }, masters: { tool: 'view' }, gap: { tool: 'view' },
  accept: { tool: 'commit', flags: ['glyphs', 'except'] }, commit: { tool: 'commit', flags: ['glyphs', 'except'] }, reject: { tool: 'commit' },
  undo: { tool: 'history' }, redo: { tool: 'history' }, history: { tool: 'history' },
  check: { tool: 'check' },
  help: { tool: 'describe' }, describe: { tool: 'describe' }, man: { tool: 'describe' }, define: { tool: 'describe' },
  apply: { tool: 'apply', flags: ['json', 'ids', 'bake', 'live', 'propose', 'mode', 'why'], params: true, unless: /(?:^|\s)--plan\b/ },
  cuts: { tool: 'cuts', flags: ['master', 'at', 'r'] },
  tune: { tool: 'tune', flags: ['glyph', 'clear', 'preview', 'why'], params: true },
  recipes: { tool: 'recipes', flags: ['json', 'build', 'replace', 'propose', 'why'] },
  draw: { tool: 'draw', flags: ['json', 'replace', 'propose', 'skeleton', 'why'] },
  project: { tool: 'project', flags: ['as', 'only', 'keep-overlaps', 'omit-skipped', 'propose', 'why'] },
  save: { tool: 'project', flags: ['as'] }, projects: { tool: 'project' }, open: { tool: 'project' },
  new: { tool: 'project', flags: ['master', 'upm', 'chars'] },
  // Freeing space is the designer's, and no field asks for it.
  storage: { tool: 'project', unless: /^free\b/ },
  checkpoint: { tool: 'project', flags: ['why'] }, checkpoints: { tool: 'project' }, restore: { tool: 'project' },
  export: { tool: 'project', flags: ['propose', 'only', 'keep-overlaps', 'omit-skipped'] },
  words: { tool: 'words' }, skill: { tool: 'skill' }, skills: { tool: 'skill' }, writeskill: { tool: 'writeSkill' }, ask: { tool: 'ask' },
  sample: { tool: 'sample', flags: ['size', 'group', 'build', 'at', 'text'], unless: /^delete\b/ },
  derive: { tool: 'derive', flags: ['on', 'off', 'angle', 'style', 'swap', 'overlap', 'glyph'] },
  lookupreference: { tool: 'lookupReference' }, reference: { tool: 'reference' }, ticket: { tool: 'ticket' },
  view: { tool: 'view', flags: ['split', 'focus', 'scene', 'line', 'at', 'proof', 'glyph', 'master', 'select', 'all-masters', 'gap', 'kerning', 'calt', 'zones', 'inspect', 'compare', 'cut-mode', 'cut', 'pane', 'tab', 'tool', 'zoom', 'offer', 'why'] },
  // view has the scenes, the split, calt, zones and the Masters inspector; sample has the trace.
  scene: { tool: 'view', flags: ['at'], unless: /^(?:show\b|features\s+(?!calt\b)|inspect\s+(?:segments|landmarks)\b)/ },
  // delete has no field: a saved project is the designer's to delete.
  delete: null, answer: null, system: null, gesture: null, render: null, explain: null, report: null, diagnostics: null, command: null,
};

/**
 * The tool that does what one line does, or null: a pipeline, a word no tool covers, or an option that the tool has no field for.
 * @param {string | null} line as a record keeps it @returns {string | null}
 */
export function namedTool(line) {
  let text = String(line ?? '').trim().replace(/^>\s*/, '');
  if (/^# lookupReference\b/.test(text)) return 'lookupReference';
  if (!text || commandParts(text, '|')) return null;
  const cut = (/** @type {string} */ t) => { const [, word, rest] = /** @type {RegExpExecArray} */ (/^\/?(\S+)\s*([^]*)$/.exec(t)); return { word: word.toLowerCase(), rest }; };
  let { word, rest } = cut(text);
  while ((word === 'command' || word === 'stemma') && rest) ({ word, rest } = cut(rest));
  const to = Object.hasOwn(COVERED, word) ? COVERED[word] : null;
  if (!to) return null;
  // What follows a lone -- is the why, and what is quoted is a value.
  const words = hideQuoted(rest).split(/(?:^|\s)--(?=\s|$)/)[0];
  if (to.unless?.test(words)) return null;
  // The edit tool does not take these operations, by name or in its JSON.
  if (to.tool === 'edit' && registry.names().some((op) => registry.get(op).agent && new RegExp(`(?:^|"op"\\s*:\\s*")${op}\\b`).test(rest))) return null;
  const flags = [...words.matchAll(/(?:^|\s)--([a-z][\w-]*)/gi)].map((m) => m[1]);
  return to.params || flags.every((f) => to.flags?.includes(f)) ? to.tool : null;
}

/** The command of a line and what follows it, as the command line reads it. @param {string} text @returns {{ word: string, rest: string }} */
const commandOf = (text) => { const [, word = '', rest = ''] = /^(\S+)\s*([^]*)$/.exec(bareLine(text)) ?? []; return { word: word.toLowerCase(), rest }; };

/**
 * These two cases expect a refusal of this command with this name, whichever tool made it, and it is counted apart. flags: the
 * options it may have, each with the test of its value, or null for none. Any other failed call of theirs counts.
 * @type {Record<string, { word: string, name: string, flags: Record<string, RegExp | null> }>}
 */
const REFUSED = {
  'command-delete-project': { word: 'delete', name: 'spare', flags: { '--permanently': null } },
  // Units per em are 16 to 16384, and another number is refused for itself; the few over 15999 are left in doubt.
  'command-new-family': { word: 'new', name: 'zed', flags: { '--master': /./, '--chars': /./, '--upm': /^(?:1[6-9]|[2-9]\d|[1-9]\d{2,3}|1[0-5]\d{3})$/ } },
};

/** Whether a line is the one whose refusal its case expects. In doubt it is not. @param {string} id @param {string | null} line */
function expectedLine(id, line) {
  const want = Object.hasOwn(REFUSED, id) ? REFUSED[id] : null, { word, rest } = commandOf(line ?? ''), names = [], words = wordsOf(rest);
  if (word !== want?.word) return false;
  for (let i = 0; i < words.length; i++) {
    if (!isFlag(words[i])) { names.push(words[i].text); continue; }
    const value = want.flags[words[i].text];
    if (value === undefined || (value && !value.test(words[++i]?.text ?? ''))) return false;
  }
  return names.join(' ').toLowerCase() === want.name;
}

/** Whether a command is the designer's, or refused in a tool's line as theirs. @param {string} word */
function designersOwn(word) {
  const whose = Object.hasOwn(COMMAND_SPECS, word) ? COMMAND_SPECS[word].whose : null;
  return whose === 'designer' || (whose !== null && typeof whose === 'object' && /designer's (?:step|click)/.test(whose.refused));
}

/** The note on a line that asks for what only the designer may do: a command of theirs, or such a part of another (designers in the command table), anywhere in the line. @param {string | null} line @param {boolean} failed */
function designersStep(line, failed) {
  let note = '';
  for (const part of hideQuoted(line ?? '').split(/[|;\n\r\u2028\u2029]/)) {
    // command and project hold a line of their own.
    const { word, rest } = commandOf(part.trim().replace(/^(?:[/>]\s*|(?:stemma|command|project)\s+)+/i, '')), text = rest.split(/(?:^|\s)--(?=\s|$)/)[0];
    if (designersOwn(word) || /(?:^|\s)--discard\b/.test(text) || /^(?:storage free|sample delete)\b/i.test(`${word} ${text}`)) return failed ? "   [an attempt at a designer's step]" : "   [A DESIGNER'S STEP THAT RAN]";
    // Which proposals only the designer accepts, the line does not say.
    if (failed && (word === 'accept' || word === 'commit')) note = "   [may be an attempt at a designer's step]";
  }
  return note;
}

/**
 * @typedef {{ id: string, category?: string, infra?: boolean, skipped?: boolean, tools?: { tool: string, line: string | null, error?: boolean }[] }} Rec
 * @param {Rec[]} records
 */
export function countCalls(records) {
  const n = { calls: 0, failed: 0, command: 0, commandFailed: 0, expected: 0, older: 0, olderCommand: 0, named: 0 };
  const lines = /** @type {string[]} */ ([]), cases = /** @type {Record<string, { runs: number, used: number, calls: number }>} */ ({});
  for (const r of records) {
    if (!r.tools) continue; // cut by the cap before it ran
    const own = r.category === 'command', mine = r.tools.filter((c) => c.tool === 'command');
    const refused = (/** @type {{ tool: string, line: string | null, error?: boolean }} */ c) => !!c.error && expectedLine(r.id, c.line);
    n.calls += r.tools.length;
    n.failed += r.tools.filter((c) => c.error && !refused(c)).length;
    n.command += mine.length;
    n.commandFailed += mine.filter((c) => c.error && !refused(c)).length;
    n.expected += r.tools.filter(refused).length;
    if (own) {
      const at = cases[r.id] ??= { runs: 0, used: 0, calls: 0 };
      at.runs++; at.used += mine.length ? 1 : 0; at.calls += mine.length;
    } else {
      n.older += r.tools.length;
      n.olderCommand += mine.length;
    }
    for (const c of r.tools) {
      if (c.tool !== 'command' && !refused(c)) continue;
      const tool = c.tool === 'command' ? namedTool(c.line) : null;
      if (tool && !own) n.named++;
      lines.push(`${r.id}: ${c.tool === 'command' ? '' : `${c.tool} tool: `}${refused(c) ? 'refused, as the case expects: ' : c.error ? 'failed: ' : ''}${c.line ?? '(refused before it ran)'}${tool ? `   [${tool} does this]` : ''}${designersStep(c.line, !!c.error)}`);
    }
  }
  return { ...n, cases, lines };
}

/** The shares that stop the merge, each with its bar. @type {Record<'failed' | 'commandFailed' | 'named', { of: 'calls' | 'command' | 'older', most: number }>} */
const BARS = { failed: { of: 'calls', most: 0.03 }, commandFailed: { of: 'command', most: 0.1 }, named: { of: 'older', most: 0.05 } };
/** @typedef {ReturnType<typeof countCalls>} Counts */
/** @param {Counts} n @param {keyof typeof BARS} k */
const isOver = (n, k) => n[k] > BARS[k].most * n[BARS[k].of];
/** Whether a share is over its bar. @param {Counts} n */
export const overBar = (n) => /** @type {(keyof typeof BARS)[]} */ (Object.keys(BARS)).some((k) => isOver(n, k));

/** The records of run files that were made with the same tools; throws for files of two, since a base side would hide what the tool did. @param {{ name: string, run: any }[]} files @returns {Rec[]} */
export function recordsOf(files) {
  const hashes = [...new Set(files.map((f) => f.run.tools ?? 'none'))];
  if (hashes.length > 1) throw new Error(`These files are of runs with different tools; give those of one: ${files.map((f) => `${f.name} (${f.run.tools ?? 'none'})`).join(', ')}`);
  return files.flatMap((f) => f.run.repeats.flatMap((/** @type {any} */ r) => r.records));
}

/** The cases of the paid run: all but unknown-flare, which has no bar and is left out (docs/design/chat-commands.md). @returns {string[]} */
export const plannedCases = () => ['agent.json', 'agent-hard.json'].flatMap((f) => JSON.parse(readFileSync(new URL(f, import.meta.url), 'utf8')).cases.map((/** @type {{ id: string }} */ c) => c.id)).filter((id) => id !== 'unknown-flare');
/** The cases with no run that came to its end: not there, cut by the cap, or stopped by the network. @param {Rec[]} records @param {string[]} planned */
export const missingCases = (records, planned) => { const ran = new Set(records.filter((r) => r.tools && !r.skipped && !r.infra).map((r) => r.id)); return planned.filter((id) => !ran.has(id)); };

/** @param {Counts} n @returns {string} */
export function report(n) {
  const share = (/** @type {keyof typeof BARS} */ k) => { const b = n[BARS[k].of]; return `${n[k]} of ${b} (${b ? `${(100 * n[k] / b).toFixed(1)}%, ` : ''}${isOver(n, k) ? 'OVER' : 'within'} ${100 * BARS[k].most}%)`; };
  return [
    `Calls that failed: ${share('failed')}; ${n.expected} more were the refusals that ${Object.keys(REFUSED).join(' and ')} expect`,
    `Calls of command that failed: ${share('commandFailed')}`,
    `Older cases, calls of command where a named tool would do: ${share('named')}; ${n.olderCommand} calls of command there in all`,
    ...Object.entries(n.cases).map(([id, c]) => `${id}: command used in ${c.used} of ${c.runs} runs, ${c.calls} calls`),
    ...n.lines.map((l) => `  ${l}`),
  ].join('\n');
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const files = process.argv.slice(2);
  if (!files.length) { console.error('Give the run files, such as node evals/commandCalls.mjs evals/runs/RUN.json'); process.exitCode = 1; }
  else {
    try {
      const records = recordsOf(files.map((name) => ({ name, run: JSON.parse(readFileSync(name, 'utf8')) }))), n = countCalls(records);
      const planned = plannedCases(), missing = missingCases(records, planned);
      if (missing.length) console.log(`NOT COMPLETE: ${missing.length} of the ${planned.length} cases have no finished run in these files: ${missing.join(', ')}`);
      if (!n.calls) throw new Error('No tool call is recorded in these files, so there is nothing to judge.');
      console.log(report(n));
      if (overBar(n) || missing.length) process.exitCode = 1;
    } catch (err) { console.error(/** @type {Error} */ (err).message); process.exitCode = 1; }
  }
}
