// path namespace: openPathAtNode, connectEnds, closePath, setStartNode, reversePath,
// correctDirection, addExtremes, tidyPaths, addPath, deletePath, transformPoints

import { S } from '../core/schema.js';
import {
  findPoint, findPath, segmentsOf, segmentCubic, segmentById, segIdFor, pathRoles, pathDirection,
  makePath, newId, normalizeStart,
} from '../core/model.js';
import { dist, sub, signedTurn, cubicExtrema, reversedPoints } from '../core/geometry.js';
import { mustPoint, replaceBetween, splitSegmentAt } from './util.js';
import { pointsFor } from './shape.js';

/** Break a path at a node. Returns ids created. Shared with segment.split. */
export function breakPathAt(layer, hit, ctx) {
  const { path, index: i, point } = hit;
  if (point.kind !== 'node') ctx.fail(`${point.id} is a handle; break a path at a node`);
  const P = path.points;
  const copy = { ...point, id: newId(layer, 'n'), nodeType: 'corner' };
  point.nodeType = 'corner';
  if (path.closed) {
    path.points = P.slice(i).concat(P.slice(0, i), [copy]);
    path.closed = false;
    return [copy.id];
  }
  if (i === 0 || i === P.length - 1) {
    ctx.warn('alreadyEnd', `${point.id} is already an end of an open path`, [point.id]);
    return [];
  }
  const second = { id: newId(layer, 'p'), closed: false, points: [copy, ...P.slice(i + 1)] };
  path.points = P.slice(0, i + 1);
  const at = layer.paths.indexOf(path);
  layer.paths.splice(at + 1, 0, second);
  return [copy.id, second.id];
}

function reversePoints(path) {
  path.points = reversedPoints(path.points, path.closed);
}

export function register(registry) {
  registry.define({
    name: 'openPathAtNode',
    aliases: ['breakAt'],
    namespace: 'path',
    summary: 'Open a closed path at a node, or split an open path in two there (Shift-Delete).',
    args: { type: 'object', properties: { id: S.id }, required: ['id'], additionalProperties: false },
    effects: { structural: true },
    masters: 'all',
    example: { id: 'n4' },
    run(layer, { id }, ctx) {
      return { created: breakPathAt(layer, mustPoint(layer, id, ctx), ctx) };
    },
  });

  registry.define({
    name: 'closePath',
    namespace: 'path',
    summary: 'Close an open path with a line from its last node to its first; coincident end nodes merge.',
    args: { type: 'object', properties: { path: S.pathId }, required: ['path'], additionalProperties: false },
    effects: { structural: true },
    masters: 'all',
    example: { path: 'p2' },
    run(layer, { path: pathId }, ctx) {
      const hit = findPath(layer, pathId);
      if (!hit) ctx.fail(`no path ${pathId}`);
      const path = hit.path;
      if (path.closed) { ctx.warn('alreadyClosed', `${pathId} is already closed`, [pathId]); return; }
      const P = path.points;
      if (P.length > 2 && dist(P[0], P[P.length - 1]) < 0.5) P.pop();
      path.closed = true;
      normalizeStart(path);
    },
  });

  registry.define({
    name: 'connectEnds',
    namespace: 'path',
    summary: 'Connect two end nodes of open paths with a line, joining the paths (or closing one path).',
    args: { type: 'object', properties: { a: S.id, b: S.id }, required: ['a', 'b'], additionalProperties: false },
    effects: { structural: true },
    masters: 'all',
    example: { a: 'n9', b: 'n12' },
    run(layer, { a, b }, ctx) {
      const A = mustPoint(layer, a, ctx), B = mustPoint(layer, b, ctx);
      for (const h of [A, B]) {
        if (h.path.closed || (h.index !== 0 && h.index !== h.path.points.length - 1)) ctx.fail(`${h.point.id} is not an end of an open path`);
      }
      if (A.path === B.path) {
        const path = A.path;
        if (dist(path.points[0], path.points[path.points.length - 1]) < 0.5) path.points.pop();
        path.closed = true;
        return;
      }
      if (A.index === 0) reversePoints(A.path);
      if (B.index !== 0) reversePoints(B.path);
      const tail = B.path.points;
      const last = A.path.points[A.path.points.length - 1];
      if (dist(last, tail[0]) < 0.5) tail.shift();
      A.path.points = A.path.points.concat(tail);
      layer.paths = layer.paths.filter((p) => p !== B.path);
    },
  });

  registry.define({
    name: 'setStartNode',
    namespace: 'path',
    summary: 'Make a node the start node of its closed path.',
    args: { type: 'object', properties: { id: S.id }, required: ['id'], additionalProperties: false },
    effects: { structural: true, idempotent: true },
    masters: 'all',
    example: { id: 'n4' },
    run(layer, { id }, ctx) {
      const { path, index, point } = mustPoint(layer, id, ctx);
      if (!path.closed) ctx.fail(`${path.id} is open; an open path starts at its first node`);
      if (point.kind !== 'node') ctx.fail(`${id} is a handle`);
      path.points = path.points.slice(index).concat(path.points.slice(0, index));
    },
  });

  registry.define({
    name: 'reversePath',
    namespace: 'path',
    summary: 'Reverse the direction of a path, keeping its start node.',
    args: { type: 'object', properties: { path: S.pathId }, required: ['path'], additionalProperties: false },
    effects: { structural: true },
    masters: 'all',
    example: { path: 'p1' },
    run(layer, { path: pathId }, ctx) {
      const hit = findPath(layer, pathId);
      if (!hit) ctx.fail(`no path ${pathId}`);
      reversePoints(hit.path);
    },
  });

  registry.define({
    name: 'correctDirection',
    namespace: 'path',
    summary: 'Make outer contours run counterclockwise and counters clockwise (Cmd-Shift-R).',
    args: { type: 'object', properties: {}, additionalProperties: false },
    effects: { structural: true, idempotent: true },
    masters: 'all',
    example: {},
    run(layer) {
      const roles = pathRoles(layer);
      const reversed = [];
      layer.paths.forEach((path, i) => {
        if (!path.closed) return;
        const want = roles[i] === 'outer' ? 'counterclockwise' : 'clockwise';
        const dir = pathDirection(path);
        if (dir !== 'undefined' && dir !== want) { reversePoints(path); reversed.push(path.id); }
      });
      return { reversed };
    },
  });

  registry.define({
    name: 'addExtremes',
    inverse: 'deleteNodes',
    namespace: 'path',
    summary: 'Insert nodes at every horizontal and vertical extremum inside curve segments.',
    args: { type: 'object', properties: { paths: { type: 'array', items: S.pathId } }, additionalProperties: false },
    effects: { structural: true },
    masters: 'all',
    example: { paths: ['p1'] },
    run(layer, { paths }) {
      const created = [];
      for (const path of layer.paths) {
        if (paths && !paths.includes(path.id)) continue;
        const segIds = segmentsOf(path).filter((s) => s.type === 'cubic').map((s) => segIdFor(path.points[s.end].id));
        for (const segId of segIds) {
          let hit = segmentById(layer, segId);
          const c = segmentCubic(hit.path, hit.seg);
          const ts = [...cubicExtrema(c, 'x'), ...cubicExtrema(c, 'y')]
            .filter((t) => t > 0.02 && t < 0.98)
            .sort((x, y) => y - x)
            .filter((t, k, arr) => k === 0 || Math.abs(arr[k - 1] - t) > 0.01);
          // Split from the end backward; the left piece keeps the parameterisation scaled by the last split.
          let span = 1;
          let current = segId;
          for (const t of ts) {
            hit = segmentById(layer, current);
            const node = splitSegmentAt(layer, hit.path, hit.seg, t / span);
            created.push(node.id);
            span = t;
            current = segIdFor(node.id);
          }
        }
      }
      return { created };
    },
  });

  registry.define({
    name: 'tidyPaths',
    aliases: ['tidy'],
    namespace: 'path',
    summary: 'Remove duplicate nodes and redundant nodes in the middle of straight lines (Cmd-Shift-T).',
    args: { type: 'object', properties: { paths: { type: 'array', items: S.pathId } }, additionalProperties: false },
    effects: { structural: true, destructive: true },
    masters: 'all',
    example: {},
    run(layer, { paths }) {
      const removed = [];
      for (const path of layer.paths) {
        if (paths && !paths.includes(path.id)) continue;
        let changed = true;
        while (changed) {
          changed = false;
          for (const seg of segmentsOf(path)) {
            const P = path.points;
            const nodeCount = P.filter((p) => p.kind === 'node').length;
            if (nodeCount <= 2) break;
            // Duplicate: a zero-length line.
            if (seg.type === 'line' && dist(P[seg.start], P[seg.end]) < 0.01) {
              removed.push(P[seg.end].id);
              path.points = P.filter((_, k) => k !== seg.end);
              normalizeStart(path);
              changed = true;
              break;
            }
            // Redundant: a node between two collinear lines.
            const next = segmentsOf(path).find((s) => s.start === seg.end);
            if (seg.type === 'line' && next?.type === 'line') {
              const turn = signedTurn(sub(P[seg.end], P[seg.start]), sub(P[next.end], P[seg.end]));
              if (Math.abs(turn) < 0.1) {
                removed.push(P[seg.end].id);
                replaceBetween(path, seg.start, next.end, []);
                changed = true;
                break;
              }
            }
          }
        }
      }
      return { removed };
    },
  });

  registry.define({
    name: 'addPath',
    inverse: 'deletePath',
    namespace: 'path',
    summary: 'Add a path from a list of [x, y, type] points, where type is corner, smooth, tangent, g2, or o for a handle. Like every structural edit it runs in every master, with the same ids; x and y may be one number or one per master ({ "Light": 40, "Bold": 110 }). A step that names one master adds the path there only.',
    args: {
      type: 'object',
      properties: {
        points: { type: 'array', minItems: 2, items: { type: 'array' } },
        closed: S.bool,
      },
      required: ['points'],
      additionalProperties: false,
    },
    effects: { structural: true },
    masters: 'all',
    example: { points: [[100, 0], [200, 0], [200, 100], [100, 100]], closed: true },
    run(layer, { points, closed = true }, ctx) {
      const path = normalizeStart(makePath(layer, { closed, points: pointsFor(points, layer, ctx.env, ctx) }));
      layer.paths.push(path);
      return { created: [path.id] };
    },
  });

  registry.define({
    name: 'deletePath',
    namespace: 'path',
    summary: 'Delete a whole path.',
    args: { type: 'object', properties: { path: S.pathId }, required: ['path'], additionalProperties: false },
    effects: { structural: true, destructive: true },
    masters: 'all',
    example: { path: 'p2' },
    run(layer, { path: pathId }, ctx) {
      if (!findPath(layer, pathId)) ctx.fail(`no path ${pathId}`);
      layer.paths = layer.paths.filter((p) => p.id !== pathId);
    },
  });

  registry.define({
    name: 'transformPoints',
    aliases: ['transform'],
    namespace: 'path',
    summary: 'Apply an affine matrix [a, b, c, d, e, f] (x\' = a x + c y + e, y\' = b x + d y + f) to points, or to the whole layer.',
    args: {
      type: 'object',
      properties: { ids: S.ids, matrix: { type: 'array', items: { type: 'number' }, minItems: 6 } },
      required: ['matrix'],
      additionalProperties: false,
    },
    effects: {},
    masters: 'local',
    example: { ids: ['n1', 'n2'], matrix: [1, 0, 0, 1, 10, 0] },
    run(layer, { ids, matrix }) {
      const [a, b, c, d, e, f] = matrix;
      const set = ids ? new Set(ids) : null;
      for (const path of layer.paths) {
        for (const p of path.points) {
          if (set && !set.has(p.id)) continue;
          const { x, y } = p;
          p.x = a * x + c * y + e;
          p.y = b * x + d * y + f;
        }
      }
    },
  });
}

export { findPoint };
