// The header of a saved session script (docs/design/foundation-gaps.md, "Saved, versioned scripts"):
// comment lines ahead of the acts that say which format the file is, which op set wrote it, which
// project it belongs to and which model it starts from. They are comments, so runCommand skips them
// and a script with a header replays as one without.
//
//   # stemma-script 3
//   # ops cf473449 createGlyph=a5842bf0 moveNodes=73aa3528
//   # font 01JF…
//   # from sha256:…
//
// "# ops" carries the op set's version (registry.version()) and the version of each op the script
// used (registry.opVersions(names)), so a replay on a newer op set can name the ops whose arguments
// changed instead of failing on a line that no longer parses.
//
//   scriptHeader({ registry, used, project, from })   the header lines, joined
//   readScriptHeader(text)                             what a script's header says, or null
//   opsDrift(header, registry)                         the used ops whose version changed or that are gone
//   replayScript(text, { registry, run })              replay it line by line, with that warning

/** @typedef {{ format: number, ops: { version: string, used: Record<string, string> } | null, font: string | null, from: string | null }} ScriptHeader */

/**
 * The format this module writes. A reader refuses a newer one. Format 2 marks an agent act the caller
 * policy held with a "# by agent" line before it. Format 3 marks a held act of any caller that
 * proposes ("# by mcp", "# by web"), so a format 2 reader, which would read that line as a plain comment
 * and apply the act directly, refuses the file instead. A CI run's "# by ci" marks made no format 4: a
 * CI run cannot save, so no saved file holds one, and a bump would only have made every other caller's
 * file unreadable to a format 3 reader (docs/design/cli-ideas.md, the decision of 15 December 2026). Format 4 is a
 * file that holds HELD_MARK, which a format 3 reader would read as a comment and apply the act; Format 5 is a
 * file that holds a "# seq" line, format 6 one that holds KEEP_MARK and format 7 one that holds WHOLE_MARK, for the same reason; every other file is still written as format 3, so an older Stemma reads it.
 * Format 1 was written while every caller was judged as the agent is now, so replayScript runs each of
 * its acts under the agent's row.
 */
export const SCRIPT_FORMAT = 3;

/** The format it writes for a file that holds HELD_MARK. */
export const HELD_FORMAT = 4;

/** The format it writes for a file that holds a "# seq" line (#1034): an older reader would take the line for a comment and give other ids. */
export const SEQ_FORMAT = 5;

/** The format it writes for a file that holds KEEP_MARK: an older reader would draw over the corrections. */
export const KEEP_FORMAT = 6;

/** The newest format this module reads, and the one it writes for a file that holds WHOLE_MARK: an older reader would skip, refuse or draw over other letters. */
export const NEWEST_FORMAT = 7;

/**
 * The line before an act whose system redraw was given the name of a letter edited by hand, and kept its corrections or was refused for
 * them. Saved scripts from before that have no such line, and there naming the letter drew over them, so a replayed act without it does too.
 */
export const KEEP_MARK = '# redraw keeps corrections';

/** Whether a line of a script is KEEP_MARK, as a replay reads it. @param {string} line */
export const isKeepMark = (line) => /^#\s*redraw keeps corrections$/.test(line.trim());

/**
 * The line before an act whose system redraw met a letter it reads otherwise than it did before 26 December 2026: one with a master added
 * as a copy, a kept curve or terminal the font no longer has, or an intermediate or smart layer. A replayed act without it reads the
 * letter's record as it was read then (olderRecord), so a script saved before still gives the outlines it gave.
 */
export const WHOLE_MARK = '# redraw reads the whole record';

/** Whether a line of a script is WHOLE_MARK, as a replay reads it. @param {string} line */
export const isWholeMark = (line) => /^#\s*redraw reads the whole record$/.test(line.trim());

/** Whether a line of a script is a "# seq" line. @param {string} line */
const isSeqLine = (line) => /^#\s*seq\s/.test(line.trim());

/**
 * What the text after "# seq" says: the counter each layer starts the next act from, by glyph name and layer, as JSON, since a
 * name can hold any sign. A start font's glyph may get its id only when a session opens it, so an id would not be the replay's.
 * @param {string} text @returns {Record<string, Record<string, number>>}
 */
export function readSeqLine(text) {
  const bad = () => new Error(`"# seq" cannot be read: it gives counters by glyph name and layer, such as {"v":{"m1":9}}; got ${text.trim().slice(0, 80)}`);
  let v;
  try { v = JSON.parse(text); } catch { throw bad(); }
  const isObject = (/** @type {any} */ x) => x !== null && typeof x === 'object' && !Array.isArray(x);
  if (!isObject(v) || !Object.values(v).every((l) => isObject(l) && Object.values(l).every((n) => Number.isInteger(n) && /** @type {number} */ (n) >= 0))) throw bad();
  return v;
}

/**
 * The line before an act of the chat's agent that was held, or refused, for what its request had changed before it. A
 * replay has no requests to count, so the act is held again because the line says so, under the agent's row.
 */
export const HELD_MARK = '# held for its request';

/** Whether a line of a script is HELD_MARK, as a replay reads it. @param {string} line */
export const isHeldMark = (line) => /^#\s*held for its request$/.test(line.trim());

/**
 * The header lines of a saved script. A newline in project or from is taken out, so neither can add
 * a line of its own.
 * @param {{ registry: { version: () => string, opVersions: (names?: string[]) => Record<string, string> }, used?: string[], project?: string | null, from?: string | null, lines?: readonly string[] }} opts
 *   used: the ops the script ran; project: the project's id; from: modelDigest of the font the script starts from; lines: the script's own, which say its format
 * @returns {string}
 */
export function scriptHeader({ registry, used = [], project = null, from = null, lines = [] }) {
  const ops = Object.entries(registry.opVersions(used)).map(([n, v]) => ` ${n}=${v}`).join('');
  const one = (/** @type {string} */ x) => x.replace(/\s+/g, ' ').trim();
  return [
    `# stemma-script ${lines.some(isWholeMark) ? NEWEST_FORMAT : lines.some(isKeepMark) ? KEEP_FORMAT : lines.some(isSeqLine) ? SEQ_FORMAT : lines.some(isHeldMark) ? HELD_FORMAT : SCRIPT_FORMAT}`,
    `# ops ${registry.version()}${ops}`,
    ...(project ? [`# font ${one(project)}`] : []),
    ...(from ? [`# from ${one(from)}`] : []),
  ].join('\n');
}

/**
 * What a script's header says. The header is the "# stemma-script" line, which must be the first
 * line that is not blank, and the "# ops", "# font" and "# from" lines right after it; it ends at
 * the first line that is none of these, so a later comment ("# from Kim: bolder") is never read as
 * a header field. Each field is read once: a second "# ops" line is not part of the header. Null
 * when the script opens with anything else (a transcript, an older script).
 * @param {string} text
 * @returns {ScriptHeader | null}
 */
export function readScriptHeader(text) {
  const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);
  const first = lines[0]?.match(/^#\s*stemma-script\s+(.*)$/);
  if (!first) return null;
  const given = first[1].trim();
  if (!/^\d+$/.test(given) || Number(given) < 1) throw new Error(`"# stemma-script ${given}" names no format: the first line of a saved script is "# stemma-script ${SCRIPT_FORMAT}"`);
  const format = Number(given);
  if (format > NEWEST_FORMAT) throw new Error(`This script is format ${format}; this Stemma reads format ${NEWEST_FORMAT} and older. Update Stemma to replay it.`);
  /** @type {ScriptHeader} */
  const header = { format, ops: null, font: null, from: null };
  for (const line of lines.slice(1)) {
    const m = line.match(/^#\s*(ops|font|from)\s+(.*)$/);
    if (!m) break;
    const [, key, rest] = m;
    if (header[/** @type {'ops' | 'font' | 'from'} */ (key)] !== null) break;
    if (key === 'ops') {
      const [version = '', ...pairs] = rest.trim().split(/\s+/);
      /** @type {Record<string, string>} */
      const used = {};
      for (const p of pairs) {
        // The name runs up to the last "=", so a name that holds one keeps it. No op is called __proto__.
        const eq = p.lastIndexOf('=');
        if (eq > 0 && p.slice(0, eq) !== '__proto__') used[p.slice(0, eq)] = p.slice(eq + 1);
      }
      header.ops = { version, used };
    } else header[/** @type {'font' | 'from'} */ (key)] = rest.trim();
  }
  return header;
}

/**
 * The ops a script used whose version is not the registry's now (changed: their arguments or the
 * old spellings they take) or that the registry no longer has under that name or an old one (gone),
 * and a warning naming them; same: the whole op set is the one that wrote the script. A header whose
 * "# ops" line names no ops warns when the op set differs at all, since it cannot say which. A header
 * with no "# ops" line can tell nothing.
 * @param {ScriptHeader | null} header
 * @param {{ version: () => string, opVersions: (names?: string[]) => Record<string, string>, has: (name: string) => boolean }} registry
 * @returns {{ same: boolean, changed: string[], gone: string[], warning: string | null }}
 */
export function opsDrift(header, registry) {
  if (!header?.ops) return { same: false, changed: [], gone: [], warning: null };
  const used = header.ops.used;
  const same = header.ops.version === registry.version();
  const names = Object.keys(used);
  const gone = names.filter((n) => !registry.has(n));
  // A name saved then that is an old name now is compared as the operation it names.
  const changed = names.filter((n) => registry.has(n) && Object.values(registry.opVersions([n]))[0] !== used[n]);
  /** @type {string | null} */
  let warning = null;
  if (changed.length || gone.length) {
    const parts = [];
    if (changed.length) parts.push(`${changed.join(', ')} ${changed.length === 1 ? 'takes' : 'take'} different arguments now`);
    if (gone.length) parts.push(`${gone.join(', ')} no longer ${gone.length === 1 ? 'exists' : 'exist'}`);
    const help = changed.length ? ` Run "describe ${changed[0]}" for its current arguments.` : '';
    warning = `This script was saved by another version of Stemma: ${parts.join('; ')}. Lines that use ${changed.length + gone.length === 1 ? 'it' : 'them'} may fail: replay, then fix the line it stops on.${help}`;
  } else if (!same && !names.length) {
    warning = 'This script was saved by another version of Stemma, and its header does not say which operations it used. A line may fail: replay, then fix the line it stops on.';
  }
  return { same, changed, gone, warning };
}

/**
 * Replay a saved script, line by line, through run (runCommand on a session opened at the font the
 * script starts from, with record: false). Header and other comments run nothing, "# ids" lines give
 * the next act its ids, and a "# failed" line must fail again. Stops at the first line that fails
 * when it ran live. Returns the drift warning (opsDrift) and what did not replay.
 * @param {string} text
 * @param {{ registry: Parameters<typeof opsDrift>[1], run: (line: string, opts: { replay: boolean }) => Promise<unknown> }} opts run passes its second argument on to runCommand
 * @returns {Promise<{ warning: string | null, failures: string[] }>}
 */
export async function replayScript(text, { registry, run }) {
  const header = readScriptHeader(text);
  const { warning } = opsDrift(header, registry);
  // A text whose header names a format is a saved script, and each of its lines goes as a replay's (runCommand): only then does a "# seq" line
  // count, and an act without one has no floor (#1034). Lines with no header run live, as they do in the binary.
  const replay = header !== null;
  /** @type {string[]} */
  const failures = [];
  for (const raw of text.split('\n')) {
    const failed = raw.match(/^#\s*failed \([^)]*\):\s*(.*)$/);
    const line = failed ? failed[1] : raw;
    /** @type {any} */
    let err = null;
    // Format 1: every act ran under what is now the agent's row, so each replays under it (SCRIPT_FORMAT).
    if (header?.format === 1 && line.trim() && !line.trim().startsWith('#')) await run('# by agent', { replay });
    try { await run(line, { replay }); } catch (x) { err = x; }
    if (err && !failed) { failures.push(`${line} failed on replay: ${err?.message ?? err}`); break; }
    if (!err && failed) failures.push(`${line} failed when it was saved but ran on replay`);
  }
  return { warning, failures };
}
