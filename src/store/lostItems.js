// What a save would lose of a file: what the file on disk holds and the one Stemma writes for the font as it was read,
// with no edit, does not (docs/design/originals.md, "What counts as content"). Nothing calls it yet: the save keeps
// such a file from step 3 of that document on. A file's text is never compared, since layout is no loss.
//
//   lostItems(path, before, after)   the items of a file that are lost, none when nothing is
//   itemsNoPlaceExplains(...)        those that no problem of the opening report already names
//
// The two files are walked side by side as elements, a .glif, a plist and a designspace from parseXML and JSON from
// jsonElements. Each thing the old one has must be in the new one; what only the new one has is no loss.

import { basename, dirname, join, sameBytes, toBytes } from '../formats/filePaths.js';
import { jsonElements } from '../formats/jsonElements.js';
import { isNumberText } from '../formats/plist.js';
import { elements, parseXML } from '../formats/xml.js';
import { ID_RE, LIB, TRANSFORM_DEFAULTS, TRANSFORM_KEYS, isNodeType } from './glif.js';
import { storedId } from './storedIds.js';
import { hexCodePoint } from './unreadable.js';

/** @typedef {import('../formats/jsonElements.js').Element} Element */
/** @typedef {import('../core/problemIds.js').ProblemPlace} ProblemPlace */
/**
 * One thing that is lost. at: where in the old file, in the words of a problem's place (src/core/problemIds.js), empty
 * when the whole file is meant; was: its text there, when it had one.
 * @typedef {{ at: string[], was?: string }} LostItem
 */

/**
 * Whether the identifier of a point, contour, component or anchor is content. Stemma replaces every one that
 * is not of its own form, and it counts only when something in the file refers to it (Kim, 22 December 2026,
 * docs/design/originals.md).
 * @param {string} identifier @param {Set<string>} named every key and string in the file's lib, public.objectLibs' keys among them
 */
const identifierCounts = (identifier, named) => named.has(identifier);

/**
 * The defaults of the GLIF spec (https://unifiedfontobject.org/versions/ufo3/glyphs/glif/) and of the designspace's
 * axis (https://fonttools.readthedocs.io/en/latest/designspaceLib/xml.html), both read 22 December 2026: written out, one says nothing.
 * @type {Record<string, Record<string, string>>}
 */
const DEFAULTS = {
  glyph: { formatMinor: '0' }, advance: { width: '0', height: '0' }, point: { smooth: 'no', type: 'offcurve' }, axis: { hidden: '0' },
  component: Object.fromEntries(TRANSFORM_KEYS.map((k, i) => [k, String(TRANSFORM_DEFAULTS[i])])),
};
/** Attributes that hold a number; values, a list of them. */
const NUMBERS = new Set([...TRANSFORM_KEYS, 'x', 'y', 'angle', 'width', 'height', 'xvalue', 'yvalue', 'uservalue', 'minimum', 'maximum', 'default', 'values', 'format', 'formatMinor', 'hidden', 'input', 'output', 'userminimum', 'usermaximum', 'userdefault', 'linkeduservalue']);
/** Elements whose text is content to its last space; around any other element's text, space is layout. */
const TEXTS = new Set(['string', 'key', 'note', 'familyname', 'stylename', 'stylemapfamilyname', 'stylemapstylename', 'labelname', 'description', '#comment', '#instruction', '#doctype', '#text']);
/** Elements that say nothing when they are empty. */
const HOLDERS = new Set(['advance', 'outline', 'lib', 'note', 'axes', 'instances']);
const IDENTIFIED = new Set(['point', 'contour', 'component', 'anchor']);
/** Keys at the top of a file that are Stemma's to set, and formatVersionMinor, which the UFO spec leaves out when it is 0. @type {Record<string, (key: string, value: Element) => boolean>} */
const NOT_CONTENT = {
  'metainfo.plist': (key, value) => key === 'creator' || (key === 'formatVersionMinor' && sameNumber(textIn(value), '0')),
  'stemma.json': (key) => key === 'formatVersion',
};

/** @param {Element} el */
const textIn = (el) => el.children.filter((c) => typeof c === 'string').join('');

/**
 * What a save that writes `after` in place of `before` loses, each as its place in the old file. An empty list when
 * nothing is. All of a file is one item when it cannot be read and when it is of a kind Stemma does not compare inside.
 * One that is no longer written is compared with nothing.
 * It throws when Stemma's own file cannot be read: then nothing is known, and the caller is to keep the old one.
 * @param {string} path from the project's root @param {Uint8Array | string} before the file on disk
 * @param {Uint8Array | string | null} after what Stemma writes for the font as read, or null when it writes no such file
 * @returns {LostItem[]}
 */
export function lostItems(path, before, after) {
  const old = toBytes(before), now = after === null ? null : toBytes(after);
  if (!old.length || (now && sameBytes(old, now))) return [];
  const all = [{ at: [] }];
  // A byte that is no UTF-8 reads as U+FFFD on both sides, so it would not be missed.
  const text = textOrNull(old);
  if (text === null) return all;
  // Files a save only adds lines to.
  if (/(\.jsonl|(^|\/)\.gitignore)$/.test(path)) return now && textOrNull(now)?.startsWith(text) ? [] : all;
  const read = /\.json$/.test(path) ? jsonElements : /\.(glif|plist|designspace)$/.test(path) ? (/** @type {string} */ t) => parseXML(t, { keepAll: true }) : null;
  if (!read) return all;
  let was;
  try { was = read(text); } catch { return all; } // no reader could take anything from it either
  const is = now ? read(new TextDecoder('utf-8', { fatal: true }).decode(now)) : undefined;
  dropNotContent(path, was, is);
  const walk = createWalk(was);
  const scheme = /(^|\/)settings\/treatments\.json$/.test(path) ? KEYS : '';
  if (walk.lose(was, is, null, null, scheme)) return [];
  /** @type {LostItem[]} */
  const out = [];
  walk.lose(was, is, [], out, scheme);
  return out;
}

/** @param {Uint8Array} bytes */
function textOrNull(bytes) {
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { return null; } // not UTF-8: the caller takes it whole
}

/** The dict or object at the top of a file. @param {Element} root @returns {Element | undefined} */
const topDict = (root) => (root.name === 'dict' ? root : elements(root).flatMap((el) => elements(el)).find((el) => el.name === 'dict'));

/**
 * Take what is Stemma's to set out of the comparison. An entry that holds more than its text, an attribute or a
 * comment, stays for that alone: the new file's gets the old text.
 * @param {string} path @param {Element} was changed in place, as is @param {Element | undefined} is
 */
function dropNotContent(path, was, is) {
  const not = NOT_CONTENT[basename(path)], dict = topDict(was), theirs = is && topDict(is);
  if (!not || !dict) return;
  const drop = new Set();
  for (const [key, value, name] of entriesOf(dict).entries) {
    if (!not(key, value)) continue;
    if (![name, value].some((el) => elements(el).length || Object.keys(el.attrs).length)) { drop.add(name).add(value); continue; }
    if (!theirs) continue;
    const now = entriesOf(theirs).entries.find(([k]) => k === key)?.[1] ?? { name: value.name, attrs: {}, children: [] };
    if (!theirs.children.includes(now)) theirs.children.push({ name: 'key', attrs: {}, children: [key] }, now);
    now.name = value.name;
    now.children = [textIn(value), ...elements(now)];
  }
  dict.children = dict.children.filter((el) => !drop.has(el));
}

// Names a font saved before project format 2 spells as code names (storedIds.js): the keys of the treatment
// defaults, and a string inside these two lib entries.
const KEYS = 'the keys';
/** @type {Record<string, string>} */
const SCHEMES = { [LIB.treatments]: 'treatment', [LIB.anatomy]: 'anatomy' };

/** Whether an element is a number, whichever way a plist has it. @param {Element} el */
const isNumber = (el) => el.name === 'integer' || el.name === 'real';

/** Rounding to the sixth decimal, as Stemma's writer does, moves a number by half of it at most; a whole one there is always more than this. */
const ROUNDED = 6e-7;
/** Two numbers as text, equal but for that rounding. Whole ones are compared digit by digit, since past 2^53 reading changes them. @param {string} a @param {string} b */
function sameNumber(a, b) {
  const [p, q] = [a.trim(), b.trim()];
  if (p === q) return true;
  if (!isNumberText(p) || !isNumberText(q)) return false;
  const whole = [p, q].map((t) => /^([+-]?\d+)(?:\.0*)?$/.exec(t)?.[1]);
  if (whole[0] && whole[1]) return BigInt(whole[0].replace('+', '')) === BigInt(whole[1].replace('+', ''));
  const [v, w] = [Number(p), Number(q)];
  return Number.isFinite(v) && Number.isFinite(w) && Math.abs(v - w) < ROUNDED;
}

/** @param {string} key @param {string} a @param {string} b */
function sameAttribute(key, a, b) {
  if (a === b) return true;
  if (key === 'hex') { const p = hexCodePoint(a); return p !== null && p === hexCodePoint(b); }
  if (!NUMBERS.has(key)) return false;
  const [p, q] = [a, b].map((t) => (key === 'values' ? t.trim().split(/\s+/) : [t]));
  return p.length === q.length && p.every((t, i) => sameNumber(t, q[i]));
}

/** @param {Element} el @param {Element} other @param {string} scheme */
function sameText(el, other, scheme) {
  const a = textIn(el), b = textIn(other);
  if (a === b) return true;
  if (isNumber(el)) return sameNumber(a, b);
  if (el.name === 'data') return a.replace(/\s+/g, '') === b.replace(/\s+/g, '');
  if (el.name === 'string') return scheme !== '' && storedId(scheme, a) === b;
  return !TEXTS.has(el.name) && a.trim() === b.trim();
}

/** A closed contour from its first on-curve point: the off-curve ones before it are the end of the same curve. @param {Element[]} points */
function fromFirstNode(points) {
  const at = points.findIndex((p) => isNodeType(p.attrs.type));
  return at > 0 ? [...points.slice(at), ...points.slice(0, at)] : points;
}

/** An element's children in order, those of each name apart, since only among themselves does order count; an array's values are one list. @param {Element} el @returns {Map<string, Element[]>} */
function listsIn(el) {
  const groups = new Map();
  for (const c of el.children) {
    if (typeof c !== 'object') continue;
    const name = el.name === 'array' && c.name[0] !== '#' ? 'values' : c.name;
    const group = groups.get(name);
    if (group) group.push(c); else groups.set(name, [c]);
  }
  if (el.name === 'contour' && groups.has('point')) groups.set('point', fromFirstNode(groups.get('point')));
  // Stemma writes the sources that are a layer after the masters, which says nothing: one is found by its layer. The order of the masters themselves counts.
  if (el.name === 'sources' && groups.has('source')) groups.set('source', groups.get('source').toSorted((/** @type {Element} */ a, /** @type {Element} */ b) => Number('layer' in a.attrs) - Number('layer' in b.attrs)));
  // Each dimension of a place is found by its axis.
  if (el.name === 'location' && groups.has('dimension')) groups.set('dimension', groups.get('dimension').toSorted((/** @type {Element} */ a, /** @type {Element} */ b) => (a.attrs.name < b.attrs.name ? -1 : Number(a.attrs.name > b.attrs.name))));
  return groups;
}

/**
 * Whether a glif is of format 1 and holds what only that number tells how to read: an anchor as that format has it, a
 * contour of one move point (the GLIF 2 spec, "Implied Anchors"; address at DEFAULTS), or a curve after more than two
 * off-curve points, which GLIF 2 does not allow (https://unifiedfontobject.org/versions/ufo2/glyphs/glif/; both read 22 December 2026).
 * @param {Element} glyph
 */
const needsFormat1 = (glyph) => sameNumber(glyph.attrs.format, '1') && elements(glyph, 'outline').flatMap((el) => elements(el, 'contour')).some((contour) => {
  const points = elements(contour, 'point');
  if (points.length === 1) return points[0].attrs.type === 'move';
  let off = 0;
  // Twice round, since the off-curve points before a closed contour's first curve can be at its end.
  return [...points, ...points].some(({ attrs: { type } }) => { const many = type === 'curve' && off > 2; off = isNodeType(type) ? 0 : off + 1; return many; });
});

/** Whether a format number is an older one than was there, or was none: 5.10 is newer than 5.9. @param {string} was @param {string} is */
function isOlder(was, is) {
  const [[a, b = 0], [c, d = 0]] = [was, is].map((t) => t.split('.').map(Number));
  return !(a < c || (a === c && b <= d));
}

/** A dict's entries, each as its key and value; what else is in it, such as a comment or a key with no value, is under rest. @param {Element} el */
function entriesOf(el) {
  const rest = elements(el).filter((c) => c.name[0] === '#'), kids = elements(el).filter((c) => c.name[0] !== '#');
  if (kids.length % 2) rest.push(kids.pop());
  /** @type {[string, Element, Element][]} */
  const entries = [];
  for (let i = 0; i < kids.length; i += 2) entries.push([textIn(kids[i]), kids[i + 1], kids[i]]);
  return { entries, rest };
}

/** A key without its text. @param {Element} [key] @returns {Element} */
const besideText = (key) => ({ name: 'key', attrs: key?.attrs ?? {}, children: key ? elements(key) : [] });

/** A walk over one old file. @param {Element} root the old file */
function createWalk(root) {
  /** Every key and string in the old file. @type {Set<string> | null} */
  let named = null;
  /** @param {string} identifier */
  const counts = (identifier) => {
    if (!named) {
      const found = named = new Set();
      const look = (/** @type {Element} */ el) => { if (el.name === 'key' || el.name === 'string') found.add(textIn(el)); else elements(el).forEach(look); };
      look(root);
    }
    return identifierCounts(identifier, named);
  };
  /** Where a glif's parts are, in the words of the readers. @type {Map<Element, string[]> | null} */
  let spots = null;
  const spotOf = (/** @type {Element} */ el) => (spots ??= glifSpots(root)).get(el);

  /**
   * The same thing must be in b for each in a. With out, it adds what is not; without, it stops at the first.
   * @param {Element} a @param {Element | undefined} b @param {string[] | null} at where a is, when there is an out
   * @param {LostItem[] | null} out @param {string} scheme whose names a string here may be, in their old spelling
   * @returns {boolean} whether nothing is lost
   */
  function lose(a, b, at, out, scheme) {
    if (b && a.name !== b.name && !(isNumber(a) && isNumber(b))) b = undefined; // another type of value: a number in a string
    if (!b && a.name === 'lib' && elements(a).every((c) => !c.children.length)) return true;
    let none = true;
    /** @param {string[]} where @param {string} [was] */
    const lost = (where, was) => { none = false; out?.push(was === undefined ? { at: [.../** @type {string[]} */ (at), ...where] } : { at: [.../** @type {string[]} */ (at), ...where], was }); };
    for (const k in a.attrs) {
      const was = a.attrs[k], is = b?.attrs[k] ?? DEFAULTS[a.name]?.[k];
      if (is !== undefined && sameAttribute(k, was, is)) continue;
      if (k === 'identifier' && IDENTIFIED.has(a.name) && !counts(was)) continue;
      if (k === 'version' && a.name === 'plist') continue;
      if (k === 'format' && (a.name === 'designspace' || a.name === 'glyph') && !(is !== undefined && isOlder(was, is)) && !(a.name === 'glyph' && needsFormat1(a))) continue;
      lost(out ? [k] : [], was);
      if (!out) return false;
    }
    const text = textIn(a), content = TEXTS.has(a.name) ? text : text.trim();
    if ((content || (TEXTS.has(a.name) && !HOLDERS.has(a.name)) || isNumber(a)) && !(b && sameText(a, b, scheme))) { lost([], text); if (!out) return false; }
    if (a.name === 'dict') none = loseEntries(a, b, at, out, scheme) && none;
    else if (a.children.length > 1 || typeof a.children[0] === 'object') {
      const theirs = b ? listsIn(b) : null;
      for (const [name, group] of listsIn(a)) {
        if (!loseList(group, theirs?.get(name) ?? [], (i) => [.../** @type {string[]} */ (at), ...stepTo(a, group, i)], (el) => spotOf(el), out, scheme)) none = false;
        if (!out && !none) return false;
      }
    }
    // Gone, with nothing in it to name.
    if (!b && none && !HOLDERS.has(a.name) && a.name !== 'plist' && a.name !== '#document') lost([], /^(true|false|null)$/.test(a.name) ? a.name : undefined);
    return none;
  }

  /** @param {Element} a @param {Element | undefined} b @param {string[] | null} at @param {LostItem[] | null} out @param {string} scheme */
  function loseEntries(a, b, at, out, scheme) {
    const spelled = (/** @type {string} */ key) => (scheme === KEYS ? String(storedId('treatment', key)) : key);
    const { entries, rest } = entriesOf(a), theirs = b && entriesOf(b);
    const values = new Map(theirs?.entries.map(([k, ...pair]) => [spelled(k), pair]));
    let none = true;
    // A key written twice: a reader takes the last one, so an earlier value is compared with that.
    for (const [key, value, name] of entries) {
      const [is, itsName] = values.get(spelled(key)) ?? [], here = out && [.../** @type {string[]} */ (at), key];
      // What a key holds beside its text, which has been compared: a comment, say.
      if (!lose(besideText(name), besideText(itsName), here && [...here, 'key'], out, '')) none = false;
      if (!lose(value, is, here, out, SCHEMES[key] ?? (scheme === KEYS ? '' : scheme))) none = false;
      if (!out && !none) return false;
    }
    return loseList(rest, theirs?.rest ?? [], (i) => [.../** @type {string[]} */ (at), rest[i].name.replace('#', ''), 'place', String(i + 1)], () => undefined, out, scheme) && none;
  }

  /**
   * One list in another, in order. What is alike in both is not lost, as many as can be in one order; between two of
   * those, the rest pair by their place.
   * @param {Element[]} olds @param {Element[]} news @param {(i: number) => string[]} where @param {(el: Element) => string[] | undefined} spot
   * @param {LostItem[] | null} out @param {string} scheme
   */
  function loseList(olds, news, where, spot, out, scheme) {
    const same = (/** @type {Element} */ a, /** @type {Element | undefined} */ b) => lose(a, b, null, null, scheme);
    let start = 0, end = 0;
    while (start < olds.length && start < news.length && same(olds[start], news[start])) start++;
    while (end < olds.length - start && end < news.length - start && same(olds[olds.length - 1 - end], news[news.length - 1 - end])) end++;
    const left = olds.length - end, right = news.length - end;
    let i = start;
    for (let j = start; i < left && j < right; j++) if (same(olds[i], news[j])) i++;
    if (i === left) return true;
    if (!out) return false;
    const alike = [...alikeInOrder(olds.slice(start, left), news.slice(start, right), same), [left - start, right - start]];
    let [p, q] = [0, 0];
    for (const [i2, j2] of alike) {
      for (; p < i2; p++, q++) lose(olds[start + p], q < j2 ? news[start + q] : undefined, spot(olds[start + p]) ?? where(start + p), out, scheme);
      [p, q] = [i2 + 1, j2 + 1];
    }
    return false;
  }
  return { lose };
}

/** Most entries gone from a list and new in it, together, for which the most that is alike is looked for. The time grows with its square. */
const MOST_CHANGES = 500;

/**
 * What is alike in two lists and in one order in both, as [place in olds, place in news]. It is as much as can be when
 * the new list is the old one with entries taken out, and for up to MOST_CHANGES changes of any kind. Past that, entries
 * are matched by how they are spelled.
 * @param {Element[]} olds @param {Element[]} news @param {(a: Element, b: Element) => boolean} same @returns {[number, number][]}
 */
function alikeInOrder(olds, news, same) {
  /** @type {[number, number][]} */
  const kept = [];
  for (let i = 0; i < olds.length && kept.length < news.length; i++) if (same(olds[i], news[kept.length])) kept.push([i, kept.length]);
  return kept.length === news.length ? kept : byChanges(olds, news, same) ?? bySpelling(olds, news, same);
}

/**
 * The fewest changes that make one list of the other (Myers, "An O(ND) Difference Algorithm and Its Variations", 1986).
 * far[k]: how far in olds a path of so many changes gets where it is k further there than in news. Null past MOST_CHANGES.
 * @param {Element[]} olds @param {Element[]} news @param {(a: Element, b: Element) => boolean} same @returns {[number, number][] | null}
 */
function byChanges(olds, news, same) {
  const n = olds.length, m = news.length, mid = MOST_CHANGES + 1, far = new Int32Array(2 * mid + 1);
  /** far as it was before each change, its middle at the number of the change. @type {Int32Array[]} */
  const steps = [];
  for (let d = 0; d <= MOST_CHANGES; d++) {
    steps.push(far.slice(mid - d, mid + d + 1));
    for (let k = -d; k <= d; k += 2) {
      let i = d === 0 ? 0 : k === -d || (k !== d && far[mid + k - 1] < far[mid + k + 1]) ? far[mid + k + 1] : far[mid + k - 1] + 1;
      while (i < n && i - k < m && same(olds[i], news[i - k])) i++;
      far[mid + k] = i;
      if (i >= n && i - k >= m) return pathOf(steps, n, m);
    }
  }
  return null;
}

/** The pairs on the way back from the end of both lists. @param {Int32Array[]} steps @param {number} n @param {number} m @returns {[number, number][]} */
function pathOf(steps, n, m) {
  /** @type {[number, number][]} */
  const pairs = [];
  let i = n, k = n - m;
  for (let d = steps.length - 1; d > 0; d--) {
    const at = (/** @type {number} */ q) => steps[d][d + q];
    const added = k === -d || (k !== d && at(k - 1) < at(k + 1));
    const from = added ? at(k + 1) : at(k - 1) + 1;
    while (i > from) { i--; pairs.push([i, i - k]); }
    if (added) k++; else { k--; i--; }
  }
  while (i > 0) { i--; pairs.push([i, i]); }
  return pairs.reverse();
}

/** The longest run in one order of entries spelled alike, each with the first such one in news that is still free. @param {Element[]} olds @param {Element[]} news @param {(a: Element, b: Element) => boolean} same @returns {[number, number][]} */
function bySpelling(olds, news, same) {
  // Without its place in the file and its layout.
  const spell = (/** @type {Element} */ el) => JSON.stringify([el.name, el.attrs, el.children], (key, value) => (key === 'start' || key === 'end' ? undefined : Array.isArray(value) ? value.filter((c) => typeof c !== 'string' || c.trim()) : value));
  /** @type {Map<string, number[]>} */
  const free = new Map();
  for (let j = news.length - 1; j >= 0; j--) { const text = spell(news[j]), at = free.get(text); if (at) at.push(j); else free.set(text, [j]); }
  /** @typedef {{ pair: [number, number], before: Run | undefined }} Run */
  /** runs[r]: of the runs of r + 1 pairs, the one that ends soonest in news. @type {Run[]} */
  const runs = [];
  olds.forEach((el, i) => {
    const j = free.get(spell(el))?.pop();
    if (j === undefined || !same(el, news[j])) return; // same: a key written twice is a loss though both spell it so
    let lo = 0, hi = runs.length;
    while (lo < hi) { const r = (lo + hi) >> 1; if (runs[r].pair[1] < j) lo = r + 1; else hi = r; }
    runs[lo] = { pair: [i, j], before: runs[lo - 1] };
  });
  /** @type {[number, number][]} */
  const pairs = [];
  for (let run = runs.at(-1); run; run = run.before) pairs.push(run.pair);
  return pairs.reverse();
}

/** The steps from an element to a child: none for one that only holds, since the readers do not name it. @param {Element} parent @param {Element[]} group @param {number} i @returns {string[]} */
function stepTo(parent, group, i) {
  const { name } = group[i];
  if (name[0] !== '#' && (parent.name === '#document' || (group.length === 1 && /^(dict|array|outline)$/.test(name) && parent.name !== 'array'))) return [];
  if (parent.name === 'array' && name[0] !== '#') {
    const id = idOf(group[i]);
    return id !== undefined && group.filter((g) => idOf(g) === id).length === 1 ? ['id', id] : ['place', String(i + 1)];
  }
  // Its place in the file: listsIn can put a group in another order.
  return [name.replace('#', ''), ...(group.length === 1 ? [] : ['place', String(elements(parent).filter((c) => c.name === name).indexOf(group[i]) + 1)])];
}
/** @param {Element} dict @returns {string | undefined} */
function idOf(dict) {
  const id = dict.name === 'dict' ? entriesOf(dict).entries.find(([k]) => k === 'id')?.[1] : undefined;
  return id?.name === 'string' ? textIn(id) : undefined;
}

/** Each code point, point, component and anchor of a glif as readGlif names it: by the id it keeps, otherwise by its place among its kind. @param {Element} root */
function glifSpots(root) {
  /** @type {Map<Element, string[]>} */
  const spots = new Map();
  const glyph = elements(root).find((el) => el.name === 'glyph');
  /** @type {Set<string>} */
  const used = new Set();
  /** @type {Record<string, number>} */
  const count = {};
  /** @param {Element} el @param {keyof typeof ID_RE} kind */
  const own = (el, kind) => { const id = el.attrs.identifier; if (!id || !ID_RE[kind].test(id) || used.has(id)) return null; used.add(id); return id; };
  /** @param {Element} el @param {string | null} id */
  const put = (el, id) => { const nth = count[el.name] = (count[el.name] ?? 0) + 1; spots.set(el, id ? [el.name, 'id', id] : [el.name, 'place', String(nth)]); };
  for (const el of glyph ? elements(glyph) : []) if (el.name === 'unicode') put(el, null);
  for (const el of glyph ? elements(glyph).filter((e) => e.name === 'outline').flatMap((el) => elements(el)) : []) {
    if (el.name === 'component') put(el, own(el, 'component'));
    if (el.name !== 'contour') continue;
    own(el, 'path');
    for (const p of elements(el)) if (p.name === 'point') put(p, own(p, isNodeType(p.attrs.type) ? 'node' : 'handle'));
  }
  for (const el of glyph ? elements(glyph) : []) if (el.name === 'anchor') put(el, own(el, 'anchor'));
  return spots;
}

/**
 * The items no place explains: a save has a place of its own for them (kind dropped). A place explains an item at the
 * same place with the same text, and whatever was inside the element or entry it names. A missing file explains its line in contents.plist.
 * @param {string} path @param {LostItem[]} items @param {ProblemPlace[]} places of the problems that changed something (altered)
 * @returns {LostItem[]}
 */
export function itemsNoPlaceExplains(path, items, places) {
  /** @type {{ at: string[], was?: string }[]} */
  const here = places.flatMap((p) => /** @type {{ at: string[], was?: string }[]} */ (p.file === path ? [p] : p.kind === 'missing' && join(dirname(p.file), 'contents.plist') === path ? [{ at: p.at, was: basename(p.file) }] : []));
  return items.filter((item) => !here.some((p) => p.at.length <= item.at.length && p.at.every((part, i) => part === item.at[i])
    && (p.at.length < item.at.length || p.was === undefined || (item.was !== undefined && (item.was === p.was || sameNumber(item.was, p.was))))));
}
