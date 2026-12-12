// component namespace: addComponent, moveComponent, setComponentTransform,
// setComponentBinding, deleteComponent, decomposeComponents, convertPathsToComponent.
//
// A component places another glyph (its base) in this one by reference, with a
// UFO transform [xScale, xyScale, yxScale, yScale, xOffset, yOffset]. Editing
// the base changes every glyph that uses it. Operations read other glyphs
// through ctx.env.font.

import { newId, makePath, normalizeStart, componentClosure, componentPaths } from '../core/model.js';
import { valueFor } from './shape.js';
import { resolveLayerBindings } from '../core/bindings.js';
import { isSmart } from '../core/smart.js';
import { glyphNameProblem } from '../core/unicode.js';
import { mustGlyph } from './util.js';

/** Every string inside a value (a treatment's target, say), to see which ids it names. */
const stringsIn = (v) => (typeof v === 'string' ? [v] : v && typeof v === 'object' ? Object.values(v).flatMap(stringsIn) : []);

const transformSchema = { type: 'array', items: { type: 'number' }, minItems: 6, description: '[xScale, xyScale, yxScale, yScale, xOffset, yOffset], as UFO writes it' };
const perMasterNumber = {
  description: 'A number, or one per master keyed by master name',
  anyOf: [{ type: 'number' }, { type: 'object' }],
};

/** A placement that follows an anchor is moved by its anchors; moving it by hand needs it set to manual first. */
function mustBeMovable(c, ctx) {
  if (c.bind?.mode === 'live' && c.bind.anchor) ctx.fail(`${c.id} (${c.base}) follows the ${c.bind.anchor} anchor, so it moves with it; set it to manual first (setComponentBinding id=${c.id} mode=manual) or move the anchor`);
}

function mustComponent(layer, id, ctx) {
  const c = (layer.components ?? []).find((x) => x.id === id);
  if (!c) ctx.fail(`no component ${id} on this layer. Components: ${(layer.components ?? []).map((x) => `${x.id} (${x.base})`).join(', ') || 'none'}`);
  return c;
}

export function register(registry) {
  registry.define({
    name: 'addComponent',
    inverse: 'deleteComponent',
    namespace: 'component',
    summary: 'Place another glyph (base) in this one by reference, offset by x and y (one value or one per master), optionally scaled, or with a full transform. useWidth: true also takes the base\'s advance width.',
    args: {
      type: 'object',
      properties: {
        base: { type: 'string', description: 'The glyph to place, such as A or acutecomb' },
        x: perMasterNumber,
        y: perMasterNumber,
        scale: { type: 'number', description: 'Uniform scale, default 1' },
        transform: transformSchema,
        useWidth: { type: 'boolean', description: 'Also set this layer\'s advance width to the base glyph\'s width in each master' },
        anchor: { type: 'string', description: 'Attach by anchor: put the base\'s _top (for anchor "top") on the top anchor of the nearest earlier component, as in a stacked accent. Replaces x and y.' },
        live: { type: 'boolean', description: 'Keep following: with anchor, the anchors it attaches by; with useWidth, the base\'s width. Default true with anchor, false otherwise. live: false with anchor places it once by the anchor and then leaves it.' },
      },
      required: ['base'],
      additionalProperties: false,
    },
    effects: { structural: true },
    masters: 'all',
    strictMasters: true,
    example: { base: 'acutecomb', x: 120, y: 0 },
    run(layer, args, ctx) {
      const font = ctx.env.font;
      if (!font) ctx.fail('needs the font to check the base glyph; run it through an edit');
      if (!font.glyphs[args.base]) ctx.fail(`no glyph ${args.base} to place. Create it first, or pick one of: ${Object.keys(font.glyphs).slice(0, 30).join(', ')}`);
      if (args.base === layer.glyph || componentClosure(font, args.base).has(layer.glyph)) {
        ctx.fail(`${args.base} contains ${layer.glyph} (directly or through its components), so placing it here would make a loop`);
      }
      if (!font.glyphs[args.base].layers[layer.masterId]) ctx.fail(`${args.base} has no layer in this master`);
      let transform;
      if (args.transform) transform = args.transform.slice(0, 6);
      else {
        const s = args.scale ?? 1;
        const x = args.x === undefined ? 0 : valueFor(args.x, layer, ctx.env, 'x', ctx);
        const y = args.y === undefined ? 0 : valueFor(args.y, layer, ctx.env, 'y', ctx);
        transform = [s, 0, 0, s, x, y];
      }
      const comp = { id: newId(layer, 'c'), base: args.base, transform };
      const live = args.live ?? args.anchor !== undefined;
      if (args.anchor !== undefined) {
        if (args.transform || (args.scale ?? 1) !== 1) ctx.fail('a component attached by anchor is only moved, not scaled; leave out scale and transform');
        if (args.x !== undefined || args.y !== undefined) ctx.fail('a component attached by anchor takes its offset from the anchors; leave out x and y');
        comp.bind = { mode: live ? 'live' : 'manual', anchor: args.anchor };
      }
      if (live && args.useWidth) comp.bind = { ...(comp.bind ?? { mode: 'live' }), width: true };
      (layer.components ??= []).push(comp);
      if (args.useWidth) layer.width = font.glyphs[args.base].layers[layer.masterId].width;
      if (comp.bind?.anchor) {
        // Place it now, even when it is not live: a one-time placement by anchor.
        const probe = { ...layer, components: layer.components.map((c) => (c === comp ? { ...c, bind: { mode: 'live', anchor: comp.bind.anchor } } : c)) };
        const r = resolveLayerBindings(probe, font);
        const problem = r.problems.find((p) => p.id === comp.id);
        if (problem) ctx.fail(`can't attach ${args.base} by its _${args.anchor} anchor: ${problem.reason}`);
        comp.transform = r.layer.components.find((c) => c.id === comp.id).transform.slice();
      }
      return { created: [comp.id] };
    },
  });

  registry.define({
    name: 'moveComponent',
    namespace: 'component',
    summary: 'Move a component by dx and dy.',
    args: { type: 'object', properties: { id: { type: 'string' }, dx: { type: 'number' }, dy: { type: 'number' } }, required: ['id'], additionalProperties: false },
    effects: {},
    masters: 'local',
    example: { id: 'c3', dx: 20, dy: 0 },
    run(layer, { id, dx = 0, dy = 0 }, ctx) {
      const c = mustComponent(layer, id, ctx);
      mustBeMovable(c, ctx);
      c.transform[4] += dx;
      c.transform[5] += dy;
    },
  });

  registry.define({
    name: 'setComponentTransform',
    namespace: 'component',
    summary: 'Set a component\'s whole transform [xScale, xyScale, yxScale, yScale, xOffset, yOffset].',
    args: { type: 'object', properties: { id: { type: 'string' }, transform: transformSchema }, required: ['id', 'transform'], additionalProperties: false },
    effects: { idempotent: true },
    masters: 'local',
    example: { id: 'c3', transform: [1, 0, 0, 1, 120, 0] },
    run(layer, { id, transform }, ctx) {
      const c = mustComponent(layer, id, ctx);
      mustBeMovable(c, ctx);
      c.transform = transform.slice(0, 6);
    },
  });

  registry.define({
    name: 'setComponentBinding',
    namespace: 'component',
    summary: 'Set how a component follows its sources, in every master: live (moves with the anchors it attaches by, and the base\'s width when it took it), manual (stays where it is now and keeps the link), or none (an ordinary placement).',
    args: {
      type: 'object',
      properties: {
        id: { type: 'string' },
        mode: { enum: ['live', 'manual', 'none'] },
        anchor: { type: 'string', description: 'The anchor to attach by, such as top; needed to go live when the component has none yet' },
      },
      required: ['id', 'mode'],
      additionalProperties: false,
    },
    effects: { idempotent: true },
    masters: 'all',
    strictMasters: true,
    example: { id: 'c3', mode: 'manual' },
    run(layer, { id, mode, anchor }, ctx) {
      const c = mustComponent(layer, id, ctx);
      const before = c.bind?.mode ?? 'none';
      if (mode === 'none') { delete c.bind; return { before, after: mode }; }
      const bind = { ...(c.bind ?? {}), mode };
      if (anchor !== undefined) bind.anchor = anchor;
      if (mode === 'live' && !bind.anchor && !bind.width) ctx.fail(`${c.id} (${c.base}) has no anchor to follow; give anchor, such as top`);
      c.bind = bind;
      return { before, after: mode };
    },
  });

  registry.define({
    name: 'deleteComponent',
    aliases: ['removeComponent'],
    namespace: 'component',
    summary: 'Remove a component.',
    args: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'], additionalProperties: false },
    effects: { structural: true, destructive: true },
    masters: 'all',
    strictMasters: true,
    example: { id: 'c3' },
    run(layer, { id }, ctx) {
      mustComponent(layer, id, ctx);
      layer.components = layer.components.filter((c) => c.id !== id);
      if (!layer.components.length) delete layer.components;
    },
  });

  registry.define({
    name: 'decomposeComponents',
    namespace: 'component',
    summary: 'Turn components into ordinary paths (nested components included), all of them or the ids given.',
    args: { type: 'object', properties: { ids: { type: 'array', items: { type: 'string' }, minItems: 1 } }, additionalProperties: false },
    effects: { structural: true },
    masters: 'all',
    strictMasters: true,
    example: { ids: ['c3'] },
    run(layer, { ids }, ctx) {
      const font = ctx.env.font;
      if (!font) ctx.fail('needs the font to read the base glyphs; run it through an edit');
      const all = layer.components ?? [];
      if (ids) for (const id of ids) mustComponent(layer, id, ctx);
      const chosen = all.filter((c) => !ids || ids.includes(c.id));
      if (!chosen.length) { ctx.warn('noComponents', 'this layer has no components to decompose'); return { created: [] }; }
      const created = [];
      for (const comp of chosen) {
        // A mirrored path (an odd number of mirroring transforms, nested ones included)
        // runs the other way; turn it back.
        for (const path of componentPaths({ ...layer, components: [comp] }, font)) {
          let pts = path.points.map((p) => [p.x, p.y, p.kind === 'handle' ? 'o' : p.nodeType ?? 'corner']);
          if (path.mirrored) pts = path.closed ? [pts[0], ...pts.slice(1).reverse()] : pts.reverse();
          const spec = { closed: path.closed, points: pts };
          const made = normalizeStart(makePath(layer, spec));
          layer.paths.push(made);
          created.push(made.id);
        }
      }
      layer.components = all.filter((c) => !chosen.includes(c));
      if (!layer.components.length) delete layer.components;
      return { created };
    },
  });

  registry.define({
    name: 'convertPathsToComponent',
    namespace: 'component',
    scope: 'font',
    summary: 'Move paths of a glyph, by path id and in every master, into a new glyph, and place that glyph where they were, so the shape can be edited once and placed again. The host keeps its width, unicodes and ink; the new glyph has no unicode unless given. Refused when a path is missing in a master, or carries a live treatment or a confirmed stroke-ending tag.',
    args: {
      type: 'object',
      properties: {
        glyph: { type: 'string', description: 'The glyph the paths are in, such as A' },
        paths: { type: 'array', items: { type: 'string' }, minItems: 1, description: 'Path ids, such as ["p1", "p2"]' },
        name: { type: 'string', description: 'The new glyph\'s name, such as _part.A.stems' },
        unicodes: { type: 'array', items: { type: ['integer', 'string'] }, description: 'Unicode values for the new glyph; default none' },
      },
      required: ['glyph', 'paths', 'name'],
      additionalProperties: false,
    },
    effects: { structural: true },
    masters: 'all',
    example: { glyph: 'A', paths: ['p1', 'p2'], name: '_part.A.stems' },
    run(font, { glyph, paths, name, unicodes = [] }, ctx) {
      const host = mustGlyph(font, glyph, ctx);
      const problem = glyphNameProblem(name);
      if (problem) ctx.fail(problem);
      if (font.glyphs[name]) ctx.fail(`${name} already exists; give the new glyph another name`);
      if (new Set(paths).size !== paths.length) ctx.fail(`a path is named twice in ${JSON.stringify(paths)}`);
      if (isSmart(host) || Object.values(host.smartLayers ?? {}).some((l) => l?.length)) ctx.fail(`${glyph} is a smart part; its smart layers would lose these paths. Convert paths of a glyph without glyph axes`);
      // Every id inside the chosen paths: path, point and segment ids, to find what refers to them.
      const owned = new Set();
      const hostLayers = {};
      const newLayers = {};
      for (const m of font.masters) {
        const layer = host.layers[m.id];
        if (!layer) ctx.fail(`${glyph} has no layer in ${m.name}, so its paths can't move there; every master needs them`);
        const chosen = paths.map((id) => layer.paths.find((p) => p.id === id) ?? ctx.fail(`${glyph} has no path ${id} in ${m.name}. Paths there: ${layer.paths.map((p) => p.id).join(', ') || 'none'}. The selection may be out of date, or the masters differ (check)`));
        for (const p of chosen) { owned.add(p.id); for (const q of p.points) { owned.add(q.id); owned.add('s' + q.id.slice(1)); } }
        const live = (layer.treatments ?? []).filter((t) => stringsIn(t.target).some((x) => owned.has(x)));
        if (live.length) ctx.fail(`${live.map((t) => t.id).join(', ')} in ${m.name} ${live.length === 1 ? 'is a live treatment' : 'are live treatments'} on these paths and can't follow them into ${name}; bake or delete ${live.length === 1 ? 'it' : 'them'} first`);
        const { paths: kept, components = [], ...rest } = layer;
        const part = { ...structuredClone(rest), glyph: name, paths: structuredClone(chosen), components: [], anchors: [], treatments: [] };
        // Ids stay as they are (the new glyph has only these paths), and later ids come after them.
        part.seq = layer.seq ?? 0;
        delete part.guides;
        newLayers[m.id] = part;
        const next = { ...layer, paths: kept.filter((p) => !paths.includes(p.id)), components: [...components] };
        next.components.push({ id: newId(next, 'c'), base: name, transform: [1, 0, 0, 1, 0, 0] });
        hostLayers[m.id] = next;
      }
      const tags = (host.anatomy?.endings ?? []).filter((e) => [e.segment, ...(e.nodes ?? [])].some((x) => owned.has(x)));
      if (tags.length) ctx.fail(`${glyph}'s confirmed stroke endings ${tags.map((e) => e.segment).join(', ')} are on these paths; retag them after the change (tagEndings) rather than lose them, so clear those tags first`);
      const cps = unicodes.map((u) => (typeof u === 'number' ? u : parseInt(String(u).replace(/^U\+/i, ''), 16)));
      if (cps.some((u) => !Number.isInteger(u) || u < 0 || u > 0x10ffff)) ctx.fail(`unicodes must be code points such as "0041" or 65, got ${JSON.stringify(unicodes)}`);
      font.glyphs[name] = { name, unicodes: cps, layers: newLayers };
      font.glyphs[glyph] = { ...host, layers: { ...host.layers, ...hostLayers } };
      return { created: [name], placed: Object.fromEntries(Object.entries(hostLayers).map(([mid, l]) => [mid, l.components.at(-1).id])), moved: paths };
    },
  });
}
