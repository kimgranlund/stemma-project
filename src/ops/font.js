// font namespace: setFamilyName, setDerivedStyle, restoreProject.
//
// Font operations (scope 'font') on typed project fields (src/core/projectFields.js, issue #60):
// no outline moves, so they are reviewed, undone, saved and checkpointed like any edit even when
// no glyph changes. Every argument is a typed value; none is a property path.

import { makeLayer } from '../core/model.js';
import { applyFields } from '../core/projectFields.js';
import { mustBeValid } from './master.js';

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

export function register(registry) {
  registry.define({
    name: 'setFamilyName',
    namespace: 'font',
    scope: 'font',
    summary: 'Rename the family: the family name every master, instance and exported font uses unless an instance names its own. No outline moves.',
    args: { type: 'object', properties: { familyName: { type: 'string', minLength: 1 } }, required: ['familyName'], additionalProperties: false },
    effects: { idempotent: true },
    masters: 'all',
    example: { familyName: 'Stemma Sans' },
    run(font, { familyName }, ctx) {
      const name = String(familyName).trim();
      if (!name) ctx.fail('setFamilyName: give a name with at least one letter, such as "Stemma Sans"');
      Object.assign(font, applyFields(font, { familyName: name }));
      return { familyName: name };
    },
  });

  registry.define({
    name: 'setDerivedStyle',
    namespace: 'font',
    scope: 'font',
    summary: 'Set or clear (recipe null) the derived italic of a master or instance, by its id: the slant, style name, overlap policy and glyph swaps an export builds beside the upright. The derive command checks swaps against the glyphs first. No outline moves.',
    args: {
      type: 'object',
      properties: { target: { type: 'string', description: 'The upright master or instance, by id' }, recipe },
      required: ['target', 'recipe'],
      additionalProperties: false,
    },
    effects: { idempotent: true },
    masters: 'all',
    example: { target: 'm01', recipe: { angle: 9, styleName: 'Italic', overlap: 'remove' } },
    run(font, { target, recipe: r }, ctx) {
      const ids = [...font.masters.map((m) => m.id), ...(font.designspace?.instances ?? []).map((i) => i.id)];
      const now = font.settings?.font?.derivedStyles ?? {};
      if (!ids.includes(target) && !(r === null && now[target])) ctx.fail(`setDerivedStyle: no master or instance with id ${target}. Ids: ${ids.join(', ')}`);
      if (r && (!Number.isFinite(r.angle) || r.angle === 0 || Math.abs(r.angle) > 45)) ctx.fail(`setDerivedStyle: the angle is a slant in degrees, not 0, from -45 to 45 (9 leans right by 9°); got ${r.angle}`);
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
    summary: 'Put the masters (with their metrics, zones, locations, kerning and groups), the family name, the default master, the axes and instances, and the derived italics back as given. The restore command reads a checkpoint and makes this step before restoreGlyphs; a master given that the font lacks gets empty layers, and a master the font has that is not given loses its layers.',
    args: {
      type: 'object',
      properties: {
        masters: { type: 'array', items: { type: 'object' }, minItems: 1, description: 'Every master as it should be, each with its id' },
        familyName: { type: ['string', 'null'] },
        defaultMaster: { type: ['string', 'null'] },
        designspace: { type: ['object', 'null'] },
        derivedStyles: { type: ['object', 'null'] },
      },
      required: ['masters'],
      additionalProperties: false,
    },
    effects: { structural: true, destructive: true },
    masters: 'all',
    example: { masters: [{ id: 'm01', name: 'Regular', metrics: { xHeight: 500 } }], familyName: 'Stemma Sans' },
    run(font, args, ctx) {
      for (const m of args.masters) if (!m || typeof m.id !== 'string' || typeof m.name !== 'string') ctx.fail('restoreProject: every master needs an id and a name');
      const keep = new Set(args.masters.map((m) => m.id));
      const had = new Set(font.masters.map((m) => m.id));
      const glyphs = {};
      for (const [name, g] of Object.entries(font.glyphs)) {
        const layers = {};
        for (const m of args.masters) layers[m.id] = g.layers[m.id] ?? makeLayer(name, m.id, Object.values(g.layers)[0]?.width ?? 0);
        const next = { ...g, layers };
        if (g.smartLayers) next.smartLayers = Object.fromEntries(Object.entries(g.smartLayers).filter(([mid]) => keep.has(mid)));
        glyphs[name] = next;
      }
      font.glyphs = glyphs;
      font.masters = args.masters;
      // null in a saved checkpoint means the field was absent then.
      const fields = {};
      for (const k of ['familyName', 'defaultMaster', 'designspace', 'derivedStyles']) if (k in args) fields[k] = args[k] ?? undefined;
      Object.assign(font, applyFields(font, fields));
      for (const k of Object.keys(fields)) if (fields[k] === undefined) delete font[k];
      mustBeValid(font, ctx);
      return { masters: args.masters.map((m) => m.id), added: [...keep].filter((id) => !had.has(id)), removed: [...had].filter((id) => !keep.has(id)), exact: true };
    },
  });
}
