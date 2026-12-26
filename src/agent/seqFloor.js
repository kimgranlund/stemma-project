// A counter does not fall below where an open proposal started, and an accept that cannot start where its preview did is
// refused (#1034). A proposal's steps mean the points of its preview only when they start from the same counters (layer.seq).
//
//   keepNumbers(s, font)          a checkpoint of the font holds the numbers it gave: a restore can bring the points back (#1124)
//   startsOf(p, glyph)            the counter each layer of a glyph the proposal shows started from
//   floorsOf(proposals, glyphId)  the highest start any of them has, by layer
//   seqFloorOf(s, script, replay, opts)   what a run takes (compose.js SeqFloor): a "# seq" line's counters on replay
//   belowFloor(p, name, fl)       whether an accept runs a glyph again though it did not change
//   refusedForIds(...)            why an accept that runs steps again is refused for a glyph, or null

import { everyLayer } from '../core/model.js';
import { glyphNameOf } from '../core/ids.js';
import { idsIn, numbersIn, pointsOf, RESTORES } from '../core/compose.js';

/** The glyph with that id among a proposal's, or null. @param {Record<string, any>} glyphs p.before or p.after @param {string} gid @returns {any} */
const glyphIn = (glyphs, gid) => { const name = glyphNameOf({ glyphs }, gid); return name == null ? null : glyphs[name]; };

/** Hold every layer's counter as a font being checkpointed has it, by glyph id. @param {any} s the session state @param {any} font */
export function keepNumbers(s, font) {
  for (const g of Object.values(font.glyphs)) {
    if (!g.id) continue;
    const had = s.keptNumbers.get(g.id) ?? {};
    s.keptNumbers.set(g.id, { ...had, ...Object.fromEntries(everyLayer(g).map(([t, l]) => [t, Math.max(had[t] ?? 0, l.seq ?? 0)])) });
  }
}

/** @param {any} p a proposal @param {any} glyph the glyph of p.before @returns {Record<string, number>} by layer target */
function startsOf(p, glyph) {
  const own = p.starts?.[glyph.id] ?? {};
  return Object.fromEntries(everyLayer(glyph).map(([t, l]) => [t, own[t] ?? l.seq ?? 0]));
}

/** The proposal only puts glyphs back, so it makes no id. @param {any} p */
const onlyRestores = (p) => p.steps.every((/** @type {any} */ st) => RESTORES.includes(st.op));

/** The numbers a proposal holds, by layer target: where it started, and for a restore the counters of the glyph it would bring back. @param {any} p @param {any} glyph the glyph of p.before @returns {Record<string, number>} */
function heldBy(p, glyph) {
  const starts = startsOf(p, glyph), back = onlyRestores(p) ? glyphIn(p.after, glyph.id) : null;
  if (back) for (const [t, l] of everyLayer(back)) starts[t] = Math.max(starts[t] ?? 0, l.seq ?? 0);
  return starts;
}

/**
 * The floor of each layer a glyph has. A layer a proposal did not have, because it was made since, may hold ids copied from one it had, so
 * its floor there is the highest of them.
 * @param {{ p: any, g: any }[]} shown the open proposals that show the glyph, each with the glyph of its before @param {any} glyph the glyph in the font @returns {Record<string, number>}
 */
function floorsOf(shown, glyph) {
  /** @type {Record<string, number>} */
  const out = {};
  for (const { p, g } of shown) {
    const starts = heldBy(p, g), most = Math.max(0, ...Object.values(starts));
    for (const [t] of everyLayer(glyph)) out[t] = Math.max(out[t] ?? 0, starts[t] ?? most);
  }
  return out;
}

/**
 * What a run takes (compose.js SeqFloor). A live act's floor is the open proposals' and the checkpoints', and an accept starts where its own preview did. A replayed
 * act starts from what its "# seq" line gave, taken now, and has no floor without one.
 * @param {any} s the session state @param {any} script the recorder (script.js) @param {boolean} replay the act is a replayed line's (cli.js LineCaller)
 * @param {{ own?: any, into?: Record<string, Record<string, number>>, quiet?: boolean }} [opts] own: the proposal an accept runs again; into: takes the starts
 *   the run raised, for the proposal it makes; quiet: a run that lands nothing (a plan), which the script need not say
 */
export function seqFloorOf(s, script, replay, { own, into, quiet = false } = {}) {
  const line = replay ? script.seqLine() : null;
  const lineOf = (/** @type {string} */ gid) => { const name = line ? glyphNameOf(s.font, gid) : null; return (name != null && Object.hasOwn(line, name) ? line[name] : null) ?? {}; };
  /** The open proposals that show a glyph. The index of a proposal's glyphs is kept with them (ids.js), so an act on one glyph walks no list. */
  const showing = (/** @type {string} */ gid) => [...s.proposals.values()].flatMap((p) => { const g = glyphIn(p.before, gid); return g ? [{ p, g }] : []; });
  /** The numbers of an accept's own steps by the id of the glyph each ran on, from one walk: it asks for every glyph the proposal shows. @type {Map<string | null | undefined, number[]> | null} */
  let mine = null;
  const ownSteps = () => {
    if (mine) return mine;
    mine = new Map();
    for (const [i, { id }] of own.ranOn.entries()) if (!RESTORES.includes(own.steps[i].op)) { const at = mine.get(id); if (at) at.push(i); else mine.set(id, [i]); }
    return mine;
  };
  return {
    /** The glyph as the accept's own proposal shows it. @param {string} gid */
    shown: (gid) => glyphIn(own.after, gid),
    /**
     * The steps that ran on a glyph when the proposal was made, each with the layers it ran on, as the runner gave them (runStepsOnFont
     * ranOn). By the glyph's id, so a step after a rename counts under either name. A font operation counts for the glyph its arguments
     * name, or for every glyph where they name none. Restores do not: their records are whole glyphs, not references.
     * @param {any} was the glyph in own.before @returns {{ st: any, on: string[] }[]}
     */
    stepsOn: (was) => [...(ownSteps().get(was.id) ?? []), ...(ownSteps().get(null) ?? [])].sort((a, b) => a - b)
      .map((i) => ({ st: own.steps[i], on: own.ranOn[i].on ?? everyLayer(was).map(([t]) => t) })),
    floor: (/** @type {string} */ gid) => {
      if (replay) return lineOf(gid);
      const at = showing(gid), name = at.length ? glyphNameOf(s.font, gid, at[0].g.name) : null;
      const out = name == null ? {} : floorsOf(at, s.font.glyphs[name]);
      const kept = s.keptNumbers.get(gid);
      if (!kept) return out;
      for (const [t, n] of Object.entries(kept)) out[t] = Math.max(out[t] ?? 0, n);
      return out;
    },
    seeds: (/** @type {string} */ gid) => {
      if (replay) return lineOf(gid);
      const was = own && glyphIn(own.before, gid);
      return was ? startsOf(own, was) : {};
    },
    onLift: (/** @type {string} */ gid, /** @type {string} */ t, /** @type {number} */ n) => {
      const name = glyphNameOf(s.font, gid);
      if (name != null && !quiet) script.noteSeq(name, t, n);
      if (into) (into[gid] ??= {})[t] = n;
    },
  };
}

/**
 * Whether a proposal whose glyph did not change since must be run again all the same: it made ids in a layer from below a floor, so
 * another open proposal may name one of them.
 * @param {any} p @param {string} name as the proposal knows the glyph @param {{ floor: (glyphId: string) => Record<string, number> }} fl
 */
export function belowFloor(p, name, fl) {
  const was = p.before[name], after = /** @type {any} */ (p.after[name]);
  if (!was?.id || !after || onlyRestores(p)) return false;
  const start = startsOf(p, was), made = new Map(everyLayer(after));
  if (!Object.keys(start).some((t) => (made.get(t)?.seq ?? 0) > start[t])) return false;
  const floor = fl.floor(was.id);
  return Object.keys(start).some((t) => (made.get(t)?.seq ?? 0) > start[t] && start[t] < (floor[t] ?? 0));
}

const idsOfLayer = (/** @type {any} */ l) => new Set([...l.paths.flatMap((/** @type {any} */ q) => [q.id, ...q.points.map((/** @type {any} */ x) => x.id)]), ...(l.anchors ?? []).map((/** @type {any} */ a) => a.id), ...(l.components ?? []).map((/** @type {any} */ c) => c.id)]);
const addedIds = (/** @type {any} */ a, /** @type {any} */ b) => { const had = idsOfLayer(a); return [...idsOfLayer(b)].filter((id) => !had.has(id)).sort().join(' '); };

/** The two points nearest a point along its path, among those both drawings have, without their order; null where the layer has no such point. @param {any} layer @param {string} id @param {(id: string) => boolean} both */
function neighbours(layer, id, both) {
  for (const path of layer.paths) {
    const pts = path.points, i = pts.findIndex((/** @type {any} */ q) => q.id === id), n = pts.length;
    if (i < 0) continue;
    const next = (/** @type {number} */ dir) => {
      for (let k = 1; k < n; k++) {
        let j = i + dir * k;
        if (path.closed) j = ((j % n) + n) % n; else if (j < 0 || j >= n) return '-';
        if (both(pts[j].id)) return pts[j].id;
      }
      return '-';
    };
    return [next(-1), next(1)].sort();
  }
  return null;
}

/** An old point a step names that sits between other points than when it was proposed, so it may be another point; null where there is none. @param {any} p @param {string} name @param {any} now @param {{ st: any, on: string[] }[]} steps */
function otherPoint(p, name, now, steps) {
  const was = p.before[name], a = new Map(everyLayer(was)), b = new Map(everyLayer(now));
  for (const { st, on } of steps) {
    const ids = [...new Set(idsIn(st.args).flatMap(pointsOf))];
    for (const t of on) {
      const la = a.get(t), lb = b.get(t);
      if (!la || !lb || la === lb) continue;
      const pa = idsOfLayer(la), pb = idsOfLayer(lb);
      for (const id of ids) {
        if (!pa.has(id) || !pb.has(id)) continue;
        const both = (/** @type {string} */ x) => x !== id && pa.has(x) && pb.has(x);
        const na = neighbours(la, id, both), nb = neighbours(lb, id, both);
        if (!na || !nb) continue;
        // An end of an open path is no neighbour: a path opened, closed or joined beside the point leaves the ones it has.
        const ka = na.filter((x) => x !== '-'), kb = nb.filter((x) => x !== '-'), within = (/** @type {string[]} */ a, /** @type {string[]} */ b) => a.every((x) => b.includes(x));
        const differs = !(within(ka, kb) || within(kb, ka));
        if (differs) return id;
      }
    }
  }
  return null;
}

/**
 * Why an accept that runs a proposal's steps again on a glyph it showed is refused: its steps name an id they make and the run
 * starts from other counters than the preview's, or adds other ids; or an old point they name sits elsewhere. Null where it may run.
 * Before the run (after undefined) it compares the counters; after it, the ids the run added.
 * @param {any} p @param {string} name as the proposal knows the glyph @param {any} now the glyph in the font
 * @param {ReturnType<typeof seqFloorOf>} fl what the accept's runs take @param {any} script the recorder @param {any} s the session state @param {any} [after] the glyph the run gave
 * @returns {string | null} the cause, in words
 */
export function refusedForIds(p, name, now, fl, script, s, after) {
  const was = p.before[name];
  if (!was?.id || !now || now.id !== was.id) return null;
  const note = (/** @type {Record<string, number>} */ from) => { for (const [t, n] of Object.entries(from)) script.noteSeq(now.name, t, n); };
  const steps = fl.stepsOn(was), start = startsOf(p, was), here = new Map(everyLayer(now));
  const ran = [...new Set(steps.flatMap(({ on }) => on))].filter((t) => Object.hasOwn(start, t) && here.has(t));
  const floor = fl.floor(was.id);
  const from = Object.fromEntries(ran.map((t) => [t, Math.max(here.get(t)?.seq ?? 0, floor[t] ?? 0)]));
  if (after === undefined) {
    const other = otherPoint(p, name, now, steps);
    if (other) { note(from); return `${other} in ${now.name} sits between other points than when it was proposed, so it may be another point. Undo what changed there, or reject it and make the edit again.`; }
  }
  const own = steps.some(({ st, on }) => { const top = Math.max(-1, ...numbersIn(st.args)); return on.some((t) => Object.hasOwn(start, t) && top > start[t]); });
  if (!own) return null;
  // The floor was read above a counter: the script says where the act started, so a replay starts there too.
  note(Object.fromEntries(ran.filter((t) => (floor[t] ?? 0) > (here.get(t)?.seq ?? 0)).map((t) => [t, from[t]])));
  const makes = `it makes points in ${now.name} and then changes them`;
  if (after === undefined) {
    const off = ran.find((t) => from[t] !== start[t]);
    if (off === undefined) return null;
    note(from);
    if ((here.get(off)?.seq ?? 0) > start[off]) return `${makes}, and points were made in ${now.name} since it was proposed, so its ids would name other points. Undo that, or reject it and make the edit again.`;
    const holder = [...s.proposals.values()].find((/** @type {any} */ o) => o !== p && Object.values(o.before).some((/** @type {any} */ g) => g?.id === was.id && (heldBy(o, g)[off] ?? 0) > start[off]));
    if (holder) return `${makes}, and ${holder.id} holds the numbers it would give them. Accept or reject ${holder.id} first, or reject it and make the edit again.`;
    if ((s.keptNumbers.get(was.id)?.[off] ?? 0) > start[off]) return `${makes}, and a checkpoint holds the numbers it would give them. Reject it and make the edit again.`;
    return `${makes}, and it would not give them the numbers its preview did. Reject it and make the edit again.`;
  }
  const shown = fl.shown(was.id);
  if (!shown) return null;
  const a = new Map(everyLayer(after)), b = new Map(everyLayer(shown)), w = new Map(everyLayer(was));
  const other = ran.find((t) => a.has(t) && b.has(t) && addedIds(here.get(t), a.get(t)) !== addedIds(w.get(t), b.get(t)));
  if (other === undefined) return null;
  note(from);
  return `${makes}, and run on the font as it is now it gives them other numbers than its preview did. Reject it and make the edit again.`;
}
