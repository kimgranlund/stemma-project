// glyph namespace: createGlyph, createGlyphs, deleteGlyph, renameGlyph, renameGlyphs, restoreGlyphs, setUnicodes, setSkeleton, setDrawnOutline.
//
// These are font operations (scope 'font'): they run on a copy of the font
// whose glyphs map is new, and they always cover every master. A glyph object
// is replaced, never changed in place, so undo keeps the old one.

import { makeLayer, everyLayer, componentUsers, mapLayers, unitsPerEmOf, glyphNamed } from '../core/model.js';
import { glyphNameFor, codePointForName, parseCodePoint, guessCategory, glyphNameProblem, planGlyphSet } from '../core/unicode.js';
import { mustGlyph, xmlText, xmlAttr } from './util.js';
import { applyFields } from '../core/projectFields.js';
import { firstNames, intermediatesChanged } from '../core/intermediateList.js';
import { NOTE_CONTROL, TAG_CONTROL } from '../core/glyphProperties.js';
import { renameInKerning, deleteFromKerning } from '../core/kerning.js';
import { skeletonShapeProblem, heldValuesProblem, drawnSystemProblem, drawnOutlines } from '../core/skeleton.js';
/** @import { Registry } from '../core/registry.js' */

/** Apply a change to every master's kerning groups and pairs, replacing only the masters it changes. */
function updateKerning(font, fn) {
  font.masters = font.masters.map((m) => {
    const { groups, kerning } = fn(m);
    return groups === m.groups && kerning === m.kerning ? m : { ...m, groups, kerning };
  });
}

/** The types a node can have (src/core/types.js). */
const NODE_TYPES = ['corner', 'smooth', 'tangent', 'g2'];

const unicodeList = {
  type: 'array',
  items: { type: ['integer', 'string'] },
  description: 'Code points, as numbers (75) or hex strings ("004B", "U+004B")',
};
// format: 'glyph-name' marks an argument that names a glyph, so a proposal made before a rename follows it (I2).
const glyphName = { type: 'string', format: 'glyph-name', description: 'A glyph name, such as K, zero or Aacute' };

export function parseUnicodes(list, ctx) {
  return list.map((v) => {
    const cp = parseCodePoint(v);
    if (cp === null) return ctx.fail(`${JSON.stringify(v)} is not a code point; use a number (75) or hex ("004B", "U+004B")`);
    return cp;
  });
}

/** Warn when another glyph already carries one of these code points. */
export function warnTaken(font, name, unicodes, ctx) {
  for (const cp of unicodes) {
    const other = Object.values(font.glyphs).find((g) => g.name !== name && g.unicodes?.includes(cp));
    if (other) ctx.warn('unicodeTaken', `U+${cp.toString(16).toUpperCase().padStart(4, '0')} is also on ${other.name}`, []);
  }
}

/**
 * Rename one glyph that exists to a free name: its layers, the components that place it on any layer, and kerning follow.
 * Returns the glyphs whose components were updated.
 * @param {any} font
 * @param {any} g
 * @param {string} name
 * @param {string} to
 */
function renameOne(font, g, name, to) {
  font.glyphs = renameKey(font.glyphs, name, to, { ...mapLayers(g, (l) => ({ ...l, glyph: to })), name: to });
  /** @type {string[]} */
  const updated = [];
  for (const user of componentUsers(font, name)) {
    font.glyphs[user] = mapLayers(font.glyphs[user], (l) => (l.components?.some((c) => c.base === name)
      ? { ...l, components: l.components.map((c) => (c.base === name ? { ...c, base: to } : c)) } : l));
    updated.push(user);
  }
  updateKerning(font, (/** @type {any} */ m) => renameInKerning(m, name, to));
  return updated;
}

/**
 * Carry renames into the places outside the glyphs that list glyph names: the skip-export list, in the masters'
 * UFO libs and the designspace's <lib>, the designspace's <rules>, and the swaps of derived styles.
 * Feature code is not in the model, so it is not changed. The lists are read by skipExportGlyphs
 * (src/export/sources.js) and readRules (src/formats/designspace.js), which ops may not import.
 * @param {any} font @param {Map<string, string>} moves old name to new
 */
function carryNames(font, moves) {
  const SKIP = 'public.skipExportGlyphs';
  const now = (/** @type {string} */ n) => moves.get(n) ?? n;
  const listed = (/** @type {any} */ m) => Array.isArray(m.ufo?.lib?.[SKIP]) && m.ufo.lib[SKIP].some((/** @type {string} */ n) => moves.has(n));
  if (font.masters.some(listed)) {
    font.masters = font.masters.map((/** @type {any} */ m) => (listed(m) ? { ...m, ufo: { ...m.ufo, lib: { ...m.ufo.lib, [SKIP]: m.ufo.lib[SKIP].map(now) } } } : m));
  }
  const inXML = (/** @type {string} */ _, /** @type {string} */ open, /** @type {string} */ raw) => { const to = moves.get(xmlText(raw)); return open + (to === undefined ? raw : xmlAttr(to)); };
  const extra = (font.designspace?.extra ?? []).map((/** @type {string} */ x) => {
    if (/^\s*<lib[\s>]/.test(x)) return x.replace(/<key>public\.skipExportGlyphs<\/key>\s*(?:<!--[\s\S]*?-->\s*)*<array>[\s\S]*?<\/array>/, (list) => list.replace(/(<string>)([^<]*)/g, inXML));
    if (/^\s*<rules[\s>]/.test(x)) return x.replace(/<sub\b[^>]*>/g, (tag) => tag.replace(/(\s(?:name|with)\s*=\s*")([^"]*)/g, inXML).replace(/(\s(?:name|with)\s*=\s*')([^']*)/g, inXML));
    return x;
  });
  if (extra.some((/** @type {string} */ x, /** @type {number} */ i) => x !== font.designspace.extra[i])) font.designspace = { ...font.designspace, extra };
  const styles = font.settings?.font?.derivedStyles;
  if (Object.values(styles ?? {}).some((/** @type {any} */ r) => r?.swaps?.some((/** @type {string[]} */ sw) => sw.some((n) => moves.has(n))))) {
    const next = Object.fromEntries(Object.entries(styles).map(([id, /** @type {any} */ r]) => [id, r?.swaps ? { ...r, swaps: r.swaps.map((/** @type {string[]} */ sw) => sw.map(now)) } : r]));
    Object.assign(font, applyFields(font, { derivedStyles: next }));
  }
}

/**
 * The new names a batch rename gives: Glyphs' Find and Replace on glyph names (Glyphs 4 Handbook, Font View >
 * Batch-Processing > Batch-Renaming Glyphs, read 16 December 2026). Replace takes the place of every match in a
 * name, and an empty find appends it, both as in Glyphs; with regex, \1 in replace is the first bracketed group
 * and a $ is text. A \N with no group N is a problem. Throws on a bad pattern.
 * @param {any} font
 * @param {string[]} glyphs
 * @param {string} find
 * @param {string} replace
 * @param {boolean} [regex]
 */
function planBatchRename(font, glyphs, find, replace, regex) {
  const pattern = find === '' ? null : regex ? new RegExp(find, 'g') : null;
  const jsReplace = regex ? replace.replace(/\$/g, '$$$$').replace(/\\(\d)/g, '$$$1') : replace;
  /** @type {string[]} */ const problems = [];
  if (pattern) {
    // The pattern's group count: it matches the empty string once an empty alternative is added.
    const groups = /** @type {RegExpExecArray} */ (new RegExp(`${find}|`).exec('')).length - 1;
    for (const [, n] of replace.matchAll(/\\(\d)/g)) {
      if (Number(n) === 0 || Number(n) > groups) problems.push(`replace refers to \\${n}, but find has ${groups === 1 ? '1 bracketed group' : `${groups} bracketed groups`}`);
    }
  }
  /** @type {string[]} */ const unchanged = [];
  /** @type {[string, string][]} */ const moves = [];
  const seen = new Set();
  for (const name of glyphs) {
    if (seen.has(name)) continue;
    seen.add(name);
    if (!Object.hasOwn(font.glyphs, name)) { problems.push(`${name} does not exist`); continue; }
    const to = find === '' ? name + replace : pattern ? name.replace(pattern, jsReplace) : name.split(find).join(replace);
    if (to === name) { unchanged.push(name); continue; }
    const problem = glyphNameProblem(to);
    if (problem) { problems.push(`${name} would become ${JSON.stringify(to)}: ${problem}`); continue; }
    moves.push([name, to]);
  }
  // A new name that another glyph of the batch has now (a chain or a swap) is refused: the renames an edit
  // reports are one map, read in one pass, so one to one.ss01 and one.ss01 to one.ss01.ss01 would read as one chain.
  const leaving = new Set(moves.map(([from]) => from));
  const arriving = new Map();
  for (const [from, to] of moves) {
    if (arriving.has(to)) problems.push(`${arriving.get(to)} and ${from} would both become ${to}`);
    else arriving.set(to, from);
    if (leaving.has(to)) problems.push(`${from} would become ${to}, which this batch also renames; rename them in two steps`);
    else if (Object.hasOwn(font.glyphs, to)) problems.push(`${from} would become ${to}, which already exists`);
  }
  return { moves, unchanged, problems };
}

/** Replace the glyphs map keeping its order, with `from` renamed to `to`. */
function renameKey(glyphs, from, to, value) {
  const out = /** @type {Record<string, any>} */ ({});
  for (const [k, v] of Object.entries(glyphs)) out[k === from ? to : k] = k === from ? value : v;
  return out;
}

/** @param {Registry} registry */
export function register(registry) {
  registry.define({
    name: 'createGlyph',
    inverse: 'deleteGlyph',
    namespace: 'glyph',
    scope: 'font',
    summary: 'Create a glyph with an empty layer in every master. Give char (such as "K") for its name, unicode, category and case, or give glyph and unicodes.',
    args: {
      type: 'object',
      properties: {
        glyph: glyphName,
        char: { type: 'string', description: 'One character; the glyph name, unicode, category and case follow from it' },
        unicodes: unicodeList,
        category: { type: 'string', description: 'Letter, Number, Punctuation, Symbol, Mark, Separator ...' },
        case: { enum: ['upper', 'lower', 'smallCaps', 'minor', 'other'] },
        width: { type: 'number', minimum: 0, description: 'Advance width in every master; default 60% of the em' },
      },
      additionalProperties: false,
    },
    effects: { structural: true },
    masters: 'all',
    example: { char: 'K' },
    formerArgs: { name: 'glyph' },
    run(font, args, ctx) {
      let { glyph: name, unicodes } = args;
      if (args.char !== undefined) {
        const chars = [...args.char];
        if (chars.length !== 1) return ctx.fail(`char must be one character, got ${JSON.stringify(args.char)}`);
        const cp = chars[0].codePointAt(0);
        name ??= glyphNameFor(cp);
        unicodes ??= [cp];
      }
      if (name === undefined) return ctx.fail('give char (such as "K") or glyph (a name such as "K.alt")');
      const problem = glyphNameProblem(name);
      if (problem) return ctx.fail(problem);
      if (Object.hasOwn(font.glyphs, name)) return ctx.fail(`${name} already exists. Draw in it, or delete it first with deleteGlyph`);
      const cps = unicodes !== undefined ? parseUnicodes(unicodes, ctx) : [codePointForName(name)].filter((x) => x !== null);
      warnTaken(font, name, cps, ctx);
      const guessed = guessCategory(cps);
      const width = args.width ?? Math.round(unitsPerEmOf(font) * 0.6);
      const layers = /** @type {Record<string, any>} */ ({});
      for (const m of font.masters) layers[m.id] = makeLayer(name, m.id, width);
      const glyph = { name, unicodes: cps, layers };
      const category = args.category ?? guessed.category;
      const kase = args.case ?? guessed.case;
      if (category) glyph.category = category;
      if (kase) glyph.case = kase;
      font.glyphs[name] = glyph;
      return { created: [name], unicodes: cps, width };
    },
  });

  registry.define({
    name: 'createGlyphs',
    inverse: 'deleteGlyph',
    namespace: 'glyph',
    scope: 'font',
    summary: 'Create the missing glyphs of a set such as "A-Z", one per character. Glyphs that hold a code point are kept; a clashing name refuses all.',
    args: {
      type: 'object',
      properties: {
        chars: { type: 'string', description: 'Characters and ranges, such as "A-Z", "a-z0-9" or "ÅÄÖ"' },
        width: { type: 'number', minimum: 0, description: 'Advance width in every master; default 60% of the em' },
      },
      required: ['chars'],
      additionalProperties: false,
    },
    effects: { structural: true, idempotent: true },
    masters: 'all',
    example: { chars: 'A-Z' },
    run(font, { chars, width }, ctx) {
      let plan;
      try { plan = planGlyphSet(font, chars); } catch (err) { return ctx.fail(err.message); }
      if (plan.conflicts.length) return ctx.fail(`nothing was created: ${plan.conflicts.map((c) => c.message).join('; ')}`);
      const w = width ?? Math.round(unitsPerEmOf(font) * 0.6);
      for (const { name, cp } of plan.missing) {
        const layers = /** @type {Record<string, any>} */ ({});
        for (const m of font.masters) layers[m.id] = makeLayer(name, m.id, w);
        const guessed = guessCategory([cp]);
        font.glyphs[name] = { name, unicodes: [/** @type {number} */ (cp)], layers, ...(guessed.category ? { category: guessed.category } : {}), ...(guessed.case ? { case: /** @type {any} */ (guessed.case) } : {}) };
      }
      if (plan.existing.length) ctx.warn('existing', `${plan.existing.length} already there and kept: ${plan.existing.map((e) => e.name).join(', ')}`);
      return { created: plan.missing.map((m) => m.name), existing: plan.existing.map((e) => e.name) };
    },
  });

  registry.define({
    name: 'deleteGlyph',
    namespace: 'glyph',
    scope: 'font',
    summary: 'Delete a glyph and its layers in every master. A glyph other glyphs use as a component cannot be deleted until they are decomposed.',
    args: { type: 'object', properties: { glyph: glyphName }, required: ['glyph'], additionalProperties: false },
    effects: { structural: true, destructive: true },
    masters: 'all',
    example: { glyph: 'K' },
    formerArgs: { name: 'glyph' },
    run(font, { glyph: name }, ctx) {
      mustGlyph(font, name, ctx);
      if (Object.keys(font.glyphs).length === 1) return ctx.fail('a font keeps at least one glyph');
      const users = componentUsers(font, name).filter((u) => u !== name);
      if (users.length) return ctx.fail(`${users.join(', ')} use${users.length === 1 ? 's' : ''} ${name} as a component; decompose ${users.length === 1 ? 'it' : 'them'} first (decomposeComponents), then delete ${name}`);
      delete font.glyphs[name];
      // It leaves its kerning groups, and its exact kerning pairs go with it.
      updateKerning(font, (m) => deleteFromKerning(m, name));
      return { deleted: [name] };
    },
  });

  registry.define({
    name: 'renameGlyph',
    namespace: 'glyph',
    scope: 'font',
    summary: 'Rename a glyph, keeping its place in the glyph order. Its unicodes stay as they are; components that place it follow the new name.',
    args: { type: 'object', properties: { glyph: glyphName, to: glyphName }, required: ['glyph', 'to'], additionalProperties: false },
    effects: { structural: true },
    masters: 'all',
    example: { glyph: 'K', to: 'K.alt' },
    formerArgs: { name: 'glyph' },
    run(font, { glyph: name, to }, ctx) {
      const g = mustGlyph(font, name, ctx);
      const problem = glyphNameProblem(to);
      if (problem) return ctx.fail(problem);
      if (to === name) { ctx.warn('sameName', `${name} already has that name`); return {}; }
      if (Object.hasOwn(font.glyphs, to)) return ctx.fail(`${to} already exists`);
      const componentsUpdated = renameOne(font, g, name, to);
      carryNames(font, new Map([[name, to]]));
      return { renamed: { [name]: to }, componentsUpdated };
    },
  });

  registry.define({
    name: 'renameGlyphs',
    namespace: 'glyph',
    scope: 'font',
    summary: 'Find and replace in the names of several glyphs at once (Glyphs\' batch rename). An empty find appends replace; regex allows \\1 back-references. All or none are renamed.',
    args: {
      type: 'object',
      properties: {
        glyphs: { type: 'array', items: glyphName, minItems: 1, description: 'The glyphs to rename' },
        find: { type: 'string', description: 'Text to find in each name; empty appends replace, such as ".ss01"' },
        replace: { type: 'string', description: 'The text that replaces each match; with regex, any backslash before a digit, even an escaped one, is a group (\\1)' },
        regex: { type: 'boolean', description: 'find is a regular expression; \\1, \\2 in replace insert its bracketed groups' },
      },
      required: ['glyphs', 'find', 'replace'],
      additionalProperties: false,
    },
    effects: { structural: true },
    masters: 'all',
    example: { glyphs: ['a', 'b'], find: '', replace: '.ss01' },
    run(font, { glyphs, find, replace, regex }, ctx) {
      let plan;
      try { plan = planBatchRename(font, glyphs, find, replace, regex); } catch (err) { return ctx.fail(err instanceof Error ? err.message : String(err)); }
      if (plan.problems.length) return ctx.fail(`nothing was renamed: ${plan.problems.join('; ')}`);
      if (plan.unchanged.length) ctx.warn('unchanged', `${plan.unchanged.length} name${plan.unchanged.length === 1 ? '' : 's'} had no match and kept: ${plan.unchanged.join(', ')}`);
      const updated = new Set();
      for (const [from, to] of plan.moves) for (const u of renameOne(font, font.glyphs[from], from, to)) updated.add(u);
      carryNames(font, new Map(plan.moves));
      return { renamed: Object.fromEntries(plan.moves), unchanged: plan.unchanged, componentsUpdated: [...updated] };
    },
  });

  registry.define({
    name: 'restoreGlyphs',
    namespace: 'glyph',
    scope: 'font',
    summary: 'Put glyphs back as given: each name maps to a whole glyph (every master\'s layer) or to null to delete it. order sets the glyph order. The restore command reads a checkpoint and makes this step; committed restores are exact (no rounding).',
    args: {
      type: 'object',
      properties: {
        glyphs: { type: 'object', description: 'Glyph name -> a glyph { name, unicodes, layers: { masterId: layer } }, or null to delete it' },
        order: { type: 'array', items: { type: 'string' }, description: 'The glyph order afterwards; glyphs not listed keep their place after these' },
        over: { type: 'array', items: { type: 'object', properties: { id: { type: 'string' }, glyphs: { type: 'array', items: { type: 'string' } } }, required: ['id', 'glyphs'] }, description: 'The intermediate layers the restore was planned over; it is refused when they are others now. The restore command gives it' },
        notes: { type: 'array', items: { type: 'string' }, description: 'What the checkpoint could not put back, given as warnings. The restore command gives them' },
      },
      required: ['glyphs'],
      additionalProperties: false,
    },
    effects: { structural: true, destructive: true },
    masters: 'all',
    example: { glyphs: { K: null } },
    run(font, { glyphs, order, over, notes = [] }, ctx) {
      const other = over && intermediatesChanged(font, over);
      if (other) return ctx.fail(`${other}. Restore the checkpoint again`);
      for (const note of notes) ctx.warn('notInCheckpoint', note);
      const entries = new Map((font.designspace?.intermediates ?? []).map((/** @type {any} */ im) => [im.id, im]));
      const homeless = /** @type {Record<string, string[]>} */ ({}), masterless = /** @type {Record<string, string[]>} */ ({});
      const restored = [], deleted = [];
      for (const [name, g] of Object.entries(glyphs)) {
        if (g === null) {
          if (glyphNamed(font, name)) { delete font.glyphs[name]; deleted.push(name); }
          continue;
        }
        if (!g || typeof g !== 'object' || !g.layers) return ctx.fail(`${name}: give a glyph with layers, or null`);
        const now = glyphNamed(font, name);
        const layers = /** @type {Record<string, any>} */ ({});
        for (const m of font.masters) {
          let layer = g.layers[m.id];
          if (!layer) {
            // A master added since: keep what it has, or start it empty, and say so.
            layer = now?.layers[m.id] ?? makeLayer(name, m.id, Object.values(g.layers)[0]?.width ?? 0);
            ctx.warn('masterNotInSource', `${name} has no ${m.name} layer to restore; that layer is ${now?.layers[m.id] ? 'kept as it is' : 'left empty'}`);
          }
          layers[m.id] = { ...layer, glyph: name, masterId: m.id };
        }
        const next = { ...g, name, layers };
        // An intermediate layer goes where the font's list has its id, so one whose id is gone or another master's now has no place.
        if (g.intermediates) {
          const there = Object.entries(g.intermediates).filter(([iid, l]) => {
            const ok = entries.has(iid) && (l.masterId == null || l.masterId === entries.get(iid).master);
            if (!ok) (homeless[iid] ??= []).push(name);
            return ok;
          });
          if (there.length) next.intermediates = Object.fromEntries(there.map(([iid, l]) => [iid, { ...l, glyph: name, masterId: entries.get(iid).master }])); else delete next.intermediates;
        }
        if (g.smartLayers) {
          const there = Object.entries(g.smartLayers).filter(([mid]) => { const ok = !!layers[mid]; if (!ok) (masterless[mid] ??= []).push(name); return ok; });
          if (there.length) next.smartLayers = Object.fromEntries(there.map(([mid, ls]) => [mid, ls.map((/** @type {any} */ l) => ({ ...l, glyph: name, masterId: mid }))])); else delete next.smartLayers;
        }
        font.glyphs[name] = next;
        restored.push(name);
      }
      for (const [iid, names] of Object.entries(homeless)) ctx.warn('noIntermediate', `the intermediate layer ${iid} of ${firstNames(names)} was left out: the font has no such layer in that master now`);
      for (const [mid, names] of Object.entries(masterless)) ctx.warn('noMaster', `the smart layers of ${firstNames(names)} in ${mid} were left out: the font has no such master`);
      // An id names one glyph: a record restored beside the glyph that holds its id is a new glyph, and the
      // session gives it an id of its own as it does any other (ensureGlyphIds).
      const put = new Set(restored), copies = /** @type {string[]} */ ([]);
      const held = new Set(Object.entries(font.glyphs).flatMap(([name, g]) => (g.id && !put.has(name) ? [g.id] : [])));
      for (const name of restored) {
        const g = font.glyphs[name];
        if (g.id && held.has(g.id)) { delete g.id; copies.push(name); }
        else if (g.id) held.add(g.id);
      }
      if (copies.length) ctx.warn('newId', `${firstNames(copies)} ${copies.length > 1 ? 'are new glyphs with ids' : 'is a new glyph with an id'} of ${copies.length > 1 ? 'their' : 'its'} own: another glyph has the id in the record`);
      if (order) {
        const out = /** @type {Record<string, any>} */ ({});
        for (const n of order) if (glyphNamed(font, n)) out[n] = font.glyphs[n];
        for (const [n, g] of Object.entries(font.glyphs)) if (!Object.hasOwn(out, n)) out[n] = g;
        font.glyphs = out;
      }
      if (Object.keys(font.glyphs).length === 0) return ctx.fail('a font keeps at least one glyph');
      return { restored, deleted, exact: true };
    },
  });

  registry.define({
    name: 'setUnicodes',
    namespace: 'glyph',
    scope: 'font',
    summary: 'Set the code points of a glyph. The first is its primary unicode; an empty list removes them.',
    args: { type: 'object', properties: { glyph: glyphName, unicodes: unicodeList }, required: ['glyph', 'unicodes'], additionalProperties: false },
    effects: { idempotent: true },
    masters: 'all',
    example: { glyph: 'K', unicodes: ['004B'] },
    formerArgs: { name: 'glyph' },
    run(font, { glyph: name, unicodes }, ctx) {
      const g = mustGlyph(font, name, ctx);
      const cps = parseUnicodes(unicodes, ctx);
      warnTaken(font, name, cps, ctx);
      font.glyphs[name] = { ...g, unicodes: cps };
      return { unicodes: cps };
    },
  });

  registry.define({
    name: 'setGlyphProperties',
    namespace: 'glyph',
    scope: 'font',
    summary: "Set a glyph's colour label (0-11), tags or note.",
    args: {
      type: 'object',
      properties: {
        glyph: glyphName,
        label: { type: ['integer', 'null'], minimum: 0, maximum: 11 },
        tags: { type: 'array', items: { type: 'string', minLength: 1 } },
        note: { type: 'string' },
      },
      required: ['glyph'], additionalProperties: false,
    },
    effects: { idempotent: true },
    masters: 'all',
    example: { glyph: 'K', label: 3, tags: ['review'] },
    /** @param {any} font @param {Record<string, any>} args @param {any} ctx */
    run(font, { glyph: name, label, tags, note }, ctx) {
      const g = mustGlyph(font, name, ctx);
      if (label === undefined && tags === undefined && note === undefined) return ctx.fail('give a label, tags or a note to set');
      // A glif cannot hold most control characters; a Glyphs tag cannot hold a comma (Glyphs 4 Handbook, Glyph Properties).
      const bad = [...(tags ?? []).filter((/** @type {string} */ t) => TAG_CONTROL.test(t)), ...(note && NOTE_CONTROL.test(note) ? [note] : [])][0];
      if (bad !== undefined) return ctx.fail(`${JSON.stringify(bad)} has a control character, which a saved glyph file cannot hold`);
      const comma = (tags ?? []).find((/** @type {string} */ t) => t.includes(','));
      if (comma !== undefined) return ctx.fail(`the tag ${JSON.stringify(comma)} has a comma; Glyphs does not allow one in a tag`);
      if (note && !note.trim()) return ctx.fail('a note of only spaces; give an empty note to clear it');
      const next = { ...g };
      if (label !== undefined) { if (label === null) delete next.label; else next.label = label; }
      if (tags !== undefined) {
        const kept = [...new Set(tags.map((/** @type {string} */ t) => t.trim()).filter(Boolean))];
        if (kept.length) next.tags = kept; else delete next.tags;
      }
      if (note !== undefined) { if (note) next.note = note; else delete next.note; }
      font.glyphs[name] = next;
      return { label: next.label ?? null, tags: next.tags ?? [], note: next.note ?? '' };
    },
  });

  registry.define({
    name: 'setSkeleton',
    namespace: 'glyph',
    scope: 'font',
    // The chat's agent runs it in a command line (docs/design/chat-commands.md, "The system through a line").
    agent: 'line',
    summary: 'Keep the skeleton draw built a glyph from, so a system spec change can redraw it; null forgets it. No outline moves.',
    args: {
      type: 'object',
      properties: {
        glyph: glyphName,
        skeleton: { type: ['object', 'null'], description: 'The skeleton as draw takes it: { case, width, sides, strokes }; null forgets it' },
        values: { type: 'object', description: 'By master id, the values draw used ({ "m-light": { "stem": 40, "factor": 1.2 } }), so a redraw keeps them unless the system spec sets them' },
        system: { type: 'object', description: 'The font-wide values draw used, { "curve": 0.6, "terminal": "round" }, each only where the spec sets it; only draw and system redraw give it' },
        drawn: { type: 'boolean', description: 'Only draw and system redraw say true: the outline was just drawn from the skeleton. Otherwise the glyph counts as edited, so a redraw leaves its outline alone unless it is named' },
      },
      required: ['glyph', 'skeleton'],
      additionalProperties: false,
    },
    effects: { idempotent: true },
    masters: 'all',
    example: { glyph: 'I', skeleton: { case: 'upper', width: 'stem', sides: ['straight', 'straight'], strokes: [{ points: [['stem/2', 0], ['stem/2', 'H']], width: 'stem', cap: 'horizontal' }] } },
    run(font, { glyph: name, skeleton, values, system, drawn: fresh = false }, ctx) {
      const g = mustGlyph(font, name, ctx);
      if (skeleton === null) {
        const { skeleton: _gone, ...rest } = g;
        font.glyphs[name] = rest;
        return { cleared: Boolean(g.skeleton) };
      }
      const problem = skeletonShapeProblem(skeleton);
      if (problem) return ctx.fail(`${problem}. Example: ${JSON.stringify({ case: 'upper', width: 'stem', sides: ['straight', 'straight'], strokes: [{ points: [['stem/2', 0], ['stem/2', 'H']], width: 'stem' }] })}`);
      const bad = values === undefined ? null : heldValuesProblem(values);
      if (bad) return ctx.fail(bad);
      const odd = system === undefined ? null : drawnSystemProblem(system);
      if (odd) return ctx.fail(odd);
      // Without a hash the outline counts as edited: nobody has said that the skeleton gave it.
      const drawn = fresh ? drawnOutlines(g, font) : {};
      font.glyphs[name] = { ...g, skeleton: { skeleton: structuredClone(skeleton), ...(values ? { values: structuredClone(values) } : {}), drawn, ...(system ? { system: structuredClone(system) } : {}) } };
      return { drawn };
    },
  });

  registry.define({
    name: 'setDrawnOutline',
    namespace: 'glyph',
    scope: 'font',
    // Only system redraw runs it: edit refuses it as a step of anyone's own (src/agent/editTools.js).
    agent: 'line',
    summary: 'Move every point of a letter that draw drew to where a redraw puts it, in every master, with its ids kept. Only system redraw runs it.',
    args: {
      type: 'object',
      properties: {
        glyph: glyphName,
        layers: { type: 'object', description: 'By master id, every master: { width, points }, where points gives each point of the layer by id as [x, y] or, for a node, [x, y, "corner" | "smooth" | "tangent" | "g2"]' },
      },
      required: ['glyph', 'layers'],
      additionalProperties: false,
    },
    effects: { structural: true, idempotent: true },
    masters: 'all',
    example: { glyph: 'I', layers: { 'm-light': { width: 200, points: { n1: [80, 0, 'corner'], n2: [120, 0, 'corner'], n3: [120, 700, 'corner'], n4: [80, 700, 'corner'] } } } },
    run(font, { glyph: name, layers }, ctx) {
      const g = mustGlyph(font, name, ctx);
      if (everyLayer(g).length > Object.keys(g.layers).length) return ctx.fail(`${name} has intermediate or smart layers, which this does not redraw`);
      const ids = font.masters.map((m) => m.id);
      const unknown = Object.keys(layers).filter((id) => !ids.includes(id)), left = ids.filter((id) => !Object.hasOwn(layers, id) || !g.layers[id]);
      if (unknown.length) return ctx.fail(`no master ${unknown.join(', ')}; give the masters by id: ${ids.join(', ')}`);
      if (left.length) return ctx.fail(`${left.join(', ')} left out: give every master of ${name}`);
      const next = { ...g, layers: { ...g.layers } };
      for (const id of ids) {
        const { width, points } = layers[id] ?? {}, layer = g.layers[id];
        if (!Number.isFinite(width) || !points || typeof points !== 'object') return ctx.fail(`${id}: give { width, points }, with width a number`);
        const rest = new Set(Object.keys(points));
        const paths = layer.paths.map((p) => ({ ...p, points: p.points.map((n) => {
          const to = Object.hasOwn(points, n.id) ? points[n.id] : null;
          if (!Array.isArray(to)) return ctx.fail(`${id}: point ${n.id} is left out; give every point of the layer`);
          rest.delete(n.id);
          const [x, y, nodeType] = to;
          if (!Number.isFinite(x) || !Number.isFinite(y)) return ctx.fail(`${id}: ${n.id} needs [x, y] as numbers; got ${JSON.stringify(to)}`);
          if (n.kind === 'node' ? !NODE_TYPES.includes(nodeType) : nodeType !== undefined) return ctx.fail(`${id}: ${n.id} is a ${n.kind}, which takes ${n.kind === 'node' ? `a type, one of ${NODE_TYPES.join(', ')}` : 'no type'}; got ${JSON.stringify(to)}`);
          return { ...n, x, y, ...(n.kind === 'node' ? { nodeType } : {}) };
        }) }));
        if (rest.size) return ctx.fail(`${id}: no point ${[...rest].join(', ')} in ${name}`);
        next.layers[id] = { ...layer, width, paths };
      }
      font.glyphs[name] = next;
      return { moved: name };
    },
  });
}
