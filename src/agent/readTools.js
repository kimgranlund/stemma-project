// The session's read-only and view tools: context, find, inspect, measure, uses,
// metrics, render, check and describe. None changes the font. Tools about one
// glyph's outline are in outlineTools.js, and about text in textTools.js.
// Each has a CLI spelling in cli.js.

import { registry } from '../kernel/index.js';
import { parseAddress, defaultMasterOf, masterById, layerMetrics, layerBounds, componentUses, isInkAddress, layerInView, layerShown, masterOfTarget, resolveTarget, resolveLayerTarget, splitTarget, targetLabel, sourceTargets, brokenComponents, glyphNamed } from '../core/model.js';
import { componentsAt, perMasterReason, standIns, unplaced } from '../core/interpolate.js';
import { checkGlyph, checkZones } from '../core/checks.js';
import { fieldLines } from '../core/projectFields.js';
import { measureLayer, measures } from '../measure/index.js';
import { layerToSVG } from '../core/svgpath.js';
import { vocab } from '../vocab/index.js';
import { findInPool, checkInPool, measureInPool, boundsInPool } from '../workers/jobs.js';
import { refuseComponents } from '../select/selector.js';
import { treatments, treatmentDefaults, treatmentEnv, liveLayer, pairingProblem } from '../treatments/index.js';
import { SKELETONS, SKELETON_FORMAT } from '../draw/index.js';
import { createModelTools } from '../tools/modelTools.js';
import { activeSurface, SURFACES } from '../surfaces/index.js';
import { glyphIdOf } from '../core/ids.js';
import { EXAMPLES, SERIF_TARGETS, round, noGlyph } from './toolOutput.js';
import { COMMAND_SPECS, commandPage, commandsPage } from './commandSpecs.js';
import { asksDesigner, landsChanges } from './commitTools.js';

/** A name find keeps a set under: one word, with or without its $. */
const SET_NAME = /^\$?[\p{L}\p{N}_][\p{L}\p{N}\p{M}_.-]*$/u;

/** What no target holds, but a second command or a flag after one does: a lone ; or |, a line break, a --. */
const MORE_THAN_A_TARGET = /(?:^|\s)(?:[;|](?:\s|$)|--)|[\n\r\u2028\u2029]/;

const docTools = createModelTools(registry);

/** shared: the session's state and helpers, built by createSession in session.js. */
export function readTools(shared) {
  const { s, whileCurrent, emit, highlightSet, currentGlyph, glyphsInView, occurrenceInView, referents, parseQueued, masterName, resolveIds, designspaceContext, liveOf, inkOf, proofGapNow, screenNow, screenManifest } = shared;

  /**
   * describe() with no name: every operation by namespace with the first sentence of its summary,
   * and the tool names. The whole summary, arguments and an example come from describe(<op>), so
   * the list grows by one short line per operation and stays well under the model's result cap
   * (test/modelTools.test.js holds it to 85% of MAX_RESULT_CHARS).
   */
  function describeAll() {
    const operations = {};
    // An op kept out of the edit tool's list (agent: 'line') is left out here too; describe(<op>) and the page of system explain it.
    for (const o of registry.list()) if (!registry.get(o.name)?.agent) (operations[o.namespace] ??= []).push(`${o.name}: ${firstSentence(o.summary)}`);
    // An MCP client and a web page have no tool that runs a line, so they are told of none.
    const { caller } = shared.whoNow(), noLines = asksDesigner(caller) && !landsChanges(caller);
    return { operations, tools: modelToolDocs().filter((d) => !noLines || !docTools.chatOnly(d.name)).map((d) => d.name), more: `${noLines ? '' : 'describe("commands") lists every command; '}describe(<operation>) gives its whole summary, arguments and an example; describe(<tool>) explains a tool; describe("skeleton") the format draw takes; describe("ui") every scene, pane, tab, tool and mode of the screen; describe("surface") what the surface Stemma runs on can do.` };
  }

  /**
   * describe("surface"): the manifest of the surface Stemma runs on, so the agent offers only what it
   * can do; an op or tool that needs more is refused before it starts (src/surfaces/).
   */
  function surfacePage() {
    const { name, description, note, capabilities } = activeSurface();
    return { surface: name, description, ...(note ? { note } : {}), capabilities, others: Object.keys(SURFACES).filter((n) => n !== name), refuses: 'An operation or tool that needs a capability this surface lacks is refused before it starts; the refusal names what is missing and the surfaces that have it.' };
  }

  /** The model's tool definitions, for describe(<tool>). */
  function modelToolDocs() {
    toolDocs ??= docTools.definitions({ eagerInputStreaming: false, detailed: true });
    return toolDocs;
  }

  let toolDocs = null;

  /** Whether such a text names something inspect can read: a set, or an address in a glyph that has it (a glyph, a master and an id from another editor may hold spaces). @param {string} ref */
  function isTarget(ref) {
    if (s.sets.has(ref)) return true;
    const a = parseAddress(ref), g = glyphNamed(s.font, a.glyph ?? s.glyph), id = a.id ?? a.path;
    return !!g && sourceTargets(g).some((t) => {
      const layer = layerInView(g, t), m = measureLayer(layer);
      return [m.nodes, m.handles, m.segments, m.paths].some((x) => x.has(id)) || [...(layer.anchors ?? []), ...(layer.components ?? [])].some((x) => x.id === id);
    });
  }

  return {
    /** Current font, glyph, master, selection, the view around the canvas and open proposals. Read-only. */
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
        components: (layerInView(currentGlyph(), s.master)?.components ?? []).map((c) => ({ id: c.id, base: c.base, transform: c.transform })),
        anchors: (layerInView(currentGlyph(), s.master)?.anchors ?? []).map((a) => ({ id: a.id, name: a.name, x: a.x, y: a.y })),
        master: masterName(s.master),
        // An intermediate layer in view (#251): master holds the address spelling (Light~i1), layer its name.
        ...(s.master.includes('~') ? { layer: targetLabel(s.font, s.master) } : {}),
        ...designspaceContext(),
        inView: glyphsInView(),
        ...(gap ? { proofGap: { pair: gap.pair, index: gap.index, kerningShown: s.proofKerning, explain: `kerning ${gap.pair.join(' ')}` } } : {}),
        // Which occurrence in the line the canvas edits, and its neighbours: the same one the person sees.
        occurrence: occurrenceInView(),
        selection: [...s.selection],
        // The screen around the canvas: scene, split, open pane, right tab, tool and modes on (describe("ui") names them).
        view: screenNow(),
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
      // A name with a space, a quote or a separator in it could not be given to the next tool or line as a set.
      if (name != null && !SET_NAME.test(name)) throw new Error(`find: ${JSON.stringify(name)} is no name for a set; give one word of letters, digits, _, - or ., such as $traps.`);
      if (name?.startsWith('$_')) throw new Error(`find: ${name} starts with $_, which a pipeline keeps for its own sets for the line; name the set another way, such as $sharp.`);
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
      // A selector or several ids still answer with an empty record, as in runs recorded before, which must replay the same.
      if (typeof ref === 'string' && MORE_THAN_A_TARGET.test(ref) && !isTarget(ref)) throw new Error(`inspect: ${JSON.stringify(ref)} is no target. Give one id (n4), one address (n/Light/p1/n4), a set from find ($c1) or @selection, and nothing after it.`);
      const out = [];
      // Junctions in a found set are corners of the ink outline, not drawn points: cuts describes them.
      const addrs = typeof ref === 'string' && ref.startsWith('$') ? (s.sets.get(ref)?.ids ?? []).filter((a) => !isInkAddress(a)) : null;
      const items = addrs ? addrs.map(parseAddress) : resolveIds(ref).map((id) => ({ glyph: s.glyph, master: masterName(s.master), id }));
      for (const a of items.slice(0, full ? 500 : 20)) {
        const g = glyphNamed(s.font, a.glyph ?? s.glyph);
        if (!g) throw noGlyph(s.font, a.glyph ?? s.glyph);
        const mid = (a.master ? resolveTarget(s.font, a.master) : null) ?? s.master;
        const layer = layerInView(g, mid);
        if (!layer) throw new Error(`inspect: ${a.glyph ?? s.glyph} has no layer at ${masterName(mid)}. Its layers: ${sourceTargets(g).map(masterName).join(', ')}.`);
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
        refuseComponents(set.parsed, 'measure');
        list = set.ids.filter((a) => !isInkAddress(a));
      }
      if (list === undefined || list === '@selection') list = [...s.selection];
      if (typeof list === 'string') list = [list];
      const addrs = list.map(parseAddress);
      // A component id (c3, h/Light/c3, or one selected on the canvas) has no measures: refuse it as a component set is.
      const isComponent = (/** @type {any} */ a) => Object.values(glyphNamed(s.font, a.glyph ?? s.glyph)?.layers ?? {}).some((/** @type {any} */ l) => l.components?.some((/** @type {any} */ c) => c.id === (a.id ?? a.path)));
      if (addrs.some(isComponent)) refuseComponents({ element: 'component' }, 'measure');
      const glyphs = [...new Set(addrs.map((a) => a.glyph ?? s.glyph))];
      if (glyphs.length > 1) {
        // Ids in many glyphs (a font-wide find): measured in the worker pool, inline with none.
        const unknown = glyphs.filter((n) => !glyphNamed(s.font, n));
        if (unknown.length) throw noGlyph(s.font, unknown);
        const idsByGlyph = Object.fromEntries(glyphs.map((n) => [n, [...new Set(addrs.filter((a) => (a.glyph ?? s.glyph) === n).map((a) => a.id ?? a.path))]]));
        const key = Object.keys(measures).find((k) => measures[k] === m);
        return whileCurrent(() => measureInPool(s.pool, s.font, key, idsByGlyph), 'measure').then(({ results }) => {
          const perGlyph = {};
          for (const r of results) (perGlyph[r.glyph] ??= {})[masterName(r.master)] = Object.fromEntries(Object.entries(r.values).map(([id, v]) => [id, round(v)]));
          return { measure: prop, unit: m.unit, perGlyph, ranIn: s.pool ? 'workers' : 'main thread' };
        });
      }
      const glyphName = glyphs[0] ?? s.glyph;
      const g = glyphNamed(s.font, glyphName);
      if (!g) throw noGlyph(s.font, glyphName);
      const ids = [...new Set(addrs.map((a) => a.id ?? a.path))];
      const per = {};
      // Every source of the glyph: its masters, then its intermediate layers (Light~i1).
      for (const t of sourceTargets(g)) {
        per[masterName(t)] = Object.fromEntries(ids.map((id) => [id, round(m.fn(layerInView(g, t), id))]));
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
      if (!glyphNamed(s.font, glyph)) throw noGlyph(s.font, glyph);
      // Where a glyph is placed is per master: Light~i1 reads as Light.
      const mm = masterById(s.font, masterOfTarget(resolveLayerTarget(s.font, master) ?? s.master));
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
     * Named glyphs are measured in the worker pool (W1) and the answer is a promise; the glyph in
     * view is measured here.
     * @param {string | string[]} [glyphs]
     * @param {{ master?: string }} [opts]
     */
    metrics(glyphs, { master } = {}) {
      let names = typeof glyphs === 'string' ? glyphs.split(',').map((x) => x.trim()).filter(Boolean) : glyphs ?? [];
      const inView = !names.length;
      if (inView) names = [s.glyph];
      if (names.includes('all')) names = Object.keys(s.font.glyphs);
      const missing = names.filter((n) => !glyphNamed(s.font, n));
      if (missing.length) throw noGlyph(s.font, missing);
      // Every source of each glyph (its masters, then its intermediate layers), or the one layer named:
      // a master, or an intermediate layer of one (Light~i1).
      /** @type {string[] | null} */
      let mids = null;
      if (master) mids = [/** @type {string} */ (resolveLayerTarget(s.font, master))];
      // A base that cannot be blended at an intermediate layer is measured as in its master, and named here.
      /** @type {Set<string>} */
      const problems = new Set();
      /** @param {any} layer @param {string} mid */
      const boundsOf = (layer, mid) => {
        const v = componentsAt(s.font, mid, layer);
        for (const p of v.problems) problems.add(`${masterName(mid)}: ${standIns([p])}`);
        return layerBounds(layer, v.font);
      };
      const note = 'width is the advance width (what "how wide" means in Glyphs); left and right are the sidebearings; bounds is the outline box.';
      /** @param {string} name @param {string} mid @param {any} bounds */
      const row = (name, mid, bounds) => {
        const layer = layerInView(s.font.glyphs[name], mid);
        const mm = layerMetrics(layer, s.font, bounds);
        const b = mm.bounds;
        return {
          width: mm.width, left: round(mm.left), right: round(mm.right),
          bounds: b ? { xMin: round(b.xMin), xMax: round(b.xMax), yMin: round(b.yMin), yMax: round(b.yMax), outlineWidth: round(b.xMax - b.xMin) } : null,
        };
      };
      /** @param {{ glyph: string, master: string, bounds: any }[]} results */
      const answer = (results) => {
        const out = Object.fromEntries(names.filter((n) => glyphNamed(s.font, n)).map((n) => [n, {}]));
        for (const r of results) {
          const g = glyphNamed(s.font, r.glyph);
          const layer = layerInView(g, r.master);
          if (!layer) continue;
          // A worker sees only the layer's own paths: components are added here, as the font draws them there.
          const bounds = layer.components?.length ? boundsOf(layer, r.master) : r.bounds;
          out[r.glyph][masterName(r.master)] = row(r.glyph, r.master, bounds);
        }
        return out;
      };
      if (inView) {
        const g = s.font.glyphs[names[0]];
        const results = (mids ?? sourceTargets(g)).filter((mid) => layerInView(g, mid)).map((mid) => ({ glyph: names[0], master: mid, bounds: boundsOf(layerInView(g, mid), mid) }));
        const glyphsOut = answer(results);
        return { unit: 'fontUnit', note, glyphs: glyphsOut, ...(problems.size ? { problems: [...problems] } : {}) };
      }
      return whileCurrent(() => boundsInPool(s.pool, s.font, names, mids), 'metrics').then(({ results }) => {
        const glyphsOut = answer(results);
        return { unit: 'fontUnit', note, glyphs: glyphsOut, ...(problems.size ? { problems: [...problems] } : {}), ranIn: s.pool ? 'workers' : 'main thread' };
      });
    },
    /** SVG of the current glyph or a proposal's after state, for the model to look at. Read-only. */
    render(ref) {
      const p = typeof ref === 'string' && s.proposals.get(ref);
      const g = p ? Object.values(p.after).find(Boolean) ?? currentGlyph() : currentGlyph();
      const m = masterById(s.font, masterOfTarget(s.master));
      // A glyph with no drawing at the intermediate in view is drawn in its master, components included (#251).
      const shown = layerShown(g, s.master, true);
      if (!shown) throw new Error(`${g.name} has no drawing in ${m.name}`);
      const ink = inkOf(shown.layer, shown.target), why = unplaced(ink.problems);
      if (why) throw new Error(`${g.name} is not drawn: ${why}`);
      return layerToSVG(ink.layer, { metrics: m.metrics, desc: standIns(ink.problems) });
    },
    /** Checks on the current glyph or a proposal. Read-only. */
    /**
     * @param {string | string[]} [ref] a proposal ($p1), glyph names ('n o', ['n', 'o']) or 'all'; default the glyph in view
     */
    check(ref) {
      const p = typeof ref === 'string' && s.proposals.get(ref);
      // Every layer a glyph is drawn from, its intermediate layers too, under its own target (#700).
      const sourcesOf = (g) => [...Object.entries(g.layers), ...(s.font.designspace?.intermediates ?? []).filter((im) => g.intermediates?.[im.id]).map((im) => [`${im.master}~${im.id}`, g.intermediates[im.id]])];
      const skipped = (g) => sourcesOf(g).flatMap(([target, layer]) => liveOf(layer, target).skipped.map((sk) => ({
        glyph: g.name, master: masterName(target), code: 'treatmentSkipped', message: `${sk.id} at ${sk.target} is not drawn: ${sk.reason}`,
      })));
      // Masters that pair as stored and not as drawn, which a variable font refuses. A treatment on a crossing removes the glyph's
      // overlaps first, and strokes can cross on a line in one master and on a curve in another. Not said of a treatment that is not
      // drawn (skipped says so), of lines drawn per master on purpose (hatchWarnings.js), or of a glyph the default master lacks, which that font leaves out.
      const apart = (g) => {
        const font = proposed ?? s.font, sources = sourcesOf(g);
        if (sources.length < 2 || !g.layers[defaultMasterOf(font).id] || !sources.some(([, l]) => l.treatments?.length)) return [];
        const live = sources.map(([target, l]) => liveOf(l, target, font));
        if (live.some((r) => r.skipped.length) || perMasterReason(live.flatMap((r) => r.layer.paths))) return [];
        const problem = (layers) => pairingProblem(layers.map((l) => l.paths.filter((path) => path.closed)));
        const why = problem(sources.map(([, l]) => l)) ? null : problem(live.map((r) => r.layer));
        if (!why) return [];
        // The treatments that do it alone; none when only two together do.
        const idsOf = ([, l]) => (l.treatments ?? []).map((t) => t.id), ids = [...new Set(sources.flatMap(idsOf))];
        const by = ids.filter((id) => problem(sources.map(([target, l]) => liveLayer(l, treatmentEnv(font, target), { only: [id] }).layer)));
        const it = by.length === 1 ? 'it' : 'them', everywhere = by.every((id) => sources.every((x) => idsOf(x).includes(id)));
        return [{ glyph: g.name, master: '', code: 'incompatible', message: `with ${by.length ? by.join(', ') : 'its treatments'} drawn in, ${why}: a variable font that holds ${g.name} is refused. ${everywhere ? `Detach ${it}, or redraw the glyph so that its strokes cross on the same segments in every master` : `Attach ${it} in every master, or detach ${it}`}` }];
      };
      // Nodes that overshoot past an overshoot zone of their master (issue #78). Cheap, so read here.
      const zones = (g) => Object.entries(g.layers).flatMap(([mid, layer]) => {
        const m = masterById(s.font, mid);
        return m?.zones ? checkZones(layer, m).map((w) => ({ glyph: g.name, master: m.name, code: w.code, message: w.message })) : [];
      });
      // A placement whose glyph is missing or leads back to this one: it needs the whole font, so it is read here.
      // A proposal is read with its own glyphs in place, so a glyph and what it places can arrive together.
      // Otherwise the font is read when asked, not before the pool's job: an edit may land during it (P6).
      const proposed = p ? { ...s.font, glyphs: { ...s.font.glyphs, ...p.after } } : null;
      const broken = (g, font = proposed ?? s.font) => brokenComponents(font, [g.name]).map((b) => ({
        glyph: g.name, master: targetLabel(font, b.target), code: 'brokenComponent',
        message: b.reason === 'cycle' ? `${b.placement} places ${b.base}, which leads back to ${g.name}: a loop` : `${b.placement} places ${b.base}, which ${glyphNamed(font, b.base) ? `is not drawn in ${masterName(splitTarget(b.target)[0])}` : 'is not in the font'}, so it draws nothing`,
      }));
      const names = p || ref === undefined ? null
        : ref === 'all' ? Object.keys(s.font.glyphs)
          // A text that is one glyph's whole name is that glyph, spaces and all.
          : (Array.isArray(ref) ? ref : glyphNamed(s.font, ref) ? [ref] : String(ref).split(/[\s,]+/)).filter(Boolean);
      if (names) {
        // Many glyphs: the geometry checks run in the worker pool (inline with none); the skipped
        // treatments need the whole font, so they are read here, only for glyphs that have treatments.
        const unknown = names.filter((n) => !glyphNamed(s.font, n));
        if (unknown.length) throw new Error(`check: no glyph ${unknown.join(', ')}. Name glyphs, 'all', a proposal ($p1), or nothing for the glyph in view.`);
        return whileCurrent(() => checkInPool(s.pool, s.font, names), 'check').then(({ results }) => ({
          glyphs: results.length,
          warnings: results.flatMap((r) => {
            const g = glyphNamed(s.font, r.glyph);
            const live = g && sourcesOf(g).some(([, l]) => l.treatments?.length) ? [...skipped(g), ...apart(g)] : [];
            return [...r.warnings.map((w) => ({ glyph: r.glyph, master: masterName(w.master), code: w.code, message: w.message })), ...(g ? [...zones(g), ...broken(g)] : []), ...live];
          }),
          ranIn: s.pool ? 'workers' : 'main thread',
        }));
      }
      const glyphs = p ? Object.values(p.after).filter(Boolean) : [currentGlyph()];
      return glyphs.flatMap((g) => [
        ...checkGlyph(g).map((w) => ({ glyph: g.name, master: masterName(w.master), code: w.code, message: w.message })),
        ...zones(g),
        ...broken(g),
        ...skipped(g),
        ...apart(g),
      ]);
    },
    /**
     * The unknown-word queue (never guessed; the person teaches or dismisses each word): open
     * words by default, every word with all. Read-only.
     * @param {{ all?: boolean }} [opts]
     */
    words({ all = false } = {}) {
      const list = all ? s.words.all() : s.words.open();
      return { count: list.length, words: list.map(({ term, count, status, requests }) => ({ term, count, status, lastRequest: requests.at(-1) ?? null })) };
    },
    /**
     * Operations, vocabulary terms and the glossary, and the command line: describe("commands") lists every command, and
     * a name that is a command too gets its command's flags beside its page. Read-only.
     */
    describe(name) {
      if (!name) return describeAll();
      if (/^commands$/i.test(name)) return commandsPage();
      const page = pageOf(name), cmd = name.toLowerCase();
      return Object.hasOwn(COMMAND_SPECS, cmd) && !page.command ? { ...page, commandLine: { command: cmd, ...commandPage(cmd) } } : page;
    },
  };

  /** What describe says of a name, its command line aside. @param {string} name */
  function pageOf(name) {
    if (registry.has(name)) return opPage(registry.canonical(name));
    // The agent's own tools (draw, find, metrics ...) and the skeleton format that draw takes.
    if (/^lookupreference$/i.test(name)) name = 'lookupReference';
    const tool = modelToolDocs().find((d) => d.name === name || (name === 'help' && d.name === 'describe') || (name === 'status' && d.name === 'context'));
    if (tool?.name === 'lookupReference') return {
      tool: tool.name, description: tool.description, input: tool.input_schema.properties,
      interpret: { action: 'interpret', phrase: 'Find a 2 with a ball terminal curling inward.' },
      phrase: 'Use only a phrase up to 512 UTF-8 bytes. Repeat it unchanged with a cursor for another page. Answer a question with a clearer phrase. An edit intent never edits.',
      search: { action: 'search', characters: ['2'], all: ['specimen:ball-terminal'] },
      compare: { action: 'compare', characters: ['2', '3', '5'], all: ['specimen:ball-terminal'] },
      inspect: 'Use action inspect with the returned pin and a hit’s occurrenceId. For interpret pass snapshot and its collection as pin. Add preview true only to request an approved image.',
      limits: 'Default 3 matches, maximum 10 per page. Metadata is limited to 4096 bytes. A cursor lasts only in this session. Keep the pin and occurrenceId for later inspection.',
    };
    if (tool) return { tool: tool.name, description: tool.description, input: tool.input_schema.properties ?? {}, ...(tool.name === 'draw' ? { skeletons: Object.keys(SKELETONS), skeletonFormat: SKELETON_FORMAT } : {}) };
    if (/^(ui|screen|view)$/i.test(name)) return screenManifest();
    if (/^surfaces?$/i.test(name)) return surfacePage();
    if (/^skeletons?$/i.test(name)) return { skeletonFormat: SKELETON_FORMAT, builtIn: Object.keys(SKELETONS), example: { glyph: 'n', skeleton: SKELETONS.n } };
    const id = vocab.resolve(name);
    if (id) {
      const c = vocab.get(id);
      if (c.scheme === 'operation' && registry.has(id)) return opPage(id);
      const other = vocab.senses(name).filter((x) => x.id !== id).map((x) => `${x.id} (${x.scheme})`);
      const more = other.length ? { otherSenses: other } : {};
      if (treatments[id]) {
        return { ...vocab.describe(id), appliesTo: treatments[id].appliesTo, params: treatments[id].params, defaults: treatmentDefaults(s.font, id), modes: ['live (default)', 'bake'], example: EXAMPLES[id], ...(id === 'serif' ? { targets: SERIF_TARGETS } : {}), ...more };
      }
      return { ...vocab.describe(id), ...more };
    }
    const senses = vocab.senses(name);
    if (senses.length) return { ambiguous: name, senses: senses.map((x) => vocab.describe(x.id)) };
    // A CLI command with no model tool and no word of its own (gesture, explain, man ...): its declaration.
    if (Object.hasOwn(COMMAND_SPECS, name.toLowerCase())) return { command: name.toLowerCase(), ...commandPage(name) };
    const style = vocab.style(name);
    if (style) return vocab.describe(style);
    s.words.add(name, { source: 'describe' });
    throw new Error(`Nothing called "${name}". Try describe() for the list.`);
  }
}

/**
 * An op's man page: what describe always said, plus its old names and the words people use for it,
 * from the registry and the vocabulary (docs/design/cli-ideas.md, section 7).
 * @param {string} name a current op name
 */
function opPage(name) {
  const formerNames = Object.entries(registry.aliases()).filter(([, to]) => to === name).map(([from]) => from);
  const c = vocab.get(name);
  return {
    ...registry.describe(name),
    ...(registry.get(name).agent === 'line' ? { note: name === 'setDrawnOutline' ? 'Only system redraw runs it; no caller gives it as a step.' : 'The chat\'s agent runs it in a command line (edit or propose), not as a step of the edit tool.' } : {}),
    ...(formerNames.length ? { formerNames } : {}),
    ...(c ? { label: c.prefLabel, alsoCalled: c.altLabel ?? [] } : {}),
  };
}

/** The first sentence of a summary: up to the first . ! or ? that ends the text or comes before a space (not the one in e.g., i.e., etc. or vs.), or all of it. */
function firstSentence(text) {
  const m = /^[\s\S]*?(?<!\b(?:e\.g|i\.e|etc|vs))[.!?](?=\s|$)/.exec(text);
  return m ? m[0] : text;
}
