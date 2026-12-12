// glyph namespace: createGlyph, deleteGlyph, renameGlyph, setUnicodes, restoreGlyphs.
//
// These are font operations (scope 'font'): they run on a copy of the font
// whose glyphs map is new, and they always cover every master. A glyph object
// is replaced, never changed in place, so undo keeps the old one.

import { makeLayer, componentUsers } from '../core/model.js';
import { glyphNameFor, codePointForName, parseCodePoint, guessCategory, glyphNameProblem } from '../core/unicode.js';
import { mustGlyph } from './util.js';
import { renameInKerning, deleteFromKerning } from '../core/kerning.js';

/** Apply a change to every master's kerning groups and pairs, replacing only the masters it changes. */
function updateKerning(font, fn) {
  font.masters = font.masters.map((m) => {
    const { groups, kerning } = fn(m);
    return groups === m.groups && kerning === m.kerning ? m : { ...m, groups, kerning };
  });
}

const unicodeList = {
  type: 'array',
  items: { type: ['integer', 'string'] },
  description: 'Code points, as numbers (75) or hex strings ("004B", "U+004B")',
};
const glyphName = { type: 'string', description: 'A glyph name, such as K, zero or Aacute' };

export function parseUnicodes(list, ctx) {
  return list.map((v) => {
    const cp = parseCodePoint(v);
    if (cp === null) ctx.fail(`${JSON.stringify(v)} is not a code point; use a number (75) or hex ("004B", "U+004B")`);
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

/** Replace the glyphs map keeping its order, with `from` renamed to `to`. */
function renameKey(glyphs, from, to, value) {
  const out = {};
  for (const [k, v] of Object.entries(glyphs)) out[k === from ? to : k] = k === from ? value : v;
  return out;
}

export function register(registry) {
  registry.define({
    name: 'createGlyph',
    inverse: 'deleteGlyph',
    namespace: 'glyph',
    scope: 'font',
    summary: 'Create a glyph with an empty layer in every master. Give char (such as "K") to fill in the name, unicode, category and case, or give name and unicodes.',
    args: {
      type: 'object',
      properties: {
        name: glyphName,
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
    run(font, args, ctx) {
      let { name, unicodes } = args;
      if (args.char !== undefined) {
        const chars = [...args.char];
        if (chars.length !== 1) ctx.fail(`char must be one character, got ${JSON.stringify(args.char)}`);
        const cp = chars[0].codePointAt(0);
        name ??= glyphNameFor(cp);
        unicodes ??= [cp];
      }
      if (name === undefined) ctx.fail('give char (such as "K") or a name');
      const problem = glyphNameProblem(name);
      if (problem) ctx.fail(problem);
      if (font.glyphs[name]) ctx.fail(`${name} already exists. Draw in it, or delete it first with deleteGlyph`);
      const cps = unicodes !== undefined ? parseUnicodes(unicodes, ctx) : [codePointForName(name)].filter((x) => x !== null);
      warnTaken(font, name, cps, ctx);
      const guessed = guessCategory(cps);
      const width = args.width ?? Math.round((font.unitsPerEm ?? 1000) * 0.6);
      const layers = {};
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
      const plan = planGlyphSet(font, chars, ctx);
      if (plan.conflicts.length) ctx.fail(`nothing was created: ${plan.conflicts.map((c) => c.message).join('; ')}`);
      const w = width ?? Math.round((font.unitsPerEm ?? 1000) * 0.6);
      for (const { name, cp } of plan.missing) {
        const layers = {};
        for (const m of font.masters) layers[m.id] = makeLayer(name, m.id, w);
        const guessed = guessCategory([cp]);
        font.glyphs[name] = { name, unicodes: [cp], layers, ...(guessed.category ? { category: guessed.category } : {}), ...(guessed.case ? { case: guessed.case } : {}) };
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
    args: { type: 'object', properties: { name: glyphName }, required: ['name'], additionalProperties: false },
    effects: { structural: true, destructive: true },
    masters: 'all',
    example: { name: 'K' },
    run(font, { name }, ctx) {
      mustGlyph(font, name, ctx);
      if (Object.keys(font.glyphs).length === 1) ctx.fail('a font keeps at least one glyph');
      const users = componentUsers(font, name).filter((u) => u !== name);
      if (users.length) ctx.fail(`${users.join(', ')} use${users.length === 1 ? 's' : ''} ${name} as a component; decompose ${users.length === 1 ? 'it' : 'them'} first (decomposeComponents), then delete ${name}`);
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
    args: { type: 'object', properties: { name: glyphName, to: glyphName }, required: ['name', 'to'], additionalProperties: false },
    effects: { structural: true },
    masters: 'all',
    example: { name: 'K', to: 'K.alt' },
    run(font, { name, to }, ctx) {
      const g = mustGlyph(font, name, ctx);
      const problem = glyphNameProblem(to);
      if (problem) ctx.fail(problem);
      if (to === name) { ctx.warn('sameName', `${name} already has that name`); return {}; }
      if (font.glyphs[to]) ctx.fail(`${to} already exists`);
      const layers = Object.fromEntries(Object.entries(g.layers).map(([mid, l]) => [mid, { ...l, glyph: to }]));
      font.glyphs = renameKey(font.glyphs, name, to, { ...g, name: to, layers });
      // Components that place this glyph follow the new name.
      const updated = [];
      for (const user of componentUsers(font, name)) {
        const ug = font.glyphs[user];
        const ul = Object.fromEntries(Object.entries(ug.layers).map(([mid, l]) => [mid, l.components?.some((c) => c.base === name)
          ? { ...l, components: l.components.map((c) => (c.base === name ? { ...c, base: to } : c)) } : l]));
        font.glyphs[user] = { ...ug, layers: ul };
        updated.push(user);
      }
      // Kerning groups and pairs follow the new name.
      updateKerning(font, (m) => renameInKerning(m, name, to));
      return { renamed: { [name]: to }, componentsUpdated: updated };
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
      },
      required: ['glyphs'],
      additionalProperties: false,
    },
    effects: { structural: true, destructive: true },
    masters: 'all',
    example: { glyphs: { K: null } },
    run(font, { glyphs, order }, ctx) {
      const restored = [], deleted = [];
      for (const [name, g] of Object.entries(glyphs)) {
        if (g === null) {
          if (font.glyphs[name]) { delete font.glyphs[name]; deleted.push(name); }
          continue;
        }
        if (!g || typeof g !== 'object' || !g.layers) ctx.fail(`${name}: give a glyph with layers, or null`);
        const now = font.glyphs[name];
        const layers = {};
        for (const m of font.masters) {
          let layer = g.layers[m.id];
          if (!layer) {
            // A master added since: keep what it has, or start it empty, and say so.
            layer = now?.layers[m.id] ?? makeLayer(name, m.id, Object.values(g.layers)[0]?.width ?? 0);
            ctx.warn('masterNotInSource', `${name} has no ${m.name} layer to restore; that layer is ${now?.layers[m.id] ? 'kept as it is' : 'left empty'}`);
          }
          layers[m.id] = { ...layer, glyph: name, masterId: m.id };
        }
        font.glyphs[name] = { ...g, name, layers };
        restored.push(name);
      }
      if (order) {
        const out = {};
        for (const n of order) if (font.glyphs[n]) out[n] = font.glyphs[n];
        for (const [n, g] of Object.entries(font.glyphs)) if (!(n in out)) out[n] = g;
        font.glyphs = out;
      }
      if (Object.keys(font.glyphs).length === 0) ctx.fail('a font keeps at least one glyph');
      return { restored, deleted, exact: true };
    },
  });

  registry.define({
    name: 'setUnicodes',
    namespace: 'glyph',
    scope: 'font',
    summary: 'Set the code points of a glyph. The first is its primary unicode; an empty list removes them.',
    args: { type: 'object', properties: { name: glyphName, unicodes: unicodeList }, required: ['name', 'unicodes'], additionalProperties: false },
    effects: { idempotent: true },
    masters: 'all',
    example: { name: 'K', unicodes: ['004B'] },
    run(font, { name, unicodes }, ctx) {
      const g = mustGlyph(font, name, ctx);
      const cps = parseUnicodes(unicodes, ctx);
      warnTaken(font, name, cps, ctx);
      font.glyphs[name] = { ...g, unicodes: cps };
      return { unicodes: cps };
    },
  });
}

/**
 * The characters of a set spec ("A-Z", "a-z0-9", "ÅÄÖ"; a "-" between two characters is a
 * range, anywhere else it is the hyphen; spaces only separate) as code points, in order,
 * each once, after NFC, so a decomposed é is the one character é.
 */
function parseCharSet(spec, ctx) {
  const ch = [...String(spec).normalize('NFC')];
  const out = [];
  for (let i = 0; i < ch.length; i++) {
    if (/\s/.test(ch[i])) continue;
    if (ch[i] !== '-' && ch[i + 1] === '-' && i + 2 < ch.length && ch[i + 2] !== '-' && !/\s/.test(ch[i + 2])) {
      const a = ch[i].codePointAt(0), b = ch[i + 2].codePointAt(0);
      if (b < a) ctx.fail(`${ch[i]}-${ch[i + 2]} runs backwards; write ${ch[i + 2]}-${ch[i]}`);
      if (b - a > 1000) ctx.fail(`${ch[i]}-${ch[i + 2]} is ${b - a + 1} characters; give at most 1001 at a time`);
      for (let c = a; c <= b; c++) out.push(c);
      i += 2;
    } else out.push(ch[i].codePointAt(0));
  }
  const lone = out.find((c) => c >= 0xd800 && c <= 0xdfff);
  if (lone !== undefined) ctx.fail(`U+${lone.toString(16).toUpperCase()} is half of a surrogate pair, not a character`);
  if (!out.length) ctx.fail('give characters, such as "A-Z"');
  return [...new Set(out)];
}

/**
 * What creating a set would do, before anything is written: missing (to create), existing
 * (a glyph holds the code point, under this name or another such as A-cy, and is kept as it
 * is) and conflicts (a glyph of the name it would get holds other code points or none).
 */
function planGlyphSet(font, spec, ctx) {
  const hex = (cp) => `U+${cp.toString(16).toUpperCase().padStart(4, '0')}`;
  const holder = new Map();
  for (const g of Object.values(font.glyphs)) for (const cp of g.unicodes ?? []) if (!holder.has(cp)) holder.set(cp, g.name);
  const missing = [], existing = [], conflicts = [];
  for (const cp of parseCharSet(spec, ctx)) {
    const name = glyphNameFor(cp);
    const g = font.glyphs[name];
    if (holder.has(cp)) existing.push({ name: holder.get(cp), cp });
    else if (g) conflicts.push({ name, cp, message: `${name} exists with ${(g.unicodes ?? []).map(hex).join(', ') || 'no code point'}, not ${hex(cp)}` });
    else missing.push({ name, cp });
  }
  return { missing, existing, conflicts };
}
