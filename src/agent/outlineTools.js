// The session's read-only tools about one glyph's outline across its masters: anatomy (its
// stems, endings and sides; the tag option goes through edit), cuts (what a cut through it
// crosses), interpolate (the glyph at designspace places) and landmarks (whether its masters'
// points correspond). Split from readTools.js. Each has a CLI spelling in cli.js.

import { masterById, resolveTarget, componentPaths, unitsPerEmOf, layerInView, glyphNamed } from '../core/model.js';
import { measureLayer, measures } from '../measure/index.js';
import { anatomyOf } from '../measure/anatomy.js';
import { layerToD } from '../core/svgpath.js';
import { glyphAtInPool } from '../workers/jobs.js';
import { designAxes, readInstances, resolveLocation, mapToUser } from '../store/ufo.js';
import { glyphAtPlaces, mastersAt, componentsAt, standIns } from '../core/interpolate.js';
import { flattenKerning } from '../core/kerning.js';
import { textToGlyphs } from '../core/text.js';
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

  /**
   * A line of text at each place (#68): every glyph the text spells, drawn there, set side by side
   * by its advance, with the masters' kerning blended there when kern is true. Raw, not shaped: no
   * OpenType features run. A glyph that cannot be drawn at a place is failed there, never left out,
   * so the line's advance names what it is missing. outline: one SVG path for the whole line.
   */
  async function lineAt(text, named, { design, draw, axesOut, outline, kern }) {
    // One font for the whole line: every glyph, the places and the kerning are read from the same
    // revision, and the read starts over if an edit lands while the workers draw (whileCurrent).
    const read = await whileCurrent(async () => {
      const font = s.font;
      const axes = designAxes(font);
      const { instances } = readInstances(font, axes);
      const places = named.map((x) => resolveLocation(font, x, { axes, instances, design }));
      const runs = textToGlyphs(font, text);
      const names = [...new Set(runs.flatMap((r) => (r.glyph ? [r.glyph] : [])))];
      if (!names.length) throw new Error(`The text ${JSON.stringify(text)} spells no glyph of this font. Spell a glyph by name with a slash, such as /n/o.`);
      const by = new Map();
      for (const g of names) by.set(g, s.pool ? (await glyphAtInPool(s.pool, font, g, places, { axes, draw })).reports : glyphAtPlaces(font, g, places, { axes, draw }));
      const kerns = places.map((place) => (kern ? kerningAt(font, place.location, axes) : new Map()));
      return { rev: font.rev ?? 0, places, runs, by, kerns };
    }, 'interpolate');
    const { places, runs, by, kerns } = read;
    // What the line leaves out, in order: characters the font lacks, and spaces and line breaks it
    // has no glyph for (a word space is not invented, so the advance is the glyphs' alone).
    const missing = runs.flatMap((r) => (r.missing ? [r.missing] : r.space ? ['space'] : r.newline ? ['line break'] : []));
    const out = places.map((place, i) => {
      const flat = kerns[i];
      const glyphs = [], kerning = [], failed = [];
      let x = 0, raw = 0, prev = null;
      let box = /** @type {{ xMin: number, yMin: number, xMax: number, yMax: number } | null} */ (null);
      /** @type {string[]} */
      const ds = [];
      for (const r of runs) {
        if (!r.glyph) { prev = null; continue; }
        const rep = by.get(r.glyph)[i];
        if (rep.problem) { glyphs.push({ glyph: r.glyph, x: round(x), problem: rep.problem }); failed.push(r.glyph); prev = null; continue; }
        const k = prev ? flat.get(`${prev} ${r.glyph}`) ?? 0 : 0;
        if (k) { kerning.push({ pair: `${prev} ${r.glyph}`, value: round(k) }); x += k; }
        glyphs.push({ glyph: r.glyph, x: round(x), width: round(rep.width) });
        if (outline) ds.push(layerToD(shifted(rep.layer, x)));
        const b = rep.bounds;
        if (b) box = box ? { xMin: Math.min(box.xMin, b.xMin + x), yMin: Math.min(box.yMin, b.yMin), xMax: Math.max(box.xMax, b.xMax + x), yMax: Math.max(box.yMax, b.yMax) } : { xMin: b.xMin + x, yMin: b.yMin, xMax: b.xMax + x, yMax: b.yMax };
        x += rep.width; raw += rep.width; prev = r.glyph;
      }
      const pl = /** @type {{ id?: string, outside?: string }} */ (place);
      return {
        place: place.label, kind: place.kind, ...(pl.id ? { id: pl.id } : {}), location: round(place.userLocation), ...(pl.outside ? { outside: pl.outside } : {}),
        advance: round(raw), kerned: round(x), bounds: box ? round(box) : null, kerning, glyphs, failed: [...new Set(failed)],
        ...(outline ? { d: ds.join(' ') } : {}),
      };
    });
    return {
      text, axes: axesOut, places: out, missing, shaped: false, kern,
      ranIn: s.pool ? 'workers' : 'main thread',
      note: 'advance sums the glyphs\' advance widths; kerned adds the masters\' kerning blended at the place (kern: false leaves it out). Raw, not shaped: no OpenType features run. failed names glyphs that cannot be drawn there, which take no room, so the next glyph starts where a failed one would; missing lists what the line leaves out: characters the font lacks, and spaces or line breaks it has no glyph for.',
    };
  }

  /** A layer moved right by dx, for drawing a line as one path. */
  const shifted = (layer, dx) => (dx ? { ...layer, paths: layer.paths.map((p) => ({ ...p, points: p.points.map((pt) => ({ ...pt, x: pt.x + dx })) })) } : layer);

  /** The masters' kerning blended at a design location, as glyph pairs ('a b' -> value). */
  function kerningAt(font, location, axes) {
    const out = new Map();
    for (const { m, w } of mastersAt(font, location, axes)) {
      for (const [k, v] of flattenKerning(m.kerning ?? {}, m.groups ?? {})) out.set(k, (out.get(k) ?? 0) + w * v);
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
     * taper (degrees, 0 by default) also pairs converging sides as one tapered stem, which then
     * reports its taper; flatTol (font units, 1 by default) is how far a side may bend and still
     * count as straight, as a traced outline's sides do (issue #316).
     * @param {string} [glyphName]
     * @param {{ horizontal?: boolean, tag?: boolean, why?: string, taper?: number, flatTol?: number }} [opts]
     */
    anatomy(glyphName = s.glyph, { horizontal = false, tag = false, why, taper, flatTol } = {}) {
      const g = glyphNamed(s.font, glyphName);
      if (!g) throw noGlyph(s.font, glyphName);
      const tuning = {};
      for (const [k, v, max] of /** @type {const} */ ([['taper', taper, 45], ['flatTol', flatTol, 100]])) {
        if (v === undefined) continue;
        if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > max) throw new Error(`anatomy: ${k} is a number from 0 to ${max}${k === 'taper' ? ' (degrees)' : ' (font units)'}, not ${typeof v === "number" ? v : JSON.stringify(v)}`);
        tuning[k] = v;
      }
      if (tag && Object.keys(tuning).length) throw new Error('anatomy: tag proposes the inferred endings, and taper and flatTol do not change them; call anatomy with tag alone');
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
        const a = anatomyOf(layer, { upm: unitsPerEmOf(s.font), italicAngle, horizontal, ...tuning });
        perMaster[mname] = {
          counters: a.counters.found.map((c) => ({ path: at(c.path), enclosing: at(c.enclosing), area: round(c.area) })),
          stems: a.stems.map((st) => ({
            direction: st.direction, width: round(st.width), overlap: round(st.overlap), pieces: st.pieces,
            ...(st.taper === undefined ? {} : { taper: st.taper }),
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
      const g = glyphNamed(s.font, glyphName);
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
      // The masters whose lines were a hatch when baked: none of them blend until deleteHatchMark (#540). One master has nothing to blend with.
      const hatched = s.font.masters.length > 1 ? s.font.masters.filter((/** @type {any} */ m) => g.layers[m.id]?.paths.some((/** @type {any} */ p) => p.perMaster)).map((/** @type {any} */ m) => m.name) : [];
      return {
        glyph: g.name, master: mname, unit: 'fontUnit',
        ...(hatched.length ? { bakedHatch: hatched } : {}),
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
    async interpolate(glyphName = s.glyph, { at = /** @type {any} */ (undefined), design = false, outline = false, text = /** @type {string | undefined} */ (undefined), kern = true } = {}) {
      if (text == null && !glyphNamed(s.font, glyphName)) throw noGlyph(s.font, glyphName);
      const axes = designAxes(s.font);
      if (!axes.length) throw new Error('The font has no axes: it has one master, so there is nothing to interpolate.');
      const { instances } = readInstances(s.font, axes);
      // Every master and instance is looked up by its id, never its name (two may share one).
      const instanceIds = instances.map((i) => i.instanceId ?? i.id);
      const named = at === undefined || at === null || at === '' ? (text != null ? [s.font.masters.find((m) => m.id === s.font.defaultMaster)?.id ?? s.font.masters[0].id] : [...s.font.masters.map((m) => m.id), ...instanceIds])
        : at === 'instances' ? instanceIds
        : Array.isArray(at) ? at : [at];
      if (!named.length) throw new Error('The designspace names no instances. Give axis values instead, such as wght=550.');
      const places = named.map((x) => resolveLocation(s.font, x, { axes, instances, design }));
      // Each master as the font draws it: live treatments drawn in, smart parts drawn out, components flattened.
      // An intermediate layer's components draw their bases as they are at its place, as on the canvas (componentsAt).
      /** The bases drawn as in their master since they could not be blended at a layer's place, each once. @type {Set<string>} */
      const problems = new Set();
      const draw = (layer, mid, target = mid) => {
        const d = drawOutSmart(s.font, { ...liveOf(layer, target).layer, masterId: mid });
        if (!d.components?.length) return d;
        const at = componentsAt(s.font, target, layer);
        for (const p of at.problems) problems.add(standIns([p]));
        return { ...d, paths: [...d.paths, ...componentPaths(d, at.font)], components: [] };
      };
      const reportsOf = async (glyph) => (s.pool
        ? (await whileCurrent(() => glyphAtInPool(s.pool, s.font, glyph, places, { axes, draw }), 'interpolate')).reports
        : glyphAtPlaces(s.font, glyph, places, { axes, draw }));
      const axesOut = axes.map((a) => ({ tag: a.tag, min: round(mapToUser(a, a.min)), default: round(mapToUser(a, a.default)), max: round(mapToUser(a, a.max)) }));
      if (text != null) {
        const line = await lineAt(String(text), named, { design, draw, axesOut, outline, kern });
        return problems.size ? { ...line, problems: [...problems] } : line;
      }
      const reports = await reportsOf(glyphName);
      const collapsed = [];
      const out = reports.map((r, i) => {
        const pl = /** @type {{ id?: string, outside?: string }} */ (places[i]);
        const outside = { ...(pl.id ? { id: pl.id } : {}), ...(pl.outside ? { outside: pl.outside } : {}) };
        if (r.problem) return { place: r.label, kind: r.kind, location: round(r.userLocation), problem: r.problem, ...outside };
        for (const c of r.contours) if (c.areaRatio !== null && c.areaRatio < 0.01) collapsed.push(`${c.path} at ${r.label}`);
        const b = r.bounds;
        return {
          place: r.label, kind: r.kind, location: round(r.userLocation), ...outside, weights: round(r.weights), width: round(r.width),
          bounds: b ? round({ xMin: b.xMin, xMax: b.xMax, yMin: b.yMin, yMax: b.yMax }) : null,
          paths: r.contours.map((c) => ({ path: c.path, direction: c.direction, area: round(c.area), areaRatio: round(c.areaRatio) })),
          ...(outline ? { d: layerToD(r.layer) } : {}),
        };
      });
      return {
        glyph: glyphName, axes: axesOut,
        places: out, collapsed, ...(problems.size ? { problems: [...problems] } : {}),
        ranIn: s.pool ? 'workers' : 'main thread',
        note: 'Locations are user coordinates. areaRatio is a path\'s area over its smallest master area: near 0 means it collapses there although every master draws it. outside: an instance past an axis end, drawn at that end.',
      };
    },
    /**
     * Which point of each master pairs with which point of the reference master (the default one
     * unless named), read-only: per master and path the start node, direction and point count, the
     * current pairs, and findings where a start, direction or path order fits the reference better,
     * each with the steps that would repair that one master (reversePath, setStartNode), or why none
     * is offered (tied candidates, mismatched counts or types). Nothing is applied.
     */
    landmarks(glyphName = s.glyph, { reference = /** @type {string | undefined} */ (undefined) } = {}) {
      if (!glyphNamed(s.font, glyphName)) throw noGlyph(s.font, glyphName);
      const r = correspondence(s.font, glyphName, { reference });
      const count = r.masters.reduce((n, m) => n + m.findings.length, 0);
      const repairs = r.masters.flatMap((m) => m.findings.filter((f) => f.repair?.length).map((f) => ({ master: m.master, path: f.path, steps: f.repair })));
      return {
        ...r, count,
        ...(repairs.length ? { repairs, cli: repairs.map((x) => `edit ${JSON.stringify(x.steps)} -- Repair ${x.path ? `${glyphName}'s ${x.path}` : `the path order of ${glyphName}`} in ${x.master}`) } : {}),
        note: !count ? 'Every master pairs its points with the reference as drawn.'
          : repairs.length ? 'Nothing is applied here. Each repair is edit steps for one master (scope "this"): pass them to edit, which always proposes a one-master structural change for the designer to accept; the other masters stay as they are. Each repair ends with renamePoints, which gives the repaired points the reference\'s ids, so a saved project lines up by id again; ids held from before (a selection, an open proposal on that glyph) are let go.'
            : 'No repair is offered for these findings; show them to the designer.',
      };
    },
  };
}
