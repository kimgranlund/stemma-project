// The command table's declarations: for each CLI command, what kind of act it is, the flags it
// takes, whether a replay runs it again, and whether it returns a result set. runCommand reads
// it to refuse an unknown flag before anything runs and to decide what the session script
// replays; the pipe tokenizer, --plan, completion and man read it later (docs/design/cli-ideas.md).
//
//   find: { effect: 'read', flags: { as: 'value' }, returnsSet: true }
//   apply: { effect: 'edit', flags: { ids: 'value', bake: 'bool', ... }, params: true }
//
// effect      read: reads the font or the session and changes neither
//             view: changes only what the page shows (scene, glyph in view, selection)
//             edit: changes the font, directly or as a proposal
//             file: acts on the project store (save, open, export, checkpoints)
//             browser: acts in the page outside the font (a form, a download); never replayed
//             help: prints documentation
// flags       name -> 'bool' (takes no value) or 'value' (takes the next word); the -- why is not a flag
// params      true when other --name value pairs are the command's own parameters (a treatment's depth)
// once        (tokens, session, cmd) -> why the line must not run again on replay, or null
// returnsSet  true when the result is a named set ($c1) a later command can take
// alias       the command this one spells another way; it shares that command's declaration
// freeText    true when its words are prose or proof text: a line it starts is never split into stages
// takesSet    where a piped set ($_) goes when the stage does not name it: 'first' word or 'last' before the why
// summary     what the command does, in one line, as describe("commands") lists it; every declaration has one
// whose       whose step the command is, which every declaration says: 'anyone', whose row of the caller policy judges
//             it; 'designer', refused to any other caller by the session's methods, which also refuse a designer's step
//             inside another command (designers); or { refused: why }, which runToolLine does not run for a tool
// designers   the part of an 'anyone' command that is the designer's step, as describe("commands") names it
// guests      the part that is the designer's step for an MCP client and a web page, which work on the project that is open
// refusedNamed why runToolLine does not run it with a name after it, for a tool; alone it runs (skill)
// forms       lines that show how its words are written, for a command whose flags do not say it (test/commandSpecs.test.js runs them)
// tools       the session tools it runs (test/surfaceGate.test.js checks them against the command's code), so a
//             pipeline asks the surface about every stage before any runs (src/surfaces/)

import { plainLines } from './turnSteps.js';
import { hideQuoted } from '../core/words.js';

/** @typedef {'read' | 'view' | 'edit' | 'file' | 'browser' | 'help'} Effect */
/**
 * @typedef {object} CommandSpec
 * @property {string} [summary] what it does, in one line; only an alias has none (test/commandSpecs.test.js)
 * @property {string} [designers] the part of the command that is the designer's step
 * @property {string} [guests] the part that is the designer's step for an MCP client and a web page
 * @property {string} [refusedNamed] why a tool's line does not run it with a name after it, while alone it runs
 * @property {'anyone' | 'designer' | { refused: string }} [whose] whose step it is; only an alias has none (test/commandSpecs.test.js)
 * @property {Effect} [effect]
 * @property {Record<string, 'bool' | 'value'>} [flags]
 * @property {boolean} [params]
 * @property {(tokens: string[], session: any, cmd: string) => string | null} [once]
 * @property {(result: any, text: string) => string[]} [writes] the script lines a line that ran writes, when they are not the line itself
 * @property {boolean} [returnsSet]
 * @property {string} [alias]
 * @property {boolean} [freeText] its words are prose or proof text, so a line it starts is never split on | or ;
 * @property {'first' | 'last'} [takesSet] where the command reads a set it is piped (| passes $_): its first word, or its last before the why
 * @property {string[]} [forms] lines that show how its words are written
 * @property {string[]} [tools] the model tools the command runs, so a pipeline asks the surface about every stage before any runs
 */

/** --plan: what the line would do, kept nowhere; --json: that plan as data. runCommand reads both itself. */
const PLAN_FLAGS = /** @type {const} */ ({ plan: 'bool', json: 'bool' });

const MASTER = /** @type {const} */ ({ master: 'value' });

/** @type {Record<string, CommandSpec>} */
export const COMMAND_SPECS = {
  status: { summary: "Show the font, its masters and glyphs, what is in view, the selection, and what waits for the designer.", whose: 'anyone', tools: ['context'], effect: 'read' },
  context: { alias: 'status' },
  find: { summary: "Find the outline parts that match a selector and keep them as a named set.", whose: 'anyone', tools: ['find'], effect: 'read', flags: { as: 'value' }, returnsSet: true },
  select: { summary: "Select points and paths in the glyph in view, by id or by selector.", whose: 'anyone', tools: ['find'], effect: 'view', flags: { ids: 'value', none: 'bool' } },
  inspect: { summary: "List the stable ids and geometry of a target, a set or the selection.", whose: 'anyone', tools: ['inspect'], effect: 'read', flags: { full: 'bool' }, takesSet: 'first' },
  measure: { summary: "Take one measure, with its unit, of points, segments, paths or a set.", whose: 'anyone', tools: ['measure'], effect: 'read', takesSet: 'last' },
  uses: { summary: "List the glyphs that draw a glyph as a component, directly or through another.", whose: 'anyone', tools: ['uses'], effect: 'read', flags: MASTER },
  metrics: { summary: "Print the widths, sidebearings and bounds of any glyphs.", whose: 'anyone', tools: ['metrics'], effect: 'read', flags: MASTER },
  kerning: { summary: "Explain why a pair kerns as it does, or show a glyph's kerning groups.", whose: 'anyone', tools: ['kerning'], effect: 'read', flags: MASTER },
  spacing: { summary: "Show the links between sidebearings; spacing refresh brings linked ones up to date.", whose: 'anyone', tools: ['spacing'], effect: 'edit', flags: { ...MASTER, why: 'value' } },
  interpolate: { summary: "Measure a glyph, or a line of text, at places between the masters.", whose: 'anyone', tools: ['interpolate'], effect: 'read', flags: { design: 'bool', outline: 'bool', text: 'value', 'no-kern': 'bool' }, forms: ['interpolate n wght=500', 'interpolate --text "nn oo" wght=500'] },
  landmarks: { summary: "Show which point pairs with which across the masters, and how to mend a mismatch.", whose: 'anyone', tools: ['landmarks'], effect: 'read', flags: { reference: 'value' } },
  anatomy: { summary: "Name the parts of a glyph's outline; --tag proposes its stroke endings as tags.", whose: 'anyone', tools: ['anatomy'], effect: 'read', flags: { horizontal: 'bool', tag: 'bool', taper: 'value', 'flat-tol': 'value', why: 'value' } },
  edit: { summary: "Run operations as one undo step; propose holds them for the designer instead.", guests: 'setSystem, setSkeleton', whose: 'anyone', tools: ['edit'], effect: 'edit', flags: { ...PLAN_FLAGS, propose: 'bool', 'all-masters': 'bool', 'this-master': 'bool', 'every-master': 'bool', glyph: 'value', master: 'value', why: 'value' } },
  propose: { alias: 'edit' },
  glyph: { summary: "Bring a glyph into view.", whose: 'anyone', effect: 'view' },
  master: { summary: "Bring a master into view.", whose: 'anyone', effect: 'view' },
  gesture: { summary: "Replay a canvas drag, as the session script writes it.", whose: { refused: "a canvas drag is the designer's step; edit takes the same steps" }, effect: 'edit', flags: { 'all-masters': 'bool', 'this-master': 'bool' } },
  masters: { summary: "Let canvas drags move every master, or only the current one.", whose: 'anyone', effect: 'view', forms: ['masters all', 'masters current'] },
  accept: {
    summary: "Accept a waiting proposal, or part of one.",
    designers: "accepting an export, a skill or anatomy tags",
    guests: "every form",
    whose: 'anyone',
    tools: ['project', 'commit'],
    effect: 'edit',
    flags: { glyphs: 'value', except: 'value' },
    // Only the person's spelling accepts an export; the model's commit is refused, and a refused line replays as written.
    once: (toks, session, cmd) => (cmd === 'accept' && toks[0]?.startsWith('$') && session.state?.exports?.has(toks[0]) ? 'writes outside the editor' : null),
  },
  commit: { alias: 'accept' },
  reject: { summary: "Close a waiting proposal and leave the font as it is.", guests: "a proposal it did not make", whose: 'anyone', tools: ['commit'], effect: 'edit' },
  undo: {
    summary: "Take back the last undo step, or bring it back with redo; --turn takes a whole chat answer.",
    guests: "every form",
    whose: 'anyone',
    tools: ['history'],
    effect: 'edit',
    flags: { turn: 'bool' },
    writes: (r, text) => (Array.isArray(r?.undo ?? r?.redo) ? plainLines(r) : [text]),
  },
  redo: { alias: 'undo' },
  history: { summary: "List the undo and redo steps by label.", whose: 'anyone', tools: ['history'], effect: 'read' },
  check: { summary: "Report outline, zone and compatibility problems; --strict fails when there are any.", whose: 'anyone', tools: ['check'], effect: 'read', flags: { strict: 'bool' } },
  render: { summary: "Print a glyph as SVG text.", whose: { refused: "it answers with SVG text, which shows you no picture; read the glyph with inspect, measure or check" }, tools: ['render'], effect: 'read' },
  help: { summary: "Explain an operation, treatment, tool, command or word; with no name, list the operations.", whose: 'anyone', tools: ['describe'], effect: 'help' },
  describe: { alias: 'help' },
  man: { alias: 'help' },
  explain: { summary: "Show what an operation or a treatment does, as before and after drawings.", whose: { refused: "it answers with SVG text, which shows you no picture; describe says what an operation or a treatment does" }, tools: ['render', 'find', 'edit', 'apply', 'commit'], effect: 'read', flags: { on: 'value', master: 'value', selector: 'value' }, params: true },
  define: { summary: "Look up a word in the vocabulary.", whose: 'anyone', tools: ['describe'], effect: 'help', freeText: true },
  apply: { summary: "Apply a treatment, such as an ink trap or a serif, to targets or a set.", whose: 'anyone', tools: ['apply'], effect: 'edit', flags: { ...PLAN_FLAGS, ids: 'value', bake: 'bool', live: 'bool', propose: 'bool', mode: 'value', why: 'value' }, params: true, takesSet: 'last' },
  cuts: { summary: "List the corners and endings of a glyph that a treatment can go on.", whose: 'anyone', tools: ['cuts'], effect: 'read', flags: { master: 'value', at: 'value', r: 'value' } },
  tune: { summary: "Change settings of treatments that are already in place.", whose: 'anyone', tools: ['tune'], effect: 'edit', flags: { glyph: 'value', clear: 'value', preview: 'bool', why: 'value' }, params: true },
  recipes: { summary: "Build composite glyphs from recipes such as U+dieresiscomb=Udieresis; show what they would build without --build.", whose: 'anyone', tools: ['recipes'], effect: 'edit', flags: { ...PLAN_FLAGS, build: 'bool', replace: 'bool', propose: 'bool', why: 'value' } },
  draw: { summary: "Draw a letter from its skeleton, built in or given.", whose: 'anyone', tools: ['draw'], effect: 'edit', flags: { ...PLAN_FLAGS, replace: 'bool', propose: 'bool', skeleton: 'value', why: 'value' } },
  system: { summary: "Show, set or name the stem, counter and other values letters are drawn from; redraw letters from them.", guests: 'set, name', whose: 'anyone', tools: ['system'], effect: 'edit', flags: { ...PLAN_FLAGS, case: 'value', master: 'value', propose: 'bool', piece: 'value', fresh: 'bool' }, forms: ['system show --case upper', 'system set stem=90 --case upper --master Light -- Lighter capitals', 'system set stem=null -- Measure the stem again', 'system name bar=H*0.52 --case upper -- Name the bar height', 'system redraw --case upper --plan', 'system redraw n --fresh -- Draw over the corrections made by hand', 'edit setSystem parts={"bar":{"strokes":[{"points":[["stem/2","H*0.5"],["W - stem/2","H*0.5"]],"width":"thin"}]}} -- A part of our own', 'edit setSystem letters={"n":{"case":"lower","stems":2,"counters":1,"use":[{"part":"arch","left":"s1","right":"s2"}]}} -- A recipe for n', 'edit setSkeleton glyph=n skeleton=null -- Forget the skeleton of n'] },
  project: { summary: "Save, copy, list, open, export, checkpoint or restore, in the model tool's spelling.", designers: "open --discard", guests: "copy, open", whose: 'anyone', tools: ['project'], effect: 'file', params: true },
  save: { summary: "Save the project, or a copy of it as a new one.", guests: "--as", whose: 'anyone', tools: ['project'], effect: 'file', flags: { as: 'value' } },
  projects: { summary: "List the saved projects.", whose: 'anyone', tools: ['project'], effect: 'file' },
  new: { summary: "Start a new family.", designers: "--discard", guests: "every form", whose: 'anyone', tools: ['project'], effect: 'file', flags: { master: 'value', upm: 'value', chars: 'value', discard: 'bool' }, once: (toks) => (toks.includes('--discard') ? 'drops unsaved changes' : null) },
  open: { summary: "Open a saved project.", designers: "--discard", guests: "every form", whose: 'anyone', tools: ['project'], effect: 'file', flags: { discard: 'bool' }, once: (toks) => (toks.includes('--discard') ? 'drops unsaved changes' : null) },
  delete: { summary: "Move a project to the trash, or delete it for good.", whose: 'designer', tools: ['project'], effect: 'file', flags: { permanently: 'bool' }, once: () => 'deletes a project' },
  storage: { summary: "Show what the saved projects and the trash take up; storage free empties the trash.", designers: "storage free", whose: 'anyone', tools: ['project'], effect: 'file', once: (toks) => (toks[0] === 'free' ? 'frees storage for good' : null) },
  checkpoint: { summary: "Keep a named copy of the glyphs to come back to.", whose: 'anyone', tools: ['project'], effect: 'file', flags: { why: 'value' } },
  checkpoints: { summary: "List the checkpoints.", whose: 'anyone', tools: ['project'], effect: 'file' },
  restore: { summary: "Bring the glyphs back to a checkpoint, as an edit.", whose: 'anyone', tools: ['project'], effect: 'file' },
  export: { summary: "Build font or source files; --propose holds them for the designer.", whose: 'anyone', tools: ['project'], effect: 'file', flags: { propose: 'bool', only: 'value', masters: 'bool', 'keep-overlaps': 'bool', 'omit-skipped': 'bool', autohint: 'bool' } },
  words: { summary: "List the words the vocabulary did not know.", whose: 'anyone', tools: ['words'], effect: 'read' },
  skill: { summary: "Print a skill's steps and rules.", whose: 'anyone', refusedNamed: 'it would print the skill without starting it; call the skill tool', tools: ['skill'], effect: 'help' },
  skills: { summary: "List the skills, or those that match some words.", whose: 'anyone', tools: ['skill'], effect: 'help', freeText: true },
  writeskill: { summary: "Draft or check a project skill, or propose one to save, change or delete.", whose: 'anyone', tools: ['writeSkill'], effect: 'file', freeText: true },
  ask: { summary: "Ask the designer a question with choices.", guests: "variants it did not propose", whose: 'anyone', tools: ['ask'], effect: 'view', freeText: true },
  answer: { summary: "Answer a question the agent asked.", whose: 'designer', tools: ['answer'], effect: 'view', freeText: true },
  sample: { summary: "Save, show, compare or delete proof samples.", designers: "sample delete", whose: 'anyone', tools: ['sample'], effect: 'view', freeText: true, flags: { rtl: 'bool', size: 'value', group: 'value', lang: 'value', features: 'value', build: 'value', target: 'value', at: 'value', text: 'value' } },
  derive: { summary: "Set, preview or clear an italic that is slanted from an upright at export.", whose: 'anyone', tools: ['derive'], effect: 'edit', flags: { on: 'bool', off: 'bool', angle: 'value', style: 'value', styleMapStyleName: 'value', ps: 'value', swap: 'value', overlap: 'value', glyph: 'value' } },
  lookupreference: { summary: "Search a collection of approved reference letters.", whose: { refused: "its words stay out of the records; call the lookupReference tool" }, tools: ['lookupReference'], effect: 'read' },
  reference: { summary: "Calibrate, trace or compare a reference image.", whose: { refused: "a line has no place for its picture; call the reference tool" }, tools: ['reference'], effect: 'edit' },
  gap: { summary: "Pick a gap in the proof and explain its kerning.", whose: 'anyone', tools: ['kerning'], effect: 'view', forms: ['gap 0', 'gap off', 'gap kerning off'] },
  report: { summary: "Open the Report a problem form.", whose: { refused: "it opens in the page on the designer's click; offer them the button with view, offer report-problem" }, effect: 'browser' },
  ticket: { summary: "Draft a GitHub ticket for the designer to send.", whose: 'anyone', tools: ['ticket'], effect: 'view' },
  diagnostics: { summary: "Download the diagnostics bundle.", whose: { refused: "it is a download on the designer's click; offer them the button with view, offer export-diagnostics" }, effect: 'browser' },
  view: { summary: "Show a scene, glyph, master, pane or mode, or offer the designer a button.", whose: 'anyone', tools: ['view'], effect: 'view', freeText: true, params: true },
  command: { summary: "Run one command or pipeline as the chat's command tool runs it.", whose: { refused: 'it runs the line it is given; give that line itself' }, tools: ['command'], effect: 'edit', freeText: true },
  scene: { summary: "Switch the scene, split it, and choose what it shows.", whose: 'anyone', tools: ['sample'], effect: 'view', freeText: true, flags: { at: 'value' }, forms: ['scene proof HOH', 'scene line "AVAV" --at 3', 'scene split grid', 'scene features calt off', 'scene zones on', 'scene show', 'scene show metrics off', 'scene inspect compare Bold'] },
};

/**
 * A command's declaration, with an alias resolved to the command it spells.
 * @param {string} cmd the lowercased command word
 * @returns {CommandSpec & { name: string }}
 */
export function commandSpec(cmd) {
  let name = cmd, spec = COMMAND_SPECS[cmd];
  if (spec?.alias) { name = spec.alias; spec = COMMAND_SPECS[name]; }
  if (!spec) throw new Error(`No declaration for the command "${cmd}" in src/agent/commandSpecs.js`);
  return { name, ...spec };
}

/**
 * The --flags of a line that its command does not declare, read before the line runs. Words are read as
 * typed: a quoted word ("--x") is a value, never a flag, and a body in JSON keeps its strings quoted, so its words are not flags.
 * Reading stops at a lone -- (the why). --name=value counts as --name, so the error can teach the spelling.
 * @param {string} cmd @param {string} rest the line after the command word, as typed
 * @returns {string[]}
 */
export function unknownFlags(cmd, rest) {
  const spec = commandSpec(cmd);
  if (spec.params) return [];
  const flags = spec.flags ?? {};
  const out = [];
  for (const word of hideQuoted(rest).matchAll(/\S+/g)) {
    const tok = rest.slice(word.index, word.index + word[0].length);
    // A body in JSON keeps its strings quoted, so only a bare word reads as a flag, after the body too.
    if (tok === '--') break;
    const m = tok.match(/^--([A-Za-z][\w-]*)(=.*)?$/);
    if (m && (m[2] !== undefined || !Object.hasOwn(flags, m[1]))) out.push(tok);
  }
  return out;
}

/**
 * Take bare --name words out of a line before its handler reads it, so a handler that reads other
 * --name value pairs as parameters (apply) never sees them. Quoted words and words after a lone --
 * (the why) are left alone; a body in JSON keeps its quoted strings, so "--plan" inside one stays.
 * @param {string} rest the line after the command word, as typed
 * @param {readonly string[]} names flag names without the dashes
 * @returns {{ rest: string, found: Set<string> }}
 */
export function takeFlags(rest, names) {
  const found = new Set();
  let out = '', at = 0;
  for (const m of hideQuoted(rest).matchAll(/\S+/g)) {
    if (m[0] === '--') break;
    const name = m[0].startsWith('--') ? m[0].slice(2) : null;
    if (name === null || !names.includes(name)) continue;
    found.add(name);
    out += rest.slice(at, m.index);
    // The flag and the spaces after it go; every other space stays as typed, quoted values included.
    at = /** @type {number} */ (m.index) + m[0].length;
    while (at < rest.length && /[ \t]/.test(rest[at])) at++;
  }
  return { rest: (out + rest.slice(at)).trim(), found };
}

/**
 * The teaching error for unknown flags: what was given and what the command takes.
 * @param {string} cmd @param {string[]} bad
 */
export function unknownFlagError(cmd, bad) {
  const spec = commandSpec(cmd);
  const flags = Object.entries(spec.flags ?? {}).map(([f, kind]) => (kind === 'value' ? `--${f} <value>` : `--${f}`));
  const takes = flags.length ? `${cmd} takes ${flags.join(', ')}` : `${cmd} takes no options`;
  // --master=Bold is a known flag spelled with =; teach the spelling instead of calling it unknown.
  const spelled = bad.map((b) => b.match(/^--([\w-]+)=(.*)$/)).find((m) => m && Object.hasOwn(spec.flags ?? {}, m[1]));
  if (spelled) {
    const kind = /** @type {Record<string, string>} */ (spec.flags)[spelled[1]];
    return new Error(kind === 'bool'
      ? `${cmd}: --${spelled[1]} takes no value; write --${spelled[1]} alone. ${takes}.`
      : `${cmd}: write ${spelled[0]} as --${spelled[1]} ${spelled[2]}, with a space. ${takes}.`);
  }
  return new Error(`${cmd}: unknown option${bad.length === 1 ? '' : 's'} ${bad.join(', ')}; ${bad.length === 1 ? 'it is' : 'they are'} not an option of ${cmd}. ${takes}.`);
}

/** Whose step a command is, in words. @param {CommandSpec} spec */
function whoseWords({ whose, designers, guests, refusedNamed }) {
  if (typeof whose === 'object') return `not in a line the agent runs: ${whose.refused}`;
  if (whose === 'designer') return "the designer's step";
  const parts = [designers, guests && `for an MCP client or a web page, ${guests}`].filter(Boolean);
  if (refusedNamed) return `anyone's, but with a name not in a line the agent runs: ${refusedNamed}`;
  return parts.length ? `anyone's, but the designer's step: ${parts.join('; ')}` : "anyone's";
}

/**
 * describe("commands"): every command by its effect, one line each with its other spellings, what it does and, where it
 * is not anyone's, whose step it is. Built from the table, so a command added to it is listed.
 */
export function commandsPage() {
  /** @type {Record<string, string[]>} */
  const commands = {};
  for (const [cmd, spec] of Object.entries(COMMAND_SPECS)) {
    if (spec.alias) continue;
    const spellings = [cmd, ...Object.keys(COMMAND_SPECS).filter((c) => COMMAND_SPECS[c].alias === cmd)].join(', ');
    const whose = whoseWords(spec);
    (commands[/** @type {string} */ (spec.effect)] ??= []).push(`${spellings}: ${spec.summary}${whose === "anyone's" ? '' : ` ${whose[0].toUpperCase()}${whose.slice(1)}.`}`);
  }
  return {
    commands,
    whose: "A command with no note is anyone's. Each caller still gets what the caller policy allows it: a large edit or an export by the agent waits as a proposal, and a web page writes no font file. A designer's step is refused to the agent, an MCP client and a web page; name the line and ask the designer to run it.",
    more: 'describe(<command>) gives its flags. | passes what one command found on to the next, as in find … | apply … | check -- why, which is one undo step. A line holds one edit: run each further edit in a line of its own. Quote a name or a text that holds spaces or symbols, as in metrics "o wide" --master Bold; what stands in quotes is never read as an option.',
  };
}

/**
 * A command's page from the command table: what it does, whose step it is, its effect, flags, where it reads a piped set, and the
 * command it spells another way.
 * @param {string} name
 * @returns {Record<string, any>}
 */
export function commandPage(name) {
  const cmd = name.toLowerCase();
  if (!Object.hasOwn(COMMAND_SPECS, cmd)) return {};
  const spec = commandSpec(cmd);
  const flags = Object.entries(spec.flags ?? {}).map(([f, kind]) => (kind === 'value' ? `--${f} <value>` : `--${f}`));
  return {
    summary: spec.summary,
    whose: whoseWords(spec),
    effect: spec.effect,
    ...(flags.length ? { flags } : {}),
    ...(spec.forms ? { forms: spec.forms } : {}),
    ...(spec.params ? { params: 'other --name value pairs are its own parameters' } : {}),
    ...(spec.takesSet ? { takesSet: spec.takesSet === 'first' ? 'a piped set ($_) is its first word' : 'a piped set ($_) is its last word before the why' } : {}),
    ...(spec.name !== cmd ? { aliasOf: spec.name } : {}),
  };
}
