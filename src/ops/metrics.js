// metrics namespace: setWidth, setSidebearings.
//
// The left sidebearing is the distance from the origin to the left edge of the
// outline's bounding box (xMin); the right sidebearing is from the right edge
// (xMax) to the advance width. The box is exact: curve extrema count, handles
// that stick out do not.

import { layerBounds, settingsOf } from '../core/model.js';

/** Move everything a layer draws sideways: points, and later components and anchors. */
export function shiftLayer(layer, dx, ctx) {
  if (dx === 0) return;
  for (const path of layer.paths) for (const p of path.points) p.x += dx;
  for (const c of layer.components ?? []) c.transform[4] += dx;
  if (ctx && layer.ufoExtra?.top?.some((raw) => raw.startsWith('<anchor'))) {
    ctx.warn('anchorsNotMoved', 'This glyph has anchors, which Stemma keeps but does not edit yet; they did not move with the outline.');
  }
}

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
      if (left === undefined && right === undefined) ctx.fail('give left, right or both');
      const box = layerBounds(layer, ctx.env?.font);
      if (!box) ctx.fail(`${layer.glyph} draws nothing in this master, so it has no sidebearings; set its width with setWidth`);
      const before = { left: box.xMin, right: layer.width - box.xMax };
      let rsb = before.right;
      if (left !== undefined) {
        // With rounding on, the outline moves by whole grid steps, so an
        // off-grid outline keeps its shape when it is committed.
        const { rounding } = settingsOf(ctx.env?.font).font;
        const raw = left - box.xMin;
        const dx = rounding.enabled ? Math.round(raw / rounding.grid) * rounding.grid : raw;
        shiftLayer(layer, dx, ctx);
        box.xMin += dx; box.xMax += dx;
        layer.width += dx; // keeps the right sidebearing
      }
      if (right !== undefined) rsb = right;
      layer.width = box.xMax + rsb;
      if (layer.width < 0) ctx.warn('negativeWidth', `the advance width is now ${layer.width}`);
      return { before, after: { left: box.xMin, right: rsb }, width: layer.width };
    },
  });
}
