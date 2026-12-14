// The header of a saved session script (docs/design/foundation-gaps.md, "Saved, versioned scripts"):
// comment lines ahead of the acts that say which format the file is, which op set wrote it, which
// project it belongs to and which model it starts from. They are comments, so runCommand skips them
// and a script with a header replays as one without.
//
//   # stemma-script 1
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

/** @typedef {{ format: number, ops: { version: string, used: Record<string, string> } | null, font: string | null, from: string | null }} ScriptHeader */

/** The format this module writes. A reader refuses a newer one. */
export const SCRIPT_FORMAT = 1;

/**
 * The header lines of a saved script.
 * @param {{ registry: { version: () => string, opVersions: (names?: string[]) => Record<string, string> }, used?: string[], project?: string | null, from?: string | null }} opts
 *   used: the ops the script ran; project: the project's id; from: modelDigest of the font the script starts from
 * @returns {string}
 */
export function scriptHeader({ registry, used = [], project = null, from = null }) {
  const ops = Object.entries(registry.opVersions(used)).map(([n, v]) => ` ${n}=${v}`).join('');
  return [
    `# stemma-script ${SCRIPT_FORMAT}`,
    `# ops ${registry.version()}${ops}`,
    ...(project ? [`# font ${project}`] : []),
    ...(from ? [`# from ${from}`] : []),
  ].join('\n');
}

/**
 * What a script's header says: read from the comment lines it opens with, up to the first line that
 * is not one. Null when the script has no "# stemma-script" line (a transcript, an older script).
 * @param {string} text
 * @returns {ScriptHeader | null}
 */
export function readScriptHeader(text) {
  /** @type {ScriptHeader | null} */
  let header = null;
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (!line) continue;
    if (!line.startsWith('#')) break;
    const m = line.match(/^#\s*(stemma-script|ops|font|from)\s+(.*)$/);
    if (!m) continue;
    const [, key, rest] = m;
    if (key === 'stemma-script') {
      const format = Number(rest.trim());
      if (!Number.isInteger(format) || format < 1) throw new Error(`"# stemma-script ${rest}" is no format number`);
      if (format > SCRIPT_FORMAT) throw new Error(`This script is format ${format}; this Stemma reads format ${SCRIPT_FORMAT} and older. Update Stemma to replay it.`);
      header = { format, ops: null, font: null, from: null };
    } else if (!header) continue;
    else if (key === 'ops') {
      const [version = '', ...pairs] = rest.trim().split(/\s+/);
      /** @type {Record<string, string>} */
      const used = {};
      for (const p of pairs) {
        const eq = p.lastIndexOf('=');
        if (eq > 0) used[p.slice(0, eq)] = p.slice(eq + 1);
      }
      header.ops = { version, used };
    } else header[key] = rest.trim();
  }
  return header;
}

/**
 * The ops a script used whose version is not the registry's now (changed) or that the registry no
 * longer has under that name or an old one (gone), and a warning naming them; same: the whole op set
 * is the one that wrote the script. A header with no "# ops" line can tell nothing: every list empty.
 * @param {ScriptHeader | null} header
 * @param {{ version: () => string, opVersions: (names?: string[]) => Record<string, string>, has: (name: string) => boolean }} registry
 * @returns {{ same: boolean, changed: string[], gone: string[], warning: string | null }}
 */
export function opsDrift(header, registry) {
  if (!header?.ops) return { same: false, changed: [], gone: [], warning: null };
  const same = header.ops.version === registry.version();
  const names = Object.keys(header.ops.used);
  const gone = names.filter((n) => !registry.has(n));
  // A name saved then that is an old name now is compared as the op it names.
  const changed = names.filter((n) => registry.has(n) && Object.values(registry.opVersions([n]))[0] !== header.ops?.used[n]);
  const parts = [];
  if (changed.length) parts.push(`${changed.join(', ')} ${changed.length === 1 ? 'reads its' : 'read their'} arguments differently now`);
  if (gone.length) parts.push(`${gone.join(', ')} ${gone.length === 1 ? 'is' : 'are'} gone`);
  const warning = parts.length ? `This script was written by another op set: ${parts.join('; ')}. A line that uses ${changed.length + gone.length === 1 ? 'it' : 'them'} may fail to replay.` : null;
  return { same, changed, gone, warning };
}
