// master namespace: addMaster, deleteMaster, setMaster, setDefaultMaster, setLocations.
//
// Font operations (scope 'font') on the font's masters. A master's id never
// changes; its name is a label. addMaster makes either an independent duplicate
// of another master (every layer, smart layer, component, anchor and live
// treatment deep-copied, so point ids still match across masters) or empty
// layers in every glyph slot. A metric or zone edit moves reference lines only,
// never artwork. Every operation checks the final designspace
// (src/core/designspace.js) and fails with no change when it is invalid.

import { clone, makeLayer, defaultMasterOf } from '../core/model.js';
import { axesOf, designspaceProblems, designToUser, freeId } from '../core/designspace.js';

const METRICS = ['ascender', 'capHeight', 'xHeight', 'baseline', 'descender'];
const masterRef = { type: 'string', description: 'A master, by id or name' };
const location = { type: 'object', additionalProperties: { type: 'number' }, description: 'Design coordinates by axis tag, such as { "wdth": 25 }' };
const metrics = {
  type: 'object',
  properties: Object.fromEntries(METRICS.map((k) => [k, { type: 'number' }])),
  additionalProperties: false,
  description: 'Vertical metrics in font units: ascender, capHeight, xHeight, baseline, descender',
};
const zones = {
  type: 'object',
  properties: Object.fromEntries(METRICS.map((k) => [k, { type: ['number', 'null'] }])),
  additionalProperties: false,
  description: 'Signed overshoot zone at each metric, in font units: 12 reaches 12 above the line, -12 below; null removes the zone',
};

/** A master by id or name, or a failure that lists the masters. */
export function mustMaster(font, ref, ctx) {
  const m = font.masters.find((x) => x.id === ref) ?? font.masters.find((x) => x.name === ref);
  if (!m) ctx.fail(`no master ${ref}. Masters: ${font.masters.map((x) => `${x.name} (${x.id})`).join(', ')}`);
  return m;
}

/** Fail with every problem of the final designspace. */
export function mustBeValid(font, ctx) {
  const problems = designspaceProblems(font);
  if (problems.length) ctx.fail(`the designspace would be invalid: ${problems.join('; ')}`);
}

/** The designspace record with every axis described (new objects; the input is not changed). */
export function withAxes(font) {
  return { ...(font.designspace ?? {}), axes: axesOf(font).map((a) => ({ ...a })) };
}

function checkTags(font, loc, ctx, who) {
  const tags = new Set(axesOf(font).map((a) => a.tag));
  for (const [tag, v] of Object.entries(loc ?? {})) {
    if (!tags.has(tag)) ctx.fail(`${who}: ${tag} is not an axis of this font (axes: ${[...tags].join(', ') || 'none'}). Add it first with addAxis`);
    if (!Number.isFinite(v)) ctx.fail(`${who}: ${tag} must be a number`);
  }
}

const slug = (s) => String(s).replace(/[^A-Za-z0-9]+/g, '') || 'Master';

/** A UFO folder name no other master uses. */
function freshDir(font, name) {
  const family = String(font.familyName ?? 'Font').replace(/[^A-Za-z0-9 _-]+/g, '').replace(/\s+/g, '') || 'Font';
  const taken = new Set(font.masters.map((m) => (m.ufo?.dir ?? '').toLowerCase()));
  let d = `${family}-${slug(name)}.ufo`, k = 2;
  while (taken.has(d.toLowerCase())) d = `${family}-${slug(name)}-${k++}.ufo`;
  return d;
}

/** Set the axis defaults to the default master's location (user coordinates), so the origin stays valid. */
function followOrigin(font) {
  const def = defaultMasterOf(font);
  font.designspace = withAxes(font);
  font.designspace.axes = font.designspace.axes.map((a) => {
    const at = def.location?.[a.tag];
    if (at == null) return a;
    const user = designToUser(a, at);
    return { ...a, default: user, minimum: Math.min(a.minimum, user), maximum: Math.max(a.maximum, user) };
  });
}

export function register(registry) {
  registry.define({
    name: 'addMaster',
    namespace: 'master',
    scope: 'font',
    inverse: 'deleteMaster',
    summary: 'Add a master at a location on the existing axes. copy "outlines" (default) duplicates another master (from; default the default master) as an independent copy: every layer, smart layer, component, anchor and live treatment, with the same point ids. copy "empty" gives every glyph an empty layer with the donor\'s width. The new master gets its own id and UFO folder; nothing is shared with the donor.',
    args: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'The new master\'s name, such as Condensed' },
        location,
        from: masterRef,
        copy: { enum: ['outlines', 'empty'], description: 'outlines (default): an independent duplicate; empty: empty layers in every glyph' },
        metrics,
        id: { type: 'string', description: 'The new master id; default from the name' },
      },
      required: ['name', 'location'],
      additionalProperties: false,
    },
    effects: { structural: true },
    masters: 'all',
    example: { name: 'Condensed', location: { wdth: 25 }, from: 'Regular', copy: 'outlines' },
    run(font, args, ctx) {
      const donor = args.from != null ? mustMaster(font, args.from, ctx) : defaultMasterOf(font);
      const copy = args.copy ?? 'outlines';
      if (font.masters.some((m) => m.name === args.name)) ctx.fail(`a master is already called ${args.name}; give the new one another name`);
      const id = args.id ?? (font.masters.some((m) => m.id === slug(args.name)) ? freeId(font.masters.map((m) => m.id), `${slug(args.name)}-`) : slug(args.name));
      if (font.masters.some((m) => m.id === id)) ctx.fail(`a master already has the id ${id}`);
      checkTags(font, args.location, ctx, 'addMaster');
      const master = {
        id, name: args.name,
        location: { ...(donor.location ?? {}), ...args.location },
        metrics: { ...clone(donor.metrics ?? {}), ...(args.metrics ?? {}) },
        ...(donor.zones ? { zones: clone(donor.zones) } : {}),
        // Kerning lives on the master: a duplicate starts with the donor's groups and pairs.
        ...(copy === 'outlines' && donor.groups ? { groups: clone(donor.groups) } : {}),
        ...(copy === 'outlines' && donor.kerning ? { kerning: clone(donor.kerning) } : {}),
        ufo: {
          dir: freshDir(font, args.name),
          fontinfo: copy === 'outlines' ? clone(donor.ufo?.fontinfo ?? {}) : {},
          lib: copy === 'outlines' ? clone(donor.ufo?.lib ?? {}) : {},
          layers: copy === 'outlines' ? clone(donor.ufo?.layers ?? []) : [],
          contents: {},
          // Files Stemma does not model (kerning, groups, features, backgrounds) are copied from the donor's folder on save.
          ...(copy === 'outlines' && donor.ufo?.dir ? { copyFrom: donor.ufo.dir } : {}),
        },
      };
      const missing = [], smart = [];
      const glyphs = {};
      for (const [name, g] of Object.entries(font.glyphs)) {
        const from = g.layers[donor.id];
        if (!from) missing.push(name);
        const width = from?.width ?? Object.values(g.layers)[0]?.width ?? 0;
        const layer = copy === 'outlines' && from ? { ...clone(from), masterId: id } : makeLayer(name, id, width);
        const next = { ...g, layers: { ...g.layers, [id]: layer } };
        const sl = g.smartLayers?.[donor.id];
        if (sl?.length && copy === 'outlines') {
          next.smartLayers = { ...g.smartLayers, [id]: sl.map((l) => ({ ...clone(l), masterId: id })) };
          smart.push(name);
        } else if (sl?.length) smart.push(name);
        glyphs[name] = next;
      }
      font.glyphs = glyphs;
      font.masters = [...font.masters, master];
      font.designspace = withAxes(font);
      mustBeValid(font, ctx);
      if (missing.length) ctx.warn('incompleteCoverage', `${missing.length} glyph${missing.length === 1 ? ' has' : 's have'} no ${donor.name} layer, so ${missing.length === 1 ? 'it gets' : 'they get'} an empty one in ${args.name}: ${missing.slice(0, 20).join(', ')}`);
      if (copy === 'empty' && smart.length) ctx.warn('smartLayersEmpty', `${smart.join(', ')} ${smart.length === 1 ? 'is a smart part' : 'are smart parts'}; ${args.name} has no smart layers for ${smart.length === 1 ? 'it' : 'them'} until you draw them`);
      return {
        created: [], master: { id, name: args.name, location: master.location, from: donor.id, copy, dir: master.ufo.dir },
        glyphs: Object.keys(glyphs).length, missing, smartLayers: copy === 'outlines' ? smart : [],
      };
    },
  });

  registry.define({
    name: 'deleteMaster',
    namespace: 'master',
    scope: 'font',
    summary: 'Delete a master and its layer in every glyph. The default master cannot be deleted (make another the default first), nor the last one. Its UFO folder is left on disk.',
    args: { type: 'object', properties: { master: masterRef }, required: ['master'], additionalProperties: false },
    effects: { structural: true, destructive: true },
    masters: 'all',
    example: { master: 'Condensed' },
    run(font, { master }, ctx) {
      const m = mustMaster(font, master, ctx);
      if (font.masters.length === 1) ctx.fail('a font keeps at least one master');
      if (defaultMasterOf(font).id === m.id) ctx.fail(`${m.name} is the default master; make another master the default first (setDefaultMaster)`);
      const followers = (font.designspace?.instances ?? []).filter((i) => i.linkedMaster === m.id);
      if (followers.length) ctx.fail(`instance${followers.length === 1 ? '' : 's'} ${followers.map((i) => i.styleName).join(', ')} follow${followers.length === 1 ? 's' : ''} ${m.name}; unlink ${followers.length === 1 ? 'it' : 'them'} first (setInstance linkedMaster null)`);
      const glyphs = {};
      for (const [name, g] of Object.entries(font.glyphs)) {
        const { [m.id]: _gone, ...layers } = g.layers;
        const next = { ...g, layers };
        if (g.smartLayers?.[m.id]) { const { [m.id]: _s, ...sl } = g.smartLayers; next.smartLayers = sl; }
        glyphs[name] = next;
      }
      font.glyphs = glyphs;
      font.masters = font.masters.filter((x) => x.id !== m.id);
      mustBeValid(font, ctx);
      return { deleted: [], master: { id: m.id, name: m.name } };
    },
  });

  registry.define({
    name: 'setMaster',
    namespace: 'master',
    scope: 'font',
    summary: 'Change a master\'s name, location (design coordinates), vertical metrics or overshoot zones. Metrics and zones move reference lines only: no outline moves. Values not given stay as they are.',
    args: {
      type: 'object',
      properties: { master: masterRef, name: { type: 'string' }, location, metrics, zones },
      required: ['master'],
      additionalProperties: false,
    },
    effects: { idempotent: true },
    masters: 'all',
    example: { master: 'Condensed', metrics: { xHeight: 520 }, zones: { xHeight: 12 } },
    run(font, args, ctx) {
      const m = mustMaster(font, args.master, ctx);
      if (args.name != null && args.name !== m.name && font.masters.some((x) => x.name === args.name)) ctx.fail(`a master is already called ${args.name}`);
      if (args.location) checkTags(font, args.location, ctx, 'setMaster');
      const next = { ...m };
      if (args.name != null) next.name = args.name;
      if (args.location) next.location = { ...(m.location ?? {}), ...args.location };
      if (args.metrics) next.metrics = { ...(m.metrics ?? {}), ...args.metrics };
      if (args.zones) {
        const z = { ...(m.zones ?? {}) };
        for (const [k, v] of Object.entries(args.zones)) { if (v === null) delete z[k]; else z[k] = v; }
        next.zones = z;
      }
      font.masters = font.masters.map((x) => (x.id === m.id ? next : x));
      if (args.location && defaultMasterOf(font).id === m.id) followOrigin(font);
      mustBeValid(font, ctx);
      const changed = ['name', 'location', 'metrics', 'zones'].filter((k) => args[k] !== undefined);
      return { master: { id: m.id, name: next.name, location: next.location, metrics: next.metrics, zones: next.zones ?? null }, changed };
    },
  });

  registry.define({
    name: 'setDefaultMaster',
    namespace: 'master',
    scope: 'font',
    summary: 'Make a master the default (the origin of the designspace). Each axis\' default becomes that master\'s location, in user coordinates through the axis map.',
    args: { type: 'object', properties: { master: masterRef }, required: ['master'], additionalProperties: false },
    effects: { idempotent: true },
    masters: 'all',
    example: { master: 'Condensed' },
    run(font, { master }, ctx) {
      const m = mustMaster(font, master, ctx);
      font.defaultMaster = m.id;
      followOrigin(font);
      mustBeValid(font, ctx);
      return { defaultMaster: m.id, axes: Object.fromEntries(font.designspace.axes.map((a) => [a.tag, a.default])) };
    },
  });

  registry.define({
    name: 'setLocations',
    namespace: 'master',
    scope: 'font',
    summary: 'Move several masters at once, and optionally change the default master, as one change: swapping two masters\' locations passes through no conflict. masters maps a master to its new design location. Instances that follow a master move with it; other instances keep their place.',
    args: {
      type: 'object',
      properties: {
        masters: { type: 'object', additionalProperties: location, description: 'Master id or name -> { tag: design coordinate }' },
        defaultMaster: masterRef,
      },
      required: ['masters'],
      additionalProperties: false,
    },
    effects: { idempotent: true },
    masters: 'all',
    example: { masters: { Regular: { wdth: 25 }, Condensed: { wdth: 100 } }, defaultMaster: 'Condensed' },
    run(font, args, ctx) {
      const byId = new Map();
      for (const [ref, loc] of Object.entries(args.masters)) {
        const m = mustMaster(font, ref, ctx);
        checkTags(font, loc, ctx, 'setLocations');
        byId.set(m.id, loc);
      }
      font.masters = font.masters.map((m) => (byId.has(m.id) ? { ...m, location: { ...(m.location ?? {}), ...byId.get(m.id) } } : m));
      if (args.defaultMaster != null) font.defaultMaster = mustMaster(font, args.defaultMaster, ctx).id;
      if (args.defaultMaster != null || byId.has(defaultMasterOf(font).id)) followOrigin(font);
      mustBeValid(font, ctx);
      return { moved: Object.fromEntries(font.masters.filter((m) => byId.has(m.id)).map((m) => [m.id, m.location])), defaultMaster: defaultMasterOf(font).id };
    },
  });
}
