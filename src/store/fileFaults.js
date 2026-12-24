// A file an open cannot read. The error that stops the open says which file it is (#966), and stemma triage (bin/triage.mjs)
// goes on past it to find the others: it gives the readers a map of faults, which gets the file and its error, and the file
// is then read as if it were not there. Without the map, as in every open, the first fault stops the reading.
//
// Exports: fileError, passFault, readOf, and inGlyph for a file that holds many glyphs.

/** The faults found so far, by the file's path in the tree. A file has one: a reader stops at the first. @typedef {Map<string, Error>} FileFaults */

/** The error with its file, as the property file and in its words, unless they name it already. @param {string} file @param {any} err @returns {Error & { file: string }} */
export function fileError(file, err) {
  const said = String(err?.message ?? err);
  return Object.assign(new Error(said.includes(file) ? said : `${file}: ${said.replace(/^\.glyphs: /, '')}`, { cause: err }), { file });
}

/** Stop at a fault, or note it and go on. @param {string} file @param {any} err @param {FileFaults} [faults] */
export function passFault(file, err, faults) {
  if (!faults) throw fileError(file, err);
  if (!faults.has(file)) faults.set(file, err);
}

/** What read gives for a file; undefined past a fault. @template T @param {string} file @param {() => T} read @param {FileFaults} [faults] @returns {T | undefined} */
export function readOf(file, read, faults) {
  try { return read(); } catch (err) { passFault(file, err, faults); return undefined; }
}

/** What read gives for one glyph of a Glyphs file; an error says which glyph. @template T @param {any} name @param {() => T} read @returns {T} */
export function inGlyph(name, read) {
  try { return read(); } catch (err) { throw new Error(`the glyph ${String(name)}: ${/** @type {Error} */ (err).message.replace(/^\.glyphs: /, '')}`, { cause: err }); }
}
