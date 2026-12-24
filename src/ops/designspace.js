// designspace namespace: addAxis, setAxis, deleteAxis, addInstance, setInstance, deleteInstance.
//
// Font operations on the axes and the named instances. An axis has an id apart
// from its tag, and an instance an id apart from its style name, so a retag or
// a rename keeps everything that points at them. Axis ranges and defaults are
// user coordinates; a map turns user into design coordinates. An instance keeps
// each coordinate in the space it was given in, so a mapped value is never
// mapped twice, and it follows a master only when linked to it explicitly.
// Every operation but deleteInstance, which can make none, fails with no change
// when it makes a new fault in the designspace (mustBeValid in master.js). Coordinates follow the designspace
// format 5 spec (fontTools designspaceLib xml.rst, read 12 December 2026).

import {
  axesOf, axisByRef, axisMap, withAxisMap, freeId, userToDesign, designToUser,
  instanceLocation, tagAdvice, rangeAdvice, REGISTERED_AXES,
} from '../core/designspace.js';
import { mustMaster, mustBeValid, withAxes } from './master.js';
import { xmlText, xmlAttr } from './util.js';
/** @import { Registry } from '../core/registry.js' */

const axisRef = { type: 'string', description: 'An axis, by id (axis1) or tag (wdth)' };
const instanceRef = { type: 'string', description: 'An instance, by id (inst1) or style name' };
const map = {
  type: 'array',
  items: { type: 'array', items: { type: 'number' }, minItems: 2, maxItems: 2 },
  description: 'Ordered [user, design] pairs, such as [[50, 200], [100, 400]]: user 50 is design 200. An empty list removes the map',
};
const coords = { type: 'object', additionalProperties: { type: 'number' }, description: 'Coordinates by axis tag' };
const space = { enum: ['user', 'design'], description: 'The space of location: user (default; the values people see, such as Width 50) or design (master coordinates)' };

function mustAxis(font, ref, ctx) {
  const axes = axesOf(font);
  const a = axisByRef(axes, ref);
  if (!a) return ctx.fail(`no axis ${ref}. Axes: ${axes.map((x) => `${x.tag} (${x.id})`).join(', ') || 'none'}`);
  return a;
}

function mustInstance(font, ref, ctx) {
  const list = font.designspace?.instances ?? [];
  const inst = list.find((i) => i.id === ref) ?? list.find((i) => i.styleName === ref);
  if (!inst) return ctx.fail(`no instance ${ref}. Instances: ${list.map((i) => `${i.styleName} (${i.id})`).join(', ') || 'none'}`);
  if (inst.unsupported) return ctx.fail(`instance ${inst.styleName} uses ${inst.unsupported}, which Stemma keeps as written and does not edit`);
  return inst;
}

/**
 * The axes a name in the designspace's text reads as, for each element that has one: a rule's condition the first with
 * that name, or else with that tag (readRules); a place the first with either (readInstance); a variable font every axis with that name (variableFontPlan).
 * @type {Record<string, (axes: any[], name: string) => any[]>}
 */
const READ_AS = {
  condition: (axes, name) => [axes.find((x) => x.name === name) ?? axes.find((x) => x.tag === name)],
  dimension: (axes, name) => [axes.find((x) => x.name === name || x.tag === name)],
  'axis-subset': (axes, name) => axes.filter((x) => x.name === name),
};

/**
 * The designspace's text that names an axis, with its name now, also where it had the tag: a rule's conditions, a
 * variable font's axes, and the places of labels, sources and instances Stemma keeps as written. A name is rewritten
 * only where it reads as this axis alone before and after: two axes may share one, and a name that reads as none is a
 * problem the export lists, where another axis's is not.
 * @param {any} a the axis before @param {any} next the axis after @param {any[]} axes every axis before
 * @returns {(xml: string) => string}
 */
function axisRenamer(a, next, axes) {
  const after = axes.map((x) => (x.id === a.id ? next : x));
  return (xml) => xml.replace(/<(condition|axis-subset|dimension)\b[^>]*>/g, (el, /** @type {string} */ kind) => {
    const reads = (/** @type {any[]} */ list, /** @type {string} */ name) => { const as = READ_AS[kind](list, name); return as.length === 1 && as[0]?.id === a.id; };
    const attr = (/** @type {string} */ _, /** @type {string} */ open, /** @type {string} */ raw) => open + (reads(axes, xmlText(raw)) && reads(after, next.name) ? xmlAttr(next.name) : raw);
    return el.replace(/(\sname\s*=\s*")([^"]*)/, attr).replace(/(\sname\s*=\s*')([^']*)/, attr);
  });
}

function checkMap(pairs, ctx) {
  for (let i = 1; i < pairs.length; i++) {
    if (!(pairs[i][0] > pairs[i - 1][0]) || !(pairs[i][1] > pairs[i - 1][1])) return ctx.fail(`the map must increase in both columns to be invertible; ${JSON.stringify(pairs[i - 1])} then ${JSON.stringify(pairs[i])} does not`);
  }
}

/** A location in the given space as instance coordinates: { tag: { user } } or { tag: { design } }. */
function toCoords(font, loc, sp, ctx, who) {
  const axes = axesOf(font);
  const out = /** @type {Record<string, any>} */ ({});
  for (const [tag, v] of Object.entries(loc ?? {})) {
    if (!axes.some((a) => a.tag === tag)) return ctx.fail(`${who}: ${tag} is not an axis of this font (axes: ${axes.map((a) => a.tag).join(', ') || 'none'})`);
    out[tag] = sp === 'design' ? { design: v } : { user: v };
  }
  return out;
}

/** The instance as the person reads it: user and design location side by side. */
function describeInstance(font, inst) {
  const axes = axesOf(font);
  const design = instanceLocation(font, inst, axes);
  return {
    id: inst.id, styleName: inst.styleName, linkedMaster: inst.linkedMaster ?? null, design,
    user: Object.fromEntries(axes.map((a) => [a.tag, designToUser(a, design[a.tag])])),
  };
}

const dropSource = ({ src, ...rest }) => rest;

/** @param {Registry} registry */
export function register(registry) {
  registry.define({
    name: 'addAxis',
    namespace: 'designspace',
    scope: 'font',
    inverse: 'deleteAxis',
    summary: 'Add an axis. minimum, default and maximum are user coordinates; map gives [user, design] pairs. Every master and instance sits at the axis default until moved. Registered tags (wght, wdth, opsz, ital, slnt) are lowercase; a custom tag is usually uppercase, such as HGHT.',
    args: {
      type: 'object',
      properties: {
        tag: { type: 'string', description: 'Up to four characters, such as wdth or HGHT' },
        name: { type: 'string', description: 'Default: the registered name (Width) or the tag' },
        minimum: { type: 'number' }, default: { type: 'number' }, maximum: { type: 'number' },
        hidden: { type: 'boolean', description: 'Hide the axis in interfaces' },
        map,
      },
      required: ['tag', 'minimum', 'default', 'maximum'],
      additionalProperties: false,
    },
    effects: {},
    masters: 'all',
    example: { tag: 'wdth', minimum: 50, default: 100, maximum: 100, map: [[50, 25], [100, 100]] },
    run(font, args, ctx) {
      const was = { ...font };
      const axes = axesOf(font);
      if (axes.some((a) => a.tag === args.tag)) return ctx.fail(`there is already a ${args.tag} axis`);
      if (args.map) checkMap(args.map, ctx);
      const axis = {
        id: freeId(axes.map((a) => a.id), 'axis'), tag: args.tag, name: args.name ?? REGISTERED_AXES[args.tag] ?? args.tag,
        minimum: args.minimum, default: args.default, maximum: args.maximum, ...(args.hidden ? { hidden: true } : {}),
        inner: withAxisMap('', args.map ?? []),
      };
      const at = userToDesign(axis, axis.default);
      font.designspace = { ...withAxes(font), axes: [...axes, axis] };
      font.masters = font.masters.map((m) => ({ ...m, location: { ...(m.location ?? {}), [axis.tag]: at } }));
      mustBeValid(font, ctx, was);
      for (const advice of [tagAdvice(axis.tag), rangeAdvice(axis)]) if (advice) ctx.warn('axisRegistry', advice);
      return { axis: { id: axis.id, tag: axis.tag, name: axis.name, designDefault: at } };
    },
  });

  registry.define({
    name: 'setAxis',
    namespace: 'designspace',
    scope: 'font',
    summary: 'Change an axis: its tag (masters and instances follow the retag), name, user minimum, default and maximum, visibility or map ([user, design] pairs). Master locations are design coordinates and do not move; the default must still map onto the default master.',
    args: {
      type: 'object',
      properties: {
        axis: axisRef, tag: { type: 'string' }, name: { type: 'string' },
        minimum: { type: 'number' }, default: { type: 'number' }, maximum: { type: 'number' },
        hidden: { type: 'boolean' }, map,
      },
      required: ['axis'],
      additionalProperties: false,
    },
    effects: { idempotent: true },
    masters: 'all',
    example: { axis: 'wdth', map: [[50, 25], [100, 100]] },
    run(font, args, ctx) {
      const was = { ...font };
      const a = mustAxis(font, args.axis, ctx);
      const axes = axesOf(font);
      const tag = args.tag ?? a.tag;
      if (tag !== a.tag && axes.some((x) => x.tag === tag)) return ctx.fail(`there is already a ${tag} axis`);
      if (args.map) checkMap(args.map, ctx);
      const next = {
        ...a, tag, name: args.name ?? (args.tag && a.name === (REGISTERED_AXES[a.tag] ?? a.tag) ? REGISTERED_AXES[tag] ?? tag : a.name),
        minimum: args.minimum ?? a.minimum, default: args.default ?? a.default, maximum: args.maximum ?? a.maximum,
        inner: args.map ? withAxisMap(a.inner ?? '', args.map) : a.inner ?? '',
      };
      if (args.hidden === true) next.hidden = true;
      if (args.hidden === false) delete next.hidden;
      const ds = /** @type {any} */ ({ ...withAxes(font), axes: axes.map((x) => (x.id === a.id ? next : x)) });
      font.designspace = ds;
      if (tag !== a.tag) {
        const retag = (loc) => { if (!loc || !(a.tag in loc)) return loc; const { [a.tag]: v, ...rest } = loc; return { ...rest, [tag]: v }; };
        font.masters = font.masters.map((m) => ({ ...m, location: retag(m.location) }));
        if (ds.intermediates) ds.intermediates = ds.intermediates.map((/** @type {any} */ im) => ({ ...im, location: retag(im.location) }));
      }
      if (tag !== a.tag || next.name !== a.name) {
        const renamed = axisRenamer(a, next, axes);
        for (const k of ['extra', 'extraSources']) if (ds[k]) ds[k] = ds[k].map(renamed);
        if (ds.instances) ds.instances = ds.instances.map((/** @type {any} */ i) => (i.unsupported && i.src ? { ...i, src: renamed(i.src) } : i));
      }
      // Instances are written again: a retag or a rename changes the axis name their locations use.
      if (font.designspace?.instances?.length) {
        font.designspace.instances = font.designspace.instances.map((i) => {
          if (i.unsupported) return i;
          if (tag === a.tag && next.name === a.name) return i;
          const { [a.tag]: c, ...rest } = i.location ?? {};
          return dropSource({ ...i, location: c ? { ...rest, [tag]: c } : rest });
        });
      }
      mustBeValid(font, ctx, was);
      if (tag !== a.tag) for (const advice of [tagAdvice(tag)]) if (advice) ctx.warn('axisRegistry', advice);
      const r = rangeAdvice(next);
      if (r) ctx.warn('axisRegistry', r);
      const pairs = axisMap(next);
      return {
        axis: { id: next.id, tag: next.tag, name: next.name, minimum: next.minimum, default: next.default, maximum: next.maximum, map: pairs },
        // Mapping direction by example: what the user default is in design coordinates.
        example: pairs.length ? `user ${next.default} is design ${userToDesign(next, next.default)}` : 'no map: user and design coordinates are the same',
      };
    },
  });

  registry.define({
    name: 'deleteAxis',
    namespace: 'designspace',
    scope: 'font',
    summary: 'Delete an axis. Every master must sit at its default first, or two masters could collapse onto one location; instances drop their coordinate on it.',
    args: { type: 'object', properties: { axis: axisRef }, required: ['axis'], additionalProperties: false },
    effects: { destructive: true },
    masters: 'all',
    example: { axis: 'HGHT' },
    run(font, args, ctx) {
      const was = { ...font };
      const a = mustAxis(font, args.axis, ctx);
      const at = userToDesign(a, a.default);
      const off = font.masters.filter((m) => m.location?.[a.tag] != null && Math.abs(m.location[a.tag] - at) > 1e-9);
      if (off.length) return ctx.fail(`${off.map((m) => m.name).join(', ')} ${off.length === 1 ? 'sits' : 'sit'} away from the ${a.tag} default (${at}); move ${off.length === 1 ? 'it' : 'them'} there or delete ${off.length === 1 ? 'it' : 'them'} first`);
      const strip = (loc) => { const { [a.tag]: _v, ...rest } = loc ?? {}; return rest; };
      const ds = /** @type {any} */ ({ ...withAxes(font), axes: axesOf(font).filter((x) => x.id !== a.id) });
      font.designspace = ds;
      font.masters = font.masters.map((m) => ({ ...m, location: strip(m.location) }));
      if (ds.intermediates) ds.intermediates = ds.intermediates.map((/** @type {any} */ im) => ({ ...im, location: strip(im.location) }));
      if (font.designspace?.instances?.length) font.designspace.instances = font.designspace.instances.map((i) => (i.unsupported ? i : dropSource({ ...i, location: strip(i.location) })));
      mustBeValid(font, ctx, was);
      return { deleted: [], axis: { id: a.id, tag: a.tag } };
    },
  });

  registry.define({
    name: 'addInstance',
    namespace: 'designspace',
    scope: 'font',
    inverse: 'deleteInstance',
    summary: 'Add a named instance (a style the font exports, such as Condensed at Width 50). It may share its name or location with a master; it stays where it is put unless linkedMaster makes it follow a master. location is in user coordinates unless space is design.',
    args: {
      type: 'object',
      properties: {
        styleName: { type: 'string' }, familyName: { type: 'string' },
        location: coords, space, linkedMaster: { type: 'string', description: 'A master to follow, by id or name' },
      },
      required: ['styleName'],
      additionalProperties: false,
    },
    effects: {},
    masters: 'all',
    example: { styleName: 'Condensed', location: { wdth: 50 } },
    run(font, args, ctx) {
      const was = { ...font };
      const list = font.designspace?.instances ?? [];
      if (list.some((i) => i.styleName === args.styleName && (i.familyName ?? null) === (args.familyName ?? null))) ctx.warn('sameStyleName', `another instance is already called ${args.styleName}; both are kept, told apart by id`);
      if (!args.location && !args.linkedMaster) return ctx.fail('give a location (such as { "wdth": 50 }) or a linkedMaster to follow');
      const inst = {
        id: freeId(list.map((i) => i.id), 'inst'), styleName: args.styleName,
        ...(args.familyName ? { familyName: args.familyName } : {}), attrs: {},
        location: toCoords(font, args.location, args.space ?? 'user', ctx, 'addInstance'), extra: [],
        ...(args.linkedMaster ? { linkedMaster: mustMaster(font, args.linkedMaster, ctx).id } : {}),
      };
      font.designspace = { ...withAxes(font), instances: [...list, inst] };
      mustBeValid(font, ctx, was);
      return { instance: describeInstance(font, inst) };
    },
  });

  registry.define({
    name: 'setInstance',
    namespace: 'designspace',
    scope: 'font',
    summary: 'Change a named instance: its style or family name, its location (user coordinates unless space is design; axes not given keep their value), or the master it follows (linkedMaster; null unlinks it and keeps it where it is now).',
    args: {
      type: 'object',
      properties: {
        instance: instanceRef, styleName: { type: 'string' }, familyName: { type: 'string' },
        location: coords, space, linkedMaster: { type: ['string', 'null'] },
      },
      required: ['instance'],
      additionalProperties: false,
    },
    effects: { idempotent: true },
    masters: 'all',
    example: { instance: 'Condensed', location: { wdth: 50 } },
    run(font, args, ctx) {
      const was = { ...font };
      const inst = mustInstance(font, args.instance, ctx);
      const next = dropSource({ ...inst });
      if (args.styleName != null) next.styleName = args.styleName;
      if (args.familyName != null) next.familyName = args.familyName;
      if (args.linkedMaster === null && inst.linkedMaster) {
        // Unlinking pins the instance where its master is now.
        const at = instanceLocation(font, inst);
        delete next.linkedMaster;
        next.location = Object.fromEntries(Object.entries(at).map(([t, v]) => [t, { design: v }]));
      } else if (args.linkedMaster != null) next.linkedMaster = mustMaster(font, args.linkedMaster, ctx).id;
      if (args.location) {
        if (next.linkedMaster && args.linkedMaster === undefined) return ctx.fail(`${inst.styleName} follows master ${inst.linkedMaster}; unlink it (linkedMaster null) to give it its own location`);
        next.location = { ...(next.location ?? {}), ...toCoords(font, args.location, args.space ?? 'user', ctx, 'setInstance') };
      }
      font.designspace = { ...withAxes(font), instances: (font.designspace?.instances ?? []).map((/** @type {any} */ i) => (i.id === inst.id ? next : i)) };
      mustBeValid(font, ctx, was);
      return { instance: describeInstance(font, next) };
    },
  });

  registry.define({
    name: 'deleteInstance',
    namespace: 'designspace',
    scope: 'font',
    summary: 'Delete a named instance. Masters and other instances are not touched.',
    args: { type: 'object', properties: { instance: instanceRef }, required: ['instance'], additionalProperties: false },
    effects: { destructive: true },
    masters: 'all',
    example: { instance: 'Condensed' },
    run(font, args, ctx) {
      const list = font.designspace?.instances ?? [];
      const inst = list.find((i) => i.id === args.instance) ?? list.find((i) => i.styleName === args.instance);
      if (!inst) return ctx.fail(`no instance ${args.instance}. Instances: ${list.map((i) => `${i.styleName} (${i.id})`).join(', ') || 'none'}`);
      font.designspace = { ...font.designspace, instances: list.filter((i) => i.id !== inst.id) };
      return { deleted: [], instance: { id: inst.id, styleName: inst.styleName } };
    },
  });
}

