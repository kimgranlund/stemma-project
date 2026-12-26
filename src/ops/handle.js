// handle namespace: moveHandle, balanceHandles, setTension, deleteHandles, addHandle

import { S } from '../core/schema.js';
import { segmentCubic, segmentsAtNode, newId } from '../core/model.js';
import { sub, add, scale, len, norm, dot, dist, lerp, tunni } from '../core/geometry.js';
import { mustPoint, mustSegment, handleOwner, nodeSides, enforceNode, setHandleLength, snap45, solveG2 } from './util.js';
/** @import { Registry } from '../core/registry.js' */

/** @param {Registry} registry */
export function register(registry) {
  registry.define({
    name: 'moveHandle',
    namespace: 'handle',
    summary: 'Move a handle to x, y (or by dx, dy). The node constraint then fixes the opposite handle: smooth rotates it to stay collinear, keeping its length.',
    args: {
      type: 'object',
      properties: {
        id: S.id,
        x: S.number, y: S.number, dx: S.number, dy: S.number,
        keepAngle: { type: 'boolean', description: 'Option: change only the length' },
        mirror: { type: 'boolean', description: 'Ctrl-Opt on a smooth node: the opposite handle mirrors length and angle' },
        snap: { type: 'boolean', description: 'Shift: snap to 0, 45 or 90 degrees from the node' },
      },
      required: ['id'],
      additionalProperties: false,
    },
    effects: {},
    masters: 'local',
    example: { id: 'h5', dx: 12, dy: 0 },
    run(layer, args, ctx) {
      const { path, index } = mustPoint(layer, args.id, ctx);
      const P = path.points;
      const h = P[index];
      if (h.kind !== 'handle') return ctx.fail(`${args.id} is a node; use moveNodes to move nodes`);
      const own = handleOwner(path, index);
      if (!own) return ctx.fail(`${args.id} belongs to no segment`);
      const node = P[own.nodeIndex];
      let target = args.x !== undefined && args.y !== undefined ? { x: args.x, y: args.y } : { x: h.x + (args.dx ?? 0), y: h.y + (args.dy ?? 0) };
      let v = sub(target, node);
      if (args.snap) v = snap45(v);
      if (args.keepAngle) {
        const dir = norm(sub(h, node));
        if (len(dir) > 0) v = scale(dir, Math.max(0, dot(v, dir)));
      }
      const sides = nodeSides(path, own.nodeIndex);
      const other = own.side === 'in' ? sides.out : sides.in;
      // A tangent node's handle slides along the line's extension only.
      if (node.nodeType !== 'corner' && other?.line !== undefined) {
        const dir = norm(sub(node, P[other.line]));
        v = scale(dir, Math.max(0, dot(v, dir)));
      }
      Object.assign(h, add(node, v));
      if (node.nodeType !== 'corner' && other?.handle !== undefined) {
        const oh = P[other.handle];
        if (args.mirror) Object.assign(oh, sub(node, v));
        else enforceNode(path, own.nodeIndex, own.side);
        if (node.nodeType === 'g2') solveG2(path, own.nodeIndex);
      }
      return { moved: [h.id] };
    },
  });

  registry.define({
    name: 'balanceHandles',
    namespace: 'handle',
    summary: 'Set both handle tensions of each curve segment to their mean, without moving nodes (⌘K: Balance handles).',
    args: { type: 'object', properties: { segments: S.segments }, required: ['segments'], additionalProperties: false },
    effects: { idempotent: true },
    masters: 'local',
    example: { segments: ['s7', 's11'] },
    run(layer, { segments }, ctx) {
      const done = [];
      for (const segId of segments) {
        const { path, seg } = mustSegment(layer, segId, ctx);
        if (seg.type !== 'cubic') { ctx.warn('notACurve', `${segId} is a ${seg.type}`, [segId]); continue; }
        const c = segmentCubic(path, seg);
        const tn = tunni(c);
        if (!tn) { ctx.warn('noTunni', `${segId} has no Tunni point (S-curve or parallel handles)`, [segId]); continue; }
        const mean = (tn.t1 + tn.t2) / 2;
        setHandleLength(c[0], c[1], mean * dist(c[0], tn.point));
        setHandleLength(c[3], c[2], mean * dist(c[3], tn.point));
        done.push(segId);
      }
      return { balanced: done };
    },
  });

  registry.define({
    name: 'setTension',
    namespace: 'handle',
    summary: 'Set the handle tension (Tunni ratio) of curve segments, keeping nodes and handle angles. "Rounder" sets it toward 0.55, a circle; "squarer" raises it toward 0.75; "flatter" lowers it toward 0.45.',
    args: {
      type: 'object',
      properties: { segments: S.segments, tension: { type: 'number', minimum: 0.05, maximum: 1 } },
      required: ['segments', 'tension'],
      additionalProperties: false,
    },
    effects: { idempotent: true },
    masters: 'local',
    example: { segments: ['s7'], tension: 0.72 },
    run(layer, { segments, tension }, ctx) {
      for (const segId of segments) {
        const { path, seg } = mustSegment(layer, segId, ctx);
        if (seg.type !== 'cubic') { ctx.warn('notACurve', `${segId} is a ${seg.type}`, [segId]); continue; }
        const c = segmentCubic(path, seg);
        const tn = tunni(c);
        if (!tn) { ctx.warn('noTunni', `${segId} has no Tunni point`, [segId]); continue; }
        setHandleLength(c[0], c[1], tension * dist(c[0], tn.point));
        setHandleLength(c[3], c[2], tension * dist(c[3], tn.point));
      }
    },
  });

  registry.define({
    name: 'deleteHandles',
    aliases: [{ name: 'retract', args: { handleIds: 'ids' } }],
    namespace: 'handle',
    summary: 'Retract handles onto their nodes. A curve whose two handles are both retracted becomes a line.',
    args: { type: 'object', properties: { ids: S.ids }, required: ['ids'], additionalProperties: false },
    effects: { structural: true },
    masters: 'all',
    example: { ids: ['h5'] },
    run(layer, { ids: handleIds }, ctx) {
      const toLine = [];
      for (const id of handleIds) {
        const { path, index } = mustPoint(layer, id, ctx);
        if (path.points[index].kind !== 'handle') { ctx.warn('notAHandle', `${id} is a node`, [id]); continue; }
        const own = handleOwner(path, index);
        Object.assign(path.points[index], { x: path.points[own.nodeIndex].x, y: path.points[own.nodeIndex].y });
        const [a, b] = own.seg.handles.map((k) => path.points[k]);
        const [s, e] = [path.points[own.seg.start], path.points[own.seg.end]];
        if (dist(a, s) < 0.01 && dist(b, e) < 0.01) toLine.push([path, a.id, b.id]);
      }
      for (const [path, a, b] of toLine) path.points = path.points.filter((p) => p.id !== a && p.id !== b);
      fixTypesAfterLine(layer);
      return { lines: toLine.length };
    },
  });

  registry.define({
    name: 'addHandle',
    inverse: 'deleteHandles',
    aliases: [{ name: 'pullOut', args: { nodeId: 'id' } }],
    namespace: 'handle',
    summary: 'Pull a handle out of a node on one side. On a line, this turns the line into a curve first.',
    args: {
      type: 'object',
      properties: { id: S.id, side: { enum: ['in', 'out'] }, x: S.number, y: S.number },
      required: ['id', 'side'],
      additionalProperties: false,
    },
    effects: { structural: true },
    masters: 'all',
    example: { id: 'n4', side: 'out', x: 320, y: 500 },
    run(layer, { id: nodeId, side, x, y }, ctx) {
      const { path, index } = mustPoint(layer, nodeId, ctx);
      const { incoming, outgoing } = segmentsAtNode(path, index);
      const seg = side === 'in' ? incoming : outgoing;
      if (!seg) return ctx.fail(`${nodeId} has no ${side === 'in' ? 'incoming' : 'outgoing'} segment`);
      const P = path.points;
      let h;
      if (seg.type === 'line') {
        const a = P[seg.start], b = P[seg.end];
        const h0 = { id: newId(layer, 'h'), ...lerp(a, b, 1 / 3), kind: 'handle' };
        const h1 = { id: newId(layer, 'h'), ...lerp(a, b, 2 / 3), kind: 'handle' };
        insertHandles(path, seg, [h0, h1]);
        // Retract the far handle onto its node so only the pulled one shows.
        const far = side === 'out' ? h1 : h0;
        Object.assign(far, side === 'out' ? { x: b.x, y: b.y } : { x: a.x, y: a.y });
        h = side === 'out' ? h0 : h1;
      } else {
        h = P[side === 'out' ? seg.handles[0] : seg.handles[1]];
      }
      if (x !== undefined && y !== undefined) Object.assign(h, { x, y });
      return { handle: h.id };
    },
  });
}

function insertHandles(path, seg, handles) {
  const at = seg.end === 0 ? path.points.length : seg.end;
  path.points.splice(at, 0, ...handles);
}

/** After a curve becomes a line, smooth nodes between two lines become corners. */
export function fixTypesAfterLine(layer) {
  for (const path of layer.paths) {
    path.points.forEach((p, i) => {
      if (p.kind !== 'node' || p.nodeType === 'corner') return;
      const s = nodeSides(path, i);
      if (s.in?.handle === undefined && s.out?.handle === undefined) p.nodeType = 'corner';
      else if (s.in?.handle === undefined || s.out?.handle === undefined) { if (p.nodeType === 'smooth') p.nodeType = 'tangent'; }
    });
  }
}
