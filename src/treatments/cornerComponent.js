// The corner profile: a designer-drawn open path fitted to a corner, live.
//
// The profile lives in its own glyph (a source, not exported): one open path
// per master, drawn around the glyph's origin, which is the pivot that lands
// on the host corner. Its first node is the entry, its last the exit.
//
//        source glyph (pivot at 0,0)             host corner C
//
//        entry ●╮                         ───────────●E'╮
//               ╰─╮                                     ╰─╮
//                 ●── exit                                 ●X'
//                 ┊                                        │
//                 ●  pivot                                 │
//
// Fitting, in order: move the pivot to C; scale by scaleX and scaleY in the
// source's own frame; rotate so the entry points back along the incoming side
// and the exit along the outgoing side (fit 'entry' aligns the entry exactly,
// 'exit' the exit, 'shared' splits the angular error equally between them);
// then project each endpoint onto its side and move its neighbouring handle
// with it, so a smooth join stays tangent. The corner node is replaced by the
// profile; the sides end at the projected endpoints.
//
// Many hosts can share one profile and each keeps its own scale. Editing the
// profile redraws every live host: liveLayer keys its cache on the profile's
// layer as well as the host's (deps below).
//
// Refused, with the reason: a closed, missing or ambiguous source (not exactly
// one open path), coincident endpoints, a curved host side, a profile drawn
// for the other hand of corner (mirror: true flips it), an endpoint that lands
// behind the corner (reversed traversal: reverse: true runs the source the
// other way, never silently) and an endpoint past the end of its side.

import { findPoint, segmentsAtNode, segmentCubic, newId } from '../core/model.js';
import { sub, add, scale, dot, cross, len, unitTangentIn, unitTangentOut } from '../core/geometry.js';

const FITS = ['entry', 'exit', 'shared'];

export const cornerComponent = {
  id: 'cornerComponent',
  label: 'Corner components',
  targetKind: 'corner',
  summary: 'Fit a shared, designer-drawn open path to a corner; editing the profile redraws every corner that uses it.',
  appliesTo: 'corners with straight sides, inside or outside',
  params: {
    type: 'object',
    properties: {
      source: { type: 'string', description: 'The profile glyph (by name in a request; stored by glyph id): one open path per master, pivot at its origin' },
      scaleX: { type: 'number', exclusiveMinimum: 0, description: 'Horizontal scale in the profile\'s own frame (default 1)' },
      scaleY: { type: 'number', exclusiveMinimum: 0, description: 'Vertical scale in the profile\'s own frame (default 1)' },
      fit: { type: 'string', enum: FITS, description: 'entry: the entry lies exactly along the incoming side; exit: the exit along the outgoing side; shared: both miss by half the angle' },
      pivot: { type: 'object', properties: { x: { type: 'number' }, y: { type: 'number' } }, additionalProperties: false, description: 'The point of the profile that lands on the corner (default 0, 0)' },
      reverse: { type: 'boolean', description: 'Run the profile from its last node to its first' },
      mirror: { type: 'boolean', description: 'Flip the profile, for a corner of the other hand' },
    },
    required: ['source'],
    additionalProperties: false,
  },
  plan,
  apply,
  deps,
};

// ------------------------------------------------------------ the source

const idMaps = new WeakMap();

/** The source glyph's layer in a master (env's by default): by glyph id, then by name. */
function sourceLayer(env, source, masterId = env?.master?.id) {
  const glyphs = env?.glyphs;
  if (!glyphs || !source) return null;
  let byId = idMaps.get(glyphs);
  if (!byId) { byId = new Map(Object.values(glyphs).filter((g) => g.id).map((g) => [g.id, g])); idMaps.set(glyphs, byId); }
  const g = byId.get(source) ?? glyphs[source];
  return g ? { glyph: g, layer: g.layers[masterId] ?? null } : null;
}

/** What a placement depends on besides its host: the profile's layer (layers are immutable, so identity is the revision). */
function deps(params, env) {
  const s = sourceLayer(env, params.source);
  return [s?.layer ?? null];
}

/** The profile's one open path as plain points, reversed if asked. { points } or { reason }. */
function profilePoints(env, params, hostGlyph, masterId) {
  const s = sourceLayer(env, params.source, masterId ?? env?.master?.id);
  if (!s) return { reason: `no profile glyph ${params.source}` };
  const name = s.glyph.name;
  if (hostGlyph && name === hostGlyph) return { reason: `${name} cannot be its own profile` };
  if (!s.layer) return { reason: `profile ${name} has no layer in master ${env.master?.name ?? env.master?.id}` };
  if (s.layer.treatments?.some((t) => t.type === 'cornerComponent')) return { reason: `profile ${name} carries corner components itself; a profile must be drawn plainly (no recursive references)` };
  const open = s.layer.paths.filter((p) => !p.closed);
  if (s.layer.paths.length !== 1 || open.length !== 1) {
    return { reason: `profile ${name} needs exactly one open path in ${env.master?.name ?? 'this master'}; it has ${s.layer.paths.length} path${s.layer.paths.length === 1 ? '' : 's'}, ${open.length} open` };
  }
  let pts = open[0].points.map((p) => ({ x: p.x, y: p.y, kind: p.kind, nodeType: p.nodeType }));
  if (params.reverse) pts = pts.reverse();
  if (pts[0].kind !== 'node' || pts[pts.length - 1].kind !== 'node' || pts.length < 2) return { reason: `profile ${name}'s path does not start and end on nodes` };
  return { points: pts, name };
}

// ------------------------------------------------------------ fitting

function cornerAt(layer, nodeId) {
  const hit = findPoint(layer, nodeId);
  if (!hit || hit.point.kind !== 'node') return { reason: `${nodeId} is not a node on this outline` };
  const { incoming, outgoing } = segmentsAtNode(hit.path, hit.index);
  if (!incoming || !outgoing) return { reason: `${nodeId} is the end of an open path, not a corner` };
  if (incoming.type !== 'line' || outgoing.type !== 'line') return { reason: `${nodeId} has a curved side; corner components fit straight sides only so far` };
  const cin = segmentCubic(hit.path, incoming), cout = segmentCubic(hit.path, outgoing);
  const din = unitTangentIn(cin), dout = unitTangentOut(cout);
  if (!din || !dout) return { reason: `${nodeId} sits on a zero-length side` };
  return { hit, C: { x: hit.point.x, y: hit.point.y }, e1: scale(din, -1), e2: dout, lenIn: len(sub(cin[3], cin[0])), lenOut: len(sub(cout[3], cout[0])) };
}

const angleOf = (v) => Math.atan2(v.y, v.x);
const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));
const rot = (v, a) => ({ x: v.x * Math.cos(a) - v.y * Math.sin(a), y: v.x * Math.sin(a) + v.y * Math.cos(a) });

/** The fitted profile at a corner: points in layer space, endpoints on their sides. { points } or { reason }. */
function fit(g, src, params) {
  const pivot = params.pivot ?? { x: 0, y: 0 };
  const sx = params.scaleX ?? 1, sy = params.scaleY ?? 1;
  let q = src.points.map((p) => ({ ...p, x: (p.x - pivot.x) * sx, y: (p.y - pivot.y) * sy }));
  const last = q.length - 1;
  if (len(q[0]) < 1e-6 || len(q[last]) < 1e-6 || len(sub(q[0], q[last])) < 1e-6) return { reason: `profile ${src.name}'s endpoints coincide with each other or with its pivot` };
  // Handedness: the turn from entry to exit must match the corner's, unless mirrored on purpose.
  const hostHand = Math.sign(cross(g.e1, g.e2));
  if (params.mirror) q = q.map((p) => ({ ...p, y: -p.y }));
  const srcHand = Math.sign(cross(q[0], q[last]));
  if (hostHand === 0) return { reason: 'the corner is straight' };
  if (srcHand !== hostHand) return { reason: `profile ${src.name} is drawn for a corner of the other hand${params.mirror ? ' once mirrored' : ''}; set mirror: ${!params.mirror}` };
  const thE = wrap(angleOf(g.e1) - angleOf(q[0])), thX = wrap(angleOf(g.e2) - angleOf(q[last]));
  const mode = params.fit ?? 'shared';
  const th = mode === 'entry' ? thE : mode === 'exit' ? thX : thE + wrap(thX - thE) / 2;
  const P = q.map((p) => ({ ...p, ...add(g.C, rot(p, th)) }));
  // Project the endpoints onto their sides; their handles move with them.
  const dE = dot(sub(P[0], g.C), g.e1), dX = dot(sub(P[last], g.C), g.e2);
  if (!(dE > 1e-6) || !(dX > 1e-6)) return { reason: `profile ${src.name} runs the wrong way round this corner (an endpoint lands behind it); set reverse: ${!params.reverse} to run it the other way` };
  if (dE > g.lenIn * 0.98) return { reason: `profile ${src.name} reaches ${round(dE)}u along the incoming side, which is ${round(g.lenIn)}u long` };
  if (dX > g.lenOut * 0.98) return { reason: `profile ${src.name} reaches ${round(dX)}u along the outgoing side, which is ${round(g.lenOut)}u long` };
  const shift = (i, j, target) => {
    const d = sub(target, P[i]);
    P[i] = { ...P[i], ...target };
    if (P[j]?.kind === 'handle') P[j] = { ...P[j], ...add(P[j], d) };
  };
  shift(0, 1, add(g.C, scale(g.e1, dE)));
  shift(last, last - 1, add(g.C, scale(g.e2, dX)));
  return { points: P, entry: dE, exit: dX, angle: th * 180 / Math.PI };
}

/**
 * Check one corner and fit the profile. Changes nothing.
 * env: { master: { id, name }, glyphs } (treatmentEnv fills glyphs in).
 */
function plan(layer, nodeId, params = {}, env = {}) {
  const src = profilePoints(env, params, layer.glyph, layer.masterId);
  if (src.reason) return { ok: false, reason: src.reason };
  const g = cornerAt(layer, nodeId);
  if (g.reason) return { ok: false, reason: g.reason };
  const f = fit(g, src, params);
  if (f.reason) return { ok: false, reason: f.reason };
  return { ok: true, src, params, entry: f.entry, exit: f.exit, angle: f.angle, source: src.name };
}

/** Splice the fitted profile into a draft layer in place of the corner. The entry node keeps the corner's id. */
function apply(draft, nodeId, r) {
  const g = cornerAt(draft, nodeId);
  if (g.reason) return { ok: false, reason: g.reason };
  // A neighbouring cut may have shortened a side since the plan.
  const f = fit(g, r.src, r.params);
  if (f.reason) return { ok: false, reason: `${nodeId}: ${f.reason} (another treatment trims the same side)` };
  const path = g.hit.path;
  const added = [];
  const pts = f.points.map((p, i) => {
    if (i === 0) return { ...g.hit.point, x: p.x, y: p.y, nodeType: 'corner' };
    const id = newId(draft, p.kind === 'handle' ? 'h' : 'n');
    const out = { id, x: p.x, y: p.y, kind: p.kind, ...(p.kind === 'node' ? { nodeType: i === f.points.length - 1 ? 'corner' : p.nodeType ?? 'corner' } : {}) };
    // newId reads the layer, so put each point in before asking for the next id.
    path.points.splice(path.points.findIndex((x) => x.id === nodeId) + i, 0, out);
    if (p.kind === 'node') added.push(id);
    return out;
  });
  Object.assign(findPoint(draft, nodeId).point, pts[0]);
  return { ok: true, added };
}

const round = (x) => Math.round(x * 10) / 10;
