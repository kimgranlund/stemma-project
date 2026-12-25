// font namespace: setFamilyName, setDerivedStyle, setSystem, setLineMetrics, setFeaturesFromNames, restoreProject.
//
// Font operations (scope 'font') on typed project fields (src/core/projectFields.js, issue #60):
// no outline moves, so they are reviewed, undone, saved and checkpointed like any edit even when
// no glyph changes. Every argument is a typed value; none is a property path.

import { makeLayer } from '../core/model.js';
import { applyFields } from '../core/projectFields.js';
import { designAxesOf } from '../core/designspace.js';
import { firstNames, intermediatesChanged, sameLoc } from '../core/intermediateList.js';
import { mustBeValid } from './master.js';
import { xmlText, xmlAttr } from './util.js';
import { partProblem, namesProblem, BUILTIN_PARTS, expandParts, skeletonPartsOf } from '../core/parts.js';
import { recipeProblem, compileRecipe } from '../core/letterRecipes.js';
import { FEATURES_FROM_NAMES_KEY, NAME_FEATURES, NAME_FEATURE_TAG, featuresFromNamesOf } from '../core/nameFeatures.js';
/** @import { Registry } from '../core/registry.js' */
/** @import { Master } from '../core/types.js' */

/** The closed shape of one derived-italic recipe (export/derive.js normalizeDerived checks the rest). */
const recipe = {
  type: ['object', 'null'],
  properties: {
    enabled: { type: 'boolean' },
    angle: { type: 'number', description: 'Slant in degrees, not 0, from -45 to 45; 9 leans right by 9°' },
    overlap: { enum: ['remove', 'keep'] },
    styleName: { type: 'string' },
    styleMapStyleName: { enum: ['italic', 'bold italic'] },
    postscriptFontName: { type: 'string' },
    swaps: { type: 'array', items: { type: 'array', items: { type: 'string' }, minItems: 2, maxItems: 2 } },
  },
  required: ['angle'],
  additionalProperties: false,
  description: 'The recipe, or null to clear it',
};

/** A master as a checkpoint holds it: every key named, so nothing outside the model can ride in. */
const masterRecord = {
  type: 'object',
  properties: {
    id: { type: 'string' }, name: { type: 'string' },
    location: { type: 'object', additionalProperties: { type: 'number' } },
    metrics: { type: 'object', additionalProperties: { type: 'number' } },
    zones: { type: 'object', additionalProperties: { type: 'number' } },
    groups: { type: 'object', additionalProperties: { type: 'array', items: { type: 'string' } } },
    kerning: { type: 'object', additionalProperties: { type: 'object', additionalProperties: { type: 'number' } } },
    ufo: { type: 'object', description: 'What the master\'s UFO holds that Stemma does not model (font info, lib, layers), kept as read' },
  },
  required: ['id', 'name', 'location', 'metrics'],
  additionalProperties: false,
};

/** The file name Glyphs and glyphsLib give a variable font setting: the family, "-" and its name unless Regular, and VF, without spaces. */
const glyphsVFName = (/** @type {string} */ family, /** @type {string} */ vfName) => `${family}${vfName !== 'Regular' ? `-${vfName}` : ''}VF`.replace(/ /g, '');

/** The system spec's values: what draw reads instead of measuring (src/draw/measure.js). */
const SYSTEM_KEYS = /** @type {[string, string][]} */ ([
  ['stem', 'straight stem width'], ['thin', 'thin stroke: bars and the top and bottom of rounds'], ['roundStem', 'the side of a round letter'],
  ['diag', 'diagonal stroke, measured square to the stroke'], ['os', 'overshoot of rounds past the baseline and height'],
  ['factor', 'width factor: 1 is regular, 0.8 condensed'], ['sbStraight', 'sidebearing of a straight side'],
  ['sbRound', 'sidebearing of a round side'], ['sbDiagonal', 'sidebearing of a diagonal side'],
  ['spur', 'how far a bar runs past the stem it crosses, the spur of a lettering bar; 0 by default'],
  ['counter', 'the width of a straight letter\'s counter, the white between two stems; 1.8 stems by default'],
]);

/** setLineMetrics' arguments: the UFO font info key each writes and what it is. */
const LINE_METRICS = /** @type {Record<string, [string, string]>} */ ({
  typoAscender: ['openTypeOS2TypoAscender', 'OS/2 sTypoAscender, font units'],
  typoDescender: ['openTypeOS2TypoDescender', 'OS/2 sTypoDescender, 0 or negative'],
  typoLineGap: ['openTypeOS2TypoLineGap', 'OS/2 sTypoLineGap'],
  hheaAscender: ['openTypeHheaAscender', 'hhea ascender'],
  hheaDescender: ['openTypeHheaDescender', 'hhea descender, 0 or negative'],
  hheaLineGap: ['openTypeHheaLineGap', 'hhea lineGap'],
  winAscent: ['openTypeOS2WinAscent', 'OS/2 usWinAscent, positive'],
  winDescent: ['openTypeOS2WinDescent', 'OS/2 usWinDescent, positive (a distance below the baseline)'],
});

/**
 * Make the glyphs fit a list of intermediate layers that takes the place of the font's: a layer whose id the list lacks, or has in
 * another master, is taken off with a warning. One whose place alone differs stays and goes with its id, and the warning says where.
 * @param {any} font a draft, with its own list still @param {any} designspace the one that comes @param {any} ctx @param {string[]} [redrawn] ids of the glyphs a next step puts back or deletes: a place that moves is not theirs
 */
function fitIntermediates(font, designspace, ctx, redrawn = []) {
  const was = new Map((font.designspace?.intermediates ?? []).map((/** @type {any} */ im) => [im.id, im])), next = new Map((designspace?.intermediates ?? []).map((/** @type {any} */ im) => [im.id, im]));
  const axes = designAxesOf(font), off = /** @type {Record<string, string[]>} */ ({}), moved = /** @type {Record<string, string[]>} */ ({});
  for (const [name, g] of Object.entries(font.glyphs)) {
    if (!g.intermediates) continue;
    const kept = Object.entries(g.intermediates).filter(([iid, l]) => {
      const to = next.get(iid), from = was.get(iid);
      if (!to || (l.masterId ?? from?.master) !== to.master) { (off[iid] ??= []).push(name); return false; }
      if (from && !redrawn.includes(g.id) && !sameLoc(axes, from.location, to.location)) (moved[iid] ??= []).push(name);
      return true;
    });
    if (kept.length === Object.keys(g.intermediates).length) continue;
    const { intermediates: _all, ...rest } = g;
    font.glyphs[name] = { ...rest, ...(kept.length ? { intermediates: Object.fromEntries(kept) } : {}) };
  }
  const say = (/** @type {string} */ iid) => { const im = was.get(iid); return `${font.masters.find((/** @type {any} */ m) => m.id === im?.master)?.name ?? ''} ${im?.name ?? iid}`.trim(); };
  const at = (/** @type {any} */ im) => axes.map((a) => `${a.tag} ${im.location?.[a.tag] ?? a.default}`).join(', ');
  for (const [iid, names] of Object.entries(off)) ctx.warn('noIntermediate', `the intermediate layer ${say(iid)} of ${firstNames(names)} was taken off: what is restored has no such layer`);
  for (const [iid, names] of Object.entries(moved)) ctx.warn('intermediateMoved', `the intermediate layer ${say(iid)} goes from ${at(was.get(iid))} to ${at(next.get(iid))}, with the drawing of ${firstNames(names)}`);
}

/** @param {Registry} registry */
export function register(registry) {
  registry.define({
    name: 'setFamilyName',
    namespace: 'font',
    scope: 'font',
    summary: 'Rename the family, used by every master, instance and exported font. No outline moves.',
    args: { type: 'object', properties: { familyName: { type: 'string', minLength: 1 } }, required: ['familyName'], additionalProperties: false },
    effects: { idempotent: true },
    masters: 'all',
    example: { familyName: 'Stemma Sans' },
    run(font, { familyName }, ctx) {
      const name = String(familyName).trim();
      if (!name) return ctx.fail('setFamilyName: give a name with at least one letter, such as "Stemma Sans"');
      const old = font.familyName;
      Object.assign(font, applyFields(font, { familyName: name }));
      // An instance that named the old family follows the rename (#88: a copy's exports must not keep
      // the original's family); one that names another family keeps it. Its source text is dropped so
      // the designspace writer writes it again.
      let instances = 0;
      if (old !== name && font.designspace?.instances?.length) {
        font.designspace = { ...font.designspace, instances: font.designspace.instances.map((/** @type {any} */ i) => {
          if (i.unsupported || i.familyName !== old) return i;
          instances++;
          const { src, ...rest } = i;
          return { ...rest, familyName: name };
        }) };
      }
      // A variable font whose file name is the one Glyphs makes from the family (a .glyphs variable font setting,
      // RubikVF) follows the rename, so a .glyphs export does not pin the old name as a fileName parameter (#252).
      let variableFonts = 0;
      if (old !== name && font.designspace?.extra?.some((/** @type {string} */ x) => /^\s*<variable-fonts[\s>]/.test(x))) {
        font.designspace = { ...font.designspace, extra: font.designspace.extra.map((/** @type {string} */ x) => {
          if (!/^\s*<variable-fonts[\s>]/.test(x)) return x;
          return x.replace(/<variable-font\b[^>]*>/g, (tag) => {
            const attr = (/** @type {string} */ k) => { const m = new RegExp(`\\s${k}="([^"]*)"`).exec(tag); return m ? xmlText(m[1] ?? '') : null; };
            const vfName = attr('name') ?? 'Regular', file = attr('filename');
            if (file !== glyphsVFName(String(old), vfName)) return tag;
            variableFonts++;
            return tag.replace(/\sfilename="[^"]*"/, ` filename="${xmlAttr(glyphsVFName(name, vfName))}"`);
          });
        }) };
      }
      // A master from another family (its UFO's own familyName, issue #252) keeps it, as such an instance does;
      // one whose own name is the new family needs no name of its own any more.
      let keptMasters = 0;
      if (font.masters.some((/** @type {any} */ m) => m.ufo?.fontinfo?.familyName != null)) {
        font.masters = font.masters.map((/** @type {any} */ m) => {
          const own = m.ufo?.fontinfo?.familyName;
          if (own == null) return m;
          if (own !== name) { keptMasters++; return m; }
          const { familyName: _same, ...fontinfo } = m.ufo.fontinfo;
          return { ...m, ufo: { ...m.ufo, fontinfo } };
        });
      }
      return { familyName: name, ...(instances ? { instances } : {}), ...(keptMasters ? { mastersInOtherFamilies: keptMasters } : {}), ...(variableFonts ? { variableFonts } : {}) };
    },
  });

  registry.define({
    name: 'setDerivedStyle',
    namespace: 'font',
    scope: 'font',
    summary: 'Set or clear (recipe null) the derived italic of a master or instance: slant, style name, overlap and swaps. No outline moves.',
    args: {
      type: 'object',
      properties: { target: { type: 'string', description: 'The upright master or instance, by id or style name' }, recipe },
      required: ['target', 'recipe'],
      additionalProperties: false,
    },
    effects: { idempotent: true },
    masters: 'all',
    example: { target: 'Regular', recipe: { angle: 9, styleName: 'Italic', overlap: 'remove' } },
    run(font, { target: ref, recipe: r }, ctx) {
      const uprights = [...font.masters.map((m) => ({ id: m.id, name: m.name })), ...(font.designspace?.instances ?? []).map((/** @type {any} */ i) => ({ id: i.id, name: i.styleName }))];
      const now = font.settings?.font?.derivedStyles ?? {};
      // A name is resolved once, here; the recipe is kept by id.
      const target = uprights.find((u) => u.id === ref)?.id ?? uprights.find((u) => String(u.name).toLowerCase() === String(ref).toLowerCase())?.id ?? (r === null && now[ref] ? ref : null);
      if (!target) return ctx.fail(`setDerivedStyle: no master or instance ${ref}. Uprights: ${uprights.map((u) => `${u.name} (${u.id})`).join(', ')}`);
      if (r && (!Number.isFinite(r.angle) || r.angle === 0 || Math.abs(r.angle) > 45)) return ctx.fail(`setDerivedStyle: the angle is a slant in degrees, not 0, from -45 to 45 (9 leans right by 9°); got ${r.angle}`);
      const { [target]: _old, ...rest } = now;
      const next = r ? { ...now, [target]: r } : rest;
      Object.assign(font, applyFields(font, { derivedStyles: Object.keys(next).length ? next : undefined }));
      return { target, cleared: r === null };
    },
  });

  registry.define({
    name: 'setSystem',
    namespace: 'font',
    scope: 'font',
    // The chat's agent runs it in a command line (docs/design/chat-commands.md, "The system through a line").
    agent: 'line',
    summary: 'Set the system spec that draw builds letters from: stem, thin, round stem, diagonal, overshoot, spur, counter, width factor and sidebearings per case and master, plus curve fullness, terminal, named parts, named values (heights and widths letters share) and letter recipes. null clears a value, so draw measures it again. No outline moves.',
    args: {
      type: 'object',
      properties: {
        case: { enum: ['upper', 'lower', 'both'], description: 'Which letters the values are for; both by default' },
        master: { type: 'string', description: 'One master by name or id; every master by default' },
        values: {
          type: 'object',
          properties: Object.fromEntries(SYSTEM_KEYS.map(([k, d]) => [k, { type: ['number', 'null'], description: d }])),
          additionalProperties: false,
        },
        curve: { type: ['number', 'null'], description: 'How full round strokes are: the handle length as a share of the radius, 0.45 to 0.75 (0.552 is a circle)' },
        terminal: { enum: ['round', 'butt', 'square', null], description: 'The cap draw puts on every stroke end, or null for each skeleton\'s own caps' },
        names: {
          type: 'object',
          description: 'Named heights and widths for the case, which skeletons and parts use by name: a number in font units or an expression in the spec\'s names ("H*0.52", "2*stem + counter*0.8"); null drops one',
          additionalProperties: { type: ['number', 'string', 'null'] },
        },
        parts: {
          type: 'object',
          description: 'Named parts skeletons refer to ({ part: "bar", y: "H*0.52", from: "stem/2", to: "W" }), by name: a definition adds or replaces one, null goes back to the built-in one or drops it',
          additionalProperties: {
            type: ['object', 'null'],
            properties: {
              concept: { type: 'string', description: 'The anatomy term it draws, such as anatomy:bar' },
              params: { type: 'object', additionalProperties: { type: ['number', 'string'] }, description: 'Optional arguments and their defaults, in the skeleton\'s names' },
              required: { type: 'array', items: { type: 'string' }, description: 'Arguments with no default' },
              limits: { type: 'array', items: { type: 'string' }, description: 'Comparisons its arguments must meet in every master, such as "right - left > 2*roundStem"; draw refuses a letter that breaks one' },
              strokes: { type: 'array', items: { type: 'object' }, minItems: 1, description: 'Skeleton strokes in the skeleton\'s names and the arguments' },
            },
            required: ['strokes'],
            additionalProperties: false,
          },
        },
        letters: {
          type: 'object',
          description: 'Letter recipes by glyph name: the parts a letter is built from at named positions (s1, s2, left, right, desc), and its relation to another letter (like, with, add, turn, mirror); null drops one (src/core/letterRecipes.js)',
          additionalProperties: { type: ['object', 'null'] },
        },
      },
      additionalProperties: false,
    },
    effects: { idempotent: true },
    masters: 'all',
    example: { case: 'upper', values: { stem: 120, thin: 120, roundStem: 120, diag: 120 }, terminal: 'butt' },
    run(font, { case: kase = 'both', master, values = {}, curve, terminal, parts, names, letters }, ctx) {
      const masters = master === undefined ? font.masters : font.masters.filter((m) => m.id === master || String(m.name).toLowerCase() === String(master).toLowerCase());
      if (!masters.length) return ctx.fail(`setSystem: no master ${master}. Masters: ${font.masters.map((m) => m.name).join(', ')}`);
      for (const [k, v] of Object.entries(values)) if (v !== null && !(Number.isFinite(v) && v >= 0)) return ctx.fail(`setSystem: ${k} is a length in font units, 0 or more, or null to clear it; got ${v}`);
      if (values.factor != null && !(values.factor > 0)) return ctx.fail(`setSystem: factor is a width factor more than 0 (1 is regular, 0.8 condensed), or null to clear it; got ${values.factor}`);
      if (curve != null && !(curve >= 0.45 && curve <= 0.75)) return ctx.fail(`setSystem: curve is the handle length as a share of the radius, from 0.45 to 0.75 (0.552 is a circle); got ${curve}`);
      /** @type {any} */
      const now = structuredClone(font.settings?.font?.system ?? {});
      now.masters ??= {};
      const cases = kase === 'both' ? ['upper', 'lower'] : [kase];
      if (names) {
        if (master !== undefined) return ctx.fail('setSystem: named values are for every master, as expressions in each master\'s values; leave out master, and write a value that differs by master as an expression, such as "stem*1.4"');
        now.names ??= {};
        for (const c of cases) {
          const cur = { ...(now.names[c] ?? {}) };
          for (const [n, v] of Object.entries(names)) { if (v === null) delete cur[n]; else cur[n] = v; }
          const problem = namesProblem(cur, now.names[c] ?? {});
          if (problem) return ctx.fail(`setSystem: ${c}case ${problem}`);
          if (Object.keys(cur).length) now.names[c] = cur; else delete now.names[c];
        }
        if (!Object.keys(now.names).length) delete now.names;
      }
      const named = [...new Set(Object.values(now.names ?? {}).flatMap((x) => Object.keys(/** @type {object} */ (x))))];
      // A recipe may use the named values as they stand after this change; its case is checked when it compiles below.
      for (const [name, def] of Object.entries(letters ?? {})) {
        const problem = def === null ? null : recipeProblem(name, def, named);
        if (problem) return ctx.fail(`setSystem: ${problem}`);
      }
      // Every part in force after the change is checked against every named value after it, so a name
      // that an existing part's argument already uses is refused whichever is set first.
      const ownAfter = { ...(now.parts ?? {}) };
      for (const [name, def] of Object.entries(parts ?? {})) { if (def === null) delete ownAfter[name]; else ownAfter[name] = def; }
      for (const [name, def] of Object.entries({ ...BUILTIN_PARTS, ...ownAfter })) {
        // A part this change does not set was checked when it was stored: only the names are new to it.
        const problem = partProblem(name, def, named, { kept: !Object.hasOwn(parts ?? {}, name) });
        if (problem) return ctx.fail(`setSystem: ${problem}${Object.hasOwn(ownAfter, name) ? '' : ' (a built-in part)'}`);
      }
      for (const m of masters) for (const c of cases) {
        const cur = { ...(now.masters[m.id]?.[c] ?? {}) };
        for (const [k, v] of Object.entries(values)) { if (v === null) delete cur[k]; else cur[k] = v; }
        now.masters[m.id] = { ...(now.masters[m.id] ?? {}), [c]: cur };
        if (!Object.keys(cur).length) delete now.masters[m.id][c];
        if (!Object.keys(now.masters[m.id]).length) delete now.masters[m.id];
      }
      if (curve !== undefined) { if (curve === null) delete now.curve; else now.curve = curve; }
      if (terminal !== undefined) { if (terminal === null) delete now.terminal; else now.terminal = terminal; }
      if (parts) {
        now.parts ??= {};
        for (const [name, def] of Object.entries(parts)) { if (def === null) delete now.parts[name]; else now.parts[name] = def; }
        if (!Object.keys(now.parts).length) delete now.parts;
      }
      if (letters) {
        now.letters ??= {};
        for (const [name, def] of Object.entries(letters)) { if (def === null) delete now.letters[name]; else now.letters[name] = def; }
        if (!Object.keys(now.letters).length) delete now.letters;
      }
      // Every recipe is compiled against the letters, parts and named values as they now stand, so a cycle,
      // a missing like, an unknown part or argument, a recipe dropped while others are like it, or a named
      // value a recipe uses dropped or missing from its case, is refused here and not at a redraw across many letters.
      if ((letters || parts || names) && now.letters) {
        const inForce = skeletonPartsOf({ settings: { font: { system: now } } });
        for (const name of Object.keys(now.letters)) {
          try { expandParts(compileRecipe(name, now.letters, now.names ?? {}).strokes, inForce); } catch (err) { return ctx.fail(`setSystem: letter ${name}: ${/** @type {Error} */ (err).message}`); }
        }
      }
      if (!Object.keys(now.masters).length) delete now.masters;
      Object.assign(font, applyFields(font, { system: Object.keys(now).length ? now : undefined }));
      return { system: font.settings?.font?.system ?? null };
    },
  });

  registry.define({
    name: 'setLineMetrics',
    namespace: 'font',
    scope: 'font',
    summary: 'Set the typo, hhea and win line metrics and the Use Typo Metrics flag in every master\'s font info; null goes back to the export\'s default. No outline moves.',
    args: {
      type: 'object',
      properties: {
        ...Object.fromEntries(Object.keys(LINE_METRICS).map((k) => [k, { type: ['number', 'null'], description: LINE_METRICS[k][1] }])),
        useTypoMetrics: { type: 'boolean', description: 'fsSelection bit 7: apps use the typo values for line spacing' },
      },
      additionalProperties: false,
    },
    effects: { idempotent: true },
    masters: 'all',
    example: { typoAscender: 960, typoDescender: -250, typoLineGap: 0, hheaAscender: 960, hheaDescender: -250, hheaLineGap: 0, winAscent: 980, winDescent: 260, useTypoMetrics: true },
    run(font, args, ctx) {
      const given = Object.keys(args);
      if (!given.length) return ctx.fail(`setLineMetrics: give at least one of ${[...Object.keys(LINE_METRICS), 'useTypoMetrics'].join(', ')}`);
      for (const k of ['winAscent', 'winDescent']) if (args[k] != null && args[k] < 0) return ctx.fail(`setLineMetrics: ${k} is a distance from the baseline and never negative (winDescent 260 reaches 260 below it); got ${args[k]}`);
      for (const k of ['typoDescender', 'hheaDescender']) if (args[k] != null && args[k] > 0) return ctx.fail(`setLineMetrics: ${k} is below the baseline, so 0 or negative (-250); got ${args[k]}`);
      font.masters = font.masters.map((/** @type {any} */ m) => {
        const fontinfo = { ...(m.ufo?.fontinfo ?? {}) };
        for (const [k, [ufoKey]] of Object.entries(LINE_METRICS)) {
          if (!(k in args)) continue;
          if (args[k] == null) delete fontinfo[ufoKey]; else fontinfo[ufoKey] = Math.round(args[k]);
        }
        if ('useTypoMetrics' in args) {
          const bits = new Set((fontinfo.openTypeOS2Selection ?? []).map(Number));
          if (args.useTypoMetrics) bits.add(7); else bits.delete(7);
          if (bits.size) fontinfo.openTypeOS2Selection = [...bits].sort((a, b) => a - b); else delete fontinfo.openTypeOS2Selection;
        }
        return { ...m, ufo: { ...(m.ufo ?? {}), fontinfo } };
      });
      return { masters: font.masters.length, set: given };
    },
  });

  registry.define({
    name: 'setFeaturesFromNames',
    namespace: 'font',
    scope: 'font',
    summary: 'Turn on (tags, or ["all"]) or off (null) the OpenType features the export writes from glyph-name suffixes (.sc, .case, .tf, .osf, .numr, .sups, .ss01, f_i), as Glyphs does; features.fea wins where it defines one. No outline moves.',
    args: {
      type: 'object',
      properties: {
        tags: { type: ['array', 'null'], items: { type: 'string' }, description: 'Feature tags such as ["smcp", "c2sc", "liga"], ["all"], or null for none' },
        add: { type: 'boolean', description: 'Add the tags to those already on instead of replacing them' },
      },
      required: ['tags'],
      additionalProperties: false,
    },
    effects: { idempotent: true },
    masters: 'all',
    example: { tags: ['all'] },
    run(font, { tags, add = false }, ctx) {
      if (add && tags != null) {
        const on = featuresFromNamesOf(font) ?? [];
        tags = on.includes('all') ? on : [...on, ...tags];
      }
      if (tags != null) {
        const bad = tags.filter((/** @type {string} */ t) => t !== 'all' && !NAME_FEATURE_TAG.test(t));
        if (bad.length) return ctx.fail(`setFeaturesFromNames: ${bad.join(', ')} ${bad.length === 1 ? 'is' : 'are'} not a feature Stemma writes from names. Tags: ${NAME_FEATURES.join(', ')}, ss01 to ss20, or "all"`);
      }
      const value = tags == null || !tags.length ? null : tags.includes('all') ? ['all'] : [...new Set(/** @type {string[]} */ (tags))];
      font.masters = font.masters.map((/** @type {any} */ m) => {
        const { [FEATURES_FROM_NAMES_KEY]: _old, ...lib } = m.ufo?.lib ?? {};
        return { ...m, ufo: { ...(m.ufo ?? {}), lib: value ? { ...lib, [FEATURES_FROM_NAMES_KEY]: value } : lib } };
      });
      return { tags: value };
    },
  });

  registry.define({
    name: 'restoreProject',
    namespace: 'font',
    scope: 'font',
    summary: 'Put the masters (metrics, zones, locations, kerning), family name, default master, axes, instances, derived italics and system spec back as a checkpoint holds them. The restore command makes this step before restoreGlyphs.',
    args: {
      type: 'object',
      properties: {
        masters: { type: 'array', items: masterRecord, minItems: 1, description: 'Every master as it should be, each with its id, as a checkpoint holds it' },
        familyName: { type: ['string', 'null'] },
        defaultMaster: { type: ['string', 'null'] },
        designspace: { type: ['object', 'null'], properties: { axes: { type: 'array' }, instances: { type: 'array' } }, description: 'The axes and instances, as a checkpoint holds them; null when the font had none' },
        derivedStyles: { type: ['object', 'null'], additionalProperties: recipe, description: 'Derived italic recipes by upright id; null for none' },
        system: { type: ['object', 'null'], description: 'The system spec draw builds from (setSystem); null for none' },
        over: { type: 'array', items: { type: 'object', properties: { id: { type: 'string' }, glyphs: { type: 'array', items: { type: 'string' } } }, required: ['id', 'glyphs'] }, description: 'The intermediate layers the restore was planned over; it is refused when they are others now. The restore command gives it' },
        redrawn: { type: 'array', items: { type: 'string' }, description: 'The ids of the glyphs the next step puts back or deletes, whose layers a moved place does not concern. The restore command gives them' },
      },
      required: ['masters'],
      additionalProperties: false,
    },
    effects: { structural: true, destructive: true },
    masters: 'all',
    example: { masters: [{ id: 'm-light', name: 'Light', location: { wght: 300 }, metrics: { ascender: 750, capHeight: 700, xHeight: 500, baseline: 0, descender: -250 } }], familyName: 'Stemma Sans' },
    run(font, args, ctx) {
      const was = { ...font }, other = args.over && intermediatesChanged(font, args.over);
      if (other) return ctx.fail(`${other}. Restore the checkpoint again`);
      for (const m of args.masters) if (!m || typeof m.id !== 'string' || typeof m.name !== 'string') ctx.fail('restoreProject: every master needs an id and a name, such as { id: "m-light", name: "Light", location: { wght: 300 }, metrics: { xHeight: 500 } }; the restore command reads them from a checkpoint');
      const keep = new Set(args.masters.map((/** @type {Master} */ m) => m.id));
      const had = new Set(font.masters.map((m) => m.id));
      // Glyphs are touched only when the master set changes, so a restore of the family name alone
      // changes no glyph (and stays under the review threshold).
      const smartGone = /** @type {Record<string, string[]>} */ ({});
      if ([...keep].join('\n') !== [...had].join('\n')) {
        const glyphs = /** @type {Record<string, any>} */ ({});
        for (const [name, g] of Object.entries(font.glyphs)) {
          const layers = /** @type {Record<string, any>} */ ({});
          for (const m of args.masters) layers[m.id] = g.layers[m.id] ?? makeLayer(name, m.id, Object.values(g.layers)[0]?.width ?? 0);
          const next = { ...g, layers };
          if (g.smartLayers) {
            for (const mid of Object.keys(g.smartLayers)) if (!keep.has(mid)) (smartGone[mid] ??= []).push(name);
            next.smartLayers = Object.fromEntries(Object.entries(g.smartLayers).filter(([mid]) => keep.has(mid)));
          }
          glyphs[name] = next;
        }
        font.glyphs = glyphs;
      }
      if ('designspace' in args) fitIntermediates(font, args.designspace, ctx, args.redrawn);
      const nameOf = (/** @type {string} */ mid) => was.masters.find((m) => m.id === mid)?.name ?? mid;
      for (const [mid, names] of Object.entries(smartGone)) ctx.warn('noMaster', `the smart layers of ${firstNames(names)} in ${nameOf(mid)} went with the master`);
      font.masters = args.masters;
      // null in a saved checkpoint means the field was absent then.
      const fields = /** @type {Record<string, any>} */ ({});
      for (const k of ['familyName', 'defaultMaster', 'designspace', 'derivedStyles', 'system']) if (k in args) fields[k] = args[k] ?? undefined;
      Object.assign(font, applyFields(font, fields));
      for (const k of Object.keys(fields)) if (fields[k] === undefined) delete /** @type {Record<string, any>} */ (font)[k];
      mustBeValid(font, ctx, was);
      return { masters: args.masters.map((/** @type {Master} */ m) => m.id), added: [...keep].filter((id) => !had.has(id)), removed: [...had].filter((id) => !keep.has(id)), exact: true };
    },
  });
}
