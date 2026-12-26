// The CLI: the chat box with a prefix, parsed by the same registry the agent
// uses. Every tool has a spelling here, so a transcript is a replayable script.
//
//   find glyphs(all) / masters(all) >> corner[concave][turnAngle>=80]
//   find n / all >> corner[concave] --as $traps      (names the result set)
//   inspect $c1
//   find n / all >> corner[concave][sharp] | apply inkTrap --depth 20 | check -- Traps   (one pipeline, one undo step; pipeline.js)
//   find … --as $a ; find … --as $b ; inspect $a & $b     (; runs lines in turn; & + - combine sets for the line)
//   edit insertNode segment=s7 at.arc=0.5 -- Add a point in the middle
//   edit [{"op":"moveNodes","args":{"ids":["n4"],"dx":0,"dy":8}}]
//   edit ... --propose        propose ...     (a proposal instead of a direct edit)
//   edit setStartNode id=n4 --this-master    edit ... --every-master   (a step's scope: "this" or "all")
//   edit createGlyph char=K -- New K            edit setSidebearings left=60 right=60 --glyph K
//   accept            reject            accept $p2 --glyphs n,o
//   masters all       masters current   (gestures move every master, or only the current one)
//   glyph o           master Bold       master Light~i1     (the glyph and master in view, or an intermediate layer of it)
//   view --scene proof --proof HOH --kerning off --glyph o --master Bold --pane zones --zoom fit   (the model's view tool)
//   view --offer open-folder --why "To bring in your UFOs"   (a button in the chat the person clicks; a file picker needs their click)
//   report            diagnostics export   (the Report a problem form and the diagnostics bundle; browser steps, never replayed)
//   ticket {"kind":"feature","title":"…","fields":{"problem":"…","proposal":"…"},"labels":["area:treatments"]}   (a drafted ticket: a card in the chat opens the Report form filled in; nothing is sent)
//   select --ids n2,n4    select --none     (the selection by id, as the session script writes it)
//   gesture [{"op":"moveNodes","args":{"ids":["n4"],"dx":0,"dy":8}}] -- Drag   (a canvas gesture, as the script writes it)
//   metrics o,n --master Bold      (advance width, sidebearings and bounds of any glyph)
//   gap 3     gap off     gap kerning off      (Proof: pick the gap after run 3, from 0, and explain its kerning; draw without kerning)
//   kerning T odieresis [--master Bold]   kerning W   kerning      (why a pair kerns as it does; a glyph's groups; every group)
//   edit setKerningGroup glyphs=W side=right group=W -- W leaves V      edit setKerningPair first=@T second=odieresis value=-35
//   spacing [O,W] [--master Bold]      spacing refresh [--master Bold] [-- why]   (spacing links: status; refresh stale sidebearings as one edit)
//   edit setMetricsKey glyph=O side=left key.glyph=H key.factor=0.5 -- O borrows half of H
//   interpolate n wght=550         interpolate n instances --outline      (a glyph at designspace places, read-only)
//   interpolate --text IIII wdth=62.5 Condensed                           (a line of text at each place, read-only)
//   landmarks n --reference Light   (which point pairs with which across masters, and one-master repairs; read-only)
//   lookupReference {"action":"search","characters":["2"]}   (read a pinned collection, one JSON request on its own line)
//   reference {"action":"trace","mode":"polygon"}   (a reference image: calibrate, trace, compare, brief, letter; the model tool's input as JSON)
//   uses o --master Light          (the glyphs that draw o through components, direct and nested)
//   undo [--turn]  redo [--turn]  history  status  check  help [name]  man [name]  define <word>  select <selector>
//   explain insertNode segment=s7 at.arc=0.5 --on n     explain inkTrap --depth 0.5stem --on n --master Bold     explain --selector 'corner[sharp]' --on n
//   words             words all         (the unknown-word queue)
//   apply inkTrap $c1 --depth 0.5stem --shape round      apply inkTrap 'all / all >> corner[concave][sharp]'
//   apply inkTrap $c1 depth=30 aperture=20 --bake --propose
//   apply inkTrap $c1 --depth 30 --plan [--json]   (edit, apply, draw, recipes: what the line would change, kept nowhere)
//   apply inkTrap --ids n4,nx4x7      (corners by id; a bare id is in the glyph in view)
//   apply serif 'n,i / all >> ending' --extend 0.75stem --thickness 0.3stem --bracket 0.4stem --sides left
//   cuts T --master Bold      cuts T --at 210,600     (treatment targets; the same list the canvas picks from)
//   tune t1 --depth 40 --clear aperture [--preview]     (change some params of placed treatments, every master checked)
//   anatomy n --tag    (propose the inferred stroke endings as n's tags; only the designer's accept confirms them)
//   save [--as "Family"]  projects          open Atlas [--discard]          (the browser's project store)
//   delete Atlas [--permanently]      storage      storage free      (make room: a project to the trash or gone; empty the trash and unfinished copies)
//   new "Brisa" [--master Regular] [--upm 1000] [--chars A-Z] [--discard]   (a new family: one master, the set empty and encoded)
//   checkpoint "before serifs" -- why      checkpoints      restore "before serifs"
//   export zip|ufo|glyphs|glyphspackage|otf|ttf|variable [--propose]   (writes the file; --propose holds it until accept $p3)
//     otf and ttf: [--only STYLE|ID] one master or instance, [--masters] no instances, [--keep-overlaps]
//     otf: [--autohint] CFF stem hints from Stemma's autohinter (src/export/autohint.js)
//     variable: [--only NAME] one of the variable fonts the designspace describes (<variable-fonts>, or one per discrete axis value)
//     otf, ttf, variable, glyphs and glyphspackage: [--omit-skipped] build without live treatments whose target is gone or ambiguous, naming each
//   skills [words]    skill ink-traps     (list or match skills; print one)
//   writeSkill draft [name]    writeSkill {"action":"create","text":"---...","why":"..."}   (a project skill: always a proposal; accept $p4 saves it)
//   sample            sample save EVE EVE --at "last E" [--size 96] [--group caps] [--build sha256:...] [--rtl] [--lang en] [--features kern=1,liga=0]
//   sample recall EVE [--at 0]   sample next   sample prev   sample cancel   sample delete EVE
//   sample compare EVE [--build sha256:...] [--target m-bold] [--at "last E"]    sample compare --text HOH
//                     (saved proof samples, view state; compare reads the exact bytes of the last build)
//   derive            derive set Medium --angle 9 [--style "Medium Italic"] [--swap zero=zero.slash,a=a.ss01|none] [--overlap keep] [--off]   derive clear Medium
//   derive preview Medium --angle 9 --glyph E      (a derived italic sibling, sheared at export; never drawn into the masters)
//   draw K            draw K --replace          draw Q --skeleton '{"case":"upper",...}' -- Draw Q
//   command check n   (a line as the chat's command tool runs it: one command or one pipeline)
//   system show --case upper    system set stem=118 counter=161 --case upper [--master Bold] -- Heavier    system redraw [H O] [--plan]
//   recipes U+dieresiscomb+acutecomb=Udieresisacute --build -- Stacked accents

import { registry } from '../kernel/index.js';
import { vocab } from '../vocab/index.js';
import { COMMANDS } from '../tools/commands.js';
import { LOOKUP_SUMMARY, namesLookup } from '../tools/lookupSchema.js';
import { commandSpec, unknownFlags, unknownFlagError, takeFlags } from './commandSpecs.js';
import { commandParts, splitTop, runPipeline, expandSetAlgebra, splitWhy } from './pipeline.js';
import { explainLine } from './explain.js';
import { isHeldMark, isKeepMark, isWholeMark } from './scriptFile.js';
import { VIEW_FLAGS, readList, readParam } from '../tools/modelTools.js';
import { SurfaceRefusal } from '../core/registry.js';
import { CALLER_KINDS, noLooser } from '../core/policy.js';
import { SCENES, sceneById } from '../core/scenes.js';
import { namesForText } from '../core/text.js';
import { wordsOf, isFlag, unquote, takeOption, hideQuoted, LINE_END } from '../core/words.js';
import { asksDesigner, changesNothing } from './commitTools.js';
import { inspectionInView } from '../core/inspection.js';
import { isInkAddress, masterOfTarget, glyphNamed, targetSpelling } from '../core/model.js';
import { parseSystemValues, parseSystemNames } from './systemTools.js';

export { COMMANDS };

function coerce(v) {
  if (v === 'true') return true;
  if (v === 'false') return false;
  if (v === 'null') return null;
  if (/^-?\d+(\.\d+)?$/.test(v)) return Number(v);
  if (v.startsWith('[') || v.startsWith('{')) { try { return JSON.parse(v); } catch { /* fall through */ } }
  return v;
}

/** The word after the flag at i, which must be a value: the line ending there, or another flag, is an error that names the flag. @param {string} cmd @param {ReturnType<typeof wordsOf>} read @param {number} i @returns {string} */
function valueAfter(cmd, read, i) {
  const value = read[i + 1];
  if (!value || isFlag(value)) throw new Error(`${cmd}: ${read[i].text} needs a value`);
  return value.text;
}

/** The list after the flag at i. @param {string} cmd @param {ReturnType<typeof wordsOf>} read @param {number} i */
function listAfter(cmd, read, i) {
  valueAfter(cmd, read, i);
  return readList(read[i + 1]);
}

/** Parse "key=value key.sub=value" pairs, with comma lists for array arguments. */
export function parseArgs(op, tokens) {
  const def = registry.get(op);
  const props = def.args.properties ?? {};
  const args = {};
  for (const tok of tokens) {
    const eq = tok.indexOf('=');
    if (eq < 0) throw new Error(`${op}: expected key=value, got "${tok}". Arguments: ${Object.keys(props).join(', ')}`);
    const key = tok.slice(0, eq), raw = tok.slice(eq + 1);
    const [head, ...rest] = key.split('.');
    let value = coerce(raw);
    if (props[registry.argName(op, head)]?.type === 'array' && typeof value === 'string') value = value.split(',').map(coerce);
    if (rest.length) {
      args[head] ??= {};
      args[head][rest.join('.')] = value;
    } else args[head] = value;
  }
  return args;
}

/** A line's words as text (src/core/words.js). Where a word that starts with -- may be a value, read wordsOf() and isFlag. @param {string} s */
const tokenize = (s) => wordsOf(s).map((w) => w.text);

/** The text after a command when it is several words (a selector, a list of names): the value when the whole of it is one quoted word, else as typed. @param {string} rest */
function phraseOf(rest) {
  const words = wordsOf(rest);
  return words.length === 1 && words[0].quoted ? words[0].text : rest;
}

/** Glyph names, each a word: a bare word may be several joined with commas, a quoted one is one name. @param {string} rest @returns {string[]} */
const glyphWords = (rest) => wordsOf(rest).flatMap((w) => (w.quoted ? [w.text] : w.text.split(',').map((x) => x.trim()).filter(Boolean)));

/**
 * Whether a word is a value where a tool's line writes a name first: a word in quotes that looks like a flag is that
 * name in the first place, and the flag it always was after it (draw K "--propose").
 * @param {{ text: string, quoted: boolean }} w @param {boolean} first
 */
const isName = (w, first) => !w.text.startsWith('--') || (w.quoted && first);

/** Refuse a why after a lone -- for a command that keeps none: it would be read as part of the name or the text. @param {string} cmd @param {string} rest */
function refuseWhy(cmd, rest) {
  const { body, has } = splitWhy(rest);
  if (has) throw new Error(`${cmd} takes no why. Write ${`${cmd} ${body.trim()}`.trim()}, or put a name or a text that holds -- in quotes.`);
}

/**
 * A line's words and its why, which stands after a lone -- or, where it would not read back there, as --why "…".
 * --why is read as a word of its own, never inside a quoted value. Quotes inside a JSON body do not pair as words do,
 * so after one only a --why at the very end counts, which is where a tool's line has it. A line with both is refused.
 * @param {string} cmd @param {string} rest
 * @returns {{ body: string, why: string | undefined }}
 */
function bodyAndWhy(cmd, rest) {
  const cut = splitWhy(rest), body = cut.body.trim(), why = cut.has ? cut.why : undefined;
  // open: the quote after --why has no end before the " -- " that starts another why.
  const once = (open = false) => {
    if (why === undefined) return;
    throw new Error(`${cmd}: ${open ? 'close the quote of the why after --why' : 'give one why, after --why or after --, not both'}`);
  };
  if (/^(edit|propose)$/.test(cmd) && /^[[{]/.test(body)) {
    const m = /^([^]*\S)\s+--why\s+("[^"]*"|'[^']*'|[^\s"'\]}]+)$/.exec(body);
    if (m) once();
    else if (/\s--why\s+("[^"]*|'[^']*)$/.test(body.replace(/"(?:[^"\\]|\\.)*"/g, '""'))) once(true);
    return m ? { body: m[1], why: unquote(m[2]) } : { body, why };
  }
  const read = wordsOf(body), at = read.findIndex((w) => isFlag(w) && w.text === '--why');
  if (at < 0) return { body, why };
  const next = read[at + 1];
  once(!!next && !next.quoted && /^["']/.test(next.text));
  const said = valueAfter(cmd, read, at);
  return { body: (body.slice(0, read[at].from) + body.slice(read[at + 1].to)).trim(), why: said };
}

/** A treatment's parameter as typed: "20" in quotes of its own is text, 20 a number. @param {string} text */
function paramOf(text) {
  const p = readParam(text);
  return p.literal ? p.text : coerce(text);
}

/** takeOption for a master's name: one given as "" is refused, since a tool reads no name as the default. @param {string} rest @param {string} name */
function namedOption(rest, name) {
  const option = takeOption(rest, name);
  if (option.value === '') throw new Error(`No master "": give --${name} a master's name`);
  return option;
}

const APPLY_OPTIONS = new Set(['mode', 'why']);

/** "inkTrap $c1 --depth 0.5stem --bake" -> [treatment, target, params, options] */
export function parseApply(rest) {
  // The words after a lone -- (outside quotes) are the why, as for edit: never a parameter.
  const { body, why } = splitWhy(rest);
  const words = wordsOf(body), toks = words.map((w) => w.text);
  if (!toks.length) throw new Error("apply: name a treatment, such as apply inkTrap $c1 --depth 0.5stem");
  // The treatment may be several words ("ink traps"): take the longest run of leading words the lexicon knows.
  let take = 1;
  for (let k = Math.min(4, toks.length); k > 1; k--) {
    if (words.slice(0, k).some((w) => w.quoted) || toks.slice(0, k).some((t) => t.startsWith('-') || t.startsWith('$') || t.includes('='))) continue;
    if (vocab.resolve(toks.slice(0, k).join(' '))) { take = k; break; }
  }
  const treatment = toks.splice(0, take).join(' ');
  words.splice(0, take);
  const params = {}, options = {}, target = [];
  /** @type {string[] | null} */
  let ids = null;
  for (let i = 0; i < toks.length; i++) {
    const tok = toks[i];
    let key, value;
    // Quoted whole, a word is the target when none was given yet, as a tool's line has it; else what it always was.
    const named = words[i].quoted && !target.length && !ids;
    if (!named && tok.startsWith('--')) {
      key = tok.slice(2);
      if (key === 'bake' || key === 'live') { options.mode = key; continue; }
      if (key === 'propose') { options.propose = true; continue; }
      if (key === 'ids') { if (toks[i + 1] === undefined) throw new Error('apply: --ids needs ids, as in apply inkTrap --ids n4,n7'); ids = readList(words[++i]); continue; }
      value = toks[++i];
    } else if (!named && /^\w+=/.test(tok)) {
      [key, value] = [tok.slice(0, tok.indexOf('=')), tok.slice(tok.indexOf('=') + 1)];
    } else { target.push(tok); continue; }
    if (value === undefined) throw new Error(`apply: --${key} needs a value`);
    (APPLY_OPTIONS.has(key) ? options : params)[key] = key === 'why' ? value : paramOf(value);
  }
  if (why && options.why === undefined) options.why = why;
  return [treatment, ids ?? (target.length ? target.join(' ') : undefined), params, options];
}

/** How many warnings a failed check --strict prints before it counts the rest. */
const STRICT_SHOWN = 40;

/**
 * How a line asks the one file method, tools.project (rubric S4): as typed, which has the designer's steps when the
 * caller that runs the line has them. The method reads that caller itself, so the word on the line gives nothing.
 */
const PERSON = /** @type {const} */ ({ by: 'person' });

/**
 * What a command's handler gets: the session, its tools (t), the text after the command word
 * (rest) and the command word as typed, lowercased (cmd), which tells aliases apart.
 * @typedef {{ session: any, t: any, rest: string, cmd: string, plan?: boolean, record?: boolean }} CommandInput  plan: the line had --plan (runCommand takes it out); record: command alone gets it, for the line it is given
 */

/**
 * Every command the CLI answers, by its lowercased word, in the order the unknown-command message lists them. An alias
 * calls the command it spells another way. scripts/build-registries.mjs writes these names, spelled
 * as the model tools are, to src/tools/commands.generated.js.
 * @type {Record<string, (c: CommandInput) => any>}
 */
export const COMMAND_TABLE = {
  status: ({ t }) => t.context(),
  context: (c) => COMMAND_TABLE.status(c),
  find({ t, rest }) {
    // find <selector> --as $name stores the set under that name, as the model's find({ name }) does.
    const m = /^(.*?)\s+--as\s+(\S+)$/.exec(hideQuoted(rest));
    // A selector typed in quotes, as a shell would want it, is the selector inside them.
    const name = m ? unquote(rest.slice(-m[2].length)) : undefined;
    if (name && /^\$_/.test(name)) throw new Error(`find: ${name} starts with $_, which a pipeline keeps for its own sets for the line; name the set another way, as in --as $sharp.`);
    return m ? t.find(unquote(rest.slice(0, m[1].length).trim()), { name }) : t.find(unquote(rest.trim()));
  },
  async select({ session, t, rest }) {
    // select --ids n2,n4 | select --none: the selection by id, as the script writes it before an act that reads it.
    if (rest.trim() === '--none') { session.canvas.setSelection([]); return { selected: 0 }; }
    const byIds = rest.match(/^--ids\s+("[^"]*"|'[^']*'|\S+)$/);
    if (byIds) {
      const ids = readList({ text: unquote(byIds[1]), quoted: /^["']/.test(byIds[1]) });
      const layer = session.layer;
      const have = new Set([...(layer?.paths ?? []).flatMap((/** @type {any} */ p) => p.points.map((/** @type {any} */ q) => q.id)), ...[...(layer?.anchors ?? []), ...(layer?.components ?? [])].map((/** @type {any} */ a) => a.id)]);
      const missing = ids.filter((id) => !have.has(id));
      if (missing.length) throw new Error(`select --ids: no ${missing.join(', ')} in ${session.state.glyph}; give ids of points, anchors or components in the glyph in view, or "select --none"`);
      session.canvas.setSelection(ids);
      return { selected: ids.length };
    }
    const r = await t.find(rest.includes('>>') ? rest : `@current / @current >> ${rest}`, { inPool: false });
    const set = session.state.sets.get(r.handle);
    // Junctions of the ink outline are not drawn points, so they are not selected (apply and cuts take them).
    const ids = set.ids.filter((a) => !isInkAddress(a)).map((a) => a.split('/').pop());
    session.canvas.setSelection(ids, { byAgent: true });
    const left = set.ids.length - ids.length;
    return { selected: ids.length, reading: r.reading, ...(left ? { junctionsNotSelected: left, note: `${left} junction${left === 1 ? '' : 's'} where paths overlap matched too; they are not drawn points, so they are not selected. apply ${r.handle} or cuts reaches them.` } : {}) };
  },
  inspect({ t, rest }) {
    const full = takeFlags(rest, ['full']);
    return t.inspect(phraseOf(full.rest) || '@selection', { full: full.found.has('full') });
  },
  measure({ t, rest }) {
    const [prop, ref] = tokenize(rest);
    return t.measure(prop, ref ?? '@selection');
  },
  uses({ t, rest }) {
    // uses [glyph] [--master Bold]: the glyphs that draw this one through components, direct and nested
    const { value: master, rest: name } = namedOption(rest, 'master');
    return t.uses(name ? phraseOf(name) : undefined, master ? { master } : {});
  },
  metrics({ t, rest }) {
    // metrics [o,n|all] [--master Bold]: advance width, sidebearings and bounds of any glyph
    const { value: master, rest: names } = namedOption(rest, 'master');
    return t.metrics(!names ? undefined : wordsOf(names).some((w) => w.quoted) ? glyphWords(names) : names, master ? { master } : {});
  },
  kerning({ t, rest }) {
    // kerning [T odieresis | W] [--master Bold]: why a pair has its value, a glyph's groups, or every group
    const { value: master, rest: names } = namedOption(rest, 'master');
    return t.kerning(tokenize(names), master ? { master } : {});
  },
  spacing({ t, rest }) {
    // spacing [refresh] [O,W] [--master Bold] [-- why]
    const { body, why } = bodyAndWhy('spacing', rest);
    const { value: master, rest: names } = namedOption(body, 'master');
    const first = /^(refresh|status)(?=\s|$)/.exec(names)?.[1];
    const list = glyphWords(first ? names.slice(first.length) : names);
    return t.spacing({ action: first ?? 'status', glyphs: list.length ? list : undefined, master, why });
  },
  interpolate({ session, t, rest }) {
    // interpolate [glyph] [place ...] [--design] [--outline]: a glyph at designspace places, read-only.
    // A place is a master or instance name, axis values (wght=550,wdth=90) or "instances"; none means
    // every master and instance. Values are user coordinates unless --design.
    // --text "IIII" sets a line at each place instead (raw advances plus blended kerning; --no-kern leaves it out).
    const all = wordsOf(rest);
    const ti = all.findIndex((w) => isFlag(w) && w.text === '--text');
    const given = ti >= 0 ? all.splice(ti, 2)[1] : undefined;
    const text = given?.text;
    if (ti >= 0 && (!given || isFlag(given))) throw new Error('interpolate: give the text right after --text, such as interpolate --text nnoo wght=500 (quote it if it holds spaces)');
    const flags = all.filter(isFlag).map((w) => w.text), names = all.filter((w) => !isFlag(w)).map((w) => w.text);
    const design = flags.includes('--design'), outline = flags.includes('--outline'), kern = !flags.includes('--no-kern');
    if (text != null && names.length && glyphNamed(session.font, names[0]) && !session.font.masters.some((m) => m.name === names[0])) throw new Error(`interpolate: --text sets the line instead of one glyph; drop ${names[0]}, or spell it in the text (/${names[0]})`);
    const glyph = text == null && names.length && glyphNamed(session.font, names[0]) ? names.shift() : undefined;
    const at = !names.length ? undefined : names.length === 1 ? names[0] : names;
    return t.interpolate(glyph, { at, design, outline, ...(text != null ? { text, kern } : {}) });
  },
  landmarks({ t, rest }) {
    // landmarks [glyph] [--reference Bold]: point pairs across masters and one-master repairs, read-only.
    const { value: reference, rest: names } = namedOption(rest, 'reference');
    const [glyph] = tokenize(names);
    return t.landmarks(glyph ?? undefined, reference ? { reference } : {});
  },
  anatomy({ t, rest }) {
    // anatomy [glyph] [--horizontal] [--taper 6] [--flat-tol 6]: counters, stems and endings in every master
    // anatomy [glyph] --tag [-- why]: propose the inferred endings as the glyph's tags (the designer accepts)
    let { body, why } = bodyAndWhy('anatomy', rest);
    const flags = takeFlags(body, ['horizontal', 'tag']);
    const horizontal = flags.found.has('horizontal'), tag = flags.found.has('tag');
    body = flags.rest;
    // --taper 6 or --taper=6; a bare flag or a word that is not a number is refused, never read as the glyph.
    const value = (f) => {
      const m = hideQuoted(body).match(new RegExp(`(^|\\s)--${f}(?:=(\\S*)|\\s+(?!--)(\\S+))?(?=\\s|$)`));
      if (!m) return undefined;
      const end = /** @type {number} */ (m.index) + m[0].length, hidden = m[2] ?? m[3];
      const raw = hidden && body.slice(end - hidden.length, end);
      body = body.slice(0, m.index) + m[1] + body.slice(end);
      if (raw === undefined || raw === '') throw new Error(`anatomy: --${f} takes a number, such as --${f} 6`);
      return /^[-+]?(\d+\.?\d*|\.\d+)$/.test(raw) ? Number(raw) : raw;
    };
    const taper = value('taper'), flatTol = value('flat-tol');
    const [glyph] = tokenize(body.trim());
    return t.anatomy(glyph ?? undefined, { horizontal, tag, ...(taper === undefined ? {} : { taper }), ...(flatTol === undefined ? {} : { flatTol }), ...(why ? { why } : {}) });
  },
  edit({ session, t, rest, cmd, plan }) {
    let { body, why } = bodyAndWhy(cmd, rest);
    // The designer may leave the why out; for anyone else the undo step would carry the operation's name. A plan makes none.
    if (!plan && !why?.trim() && asksDesigner(callerOf(session).by)) throw new Error(`${cmd}: say why in a few words, as in ${cmd} setWidth width=640 -- Wider n; the undo step carries them.`);
    const opts = /** @type {Record<string, any>} */ ({ why, line: true, propose: cmd === 'propose', ...(plan ? { plan } : {}) });
    const flags = takeFlags(body, ['propose', 'all-masters', 'this-master', 'every-master']);
    body = flags.rest;
    if (flags.found.has('propose')) opts.propose = true;
    if (flags.found.has('all-masters')) opts.allMasters = true;
    // --this-master / --every-master: the step's explicit scope (scope "this" / "all"), as the model's edit tool spells it.
    if (flags.found.has('this-master') && flags.found.has('every-master')) throw new Error(`${cmd}: give --this-master or --every-master, not both`);
    const scope = flags.found.has('this-master') ? 'this' : flags.found.has('every-master') ? 'all' : undefined;
    const scoped = (list) => (scope ? list.map((st) => ({ scope, ...st })) : list);
    // --glyph and --master: the glyph and master the steps default to (the model's lines name the ones in view).
    for (const name of ['glyph', 'master']) { const o = takeOption(body, name); if (o.value !== undefined) opts[name] = o.value; body = o.rest; }
    body = body.trim();
    if (!body) throw new Error(`${cmd}: give an operation, as in ${cmd} setWidth width=640 -- Wider n. help lists the operations.`);
    if (body.startsWith('[') || body.startsWith('{')) { const parsed = JSON.parse(body); return t.edit(scoped(Array.isArray(parsed) ? parsed : [parsed]), opts); }
    const [op, ...tokens] = tokenize(body);
    const args = parseArgs(op, tokens);
    const given = Object.keys(args).map((k) => registry.argName(op, k)); // an old op name may spell ids another way
    if (!given.includes('ids') && registry.get(op).args.properties?.ids && registry.get(op).args.required?.includes('ids')) {
      // The selection can hold anchors and ids an undo removed; an op that takes ids means the points among them.
      const have = new Set((session.layer?.paths ?? []).flatMap((path) => path.points.map((q) => q.id)));
      args.ids = [...session.state.selection].filter((id) => have.has(id));
    }
    return t.edit(scoped([{ op, args }]), opts);
  },
  propose: (c) => COMMAND_TABLE.edit(c),
  glyph({ session, rest }) {
    // glyph NAME: the glyph in view (the canvas edits it; tools default to it). No name: which one it is.
    const name = tokenize(rest)[0];
    if (name) {
      if (!glyphNamed(session.font, name)) throw new Error(`glyph: no glyph ${name} in this font. "glyph" alone names the glyph in view; context lists the glyphs.`);
      session.canvas.setGlyph(name);
    }
    return { glyph: session.state.glyph };
  },
  master({ session, rest }) {
    // master NAME: the master in view, by name or id, or one of its intermediate layers, Light~i1. No name: which one it is.
    const name = tokenize(rest).join(' ');
    if (name) {
      const ms = session.font.masters;
      const named = (/** @type {string} */ n) => ms.find((/** @type {any} */ x) => x.name === n || x.id === n) ?? ms.find((/** @type {any} */ x) => x.name.toLowerCase() === n.toLowerCase());
      const cut = name.lastIndexOf('~'), whole = named(name), m = whole ?? (cut > 0 ? named(name.slice(0, cut)) : undefined);
      if (!m) throw new Error(`master: no master ${name}. Masters: ${ms.map((/** @type {any} */ x) => x.name).join(', ')}.`);
      session.canvas.setMaster(whole ? m.id : `${m.id}${name.slice(cut)}`);
    }
    const at = targetSpelling(session.font, session.state.master), master = masterNameOf(session);
    return { master, ...(at === master ? {} : { layer: at }) };
  },
  gesture({ session, rest }) {
    // gesture [steps] [--all-masters|--this-master] -- Label: a canvas gesture as the script writes it; one undo
    // step on the glyph and master in view through canvas.commitSteps, exactly as the drag made it.
    const { body: head, why: label } = splitWhy(rest);
    const body = takeFlags(head, ['all-masters', 'this-master']);
    const allMasters = body.found.has('all-masters') ? true : body.found.has('this-master') ? false : undefined;
    let steps;
    try { steps = JSON.parse(body.rest); } catch { throw new Error('gesture: give the steps as JSON, such as gesture [{"op":"moveNodes","args":{"ids":["n4"],"dx":0,"dy":8}}] -- Drag'); }
    if (!Array.isArray(steps) || !steps.length) throw new Error('gesture: the steps are a JSON list of { op, args }');
    for (const st of steps) registry.get(st.op);
    return session.canvas.commitSteps(steps, label || 'Gesture', { allMasters, record: false });
  },
  masters({ session, rest }) {
    // masters all | masters current: the opt-in "move in all masters" mode for gestures.
    if (rest === 'all' || rest === 'current') session.canvas.setAllMasters(rest === 'all');
    return { allMasters: session.state.allMasters };
  },
  accept({ session, t, rest, cmd }) {
    const read = wordsOf(rest);
    // commit is the tool's spelling: its quoted first word names a proposal, whatever it holds, so one that is none is
    // refused as it was live. A person's accept "all" takes the newest, as accept all does.
    const id = read[0]?.text.startsWith('$') || (cmd === 'commit' && read[0]?.quoted) ? read.shift()?.text : undefined;
    // An export is accepted by the person, here ("accept", never the model's "commit" spelling) or with the
    // Accept button: the file is written. "commit $p3" on an export is refused, so a replayed transcript never exports.
    if (cmd === 'accept' && id && session.state.exports.has(id)) return session.tools.project({ action: 'accept', id }, PERSON);
    const opts = {};
    for (let i = 0; i < read.length; i++) if (read[i].text === '--glyphs') opts.glyphs = listAfter(cmd, read, i++);
    else if (read[i].text === '--except') opts.exceptGlyphs = listAfter(cmd, read, i++);
    // "accept" is the person's spelling: it can confirm anatomy tags. The model's "commit" cannot,
    // so a replayed transcript never confirms tags on the designer's behalf.
    if (cmd === 'accept') opts.byPerson = true;
    return t.commit(id, opts);
  },
  commit: (c) => COMMAND_TABLE.accept(c),
  reject({ t, rest }) {
    refuseWhy('reject', rest);
    return t.commit(rest ? phraseOf(rest) : undefined, { reject: true });
  },
  // undo --turn: every step of the agent's last answer, or none (turnSteps.js).
  undo: ({ t, rest, cmd }) => {
    const flags = takeFlags(rest, ['turn']);
    if (!flags.found.has('turn')) return t.history(cmd);
    if (flags.rest.trim()) throw new Error(`${cmd} --turn takes the agent's newest answer and nothing after it, not "${flags.rest.trim()}"`);
    return t.history(cmd, { turn: true });
  },
  redo: (c) => COMMAND_TABLE.undo(c),
  history: ({ t }) => t.history('list'),
  async check({ t, rest }) {
    // check [glyphs | all | $p1] [--strict]: --strict makes every warning a failure, so a CI run stops on one.
    const strict = takeFlags(rest, ['strict']);
    const r = await t.check(strict.rest ? phraseOf(strict.rest) : undefined);
    if (!strict.found.has('strict')) return r;
    /** @type {{ glyph: string, master?: string, code: string, message: string }[]} */
    const warnings = Array.isArray(r) ? r : r.warnings;
    if (!warnings.length) return r;
    const shown = warnings.slice(0, STRICT_SHOWN).map((w) => `  ${w.glyph}${w.master ? ` (${w.master})` : ''} ${w.code}: ${w.message}`);
    const more = warnings.length > STRICT_SHOWN ? [`  and ${warnings.length - STRICT_SHOWN} more; run check without --strict for the whole list`] : [];
    throw new Error(`check --strict: ${warnings.length} ${warnings.length === 1 ? 'warning' : 'warnings'}, and --strict fails on any. Fix ${warnings.length === 1 ? 'it' : 'them'}, or run check without --strict to list them without failing.\n${[...shown, ...more].join('\n')}`);
  },
  render: ({ t, rest }) => ({ svg: t.render(phraseOf(rest) || undefined) }),
  help: ({ t, rest }) => t.describe(phraseOf(rest) || undefined),
  describe: (c) => COMMAND_TABLE.help(c),
  man: (c) => COMMAND_TABLE.help(c),
  explain: ({ session, rest }) => explainLine(session, rest, (scratch, line) => runCommand(scratch, line, { record: false }), parseApply),
  define: ({ t, rest }) => t.describe(phraseOf(rest)),
  apply({ t, rest, plan }) {
    const [treatment, target, params, options] = parseApply(rest);
    return t.apply(treatment, target, params, plan ? { ...options, plan } : options);
  },
  cuts({ t, rest }) {
    // cuts [glyph] [--master Bold] [--at 210,600] [--r 12]
    const read = wordsOf(rest), toks = read.map((w) => w.text);
    const opts = {};
    let glyph;
    for (let i = 0; i < toks.length; i++) {
      if (isName(read[i], i === 0)) glyph ??= toks[i];
      else if (toks[i] === '--master') opts.master = valueAfter('cuts', read, i++);
      else if (toks[i] === '--r') opts.r = Number(valueAfter('cuts', read, i++));
      else if (toks[i] === '--at') { const [x, y] = valueAfter('cuts', read, i++).split(',').map(Number); opts.at = { x, y }; }
      else glyph ??= toks[i];
    }
    return t.cuts(glyph, opts);
  },
  tune({ t, rest }) {
    // tune t1,t2 [--glyph T] --depth 40 [--clear aperture] [--preview] [-- why]
    const { body, why } = bodyAndWhy('tune', rest);
    const read = wordsOf(body), toks = read.map((w) => w.text);
    const set = {}, opts = why ? { why } : {};
    let clear = [], refs = [];
    for (let i = 0; i < toks.length; i++) {
      const tok = toks[i];
      if (tok === '--preview') opts.preview = true;
      else if (tok === '--glyph') opts.glyph = valueAfter('tune', read, i++);
      else if (tok === '--clear') clear = listAfter('tune', read, i++);
      else if (tok.startsWith('--')) { if (toks[i + 1] === undefined) throw new Error(`tune: ${tok} needs a value`); set[tok.slice(2)] = paramOf(toks[++i]); }
      else if (/^\w+=/.test(tok)) set[tok.slice(0, tok.indexOf('='))] = coerce(tok.slice(tok.indexOf('=') + 1));
      else refs.push(...readList(read[i]));
    }
    return t.tune(refs, { ...opts, set, clear });
  },
  recipes({ t, rest, plan }) {
    // recipes U+dieresiscomb=Udieresis U+dieresiscomb+acutecomb=Udieresisacute [--build] [--replace] [--propose] [--plan] [-- why]
    const { body, why } = bodyAndWhy('recipes', rest);
    const opts = /** @type {Record<string, any>} */ ({ ...(why ? { why } : {}), ...(plan ? { plan } : {}) });
    const lines = [];
    for (const w of wordsOf(body)) {
      const tok = w.text;
      // A recipe that reads as a flag spells its first dash by its code (recipeWord); "--build" as typed is the flag.
      if (w.quoted && body.slice(w.from + 1, w.to - 1) !== tok) lines.push(tok);
      else if (tok === '--build') opts.build = true;
      else if (tok === '--replace') opts.replace = true;
      else if (tok === '--propose') opts.propose = true;
      else lines.push(tok);
    }
    return t.recipes(lines, opts);
  },
  draw({ t, rest, plan }) {
    // draw K [--replace] [--propose] [--plan] [--skeleton '{...}'] [-- why]
    const { body, why } = bodyAndWhy('draw', rest);
    const opts = /** @type {Record<string, any>} */ ({ ...(why ? { why } : {}), ...(plan ? { plan } : {}) });
    const read = wordsOf(body), toks = read.map((w) => w.text);
    let target;
    for (let i = 0; i < toks.length; i++) {
      if (isName(read[i], i === 0)) target ??= toks[i];
      else if (toks[i] === '--replace') opts.replace = true;
      else if (toks[i] === '--propose') opts.propose = true;
      else if (toks[i] === '--skeleton') opts.skeleton = valueAfter('draw', read, i++);
      else target ??= toks[i];
    }
    return t.draw(target, opts);
  },
  system({ t, rest, plan }) {
    // system show [--case upper] | system set name=value ... [--case upper] [--master Bold] [--propose] [-- why] | system name name=expr ... [--case upper] [-- why] | system redraw [glyphs] [--plan] [-- why] | system score --piece '{...}' [--master Bold]
    const { body, why } = splitWhy(rest);
    const read = wordsOf(body), toks = read.map((w) => w.text);
    const action = toks[0] ?? 'show';
    const opts = /** @type {Record<string, any>} */ ({ ...(why ? { why } : {}), ...(plan ? { plan } : {}) });
    const words = [];
    for (let i = 1; i < toks.length; i++) {
      if (!isFlag(read[i])) words.push(toks[i]);
      else if (toks[i] === '--case' || toks[i] === '--master') {
        const v = toks[i + 1];
        if (v === undefined || isFlag(read[i + 1])) throw new Error(`system: ${toks[i]} needs a value, such as ${toks[i] === '--case' ? '--case upper' : '--master Bold'}`);
        opts[toks[i].slice(2)] = v;
        i++;
      } else if (toks[i] === '--propose') opts.propose = true;
      else if (toks[i] === '--fresh') opts.fresh = true;
      else if (toks[i] === '--piece') {
        if (toks[i + 1] === undefined) throw new Error('system score: --piece needs the piece as JSON, such as --piece \'{"image":"sha256:…","letters":{"E":[[10,5,70,95]]}}\'');
        opts.piece = toks[++i];
      } else words.push(toks[i]);
    }
    if (action === 'set') Object.assign(opts, parseSystemValues(words));
    else if (action === 'name') opts.names = parseSystemNames(words);
    else if (action === 'redraw') opts.glyphs = words;
    else if (words.length) throw new Error(`system ${action}: unexpected ${words.join(' ')}. Example: system show --case upper`);
    return t.system(action, opts);
  },
  project({ session, rest }) {
    // The model tool's spelling: project save | copy NAME | list | open NAME | export FORMAT | checkpoint NAME | checkpoints | restore NAME.
    const sp2 = rest.indexOf(' ');
    const action = (sp2 < 0 ? rest : rest.slice(0, sp2)).toLowerCase();
    const ACTIONS = { save: 'save', copy: 'save --as', list: 'projects', open: 'open', export: 'export', checkpoint: 'checkpoint', checkpoints: 'checkpoints', restore: 'restore' };
    if (!ACTIONS[action]) throw new Error(`project: give one of ${Object.keys(ACTIONS).join(', ')}, such as project save`);
    return runCommand(session, `${ACTIONS[action]}${sp2 < 0 ? '' : rest.slice(sp2)}`, { record: false, inner: true });
  },
  save({ t, rest }) {
    // save | save --as "New family": a copy as a new project, which stays open (#88)
    const toks = wordsOf(rest);
    const usage = 'save takes no arguments, or --as "Family" to save a copy as a new project';
    if (isFlag(toks[0]) && toks[0].text === '--as') {
      const name = toks.slice(1), flag = name.find(isFlag);
      if (flag) throw new Error(`${usage}; ${flag.text} is not an option of save --as`);
      return t.project({ action: 'copy', name: name.map((w) => w.text).join(' ') }, PERSON);
    }
    if (toks.length) throw new Error(usage);
    return t.project({ action: 'save' }, PERSON);
  },
  projects: ({ t }) => t.project({ action: 'list' }, PERSON),
  new({ t, rest }) {
    // new "Brisa" [--master Regular] [--upm 1000] [--chars A-Z] [--discard]
    refuseWhy('new', rest);
    const read = wordsOf(rest), toks = read.map((w) => w.text);
    const opts = { discard: false }, words = [];
    const FLAGS = { '--master': 'master', '--upm': 'unitsPerEm', '--chars': 'chars' };
    for (let i = 0; i < toks.length; i++) {
      if (isName(read[i], i === 0)) words.push(toks[i]);
      else if (toks[i] === '--discard') opts.discard = true;
      else if (FLAGS[toks[i]]) { if (toks[i + 1] === undefined) throw new Error(`new: ${toks[i]} needs a value`); opts[FLAGS[toks[i]]] = toks[++i]; }
      else words.push(toks[i]);
    }
    return t.project({ action: 'new', name: words.join(' '), ...opts }, PERSON);
  },
  open({ t, rest }) {
    refuseWhy('open', rest);
    const read = wordsOf(rest), words = read.filter((w, i) => isName(w, i === 0) || w.text !== '--discard'), discard = words.length < read.length;
    return t.project({ action: 'open', project: words.map((w) => w.text).join(' ') || undefined, discard }, PERSON);
  },
  delete({ t, rest }) {
    // delete Atlas [--permanently]: the person's step; the agent's project tool has no delete
    const toks = tokenize(rest);
    return t.project({ action: 'delete', project: toks.filter((x) => x !== '--permanently').join(' ') || undefined, permanently: toks.includes('--permanently') }, PERSON);
  },
  storage({ t, rest }) {
    // storage: what takes room; storage free: empty the trash and remove unfinished copies no tab is writing
    const arg = rest.trim();
    if (arg === 'free') return t.project({ action: 'free' }, PERSON);
    if (arg) throw new Error(`storage: say storage to see what takes room, or storage free to empty the trash and remove unfinished copies, not ${arg}`);
    return t.project({ action: 'storage' }, PERSON);
  },
  checkpoint({ t, rest }) {
    const { body: name, why } = bodyAndWhy('checkpoint', rest);
    return t.project({ action: 'checkpoint', name: tokenize(name).join(' ') || undefined, why }, PERSON);
  },
  checkpoints: ({ t }) => t.project({ action: 'checkpoints' }, PERSON),
  restore({ t, rest }) {
    refuseWhy('restore', rest);
    return t.project({ action: 'restore', name: tokenize(rest).join(' ') || undefined }, PERSON);
  },
  export({ t, rest }) {
    const read = wordsOf(rest), toks = read.filter(isFlag).map((w) => w.text);
    const propose = toks.includes('--propose');
    const at = read.findIndex((w) => isFlag(w) && w.text === '--only');
    const only = at >= 0 ? read[at + 1]?.text : null;
    if (at >= 0 && (!only || isFlag(read[at + 1]))) throw new Error('export: --only needs a master or instance name, as in: export otf --only Bold (or, for export variable, a variable font name)');
    const format = read.find((w, i) => !isFlag(w) && (at < 0 || i !== at + 1))?.text ?? 'zip';
    return t.project({ action: 'export', format, propose, only, masters: toks.includes('--masters'), keepOverlaps: toks.includes('--keep-overlaps'), omitSkipped: toks.includes('--omit-skipped'), autohint: toks.includes('--autohint') }, PERSON);
  },
  words({ t, rest }) {
    // The unknown-word queue: open words by default, every word with "words all".
    const arg = rest.trim();
    if (arg && arg !== 'all') throw new Error(`words: say words for the open words, or words all, not ${arg}`);
    return t.words({ all: arg === 'all' });
  },
  skill({ t, rest }) {
    // skill NAME: the skill's text. The chat also makes it active for the request; the CLI only prints it.
    if (!rest) return t.skill();
    return t.skill(tokenize(rest)[0]);
  },
  skills: ({ t, rest }) => t.skill(undefined, rest ? { query: phraseOf(rest) } : {}),
  writeskill({ t, rest }) {
    // writeSkill draft [name] | writeSkill {"action":"create","text":"...","why":"..."}: always a proposal.
    const r = rest.trim();
    if (!r || r.startsWith('draft')) return t.writeSkill('draft', { name: phraseOf(r.slice(5).trim()) || undefined });
    let i;
    try { i = JSON.parse(r); } catch { throw new Error('writeSkill: give draft [name], or one JSON object such as {"action":"delete","name":"slab-serifs","why":"Not needed"}'); }
    if (!i || typeof i !== 'object') throw new Error('writeSkill: the argument must be a JSON object');
    return t.writeSkill(i.action, { text: i.text, name: i.name, why: i.why });
  },
  ask({ t, rest }) {
    // ask {"question":"…","choices":["…","…"],"at":["A/Bold/n19"],"fields":{"Depth":"0.6stem"},"variants":["$p2","$p3"]}
    let i;
    try { i = JSON.parse(rest); } catch { throw new Error('ask: give one JSON object, such as {"question":"Which corner?","choices":["n4","n19"]}'); }
    return t.ask(i);
  },
  answer({ t, rest }) {
    // answer [$qN] [CHOICE] [Field=value …] [-- comment]: the person's answer; CHOICE is a number or the start of a label.
    // The first " -- " (or a leading "-- ") starts the comment; any later one stays in it.
    const { body, why: comment } = splitWhy(rest);
    const toks = tokenize(body);
    const id = toks[0]?.startsWith('$q') ? toks.shift() : undefined;
    const fields = Object.fromEntries(toks.filter((x) => x.includes('=')).map((x) => [x.slice(0, x.indexOf('=')), x.slice(x.indexOf('=') + 1)]));
    const choice = toks.filter((x) => !x.includes('=')).join(' ');
    // With no choice, the comment is the answer in the person's own words: answer $q1 -- the two small boxes
    if (!choice && !comment) throw new Error('answer: give the choice, by number or label, as in: answer $q1 2, or your own words after --, as in: answer $q1 -- the left one');
    return t.answer(id, { ...(choice ? { choice } : {}), fields, ...(comment ? { comment } : {}) });
  },
  sample: ({ session, rest }) => runSample(session, rest),
  derive: ({ session, rest }) => runDerive(session, rest),
  lookupreference({ t, rest }) {
    let input;
    try { input = JSON.parse(rest); } catch {
      throw new Error('lookupReference takes one JSON object on its own line. See man lookupReference.');
    }
    return t.lookupReference(input);
  },
  reference({ t, rest }) {
    // reference {json}: the model tool's input, as edit takes its steps.
    let input;
    try { input = JSON.parse(rest); } catch { throw new Error('reference: give the input as JSON, such as reference {"action":"compare"}'); }
    // compare's diff image goes to the model, not the command line: print its size, not its base64.
    return Promise.resolve(t.reference(input)).then((r) => (r?.toolImages
      ? { ...r.toolContent, image: r.toolImages.map((/** @type {any} */ i) => `${i.media_type}, ${i.data.length} base64 characters (shown to the agent)`).join('; ') }
      : r));
  },
  gap({ session, t, rest }) {
    // gap 3 | gap off | gap kerning on|off: pick the gap after the proof text's run 3 (from 0) and explain its kerning;
    // "gap kerning off" draws Proof without kerning (a view switch: the data stays).
    const words = rest.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const usage = 'gap <n> | gap off | gap kerning on|off, where n counts the proof text from 0 (a character, a space or one /name each)';
    if (words[0] === 'kerning') {
      if (words.length !== 2 || !['on', 'off'].includes(words[1])) throw new Error(usage);
      return { proofKerning: session.canvas.setProofKerning(words[1] === 'on') };
    }
    if (words.length > 1) throw new Error(usage);
    if (words[0] === 'off') { session.canvas.setProofGap(null); return { proofGap: null }; }
    if (words.length) {
      if (!/^\d+$/.test(words[0])) throw new Error(usage);
      // Ask before the view moves, so a refused line leaves the picked gap where it was.
      const no = session.toolRefusal?.('kerning');
      if (no) throw no;
      session.canvas.setProofGap(Number(words[0]));
    }
    const g = session.canvas.proofGap();
    if (!g) return { proofGap: null, note: 'No gap picked. Click between two letters in Proof, or run "gap <n>"; "gap 99" lists the gaps.' };
    return { proofGap: g, proofKerning: session.state.proofKerning, ...t.kerning(g.pair, { master: masterNameOf(session) }) };
  },
  report({ session, rest }) {
    // report: open the Report a problem form in the page (a browser step, never replayed).
    if (rest.trim()) throw new Error('report: takes nothing; the form asks what happened');
    return session.canvas.requestUi({ run: 'report-problem' });
  },
  ticket({ t, rest }) {
    // ticket {json}: draft a bug report or feature request, the model tool's input; a card in the chat opens the Report form filled in.
    let input;
    try { input = JSON.parse(rest); } catch { throw new Error('ticket: give the draft as JSON, such as ticket {"kind":"feature","title":"Line-fill treatment","fields":{"problem":"…","proposal":"…"},"labels":["area:treatments"]}'); }
    return t.ticket(input);
  },
  diagnostics({ session, rest }) {
    // diagnostics export: download the diagnostics bundle, as the Problems tab's Export does (never replayed).
    if (rest.trim() !== 'export') throw new Error('diagnostics: say diagnostics export to download the bundle');
    return session.canvas.requestUi({ run: 'export-diagnostics' });
  },
  view({ t, rest }) {
    // view --scene proof --glyph n --master Bold --kerning off ...: the model's view tool, flag for field (VIEW_FLAGS).
    const read = wordsOf(rest), toks = read.map((w) => w.text);
    const byFlag = new Map(VIEW_FLAGS.map(([key, flag]) => [flag, key]));
    const BOOL = new Set(['allMasters', 'kerning', 'calt', 'zones', 'inspect', 'cutMode']);
    /** @type {Record<string, any>} */
    const req = {};
    for (let i = 0; i < toks.length; i++) {
      const key = toks[i].startsWith('--') ? byFlag.get(toks[i].slice(2)) : undefined;
      if (!key) throw new Error(`view: unknown ${toks[i].startsWith('--') ? 'flag' : 'word'} ${toks[i]}. Flags: ${VIEW_FLAGS.map(([, f]) => `--${f}`).join(' ')}`);
      const v = toks[++i];
      if (v === undefined) throw new Error(`view: ${toks[i - 1]} needs a value`);
      if (BOOL.has(key)) { if (v !== 'on' && v !== 'off') throw new Error(`view: ${toks[i - 1]} takes on or off, not ${v}`); req[key] = v === 'on'; }
      else if (key === 'select') req[key] = v === 'none' ? [] : readList(read[i]);
      else if (key === 'at') req[key] = Number(v);
      else if (key === 'gap') req[key] = v === 'off' ? 'off' : Number(v);
      else if (key === 'zoom') req[key] = v === 'fit' ? 'fit' : Number(v);
      else req[key] = v;
    }
    return t.view(req);
  },
  // command LINE: the line as the chat's command tool runs it, with the same refusals.
  command: ({ t, rest, record }) => t.command(rest, { record }),
  scene({ session, rest }) {
    // scene                     the scene the canvas shows
    // scene letter|line|masters|proof|grid|table [text]
    //   line TEXT sets the text line; proof TEXT sets the proof's text ("/name" spells a glyph by name).
    //   line [TEXT] --at N edits occurrence N of the line, counted from 0 (the second V of AVAV is 3).
    // scene split proof|grid|table   scene split off   scene focus main|split
    // scene features calt on|off      (what the Proof simulates; the font is not changed)
    // scene trace [TEXT]              the calt trace of TEXT (default the proof's text) in the master in view
    // scene zones on|off              draw the master's overshoot zones on the canvas (the Zones pane's switch)
    // scene show [PART on|off]        show or hide nodes, metrics, anchors, image or fill on the canvas (the View menu)
    // scene inspect [on|off]          the Masters scene's inspector (#65): order, first nodes, direction, the midpoint
    // scene inspect compare NAME|auto   the comparison source; scene inspect segments|landmarks on|off
    const sp2 = rest.indexOf(' ');
    const name = sp2 < 0 ? rest : rest.slice(0, sp2);
    // A why would become part of the text these take.
    if (name === 'trace' || ['line', 'proof'].includes(sceneById(name)?.id ?? '')) refuseWhy('scene', rest);
    if (name === 'features') {
      const [tag, value] = rest.slice(sp2 + 1).trim().split(/\s+/);
      if (sp2 < 0 || value === undefined) return { proofFeatures: session.state.proofFeatures };
      if (!['on', 'off'].includes(value)) throw new Error('scene features: give a feature and on or off, such as "scene features calt off"');
      return { proofFeatures: session.canvas.setProofFeature(tag, value === 'on') };
    }
    if (name === 'zones') {
      const value = sp2 < 0 ? '' : rest.slice(sp2 + 1).trim();
      if (!value) return { showZones: !!session.state.showZones };
      if (!['on', 'off'].includes(value)) throw new Error('scene zones: give on or off, such as "scene zones on"');
      session.canvas.setShowZones(value === 'on');
      return { showZones: !!session.state.showZones };
    }
    if (name === 'show') {
      const [part, value] = (sp2 < 0 ? '' : rest.slice(sp2 + 1)).trim().split(/\s+/).filter(Boolean);
      if (!part) return { hidden: [...(session.state.hidden ?? [])] };
      if (!['on', 'off'].includes(value)) throw new Error('scene show: give a part and on or off, such as "scene show metrics off"');
      return { hidden: [...session.canvas.setShown(part, value === 'on')] };
    }
    if (name === 'inspect') return sceneInspect(session, sp2 < 0 ? '' : rest.slice(sp2 + 1).trim());
    if (name === 'trace') {
      // The sample tool's trace, which this line spells: with no text, the Proof's own (its typed text,
      // or the glyphs in view and then the font). Through the tool, so the surface asks what it needs.
      const text = sp2 < 0 ? undefined : unquote(rest.slice(sp2 + 1).trim());
      return session.tools.sample({ action: 'trace', ...(text !== undefined ? { text } : {}) });
    }
    if (name === 'split' || name === 'focus') {
      const arg = rest.slice(sp2 + 1).trim();
      if (sp2 < 0 || !arg) throw new Error(`scene ${name}: give ${name === 'split' ? 'a scene (letter, line, masters, proof, grid or table) or off' : 'main or split'}`);
      if (name === 'split') session.canvas.setSplit(arg === 'off' ? null : arg);
      else {
        if (arg === 'split' && !session.state.split) throw new Error('scene focus split: there is no split; run "scene split proof" first');
        session.canvas.setFocus(arg);
      }
      const st = session.state;
      return { scene: st.scene, split: st.split, focus: st.focus };
    }
    let tail = sp2 < 0 ? '' : rest.slice(sp2 + 1).trim();
    // --at N comes after the text, outside its quotes: "vo --at o" is a text.
    const close = /^["']/.test(tail) ? tail.indexOf(tail[0], 1) : -1;
    const atMatch = /(?:^|\s)--at(?:\s+(\S+))?\s*$/.exec(tail.slice(close + 1));
    let at = null;
    if (atMatch) {
      if (!/^\d+$/.test(atMatch[1] ?? '')) throw new Error('scene line --at takes an occurrence counted from 0, as in: scene line "AVAV" --at 3');
      at = Number(atMatch[1]);
      tail = tail.slice(0, close + 1 + atMatch.index).trim();
      if (sceneById(name)?.id !== 'line') throw new Error('scene: --at picks an occurrence in the line, as in: scene line "AVAV" --at 3');
    }
    const body = unquote(tail);
    // Refuse an occurrence the new line does not have before anything changes.
    if (at !== null && body) {
      const count = namesForText(session.font, body).length;
      if (count && at >= count) throw new Error(`No occurrence ${at}: "${body}" spells ${count} glyphs, counted from 0.`);
    }
    if (name) {
      const id = session.canvas.setScene(name);
      if (body && id === 'line') {
        const names = namesForText(session.font, body);
        if (!names.length) throw new Error(`scene line: no glyph in this font spells "${body}"`);
        session.canvas.setLine(names, { text: body });
        if (!names.includes(session.state.glyph)) session.canvas.setGlyph(names[0]);
      } else if (body && id === 'proof') session.canvas.setProofText(body);
      else if (body) throw new Error(`scene ${id} takes no text; only line and proof do`);
      if (id === 'line' && at !== null) session.canvas.setOccurrence(at);
    }
    const st = session.state;
    return { scene: st.scene, scenes: SCENES.map((x) => x.id), split: st.split, focus: st.focus, glyph: st.glyph, inView: session.glyphsInView(), ...(st.scene === 'line' ? { occurrence: session.occurrence() } : {}), ...(st.scene === 'proof' || st.split === 'proof' ? { proofText: st.proofText } : {}) };
  },
};

/**
 * Why a typed line must not run again on replay, or null: it deletes or drops work for good, or
 * writes outside the editor (each command's `once` in commandSpecs.js). Read before the line runs
 * (an accepted export is gone after).
 * @param {any} session @param {string} cmd @param {string} rest @returns {string | null}
 */
function notReplayed(session, cmd, rest) {
  // A quoted first word is a name (isName), never one of the flags a command's once looks for.
  return commandSpec(cmd).once?.(wordsOf(rest).map((w, i) => (w.text.startsWith('--') && isName(w, i === 0) ? `"${w.text}"` : w.text)), session, cmd) ?? null;
}

/** A command line without what may stand before its command: "/", ">" or "stemma". @param {string} line */
export const bareLine = (line) => line.trim().replace(/^[/>]\s*/, '').replace(/^stemma\s+/, '');

/**
 * The shell, Find and chat use the same echo even when a malformed stage never
 * reaches a handler. Look outside quoted values before checking stage names.
 * @param {string} line
 */
export function commandEcho(line) {
  if (!namesLookup(line)) return line;
  // A tool's line can hold line ends. It is refused then, but its words must not stay in a record.
  if (LINE_END.test(line)) return line.split(new RegExp(LINE_END.source, 'g')).some((part) => commandEcho(part) === LOOKUP_SUMMARY) ? LOOKUP_SUMMARY : line;
  // Use the same splitter as dispatch first. An apostrophe inside a name
  // (Kim's) does not open a quote and must not hide the stage that follows.
  const isLookup = (/** @type {string} */ stage) => {
    let text = bareLine(stage);
    // explain and command hold a line of their own, which may again have what bareLine takes off.
    for (let m; (m = /^(?:explain|command)\s+/i.exec(text));) text = bareLine(text.slice(m[0].length));
    return /^["']?lookupreference\b/.test(text.toLowerCase());
  };
  if (splitTop(line, ';').some(part => splitTop(part, '|').some(isLookup))) return LOOKUP_SUMMARY;
  // Also catch a missing space or broken bracket that the normal splitter
  // treats as argument text. Leave command names inside JSON values alone.
  const visible = line.replace(/"(?:\\.|[^"\\])*"|(?<!\S)'[^']*'/g, '…');
  return visible.split(/[|;]/).some(isLookup) ? LOOKUP_SUMMARY : line;
}

/** The one line that may name the lookup: it asks help for it, and holds nothing else. @param {string} line */
const asksForLookup = (line) => /^(?:help|describe|man|define)[ \t]+lookupreference$/.test(bareLine(line).toLowerCase());

/**
 * Whether a line given to the command tool holds a lookup, or may hold one: then its words stay out of every record and
 * it does not run. Any other mention of the name counts, in quotes and in the why too: a line is also read while it
 * arrives, when a quote that will close still looks open, and what was read as a lookup must stay one.
 * @param {string} line
 */
export const holdsLookup = (line) => namesLookup(line) && !asksForLookup(line);

/**
 * Whether the input of a command call holds a lookup in any text of it, the names of its fields too. The one check for a
 * call that runs and for one that is still arriving, so it reads the JSON as text, which may break off anywhere.
 * @param {string} json
 */
export function inputHoldsLookup(json) {
  const read = (/** @type {string} */ t) => t.replace(/\\(?:u([\da-f]{4})|(.))/gi, (_, hex, c) => (hex ? String.fromCharCode(parseInt(hex, 16)) : c));
  if (![...json.matchAll(/"((?:\\.|[^"\\])*)"?/gs)].some((m) => namesLookup(read(m[1])))) return false;
  // The help line is let through as the value of line in a call that holds nothing else.
  const alone = /^\s*\{\s*"line"\s*:\s*"((?:\\.|[^"\\])*)"?\s*\}?\s*$/.exec(json);
  return !alone || !asksForLookup(read(alone[1]));
}

/** The line of a command call for a transcript: a lookup's words left out, and on one line also when it was given on more. @param {string} line */
export const toolLineEcho = (line) => (holdsLookup(line) ? LOOKUP_SUMMARY : line.replace(/[\n\r\u2028\u2029]+/g, ' ⏎ '));

/** A line that is one find and nothing else, as it can be run again; null for any other, such as a find piped on or followed by an edit. @param {string} line */
export function findLine(line) {
  const text = bareLine(line);
  return /^find\s/i.test(text) && !commandParts(text, ';') && !commandParts(text, '|') ? text : null;
}

/**
 * Run one command line against a session. Returns a result object. The line goes in the session
 * script (src/agent/script.js) as its caller's, after the view lines it reads; record: false runs it
 * unwritten (a command that runs another, such as project, or a replay). inner: the line is part of
 * another act (a pipeline stage, project's command), so the glyph ids it mints and the ids a "# ids"
 * line queued stay for that act; any other line spends them when it ends, recorded or not.
 * by, turn, hold: who runs the line, the chat request it answers, and whether it is replayed as held for that request; the running call's when not given.
 * replay: the line is one of a saved script that its reader is replaying (replayScript, the binary's --script and a script piped in with
 * its header), so a "# seq" line counts and gives the next act its counters, and an act without one has no floor (#1034); the running
 * call's when not given. A typed line and a tool's line have none. They are taken
 * once and set again for each part of the line and each stage of a pipeline, and not across a wait, so what the
 * designer does meanwhile is theirs. A caller that holds its row until the line settles (the shell, CI, a replay)
 * goes on doing so.
 * @param {any} session @param {string} line @param {{ record?: boolean, inner?: boolean } & Partial<LineCaller>} [opts]
 */
export async function runCommand(session, line, { record = true, inner = false, by, turn = null, hold = false, replay } = {}) {
  if (by !== undefined && !CALLER_KINDS.includes(by)) throw new Error(`runCommand: no caller kind ${JSON.stringify(by)}; give one of ${CALLER_KINDS.join(', ')}`);
  const text = bareLine(line);
  // "# …" is a comment: a script's notes, such as the image a request carried ("# image sha256:…").
  // "# request: …" and "# end of request" bracket a chat turn: unknown words queue only from the request's words.
  const req = text.match(/^#\s*request:\s*(.*)$/);
  if (req) { session.words?.note(req[1]); return null; }
  if (/^#\s*end of request$/.test(text)) { session.words?.note(null); return null; }
  // "# ids K=…" names the glyph ids the next act minted live, so a replay reuses them (script.js).
  const ids = text.match(/^#\s*ids\s+(.*)$/);
  if (ids) { session.queueIds?.(ids[1]); return null; }
  // Who runs the line, taken once: the caller given, else the running call's. Whether it is a replay goes with it, and is the running call's where the line does not say.
  /** @type {LineCaller} */
  const running = by !== undefined ? { by, turn, hold, replay: !!replay } : { ...callerOf(session), ...(replay !== undefined ? { replay } : {}) };
  // "# seq {"v":{"m-light":9}}" gives the counters the next act's layers started from live (#1034). It counts in a replay only: typed, or
  // sent by a tool, it is a comment like any other.
  const seq = running.replay ? text.match(/^#\s*seq\s+(.*)$/) : null;
  if (seq) { session.queueSeq?.(seq[1]); return null; }
  // The next act's redraw kept the corrections of the letters it names; without the line a replayed one draws over them, as it did when it was saved.
  if (running.replay && isKeepMark(text)) { session.queueKeep?.(); return null; }
  // The same for a redraw that read all that is kept with its letters: without the line it reads what it did then.
  if (running.replay && isWholeMark(text)) { session.queueWhole?.(); return null; }
  // "# by agent" (or mcp, web): the next act was that caller's and the caller policy held it live, so it
  // runs under that caller's row and is held again; the person's own line would apply directly (src/core/policy.js).
  // "# by ci" marks every act of a CI run, so what it was refused is refused again.
  const marked = text.match(/^#\s*by (\w+)$/)?.[1];
  if (marked && /** @type {readonly string[]} */ (CALLER_KINDS).includes(marked)) { session.queueHeld?.(marked); return null; }
  // The same for an act of the chat's agent held for what its request had changed, which a replay cannot count (scriptFile.js).
  if (isHeldMark(text)) { session.queueHeld?.('agent', true); return null; }
  if (!text) return null;
  // Any other comment stands between the mark and an act (a project file step written as a comment), so it ends the mark.
  if (text.startsWith('#')) { session.takeHeld?.(); if (running.replay) session.dropMarks?.(); return null; }
  // The mark can only tighten: it counts when the marked caller's row is at least as strict in every column
  // as the row of the caller running now, and is dropped otherwise, so the act stays the running caller's.
  // A CI run, an MCP client or a web page that reads "# by shell" is no shell; the designer's and the
  // shell's own rows are the loosest, so their replays take every mark as before. The act stays part of the request it
  // answers, if it answers one, so a mark typed meanwhile takes no act out of the count.
  const mark = !inner && typeof session.asCaller === 'function' ? session.takeHeld?.() ?? null : null;
  const held = mark && noLooser(mark.by, running.by) ? { by: mark.by, turn: running.turn, hold: mark.hold || running.hold, replay: running.replay } : null;
  try {
    // The line hands its caller on to what it starts. Set on the session until the line settles, two that overlap would
    // put it back in the wrong order, and the designer's next edits would be the agent's (#1113).
    return await runAct(session, text, record, held ?? running);
  } finally {
    if (!inner) session.spendIds?.();
  }
}

/**
 * Run a line a tool was given (docs/design/chat-commands.md, "The tool"): one command or one pipeline, as the
 * tool's caller. What a line can hold beside those is refused, and so is a command whose declaration says it is not
 * for a tool's line; a stage is read as runCommand reads it. A refused line ran nothing, so it writes no line.
 * @param {any} session @param {string} line @param {{ record?: boolean } & Partial<LineCaller>} [opts] by: the agent when not given
 */
export async function runToolLine(session, line, { record = true, by = 'agent', turn = null, hold = false, replay = false } = {}) {
  const text = bareLine(line);
  if (LINE_END.test(text) || commandParts(text, ';')) throw new Error('Give one command, or one pipeline joined with |. Run the next one in a call of its own.');
  if (!text || text.startsWith('#')) throw new Error('Give a command, such as check n. A # line is a note for the session script and runs nothing.');
  if (holdsLookup(text)) throw new Error('lookupReference does not run in this tool: its words stay out of the records. Call the lookupReference tool, or leave the name out of the line, its why too.');
  const stages = commandParts(text, '|') ?? [text];
  for (const stage of stages) {
    const cmd = stage.split(/\s/)[0].toLowerCase(), rest = stage.slice(cmd.length).trim();
    const spec = Object.hasOwn(COMMAND_TABLE, cmd) ? commandSpec(cmd) : /** @type {import('./commandSpecs.js').CommandSpec} */ ({ whose: 'anyone' }); // a word that is no command gets runCommand's error
    const { whose } = spec;
    if (!whose) throw new Error(`${cmd}: its declaration does not say whose step it is, so it does not run here (src/agent/commandSpecs.js)`);
    if (typeof whose === 'object') throw new Error(`${cmd} does not run in this tool: ${whose.refused}.`);
    if (spec.refusedNamed && rest) throw new Error(`${cmd} with a name does not run in this tool: ${spec.refusedNamed}.`);
    // A command that takes free text reads another command after ; or | as text, and says it went well.
    if (spec.freeText && (splitTop(rest, ';').length > 1 || splitTop(rest, '|').length > 1 || (cmd === 'scene' && hideQuoted(splitWhy(rest).body).includes(';')))) throw new Error(`${cmd}: put a text that holds ; or | in quotes. Run the next command in a call of its own.`);
  }
  return runCommand(session, line, { record, by, turn, hold, replay });
}

/** Who runs a line; hold: a replayed act that was held for what its request had changed; replay: the line is one of a saved script being replayed. @typedef {{ by: import('../core/policy.js').CallerKind, turn: number | null, hold: boolean, replay: boolean }} LineCaller */

/** The running call's caller, as a line takes it before it waits. @param {any} session @returns {LineCaller} */
function callerOf(session) {
  const { caller = 'person', turn = null, hold = false, replay = false } = session.whoNow?.() ?? {};
  return { by: caller, turn, hold, replay };
}

/** Start fn as the line's caller; it holds until fn first waits (sessionApi asCaller). @template T @param {any} session @param {LineCaller} who @param {() => T} fn @returns {T} */
const startAs = (session, { by, turn, hold, replay }, fn) => (session.asCaller ? session.asCaller(by, fn, { turn, hold, replay }) : fn());

/**
 * What writes an act in the script when it ends, as its caller's: the shell's typed lines are the person's, as in the
 * app. An act the caller policy held gets a "# by" line, as a tool call's does, and so does one that failed, since a
 * replay as the designer would run what this caller was refused. One held or refused for what its request had changed
 * gets HELD_MARK instead, also when it is a replay that is being written.
 * @param {any} session @param {string} text @param {LineCaller} who
 */
function lineRecorder(session, text, { by }) {
  const before = session.scriptBegin?.();
  /** What this caller has waiting for the designer: its edits, and its exports, which a replay as the designer would write. */
  const waiting = () => [...(session.state?.proposals?.values() ?? [])].filter((p) => p.by === by).concat([...(session.state?.exports?.values() ?? [])].filter((p) => p.kind === 'export' && p.caller === by));
  const own = asksDesigner(by), open = new Set(own ? waiting() : []);
  const author = own || changesNothing(by) ? by : 'person';
  return {
    /** @param {string[]} [lines] @param {{ step?: 'file' }} [opts] */
    done(lines = [text], opts = {}) {
      const opened = own ? waiting().filter((p) => !open.has(p)) : [];
      const held = opened.some((p) => p.heldFor === 'request') ? 'request' : changesNothing(by) || opened.length > 0;
      // The view from before goes with the first line only: a later one would put it back, as the act never did.
      for (const [i, line] of lines.entries()) session.recordLine?.(line, { by: author, held, ...(i ? {} : { before }), ...opts });
    },
    /** @param {any} err */
    failed(err) {
      // A surface refusal ran nothing, so it writes no line: a replay where the surface serves it runs it.
      if (err instanceof SurfaceRefusal) return;
      // stopped: it would have written over a change the agent had not been told of, so it never ran (unseen.js).
      session.recordLine?.(text, { by: author, held: err?.name === 'RequestLimit' ? 'request' : author !== 'person', before, error: String(err?.message ?? err), ...(err?.name === 'UnseenChange' ? { stopped: true } : {}) });
    },
  };
}

/**
 * One act line, comments already handled: a sequence, a pipeline or one command.
 * @param {any} session @param {string} text @param {boolean} record @param {LineCaller} who
 */
async function runAct(session, text, record, who) {
  // Read the entire JSON argument before flag, pipeline or set parsing. Neither
  // a failed lookup nor an attempted pipe may leave its arguments in the script.
  if (commandEcho(text) === LOOKUP_SUMMARY) {
    if (record) session.noteLine?.(LOOKUP_SUMMARY);
    const lookup = text.match(/^lookupreference\s+([^]*)$/i);
    if (!lookup) throw new Error('Run lookupReference with one JSON object on its own line, outside pipelines.');
    return startAs(session, who, () => COMMAND_TABLE.lookupreference({ session, t: session.tools, cmd: 'lookupreference', rest: lookup[1] }));
  }
  // a ; b runs each part as its own line; a | b is one pipeline, recorded as one act (pipeline.js).
  const sequence = commandParts(text, ';');
  if (sequence) {
    const out = [];
    for (const part of sequence) out.push(await runCommand(session, part, { record, ...who }));
    return out;
  }
  const stages = commandParts(text, '|');
  if (stages) {
    const write = record ? lineRecorder(session, text, who) : null;
    try {
      const r = await runPipeline(session, stages, (stage) => runCommand(session, stage, { record: false, inner: true, ...who }), { by: who.by, changedName: `$_${++lineSets}` });
      write?.done();
      return r;
    } catch (err) {
      write?.failed(err);
      throw err;
    }
  }
  const sp = text.indexOf(' ');
  const cmd = (sp < 0 ? text : text.slice(0, sp)).toLowerCase();
  let rest = sp < 0 ? '' : text.slice(sp + 1).trim();
  // command LINE is the line it is given, which writes itself down.
  if (cmd === 'command') return startAs(session, who, () => COMMAND_TABLE.command({ session, t: session.tools, rest, cmd, record }));
  if (Object.hasOwn(COMMAND_TABLE, cmd)) {
    // $a & $b, $a + $b, $a - $b: a set for this line only, gone when it ends.
    const sets = session.state?.sets;
    let algebra;
    try {
      algebra = sets ? expandSetAlgebra(sets, rest, () => `$_${++lineSets}`) : { rest, made: [] };
    } catch (err) {
      if (record) lineRecorder(session, text, who).failed(err);
      throw err;
    }
    rest = algebra.rest;
    try {
      return await runOne(session, text, cmd, rest, record, who);
    } finally {
      for (const h of algebra.made) sets.delete(h);
    }
  }
  const k = session.skills?.get(cmd);
  if (k) throw new Error(`"${cmd}" is a skill, not a command. Send /${cmd} in the chat to use it, or run "skill ${cmd}" to read it.`);
  throw new Error(`Unknown command "${cmd}". Commands: ${COMMANDS.join(', ')}.`);
}

/** A counter for the sets set algebra makes, so two in one line never share a name. */
let lineSets = 0;

/**
 * One command, known to the table, with its words as typed (text) and after set algebra (rest).
 * @param {any} session @param {string} text @param {string} cmd @param {string} rest @param {boolean} record @param {LineCaller} who
 */
async function runOne(session, text, cmd, rest, record, who) {
  const run = (/** @type {{ rest?: string, plan?: boolean }} */ more = {}) => startAs(session, who, () => COMMAND_TABLE[cmd]({ session, t: session.tools, rest, cmd, ...more }));
  // A flag the command doesn't take is refused before anything runs, never read as a glyph name or a parameter.
  const bad = unknownFlags(cmd, rest);
  if (bad.length) {
    const err = unknownFlagError(cmd, bad);
    if (record) lineRecorder(session, text, who).failed(err);
    throw err;
  }
  // --plan runs the line as a dry run: its diff, nothing kept, and a comment in the script, since replaying it changes nothing.
  if (Object.hasOwn(commandSpec(cmd).flags ?? {}, 'plan')) {
    const taken = takeFlags(rest, ['plan', 'json']);
    const refuse = (/** @type {string} */ message) => {
      if (record) lineRecorder(session, text, who).failed(message);
      throw new Error(message);
    };
    // Words after a lone -- are the why; a --plan there would be read as words and the edit would run for real.
    const late = splitWhy(rest).why.match(/(?:^|\s)--(plan|json)(?=\s|$)/);
    if (late) refuse(`${cmd}: --${late[1]} goes before the -- why, as in ${cmd} … --${late[1]} -- why; after it, it would be part of the why and the edit would run.`);
    if (taken.found.has('json') && !taken.found.has('plan')) refuse(`${cmd}: --json prints a plan as data; give it with --plan, as in ${cmd} … --plan --json`);
    if (taken.found.has('plan') && (cmd === 'propose' || takeFlags(taken.rest, ['propose']).found.has('propose'))) {
      refuse(`${cmd}: --plan shows what the line would do and keeps nothing; ${cmd === 'propose' ? 'propose' : '--propose'} keeps it to accept later. Give one.`);
    }
    if (taken.found.has('plan')) {
      let r;
      try {
        r = await run({ rest: taken.rest, plan: true });
      } catch (err) {
        if (err instanceof SurfaceRefusal) throw err; // ran nothing, so no line
        refuse(String(/** @type {any} */ (err)?.message ?? err));
      }
      // One comment line, so a body written over several lines stays commented.
      if (record) session.noteLine?.(`# plan: ${text.replace(/\s*\n\s*/g, ' ')}`);
      return taken.found.has('json') || typeof r?.text !== 'string' ? r : r.text;
    }
  }
  // A browser step (a form, a download) is a note in the script, so a replay does not repeat it.
  if (commandSpec(cmd).effect === 'browser') {
    const r = await run();
    if (record) session.noteLine?.(`# ${text} (a browser step, not replayed)`);
    return r;
  }
  // A step that cannot be undone, or that writes outside the editor, is a note too: a replay never repeats it.
  const once = notReplayed(session, cmd, rest);
  if (once) {
    // The note goes where the act began, so a step that opens a font (new --discard) stays in the old font's script.
    const at = session.scriptLength?.();
    const before = record ? session.scriptBegin?.() : undefined;
    const r = await run();
    if (record) session.noteLine?.(`# ${text} (${once}; not replayed)`, at, before);
    return r;
  }
  const write = record ? lineRecorder(session, text, who) : null;
  try {
    const r = await run();
    // An act on the project store is a comment in the saved file: a replay has no store to act on.
    const lines = commandSpec(cmd).writes?.(r, text) ?? [text];
    write?.done(lines, commandSpec(cmd).effect === 'file' ? { step: 'file' } : {});
    return r;
  } catch (err) {
    write?.failed(err);
    throw err;
  }
}

/** "sample save EVE EVE --at 'last E' --size 96" and the other sample actions, as files.sample and files.compare take them. */
function parseSample(rest) {
  const read = wordsOf(rest), toks = read.map((w) => w.text);
  const opts = {};
  const words = [];
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i];
    if (!isFlag(read[i])) { words.push(t); continue; }
    if (t === '--rtl') { opts.direction = 'rtl'; continue; }
    const v = toks[i + 1];
    if (v == null || isFlag(read[i + 1])) throw new Error(`sample: ${t} needs a value`);
    opts[t.slice(2)] = v;
    i++;
  }
  const [action = 'list', ...args] = words;
  const features = opts.features ? Object.fromEntries(opts.features.split(',').map((kv) => {
    const [tag, on = '1'] = kv.split('=');
    return [tag, !['0', 'off', 'false'].includes(on)];
  })) : undefined;
  const from = opts.build ? { kind: 'build', digest: opts.build } : opts.target ? { kind: 'source', targetId: opts.target } : undefined;
  return { action, args, opts, features, from };
}

async function runSample(session, rest) {
  const f = session.files;
  if (!f) throw new Error('sample: no project store is attached to this session.');
  const { action, args, opts, features, from } = parseSample(rest);
  const name = args.join(' ');
  const actions = {
    list: () => f.sample({ action: 'list' }),
    save: () => f.sample({ action: 'save', name: args[0], text: args.slice(1).join(' '), size: opts.size, group: opts.group, language: opts.lang, direction: opts.direction, features, from, occurrence: opts.at }),
    recall: () => f.sample({ action: 'recall', name, occurrence: opts.at }),
    next: () => f.sample({ action: 'step', by: 1 }),
    prev: () => f.sample({ action: 'step', by: -1 }),
    cancel: () => f.sample({ action: 'cancel' }),
    delete: () => f.sample({ action: 'delete', name }),
    compare: () => f.compare({ sample: name || null, text: opts.text ?? null, digest: opts.build ?? null, targetId: opts.target ?? null, occurrence: opts.at ?? null }),
  };
  if (!Object.hasOwn(actions, action)) throw new Error(`sample: the actions are ${Object.keys(actions).join(', ')}, not ${action}`);
  return actions[action]();
}

/** "derive set Medium --angle 9 --style 'Medium Italic'", list, clear and preview, through the session's derive tool. */
function runDerive(session, rest) {
  const f = session.files;
  if (!f) throw new Error('derive: no project store is attached to this session.');
  const read = wordsOf(rest), toks = read.map((w) => w.text);
  const opts = {};
  const words = [];
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i];
    if (!isFlag(read[i])) { words.push(t); continue; }
    if (t === '--off' || t === '--on') { opts.enabled = t === '--on'; continue; }
    const v = toks[i + 1];
    if (v == null || isFlag(read[i + 1])) throw new Error(`derive: ${t} needs a value`);
    opts[t.slice(2)] = t === '--swap' ? read[i + 1] : v;
    i++;
  }
  const [action = 'list', ...target] = words;
  const { style, ps, swap, ...other } = opts;
  return session.tools.derive({ action, target: target.length ? target.join(' ') : undefined, ...other, ...(style != null ? { styleName: style } : {}), ...(ps ? { postscriptFontName: ps } : {}), ...(swap != null ? { swaps: swap.text === 'none' ? [] : readList(swap) } : {}) });
}

/** The name of the master in view, for commands that answer for one master. */
function masterNameOf(session) {
  // Kerning is kept per master, so an intermediate layer in view reads its master's.
  return session.font.masters.find((m) => m.id === masterOfTarget(session.state.master))?.name;
}

/**
 * "scene inspect ...": switch the Masters scene's inspector and report what it shows (#65). A view
 * change only: no op runs, so a comparison source never moves a point.
 * @param {any} session
 * @param {string} arg
 */
function sceneInspect(session, arg) {
  const [what = '', value = ''] = arg.split(/\s+/);
  const onOff = (v, usage) => { if (!['on', 'off'].includes(v)) throw new Error(`scene inspect ${usage}: give on or off, such as "scene inspect ${usage} on"`); return v === 'on'; };
  if (what === 'on') session.canvas.setInspect({});
  else if (what === 'off') session.canvas.setInspect(null);
  else if (what === 'compare') {
    if (!value) throw new Error('scene inspect compare: give a master name, or auto for the master in view, such as "scene inspect compare Bold"');
    session.canvas.setInspect({ compare: value === 'auto' ? null : unquote(arg.slice(what.length).trim()) });
  } else if (what === 'segments' || what === 'landmarks') session.canvas.setInspect({ [what]: onOff(value, what) });
  else if (what) throw new Error(`scene inspect: give on, off, compare NAME, segments on|off or landmarks on|off, not "${what}"`);
  const st = session.state;
  if (!st.inspect) return { inspect: null };
  const r = inspectionInView(session.font, st);
  return {
    inspect: { ...st.inspect, compare: r.compare?.name ?? null },
    glyph: r.glyph,
    reference: r.reference.name,
    compare: r.compare?.name ?? null,
    findings: r.findings.map((f) => ({ kind: f.kind, path: f.path ?? null, problem: f.problem, repair: !!f.repair?.length, ...(f.why ? { why: f.why } : {}) })),
    displaced: Object.keys(r.displaced),
    midpoint: r.midpoint.paths.map((p) => ({ path: p.path, with: p.with, area: p.area, areas: p.areas, collapsed: p.collapsed })),
    omitted: r.midpoint.omitted,
    node: r.node,
  };
}
