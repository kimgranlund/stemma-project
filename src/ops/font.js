// font namespace: setFamilyName, setDerivedStyle, restoreProject.
//
// Font operations (scope 'font') on typed project fields (src/core/projectFields.js, issue #60):
// no outline moves, so they are reviewed, undone, saved and checkpointed like any edit even when
// no glyph changes. Every argument is a typed value; none is a property path.

import { makeLayer } from '../core/model.js';
import { applyFields } from '../core/projectFields.js';
import { mustBeValid } from './master.js';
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
const xmlText = (/** @type {string} */ s) => s.replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
const xmlAttr = (/** @type {string} */ s) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');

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
    name: 'restoreProject',
    namespace: 'font',
    scope: 'font',
    summary: 'Put the masters (metrics, zones, locations, kerning), family name, default master, axes, instances and derived italics back as a checkpoint holds them. The restore command makes this step before restoreGlyphs.',
    args: {
      type: 'object',
      properties: {
        masters: { type: 'array', items: masterRecord, minItems: 1, description: 'Every master as it should be, each with its id, as a checkpoint holds it' },
        familyName: { type: ['string', 'null'] },
        defaultMaster: { type: ['string', 'null'] },
        designspace: { type: ['object', 'null'], properties: { axes: { type: 'array' }, instances: { type: 'array' } }, description: 'The axes and instances, as a checkpoint holds them; null when the font had none' },
        derivedStyles: { type: ['object', 'null'], additionalProperties: recipe, description: 'Derived italic recipes by upright id; null for none' },
      },
      required: ['masters'],
      additionalProperties: false,
    },
    effects: { structural: true, destructive: true },
    masters: 'all',
    example: { masters: [{ id: 'm-light', name: 'Light', location: { wght: 300 }, metrics: { ascender: 750, capHeight: 700, xHeight: 500, baseline: 0, descender: -250 } }], familyName: 'Stemma Sans' },
    run(font, args, ctx) {
      for (const m of args.masters) if (!m || typeof m.id !== 'string' || typeof m.name !== 'string') ctx.fail('restoreProject: every master needs an id and a name, such as { id: "m-light", name: "Light", location: { wght: 300 }, metrics: { xHeight: 500 } }; the restore command reads them from a checkpoint');
      const keep = new Set(args.masters.map((/** @type {Master} */ m) => m.id));
      const had = new Set(font.masters.map((m) => m.id));
      // Glyphs are touched only when the master set changes, so a restore of the family name alone
      // changes no glyph (and stays under the review threshold).
      if ([...keep].join('\n') !== [...had].join('\n')) {
        const glyphs = /** @type {Record<string, any>} */ ({});
        for (const [name, g] of Object.entries(font.glyphs)) {
          const layers = /** @type {Record<string, any>} */ ({});
          for (const m of args.masters) layers[m.id] = g.layers[m.id] ?? makeLayer(name, m.id, Object.values(g.layers)[0]?.width ?? 0);
          const next = { ...g, layers };
          if (g.smartLayers) next.smartLayers = Object.fromEntries(Object.entries(g.smartLayers).filter(([mid]) => keep.has(mid)));
          glyphs[name] = next;
        }
        font.glyphs = glyphs;
      }
      font.masters = args.masters;
      // null in a saved checkpoint means the field was absent then.
      const fields = /** @type {Record<string, any>} */ ({});
      for (const k of ['familyName', 'defaultMaster', 'designspace', 'derivedStyles']) if (k in args) fields[k] = args[k] ?? undefined;
      Object.assign(font, applyFields(font, fields));
      for (const k of Object.keys(fields)) if (fields[k] === undefined) delete /** @type {Record<string, any>} */ (font)[k];
      mustBeValid(font, ctx);
      return { masters: args.masters.map((/** @type {Master} */ m) => m.id), added: [...keep].filter((id) => !had.has(id)), removed: [...had].filter((id) => !keep.has(id)), exact: true };
    },
  });
}
