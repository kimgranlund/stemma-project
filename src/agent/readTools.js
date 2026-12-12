// The session's read-only and view tools: context, find, inspect, measure,
// metrics, anatomy, render, check, describe, cuts, interpolate, kerning, sample
// and landmarks. None changes the font (anatomy's tag option goes through edit).
// Each has a CLI spelling in cli.js.

import { registry } from '../ops/index.js';
import { parseAddress, masterById, resolveTarget, layerMetrics, componentPaths, componentUses, isInkAddress } from '../core/model.js';
import { checkGlyph, checkZones } from '../core/checks.js';
import { fieldLines } from '../core/projectFields.js';
import { measureLayer, measures } from '../measure/index.js';
import { anatomyOf } from '../measure/anatomy.js';
import { layerToSVG, layerToD } from '../core/svgpath.js';
import { vocab } from '../vocab/index.js';
import { findInPool, glyphAtInPool, checkInPool, measureInPool } from '../workers/jobs.js';
import { designAxes, readInstances, resolveLocation, mapToUser } from '../store/ufo.js';
import { glyphAtPlaces } from '../core/interpolate.js';
import { drawOutSmart } from '../core/smart.js';
import { correspondence } from '../core/correspondence.js';
import { treatments, treatmentDefaults, targetId } from '../treatments/index.js';
import { treatmentTargets, pickTarget } from '../treatments/targets.js';
import { SKELETONS, SKELETON_FORMAT } from '../draw/index.js';
import { createModelTools } from '../tools/modelTools.js';
import { glyphIdOf } from '../core/ids.js';
import { explainPair, groupName, groupProblems, kerningMembership } from '../core/kerning.js';
import { EXAMPLES, SERIF_TARGETS, round } from './toolOutput.js';
import { proofTrace } from '../core/alternates.js';
import { defaultProofText } from '../core/text.js';

/** shared: the session's state and helpers, built by createSession in session.js. */
export function readTools(shared) {
  const { s, whileCurrent, emit, highlightSet, currentGlyph, glyphsInView, occurrenceInView, referents, parseQueued, masterName, resolveIds, designspaceContext, liveOf, inkOf, inferredEndings, proofGapNow } = shared;

  /**
   * describe() with no name: every operation by namespace with the first sentence of its summary,
   * and the tool names. The whole summary, arguments and an example come from describe(<op>), so
   * the list grows by one short line per operation and stays well under the model's result cap
   * (test/modelTools.test.js holds it to three quarters of MAX_RESULT_CHARS).
   */
  function describeAll() {
    const operations = {};
    for (const o of registry.list()) (operations[o.namespace] ??= []).push(`${o.name}: ${firstSentence(o.summary)}`);
    return { operations, tools: modelToolDocs().map((d) => d.name), more: 'describe(<operation>) gives its whole summary, arguments and an example; describe(<tool>) explains a tool; describe("skeleton") the format draw takes.' };
  }

  /** The model's tool definitions, for describe(<tool>). */
  function modelToolDocs() {
    toolDocs ??= createModelTools(registry).definitions({ eagerInputStreaming: false });
    return toolDocs;
  }

  /** Segments of a layer grouped by the side they face: { counterSide: [...], outerSide: [...] } as addresses. */
  function sidesOf(layer, at) {
    const out = { counterSide: [], outerSide: [] };
    for (const seg of measureLayer(layer).segments.values()) {
      const f = measures.faces.fn(layer, seg.id);
      if (f) out[f === 'counter' ? 'counterSide' : 'outerSide'].push(at(seg.path, seg.id));
    }
    return out;
  }

  let toolDocs = null;

  return {
    /** Current font, glyph, master, selection and open proposals. Read-only. */
    context() {
      const gap = proofGapNow();
      return {
        font: s.font.familyName,
        masters: s.font.masters.map((m) => m.name),
        glyphs: Object.keys(s.font.glyphs),
        glyph: s.glyph,
        unicodes: (currentGlyph().unicodes ?? []).map((u) => `U+${u.toString(16).toUpperCase().padStart(4, '0')}`),
        metrics: Object.fromEntries(Object.entries(currentGlyph().layers).map(([mid, layer]) => {
          const mm = layerMetrics(layer, s.font);
          return [masterName(mid), { width: mm.width, left: round(mm.left), right: round(mm.right) }];
        })),
        components: (currentGlyph().layers[s.master].components ?? []).map((c) => ({ id: c.id, base: c.base, transform: c.transform })),
        anchors: (currentGlyph().layers[s.master].anchors ?? []).map((a) => ({ id: a.id, name: a.name, x: a.x, y: a.y })),
        master: masterName(s.master),
        ...designspaceContext(),
        inView: glyphsInView(),
        ...(gap ? { proofGap: { pair: gap.pair, index: gap.index, kerningShown: s.proofKerning, explain: `kerning ${gap.pair.join(' ')}` } } : {}),
        // Which occurrence in the line the canvas edits, and its neighbours: the same one the person sees.
        occurrence: occurrenceInView(),
        selection: [...s.selection],
        ...(s.selection.size && !s.selectionInChat ? { selectionLeftOutOfChat: true } : {}),
        referents: referents(),
        sets: Object.fromEntries([...s.sets].map(([k, v]) => [k, v.count])),
        proposals: [
          ...[...s.proposals.values()].map((p) => ({ id: p.id, why: p.why, glyphs: Object.keys(p.after), ...(p.meta || p.masters ? { changes: [...(p.masters ? ['masters'] : []), ...(p.meta?.keys ?? [])] } : {}), ...(p.fields?.length ? { fields: fieldLines(s.font, p.fields) } : {}) })),
          ...[...s.exports.values()].map((p) => (p.kind === 'skill' ? { id: p.id, why: p.why, skill: p.name, action: p.action } : { id: p.id, why: p.why, export: p.format })),
        ],
        canUndo: s.undoStack.length > 0,
        ...(s.questions.size ? { questions: [...s.questions.values()].map((q) => ({ id: q.id, question: q.question, status: q.status, ...(q.answer ? { answer: q.answer.text } : {}) })) } : {}),
      };
    },
    /**
     * Run a selector; store the matches as a named set; highlight them. Read-only.
     * @param {string} selector
     * @param {{ name?: string, inPool?: boolean }} [opts]
     */
    async find(selector, { name, inPool = true } = {}) {
      const ctx = { glyph: s.glyph, master: s.master };
      const sel = parseQueued(selector, 'find');
      const fontWide = !sel.glyphs.current;
      // Through the job runner even in one glyph (inline, with no pool), so a corner selector
      // also lists the ink outline's junctions, as apply reads it (GitHub #191).
      const pool = fontWide && inPool ? s.pool : null;
      const result = await whileCurrent(() => findInPool(pool, s.font, sel, ctx), 'find');
      const handle = name ?? shared.nextId('$c');
      s.sets.set(handle, result);
      highlightSet(handle);
      const names = [...new Set(result.ids.map((a) => parseAddress(a).glyph).filter(Boolean))];
      s.lastFind = { handle, count: result.count, glyphIds: names.map((n) => glyphIdOf(s.font, n)).filter(Boolean) };
      s.log.push({ tool: 'find', selector: String(selector), handle, count: result.count });
      emit('find');
      const { ids, parsed, ...concise } = result;
      return { handle, ...concise, ranIn: pool ? 'workers' : 'main thread' };
    },
    /** Details for ids or a set handle: coordinates, types, angles, tensions. Read-only. */
    inspect(ref = '@selection', { full = false } = {}) {
      const out = [];
      // Junctions in a found set are corners of the ink outline, not drawn points: cuts describes them.
      const addrs = typeof ref === 'string' && ref.startsWith('$') ? (s.sets.get(ref)?.ids ?? []).filter((a) => !isInkAddress(a)) : null;
      const items = addrs ? addrs.map(parseAddress) : resolveIds(ref).map((id) => ({ glyph: s.glyph, master: masterName(s.master), id }));
      for (const a of items.slice(0, full ? 500 : 20)) {
        const g = s.font.glyphs[a.glyph ?? s.glyph];
        const mid = masterById(s.font, a.master)?.id ?? s.master;
        const layer = g.layers[mid];
        const m = measureLayer(layer);
        let rec = m.nodes.get(a.id) ?? m.handles.get(a.id) ?? m.segments.get(a.id) ?? m.paths.get(a.id);
        // Segments say which white space they face, so "the counter side" is read, not guessed from coordinates.
        if (m.segments.has(a.id)) rec = { ...rec, faces: measures.faces.fn(layer, a.id) };
        out.push({ address: `${g.name}/${masterName(mid)}/${rec?.path ?? ''}/${a.id}`, ...round(rec) });
      }
      return { count: items.length, shown: out.length, items: out };
    },
    /**
     * Measures with units, per master. Read-only. Full addresses (o/Bold/p1/s5) or a $set
     * from find can name another glyph than the one in view; ids alone mean the glyph in view.
     * @param {string} prop
     * @param {string | string[]} [ref]
     */
    measure(prop, ref = '@selection') {
      const m = measures[vocab.resolve(prop, { expect: 'property' }) ?? prop];
      if (!m) throw new Error(`Unknown measure ${prop}. Measures: ${Object.keys(measures).join(', ')}`);
      let list = ref;
      if (typeof list === 'string' && list.startsWith('$')) {
        const set = s.sets.get(list);
        if (!set) throw new Error(`No result set ${list}. Sets: ${[...s.sets.keys()].join(', ') || 'none yet'}`);
        list = set.ids.filter((a) => !isInkAddress(a));
      }
      if (list === undefined || list === '@selection') list = [...s.selection];
      if (typeof list === 'string') list = [list];
      const addrs = list.map(parseAddress);
      const glyphs = [...new Set(addrs.map((a) => a.glyph ?? s.glyph))];
      if (glyphs.length > 1) {
        // Ids in many glyphs (a font-wide find): measured in the worker pool, inline with none.
        const unknown = glyphs.filter((n) => !s.font.glyphs[n]);
        if (unknown.length) throw new Error(`No glyph ${unknown.join(', ')}. Glyphs: ${Object.keys(s.font.glyphs).join(', ')}`);
        const idsByGlyph = Object.fromEntries(glyphs.map((n) => [n, [...new Set(addrs.filter((a) => (a.glyph ?? s.glyph) === n).map((a) => a.id ?? a.path))]]));
        const key = Object.keys(measures).find((k) => measures[k] === m);
        return whileCurrent(() => measureInPool(s.pool, s.font, key, idsByGlyph), 'measure').then(({ results }) => {
          const perGlyph = {};
          for (const r of results) (perGlyph[r.glyph] ??= {})[masterName(r.master)] = Object.fromEntries(Object.entries(r.values).map(([id, v]) => [id, round(v)]));
          return { measure: prop, unit: m.unit, perGlyph, ranIn: s.pool ? 'workers' : 'main thread' };
        });
      }
      const glyphName = glyphs[0] ?? s.glyph;
      const g = s.font.glyphs[glyphName];
      if (!g) throw new Error(`No glyph ${glyphName}. Glyphs: ${Object.keys(s.font.glyphs).join(', ')}`);
      const ids = [...new Set(addrs.map((a) => a.id ?? a.path))];
      const per = {};
      for (const mid of Object.keys(g.layers)) {
        per[masterName(mid)] = Object.fromEntries(ids.map((id) => [id, round(m.fn(g.layers[mid], id))]));
      }
      return { measure: prop, unit: m.unit, glyph: glyphName, perMaster: per };
    },
    /**
     * Where a glyph is used through components in one master (default the master in view):
     * direct and nested hosts, each route once, with the transform from the glyph into the host.
     * Read-only: no proposal, no undo step, the revision stays.
     * @param {string} [glyph]
     * @param {{ master?: string }} [opts]
     */
    uses(glyph = s.glyph, { master } = {}) {
      if (!s.font.glyphs[glyph]) throw new Error(`No glyph ${glyph}. Glyphs: ${Object.keys(s.font.glyphs).join(', ')}`);
      const mm = master ? masterById(s.font, master) : masterById(s.font, s.master);
      if (!mm) throw new Error(`No master ${master ?? s.master}. Masters: ${s.font.masters.map((x) => x.name).join(', ')}`);
      const r = componentUses(s.font, glyph, mm.id);
      const reading = r.occurrences.total
        ? `${glyph} is drawn in ${r.hosts} glyph${r.hosts === 1 ? '' : 's'} in ${mm.name}, ${r.occurrences.total} time${r.occurrences.total === 1 ? '' : 's'} (${r.occurrences.indirect} through another component)`
        : `${glyph} is not used as a component in ${mm.name}`;
      const { uses, ...rest } = r;
      // The verdict and diagnostics come first, so a long answer cut for the model still says whether it is complete.
      return { reading: r.complete ? reading : `${reading}; the search is incomplete (see diagnostics)`, ...rest, master: mm.name, masterId: mm.id, uses };
    },
    /**
     * Spacing metrics of any glyphs, per master (read-only): advance width, left and right
     * sidebearings and the outline's bounds. glyphs: names, "all", or none for the glyph in view.
     * @param {string | string[]} [glyphs]
     * @param {{ master?: string }} [opts]
     */
    metrics(glyphs, { master } = {}) {
      let names = typeof glyphs === 'string' ? glyphs.split(',').map((x) => x.trim()).filter(Boolean) : glyphs ?? [];
      if (!names.length) names = [s.glyph];
      if (names.includes('all')) names = Object.keys(s.font.glyphs);
      const missing = names.filter((n) => !s.font.glyphs[n]);
      if (missing.length) throw new Error(`No glyph ${missing.join(', ')}. Glyphs: ${Object.keys(s.font.glyphs).join(', ')}`);
      let mids = s.font.masters.map((mm) => mm.id);
      if (master) {
        const mm = masterById(s.font, master);
        if (!mm) throw new Error(`No master ${master ?? s.master}. Masters: ${s.font.masters.map((x) => x.name).join(', ')}`);
        mids = [mm.id];
      }
      const out = {};
      for (const name of names) {
        const g = s.font.glyphs[name];
        out[name] = {};
        for (const mid of mids) {
          const layer = g.layers[mid];
          if (!layer) continue;
          const mm = layerMetrics(layer, s.font);
          const b = mm.bounds;
          out[name][masterName(mid)] = {
            width: mm.width, left: round(mm.left), right: round(mm.right),
            bounds: b ? { xMin: round(b.xMin), xMax: round(b.xMax), yMin: round(b.yMin), yMax: round(b.yMax), outlineWidth: round(b.xMax - b.xMin) } : null,
          };
        }
      }
      return { unit: 'fontUnit', note: 'width is the advance width (what "how wide" means in Glyphs); left and right are the sidebearings; bounds is the outline box.', glyphs: out };
    },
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
      if (!g) throw new Error(`No glyph ${glyphName}`);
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
        const a = anatomyOf(layer, { upm: s.font.unitsPerEm ?? 1000, italicAngle, horizontal });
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
    /** SVG of the current glyph or a proposal's after state, for the model to look at. Read-only. */
    render(ref) {
      const p = typeof ref === 'string' && s.proposals.get(ref);
      const g = p ? Object.values(p.after).find(Boolean) ?? currentGlyph() : currentGlyph();
      const m = masterById(s.font, s.master);
      return layerToSVG(inkOf(g.layers[s.master], s.master).layer, { metrics: m.metrics });
    },
    /** Checks on the current glyph or a proposal. Read-only. */
    /**
     * @param {string | string[]} [ref] a proposal ($p1), glyph names ('n o', ['n', 'o']) or 'all'; default the glyph in view
     */
    check(ref) {
      const p = typeof ref === 'string' && s.proposals.get(ref);
      const skipped = (g) => Object.entries(g.layers).flatMap(([mid, layer]) => liveOf(layer, mid).skipped.map((sk) => ({
        glyph: g.name, master: masterName(mid), code: 'treatmentSkipped', message: `${sk.id} at ${sk.target} is not drawn: ${sk.reason}`,
      })));
      // Nodes that overshoot past an overshoot zone of their master (issue #78). Cheap, so read here.
      const zones = (g) => Object.entries(g.layers).flatMap(([mid, layer]) => {
        const m = masterById(s.font, mid);
        return m?.zones ? checkZones(layer, m).map((w) => ({ glyph: g.name, master: m.name, code: w.code, message: w.message })) : [];
      });
      const names = p || ref === undefined ? null
        : ref === 'all' ? Object.keys(s.font.glyphs)
          : (Array.isArray(ref) ? ref : String(ref).split(/[\s,]+/)).filter(Boolean);
      if (names) {
        // Many glyphs: the geometry checks run in the worker pool (inline with none); the skipped
        // treatments need the whole font, so they are read here, only for glyphs that have treatments.
        const unknown = names.filter((n) => !s.font.glyphs[n]);
        if (unknown.length) throw new Error(`check: no glyph ${unknown.join(', ')}. Name glyphs, 'all', a proposal ($p1), or nothing for the glyph in view.`);
        return whileCurrent(() => checkInPool(s.pool, s.font, names), 'check').then(({ results }) => ({
          glyphs: results.length,
          warnings: results.flatMap((r) => {
            const g = s.font.glyphs[r.glyph];
            const live = g && Object.values(g.layers).some((l) => l.treatments?.length) ? skipped(g) : [];
            return [...r.warnings.map((w) => ({ glyph: r.glyph, master: masterName(w.master), code: w.code, message: w.message })), ...(g ? zones(g) : []), ...live];
          }),
          ranIn: s.pool ? 'workers' : 'main thread',
        }));
      }
      const glyphs = p ? Object.values(p.after).filter(Boolean) : [currentGlyph()];
      return glyphs.flatMap((g) => [
        ...checkGlyph(g).map((w) => ({ glyph: g.name, master: masterName(w.master), code: w.code, message: w.message })),
        ...zones(g),
        ...skipped(g),
      ]);
    },
    /** Operations, vocabulary terms and the glossary. Read-only. */
    describe(name) {
      if (!name) return describeAll();
      if (registry.has(name)) return registry.describe(name);
      // The agent's own tools (draw, find, metrics ...) and the skeleton format that draw takes.
      const tool = modelToolDocs().find((d) => d.name === name || (name === 'help' && d.name === 'describe') || (name === 'status' && d.name === 'context'));
      if (tool) return { tool: tool.name, description: tool.description, input: tool.input_schema.properties ?? {}, ...(tool.name === 'draw' ? { skeletons: Object.keys(SKELETONS), skeletonFormat: SKELETON_FORMAT } : {}) };
      if (/^skeletons?$/i.test(name)) return { skeletonFormat: SKELETON_FORMAT, builtIn: Object.keys(SKELETONS), example: { glyph: 'n', skeleton: SKELETONS.n } };
      const id = vocab.resolve(name);
      if (id) {
        const c = vocab.get(id);
        if (c.scheme === 'operation' && registry.has(id)) return registry.describe(id);
        const other = vocab.senses(name).filter((x) => x.id !== id).map((x) => `${x.id} (${x.scheme})`);
        const more = other.length ? { otherSenses: other } : {};
        if (treatments[id]) {
          return { ...vocab.describe(id), appliesTo: treatments[id].appliesTo, params: treatments[id].params, defaults: treatmentDefaults(s.font, id), modes: ['live (default)', 'bake'], example: EXAMPLES[id], ...(id === 'serif' ? { targets: SERIF_TARGETS } : {}), ...more };
        }
        return { ...vocab.describe(id), ...more };
      }
      const senses = vocab.senses(name);
      if (senses.length) return { ambiguous: name, senses: senses.map((x) => vocab.describe(x.id)) };
      s.words.add(name, { source: 'describe' });
      throw new Error(`Nothing called "${name}". Try describe() for the list.`);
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
      if (!g) throw new Error(`No glyph ${glyphName}`);
      const mid = master ? resolveTarget(s.font, master) ?? master : s.master;
      const layer = g.layers[mid];
      if (!layer) throw new Error(`${g.name} has no layer in master ${master}`);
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
      if (!s.font.glyphs[glyphName]) throw new Error(`No glyph ${glyphName}. Glyphs: ${Object.keys(s.font.glyphs).join(', ')}`);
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
        ? (await glyphAtInPool(s.pool, s.font, glyphName, places, { axes, draw })).reports
        : glyphAtPlaces(s.font, glyphName, places, { axes, draw });
      const collapsed = [];
      const out = reports.map((r) => {
        if (r.problem) return { place: r.label, kind: r.kind, location: round(r.userLocation), problem: r.problem };
        for (const c of r.contours) if (c.areaRatio !== null && c.areaRatio < 0.01) collapsed.push(`${c.path} at ${r.label}`);
        const b = r.bounds;
        return {
          place: r.label, kind: r.kind, location: round(r.userLocation), weights: round(r.weights), width: round(r.width),
          bounds: b ? round({ xMin: b.xMin, xMax: b.xMax, yMin: b.yMin, yMax: b.yMax }) : null,
          contours: r.contours.map((c) => ({ path: c.path, direction: c.direction, area: round(c.area), areaRatio: round(c.areaRatio) })),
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
     * Kerning, read-only. pair "T odieresis" (or ["T", "odieresis"]): why the pair has its value in
     * each master (the first glyph's right group, the second's left group, the four candidate records
     * strongest first, the winner). One glyph name: its groups in each master. Nothing: every kerning
     * group with its members, glyphs in two groups on one side, and groups that differ between masters.
     */
    kerning(query, { master = undefined } = {}) {
      const parts = Array.isArray(query) ? query : String(query ?? '').trim().split(/\s+/).filter(Boolean);
      let ms = s.font.masters;
      if (master) {
        const mm = masterById(s.font, master);
        if (!mm) throw new Error(`No master ${master ?? s.master}. Masters: ${s.font.masters.map((x) => x.name).join(', ')}`);
        ms = [mm];
      }
      for (const g of parts) if (!s.font.glyphs[g]) throw new Error(`No glyph ${g}.`);
      const note = 'Right group: the glyph\'s group when it comes first in a pair (UFO public.kern1). Left group: when it comes second (public.kern2). Precedence: exact pair, glyph-group, group-glyph, group-group; an explicit 0 suppresses inheritance.';
      if (parts.length === 2) {
        const perMaster = {};
        for (const m of ms) {
          const e = explainPair(m.kerning, m.groups, parts[0], parts[1]);
          perMaster[m.name] = {
            // stored: false means no record applies (the pair is unkerned), which differs from a stored 0.
            value: e.value, stored: !!e.winner, rightGroup: e.rightGroup && groupName(e.rightGroup), leftGroup: e.leftGroup && groupName(e.leftGroup),
            winner: e.winner ? { scope: e.winner.scope, first: e.winner.first, second: e.winner.second, value: e.winner.value } : null,
            candidates: e.candidates.map((c) => ({ scope: c.scope, first: c.first, second: c.second, stored: c.value !== undefined, value: c.value ?? null, ...(c.missing ? { missing: c.missing } : {}) })),
            ...(e.ambiguous.length ? { ambiguous: e.ambiguous } : {}),
          };
        }
        return { pair: parts, unit: 'fontUnit', note, perMaster };
      }
      if (parts.length === 1) {
        const g = parts[0];
        const perMaster = {};
        for (const m of ms) {
          const { first, second } = kerningMembership(m.groups);
          const rows = Object.entries(m.kerning ?? {});
          perMaster[m.name] = {
            rightGroup: (first.get(g) ?? []).map(groupName), leftGroup: (second.get(g) ?? []).map(groupName),
            exceptions: rows.filter(([l, row]) => l === g || (row && g in row)).reduce((n, [l, row]) => n + (l === g ? Object.keys(row).length : 1), 0),
          };
        }
        return { glyph: g, note, perMaster };
      }
      if (parts.length) throw new Error('Give one glyph, two glyphs (a pair), or nothing.');
      const perMaster = {};
      const sigs = new Map();
      for (const m of ms) {
        const groups = Object.fromEntries(Object.entries(m.groups ?? {}).filter(([k]) => k.startsWith('public.kern')).map(([k, l]) => [k, l]));
        sigs.set(m.name, JSON.stringify(Object.keys(groups).sort().map((k) => [k, [...groups[k]].sort()])));
        perMaster[m.name] = { groups, pairs: Object.values(m.kerning ?? {}).reduce((n, row) => n + Object.keys(row ?? {}).length, 0), problems: groupProblems(m.groups) };
      }
      return { note, groupsDiffer: new Set(sigs.values()).size > 1, perMaster };
    },
    /**
     * Saved proof samples and comparison with a built font, through the files
     * service: { action: list | save | recall | next | prev | cancel | compare | trace, ... }.
     * trace needs no store: the Proof's calt simulation of text (else the Proof's own text) in the
     * master in view, row by row, as `scene trace` prints it (#69).
     * View state only; nothing here is an undo step.
     * @param {{ action?: string, name?: string, text?: string, size?: number, group?: string, at?: string, build?: string }} [input]
     */
    async sample({ action = 'list', name, text, size, group, at, build } = {}) {
      if (action === 'trace') {
        const t = text || (s.proofText ?? defaultProofText(s.font, glyphsInView()));
        return proofTrace(s.font, t, { master: s.master, enabled: s.proofFeatures.calt !== false });
      }
      const f = shared.api.files;
      if (!f) throw new Error('sample: no project store is attached to this session.');
      switch (action) {
        case 'list': return f.sample({ action: 'list' });
        case 'save': return f.sample({ action: 'save', name, text, size, group, occurrence: at, ...(build ? { from: { kind: 'build', digest: build } } : {}) });
        case 'recall': return f.sample({ action: 'recall', name, occurrence: at });
        case 'next': return f.sample({ action: 'step', by: 1 });
        case 'prev': return f.sample({ action: 'step', by: -1 });
        case 'cancel': return f.sample({ action: 'cancel' });
        // Deleting a designer's saved sample is the person's own step (CLI: sample delete NAME).
        case 'compare': return f.compare({ sample: name ?? null, text: name ? null : text ?? null, digest: build ?? null, occurrence: at ?? null });
        default: throw new Error(`sample: action is list, save, recall, next, prev, cancel, compare or trace, not ${action}${action === 'delete' ? '; deleting a saved sample is the designer\'s own step (sample delete NAME)' : ''}`);
      }
    },
    /**
     * Which point of each master pairs with which point of the reference master (the default one
     * unless named), read-only: per master and path the start node, direction and point count, the
     * current pairs, and findings where a start, direction or path order fits the reference better,
     * each with the steps that would repair that one master (reversePath, setStartNode), or why none
     * is offered (tied candidates, open paths, mismatched counts). Nothing is applied.
     */
    landmarks(glyphName = s.glyph, { reference = /** @type {string | undefined} */ (undefined) } = {}) {
      if (!s.font.glyphs[glyphName]) throw new Error(`No glyph ${glyphName}. Glyphs: ${Object.keys(s.font.glyphs).join(', ')}`);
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

/** The first sentence of a summary: up to the first . ! or ? that ends the text or comes before a space (not the one in e.g., i.e., etc. or vs.), or all of it. */
function firstSentence(text) {
  const m = /^[\s\S]*?(?<!\b(?:e\.g|i\.e|etc|vs))[.!?](?=\s|$)/.exec(text);
  return m ? m[0] : text;
}
