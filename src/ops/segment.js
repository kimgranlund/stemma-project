// segment namespace: lineToCurve, curveToLine, reshapeSegment, splitPath

import { S, validate } from '../core/schema.js';
import { segmentCubic, newId } from '../core/model.js';
import { sub, add, scale, len, norm, dot, lerp } from '../core/geometry.js';
import { mustPoint, mustSegment, resolveT } from './util.js';
import { splitSegmentAt } from '../core/pathEdit.js';
import { fixTypesAfterLine } from './handle.js';
import { breakPathAt } from './path.js';
/** @import { Registry } from '../core/registry.js' */

/** @import { Point } from '../core/types.js' */

/** @param {Registry} registry */
export function register(registry) {
  registry.define({
    name: 'lineToCurve',
    namespace: 'segment',
    summary: 'Turn a line into a curve by inserting handles at one third and two thirds, so the shape does not change (Option-click a line).',
    args: { type: 'object', properties: { segment: S.segment }, required: ['segment'], additionalProperties: false },
    effects: { structural: true },
    masters: 'all',
    example: { segment: 's3' },
    run(layer, { segment }, ctx) {
      const { path, seg } = mustSegment(layer, segment, ctx);
      if (seg.type !== 'line') { ctx.warn('alreadyCurve', `${segment} is already a ${seg.type}`, [segment]); return; }
      const a = path.points[seg.start], b = path.points[seg.end];
      /** @type {Point} */
      const h0 = { id: newId(layer, 'h'), ...lerp(a, b, 1 / 3), kind: 'handle' };
      /** @type {Point} */
      const h1 = { id: newId(layer, 'h'), ...lerp(a, b, 2 / 3), kind: 'handle' };
      const at = seg.end === 0 ? path.points.length : seg.end;
      path.points.splice(at, 0, h0, h1);
      return { created: [h0.id, h1.id] };
    },
  });

  registry.define({
    name: 'curveToLine',
    namespace: 'segment',
    summary: 'Remove both handles of a curve, making it a line.',
    args: { type: 'object', properties: { segment: S.segment }, required: ['segment'], additionalProperties: false },
    effects: { structural: true, destructive: true },
    masters: 'all',
    example: { segment: 's7' },
    run(layer, { segment }, ctx) {
      const { path, seg } = mustSegment(layer, segment, ctx);
      if (seg.type === 'line') { ctx.warn('alreadyLine', `${segment} is already a line`, [segment]); return; }
      const drop = new Set(seg.handles.map((k) => path.points[k].id));
      path.points = path.points.filter((p) => !drop.has(p.id));
      fixTypesAfterLine(layer);
      return { removed: [...drop] };
    },
  });

  registry.define({
    name: 'reshapeSegment',
    namespace: 'segment',
    summary: 'Drag a curve segment. With keepAngles (Option), handle lengths change and angles stay (fullness); without it both handles move by the drag.',
    args: {
      type: 'object',
      properties: { segment: S.segment, dx: S.number, dy: S.number, keepAngles: S.bool },
      required: ['segment', 'dx', 'dy'],
      additionalProperties: false,
    },
    effects: {},
    masters: 'local',
    example: { segment: 's7', dx: 0, dy: 10, keepAngles: true },
    run(layer, { segment, dx, dy, keepAngles = false }, ctx) {
      const { path, seg } = mustSegment(layer, segment, ctx);
      if (seg.type !== 'cubic') return ctx.fail(`${segment} is a ${seg.type}; Option-click a line to make it a curve first`);
      const [p0, h0, h1, p3] = segmentCubic(path, seg);
      const d = { x: dx, y: dy };
      // A point dragged at the middle of a cubic moves 3/4 as far as both handles do.
      const k = 4 / 3;
      if (!keepAngles) {
        Object.assign(h0, add(h0, scale(d, k)));
        Object.assign(h1, add(h1, scale(d, k)));
        return;
      }
      for (const [node, h] of [[p0, h0], [p3, h1]]) {
        const dir = norm(sub(h, node));
        if (len(dir) === 0) continue;
        const l = Math.max(0, len(sub(h, node)) + dot(d, dir) * k);
        Object.assign(h, add(node, scale(dir, l)));
      }
    },
  });

  registry.define({
    name: 'splitPath',
    aliases: ['split'],
    namespace: 'segment',
    summary: 'Insert a node on a segment and break the path there (Knife click on one segment).',
    args: { type: 'object', properties: { segment: S.segment, at: S.at }, required: ['segment'], additionalProperties: false },
    effects: { structural: true },
    masters: 'all',
    example: { segment: 's7', at: { t: 0.5 } },
    // As insertNode: an at with a number that is not finite stays as given, for the check to refuse (#737).
    resolveArgs(layer, args) {
      if (validate(null, args.at).length) return args;
      const hit = (() => { try { return mustSegment(layer, args.segment, { fail: () => { throw new Error(); } }); } catch { return null; } })();
      if (!hit) return args;
      const t = resolveT(segmentCubic(hit.path, hit.seg), args.at, hit.seg.type === 'line');
      return { ...args, at: { t } };
    },
    run(layer, { segment, at }, ctx) {
      const { path, seg } = mustSegment(layer, segment, ctx);
      const t = resolveT(segmentCubic(path, seg), at, seg.type === 'line');
      if (!(t > 0 && t < 1)) return ctx.fail(`t=${t} is outside 0..1`);
      const node = splitSegmentAt(layer, path, seg, t);
      node.nodeType = 'corner';
      const created = breakPathAt(layer, mustPoint(layer, node.id, ctx), ctx);
      return { created: [node.id, ...created] };
    },
  });
}
