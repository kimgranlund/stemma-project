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
// once        (tokens, session) -> why the line must not run again on replay, or null
// returnsSet  true when the result is a named set ($c1) a later command can take
// alias       the command this one spells another way; it shares that command's declaration

/** @typedef {'read' | 'view' | 'edit' | 'file' | 'browser' | 'help'} Effect */
/**
 * @typedef {object} CommandSpec
 * @property {Effect} [effect]
 * @property {Record<string, 'bool' | 'value'>} [flags]
 * @property {boolean} [params]
 * @property {(tokens: string[], session: any) => string | null} [once]
 * @property {boolean} [returnsSet]
 * @property {string} [alias]
 */

const MASTER = /** @type {const} */ ({ master: 'value' });

/** @type {Record<string, CommandSpec>} */
export const COMMAND_SPECS = {
  status: { effect: 'read' },
  context: { alias: 'status' },
  find: { effect: 'read', flags: { as: 'value' }, returnsSet: true },
  select: { effect: 'view', flags: { ids: 'value', none: 'bool' } },
  inspect: { effect: 'read', flags: { full: 'bool' } },
  measure: { effect: 'read' },
  uses: { effect: 'read', flags: MASTER },
  metrics: { effect: 'read', flags: MASTER },
  kerning: { effect: 'read', flags: MASTER },
  spacing: { effect: 'edit', flags: MASTER },
  interpolate: { effect: 'read', flags: { design: 'bool', outline: 'bool' } },
  landmarks: { effect: 'read', flags: { reference: 'value' } },
  anatomy: { effect: 'read', flags: { horizontal: 'bool', tag: 'bool' } },
  edit: { effect: 'edit', flags: { propose: 'bool', 'all-masters': 'bool', 'this-master': 'bool', 'every-master': 'bool', glyph: 'value', master: 'value' } },
  propose: { alias: 'edit' },
  glyph: { effect: 'view' },
  master: { effect: 'view' },
  gesture: { effect: 'edit', flags: { 'all-masters': 'bool', 'this-master': 'bool' } },
  masters: { effect: 'view' },
  accept: {
    effect: 'edit',
    flags: { glyphs: 'value', except: 'value' },
    once: (toks, session) => (toks[0]?.startsWith('$') && session.state?.exports?.has(toks[0]) ? 'writes outside the editor' : null),
  },
  commit: { alias: 'accept' },
  reject: { effect: 'edit' },
  undo: { effect: 'edit' },
  redo: { alias: 'undo' },
  history: { effect: 'read' },
  check: { effect: 'read' },
  render: { effect: 'read' },
  help: { effect: 'help' },
  describe: { alias: 'help' },
  define: { effect: 'help' },
  apply: { effect: 'edit', flags: { ids: 'value', bake: 'bool', live: 'bool', propose: 'bool', mode: 'value', why: 'value' }, params: true },
  cuts: { effect: 'read', flags: { master: 'value', at: 'value', r: 'value' } },
  tune: { effect: 'edit', flags: { glyph: 'value', clear: 'value', preview: 'bool' }, params: true },
  recipes: { effect: 'edit', flags: { build: 'bool', replace: 'bool', propose: 'bool' } },
  draw: { effect: 'edit', flags: { replace: 'bool', propose: 'bool', skeleton: 'value' } },
  project: { effect: 'file', params: true },
  save: { effect: 'file', flags: { as: 'value' } },
  projects: { effect: 'file' },
  new: { effect: 'file', flags: { master: 'value', upm: 'value', chars: 'value', discard: 'bool' }, once: (toks) => (toks.includes('--discard') ? 'drops unsaved changes' : null) },
  open: { effect: 'file', flags: { discard: 'bool' }, once: (toks) => (toks.includes('--discard') ? 'drops unsaved changes' : null) },
  delete: { effect: 'file', flags: { permanently: 'bool' }, once: () => 'deletes a project' },
  storage: { effect: 'file', once: (toks) => (toks[0] === 'free' ? 'frees storage for good' : null) },
  checkpoint: { effect: 'file' },
  checkpoints: { effect: 'file' },
  restore: { effect: 'file' },
  export: { effect: 'file', flags: { propose: 'bool', only: 'value', masters: 'bool', 'keep-overlaps': 'bool', 'omit-skipped': 'bool' } },
  words: { effect: 'read' },
  skill: { effect: 'help' },
  skills: { effect: 'help' },
  writeskill: { effect: 'file' },
  ask: { effect: 'view' },
  answer: { effect: 'view' },
  sample: { effect: 'view', flags: { rtl: 'bool', size: 'value', group: 'value', lang: 'value', features: 'value', build: 'value', target: 'value', at: 'value', text: 'value' } },
  derive: { effect: 'edit', flags: { on: 'bool', off: 'bool', angle: 'value', style: 'value', ps: 'value', swap: 'value', overlap: 'value', glyph: 'value' } },
  reference: { effect: 'edit' },
  gap: { effect: 'view' },
  report: { effect: 'browser' },
  diagnostics: { effect: 'browser' },
  view: { effect: 'view', params: true },
  scene: { effect: 'view', flags: { at: 'value' } },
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
 * The --flags of a line that its command does not declare, read before the line runs. The why after a
 * lone -- is not read, nor any word that is not exactly --name (a quoted value, JSON, a negative number).
 * @param {string} cmd @param {string[]} tokens the line's words after the command, as tokenize gives them
 * @returns {string[]}
 */
export function unknownFlags(cmd, tokens) {
  const spec = commandSpec(cmd);
  if (spec.params) return [];
  const flags = spec.flags ?? {};
  const out = [];
  for (const tok of tokens) {
    if (tok === '--') break;
    const m = tok.match(/^--([A-Za-z][\w-]*)$/);
    if (m && !Object.hasOwn(flags, m[1])) out.push(tok);
  }
  return out;
}

/**
 * The teaching error for unknown flags: what was given and what the command takes.
 * @param {string} cmd @param {string[]} bad
 */
export function unknownFlagError(cmd, bad) {
  const flags = Object.entries(commandSpec(cmd).flags ?? {}).map(([f, kind]) => (kind === 'value' ? `--${f} <value>` : `--${f}`));
  const takes = flags.length ? `${cmd} takes ${flags.join(', ')}` : `${cmd} takes no options`;
  return new Error(`${cmd}: unknown option${bad.length === 1 ? '' : 's'} ${bad.join(', ')}; ${bad.length === 1 ? 'it is' : 'they are'} not an option of ${cmd}. ${takes}; "help ${cmd}" says more.`);
}
