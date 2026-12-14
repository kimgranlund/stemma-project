// Who may change the font directly: one table, keyed by the kind of caller and by what an act does,
// so every surface (the canvas, the chat, the shell, an MCP client, a web page) is governed the same
// way (docs/design/foundation-gaps.md, "Caller policy table"). The surface sets the caller kind; a
// caller never names its own.
//
//   decide('agent', { glyphs: 42, ops: ['moveNodes'] }, settingsOf(font).agent)
//     -> { verdict: 'propose', reason: 'it changes 42 glyphs; more than 20 are reviewed first', column: 'large' }
//
// The font's settings.agent (reviewThreshold.glyphs, alwaysPropose) sets where the columns split;
// the table says what each caller gets in each column. The verdict is the strictest of the columns an
// act falls in: refuse over propose over direct.

/** The kinds of caller, as the surface names them. @typedef {'person' | 'agent' | 'shell' | 'mcp' | 'web'} CallerKind */
/** What a caller gets: run it, make it a proposal the person accepts, or refuse it. @typedef {'direct' | 'propose' | 'refuse'} Verdict */
/** The columns of the table. @typedef {'read' | 'edit' | 'large' | 'listed' | 'export'} PolicyColumn */

/** Every caller kind, in the table's order. @type {readonly CallerKind[]} */
export const CALLER_KINDS = Object.freeze(['person', 'agent', 'shell', 'mcp', 'web']);

/**
 * The table, approved by Kim on 14 December 2026. Columns: read; an edit of up to reviewThreshold
 * glyphs (edit); an edit of more (large); an edit that runs an op in alwaysPropose (listed); an export.
 * @type {Readonly<Record<CallerKind, Readonly<Record<PolicyColumn, Verdict>>>>}
 */
export const POLICY = Object.freeze({
  person: Object.freeze({ read: 'direct', edit: 'direct', large: 'direct', listed: 'direct', export: 'direct' }),
  agent: Object.freeze({ read: 'direct', edit: 'direct', large: 'propose', listed: 'propose', export: 'propose' }),
  shell: Object.freeze({ read: 'direct', edit: 'direct', large: 'direct', listed: 'direct', export: 'direct' }),
  mcp: Object.freeze({ read: 'direct', edit: 'propose', large: 'propose', listed: 'propose', export: 'propose' }),
  web: Object.freeze({ read: 'direct', edit: 'propose', large: 'propose', listed: 'refuse', export: 'refuse' }),
});

const RANK = /** @type {const} */ ({ direct: 0, propose: 1, refuse: 2 });

/**
 * What a caller gets for an act.
 * act.read: the act only reads. act.export: it writes a font file. act.glyphs: how many glyphs an
 * edit changes (a kerning edit counts the pairs it changes). act.ops: the ops it runs.
 * settings: the font's settings.agent; reviewThreshold.glyphs and alwaysPropose are read from it.
 * @param {CallerKind} caller
 * @param {{ read?: boolean, export?: boolean, glyphs?: number, ops?: string[] }} act
 * @param {{ reviewThreshold: { glyphs: number }, alwaysPropose: readonly string[] }} settings
 * @returns {{ verdict: Verdict, column: PolicyColumn, reason: string | null }}
 */
export function decide(caller, act, settings) {
  const row = POLICY[caller];
  if (!row) throw new Error(`decide: no caller kind "${caller}"; give one of ${CALLER_KINDS.join(', ')}`);
  if (act.read) return { verdict: row.read, column: 'read', reason: null };
  const limit = settings.reviewThreshold.glyphs;
  /** @type {{ column: PolicyColumn, reason: string }[]} */
  const falls = [];
  if (act.export) falls.push({ column: 'export', reason: 'it writes a font file' });
  const listed = (act.ops ?? []).filter((op) => settings.alwaysPropose.includes(op));
  if (listed.length) falls.push({ column: 'listed', reason: `${listed.join(', ')} ${listed.length === 1 ? 'is' : 'are'} always reviewed first (alwaysPropose)` });
  const n = act.glyphs ?? 0;
  if (n > limit) falls.push({ column: 'large', reason: `it changes ${n} glyphs; more than ${limit} are reviewed first (reviewThreshold)` });
  if (!falls.length) return { verdict: row.edit, column: 'edit', reason: null };
  // The column with the strictest verdict; on a tie, the first (export, then listed, then large) names it.
  let worst = falls[0];
  for (const f of falls) if (RANK[row[f.column]] > RANK[row[worst.column]]) worst = f;
  const verdict = RANK[row.edit] > RANK[row[worst.column]] ? row.edit : row[worst.column];
  // A verdict of direct needs no reason: nothing is held back.
  return { verdict, column: worst.column, reason: verdict === 'direct' ? null : worst.reason };
}
