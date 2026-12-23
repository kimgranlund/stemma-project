// The words of a command line: how a value is written into one and read back (#705). Every writer of a
// line (a tool's CLI spelling, the session script, a pane's button) quotes with quoteWord, and every
// command reads its words here, so a name or text replays as it was, quotes and dashes included.
//
//   quoteWord("it's")          "it's" in double quotes; a plain word stays bare
//   quoteWord(`it's "x"`)      "it's \u0022x\u0022": a value that holds both kinds spells its double quotes
//   wordsOf('save --as "A B"')   [{ text: 'save', … }, { text: '--as', … }, { text: 'A B', quoted: true, … }]
//   takeOption(rest, 'master') the value of --master, and the line without it
//   hideQuoted(rest)           the line with its quoted values filled in, to look for flags and the why
//   jsonWord(steps)            a JSON body that no reader mistakes for flags or a why
//
// A quoted run never holds its own quote character, so everything that steps over runs without reading
// them (the pipeline's split, the flag checks) finds where one ends. The escapes are JSON's, and only these
// eight are read; any other backslash is a backslash.

/** A word as typed: quoted runs may sit inside one, and a quote with no partner is an ordinary character. */
const WORD = /(?:"[^"]*"|'[^']*'|[^\s"']+|["'])+/g;

/** The characters a quoted word may spell, by their code. @type {Record<string, string>} */
const SPELLED = { '0022': '"', '0027': "'", '002d': '-', '005c': '\\', '000a': '\n', '000d': '\r', 2028: '\u2028', 2029: '\u2029' };
const ESCAPE = /\\u(0022|0027|002d|005c|000a|000d|2028|2029)/g;

/** A character some reader of lines ends a line at: node:readline splits on all four, so none may stand in a line. */
export const LINE_END = /[\n\r\u2028\u2029]/;
/** U+2028 and U+2029 by their code, which JSON and a quoted word both read. @param {string} s */
export const spellSeparators = (s) => s.replace(/[\u2028\u2029]/g, (c) => `\\u${c.charCodeAt(0).toString(16)}`);

const decode = (/** @type {string} */ s) => s.replace(ESCAPE, (_, code) => SPELLED[code]);

/** A dash after a space starts a flag or a why for a reader that does not look at quotes, so it is spelled. @param {string} s */
const hideDashes = (s) => s.replace(/(\s)-(?=-)/g, '$1\\u002d');

/** What a value is inside its quotes, its quote characters aside. @param {string} s */
const encode = (s) => hideDashes(spellSeparators(s.replace(ESCAPE, (m) => `\\u005c${m.slice(1)}`)).replace(/\n/g, '\\u000a').replace(/\r/g, '\\u000d'));

/** A word without its outer quotes, its escapes read; any other word as it is. @param {string} word */
export function unquote(word) {
  const m = /^(["'])([^]*)\1$/.exec(word);
  return m ? decode(m[2]) : word;
}

/**
 * The words of a line. A quoted word, or the quoted value of key="…", loses its quotes; quotes inside any other
 * word (width={"Light":40}) are kept. quoted: the whole word was in quotes, so it is a value and never a flag.
 * @param {string} line
 * @returns {{ text: string, quoted: boolean, from: number, to: number }[]}
 */
export function wordsOf(line) {
  return [...line.matchAll(WORD)].map((m) => {
    const raw = m[0];
    const bare = raw.replace(/^(["'])([^]*)\1$/, '$2');
    const pair = /^([^"'=\s]+=)(["'])([^]*)\2$/.exec(bare);
    const quoted = bare !== raw;
    return { text: pair ? pair[1] + decode(pair[3]) : quoted ? decode(bare) : raw, quoted, from: m.index, to: m.index + raw.length };
  });
}

/** Whether a word is a flag: it starts with -- and was not in quotes. @param {{ text: string, quoted: boolean } | undefined} word */
export const isFlag = (word) => !!word && !word.quoted && word.text.startsWith('--');

/** Whether a value can stand without quotes: no reader could take it for more, less or something else. @param {string} v */
function plain(v) {
  if (!v || /[\s']/.test(v) || v.startsWith('--') || v === '|' || v === ';' || /(^|[=,])\$[A-Za-z_]/.test(v)) return false;
  if (!/["()[\]{}]/.test(v)) return true;
  // A JSON body without spaces keeps its own quotes, unless a string in it holds a bracket or an escape.
  if (!/^[[{]/.test(v) || (v.match(/"(?:[^"\\]|\\.)*"/g) ?? []).some((s) => /[()[\]{}\\]/.test(s))) return false;
  try { return !!JSON.parse(v); } catch { return false; }
}

/**
 * A value as one word of a command line, which wordsOf() reads back as the same value.
 * @param {string} value
 * @returns {string}
 */
export function quoteWord(value) {
  if (plain(value)) return value;
  const inside = encode(value);
  const reads = (/** @type {string} */ word) => { const got = wordsOf(word); return got.length === 1 && got[0].quoted && got[0].text === value; };
  // A value that is itself a quoted pair (a='b') would lose both pairs, so each form is read back first.
  return ['"', "'"].filter((q) => !inside.includes(q)).map((q) => q + inside + q).find(reads) ?? `"${inside.replace(/"/g, '\\u0022').replace(/'/g, '\\u0027')}"`;
}

/**
 * A value as the JSON body of a line. JSON reads its own escapes, so a string in it may also spell the $ of text that
 * reads as set algebra ($a & $b), which the line would work out before the body is parsed.
 * @param {any} value
 */
export const jsonWord = (value) => hideDashes(spellSeparators(JSON.stringify(value))).replace(/\$(?=[A-Za-z_]\w*\s+[&+-]\s+\$)/g, '\\u0024');

/** Where the JSON body that opens at `from` ends, its strings read as JSON reads them; -1 when it does not close. @param {string} line @param {number} from */
function jsonEnd(line, from) {
  let depth = 0;
  for (let i = from; i < line.length; i++) {
    const c = line[i];
    if (c === '"') {
      for (i++; i < line.length && line[i] !== '"'; i++) if (line[i] === '\\') i++;
    } else if (c === '[' || c === '{') depth++;
    else if ((c === ']' || c === '}') && --depth === 0) return i;
  }
  return -1;
}

/** The inside of each string of a JSON body filled in. @param {string} json */
const hideStrings = (json) => json.replace(/"((?:\\.|[^"\\])*)"/gs, (_, inside) => `"${'x'.repeat(inside.length)}"`);

/** The last line filled in, since each reader of a line asks for it again. */
let last = { line: '', hidden: '' };

/**
 * A line with the inside of each quoted value filled in, every character still at its place: what a reader searches
 * for flags and the why, so that none is found in a value. A quote opens a value at the start of a word or after = and
 * the like (Kim's is a word), and closes it at the next quote of its kind if a value can end there, before a space, a
 * closing bracket, a comma or a colon. Any other quote is an ordinary character. The strings of a JSON body, at
 * the start of a word, are read as JSON reads them.
 * @param {string} line
 */
export function hideQuoted(line) {
  if (line === last.line) return last.hidden;
  let out = '', at = 0;
  // Once a body does not close, none is looked for again: each would read to the end of the line.
  let bodies = true;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if ((c === '[' || c === '{') && bodies && (i === 0 || /\s/.test(line[i - 1])) && /^.\s*["[{\]}]/s.test(line.slice(i, i + 40))) {
      const end = jsonEnd(line, i);
      if (end < 0) { bodies = false; continue; }
      out += line.slice(at, i) + hideStrings(line.slice(i, end + 1));
      at = end + 1;
      i = end;
    } else if ((c === '"' || c === "'") && (i === 0 || /[\s=(,[{:]/.test(line[i - 1]))) {
      const end = line.indexOf(c, i + 1);
      if (end > 0 && (end + 1 === line.length || /[\s,)\]}:]/.test(line[end + 1]))) {
        out += line.slice(at, i + 1) + 'x'.repeat(end - i - 1);
        at = end;
        i = end;
      }
    }
  }
  last = { line, hidden: out + line.slice(at) };
  return last.hidden;
}

/**
 * The value of --name in a line, and the line without the two: for commands that read the rest themselves.
 * @param {string} rest @param {string} name
 * @returns {{ value: string | undefined, rest: string }}
 */
export function takeOption(rest, name) {
  const m = new RegExp(`(^|\\s)--${name}\\s+(\\S+)(?=\\s|$)`).exec(hideQuoted(rest));
  if (!m) return { value: undefined, rest };
  const end = m.index + m[0].length;
  return { value: unquote(rest.slice(end - m[2].length, end)), rest: (rest.slice(0, m.index) + rest.slice(end)).trim() };
}
