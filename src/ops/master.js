// master namespace: addMaster, deleteMaster, setMaster, setDefaultMaster, setLocations.
//
// Font operations (scope 'font') on the font's masters. A master's id never
// changes; its name is a label. addMaster makes either an independent duplicate
// of another master (every layer, smart layer, component, anchor and live
// treatment deep-copied, so point ids still match across masters), empty
// layers in every glyph slot, or the blend of the masters at its location
// (the blend interpolate and export draw; issue #196). A metric or zone edit moves reference lines only,
// never artwork. Every operation checks the final designspace
// (src/core/designspace.js) and fails with no change when it is invalid.

import { clone, makeLayer, defaultMasterOf } from '../core/model.js';
import { axesOf, designspaceProblems, designToUser, userToDesign, freeId } from '../core/designspace.js';
import { mastersAt, glyphAt } from '../core/interpolate.js';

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


/** The axes in design coordinates as the variation model takes them, ranges reaching every master (as export reads them). */
/** @param {any} font @returns {{ tag: string, min: number, max: number, default: number }[]} */
function designAxesOf(font) {
  const def = defaultMasterOf(font);
  return axesOf(font).map((/** @type {any} */ a) => {
    const vals = font.masters.map((/** @type {any} */ m) => m.location?.[a.tag]).filter((/** @type {any} */ v) => v != null);
    return { tag: a.tag, min: Math.min(userToDesign(a, a.minimum), ...vals), max: Math.max(userToDesign(a, a.maximum), ...vals), default: def.location?.[a.tag] ?? userToDesign(a, a.default) };
  });
}

/**
 * The blend of the existing masters at a design location, for addMaster copy "interpolate": the masters it
 * draws from and, per glyph, a layer (outlines, anchors, components and width blended; the donor's other
 * fields such as live treatments kept) or the reason it can't be blended. Metrics and kerning blend too.
 * @param {any} font @param {Record<string, number>} location @param {any} donor @param {string} id @param {any} ctx
 */
function blendAt(font, location, donor, id, ctx) {
  const axes = designAxesOf(font);
  for (const a of axes) {
    const v = location[a.tag];
    if (v != null && (v < a.min - 1e-9 || v > a.max + 1e-9)) ctx.fail(`${a.tag} ${v} is outside the axis (${a.min} to ${a.max}, design coordinates); interpolate blends inside it only. Use copy "outlines" to start from one master`);
  }
  const at = Object.fromEntries(axes.map((a) => [a.tag, location[a.tag] ?? a.default]));
  /** @type {{ m: any, w: number }[]} */
  const used = mastersAt(font, at, axes);
  /** @param {(m: any) => number} get */
  const mix = (get) => used.reduce((s, { m, w }) => s + w * get(m), 0);
  /** @type {Record<string, any>} */
  const layers = {};
  /** @type {string[]} */
  const unblended = [];
  for (const [name, g] of Object.entries(font.glyphs)) {
    const r = glyphAt(font, name, at, { axes, used, draw: (l) => l });
    const base = g.layers[donor.id];
    if (r.problem) { unblended.push(`${name} (${r.problem})`); continue; }
    const { paths, anchors, components, width } = /** @type {any} */ (r.layer);
    const round = (/** @type {number} */ x) => Math.round(x * 1000) / 1000;
    layers[name] = {
      ...clone(base ?? makeLayer(name, id, width)), masterId: id, width: round(width),
      paths: paths.map((/** @type {any} */ p) => ({ ...p, points: p.points.map((/** @type {any} */ q) => ({ ...q, x: round(q.x), y: round(q.y) })) })),
      ...(anchors ? { anchors: anchors.map((/** @type {any} */ a) => ({ ...a, x: round(a.x), y: round(a.y) })) } : {}),
      ...(components ? { components } : {}),
    };
  }
  const metricKeys = METRICS.filter((k) => used.every(({ m }) => Number.isFinite(m.metrics?.[k])));
  const metricsAt = Object.fromEntries(metricKeys.map((k) => [k, Math.round(mix((m) => m.metrics[k]))]));
  // Kerning blends record by record when every master holds its kerning in the model with the same groups.
  /** @type {Record<string, Record<string, number>> | null} */
  let kerning = null;
  const sameGroups = used.every(({ m }) => JSON.stringify(m.groups ?? {}) === JSON.stringify(used[0].m.groups ?? {}));
  if (used.every(({ m }) => m.kerning) && sameGroups) {
    /** @type {Record<string, Record<string, number>>} */
    const k = {};
    for (const { m } of used) for (const [l, row] of Object.entries(m.kerning)) for (const r of Object.keys(row)) {
      k[l] ??= {};
      k[l][r] ??= Math.round(mix((x) => Number(x.kerning[l]?.[r] ?? 0)));
    }
    kerning = k;
  }
  return { used, layers, unblended, metrics: metricsAt, kerning, groups: kerning ? clone(used[0].m.groups ?? {}) : null };
}

export function register(registry) {
  registry.define({
    name: 'addMaster',
    namespace: 'master',
    scope: 'font',
    inverse: 'deleteMaster',
    summary: 'Add a master at a location on the existing axes. copy "outlines" (default) duplicates another master (from; default the default master) as an independent copy: every layer, smart layer, component, anchor and live treatment, with the same point ids. copy "empty" gives every glyph an empty layer with the donor\'s width. copy "interpolate" draws each glyph as the existing masters blend at the new location (outlines, anchors, components, widths, vertical metrics and kerning), with the masters\' point ids, so it is compatible from the start; live treatments and smart layers come from the donor, and a glyph that cannot be blended gets the donor\'s layer and a warning. The new master gets its own id and UFO folder; nothing is shared with the donor.',
    args: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'The new master\'s name, such as Condensed' },
        location,
        from: masterRef,
        copy: { enum: ['outlines', 'empty', 'interpolate'], description: 'outlines (default): an independent duplicate; empty: empty layers in every glyph; interpolate: the blend of the masters at the location' },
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
      const blend = copy === 'interpolate' ? blendAt(font, { ...(donor.location ?? {}), ...args.location }, donor, id, ctx) : null;
      const duplicate = copy !== 'empty';
      const master = {
        id, name: args.name,
        location: { ...(donor.location ?? {}), ...args.location },
        metrics: { ...clone(donor.metrics ?? {}), ...(blend?.metrics ?? {}), ...(args.metrics ?? {}) },
        ...(donor.zones ? { zones: clone(donor.zones) } : {}),
        // Kerning lives on the master: a duplicate starts with the donor's groups and pairs.
        ...(blend?.kerning ? { groups: blend.groups, kerning: blend.kerning } : {}),
        ...(!blend?.kerning && duplicate && donor.groups ? { groups: clone(donor.groups) } : {}),
        ...(!blend?.kerning && duplicate && donor.kerning ? { kerning: clone(donor.kerning) } : {}),
        ufo: {
          dir: freshDir(font, args.name),
          fontinfo: duplicate ? clone(donor.ufo?.fontinfo ?? {}) : {},
          lib: duplicate ? clone(donor.ufo?.lib ?? {}) : {},
          layers: duplicate ? clone(donor.ufo?.layers ?? []) : [],
          contents: {},
          // Files Stemma does not model (kerning, groups, features, backgrounds) are copied from the donor's folder on save.
          ...(duplicate && donor.ufo?.dir ? { copyFrom: donor.ufo.dir } : {}),
        },
      };
      const missing = [], smart = [];
      const glyphs = {};
      for (const [name, g] of Object.entries(font.glyphs)) {
        const from = g.layers[donor.id];
        if (!from) missing.push(name);
        const width = from?.width ?? Object.values(g.layers)[0]?.width ?? 0;
        const layer = blend?.layers[name] ?? (duplicate && from ? { ...clone(from), masterId: id } : makeLayer(name, id, width));
        const next = { ...g, layers: { ...g.layers, [id]: layer } };
        const sl = g.smartLayers?.[donor.id];
        if (sl?.length && duplicate) {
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
      if (blend?.unblended.length) ctx.warn('notBlended', `${blend.unblended.length} glyph${blend.unblended.length === 1 ? '' : 's'} could not be blended, so ${blend.unblended.length === 1 ? 'it has' : 'they have'} ${donor.name}'s drawing in ${args.name}: ${blend.unblended.slice(0, 20).join(', ')}`);
      if (blend && !blend.kerning && blend.used.some(({ m }) => m.kerning || m.groups)) ctx.warn('kerningCopied', `kerning was copied from ${donor.name}, not blended: the masters' kerning groups differ or one keeps its kerning only on disk`);
      if (copy === 'empty' && smart.length) ctx.warn('smartLayersEmpty', `${smart.join(', ')} ${smart.length === 1 ? 'is a smart part' : 'are smart parts'}; ${args.name} has no smart layers for ${smart.length === 1 ? 'it' : 'them'} until you draw them`);
      return {
        created: [], master: { id, name: args.name, location: master.location, from: donor.id, copy, dir: master.ufo.dir },
        ...(blend ? { blendedFrom: Object.fromEntries(blend.used.map(({ m, w }) => [m.name, Math.round(w * 1e6) / 1e6])), unblended: blend.unblended } : {}),
        glyphs: Object.keys(glyphs).length, missing, smartLayers: duplicate ? smart : [],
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
