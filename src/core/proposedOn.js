// The font a proposal was made on, as saved data and put together again (#975, docs/design/stemma-project-folder.md).
// A saved proposal is opened again on this font and not on the one there is by then, so an accept can tell what the
// designer changed while it waited. Only what the proposal shows or leans on is kept; the rest is the font's as it is now.
//
//   proposedOn(p)        the data: { glyphs, args, names, absent, kerning | masters + fields, viewDefault }
//   checkProposedOn(on)  throws an error that names what is wrong with it
//   fontProposedOn(on, font, asOpened)  the font to run the proposal's steps on

import { glyphNamed } from './model.js';
import { atCounters } from './compose.js';
import { glyphAsSaved, glyphFromSaved } from './idEpoch.js';
import { PROJECT_FIELDS, applyFields, fieldHash } from './projectFields.js';

/** @import { Font, Glyph } from './types.js' */
/**
 * glyphs: those it shows, by id; args: the id of each other name its steps give; names: and of what else it leans on; absent: names
 * no glyph had that it gives one. kerning: the masters' kerning and groups where it changes only those; else masters and fields, whole.
 * @typedef {{ glyphs: Record<string, any>, args: Record<string, string>, names: Record<string, string>, absent: string[], kerning?: any[], masters?: any[], fields?: Record<string, any>, viewDefault: boolean }} ProposedOn
 */

const isObject = (/** @type {any} */ v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/** Every word in a value's text: a component's base, a treatment's source and the glyphs of a spacing link are among them. @param {any} v @param {Set<string>} into */
function wordsIn(v, into) {
  if (typeof v === 'string') for (const w of v.split(/[\s=+*/|(),@]+/)) into.add(w);
  else if (v !== null && typeof v === 'object') for (const x of Object.values(v)) wordsIn(x, into);
  return into;
}

/** A glyph as plain data, with the marks of renamed ids where its files have them (#1034). @param {any} g @returns {any} */
const asKept = (g) => JSON.parse(JSON.stringify(glyphAsSaved(g)));
const same = (/** @type {any} */ a, /** @type {any} */ b) => a === b || fieldHash(a) === fieldHash(b);

/** What a held edit was made on. @param {any} p the proposal, with the font it was made on in madeOn @returns {ProposedOn} */
export function proposedOn(p) {
  /** @type {Font} */
  const font = p.madeOn, shown = Object.entries(p.before);
  // Each layer with the counter the run started it from (#1034), so the steps run on it again give the ids they gave.
  const glyphs = Object.fromEntries(shown.filter(([, g]) => g?.id).map(([name, g]) => [g.id, { ...asKept(p.starts?.[g.id] ? atCounters(g, p.starts[g.id]) : g), name }]));
  /** @type {Record<string, string>} */
  const names = {};
  for (const name of wordsIn(Object.values(glyphs), new Set())) {
    const id = glyphNamed(font, name)?.id;
    if (id && !glyphs[id] && !p.argGlyphIds?.[name]) names[name] = id;
  }
  const on = { glyphs, args: p.argGlyphIds ?? {}, names, absent: shown.filter(([, g]) => !g).map(([name]) => name), viewDefault: !!p.viewDefault };
  const setsAll = p.steps.some((/** @type {any} */ st) => st.op === 'restoreProject');
  if (!p.masters && !p.meta && !p.fields?.length) return on;
  const rest = (/** @type {any[]} */ masters) => masters.map(({ kerning, groups, ...m }) => m);
  if (!setsAll && !p.meta && !p.fields?.length && same(rest(p.masters.before), rest(p.masters.after))) {
    return { ...on, kerning: font.masters.map((/** @type {any} */ { id, kerning, groups }) => ({ id, ...(kerning ? { kerning } : {}), ...(groups ? { groups } : {}) })) };
  }
  return { ...on, masters: font.masters, fields: Object.fromEntries(Object.entries(PROJECT_FIELDS).map(([k, { get }]) => [k, get(font) ?? null])) };
}

/** @param {any} on */
export function checkProposedOn(on) {
  const bad = (/** @type {string} */ what) => { throw new Error(`its record of the font it was made on cannot be used: ${what}`); };
  if (!isObject(on)) bad('it is not an object');
  for (const k of ['glyphs', 'args', 'names']) if (!isObject(on[k])) bad(`${k} is not an object`);
  if (!Array.isArray(on.absent) || on.absent.some((/** @type {any} */ n) => typeof n !== 'string')) bad('absent is not a list of names');
  const names = new Set();
  for (const [id, g] of Object.entries(on.glyphs)) {
    if (!isObject(g) || typeof g.name !== 'string' || !g.name) bad(`the glyph ${id} has no name`);
    if (g.id !== id) bad(`the glyph ${g.name} has another id than the one it is under`);
    if (names.has(g.name)) bad(`two glyphs are called ${g.name}`);
    names.add(g.name);
    if (!isObject(g.layers) || !Object.keys(g.layers).length) bad(`the glyph ${g.name} has no layers`);
    if (g.smartLayers !== undefined && (!isObject(g.smartLayers) || !Object.values(g.smartLayers).every(Array.isArray))) bad(`the smart layers of ${g.name} cannot be read`);
    for (const l of [...Object.values(g.layers), ...Object.values(g.intermediates ?? {}), ...Object.values(g.smartLayers ?? {}).flat()]) {
      if (!isObject(l) || !Array.isArray(l.paths) || l.paths.some((/** @type {any} */ q) => !isObject(q) || !Object.values(q).some(Array.isArray))) bad(`a layer of ${g.name} has no paths that can be read`);
    }
  }
  for (const k of ['args', 'names']) for (const [name, id] of Object.entries(on[k])) if (typeof id !== 'string') bad(`${name} has no id in ${k}`);
  // One glyph has one id and one name, else a step would land on another glyph than the one it names.
  const nameOf = new Map(), idOf = new Map();
  for (const [name, id] of [...Object.entries(on.glyphs).map(([gid, g]) => [g.name, gid]), ...Object.entries(on.args), ...Object.entries(on.names)]) {
    if ((nameOf.get(id) ?? name) !== name) bad(`${nameOf.get(id)} and ${name} have one id`);
    if ((idOf.get(name) ?? id) !== id) bad(`${name} has two ids`);
    nameOf.set(id, name); idOf.set(name, id);
  }
  for (const k of ['kerning', 'masters']) {
    if (on[k] === undefined) continue;
    if (!Array.isArray(on[k]) || !on[k].length || on[k].some((/** @type {any} */ m) => !isObject(m) || typeof m.id !== 'string')) bad(`${k} is not a list of masters with ids`);
    for (const m of on[k]) if (['kerning', 'groups'].some((x) => m[x] !== undefined && (!isObject(m[x]) || Object.values(m[x]).some((v) => (x === 'groups' ? !Array.isArray(v) : !isObject(v)))))) bad(`the kerning of the master ${m.id} cannot be read`);
  }
  if ((on.masters === undefined) !== (on.fields === undefined)) bad('it has only one of masters and fields');
  if (on.masters?.some((/** @type {any} */ m) => typeof m.name !== 'string' || !isObject(m.metrics))) bad('a master has no name or no metrics');
  if (on.fields !== undefined) {
    if (!isObject(on.fields)) bad('fields is not an object');
    const odd = Object.keys(on.fields).find((k) => !Object.hasOwn(PROJECT_FIELDS, k));
    if (odd) bad(`${odd} is no project field`);
  }
}

/**
 * The font a proposal was made on: the one there is now, with what the record holds put back. What has not changed keeps the
 * font's own object, so an accept sees no change there; where nothing has, it is the font itself.
 * @param {ProposedOn} on @param {any} font the font now
 * @param {(then: any) => any} asOpened a font of the record's masters and fields as a save and an open give it back
 * @param {string[]} [changed] the project fields the proposal changes @returns {any}
 */
export function fontProposedOn(on, font, asOpened, changed = []) {
  const byId = new Map([...Object.entries(on.names), ...Object.entries(on.args)].map(([name, id]) => [id, name]));
  const taken = new Set([...byId.values(), ...Object.values(on.glyphs).map((g) => g.name), ...on.absent]);
  let differs = false;
  /** @type {[string, any][]} */
  const glyphs = [];
  const left = new Set([...byId.keys(), ...Object.keys(on.glyphs)]);
  for (const [name, g] of /** @type {[string, any][]} */ (Object.entries(font.glyphs))) {
    const was = g.id && Object.hasOwn(on.glyphs, g.id) ? on.glyphs[g.id] : undefined, then = was?.name ?? byId.get(g.id);
    if (then === undefined && taken.has(name)) { differs = true; continue; } // made since, under a name of then
    left.delete(g.id);
    const kept = then === undefined || (then === name && (!was || same(asKept({ ...g, name }), was)));
    if (!kept) differs = true;
    glyphs.push(kept ? [name, g] : [then ?? name, was ? glyphFromSaved(was) : { ...g, name: then }]);
  }
  const masterIds = (on.masters ?? font.masters).map((/** @type {any} */ m) => m.id);
  for (const id of left) {
    differs = true;
    const name = on.glyphs[id]?.name ?? Object.keys(on.args).find((n) => on.args[n] === id);
    // One its steps name and it does not show is gone: an empty one stands in, so the steps run and an accept finds it gone.
    if (name) glyphs.push([name, on.glyphs[id] ? glyphFromSaved(on.glyphs[id]) : { name, id, unicodes: [], layers: Object.fromEntries(masterIds.map((/** @type {string} */ m) => [m, { masterId: m, width: 0, paths: [], components: [], anchors: [] }])) }]);
  }
  const own = (/** @type {any} */ was, /** @type {any} */ now) => (same(was, now) ? now : was);
  const list = (/** @type {any[]} */ masters) => (masters.length === font.masters.length && masters.every((m, i) => m === font.masters[i]) ? font.masters : masters);
  const masters = on.masters ? list(on.masters.map((m) => own(m, font.masters.find((/** @type {any} */ x) => x.id === m.id))))
    : on.kerning ? list(font.masters.map((/** @type {any} */ m) => {
      const was = on.kerning?.find((x) => x.id === m.id);
      if (!was || (same(was.kerning, m.kerning) && same(was.groups, m.groups))) return m;
      const { kerning, groups, ...rest } = m;
      return { ...rest, ...(was.kerning ? { kerning: was.kerning } : {}), ...(was.groups ? { groups: was.groups } : {}) };
    })) : font.masters;
  const then = Object.fromEntries(Object.entries(on.fields ?? {}).map(([k, v]) => [k, v ?? undefined]));
  /** @type {any} */
  let opened;
  const fields = Object.fromEntries(Object.entries(then).flatMap(([k, was]) => {
    const now = PROJECT_FIELDS[k].get(font);
    if (same(was, now)) return [];
    // A save writes these two in its own form, which is no change of the designer's.
    if ((k === 'designspace' || k === 'defaultMaster') && changed.some((x) => x.split('/')[0] === k)) {
      opened ??= asOpened(applyFields({ ...font, glyphs: {}, masters: on.masters }, then));
      if (same(PROJECT_FIELDS[k].get(opened), now)) return [];
    }
    return [[k, was]];
  }));
  if (!differs && masters === font.masters && !Object.keys(fields).length) return font;
  // A revision of its own, so an accept runs a font operation again.
  return applyFields({ ...font, glyphs: Object.fromEntries(glyphs), masters, rev: -1 }, fields);
}
