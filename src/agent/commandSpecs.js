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
// whose       whose step the command is, which every declaration says: 'anyone', whose row of the caller policy judges
//             it; 'designer', refused to any other caller by the session's methods, which also refuse a designer's step
//             inside another command (storage free, --discard); or { refused: why }, which runToolLine does not run for a tool
// tools       the session tools it runs (test/surfaceGate.test.js checks them against the command's code), so a
//             pipeline asks the surface about every stage before any runs (src/surfaces/)

import { plainLines } from './turnSteps.js';

/** @typedef {'read' | 'view' | 'edit' | 'file' | 'browser' | 'help'} Effect */
/**
 * @typedef {object} CommandSpec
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
 * @property {string[]} [tools] the model tools the command runs, so a pipeline asks the surface about every stage before any runs
 */

/** --plan: what the line would do, kept nowhere; --json: that plan as data. runCommand reads both itself. */
const PLAN_FLAGS = /** @type {const} */ ({ plan: 'bool', json: 'bool' });

const MASTER = /** @type {const} */ ({ master: 'value' });

/** @type {Record<string, CommandSpec>} */
export const COMMAND_SPECS = {
  status: { whose: 'anyone', tools: ['context'], effect: 'read' },
  context: { alias: 'status' },
  find: { whose: 'anyone', tools: ['find'], effect: 'read', flags: { as: 'value' }, returnsSet: true },
  select: { whose: 'anyone', tools: ['find'], effect: 'view', flags: { ids: 'value', none: 'bool' } },
  inspect: { whose: 'anyone', tools: ['inspect'], effect: 'read', flags: { full: 'bool' }, takesSet: 'first' },
  measure: { whose: 'anyone', tools: ['measure'], effect: 'read', takesSet: 'last' },
  uses: { whose: 'anyone', tools: ['uses'], effect: 'read', flags: MASTER },
  metrics: { whose: 'anyone', tools: ['metrics'], effect: 'read', flags: MASTER },
  kerning: { whose: 'anyone', tools: ['kerning'], effect: 'read', flags: MASTER },
  spacing: { whose: 'anyone', tools: ['spacing'], effect: 'edit', flags: { ...MASTER, why: 'value' } },
  interpolate: { whose: 'anyone', tools: ['interpolate'], effect: 'read', flags: { design: 'bool', outline: 'bool', text: 'value', 'no-kern': 'bool' } },
  landmarks: { whose: 'anyone', tools: ['landmarks'], effect: 'read', flags: { reference: 'value' } },
  anatomy: { whose: 'anyone', tools: ['anatomy'], effect: 'read', flags: { horizontal: 'bool', tag: 'bool', taper: 'value', 'flat-tol': 'value', why: 'value' } },
  edit: { whose: 'anyone', tools: ['edit'], effect: 'edit', flags: { ...PLAN_FLAGS, propose: 'bool', 'all-masters': 'bool', 'this-master': 'bool', 'every-master': 'bool', glyph: 'value', master: 'value', why: 'value' } },
  propose: { alias: 'edit' },
  glyph: { whose: 'anyone', effect: 'view' },
  master: { whose: 'anyone', effect: 'view' },
  gesture: { whose: { refused: "it is how the script writes a canvas drag; edit takes the same steps" }, effect: 'edit', flags: { 'all-masters': 'bool', 'this-master': 'bool' } },
  masters: { whose: 'anyone', effect: 'view' },
  accept: {
    whose: 'anyone',
    tools: ['project', 'commit'],
    effect: 'edit',
    flags: { glyphs: 'value', except: 'value' },
    // Only the person's spelling accepts an export; the model's commit is refused, and a refused line replays as written.
    once: (toks, session, cmd) => (cmd === 'accept' && toks[0]?.startsWith('$') && session.state?.exports?.has(toks[0]) ? 'writes outside the editor' : null),
  },
  commit: { alias: 'accept' },
  reject: { whose: 'anyone', tools: ['commit'], effect: 'edit' },
  undo: {
    whose: 'anyone',
    tools: ['history'],
    effect: 'edit',
    flags: { turn: 'bool' },
    writes: (r, text) => (Array.isArray(r?.undo ?? r?.redo) ? plainLines(r) : [text]),
  },
  redo: { alias: 'undo' },
  history: { whose: 'anyone', tools: ['history'], effect: 'read' },
  check: { whose: 'anyone', tools: ['check'], effect: 'read', flags: { strict: 'bool' } },
  render: { whose: { refused: "it answers with SVG text, which shows you no picture; read the glyph with inspect, measure or check" }, tools: ['render'], effect: 'read' },
  help: { whose: 'anyone', tools: ['describe'], effect: 'help' },
  describe: { alias: 'help' },
  man: { alias: 'help' },
  explain: { whose: { refused: "it answers with SVG text, which shows you no picture; describe says what an operation or a treatment does" }, tools: ['render', 'find', 'edit', 'apply', 'commit'], effect: 'read', flags: { on: 'value', master: 'value', selector: 'value' }, params: true },
  define: { whose: 'anyone', tools: ['describe'], effect: 'help', freeText: true },
  apply: { whose: 'anyone', tools: ['apply'], effect: 'edit', flags: { ...PLAN_FLAGS, ids: 'value', bake: 'bool', live: 'bool', propose: 'bool', mode: 'value', why: 'value' }, params: true, takesSet: 'last' },
  cuts: { whose: 'anyone', tools: ['cuts'], effect: 'read', flags: { master: 'value', at: 'value', r: 'value' } },
  tune: { whose: 'anyone', tools: ['tune'], effect: 'edit', flags: { glyph: 'value', clear: 'value', preview: 'bool', why: 'value' }, params: true },
  recipes: { whose: 'anyone', tools: ['recipes'], effect: 'edit', flags: { ...PLAN_FLAGS, build: 'bool', replace: 'bool', propose: 'bool', why: 'value' } },
  draw: { whose: 'anyone', tools: ['draw'], effect: 'edit', flags: { ...PLAN_FLAGS, replace: 'bool', propose: 'bool', skeleton: 'value', why: 'value' } },
  system: { whose: 'anyone', tools: ['system'], effect: 'edit', flags: { ...PLAN_FLAGS, case: 'value', master: 'value', propose: 'bool', piece: 'value' } },
  project: { whose: 'anyone', tools: ['project'], effect: 'file', params: true },
  save: { whose: 'anyone', tools: ['project'], effect: 'file', flags: { as: 'value' } },
  projects: { whose: 'anyone', tools: ['project'], effect: 'file' },
  new: { whose: 'anyone', tools: ['project'], effect: 'file', flags: { master: 'value', upm: 'value', chars: 'value', discard: 'bool' }, once: (toks) => (toks.includes('--discard') ? 'drops unsaved changes' : null) },
  open: { whose: 'anyone', tools: ['project'], effect: 'file', flags: { discard: 'bool' }, once: (toks) => (toks.includes('--discard') ? 'drops unsaved changes' : null) },
  delete: { whose: 'designer', tools: ['project'], effect: 'file', flags: { permanently: 'bool' }, once: () => 'deletes a project' },
  storage: { whose: 'anyone', tools: ['project'], effect: 'file', once: (toks) => (toks[0] === 'free' ? 'frees storage for good' : null) },
  checkpoint: { whose: 'anyone', tools: ['project'], effect: 'file', flags: { why: 'value' } },
  checkpoints: { whose: 'anyone', tools: ['project'], effect: 'file' },
  restore: { whose: 'anyone', tools: ['project'], effect: 'file' },
  export: { whose: 'anyone', tools: ['project'], effect: 'file', flags: { propose: 'bool', only: 'value', masters: 'bool', 'keep-overlaps': 'bool', 'omit-skipped': 'bool', autohint: 'bool' } },
  words: { whose: 'anyone', tools: ['words'], effect: 'read' },
  skill: { whose: 'anyone', tools: ['skill'], effect: 'help' },
  skills: { whose: 'anyone', tools: ['skill'], effect: 'help', freeText: true },
  writeskill: { whose: 'anyone', tools: ['writeSkill'], effect: 'file', freeText: true },
  ask: { whose: 'anyone', tools: ['ask'], effect: 'view', freeText: true },
  answer: { whose: 'designer', tools: ['answer'], effect: 'view', freeText: true },
  sample: { whose: 'anyone', tools: ['sample'], effect: 'view', freeText: true, flags: { rtl: 'bool', size: 'value', group: 'value', lang: 'value', features: 'value', build: 'value', target: 'value', at: 'value', text: 'value' } },
  derive: { whose: 'anyone', tools: ['derive'], effect: 'edit', flags: { on: 'bool', off: 'bool', angle: 'value', style: 'value', styleMapStyleName: 'value', ps: 'value', swap: 'value', overlap: 'value', glyph: 'value' } },
  lookupreference: { whose: { refused: "its words stay out of the records; call the lookupReference tool" }, tools: ['lookupReference'], effect: 'read' },
  reference: { whose: { refused: "a line has no place for its picture; call the reference tool" }, tools: ['reference'], effect: 'edit' },
  gap: { whose: 'anyone', tools: ['kerning'], effect: 'view' },
  report: { whose: { refused: "it opens in the page on the designer's click; offer them the button with view, offer report-problem" }, effect: 'browser' },
  ticket: { whose: 'anyone', tools: ['ticket'], effect: 'view' },
  diagnostics: { whose: { refused: "it is a download on the designer's click; offer them the button with view, offer export-diagnostics" }, effect: 'browser' },
  view: { whose: 'anyone', tools: ['view'], effect: 'view', freeText: true, params: true },
  scene: { whose: 'anyone', tools: ['sample'], effect: 'view', freeText: true, flags: { at: 'value' } },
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
  for (const tok of rest.match(/(?:"[^"]*"|'[^']*'|[^\s"']+|["'])+/g) ?? []) {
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
  for (const m of rest.matchAll(/(?:"[^"]*"|'[^']*'|[^\s"']+|["'])+/g)) {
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

/**
 * A command's page from the command table: its effect, flags, where it reads a piped set, and the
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
    effect: spec.effect,
    ...(flags.length ? { flags } : {}),
    ...(spec.params ? { params: 'other --name value pairs are its own parameters' } : {}),
    ...(spec.takesSet ? { takesSet: spec.takesSet === 'first' ? 'a piped set ($_) is its first word' : 'a piped set ($_) is its last word before the why' } : {}),
    ...(spec.name !== cmd ? { aliasOf: spec.name } : {}),
  };
}
