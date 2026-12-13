// smart namespace: addGlyphAxis, setGlyphAxis, deleteGlyphAxis, addSmartLayer,
// setSmartLayerLocation, deleteSmartLayer (font operations on a part glyph),
// and setComponentValues (a layer operation on a placement).
//
// A part glyph has axes ([{ name, min, max }]) and, in every master, smart
// layers at locations on them; a placement (a component of a part) has values.
// src/core/smart.js draws placements; docs/design/smart-components.md has the
// model. Axis and smart-layer edits change the part in every master at once,
// like structural edits. A glyph object is replaced, never changed in place.

import { clone } from '../core/model.js';
import { isSmart, layerLocation } from '../core/smart.js';
import { mustGlyph } from './util.js';
/** @import { Registry } from '../core/registry.js' */

/** @import { Glyph } from '../core/types.js' */

const glyphName = { type: 'string', format: 'glyph-name', description: 'The part glyph, such as _part.stem' };
const axisName = { type: 'string', description: 'An axis name, such as Height' };
const location = { type: 'object', additionalProperties: { type: 'number' }, description: 'Values by axis name, such as { "Height": 100 }; an axis left out sits where the master layer sits' };

function mustAxis(glyph, name, ctx) {
  const a = (glyph.axes ?? []).find((x) => x.name === name);
  if (!a) return ctx.fail(`${glyph.name} has no axis ${name}. Axes: ${(glyph.axes ?? []).map((x) => x.name).join(', ') || 'none'}`);
  return a;
}

function checkLocation(glyph, loc, ctx) {
  for (const [k, v] of Object.entries(loc)) {
    const a = mustAxis(glyph, k, ctx);
    if (v < a.min || v > a.max) return ctx.fail(`${k} = ${v} is outside the axis range ${a.min} to ${a.max}`);
  }
}

/** Every smart layer's id, across masters. */
const smartIds = (glyph) => [...new Set(Object.values(glyph.smartLayers ?? {}).flatMap((ls) => ls.map((l) => l.smartId)))];

function mustSmartLayer(glyph, id, ctx) {
  if (!smartIds(glyph).includes(id)) return ctx.fail(`${glyph.name} has no smart layer ${id}. Smart layers: ${smartIds(glyph).join(', ') || 'none'}`);
}

/** The same key on both sides of every location and every placement's values: rename or drop an axis. */
function rekey(obj, from, to) {
  if (!obj || !(from in obj)) return obj;
  const out = /** @type {Record<string, any>} */ ({});
  for (const [k, v] of Object.entries(obj)) if (k !== from) out[k] = v; else if (to != null) out[to] = v;
  return Object.keys(out).length ? out : undefined;
}

/** Replace, in every glyph that places `part`, each placement's values with fn(values). */
function mapPlacements(font, part, fn) {
  for (const [name, g] of Object.entries(font.glyphs)) {
    let changed = false;
    const layers = /** @type {Record<string, any>} */ ({});
    for (const [mid, l] of Object.entries(g.layers)) {
      if (!(l.components ?? []).some((c) => c.base === part)) { layers[mid] = l; continue; }
      layers[mid] = { ...l, components: l.components.map((c) => {
        if (c.base !== part) return c;
        const values = fn(c.values);
        changed = true;
        const out = { ...c };
        if (values && Object.keys(values).length) out.values = values; else delete out.values;
        return out;
      }) };
    }
    if (changed) font.glyphs[name] = { ...g, layers };
  }
}

const withLocation = (layer, loc) => {
  const out = { ...layer };
  if (loc && Object.keys(loc).length) out.location = loc; else delete out.location;
  return out;
};

/** @param {Registry} registry */
export function register(registry) {
  registry.define({
    name: 'addGlyphAxis',
    inverse: 'deleteGlyphAxis',
    namespace: 'smart',
    scope: 'font',
    summary: 'Give a part glyph a new axis (a smart component property) with its range. The master layers sit at max on it until a smart layer is added.',
    args: { type: 'object', properties: { glyph: glyphName, name: axisName, min: { type: 'number' }, max: { type: 'number' } }, required: ['glyph', 'name', 'min', 'max'], additionalProperties: false },
    effects: { structural: true },
    masters: 'all',
    example: { glyph: '_part.stem', name: 'Height', min: 0, max: 100 },
    run(font, { glyph, name, min, max }, ctx) {
      const g = mustGlyph(font, glyph, ctx);
      if ((g.axes ?? []).some((a) => a.name === name)) return ctx.fail(`${glyph} already has an axis ${name}`);
      if (!(min < max)) return ctx.fail(`min (${min}) must be less than max (${max})`);
      font.glyphs[glyph] = { ...g, axes: [...(g.axes ?? []), { name, min, max }] };
      return { axes: font.glyphs[glyph].axes };
    },
  });

  registry.define({
    name: 'setGlyphAxis',
    namespace: 'smart',
    scope: 'font',
    summary: 'Rename a part glyph\'s axis or change its range. Locations and placement values follow a rename; values outside a new range are clamped to it.',
    args: { type: 'object', properties: { glyph: glyphName, name: axisName, rename: axisName, min: { type: 'number' }, max: { type: 'number' } }, required: ['glyph', 'name'], additionalProperties: false },
    effects: { structural: true, idempotent: true },
    masters: 'all',
    example: { glyph: '_part.stem', name: 'Height', max: 120 },
    run(font, { glyph, name, rename, min, max }, ctx) {
      const g = mustGlyph(font, glyph, ctx);
      const a = mustAxis(g, name, ctx);
      const to = rename ?? name;
      if (rename && rename !== name && (g.axes ?? []).some((x) => x.name === rename)) return ctx.fail(`${glyph} already has an axis ${rename}`);
      const next = { name: to, min: min ?? a.min, max: max ?? a.max };
      if (!(next.min < next.max)) return ctx.fail(`min (${next.min}) must be less than max (${next.max})`);
      // Where the master layers sit must stay inside the range; smart layers outside it are refused rather than moved.
      const clamp = (v) => Math.min(next.max, Math.max(next.min, v));
      for (const [mid, ls] of Object.entries(g.smartLayers ?? {})) for (const l of ls) {
        const v = layerLocation(g, l, g.layers[mid])[name];
        if (v !== clamp(v)) return ctx.fail(`smart layer ${l.smartId} sits at ${name} = ${v}, outside ${next.min} to ${next.max}; move it first with setSmartLayerLocation`);
      }
      const layers = /** @type {Record<string, any>} */ ({});
      for (const [mid, l] of Object.entries(g.layers)) {
        const own = layerLocation(g, l)[name];
        // A master layer that sat at the old max by default keeps sitting at the (new) max, so write nothing for it.
        const loc = rekey(l.location, name, to);
        layers[mid] = withLocation(l, l.location?.[name] != null ? { ...loc, [to]: clamp(own) } : loc);
      }
      const smartLayers = g.smartLayers && Object.fromEntries(Object.entries(g.smartLayers).map(([mid, ls]) => [mid, ls.map((l) => withLocation(l, rekey(l.location, name, to)))]));
      font.glyphs[glyph] = { ...g, axes: (g.axes ?? []).map((x) => (x === a ? next : x)), layers, ...(smartLayers ? { smartLayers } : {}) };
      let clamped = 0;
      mapPlacements(font, glyph, (values) => {
        const v = rekey(values, name, to);
        if (v?.[to] != null && clamp(v[to]) !== v[to]) { clamped++; return { ...v, [to]: clamp(v[to]) }; }
        return v;
      });
      if (clamped) ctx.warn('valuesClamped', `${clamped} placement value${clamped === 1 ? ' was' : 's were'} clamped to ${next.min} to ${next.max}`);
      return { axis: next };
    },
  });

  registry.define({
    name: 'deleteGlyphAxis',
    aliases: ['removeGlyphAxis'],
    namespace: 'smart',
    scope: 'font',
    summary: 'Remove an axis from a part glyph, and its values from every placement. Refused while a smart layer sits anywhere on it but where the master layer sits.',
    args: { type: 'object', properties: { glyph: glyphName, name: axisName }, required: ['glyph', 'name'], additionalProperties: false },
    effects: { structural: true, destructive: true },
    masters: 'all',
    example: { glyph: '_part.stem', name: 'Height' },
    run(font, { glyph, name }, ctx) {
      const g = mustGlyph(font, glyph, ctx);
      mustAxis(g, name, ctx);
      for (const [mid, ls] of Object.entries(g.smartLayers ?? {})) for (const l of ls) {
        const at = layerLocation(g, l, g.layers[mid])[name], def = layerLocation(g, g.layers[mid])[name];
        if (at !== def) return ctx.fail(`smart layer ${l.smartId} sits at ${name} = ${at}, not at the master's ${def}; remove it or move it first`);
      }
      const axes = (g.axes ?? []).filter((a) => a.name !== name);
      const layers = Object.fromEntries(Object.entries(g.layers).map(([mid, l]) => [mid, withLocation(l, rekey(l.location, name, null))]));
      const next = { ...g, layers };
      if (axes.length) next.axes = axes; else delete next.axes;
      if (g.smartLayers) next.smartLayers = Object.fromEntries(Object.entries(g.smartLayers).map(([mid, ls]) => [mid, ls.map((l) => withLocation(l, rekey(l.location, name, null)))]));
      font.glyphs[glyph] = next;
      mapPlacements(font, glyph, (values) => rekey(values, name, null));
      return { axes };
    },
  });

  registry.define({
    name: 'addSmartLayer',
    inverse: 'deleteSmartLayer',
    namespace: 'smart',
    scope: 'font',
    summary: 'Add a smart layer to a part glyph in every master: a copy of the master layer at a location on its axes, to be reshaped by editing it (address its points as glyph/Master~s2/p1/n4).',
    args: { type: 'object', properties: { glyph: glyphName, location }, required: ['glyph', 'location'], additionalProperties: false },
    effects: { structural: true },
    masters: 'all',
    example: { glyph: '_part.stem', location: { Height: 100 } },
    run(font, { glyph, location: loc }, ctx) {
      const g = mustGlyph(font, glyph, ctx);
      if (!isSmart(g)) return ctx.fail(`${glyph} has no axes; add one first with addGlyphAxis`);
      if (!Object.keys(loc).length) return ctx.fail('give the location on at least one axis');
      checkLocation(g, loc, ctx);
      const used = smartIds(g).map((id) => Number(id.slice(1))).filter(Number.isFinite);
      const smartId = `s${Math.max(0, ...used) + 1}`;
      const smartLayers = { ...(g.smartLayers ?? {}) };
      for (const m of font.masters) {
        const master = g.layers[m.id];
        if (!master) continue;
        const full = { ...layerLocation(g, master), ...loc };
        const clash = (smartLayers[m.id] ?? []).find((l) => glyphAxesEqual(layerLocation(g, l, master), full));
        if (clash || glyphAxesEqual(layerLocation(g, master), full)) return ctx.fail(`a layer of ${glyph} already sits at ${JSON.stringify(full)}${clash ? ` (${clash.smartId})` : ' (the master layer)'}`);
        const copy = clone(master);
        delete copy.location;
        delete copy.treatments;
        smartLayers[m.id] = [...(smartLayers[m.id] ?? []), { ...copy, smartId, masterId: m.id, location: full }];
      }
      font.glyphs[glyph] = { ...g, smartLayers };
      return { created: [smartId], smartId };
    },
  });

  registry.define({
    name: 'setSmartLayerLocation',
    namespace: 'smart',
    scope: 'font',
    summary: 'Move a part glyph\'s smart layer to another location on its axes, in every master.',
    args: { type: 'object', properties: { glyph: glyphName, id: { type: 'string', description: 'The smart layer, such as s2' }, location }, required: ['glyph', 'id', 'location'], additionalProperties: false },
    effects: { structural: true, idempotent: true },
    masters: 'all',
    example: { glyph: '_part.stem', id: 's2', location: { Height: 120 } },
    run(font, { glyph, id, location: loc }, ctx) {
      const g = mustGlyph(font, glyph, ctx);
      mustSmartLayer(g, id, ctx);
      checkLocation(g, loc, ctx);
      const smartLayers = Object.fromEntries(Object.entries(g.smartLayers ?? {}).map(([mid, ls]) => [mid, ls.map((l) => {
        if (l.smartId !== id) return l;
        const full = { ...layerLocation(g, l, g.layers[mid]), ...loc };
        if (ls.some((o) => o !== l && glyphAxesEqual(layerLocation(g, o, g.layers[mid]), full))) return ctx.fail(`another smart layer already sits at ${JSON.stringify(full)}`);
        return { ...l, location: full };
      })]));
      font.glyphs[glyph] = { ...g, smartLayers };
    },
  });

  registry.define({
    name: 'deleteSmartLayer',
    aliases: ['removeSmartLayer'],
    namespace: 'smart',
    scope: 'font',
    summary: 'Remove a smart layer from a part glyph, in every master.',
    args: { type: 'object', properties: { glyph: glyphName, id: { type: 'string', description: 'The smart layer, such as s2' } }, required: ['glyph', 'id'], additionalProperties: false },
    effects: { structural: true, destructive: true },
    masters: 'all',
    example: { glyph: '_part.stem', id: 's2' },
    run(font, { glyph, id }, ctx) {
      const g = mustGlyph(font, glyph, ctx);
      mustSmartLayer(g, id, ctx);
      const smartLayers = /** @type {Record<string, any>} */ ({});
      for (const [mid, ls] of Object.entries(g.smartLayers ?? {})) {
        const keep = ls.filter((l) => l.smartId !== id);
        if (keep.length) smartLayers[mid] = keep;
      }
      /** @type {Glyph} */
      const next = { ...g, smartLayers };
      if (!Object.keys(smartLayers).length) delete next.smartLayers;
      font.glyphs[glyph] = next;
    },
  });

  registry.define({
    name: 'setComponentValues',
    namespace: 'smart',
    summary: 'Set a smart component\'s values on its part\'s axes, such as { "Height": 80 }; null removes a value, so the axis sits at the part\'s default. In this master unless all masters is asked for.',
    args: { type: 'object', properties: { id: { type: 'string', description: 'The component, such as c3' }, values: { type: 'object', additionalProperties: { type: ['number', 'null'] } } }, required: ['id', 'values'], additionalProperties: false },
    effects: { idempotent: true },
    masters: 'local',
    example: { id: 'c3', values: { Height: 80 } },
    run(layer, { id, values }, ctx) {
      const c = (layer.components ?? []).find((x) => x.id === id);
      if (!c) return ctx.fail(`no component ${id} on this layer. Components: ${(layer.components ?? []).map((x) => `${x.id} (${x.base})`).join(', ') || 'none'}`);
      const part = ctx.env.font?.glyphs[c.base];
      if (!ctx.env.font) return ctx.fail('needs the font to read the part glyph; run it through an edit');
      if (!isSmart(part)) return ctx.fail(`${c.base} has no axes, so ${id} is not a smart component`);
      const next = { ...(c.values ?? {}) };
      for (const [k, v] of Object.entries(values)) {
        const a = mustAxis(part, k, ctx);
        if (v === null) { delete next[k]; continue; }
        if (v < a.min || v > a.max) ctx.warn('outsideAxis', `${k} = ${v} is outside ${c.base}'s range ${a.min} to ${a.max}, so the shape is extrapolated`, [id]);
        next[k] = v;
      }
      if (Object.keys(next).length) c.values = next; else delete c.values;
      return { values: c.values ?? {} };
    },
  });
}

function glyphAxesEqual(a, b) {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  return [...keys].every((k) => a[k] === b[k]);
}
