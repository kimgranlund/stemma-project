// The session's read-only tools about one glyph's outline across its masters: anatomy (its
// stems, endings and sides; the tag option goes through edit), cuts (what a cut through it
// crosses), interpolate (the glyph at designspace places) and landmarks (whether its masters'
// points correspond). Split from readTools.js. Each has a CLI spelling in cli.js.

import { masterById, resolveTarget, componentPaths, unitsPerEmOf, layerInView } from '../core/model.js';
import { measureLayer, measures } from '../measure/index.js';
import { anatomyOf } from '../measure/anatomy.js';
import { layerToD } from '../core/svgpath.js';
import { glyphAtInPool } from '../workers/jobs.js';
import { designAxes, readInstances, resolveLocation, mapToUser } from '../store/ufo.js';
import { glyphAtPlaces } from '../core/interpolate.js';
import { drawOutSmart } from '../core/smart.js';
import { correspondence } from '../core/correspondence.js';
import { treatments, targetId } from '../treatments/index.js';
import { treatmentTargets, pickTarget } from '../treatments/targets.js';
import { round, noGlyph } from './toolOutput.js';

/** shared: the session's state and helpers, built by createSession in session.js. */
export function outlineTools(shared) {
  const { s, whileCurrent, masterName, liveOf, inferredEndings } = shared;

  /** Segments of a layer grouped by the side they face: { counterSide: [...], outerSide: [...] } as addresses. */
  function sidesOf(layer, at) {
    const out = { counterSide: [], outerSide: [] };
    for (const seg of measureLayer(layer).segments.values()) {
      const f = measures.faces.fn(layer, seg.id);
      if (f) out[f === 'counter' ? 'counterSide' : 'outerSide'].push(at(seg.path, seg.id));
    }
    return out;
  }


  return {
    /**
     * Counters and stems of a glyph in every master, found from its geometry (L1, read-only).
     * Sides and paths come back as stable addresses. horizontal: true also returns horizontal
     * pairs such as crossbars. Overlapping strokes are read as drawn, not merged.
     * Endings are inferred square stroke ends; endingTags are the designer's confirmed ones.
     * tag: true proposes the inferred endings as the glyph's tags (tagEndings), which only the
     * designer can accept; nothing else changes.
     * @param {string} [glyphName]
     * @param {{ horizontal?: boolean, tag?: boolean, why?: string }} [opts]
     */
    anatomy(glyphName = s.glyph, { horizontal = false, tag = false, why } = {}) {
      const g = s.font.glyphs[glyphName];
      if (!g) throw noGlyph(s.font, glyphName);
      if (tag) {
        const found = inferredEndings(g);
        const r = shared.tools.edit([{ op: 'tagEndings', args: { glyph: g.name, endings: found.map((e) => ({ segment: e.segment })) } }], {
          why: why ?? (found.length
            ? `Tag ${found.length} stroke ending${found.length === 1 ? '' : 's'} of ${g.name} (${found.map((e) => e.segment).join(', ')})`
            : `Confirm that ${g.name} has no stroke endings`),
        });
        return { glyph: g.name, endings: found.map((e) => e.segment), ...r };
      }
      const tagged = new Set((g.anatomy?.endings ?? []).map((e) => e.segment));
      const perMaster = {};
      for (const [mid, layer] of Object.entries(g.layers)) {
        const mname = masterName(mid);
        const at = (path, id) => `${g.name}/${mname}/${path}${id ? `/${id}` : ''}`;
        const italicAngle = masterById(s.font, mid)?.metrics?.italicAngle ?? 0;
        const a = anatomyOf(layer, { upm: unitsPerEmOf(s.font), italicAngle, horizontal });
        perMaster[mname] = {
          counters: a.counters.found.map((c) => ({ path: at(c.path), enclosing: at(c.enclosing), area: round(c.area) })),
          stems: a.stems.map((st) => ({
            direction: st.direction, width: round(st.width), overlap: round(st.overlap), pieces: st.pieces,
            sides: [st.a, st.b].map((sd) => [at(sd.path, sd.from), at(sd.path, sd.to)]),
          })),
          reports: a.counters.reports.map((r) => ({ path: at(r.path), reason: r.reason })),
          // Inferred from geometry, not the designer's ending tags (find ">> ending" reads only those).
          endings: a.endings.map((e) => ({ segment: at(e.path, e.segment), nodes: [at(e.path, e.from), at(e.path, e.to)], length: round(e.length), direction: e.direction, confirmed: tagged.has(e.segment) })),
          // Each segment by the white space it faces: counter (open or closed) or outside.
          ...sidesOf(layer, (path, id) => at(path, id)),
        };
      }
      const tags = g.anatomy?.endings;
      return {
        glyph: g.name, unit: 'fontUnit', perMaster,
        // The designer's confirmed ending tags; null until they confirm (anatomy --tag proposes them).
        endingTags: tags ? tags.map((e) => ({ segment: e.segment, nodes: e.nodes, part: e.part })) : null,
      };
    },
    /**
     * Treatment targets of a glyph in one master (read-only): the inside corners of its ink
     * outline where a treatment can go, and every placed treatment with whether it is drawn.
     * The canvas's treatment editing mode shows and picks the same list. at: a model point,
     * with r in font units, picks the target there as a click does; two candidates under the
     * point come back as ambiguous, never guessed between.
     * @param {string} [glyphName]
     * @param {{ master?: string, at?: { x: number, y: number }, r?: number }} [o]
     */
    cuts(glyphName = s.glyph, { master, at, r = 12 } = {}) {
      const g = s.font.glyphs[glyphName];
      if (!g) throw noGlyph(s.font, glyphName);
      const mid = master ? resolveTarget(s.font, master) ?? master : s.master;
      const layer = layerInView(g, mid);
      if (!layer) throw new Error(`${g.name} has no layer in master ${master ?? mid}`);
      const mname = masterName(mid);
      const skipped = new Map(liveOf(layer, mid).skipped.map((k) => [k.id, k.reason]));
      const address = (tg) => `${g.name}/${mname}/${targetId(tg)}`;
      const placedOf = (list) => list.map((p) => ({ id: p.id, type: p.type, drawn: !skipped.has(p.id), ...(skipped.has(p.id) ? { reason: skipped.get(p.id) } : {}) }));
      const targets = treatmentTargets(layer);
      if (at) {
        const pick = pickTarget(targets, at, r);
        const fmt = (c) => ({ address: address(c.target), target: c.target, treatment: c.treatment, type: c.type, x: round(c.x), y: round(c.y), distance: round(c.distance) });
        if (!pick) return { glyph: g.name, master: mname, pick: null, note: `nothing to pick within ${r} units of ${round(at.x)}, ${round(at.y)}` };
        if (pick.ambiguous) return { glyph: g.name, master: mname, ambiguous: pick.ambiguous.map(fmt), note: 'More than one target is under that point. Name one by its treatment id or address; nothing was picked.' };
        return { glyph: g.name, master: mname, pick: fmt(pick.hit) };
      }
      return {
        glyph: g.name, master: mname, unit: 'fontUnit',
        targets: targets.map((t) => ({
          address: address(t.target), target: t.target, x: t.x == null ? null : round(t.x), y: t.y == null ? null : round(t.y),
          eligible: t.eligible, ...(t.stale ? { stale: true } : {}), ...(t.ambiguous ? { ambiguous: true } : {}), placed: placedOf(t.placed),
        })),
      };
    },
    /**
     * A glyph at designspace places, read-only (scrubbing and instance comparison): each place's
     * masters and weights, advance width, bounds and every closed contour's area against its
     * masters. at: a master or instance name, axis values ("wght=550" or { wght: 550 }, user
     * coordinates unless design is true), a list of those, or "instances"; by default every
     * master and every instance. outline: true adds each place's SVG path data.
     * Runs in the worker pool when there is one; nothing is stored or changed.
     */
    async interpolate(glyphName = s.glyph, { at = /** @type {any} */ (undefined), design = false, outline = false } = {}) {
      if (!s.font.glyphs[glyphName]) throw noGlyph(s.font, glyphName);
      const axes = designAxes(s.font);
      if (!axes.length) throw new Error('The font has no axes: it has one master, so there is nothing to interpolate.');
      const { instances } = readInstances(s.font, axes);
      // Every master and instance is looked up by its id, never its name (two may share one).
      const instanceIds = instances.map((i) => i.instanceId ?? i.id);
      const named = at === undefined || at === null || at === '' ? [...s.font.masters.map((m) => m.id), ...instanceIds]
        : at === 'instances' ? instanceIds
        : Array.isArray(at) ? at : [at];
      if (!named.length) throw new Error('The designspace names no instances. Give axis values instead, such as wght=550.');
      const places = named.map((x) => resolveLocation(s.font, x, { axes, instances, design }));
      // Each master as the font draws it: live treatments drawn in, smart parts drawn out, components flattened.
      const draw = (layer, mid) => {
        const d = drawOutSmart(s.font, { ...liveOf(layer, mid).layer, masterId: mid });
        return d.components?.length ? { ...d, paths: [...d.paths, ...componentPaths(d, s.font)], components: [] } : d;
      };
      const reports = s.pool
        ? (await whileCurrent(() => glyphAtInPool(s.pool, s.font, glyphName, places, { axes, draw }), 'interpolate')).reports
        : glyphAtPlaces(s.font, glyphName, places, { axes, draw });
      const collapsed = [];
      const out = reports.map((r) => {
        if (r.problem) return { place: r.label, kind: r.kind, location: round(r.userLocation), problem: r.problem };
        for (const c of r.contours) if (c.areaRatio !== null && c.areaRatio < 0.01) collapsed.push(`${c.path} at ${r.label}`);
        const b = r.bounds;
        return {
          place: r.label, kind: r.kind, location: round(r.userLocation), weights: round(r.weights), width: round(r.width),
          bounds: b ? round({ xMin: b.xMin, xMax: b.xMax, yMin: b.yMin, yMax: b.yMax }) : null,
          paths: r.contours.map((c) => ({ path: c.path, direction: c.direction, area: round(c.area), areaRatio: round(c.areaRatio) })),
          ...(outline ? { d: layerToD(r.layer) } : {}),
        };
      });
      return {
        glyph: glyphName, axes: axes.map((a) => ({ tag: a.tag, min: round(mapToUser(a, a.min)), default: round(mapToUser(a, a.default)), max: round(mapToUser(a, a.max)) })),
        places: out, collapsed,
        ranIn: s.pool ? 'workers' : 'main thread',
        note: 'Locations are user coordinates. areaRatio is a path\'s area over its smallest master area: near 0 means it collapses there although every master draws it.',
      };
    },
    /**
     * Which point of each master pairs with which point of the reference master (the default one
     * unless named), read-only: per master and path the start node, direction and point count, the
     * current pairs, and findings where a start, direction or path order fits the reference better,
     * each with the steps that would repair that one master (reversePath, setStartNode), or why none
     * is offered (tied candidates, open paths, mismatched counts). Nothing is applied.
     */
    landmarks(glyphName = s.glyph, { reference = /** @type {string | undefined} */ (undefined) } = {}) {
      if (!s.font.glyphs[glyphName]) throw noGlyph(s.font, glyphName);
      const r = correspondence(s.font, glyphName, { reference });
      const count = r.masters.reduce((n, m) => n + m.findings.length, 0);
      const repairs = r.masters.flatMap((m) => m.findings.filter((f) => f.repair?.length).map((f) => ({ master: m.master, path: f.path, steps: f.repair })));
      return {
        ...r, count,
        ...(repairs.length ? { repairs, cli: repairs.map((x) => `edit ${JSON.stringify(x.steps)} -- Repair the start of ${glyphName}'s ${x.path} in ${x.master}`) } : {}),
        note: !count ? 'Every master pairs its points with the reference as drawn.'
          : repairs.length ? 'Nothing is applied here. Each repair is edit steps for one master (scope "this"): pass them to edit, which always proposes a one-master structural change for the designer to accept; the other masters stay as they are. Each repair ends with renamePoints, which gives the repaired points the reference\'s ids, so a saved project lines up by id again; ids held from before (a selection, an open proposal on that glyph) are let go.'
            : 'No repair is offered for these findings; show them to the designer.',
      };
    },
  };
}
