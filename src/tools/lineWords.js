// The values of a tool call as words of its command line (docs/design/agent-tool-api.md, "The session script").
// An ordinary value stands bare, as a person types it; one that a reader would take for more, less or something
// else (a separator, a flag, a second line) is quoted, so a recorded line is one command with the values of the call.
//
//   word('n ; glyph o')         "n ; glyph o"        a name; an empty one is ""
//   handleWord('$c1')           $c1                  a name that may be a set's or a proposal's handle
//   phrase('all / all >> corner')                    a selector or other text of several words, bare when it can be
//   listWord(['n4', 'a,b'])     '["n4","a,b"]'       names joined with commas, or as JSON when one holds a comma
//   readList(word)              ['n4', 'n7']         either spelling of a list, read back
//   whyTail('Wider n')          -- Wider n           a why; --why "…" for one that would not read back after --
//   jsonBody(steps, tail)       a JSON body, its text spelled by code when the line would split in it
//   paramWords(params, taken)   --depth 0.5stem --shape round
//   readParam('"20"')           '20'                 a parameter that is text although it reads as a number

import { quoteWord, jsonWord, wordsOf, LINE_END } from '../core/words.js';

/** A set's or a proposal's handle, which stands bare: $c1, $traps. */
const HANDLE = /^\$[A-Za-z_]\w*$/;
/** A separator between two commands, as the pipeline splits on it (src/agent/pipeline.js). */
const SEPARATOR = /(?:^|\s)[;|](?:\s|$)/;
/** Set algebra ($a & $b, then any more), which the command line works out before a command reads its words. */
export const ALGEBRA = /(\$[A-Za-z_]\w*)((?:\s+[&+-]\s+\$[A-Za-z_]\w*)+)/;
/** A word that starts with -- is a flag or the start of a why. */
const DASHES = /(?:^|\s)--/;
/** A lookup is never replayed, so a line that seems to hold one is refused whole (src/agent/cli.js, commandEcho). */
const LOOKUP = { test: (/** @type {string} */ v) => /[|;].*lookupreference/s.test(v.toLowerCase()) };

/** A value in quotes even when it could stand bare, for a place where a bare word means something else. @param {string} v */
function quoted(v) {
  const w = quoteWord(v);
  if (w !== v) return w;
  // A value quoteWord leaves bare holds no space and no ', so only its codes need care: \u0022 as typed stays \u0022.
  const q = v.includes('"') ? "'" : '"';
  return q + v.replace(/\\u(?=00(?:22|27|2d|5c|0a|0d)|202[89])/g, '\\u005cu') + q;
}

/** A recipe as one word. One that reads as a flag spells its first dash, since recipes takes a quoted "--build" as the flag. @param {string} v */
export const recipeWord = (v) => word(v).replace(/^(["'])-(?=-)/, '$1\\u002d');

/** A name or text as one word. @param {string} v */
export const word = (v) => (LOOKUP.test(v) ? quoted(v) : quoteWord(v));

/** A name as one word, where a set's or a proposal's handle may stand. @param {string} v */
export const handleWord = (v) => (HANDLE.test(v) ? v : word(v));

/** A proposal's handle, or in quotes anything else, so commit reads it as the proposal it names and not as none. @param {string} v */
export const proposalWord = (v) => (HANDLE.test(v) ? v : quoted(v));

/** A glyph name where a bare word may be several names joined with commas, or one of these words. @param {string} v @param {string[]} [taken] */
export const nameWord = (v, taken = []) => (v.includes(',') || taken.includes(v) ? quoted(v) : word(v));

/** Whether every quote in a text opens at the start of a word and is closed, as the pipeline steps over it. @param {string} v */
const quotesPair = (v) => !/["']/.test(v.replace(/(?<=^|[\s=(,[{])(?:"[^"]*"|'[^']*')/g, ''));

/** A text of several words, such as a selector: bare when the line then reads as the same text. @param {string} v */
export function phrase(v) {
  if (HANDLE.test(v)) return v;
  const bare = v && v === v.trim() && !LINE_END.test(v) && !/^["']/.test(v) && quotesPair(v)
    && !SEPARATOR.test(v) && !ALGEBRA.test(v) && !DASHES.test(v) && !LOOKUP.test(v);
  return bare ? v : quoted(v);
}

/**
 * A selector among other words, which apply reads word by word: bare only when the words join to the same text.
 * open: the treatment before it is no treatment's id, so its name might go on into this text ("ink" and "trap").
 * @param {string} v @param {boolean} [open]
 */
export function phraseOfWords(v, open = false) {
  if (open && /^[\p{L}\p{N}]/u.test(v)) return quoted(v);
  const words = wordsOf(v).map((w) => w.text);
  // The treatment before it may be several words, and the lexicon passes over a word with no letter or digit ("ink trap #").
  return words.join(' ') === v && /[\p{L}\p{N}]/u.test(words[0]) && !words.some((w) => /^\w+=/.test(w)) ? phrase(v) : quoted(v);
}

/** Several names as one word. pairs: they are pairs such as zero=zero.slash. @param {string[]} list @param {{ pairs?: boolean }} [o] */
export function listWord(list, { pairs = false } = {}) {
  const joined = list.join(',');
  const bare = joined && list.every((v) => v && !v.includes(',') && (HANDLE.test(v) || word(v) === v)) && joined !== 'none' && !joined.startsWith('[') && (pairs || !/^\w+=/.test(joined));
  return bare ? joined : quoted(JSON.stringify(list));
}

/**
 * A list as listWord writes it: names joined with commas, or a JSON list of them in quotes. A bare ["o"] is a name.
 * @param {{ text: string, quoted: boolean }} word @returns {string[]}
 */
export function readList({ text, quoted: inQuotes }) {
  if (inQuotes && text.startsWith('[')) {
    try {
      const list = JSON.parse(text);
      if (Array.isArray(list) && list.every((v) => typeof v === 'string')) return list;
    } catch { /* not JSON: a name that starts with a bracket, read as before */ }
  }
  return text.split(',');
}

/** The why at a line's end, with the space before it; nothing for none. @param {string | undefined} why */
export function whyTail(why) {
  if (!why) return '';
  const bare = why === why.trim() && !LINE_END.test(why) && !DASHES.test(why) && !LOOKUP.test(why);
  return bare ? ` -- ${why}` : ` --why ${quoted(why)}`;
}

/**
 * A value as the JSON body of a line. The pipeline finds a string's end only roughly, so a bracket or a quote
 * inside one could end the body early and let a ; or | after it start a command. In a line that holds one, the
 * characters that could are spelled by their code, which JSON reads itself.
 * @param {any} value @param {string} [tail] the rest of the line
 */
export function jsonBody(value, tail = '') {
  const body = jsonWord(value);
  const strings = /"(?:[^"\\]|\\.)*"/g;
  if (!SEPARATOR.test(body + tail) || !body.match(strings)?.some((s) => /['"()[\]{}]/.test(s.slice(1, -1)))) return body;
  const code = (/** @type {string} */ c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`;
  return body.replace(strings, (s) => `"${s.slice(1, -1).replace(/\\"/g, code('"')).replace(/['()[\]{};|]/g, code)}"`);
}

/** A parameter's name that no line can spell. The caller adds the names there are (modelTools.js, callLine). */
export class ParameterName extends Error {
  /** @param {string} tool @param {string} name */
  constructor(tool, name) { super(`${tool}: ${JSON.stringify(name)} is no parameter of a treatment.`); }
}

/** What the command line makes of a parameter's word: a number, a switch, JSON, or the text. @param {string} v */
const readsAsText = (v) => !/^(?:true|false|null|-?\d+(?:\.\d+)?)$/.test(v) && !/^["[{]/.test(v);

/**
 * Parameters as --name value words. A name the command could not read back, or would read as a flag of its own
 * (taken), is refused: no treatment has such a parameter, so the call could only fail.
 * @param {string} tool @param {Record<string, any>} params @param {string[]} taken
 * @returns {string[]}
 */
export function paramWords(tool, params, taken) {
  return Object.entries(params).map(([k, v]) => {
    if (!/^[A-Za-z]\w*$/.test(k) || taken.includes(k)) throw new ParameterName(tool, k);
    return `--${k} ${word(typeof v === 'string' && readsAsText(v) ? v : JSON.stringify(v))}`;
  });
}

/** A parameter's text when it is a JSON string ("20" as text, not the number), else the word as it is. @param {string} text */
export function readParam(text) {
  if (!/^".*"$/s.test(text)) return { text, literal: false };
  try { return { text: /** @type {string} */ (JSON.parse(text)), literal: true }; } catch { return { text, literal: false }; }
}
