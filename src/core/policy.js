// Who may change the font directly: one table, keyed by the kind of caller and by what an act does,
// so every caller (the canvas, the chat, the shell, an MCP client, a web page, a CI run) is governed the same
// way (docs/design/foundation-gaps.md, "Caller policy table"). The surface sets the caller kind; a
// caller never names its own.
//
//   decide('agent', { glyphs: 42, ops: ['moveNodes'] }, settingsOf(font).agent)
//     -> { verdict: 'propose', column: 'large', reason: 'touches 42 glyphs, more than 20' }
//   decide('ci', { glyphs: 1, ops: ['setWidth'] }, settingsOf(font).agent)
//     -> { verdict: 'refuse', column: 'edit', reason: 'CI may not edit the font; ...' }
//   decide('agent', { glyphs: 3, ops: ['moveNodes'], request: { changed: { glyphs: 18 }, adds: { glyphs: 3 } } }, settingsOf(font).agent)
//     -> { verdict: 'propose', column: 'large', reason: 'adds 3 glyphs to the 18 this request changed, more than 20', forRequest: true }
//   callerLabel('mcp') -> 'an MCP client'
//   stricter('direct', 'propose') -> 'propose'
//   noLooser('agent', 'person') -> true; noLooser('shell', 'ci') -> false
//
// The font's settings.agent (reviewThreshold.glyphs, alwaysPropose) sets where the columns split;
// the table says what each caller gets in each column. The verdict is the strictest of the columns an
// act falls in: refuse over propose over direct. Every check fails closed: an act it cannot read is
// refused with an error, never let through.

/** The kinds of caller, as the surface names them. @typedef {'person' | 'agent' | 'shell' | 'mcp' | 'web' | 'ci'} CallerKind */
/** What a caller gets: run it, make it a proposal the person accepts, or refuse it. @typedef {'direct' | 'propose' | 'refuse'} Verdict */
/** The columns of the table. @typedef {'read' | 'edit' | 'large' | 'listed' | 'export' | 'unseen'} PolicyColumn */
/**
 * An act as decide reads it. read: it only reads (nothing else may be set). export: it writes a font
 * file. glyphs: how many glyphs an edit changes, created and deleted ones included (required unless
 * the act is a read or an export). pairs: how many kerning pairs it changes. ops: the ops it runs, by
 * their current names (an old name could dodge alwaysPropose). unseen: it writes a value another caller
 * changed and this one has not been told of (docs/design/undo-authors.md, "Stop once"). request: for an act that
 * answers a chat request, what the request changed already and what this act adds to that (requestShare in
 * src/agent/turnSteps.js); an act that adds nothing is judged on its own size alone.
 * @typedef {{ read?: boolean, export?: boolean, glyphs?: number, pairs?: number, ops?: string[], unseen?: boolean, request?: { changed: PolicyCount, adds: PolicyCount } | null }} PolicyAct
 */
/** Glyphs and kerning pairs counted. @typedef {{ glyphs?: number, pairs?: number }} PolicyCount */
/** The settings that split the columns: the font's settings.agent. @typedef {{ reviewThreshold: { glyphs: number }, alwaysPropose: readonly string[] }} PolicySettings */
/** What decide returns: the verdict, the column that set it, why when it is not direct, and forRequest when only what the request changed before made it too large. @typedef {{ verdict: Verdict, column: PolicyColumn, reason: string | null, forRequest?: true }} PolicyDecision */

/** Every caller kind, in the table's order. @type {readonly CallerKind[]} */
export const CALLER_KINDS = Object.freeze(['person', 'agent', 'shell', 'mcp', 'web', 'ci']);

/**
 * The table, approved by Kim on 14 December 2026. Columns: read; an edit of up to reviewThreshold
 * glyphs (edit); an edit of more, or one that takes its chat request past that (large, Kim, 25 December 2026); an edit that runs an op in alwaysPropose (listed); an export.
 * The ci row (a font repo's CI run, stemma FOLDER --ci) is Kim's decision of the same day
 * (docs/design/cli-ideas.md, section 5): it reads, and it exports into a folder as a build artifact,
 * without a proposal; whatever would write the font is refused, never held, since nobody is there to accept.
 * The unseen column is Kim's decision of 20 December 2026: the agent is refused once and told. The guests and CI
 * refuse in it too, so their rows stay at least as strict as the agent's (noLooser); their edits never reach it.
 * @type {Readonly<Record<CallerKind, Readonly<Record<PolicyColumn, Verdict>>>>}
 */
export const POLICY = Object.freeze({
  person: Object.freeze({ read: 'direct', edit: 'direct', large: 'direct', listed: 'direct', export: 'direct', unseen: 'direct' }),
  agent: Object.freeze({ read: 'direct', edit: 'direct', large: 'propose', listed: 'propose', export: 'propose', unseen: 'refuse' }),
  shell: Object.freeze({ read: 'direct', edit: 'direct', large: 'direct', listed: 'direct', export: 'direct', unseen: 'direct' }),
  mcp: Object.freeze({ read: 'direct', edit: 'propose', large: 'propose', listed: 'propose', export: 'propose', unseen: 'refuse' }),
  web: Object.freeze({ read: 'direct', edit: 'propose', large: 'propose', listed: 'refuse', export: 'refuse', unseen: 'refuse' }),
  ci: Object.freeze({ read: 'direct', edit: 'refuse', large: 'refuse', listed: 'refuse', export: 'direct', unseen: 'refuse' }),
});

/** Each caller kind as a person reads it in a reason. */
const WHO = Object.freeze({ person: 'the designer', agent: 'the agent', shell: 'the shell', mcp: 'an MCP client', web: 'a web page', ci: 'CI' });

/** Where a refused caller is sent to make the change instead: the app, unless its row names another place. */
const ELSEWHERE = Object.freeze({ ci: 'in Stemma, or with the stemma binary without --ci, and commit the result' });

/**
 * A caller kind as a person reads it in a reason ("an MCP client", "CI"), so a refusal written outside
 * this table names the caller the same way.
 * @param {CallerKind} caller @returns {string}
 */
export function callerLabel(caller) {
  return Object.hasOwn(WHO, caller) ? WHO[caller] : String(caller);
}

const RANK = Object.freeze({ direct: 0, propose: 1, refuse: 2 });

/**
 * The stricter of two verdicts, so a caller with reasons of its own (a structural edit in one
 * master, anatomy tags) can combine them with decide's.
 * @param {Verdict} a @param {Verdict} b @returns {Verdict}
 */
export function stricter(a, b) {
  return RANK[b] > RANK[a] ? b : a;
}

/**
 * Whether one caller's row is at least as strict as another's in every column. A "# by <caller>" line in
 * a script may put the next act under the marked caller's row only when this holds for the marked caller
 * against the one running (runCommand in src/agent/cli.js), so a mark can tighten and never loosen: a CI
 * run that reads "# by shell" stays CI. A kind the table does not have is never at least as strict.
 * @param {CallerKind} caller the row asked about @param {CallerKind} than the row it is held against
 * @returns {boolean}
 */
export function noLooser(caller, than) {
  if (!Object.hasOwn(POLICY, caller) || !Object.hasOwn(POLICY, than)) return false;
  return Object.keys(POLICY[than]).every((column) => RANK[POLICY[caller][/** @type {PolicyColumn} */ (column)]] >= RANK[POLICY[than][/** @type {PolicyColumn} */ (column)]]);
}

/** A count decide was given, or an error that names it. @param {string} what @param {unknown} n @param {string} example @returns {number} */
function count(what, n, example) {
  if (typeof n !== 'number' || !Number.isFinite(n) || n < 0) throw new Error(`decide: ${what} must be a number of 0 or more, such as ${example}; got ${JSON.stringify(n) ?? 'nothing'}`);
  return n;
}

/**
 * What a caller gets for an act.
 * @param {CallerKind} caller
 * @param {PolicyAct} act
 * @param {PolicySettings} settings the font's settings.agent: reviewThreshold.glyphs and alwaysPropose split the columns
 * @returns {PolicyDecision}
 */
export function decide(caller, act, settings) {
  if (!Object.hasOwn(POLICY, caller)) throw new Error(`decide: no caller kind ${JSON.stringify(caller)}; give one of ${CALLER_KINDS.join(', ')}`);
  if (!act || typeof act !== 'object') throw new Error('decide: give the act, such as { glyphs: 3, ops: ["moveNodes"] } or { read: true }');
  if (!settings?.reviewThreshold || !Array.isArray(settings.alwaysPropose)) throw new Error("decide: give the font's settings.agent, with reviewThreshold.glyphs and alwaysPropose");
  const row = POLICY[caller];
  if (act.read) {
    if (act.export || act.ops?.length || act.glyphs || act.pairs || act.unseen) throw new Error('decide: a read changes nothing, so it takes no export, ops, glyphs, pairs or unseen; give those as an edit or an export');
    return { verdict: row.read, column: 'read', reason: null };
  }
  const limit = count('reviewThreshold.glyphs', settings.reviewThreshold.glyphs, '20');
  const ops = [...new Set(act.ops ?? [])];
  // "export" in ops is the same act as export: true.
  const exporting = !!act.export || ops.includes('export');
  const glyphs = act.glyphs === undefined && exporting ? 0 : count('glyphs', act.glyphs, '3');
  const pairs = act.pairs === undefined ? 0 : count('pairs', act.pairs, '12');
  const who = WHO[caller];
  const there = /** @type {Record<string, string>} */ (ELSEWHERE)[caller] ?? 'in the app';

  /** @type {{ column: PolicyColumn, held: string, refused: string, forRequest?: true }[]} */
  const falls = [];
  if (act.unseen) falls.push({ column: 'unseen', held: 'it writes a value that changed since', refused: `${who} has not been told of a change to what this edit writes` });
  // An export is a column of its own while alwaysPropose lists it; without it, an export is judged as
  // an ordinary edit, as the setting worked before the table. A refusal stands either way.
  // A row that refuses edits but not exports (ci) is judged on the export column too: its export builds
  // files beside the font and changes nothing in it.
  if (exporting && (settings.alwaysPropose.includes('export') || row.export === 'refuse' || row.edit === 'refuse')) {
    falls.push({ column: 'export', held: 'export always asks for review', refused: `${who} may not write a font file; export it ${there}` });
  }
  const listed = ops.filter((op) => op !== 'export' && settings.alwaysPropose.includes(op));
  if (listed.length) {
    const names = listed.join(', ');
    falls.push({ column: 'listed', held: `${names} always ${listed.length === 1 ? 'asks' : 'ask'} for review`, refused: `${who} may not run ${names}; run ${listed.length === 1 ? 'it' : 'them'} ${there}` });
  }
  if (glyphs > limit || pairs > limit) {
    // The held wording is the one the edit tool gave before the table, which the agent and the evals read.
    const what = glyphs > limit ? `${glyphs} ${glyphs === 1 ? 'glyph' : 'glyphs'}` : `${pairs} kerning ${pairs === 1 ? 'pair' : 'pairs'}`;
    falls.push({ column: 'large', held: `${glyphs > limit ? 'touches' : 'changes'} ${what}, more than ${limit}`, refused: `${who} may not change ${what} at once; make the change ${there}` });
  } else if (act.request) {
    const { changed, adds } = act.request;
    for (const [kind, one, many] of /** @type {const} */ ([['glyphs', 'glyph', 'glyphs'], ['pairs', 'kerning pair', 'kerning pairs']])) {
      const more = count(`request.adds.${kind}`, adds[kind] ?? 0, '3'), before = count(`request.changed.${kind}`, changed[kind] ?? 0, '18');
      if (!more || before + more <= limit) continue;
      const what = `${more} ${more === 1 ? one : many}`;
      falls.push({ column: 'large', held: `adds ${what} to the ${before} this request changed, more than ${limit}`, refused: `${who} may not change ${before + more} ${many} in one request; make the change ${there}`, forRequest: true });
      break;
    }
  }
  // An export that changes no glyph, pair or op of its own is not an edit: the export column alone judges
  // it. In every row but ci's the export column is at least as strict as the edit column, so this changes
  // no other verdict.
  const exportOnly = !act.unseen && falls.length === 1 && falls[0].column === 'export' && !glyphs && !pairs && ops.every((op) => op === 'export');
  if (!exportOnly) falls.push({ column: 'edit', held: `edits by ${who} are reviewed first`, refused: `${who} may not edit the font${Object.hasOwn(ELSEWHERE, caller) ? `; make the change ${there}` : ''}` });
  // The column with the strictest verdict; on a tie, the first (unseen, then export, then listed, then large, then edit) names it.
  let worst = falls[0];
  for (const f of falls) if (RANK[row[f.column]] > RANK[row[worst.column]]) worst = f;
  const verdict = row[worst.column];
  return { verdict, column: worst.column, reason: verdict === 'direct' ? null : verdict === 'refuse' ? worst.refused : worst.held, ...(verdict !== 'direct' && worst.forRequest ? { forRequest: true } : {}) };
}
