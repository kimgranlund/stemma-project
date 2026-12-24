// The numbers of a designspace that are none, such as 7OO, NaN or no text at all: found as the file is read, and said on
// opening with their places (docs/design/stemma-project-folder.md, 23 December 2026, #917).
//
//   an axis's minimum, default, maximum   the reach of the numbers that are left: its map, or its masters and its other
//                                         ends; for a default, the place of the default master
//   one of an axis's listed values        left out
//   the place of a master or a layer      the axis's default, as for a place the file does not give
//   a pair of an axis's map, an instance's place, a rule's limit   kept as written, so a save loses nothing of it; an instance
//                                         that follows a master has that one's place
//
// The default master is found from the file's own numbers, before any stands in (sourcesAtDefault): it holds the glyphs'
// ids and axes, so a stand-in must not take its place. Where those numbers do not tell, the master whose files hold the ids is
// it (#946), or in a file with no ids the one whose bad place stands in at the default. Where a save named it, it wins over the places, and a line says when they disagree.
// Each line ends with a step that works, also with other faults there (test/designspaceNumbers.test.js runs them all).
//
// Exports: wayTo, sourcesAtDefault, defaultByPlace, defaultByIds, soundAxis, soundPlace, instanceProblems, ruleProblems, namedDefault, sayMapFirst.

import { elements, firstElement, formatNumber, numberOfText, writableNumber } from '../formats/xml.js';
import { mapToDesign, mapToUser } from '../formats/designspace.js';
import { axisMap, withAxisMap, DESIGNSPACE_LIB_KEY } from '../core/designspace.js';

/** @typedef {import('./openingReport.js').OpeningProblem} OpeningProblem */
/** @typedef {{ raw: string | undefined, key: string, name: string, el: any }} Written a place's number on one axis: its text, the attribute that has it, the dimension's name and its element */

const IN_FILE = 'Set it in the file and open the font again', IN_PANE = 'Set it again in the Masters pane';

/**
 * The way to an element, as the reader of what a save loses names it (lostItems.js), so that a place explains its line there:
 * each element's name, with its number in the file where the one above has more of that name.
 * @param {any} from @param {any} el @returns {string[]}
 */
export function wayTo(from, el) {
  const step = elements(from).find((c) => c.start <= el.start && el.end <= c.end);
  if (!step) return [];
  const same = elements(from, step.name);
  return [step.name, ...(same.length > 1 ? ['place', String(same.indexOf(step) + 1)] : []), ...wayTo(step, el)];
}

/**
 * @param {string} file the designspace @param {string} what whose number it is @param {string | undefined} raw its text
 * @param {string[]} at @param {{ used?: number, by?: string, left?: string, altered?: boolean, mend?: string }} to the number that stands in and what it is, or what was done with it; and the step that mends it
 * @returns {OpeningProblem}
 */
function problemOf(file, what, raw, at, { used, by = '', left = 'it was left out', altered = true, mend = IN_FILE }) {
  // A value the file never had is no loss, so the save says nothing of it, and the line does.
  const was = raw === undefined ? 'has no value in the file' : `was ${raw.trim() === '' ? 'empty' : raw}, which is not a number a font can hold`;
  const now = used === undefined ? `, so ${left}` : raw === undefined ? `, so it is now ${used}${by}, and the next save writes that` : `, and is now ${used}${by}`;
  return {
    file, problem: `${what} ${was}${now}. ${mend}`,
    fix: altered ? 'The next save writes the file as the font is now.' : 'A save keeps it as the file has it until it is changed.', ...(altered && raw !== undefined ? { altered: true } : {}),
    places: [{ kind: 'unread', file, at, ...(raw === undefined ? {} : { was: raw }), ...(used === undefined ? {} : { used }) }],
  };
}

/** The numbers of a <source>'s or an <instance>'s location, a repeated name's too. @param {any} el @returns {Written[]} */
const writtenPlaces = (el) => elements(firstElement(el, 'location') ?? { children: [] }, 'dimension').map((/** @type {any} */ d) => {
  const key = d.attrs.xvalue != null || d.attrs.uservalue == null ? 'xvalue' : 'uservalue';
  return { raw: d.attrs[key], key, name: d.attrs.name, el: d };
});

/** Whether a dimension's name is an axis's: its name, or its tag. @param {string} name @param {{ name: string, tag: string }} axis */
const isOn = (name, axis) => name === axis.name || name === axis.tag;

/** An <axis>'s children as written. @param {string} text the file's @param {any} el */
const axisInner = (text, el) => (el.children.length ? text.slice(text.indexOf('>', el.start) + 1, text.lastIndexOf('</axis>', el.end)) : '');

/**
 * The sources at the default of every axis by the numbers as they are written: one that is none is at no place, and empty
 * text is 0. With a map a default that is none is at the last point, and without one no source is there.
 * @param {string} text the file's @param {any[]} axisEls @param {any[]} sourceEls the masters'
 * @param {boolean} [orNone] a place that is no number, or has no value, counts as the default, which stands in for it @returns {any[]}
 */
export function sourcesAtDefault(text, axisEls, sourceEls, orNone = false) {
  const axes = axisEls.map((el) => ({ name: el.attrs.name, tag: el.attrs.tag, at: mapToDesign({ inner: axisInner(text, el) }, Number(el.attrs.default)) }));
  return sourceEls.filter((s) => axes.every((a) => {
    const own = writtenPlaces(s).filter((w) => isOn(w.name, a)).pop();
    return (own ? Number(own.raw ?? 0) : a.at) === a.at || (orNone && !!own && Number.isNaN(writableNumber(own.raw)));
  }));
}

/**
 * The default master by the places alone: the first at the default, or else the first. isTold: whether the file's own numbers
 * tell it, which they do not when an axis's default is none or no master is there. standsIn: where every default is a number
 * and no master is there, the one master whose bad place stands in there.
 * @param {string} text the file's @param {any[]} axisEls @param {any[]} sourceEls the masters' @returns {{ el: any, isTold: boolean, standsIn?: any }}
 */
export function defaultByPlace(text, axisEls, sourceEls) {
  const [there] = sourcesAtDefault(text, axisEls, sourceEls), isSound = axisEls.every((a) => !Number.isNaN(writableNumber(a.attrs.default)));
  const near = there || !isSound ? [] : sourcesAtDefault(text, axisEls, sourceEls, true);
  return { el: there ?? sourceEls[0], isTold: !!there && isSound, standsIn: near.length === 1 ? near[0] : undefined };
}

/**
 * The line where the ids of the glyphs, and not the numbers, tell the default master.
 * @param {string} file @param {any} root @param {any} el its source @param {string} id @param {string} name @returns {OpeningProblem}
 */
export const defaultByIds = (file, root, el, id, name) => ({
  file, problem: `the numbers do not tell which master is the default, so it is ${name}, whose files hold the ids of the glyphs. To take another, make it the default in the Masters pane`,
  fix: 'A save keeps it the default, and writes its place as the default of the axes.', places: [{ kind: 'changed', file, at: wayTo(root, el), used: id }],
});

/** The last finite place a source gives on an axis, or none. @param {any} el @param {any} axis its element @returns {number[]} */
const placeOn = (el, axis) => writtenPlaces(el).filter((w) => isOn(w.name, axis.attrs)).slice(-1).map((w) => writableNumber(w.raw)).filter(Number.isFinite);

/** What was done with a number when the file has another for that axis after it. */
const LAST_USED = 'the last one the file has for that axis is used';

/** What a line calls a source. @param {Record<string, string>} attrs */
const nameOf = ({ layer, stylename, name, filename }) => (layer ? `the layer ${layer} of ${filename}` : stylename ?? name ?? filename);

/**
 * An axis's range, each limit a number, its children as written, and its default in design coordinates. A discrete axis
 * (designspace 5) lists its values instead of a minimum and maximum (fontTools designspaceLib DiscreteAxisDescriptor,
 * 4.62, read 13 December 2026): its range runs from the smallest value to the largest, and the values are kept so the axis is written back as it was.
 * @param {string} file @param {string} text the file's @param {any} root its root element @param {any} el an <axis> @param {string} id its
 * @param {any[]} sourceEls the masters' @param {any} home the default master's @param {OpeningProblem[]} problems added to
 * @returns {{ minimum: number, maximum: number, default: number, values?: number[], inner: string, designDefault: number }}
 */
export function soundAxis(file, text, root, el, id, sourceEls, home, problems) {
  const { attrs } = el, name = attrs.name ?? attrs.tag, at = wayTo(root, el), maps = elements(el, 'map');
  const pairs = maps.map((/** @type {any} */ m) => [writableNumber(m.attrs.input), writableNumber(m.attrs.output)]);
  // The pairs that are numbers, for what stands in; the axis keeps them all.
  const sound = { inner: pairs.filter((/** @type {number[]} */ p) => p.every(Number.isFinite)).map(([u, d]) => `<map input="${u}" output="${d}"/>`).join('') };
  for (const [i, m] of maps.entries()) for (const k of ['input', 'output']) {
    if (Number.isNaN(writableNumber(m.attrs[k]))) problems.push(problemOf(file, `the ${name} axis: the ${k} of pair ${i + 1} of its map`, m.attrs[k], [...wayTo(root, m), k], { left: 'no variable font can be exported', altered: false, mend: 'Set the map again in the Masters pane' }));
  }
  const listed = attrs.values != null && attrs.minimum == null && attrs.maximum == null, texts = listed ? attrs.values.trim().split(/\s+/) : [];
  const values = texts.map(writableNumber).filter((/** @type {number} */ v) => !Number.isNaN(v));
  const given = { minimum: listed ? Math.min(...values) : writableNumber(attrs.minimum), maximum: listed ? Math.max(...values) : writableNumber(attrs.maximum), default: writableNumber(attrs.default) };
  const [place] = placeOn(home, el), homeAt = place === undefined ? NaN : Number(formatNumber(mapToUser(sound, place)));
  // With a map, the masters' places are not in the axis's own coordinates.
  const reach = [...(maps.length ? pairs.map(([u]) => u) : sourceEls.flatMap((s) => placeOn(s, el))), ...Object.values(given)].filter(Number.isFinite);
  const end = (/** @type {'minimum' | 'default' | 'maximum'} */ key, /** @type {number} */ used, /** @type {{ by?: string, mend: string }} */ to) => {
    if (Number.isFinite(given[key])) return given[key];
    if (!listed || key === 'default') problems.push(problemOf(file, `the ${name} axis: its ${key}`, attrs[key], [...at, key], { used, ...to }));
    return used;
  };
  const inPane = { mend: IN_PANE };
  const minimum = end('minimum', reach.length ? Math.min(...reach) : 0, inPane), maximum = end('maximum', reach.length ? Math.max(...reach) : minimum, inPane);
  const range = { minimum, maximum, default: end('default', Number.isNaN(homeAt) ? minimum : homeAt, {
    ...(Number.isNaN(homeAt) ? {} : { by: `, the place of ${nameOf(home.attrs)}, the default master` }), mend: 'It follows the default master: to change it, make another master the default in the Masters pane',
  }), inner: axisInner(text, el) };
  const written = mapToDesign(range, range.default), designDefault = Number.isFinite(written) ? written : mapToDesign(sound, range.default);
  if (!listed) return { ...range, designDefault };
  const lost = texts.filter((/** @type {string} */ v) => Number.isNaN(writableNumber(v)));
  if (lost.length) problems.push(problemOf(file, `the ${name} axis: its list of values`, attrs.values, [...at, 'values'], { left: `${lost.join(' and ') || 'the empty text'} was left out` }));
  return { ...range, designDefault, values: values.length ? values : [range.default] };
}

/**
 * A source's location with a number on every axis it names, and the lines about those that were none.
 * @param {string} file @param {any} root @param {any} el a <source> @param {{ tag: string, name: string, designDefault: number }[]} axes
 * @returns {{ location: Record<string, number>, unread: OpeningProblem[] }}
 */
export function soundPlace(file, root, el, axes) {
  /** @type {Record<string, number>} */
  const location = {};
  const written = writtenPlaces(el);
  const unread = written.flatMap(({ raw, key, name, el: d }, i) => {
    const axis = axes.find((a) => isOn(name, a)), v = writableNumber(raw), again = written.slice(i + 1).some((w) => w.name === name);
    const used = Number.isNaN(v) ? axis?.designDefault : v;
    if (used !== undefined) location[axis?.tag ?? name] = used;
    if (!Number.isNaN(v)) return [];
    const to = again ? { left: LAST_USED, mend: IN_PANE } : { used, mend: IN_PANE };
    return [problemOf(file, `${nameOf(el.attrs)}: its place on ${name}`, raw, [...wayTo(root, d), key], to)];
  });
  return { location, unread };
}

/**
 * The lines about instances whose place is no number. One that follows a master has the master's place, which a save writes over its own.
 * @param {string} file @param {any} root @param {any[]} all the <instance> elements @param {any[]} records what was read of each
 * @param {{ tag: string, name: string, default: number }[]} axes @param {{ id: string, name: string }[]} masters @returns {OpeningProblem[]}
 */
export const instanceProblems = (file, root, all, records, axes, masters) => all.flatMap((el, i) => {
  const { id, styleName, linkedMaster, unsupported } = records[i], written = writtenPlaces(el);
  if (unsupported) return [];
  return written.flatMap(({ raw, key, name, el: d }, k) => {
    const axis = axes.find((a) => isOn(name, a));
    if (raw === undefined || !axis || !Number.isNaN(writableNumber(raw))) return [];
    const again = written.slice(k + 1).some((w) => w.raw !== undefined && isOn(w.name, axis));
    const to = linkedMaster ? { left: `it has the place of ${masters.find((m) => m.id === linkedMaster)?.name}, the master it follows`, mend: 'To place it apart, unlink it in the Masters pane' }
      : { left: again ? LAST_USED : 'the instance has no place', altered: false, mend: `Set it on the command line, for example: edit setInstance instance=${id} location.${axis.tag}=${formatNumber(axis.default)} -- Place the instance` };
    return [problemOf(file, `the instance ${styleName}: its place on ${name}`, raw, [...wayTo(root, d), key], to)];
  });
});

/** The lines about the limits of the rules' conditions that are no numbers; an infinite one is open on that side. @param {string} file @param {any} root the designspace @returns {OpeningProblem[]} */
export function ruleProblems(file, root) {
  const all = elements(firstElement(root, 'rules') ?? { children: [] }, 'rule');
  return all.flatMap((rule) => [...elements(rule, 'conditionset').flatMap((set) => elements(set, 'condition')), ...elements(rule, 'condition')]
    .flatMap((c) => ['minimum', 'maximum'].filter((k) => c.attrs[k] != null && Number.isNaN(numberOfText(c.attrs[k])))
      .map((k) => problemOf(file, `the rule ${rule.attrs.name ?? all.indexOf(rule) + 1}: the ${k} of its condition on ${c.attrs.name}`, c.attrs[k], [...wayTo(root, c), k], { left: 'no variable font can be exported', altered: false }))));
}

/** How far off the default the default master's place can be written by rounding alone, behind a map, in design units. */
const ROUNDED = 0.001;

/** An axis's map without the pairs that are no numbers. @param {any} axis */
const soundMap = (axis) => ({ inner: withAxisMap('', axisMap(axis).filter((p) => p.every(Number.isFinite))) });

/**
 * The default master a save named in the designspace's lib (writeDesignspace) wins over the places. The line about one that
 * names nobody, or a master the places do not have at the default of every axis, as after another program moved the
 * default; null for none. The defaults of the axes then follow the master that is kept, as they do when it is moved.
 * @param {string} file @param {any} root @param {any[]} axisEls @param {any[]} axes what was read of each
 * @param {string | undefined} named the id in the file @param {any} font @param {string | null} placed the id of the first master at the default
 * @returns {OpeningProblem | null}
 */
export function namedDefault(file, root, axisEls, axes, named, font, placed) {
  if (named === undefined) return null;
  const masterOf = (/** @type {string | null} */ id) => font.masters.find((/** @type {any} */ m) => m.id === id);
  const kept = masterOf(font.defaultMaster), other = placed && masterOf(placed).name;
  /** @type {import('../core/problemIds.js').ProblemPlace} */
  const key = { kind: 'unread', file, at: ['lib', DESIGNSPACE_LIB_KEY, 'defaultMaster'], was: String(named), used: kept.id };
  if (kept.id !== named) {
    return {
      file, problem: `the default master is named ${named}, and no master has that id, so ${kept.name} is the default master. To take another, make it the default in the Masters pane`, fix: 'The next save leaves the name out.', altered: true, places: [key],
    };
  }
  /** @type {import('../core/problemIds.js').ProblemPlace[]} */
  const places = [];
  for (const [i, a] of axes.entries()) {
    const was = axisEls[i].attrs.default, at = kept.location[a.tag];
    if (Math.abs(at - a.designDefault) <= ROUNDED) continue;
    a.default = Number(formatNumber(mapToUser(soundMap(a), at)));
    Object.assign(a, { minimum: Math.min(a.minimum, a.default), maximum: Math.max(a.maximum, a.default) });
    places.push({ kind: 'unread', file, at: [...wayTo(root, axisEls[i]), 'default'], was, used: a.default });
  }
  return places.length ? {
    file, problem: `${kept.name} is kept as the default master, since the file's lib names it, though ${other ? `${other} is` : 'it is not'} at the default of the axes. To take ${other ?? 'another'}, make it the default in the Masters pane`,
    fix: `The next save writes the place of ${kept.name} as the default.`, altered: true,
    places: [...places, key], // a save names it no more where its place then tells
  } : null;
}

/**
 * A step that moves the default needs a map to say where that is: the lines with one say to set a bad map first.
 * @param {OpeningProblem[]} problems of the axes and the masters @param {any[]} axes @param {string} defaultMaster
 */
export function sayMapFirst(problems, axes, defaultMaster) {
  if (axes.every((a) => axisMap(a).flat().every(Number.isFinite))) return;
  for (const p of problems) {
    const place = p.places?.[0], [top] = place?.at ?? [], last = place?.at.at(-1);
    if ((top === 'axes' && last === 'default') || (top === 'lib' && last === 'defaultMaster') || (top === 'sources' && (place?.master === defaultMaster || (place?.kind === 'changed' && place.used === defaultMaster)))) p.problem += ', after the map is set again there';
  }
}
