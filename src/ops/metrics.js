// metrics namespace: setWidth, setSidebearings, setMetricsKey.
//
// The left sidebearing is the distance from the origin to the left edge of the
// outline's bounding box (xMin); the right sidebearing is from the right edge
// (xMax) to the advance width. The box is exact: curve extrema count, handles
// that stick out do not.

import { layerBounds, settingsOf, masterById, glyphNamed } from '../core/model.js';
import { ruleProblem, resolveSpacing, SPACING_SIDES } from '../core/spacing.js';
import { componentsToEdit } from '../core/interpolate.js';
/** @import { Registry } from '../core/registry.js' */
/** @import { Layer } from '../core/types.js' */

/** Move everything a layer draws sideways: points, components and anchors. */
/** @param {Layer} layer @param {number} dx */
function shiftLayer(layer, dx) {
  if (dx === 0) return;
  for (const path of layer.paths) for (const p of path.points) p.x += dx;
  for (const c of layer.components ?? []) c.transform[4] += dx;
  for (const a of layer.anchors ?? []) a.x += dx;
}

/** @param {Registry} registry */
export function register(registry) {
  registry.define({
    name: 'setWidth',
    namespace: 'metrics',
    summary: 'Set the advance width. The outline stays where it is, so the right sidebearing changes.',
    args: { type: 'object', properties: { width: { type: 'number', minimum: 0 } }, required: ['width'], additionalProperties: false },
    effects: { idempotent: true },
    masters: 'local',
    example: { width: 600 },
    run(layer, { width }) {
      const before = layer.width;
      layer.width = width;
      return { width, before };
    },
  });

  registry.define({
    name: 'setSidebearings',
    namespace: 'metrics',
    summary: 'Set the left sidebearing, the right one, or both. Setting the left moves the outline and keeps the right; setting the right changes the width.',
    args: {
      type: 'object',
      properties: {
        left: { type: 'number', description: 'Left sidebearing in font units (from the origin to the outline)' },
        right: { type: 'number', description: 'Right sidebearing in font units (from the outline to the advance width)' },
      },
      additionalProperties: false,
    },
    effects: { idempotent: true },
    masters: 'local',
    example: { left: 60, right: 60 },
    run(layer, { left, right }, ctx) {
      if (left === undefined && right === undefined) return ctx.fail('give left, right or both');
      // On an intermediate layer the components count as the font draws them there (#251 follow-up).
      const box = layerBounds(layer, componentsToEdit(ctx.env?.font, ctx.env?.target, layer, ctx.fail));
      if (!box) return ctx.fail(`${layer.glyph} draws nothing in this master, so it has no sidebearings; set its width with setWidth`);
      const before = { left: box.xMin, right: layer.width - box.xMax };
      let rsb = before.right;
      if (left !== undefined) {
        // With rounding on, the outline moves by whole grid steps, so an
        // off-grid outline keeps its shape when it is committed.
        const { rounding } = settingsOf(ctx.env?.font).font;
        const raw = left - box.xMin;
        const dx = rounding.enabled ? Math.round(raw / rounding.grid) * rounding.grid : raw;
        shiftLayer(layer, dx);
        box.xMin += dx; box.xMax += dx;
        layer.width += dx; // keeps the right sidebearing
      }
      if (right !== undefined) rsb = right;
      layer.width = box.xMax + rsb;
      if (layer.width < 0) ctx.warn('negativeWidth', `the advance width is now ${layer.width}`);
      return { before, after: { left: box.xMin, right: rsb }, width: layer.width };
    },
  });

  registry.define({
    name: 'setMetricsKey',
    namespace: 'metrics',
    scope: 'font',
    summary: 'Link a sidebearing to another glyph\'s (a spacing link; Glyphs calls it a metrics key): key { glyph: "H", side, factor, offset } makes the target factor × that sidebearing + offset, key { value: 60 } fixes it, key null removes the link. side defaults to the same side; the glyph itself with the other side mirrors it. Without master the link is shared by every master; with master it is that master\'s own and wins over the shared one. The sidebearing itself changes only on a refresh (spacing refresh).',
    args: {
      type: 'object',
      properties: {
        glyph: { type: 'string', format: 'glyph-name', description: 'The glyph whose sidebearing follows, such as O' },
        side: { type: 'string', enum: SPACING_SIDES },
        key: {
          anyOf: [
            { type: 'object', properties: { glyph: { type: 'string' }, side: { type: 'string', enum: SPACING_SIDES }, factor: { type: 'number' }, offset: { type: 'number' } }, required: ['glyph'], additionalProperties: false },
            { type: 'object', properties: { value: { type: 'number' } }, required: ['value'], additionalProperties: false },
            { type: 'null' },
          ],
          description: 'The link, a fixed value, or null to remove it',
        },
        master: { type: 'string', description: 'One master by name: the link is that master\'s own. Default: shared by every master' },
      },
      required: ['glyph', 'side', 'key'],
      additionalProperties: false,
    },
    effects: { idempotent: true },
    masters: 'all',
    example: { glyph: 'O', side: 'left', key: { glyph: 'H', factor: 0.5 } },
    run(font, { glyph, side, key, master }, ctx) {
      const g = glyphNamed(font, glyph);
      if (!g) return ctx.fail(`no glyph ${glyph}`);
      let rule = null;
      if (key) {
        if ('value' in key) rule = { value: key.value };
        else {
          const src = glyphNamed(font, key.glyph);
          if (!src) return ctx.fail(`no glyph ${key.glyph}`);
          if (!src.id) return ctx.fail(`${key.glyph} has no glyph id yet; save or reopen the font first`);
          rule = { glyph: src.id, side: key.side ?? side, ...(key.factor !== undefined ? { factor: key.factor } : {}), ...(key.offset !== undefined ? { offset: key.offset } : {}) };
          if (key.glyph === glyph && rule.side === side) return ctx.fail('a sidebearing cannot follow itself; link the other side (side: "' + (side === 'left' ? 'right' : 'left') + '") to mirror it');
        }
        const problem = ruleProblem(rule);
        if (problem) return ctx.fail(problem);
      }
      let next;
      if (master) {
        const m = masterById(font, master);
        if (!m) return ctx.fail(`no master ${master}; masters: ${font.masters.map((x) => x.name).join(', ')}`);
        const layer = g.layers[m.id];
        if (!layer) return ctx.fail(`${glyph} has no layer in ${m.name}`);
        const keys = /** @type {Record<string, any>} */ ({ ...(layer.metricsKeys ?? {}) });
        if (rule) keys[side] = rule; else delete keys[side];
        const { metricsKeys: _old, ...rest } = layer;
        next = { ...g, layers: { ...g.layers, [m.id]: Object.keys(keys).length ? { ...rest, metricsKeys: keys } : rest } };
      } else {
        const keys = /** @type {Record<string, any>} */ ({ ...(g.metricsKeys ?? {}) });
        if (rule) keys[side] = rule; else delete keys[side];
        const { metricsKeys: _old, ...rest } = g;
        next = Object.keys(keys).length ? { ...rest, metricsKeys: keys } : rest;
      }
      font.glyphs[glyph] = next;
      // A link that closes a loop is refused here, so no refresh ever meets one made in Stemma.
      for (const m of font.masters) {
        const f = resolveSpacing(font, m.id).fields.find((x) => x.glyph === glyph && x.side === side);
        if (f?.status === 'unresolved' && /cycle|cannot follow itself/.test(f.reason ?? '')) return ctx.fail(`${glyph} ${side} would ${(f.reason ?? '').replace(/^cycle: /, 'go round in a loop: ')} in ${m.name}`);
      }
      return { glyph, side, key: key ?? null, master: master ?? null };
    },
  });
}
