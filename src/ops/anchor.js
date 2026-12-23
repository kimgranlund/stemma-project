// anchor namespace: addAnchor, moveAnchor, setAnchor, renameAnchor,
// deleteAnchor, addMissingAnchors.
//
// An anchor is a named point on a layer ({ id, name, x, y }) that marks
// attach: a base glyph's `top` meets a mark's `_top`. Anchors are layer data,
// so each master has its own positions; adding, renaming and deleting run in
// every master so the masters keep the same set, while moving runs in one
// master. Anchors move with the outline when the left sidebearing changes
// (src/ops/metrics.js) and are addressed by id, never by name.

import { newId, layerBounds, defaultMasterOf } from '../core/model.js';
import { componentsToEdit } from '../core/interpolate.js';
import { valueFor } from './shape.js';
import { perMasterNumber } from './util.js';
/** @import { Registry } from '../core/registry.js' */

function mustAnchor(layer, id, ctx) {
  const a = (layer.anchors ?? []).find((x) => x.id === id);
  if (!a) return ctx.fail(`no anchor ${id} on this layer. Anchors: ${listAnchors(layer) || 'none'}`);
  return a;
}

function listAnchors(layer) {
  return (layer.anchors ?? []).map((a) => `${a.id} (${a.name})`).join(', ');
}

function mustFreeName(layer, name, ctx, except = null) {
  if (!name) return ctx.fail('an anchor needs a name, such as top or _top');
  const other = (layer.anchors ?? []).find((a) => a.name === name && a.id !== except);
  if (other) return ctx.fail(`${layer.glyph} already has an anchor named ${name} (${other.id}); move or rename that one instead`);
}

/**
 * The anchors a glyph is expected to have, with default positions in this
 * master: a letter gets top (at cap height or x-height) and bottom (on the
 * baseline), centred on its ink; a mark gets _top where it attaches and top
 * above its ink for the next mark, or where it sits below the baseline, _bottom
 * and bottom. A glyph with no ink gets none. side: markSide's answer for a mark.
 * @param {any} glyph @param {any} layer @param {any} master @param {any} font @param {'above' | 'below' | null} side
 */
function defaultAnchors(glyph, layer, master, font, side) {
  const box = layerBounds(layer, font);
  if (!box) return [];
  const cx = Math.round((box.xMin + box.xMax) / 2);
  const m = master?.metrics ?? {};
  if (glyph.category === 'Mark') {
    if (side === null) return [];
    if (side === 'below') return [{ name: '_bottom', x: cx, y: m.baseline ?? 0 }, { name: 'bottom', x: cx, y: Math.round(box.yMin) }];
    return [{ name: '_top', x: cx, y: m.xHeight ?? Math.round(box.yMin) }, { name: 'top', x: cx, y: Math.round(box.yMax) }];
  }
  if (glyph.category && glyph.category !== 'Letter') return [];
  const top = glyph.case === 'upper' ? m.capHeight : m.xHeight;
  return [{ name: 'top', x: cx, y: top ?? Math.round(box.yMax) }, { name: 'bottom', x: cx, y: m.baseline ?? 0 }];
}

/**
 * Where a mark attaches: 'above', 'below', or null for one that gets no default anchors. Read once for the glyph, from
 * the first master with ink, the default first, so every layer gets the same anchors.
 * A spacing mark (an Indic vowel sign) gets none: an incoming anchor makes it a mark in GDEF, which is for non-spacing
 * ones (OpenType spec, GDEF, GlyphClassDef, read 19 December 2026). The subcategory a file gives wins over the code point.
 * @param {any} glyph @param {any} font @returns {'above' | 'below' | null}
 */
function markSide(glyph, font) {
  const spacing = glyph.subCategory ? /^spacing/i.test(glyph.subCategory) : /\p{Mc}/u.test(glyph.unicodes?.length ? String.fromCodePoint(glyph.unicodes[0]) : '');
  if (spacing) return null;
  const home = defaultMasterOf(font);
  for (const m of [home, ...font.masters.filter((/** @type {any} */ x) => x !== home)]) {
    const ink = glyph.layers?.[m.id] && layerBounds(glyph.layers[m.id], font);
    if (ink) return ink.yMin + ink.yMax < 2 * (m.metrics?.baseline ?? 0) ? 'below' : 'above';
  }
  return 'above';
}

/** @param {Registry} registry */
export function register(registry) {
  registry.define({
    name: 'addAnchor',
    namespace: 'anchor',
    summary: 'Add a named anchor, such as top or _top, at x and y (one value or one per master). It is added in every master; a name the glyph already uses is refused.',
    args: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'top, bottom, _top (where a mark attaches), ...' },
        x: perMasterNumber,
        y: perMasterNumber,
      },
      required: ['name', 'x', 'y'],
      additionalProperties: false,
    },
    effects: { structural: true },
    masters: 'all',
    strictMasters: true,
    inverse: 'deleteAnchor',
    example: { name: 'top', x: 300, y: 700 },
    run(layer, args, ctx) {
      mustFreeName(layer, args.name, ctx);
      const a = { id: newId(layer, 'a'), name: args.name, x: valueFor(args.x, layer, ctx.env, 'x', ctx), y: valueFor(args.y, layer, ctx.env, 'y', ctx) };
      (layer.anchors ??= []).push(a);
      return { created: [a.id] };
    },
  });

  registry.define({
    name: 'moveAnchor',
    namespace: 'anchor',
    summary: 'Move an anchor by dx and dy in this master.',
    args: { type: 'object', properties: { id: { type: 'string' }, dx: { type: 'number' }, dy: { type: 'number' } }, required: ['id'], additionalProperties: false },
    effects: {},
    masters: 'local',
    example: { id: 'a4', dx: 12, dy: 0 },
    run(layer, { id, dx = 0, dy = 0 }, ctx) {
      const a = mustAnchor(layer, id, ctx);
      a.x += dx;
      a.y += dy;
    },
  });

  registry.define({
    name: 'setAnchor',
    namespace: 'anchor',
    summary: 'Put an anchor at x and y in this master.',
    args: { type: 'object', properties: { id: { type: 'string' }, x: { type: 'number' }, y: { type: 'number' } }, required: ['id'], additionalProperties: false },
    effects: { idempotent: true },
    masters: 'local',
    example: { id: 'a4', x: 300, y: 700 },
    run(layer, { id, x, y }, ctx) {
      const a = mustAnchor(layer, id, ctx);
      if (x === undefined && y === undefined) return ctx.fail('give x, y or both');
      const before = { x: a.x, y: a.y };
      if (x !== undefined) a.x = x;
      if (y !== undefined) a.y = y;
      return { before, after: { x: a.x, y: a.y } };
    },
  });

  registry.define({
    name: 'renameAnchor',
    namespace: 'anchor',
    summary: 'Rename an anchor in every master, keeping its id and position. A name the glyph already uses is refused.',
    args: { type: 'object', properties: { id: { type: 'string' }, name: { type: 'string' } }, required: ['id', 'name'], additionalProperties: false },
    effects: { structural: true },
    masters: 'all',
    strictMasters: true,
    example: { id: 'a4', name: 'top' },
    run(layer, { id, name }, ctx) {
      const a = mustAnchor(layer, id, ctx);
      mustFreeName(layer, name, ctx, id);
      a.name = name;
    },
  });

  registry.define({
    name: 'deleteAnchor',
    namespace: 'anchor',
    summary: 'Delete an anchor in every master.',
    args: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'], additionalProperties: false },
    effects: { structural: true, destructive: true },
    masters: 'all',
    strictMasters: true,
    example: { id: 'a4' },
    run(layer, { id }, ctx) {
      mustAnchor(layer, id, ctx);
      layer.anchors = (layer.anchors ?? []).filter((a) => a.id !== id);
      if (!layer.anchors.length) delete layer.anchors;
    },
  });

  registry.define({
    name: 'addMissingAnchors',
    namespace: 'anchor',
    summary: 'Add the anchors a glyph is expected to have and does not: top and bottom on a letter, _top and top on a mark (_bottom and bottom on one below the baseline), centred on the ink. Anchors already there keep their place.',
    args: { type: 'object', properties: {}, additionalProperties: false },
    effects: { structural: true, idempotent: true },
    masters: 'all',
    strictMasters: true,
    inverse: 'deleteAnchor',
    example: {},
    run(layer, _args, ctx) {
      const font = ctx.env.font;
      if (!font) return ctx.fail('needs the font to read the glyph and its master; run it through an edit');
      const glyph = font.glyphs[/** @type {string} */ (layer.glyph)] ?? { name: layer.glyph };
      const master = font.masters.find((m) => m.id === layer.masterId);
      const have = new Set((layer.anchors ?? []).map((a) => a.name));
      /** @type {string[]} */
      const created = [];
      // A mark attaches by one incoming anchor: where it has another (_ogonek, _center, _top_1), that one stands.
      // Only this operation's own pair for the other side is worth a word: an earlier run gave it to marks below the letter (#601).
      const side = glyph.category === 'Mark' ? markSide(glyph, font) : null;
      const incoming = side && [...have].filter((n) => n.startsWith('_'));
      const [own, other] = side === 'below' ? ['bottom', 'top'] : ['top', 'bottom'];
      if (incoming?.length && !incoming.includes(`_${own}`)) {
        if (incoming.includes(`_${other}`)) {
          const old = [`_${other}`, other].filter((n) => have.has(n)).join(' and ');
          ctx.warn('attachesElsewhere', `${layer.glyph} sits ${side} the baseline but already attaches by _${other}, so no anchor was added. To attach it from ${side}, delete ${old} and run this again`);
        }
        return { created };
      }
      // Centred on the ink as drawn at this layer: components on an intermediate layer as the font draws them there.
      for (const d of defaultAnchors(glyph, layer, master, componentsToEdit(font, ctx.env.target, layer, ctx.fail), side)) {
        if (have.has(d.name)) continue;
        const a = { id: newId(layer, 'a'), name: d.name, x: d.x, y: d.y };
        (layer.anchors ??= []).push(a);
        created.push(a.id);
      }
      return { created };
    },
  });
}
