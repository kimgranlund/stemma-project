// The numbers of a designspace that are none, such as 7OO, NaN or no text at all: found as the file is read, and said on
// opening with their places (docs/design/stemma-project-folder.md, 23 December 2026, #917).
//
//   an axis's minimum, default, maximum   the reach of the numbers that are left: its map, or its masters and its other
//                                         ends; for a default, the place of the default master
//   one of an axis's listed values        left out
//   the place of a master or a layer      the axis's default, as for a place the file does not give
//   a pair of an axis's map, an instance's place, a rule's limit   kept as written, so a save loses nothing of it
//
// The default master is found from the file's own numbers, before any stands in (sourcesAtDefault): it holds the glyphs'
// ids and axes, so a stand-in must not take its place.
//
// Exports: sourcesAtDefault, soundAxis, soundPlace, instanceProblems, ruleProblems, sayMends.

import { elements, firstElement, formatNumber, numberOfText, writableNumber } from '../formats/xml.js';
import { mapToDesign, mapToUser } from '../formats/designspace.js';

/** @typedef {import('./openingReport.js').OpeningProblem} OpeningProblem */
/** @typedef {OpeningProblem & { about?: string, mend?: string }} Line a line whose last sentence sayMends adds; about is the id of the axis, master or instance */
/** @typedef {{ raw: string | undefined, key: string, name: string, el: any }} Written a place's number on one axis: its text, the attribute that has it, the dimension's name and its element */

const IN_FILE = 'Set it in the file and open the font again';

/**
 * The way to an element, as the reader of what a save loses names it (lostItems.js), so that a place explains its line there:
 * each element's name, with its number in the file where the one above has more of that name.
 * @param {any} from @param {any} el @returns {string[]}
 */
function wayTo(from, el) {
  const step = elements(from).find((c) => c.start <= el.start && el.end <= c.end);
  if (!step) return [];
  const same = elements(from, step.name);
  return [step.name, ...(same.length > 1 ? ['place', String(same.indexOf(step) + 1)] : []), ...wayTo(step, el)];
}

/**
 * @param {string} file the designspace @param {string} what whose number it is @param {string | undefined} raw its text
 * @param {string[]} at @param {{ used?: number, by?: string, left?: string, altered?: boolean, about?: string, mend?: string }} to the number that stands in and what it is, or what was done with it; and how to mend it
 * @returns {Line}
 */
function problemOf(file, what, raw, at, { used, by = '', left = 'it was left out', altered = true, about, mend = IN_FILE }) {
  const was = raw === undefined ? 'was missing' : `was ${raw.trim() === '' ? 'empty' : raw}, which is not a number a font can hold`;
  return {
    file, problem: `${what} ${was}${used === undefined ? `, so ${left}` : `${raw === undefined ? '' : ','} and is now ${used}${by}`}.`,
    fix: altered ? 'The next save writes the file as the font is now.' : 'A save keeps it as the file has it until it is changed.', ...(altered && raw !== undefined ? { altered: true } : {}),
    places: [{ kind: 'unread', file, at, ...(raw === undefined ? {} : { was: raw }), ...(used === undefined ? {} : { used }) }],
    about, mend,
  };
}

/**
 * Say at the end of each line how to mend it, once the font is read. A step on one of several faults is refused while
 * another is there, so then it is mended in the file.
 * @param {Line[]} problems @param {() => import('../core/designspace.js').DesignspaceFault[]} faultsOf the font's
 */
export function sayMends(problems, faultsOf) {
  const lines = problems.filter((p) => p.mend), faults = lines.length ? faultsOf() : [];
  for (const line of lines) {
    const { about } = line, others = faults.filter((f) => f.id !== about && f.axis?.id !== about && !f.pair?.some((m) => m.id === about));
    line.problem += ` ${others.length ? IN_FILE : line.mend}`;
    delete line.about;
    delete line.mend;
  }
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
 * @param {string} text the file's @param {any[]} axisEls @param {any[]} sourceEls the masters' @returns {any[]}
 */
export function sourcesAtDefault(text, axisEls, sourceEls) {
  const axes = axisEls.map((el) => ({ name: el.attrs.name, tag: el.attrs.tag, at: mapToDesign({ inner: axisInner(text, el) }, Number(el.attrs.default)) }));
  return sourceEls.filter((s) => axes.every((a) => {
    const own = writtenPlaces(s).filter((w) => isOn(w.name, a)).pop();
    return (own ? Number(own.raw ?? 0) : a.at) === a.at;
  }));
}

/** The last finite place a source gives on an axis, or none. @param {any} el @param {any} axis its element @returns {number[]} */
const placeOn = (el, axis) => writtenPlaces(el).filter((w) => isOn(w.name, axis.attrs)).slice(-1).map((w) => writableNumber(w.raw)).filter(Number.isFinite);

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
    if (Number.isNaN(writableNumber(m.attrs[k]))) problems.push(problemOf(file, `the ${name} axis: the ${k} of pair ${i + 1} of its map`, m.attrs[k], [...wayTo(root, m), k], { left: 'no variable font can be exported', altered: false, about: id, mend: 'Set the map again in the Masters pane' }));
  }
  const listed = attrs.values != null && attrs.minimum == null && attrs.maximum == null, texts = listed ? attrs.values.trim().split(/\s+/) : [];
  const values = texts.map(writableNumber).filter((/** @type {number} */ v) => !Number.isNaN(v));
  const given = { minimum: listed ? Math.min(...values) : writableNumber(attrs.minimum), maximum: listed ? Math.max(...values) : writableNumber(attrs.maximum), default: writableNumber(attrs.default) };
  const [place] = placeOn(home, el), homeAt = place === undefined ? NaN : Number(formatNumber(mapToUser(sound, place)));
  // With a map, the masters' places are not in the axis's own coordinates.
  const reach = [...(maps.length ? pairs.map(([u]) => u) : sourceEls.flatMap((s) => placeOn(s, el))), ...Object.values(given)].filter(Number.isFinite);
  const end = (/** @type {'minimum' | 'default' | 'maximum'} */ key, /** @type {number} */ used, /** @type {{ by?: string, mend: string }} */ to) => {
    if (Number.isFinite(given[key])) return given[key];
    if (!listed || key === 'default') problems.push(problemOf(file, `the ${name} axis: its ${key}`, attrs[key], [...at, key], { used, about: id, ...to }));
    return used;
  };
  const inPane = { mend: 'Set it again in the Masters pane' };
  const minimum = end('minimum', reach.length ? Math.min(...reach) : 0, inPane), maximum = end('maximum', reach.length ? Math.max(...reach) : minimum, inPane);
  const range = { minimum, maximum, default: end('default', Number.isNaN(homeAt) ? minimum : homeAt, {
    ...(Number.isNaN(homeAt) ? {} : { by: `, the place of ${nameOf(home.attrs)}, the default master` }), mend: 'It follows the default master, which the Masters pane sets',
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
 * @returns {{ location: Record<string, number>, unread: Line[] }}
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
    const to = again ? { left: 'the last one the file has for that axis is used' } : { used, mend: 'Set it again in the Masters pane' };
    return [problemOf(file, `${nameOf(el.attrs)}: its place on ${name}`, raw, [...wayTo(root, d), key], to)];
  });
  return { location, unread };
}

/** The lines about instances whose place is no number; one that follows a master has the master's place. @param {string} file @param {any} root @param {any[]} all the <instance> elements @param {any[]} records what was read of each @returns {Line[]} */
export const instanceProblems = (file, root, all, records) => all.flatMap((el, i) => (records[i].linkedMaster || records[i].unsupported ? [] : writtenPlaces(el)
  .filter(({ raw }) => raw !== undefined && Number.isNaN(writableNumber(raw)))
  .map(({ raw, key, name, el: d }) => problemOf(file, `the instance ${records[i].styleName}: its place on ${name}`, raw, [...wayTo(root, d), key], { left: 'the instance has no place', altered: false, about: records[i].id, mend: `${IN_FILE}, or set it with edit setInstance` }))));

/** The lines about the limits of the rules' conditions that are no numbers; an infinite one is open on that side. @param {string} file @param {any} root the designspace @returns {Line[]} */
export function ruleProblems(file, root) {
  const all = elements(firstElement(root, 'rules') ?? { children: [] }, 'rule');
  return all.flatMap((rule) => [...elements(rule, 'conditionset').flatMap((set) => elements(set, 'condition')), ...elements(rule, 'condition')]
    .flatMap((c) => ['minimum', 'maximum'].filter((k) => c.attrs[k] != null && Number.isNaN(numberOfText(c.attrs[k])))
      .map((k) => problemOf(file, `the rule ${rule.attrs.name ?? all.indexOf(rule) + 1}: the ${k} of its condition on ${c.attrs.name}`, c.attrs[k], [...wayTo(root, c), k], { left: 'no variable font can be exported', altered: false }))));
}
