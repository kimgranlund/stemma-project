// The session's tools that change the font: edit, apply and draw. Every change is
// { op, args } steps through the registry, applied directly as one undo step or held as a
// proposal ($pN). Code mode (a script tool) is a later slice (docs/design/agent-tool-api.md). commitTools.js settles proposals and history;
// tuneTools.js holds recipes, spacing and tune.

import { registry } from '../kernel/index.js';
import { runStepsOnFont, checkStep } from '../core/compose.js';
import { seqFloorOf } from './seqFloor.js';
import { parseAddress, masterById, resolveTarget, findPoint, settingsOf, layerBounds, layerInView, roundLayer, glyphNamed, everyLayer } from '../core/model.js';
import { inkTargetsInPool, dryRunInPool } from '../workers/jobs.js';
import { checkGlyph } from '../core/checks.js';
import { find as findSync, scopeGlyphs, refuseComponents } from '../select/selector.js';
import { vocab } from '../vocab/index.js';
import { validate } from '../core/schema.js';
import { treatments, treatmentDefaults, targetId, SOURCED, relevantParams } from '../treatments/index.js';
import { compileSkeleton, SKELETONS } from '../draw/index.js';
import { withoutNulls } from '../core/skeleton.js';
import { compileRecipe, recipesOf } from '../core/letterRecipes.js';
import { glyphNameFor, codePointForName } from '../core/unicode.js';
import { clearGlyph, treatmentsOf } from './clearGlyph.js';
import { labelledFields } from '../core/projectFields.js';
import { EXAMPLES, fmtLength, kerningSummary, describeSteps, noGlyph } from './toolOutput.js';
import { pathOps } from '../pathops/index.js';
import { asksDesigner, landsChanges, idEpochsOf, argGlyphIdsOf, namingOf } from './commitTools.js';
import { UnseenChange } from './unseen.js';
import { curveWarnings } from './curveWarnings.js';
import { hatchWarnings } from './hatchWarnings.js';
import { namedWarnings, warningKeys } from './acceptWarnings.js';
import { callerLabel, decide } from '../core/policy.js';
import { designspacePreview } from './designspacePreview.js';
import { editDiff, diffText } from './diffFormat.js';
import { requestShare, HELD_FOR_REQUEST } from './turnSteps.js';

/** What an edit held for its request's total asks for, so the designer is not shown a card for every glyph after it. */
const ONE_EDIT = 'Put what is left of this request in one edit, so the designer reviews it once.';

/**
 * The steps that put a letter's anchors back after it is drawn again. The strokes are drawn at the origin and
 * setSidebearings then moves everything, the anchors too, which were on the letter as it stood. Each goes where it
 * was, moved only as far as the letter's left edge moved. Where the edge lands is read from the drawing, rounded as a
 * commit rounds it: on a coarse grid that is not where the sidebearing asked.
 * @param {any} font @param {any} g the glyph before @param {any[]} drawn the steps that draw it
 */
function anchorsBack(font, g, drawn) {
  const held = font.masters.filter((/** @type {any} */ m) => g.layers[m.id]?.anchors?.length);
  if (!held.length) return [];
  const now = runStepsOnFont(registry, font, held[0].id, drawn, { defaultGlyph: g.name }).font.glyphs[g.name];
  const { rounding } = settingsOf(font).font;
  return held.flatMap((/** @type {any} */ m) => {
    const layer = g.layers[m.id], was = layerBounds(layer, font);
    const is = layerBounds(rounding.enabled ? roundLayer(now.layers[m.id], rounding.grid) : now.layers[m.id]);
    const moved = was && is ? is.xMin - was.xMin : 0; // an empty letter has no edge to follow
    return layer.anchors.map((/** @type {any} */ a) => ({ op: 'setAnchor', glyph: g.name, master: m.id, allMasters: false, args: { id: a.id, x: a.x + moved } }));
  });
}

/**
 * The steps that draw a glyph from a skeleton in every master, as draw and system redraw make them:
 * createGlyph when it is missing, else clearGlyph's steps, then the
 * compiled strokes and sidebearings, the anchors put back, then setSkeleton, which keeps the skeleton with the glyph in the
 * same edit, so undo takes both back and a change to the system spec can draw it again.
 * The font is measured without the glyph, so a redrawn H does not measure its old self.
 * @param {any} font
 * @param {string} name
 * @param {any} sk
 * @param {{ codePoint?: number | null, held?: Record<string, Record<string, number>> }} [options]
 *   codePoint: the new glyph's, if
 *   any; held: by master id, the values the glyph was drawn with, which a redraw keeps unless the spec sets them
 * @returns {{ steps: any[], compiled: ReturnType<typeof compileSkeleton> }}
 */
export function drawSteps(font, name, sk, { codePoint = null, held } = {}) {
  const steps = [];
  const g = glyphNamed(font, name);
  if (!g) {
    steps.push({ op: 'createGlyph', args: { glyph: name, ...(codePoint != null ? { unicodes: [codePoint] } : {}) } });
  } else steps.push(...clearGlyph(g));
  const { [name]: _self, ...others } = font.glyphs;
  const compiled = compileSkeleton({ ...font, glyphs: others }, sk, { glyph: name, held });
  steps.push(...compiled.steps);
  if (g) steps.push(...anchorsBack(font, g, steps));
  steps.push({ op: 'setSkeleton', args: { glyph: name, skeleton: withoutNulls(sk), values: compiled.used, system: compiled.system, drawn: true } });
  return { steps, compiled };
}

/** Namespaces whose ops put stored values back or copy them: committed exactly, never rounded. */
const EXACT_NAMESPACES = ['master', 'designspace', 'font'];

/**
 * The parts of a proposal that are accepted or rejected together: [{ id, keys, labels, whole, reason }].
 * Project fields go with the glyph edits made against them, so a proposal that has any is accepted whole.
 */
function atomicGroups(p) {
  if (!p.fields.length && !p.masters) return [];
  const masterSet = p.fields.some((f) => /^masters\/[^/]+$/.test(f.key) || f.key === 'designspace' || f.key === 'defaultMaster');
  const reason = masterSet ? 'a part of it would leave glyphs without a layer in a master'
    : p.fields.length ? 'the glyph edits were made against these values, and the change is undone as one step' : 'the kerning edit is one step';
  // Glyphs by id, so the group still names them after a rename.
  return [{ id: 'project', fields: p.fields.map((f) => f.key), glyphIds: Object.values(p.before).map((g) => g?.id).filter(Boolean), whole: !!p.fields.length || masterSet, reason }];
}

/**
 * What a union of named paths will do, for its preview (#76): per glyph, the paths it joins and,
 * per master, the path count before and after, whether that master's paths change, and whether the
 * layer's paths (all of them, not only the inputs) still overlap afterwards. Masters are named. Empty when no step is a union of named paths.
 */
function unionPreview(steps, before, after, defaultGlyph, nameOf = (mid) => mid, allMasters) {
  const out = [];
  for (const st of steps) {
    if (st.op !== 'removeOverlap' || !st.args?.paths) continue;
    const name = st.glyph ?? defaultGlyph;
    const was = before[name], now = after[name];
    if (!was || !now) continue;
    const masters = {};
    for (const [mid, layer] of Object.entries(now.layers)) {
      const old = was.layers[mid];
      const closed = layer.paths.filter((q) => q.closed);
      const changed = !old || old.paths.length !== layer.paths.length || JSON.stringify(old.paths) !== JSON.stringify(layer.paths);
      masters[nameOf(mid)] = { paths: [old?.paths.length ?? 0, layer.paths.length], changed, overlapsLeft: closed.length > 1 && pathOps.union(closed).changed };
    }
    out.push({ glyph: name, inputs: st.args.paths, scope: (st.allMasters ?? allMasters) === false ? 'this' : 'all', masters });
  }
  return out;
}

/** shared: the session's state and helpers, built by createSession in session.js. */
export function editTools(shared) {
  const { s, whileCurrent, emit, finish, parseQueued, masterName, normalizeSteps, diffGlyphs, kerningPreview, notingMasters, stepMasters, metaDiff, summarizeWarnings, inferredEndings, fieldRecord } = shared;

  /**
   * The glyph a corner component draws from, by name or id: one open path in every master,
   * the same structure in each. Throws a teaching error otherwise.
   */
  function profileGlyph(ref) {
    const g = glyphNamed(s.font, ref) ?? Object.values(s.font.glyphs).find((x) => x.id === ref);
    if (!g) throw new Error(`apply cornerComponent: no glyph ${ref}. Draw the profile as one open path in its own glyph (Glyphs names them _corner.something), with the corner at its origin.`);
    let shape = null;
    for (const m of s.font.masters) {
      const layer = g.layers[m.id];
      if (!layer) throw new Error(`apply cornerComponent: ${g.name} has no layer in ${m.name}`);
      if (layer.paths.length !== 1 || layer.paths[0].closed) throw new Error(`apply cornerComponent: ${g.name} needs exactly one open path in ${m.name}; it has ${layer.paths.length} path${layer.paths.length === 1 ? '' : 's'}${layer.paths.some((p) => p.closed) ? ', closed' : ''}`);
      const kinds = layer.paths[0].points.map((p) => p.kind).join();
      if (shape != null && kinds !== shape) throw new Error(`apply cornerComponent: ${g.name}'s path is not compatible between masters (${m.name} differs); the corners would not interpolate`);
      shape = kinds;
    }
    return { id: g.id ?? g.name, name: g.name };
  }

  /** A head component's glyph, checked in every master: closed paths and the anchors origin and direction. */
  function headGlyph(ref) {
    const g = glyphNamed(s.font, ref) ?? Object.values(s.font.glyphs).find((x) => x.id === ref);
    if (!g) throw new Error(`apply headComponent: no glyph ${ref}. Draw the head as closed paths in its own glyph (Glyphs names them _head.something), with the anchors origin (where it docks) and direction (the way back along the path).`);
    let shape = null;
    for (const m of s.font.masters) {
      const layer = g.layers[m.id];
      if (!layer) throw new Error(`apply headComponent: ${g.name} has no layer in ${m.name}`);
      const names = (layer.anchors ?? []).map((a) => a.name);
      if (!names.includes('origin') || !names.includes('direction')) throw new Error(`apply headComponent: ${g.name} needs the anchors origin and direction in ${m.name}; it has ${names.join(', ') || 'none'}`);
      if (!layer.paths.some((p) => p.closed)) throw new Error(`apply headComponent: ${g.name} has no closed path in ${m.name}`);
      const kinds = layer.paths.filter((p) => p.closed).map((p) => p.points.map((q) => q.kind).join()).join('|');
      if (shape != null && kinds !== shape) throw new Error(`apply headComponent: ${g.name}'s paths are not compatible between masters (${m.name} differs); the heads would not interpolate`);
      shape = kinds;
    }
    return { id: g.id ?? g.name, name: g.name };
  }

  /**
   * Shapes for a shape treatment (fillLines): '*' or nothing for the whole glyph in view, a path
   * id (p2, shape:p2) in it, glyph names, or addresses whose first part is the glyph and whose
   * last part, when it is a shape, names it (o/*, o/p2, o/Light/p2: a treatment goes in every
   * master, so the master is read past), or a result set ($s1), whose glyphs are taken whole.
   * Several are separated by spaces or commas.
   * @param {any} target
   */
  function collectShapes(target) {
    const byGlyph = new Map();
    const skipped = [];
    /** @param {string} gname @param {string} shape */
    const add = (gname, shape) => {
      if (!glyphNamed(s.font, gname)) { skipped.push({ glyph: gname, target: shape, reason: `there is no glyph ${gname}` }); return; }
      if (!byGlyph.has(gname)) byGlyph.set(gname, new Map());
      byGlyph.get(gname).set(shape, { shape });
    };
    const bare = (/** @type {string} */ x) => (x.startsWith('shape:') ? x.slice(6) : x);
    const isShape = (/** @type {string} */ x) => x === '*' || x.startsWith('shape:') || /^p\d+$/.test(x);
    const tokens = target === undefined ? ['*'] : Array.isArray(target) ? target.map(String) : String(target).split(/[\s,]+/).filter(Boolean);
    let selector = null;
    for (const tok of tokens) {
      if (tok.startsWith('$')) {
        const set = s.sets.get(tok);
        if (!set) throw new Error(`No result set ${tok}. Sets: ${[...s.sets.keys()].join(', ') || 'none yet'}`);
        for (const a of set.ids.map(parseAddress)) add(a.glyph ?? s.glyph, '*');
        selector = set.selector ?? null;
      } else if (tok.includes('/')) {
        const parts = tok.split('/');
        const last = parts[parts.length - 1];
        add(parts[0], isShape(last) ? bare(last) : '*');
      } else if (tok === '*' || tok.startsWith('shape:') || (/^p\d+$/.test(tok) && !glyphNamed(s.font, tok))) add(s.glyph, bare(tok));
      else add(tok, '*');
    }
    return { byGlyph, skipped, selector };
  }

  /**
   * Targets for an ending treatment (serif). Endings the designer has tagged are used as they
   * are; a glyph with no tags gets the endings inferred from its outline, and tags lists the
   * glyphs whose tags must be confirmed with the edit. target: a selector (default: the
   * endings of the glyph in view), a $set, or ids in the glyph in view (segments, or nodes of
   * an ending).
   */
  function collectEndings(target) {
    const byGlyph = new Map();
    const tags = new Map();
    const skipped = [];
    const anatomyFor = (name) => {
      const g = glyphNamed(s.font, name);
      if (g.anatomy?.endings) return g.anatomy;
      if (!tags.has(name)) tags.set(name, inferredEndings(g));
      return { ...(g.anatomy ?? {}), endings: tags.get(name) };
    };
    const add = (gname, seg) => {
      if (!byGlyph.has(gname)) byGlyph.set(gname, new Map());
      byGlyph.get(gname).set(seg, { ending: seg });
    };
    const byId = (gname, id) => {
      const list = anatomyFor(gname).endings;
      const e = list.find((x) => x.segment === id || x.nodes?.includes(id));
      if (e) add(gname, e.segment);
      else skipped.push({ glyph: gname, target: id, reason: `${id} is not a stroke ending of ${gname}${s.font.glyphs[gname].anatomy?.endings ? ' (the confirmed tags are ' + (list.map((x) => x.segment).join(', ') || 'none') + ')' : ''}` });
    };
    if (target === undefined) target = '@current / all >> ending';
    if (typeof target === 'string' && target.startsWith('$')) {
      const set = s.sets.get(target);
      if (!set) throw new Error(`No result set ${target}. Sets: ${[...s.sets.keys()].join(', ') || 'none yet'}`);
      for (const a of set.ids.map(parseAddress)) byId(a.glyph ?? s.glyph, a.id ?? a.path);
      return { byGlyph, tags, skipped, selector: set.selector ?? null };
    }
    if (Array.isArray(target)) {
      for (const a of target.map(parseAddress)) byId(a.glyph ?? s.glyph, a.id);
      return { byGlyph, tags, skipped, selector: null };
    }
    const sel = parseQueued(target, 'apply');
    if (!sel.preds.some((p) => p.tag && vocab.isA(p.tag, 'ending'))) {
      throw new Error(`apply serif: serifs go on stroke endings. Use a selector that ends in ">> ending", such as 'n,i / all >> ending', or segment ids. Got: ${target}`);
    }
    const ctx = { glyph: s.glyph, master: s.master };
    const names = scopeGlyphs(s.font, sel.glyphs, ctx);
    // Run the selector on the font as it would be with inferred tags on untagged glyphs.
    const hypo = { ...s.font, glyphs: { ...s.font.glyphs } };
    for (const name of names) hypo.glyphs[name] = { ...s.font.glyphs[name], anatomy: anatomyFor(name) };
    const result = findSync(hypo, sel, ctx);
    for (const a of result.ids.map(parseAddress)) byId(a.glyph, a.id);
    return { byGlyph, tags, skipped, selector: String(target) };
  }

  /** @param {any} target @param {string} [fallback] the treatment's own default target */
  async function collectTargets(target, fallback = '@current / all >> corner[concave][sharp]') {
    const byGlyph = new Map();
    const add = (g, tg) => {
      if (!byGlyph.has(g)) byGlyph.set(g, new Map());
      byGlyph.get(g).set(targetId(tg), tg);
    };
    if (target === undefined) target = fallback;
    if (typeof target === 'string' && target.startsWith('$')) {
      const set = s.sets.get(target);
      if (!set) throw new Error(`No result set ${target}. Sets: ${[...s.sets.keys()].join(', ') || 'none yet'}`);
      refuseComponents(set.parsed, 'apply');
      for (const a of set.ids.map(parseAddress)) {
        const g = a.glyph ?? s.glyph;
        const layer = layerInView(s.font.glyphs[g], (a.master ? resolveTarget(s.font, a.master) : null) ?? s.master);
        const id = a.id ?? a.path;
        add(g, id.startsWith('nx') && layer && !findPoint(layer, id) ? { junction: id } : { node: id });
      }
      return { byGlyph, selector: set.selector ?? null };
    }
    if (Array.isArray(target)) {
      // A full address (F/Light/p1/n2) names its glyph; a bare id means the glyph in view.
      for (const a of target.map(parseAddress)) add(a.glyph ?? s.glyph, (a.id ?? a.path).startsWith('nx') ? { junction: a.id ?? a.path } : { node: a.id ?? a.path });
      return { byGlyph, selector: null };
    }
    // A selector: run it on the ink outline of every layer in scope, in the worker pool when
    // there is one (the same task inline when not), and only on the glyphs it names.
    const sel = parseQueued(target, 'apply');
    const ctx = { glyph: s.glyph, master: s.master };
    const { results } = await whileCurrent(() => inkTargetsInPool(s.pool, s.font, sel, ctx), 'apply');
    for (const r of results) for (const tg of r.targets) add(r.glyph, tg);
    // Drawn corners the overlap of paths covers match the selector in find, but are not on the
    // ink outline: say so, once per glyph and id, so find's count and apply's add up (GitHub #191).
    const skipped = [];
    const seen = new Set();
    for (const r of results) for (const id of r.hidden ?? []) {
      if (seen.has(`${r.glyph}/${id}`) || byGlyph.get(r.glyph)?.has(id)) continue;
      seen.add(`${r.glyph}/${id}`);
      skipped.push({ glyph: r.glyph, target: id, reason: `${masterName(r.master)}: inside where paths overlap, so not a corner of the ink; cut the junction where the paths cross instead (cuts lists it)` });
    }
    return { byGlyph, selector: String(target), skipped, ranIn: s.pool ? 'workers' : 'main thread' };
  }

  return {
    /**
     * A list of L0 steps on ids. Applies directly as one undo step when the caller policy lets this
     * caller (src/core/policy.js: the agent proposes past reviewThreshold glyphs or an op in
     * alwaysPropose; the person never does); otherwise, or with propose: true, it returns a
     * proposal and nothing changes until commit. A verdict of refuse throws.
     * @param {{ op: string, args?: Record<string, any>, glyph?: string, master?: string, allMasters?: boolean, scope?: 'this' | 'all' }[]} steps
     * With plan: true it runs the steps, returns the diff (diffFormat.js) and drops the result: no
     * $p number, no history, no checkpoint, nothing changed; propose then only says the real run would propose.
     * impliedOps: ops the steps amount to without naming them (a bake at a junction removes overlap), judged by the caller policy as if they ran.
     * toolSteps: a tool made the steps (draw, system, a reopened proposal), so they may hold the operations that a
     * caller other than the designer is not offered by name (agent: 'line' in the registry). line: the steps come from a
     * command line, where the chat's agent may give them too.
     * refuseHeld: an edit that would open a proposal opens none and takes no $p number; it returns { refused: the reason, forRequest }.
     * on: for a saved proposal opened again, the font it was made on, which the steps run on (their masters are ids already), and whether it named no master.
     * @param {{ why?: string, toolSteps?: boolean, glyph?: string, master?: string, allMasters?: boolean, propose?: boolean, proposeReason?: string, impliedOps?: string[], plan?: boolean, skipped?: any[], line?: boolean, refuseHeld?: boolean, on?: { font: any, viewDefault?: boolean }, caller?: import('../core/policy.js').CallerKind, turn?: number | null, hold?: boolean, replay?: boolean }} [opts]
     */
    edit(steps, { why = '', glyph, master, allMasters, propose = false, proposeReason, impliedOps = [], plan = false, skipped, toolSteps = false, line = false, refuseHeld = false, on, caller: given, turn: givenTurn = null, hold: givenHold = false, replay: givenReplay = false } = {}) {
      // Who asks: the caller a tool passes (one that waits on workers takes it before it waits), else the
      // caller whose call is running now (asCaller), else the person. turn, the chat request answered, goes with it, and hold, a replayed act that was held for that request's total.
      const { caller, turn, hold, replay } = given ? { caller: given, turn: givenTurn, hold: givenHold, replay: givenReplay } : shared.whoNow();
      if (on && !propose) throw new Error('edit: on is for a proposal opened again');
      const font = on?.font ?? s.font;
      if (!Array.isArray(steps)) steps = [steps];
      for (const st of steps) checkStep(st); // one envelope (A2), before anything reads a step
      for (const st of steps) registry.get(st.op); // an unknown operation fails before anything runs
      // It moves every point of a letter to where a redraw worked out, and only system redraw knows that the ids still name those places.
      if (!toolSteps && steps.some((st) => st.op === 'setDrawnOutline')) throw new Error('setDrawnOutline: only system redraw runs it. Run system redraw H to draw a letter again from its skeleton, or moveNodes to move points.');
      const kept = !toolSteps && asksDesigner(caller) && !(line && landsChanges(caller)) ? steps.find((st) => registry.get(st.op).agent === 'line') : null;
      if (kept) throw new Error(`edit: ${callerLabel(caller)} may not run ${kept.op} as a step of its own. ${landsChanges(caller) ? `Give it to command as a line, such as edit ${kept.op} … -- why.` : kept.op === 'setSystem' ? "It is the designer's step: name the line, and ask the designer to run it." : 'draw keeps the skeleton of the letter it draws.'} describe() lists the operations edit takes.`);
      // Only draw knows that an outline came from a skeleton; a step that says so would let a redraw take a hand drawing away.
      if (!toolSteps && steps.some((st) => st.op === 'setSkeleton' && (st.args?.drawn || st.args?.system))) throw new Error('setSkeleton: drawn is for draw and system redraw to say, and so is system; leave them out, and name the glyph to draw it from the skeleton, as in system redraw H.');
      // An image is placed by its hash: one the chat was never sent, or the project does not hold, would draw nothing.
      for (const st of steps) {
        const ref = st.op === 'addImage' ? st.args?.image : null;
        if (ref && s.images && !s.images.get(String(ref).toLowerCase())) throw new Error(`addImage: no image ${ref} in this chat or this project. Send it in the chat first; the chat names each image it was sent as sha256:….`);
      }
      // An old op name still works for one release; the step's result says what it is called now.
      const renames = [];
      steps = steps.map((st) => { const r = registry.renamed(st); if (!r) return st; renames.push({ ...r.warning, glyph: null }); return r.step; });
      const normalized = normalizeSteps(steps, allMasters);
      const defaultGlyph = glyph ?? s.glyph;
      if (!glyphNamed(font, defaultGlyph) && !normalized.some((st) => registry.get(st.op).scope === 'font')) throw noGlyph(font, defaultGlyph);
      const m = master ? resolveTarget(font, master) ?? master : s.master;
      const viewDefault = on?.viewDefault ?? !master; // no master named: the layer in view, or the master for glyphs without it
      const noting = notingMasters(normalized);
      // A counter does not fall below an open proposal's start (#1034); a proposal opened again runs on the font it was made on, with the counters it had.
      /** @type {Record<string, Record<string, number>>} */
      const starts = {};
      const r = runStepsOnFont(noting.registry, font, m, normalized, { allMasters, defaultGlyph, viewDefault, ...(on ? {} : seqFloorOf(s, shared.script, replay, { into: starts, quiet: plan })) });
      const { before, after } = diffGlyphs(font, r.font);
      // Compatibility is judged on the result, not between steps: a glyph drawn one master at a time is incompatible halfway.
      const warnings = [...renames, ...r.warnings.filter((w) => w.code !== 'incompatible').map((w) => ({ ...w, glyph: w.glyph ?? null }))];
      for (const [name, g] of Object.entries(after)) if (g) warnings.push(...checkGlyph(g).filter((w) => w.code === 'incompatible').map((w) => ({ ...w, glyph: name })));
      warnings.push(...hatchWarnings(r, normalized, after, defaultGlyph));
      warnings.push(...curveWarnings(r.font, normalized, before, after, defaultGlyph, finish));
      // A plan takes no $p number, so the handles a later line makes keep their numbers on replay.
      const id = plan ? '$plan' : shared.nextId('$p');
      const hasFontOps = normalized.some((st) => registry.get(st.op).scope === 'font');
      const proposal = {
        id, why: why || describeSteps(steps), steps: normalized, master: m, viewDefault, allMasters, defaultGlyph,
        hasFontOps,
        // A restore puts back stored coordinates as they were, and a duplicated master copies them: rounding would change them.
        exact: normalized.every((st) => st.op === 'restoreGlyphs' || EXACT_NAMESPACES.includes(registry.get(st.op).namespace)),
        meta: metaDiff(font, r.font),
        // The exact project leaves the edit writes, and a hash of each as it was (issue #60).
        ...fieldRecord(font, r.font), masterIds: font.masters.map((/** @type {any} */ m) => m.id), styleResults: r.results.filter((/** @type {any} */ x) => x.op === 'setDerivedStyle'),
        before, after, order: Object.keys(r.font.glyphs), created: r.created, renamed: r.renamed, naming: namingOf(r),
        ranOn: r.ranOn,
        // The counters its run started from where a lift raised them, by glyph id and layer (seqFloor.js).
        ...(Object.keys(starts).length ? { starts } : {}),
        warnings: Object.keys(after).length > 1 ? namedWarnings(summarizeWarnings, warnings, hasFontOps) : summarizeWarnings(warnings), warned: warningKeys(font, after, warnings), fontRev: font.rev,
        // Every glyph as it was, for one the edit does not show (takenBack.js). In memory alone, and shared with the font.
        glyphsThen: font.glyphs,
        // Which renaming of point ids each glyph's layers were at (#65): ids the steps name mean other points after one.
        idEpochs: idEpochsOf(font, Object.keys(after)),
        // The glyphs its arguments name, by id, so commit follows a rename made meanwhile (I2).
        argGlyphIds: argGlyphIdsOf(font, normalized),
        // Kerning groups and pairs live on the masters: the edit carries the masters before and after.
        masters: r.font.masters !== font.masters ? { before: font.masters, after: r.font.masters } : null,
        kerning: kerningPreview(font.masters, r.font.masters, noting.added),
      };
      proposal.groups = atomicGroups(proposal);
      const agent = settingsOf(font).agent;
      const masters = normalized.map((st) => stepMasters(st, m, allMasters));
      // A structural edit in one master of several is an exception: the person sees its compatibility first.
      const local = font.masters.length > 1 && normalized.find((st) => (st.scope === 'this' && registry.get(st.op).masters === 'all') || st.op === 'renamePoints' || st.op === 'setLayerFrom');
      if (local) propose = true;
      const glyphCount = Object.keys(after).length;
      // A kerning edit counts the glyph pairs it changes against the same threshold.
      const pairCount = proposal.kerning?.pairs ?? 0;
      // Who may make this edit directly is the caller policy's to say (decide judges the whole edit: its
      // glyph and pair counts and its ops by their current names). The reasons below are about the edit
      // itself and hold for every caller.
      // An edit that answers a chat request is judged with what the request changed already (turnSteps.js).
      const request = requestShare(s, turn, { glyphs: Object.fromEntries(Object.keys(after).map((n) => [n, { before: before[n], after: after[n] }])), masters: pairCount ? proposal.masters : null });
      const policy = decide(caller, { glyphs: glyphCount, pairs: pairCount, ops: [...normalized.map((st) => st.op), ...impliedOps], request }, agent);
      // Refused, it leaves its number for the next: a replay in the shell does not run a line that failed. A plan took none.
      if (policy.verdict === 'refuse') { if (!plan) shared.dropId('$p'); throw new Error(`edit: ${policy.reason}`); }
      const held = policy.verdict === 'propose' ? policy.reason : hold ? HELD_FOR_REQUEST : null;
      // An op that asks for review (a calt pairing whose names do not match) becomes a proposal.
      const review = r.warnings.find((w) => w.code === 'needsReview');
      if (review && !propose) { propose = true; proposeReason ??= `review: ${review.message}`; }
      // Anatomy tags are the designer's to confirm, once per glyph: never applied directly.
      const tags = normalized.find((st) => registry.get(st.op).namespace === 'anatomy');
      if (tags) { propose = true; proposal.personOnly = 'anatomy'; }
      // Baking a corner or head component cuts it loose from its source: the designer reviews the geometry first.
      const bakesProfile = normalized.some((st) => st.op === 'bakeTreatments' && Object.values(glyphNamed(font, st.glyph ?? defaultGlyph)?.layers ?? {})
        .some((l) => (l.treatments ?? []).some((t) => SOURCED.has(t.type) && (!st.args?.ids || st.args.ids.includes(t.id)))));
      if (bakesProfile) { propose = true; proposeReason ??= 'baking a corner or head component detaches it from its profile or head glyph, so its geometry is reviewed first'; }
      const warningText = proposal.warnings.map((w) => `${w.code}: ${w.message}`);
      const extra = {};
      if (r.created.length) extra.created = r.created;
      if (Object.keys(r.renamed).length) extra.renamed = r.renamed;
      if (r.results?.length) extra.results = r.results.filter((x) => EXACT_NAMESPACES.includes(registry.get(x.op).namespace));
      if (!extra.results?.length) delete extra.results;
      // Masters copied with nothing in them changed are no change, as an accept has it.
      if (proposal.meta && proposal.masters && JSON.stringify(proposal.masters.before) !== JSON.stringify(proposal.masters.after)) extra.changes = ['masters', ...proposal.meta.keys];
      else if (proposal.meta) extra.changes = proposal.meta.keys;
      if (proposal.fields.length) extra.fields = labelledFields(r.font, proposal.fields);
      if (proposal.kerning) extra.kerning = kerningSummary(proposal.kerning);
      const union = unionPreview(normalized, before, after, defaultGlyph, (mid) => font.masters.find((x) => x.id === mid)?.name ?? mid, allMasters);
      if (union.length) extra.union = union;
      // An edit to the axes, master places or default shows what moves, with proofs (#88).
      const ds = proposal.masters || proposal.meta ? designspacePreview(font, r.font, defaultGlyph) : null;
      if (ds) {
        extra.designspace = ds;
        proposal.designspace = ds;
        proposal.warnings.push(...ds.warnings.map((message) => ({ code: 'sizeOrder', message, ids: [] })));
        // Names that disagree with measured heights are the person's to review: never applied directly.
        warningText.push(...ds.warnings.map((w) => `sizeOrder: ${w}`));
        if (ds.held.length) { propose = true; proposeReason ??= `review: ${ds.held[0]}`; }
        // What the preview could not measure, because masters or layers sat at one place or a value was not a number (#922, #930): no failure, so an edit that lands says so.
        const landed = !propose && !held && !plan ? '; the edit was applied' : '';
        const unproofed = ds.notProofed ?? [];
        proposal.warnings.push(...unproofed.map((message) => ({ code: 'notProofed', message, ids: [] })));
        warningText.push(...unproofed.map((w) => `notProofed: ${w}${landed}`));
      }
      const reason = tags ? 'anatomy tags are confirmed by the designer, once per glyph'
        : held && policy.column === 'listed' ? held
          : local ? (local.op === 'renamePoints' ? 'renamePoints changes which point each id names in one master; check the pairs before accepting' : local.op === 'setLayerFrom' ? `setLayerFrom replaces ${local.args?.to ?? 'one master'}'s drawing with ${local.args?.from ?? 'another master'}'s; check the sidebearings and compatibility before accepting` : `${local.op} changes the structure of one master only; check compatibility before accepting`)
            : proposeReason ?? (propose ? 'asked to propose' : held);
      if (plan) {
        const diff = editDiff({ before, after, masterName, renamed: r.renamed, kerning: proposal.kerning, fields: extra.fields, meta: extra.changes, warnings: warningText, skipped });
        const direct = !propose && !held;
        const head = `Plan (nothing changed): ${proposal.why}. ${direct ? 'Run without --plan, it applies as one undo step.' : `Run without --plan, it becomes a proposal: ${reason}.`}`;
        return { planned: true, why: proposal.why, ...(direct ? { wouldApply: true } : { wouldPropose: reason }), diff, text: `${head}\n${diffText(diff)}`, ...extra, masters, steps: steps.length, warnings: warningText };
      }
      if (refuseHeld && (propose || held)) {
        shared.dropId('$p');
        return { refused: reason, forRequest: !!policy.forRequest };
      }
      if (!propose && !held) {
        s.proposals.set(id, proposal);
        s.log.push({ tool: 'edit', proposal: id, steps, why: proposal.why, direct: true, by: caller });
        let c;
        try { c = shared.tools.commit(id, { caller, turn, replay }); } catch (err) {
          // Stopped before it landed: it leaves no proposal, log entry or number behind.
          if (err instanceof UnseenChange) { s.proposals.delete(id); s.log.pop(); shared.dropId('$p'); }
          throw err;
        }
        if (!c.undoLabel) warningText.push('noChange: the edit left the font as it was, so no undo step was added');
        return { applied: true, why: proposal.why, glyphs: c.accepted, ...extra, masters, stale: c.stale, steps: steps.length, undoLabel: c.undoLabel, glyphInView: s.glyph, warnings: warningText };
      }
      // What it was made on, for its saved record (src/core/proposedOn.js).
      /** @type {any} */ (proposal).madeOn = font;
      // The answer that made it, so the glyphs the person accepts are marked as that answer's (turnSteps.js).
      if (turn != null) proposal.proposedIn = turn;
      // Who made it: a caller that may not accept may still reject its own (commitTools).
      /** @type {any} */ (proposal).by = caller;
      // The script marks an act held for its request's total, so a replay holds it again (cli.js, modelTools.js).
      if (hold || policy.forRequest) /** @type {any} */ (proposal).heldFor = 'request';
      s.proposals.set(id, proposal);
      s.log.push({ tool: 'edit', proposal: id, steps, why: proposal.why, by: caller });
      emit('proposal');
      return {
        proposal: id, reason, why: proposal.why, glyphs: Object.keys(after), ...extra, masters, steps: steps.length, warnings: warningText,
        // A tool that draws one glyph at a time says its own next step.
        ...(policy.forRequest && !toolSteps && !given ? { next: ONE_EDIT } : {}),
        ...(tags ? { accept: `Only the designer can confirm it: the Confirm button, or accept ${id}. Ask them to check the tagged endings.` } : {}),
      };
    },
    /**
     * Apply an L2 treatment. target: a $set handle, a selector (run on the ink
     * outline, so junctions of overlapping strokes count) or ids in the current
     * glyph; default the treatment's defaultTarget, else 'sharp inside corners in this glyph'. params override the
     * font's defaults. mode 'live' (default) attaches the treatment; 'bake' also
     * turns it into nodes. Targets that fail in any master are skipped with a reason.
     * Goes through edit, so the caller policy decides: the agent's applies directly
     * with undo up to the review threshold and becomes a proposal above it.
     * @param {string} treatment
     * @param {any} target
     * @param {Record<string, any>} [params]
     * @param {{ masters?: string | string[], mode?: string, why?: string, propose?: boolean, plan?: boolean }} [opts]
     */
    async apply(treatment, target, params = {}, { masters = 'all', mode = 'live', why, propose = false, plan = false } = {}) {
      // Taken before the first wait: by the time the edit runs, another caller's line may be running.
      const { caller, turn, hold, replay } = shared.whoNow();
      const type = vocab.resolve(treatment) ?? treatment;
      const T = Object.hasOwn(treatments, type) ? treatments[type] : undefined;
      if (!T) {
        const c = vocab.get(type);
        if (!c && !plan) s.words.add(treatment, { source: 'apply' }); // a plan keeps nothing, the queue included
        throw new Error(`apply: ${c ? `${c.prefLabel} (${type})` : treatment} is not built yet. Treatments: ${Object.keys(treatments).join(', ')}. Use find and edit with L0 steps meanwhile.`);
      }
      if (masters !== 'all') throw new Error(`apply: ${type} adds nodes, so it runs in every master to keep them compatible. Leave masters as 'all'.`);
      if (!['live', 'bake'].includes(mode)) throw new Error(`apply: mode is 'live' (default: attached and re-applied on every edit) or 'bake' (ordinary nodes), not ${mode}`);
      const problems = validate(T.params, params, 'params');
      if (problems.length) throw new Error(`apply ${type}: ${problems.join('; ')}\nExample: ${EXAMPLES[type]}`);
      // A corner component names its profile glyph; it is stored by glyph id, so a rename keeps the link.
      const profile = type === 'cornerComponent' ? profileGlyph(params.source) : type === 'headComponent' ? headGlyph(params.source) : null;
      if (profile) params = { ...params, source: profile.id };
      // A line-fill keeps the pattern it was drawn with, so a later change of the default never redraws it.
      const stored = type === 'fillLines' && !('pattern' in params) ? { ...params, pattern: treatmentDefaults(s.font, type).pattern } : params;
      if (profile && target === undefined) throw new Error(type === 'headComponent' ? `apply headComponent: name the open path ends, such as apply headComponent arrow/Regular/p1/n2 --source ${profile.name}` : `apply cornerComponent: name the corners, such as apply cornerComponent 'L / all >> corner[convex]' --source ${profile.name}`);

      const ending = T.targetKind === 'ending';
      const shaped = T.targetKind === 'shape';
      const collected = shaped ? collectShapes(target) : ending ? collectEndings(target) : await collectTargets(target, T.defaultTarget);
      const { byGlyph, selector } = collected;
      const skipped = [...(collected.skipped ?? [])];
      const steps = [];
      let count = 0, inkedAny = false;
      const masterIds = s.font.masters.map((m) => m.id);
      // The treatments to try on each glyph, read from the font as it is when the dry run starts,
      // so a rerun after an edit (whileCurrent) sees the ids that edit used. A target that already
      // carries this treatment keeps its id; its params are replaced.
      const freshFor = () => {
        const out = {};
        for (const [gname, wanted] of byGlyph) {
          const g = glyphNamed(s.font, gname);
          if (!g) continue;
          const existing = masterIds.flatMap((mid) => g.layers[mid]?.treatments ?? []);
          const taken = new Set(existing.map((t) => t.id));
          let n = 0;
          const nextId = () => { do n++; while (taken.has(`t${n}`)); taken.add(`t${n}`); return `t${n}`; };
          const reuse = (tg) => existing.find((t) => t.type === type && targetId(t.target) === targetId(tg))?.id;
          out[gname] = [...wanted.values()].map((tg) => ({ id: reuse(tg) ?? nextId(), type, target: tg, params: { ...stored } }));
        }
        return out;
      };
      // Dry-run in every master, in the worker pool (W1); targets that fail anywhere are dropped
      // and the rest run again, so neighbours are judged without them. A corner component, new or
      // already on the glyph, reads its profile glyph, which a worker does not hold: those run inline.
      let freshByGlyph = {}, inline = false;
      const dry = await whileCurrent(() => {
        freshByGlyph = freshFor();
        inline = SOURCED.has(type) || Object.keys(freshByGlyph).some((g) => Object.values(s.font.glyphs[g].layers).some((l) => l.treatments?.some((t) => SOURCED.has(t.type))));
        return dryRunInPool(s.pool, s.font, freshByGlyph, { inline });
      }, 'apply');
      const failsOf = new Map(dry.results.map((r) => [r.glyph, r.fails]));
      const dryRanIn = s.pool && !inline ? 'workers' : 'main thread';
      for (const gname of byGlyph.keys()) {
        // A glyph deleted while the targets were found has no dry run and gets no steps.
        if (!freshByGlyph[gname] || !failsOf.has(gname)) continue;
        const fails = failsOf.get(gname);
        // A reason that opens with the layer's name (layerName in src/treatments/firstMaster.js) is not given it twice (#727).
        const inLayer = (/** @type {string} */ mid, /** @type {string} */ reason) => (reason.startsWith(`${masterName(mid)} `) ? reason : `${masterName(mid)}: ${reason}`);
        for (const [id, mid, reason] of fails) skipped.push({ glyph: gname, target: targetId(freshByGlyph[gname].find((f) => f.id === id).target), reason: inLayer(mid, reason) });
        const dropped = new Set(fails.map(([id]) => id));
        const fresh = freshByGlyph[gname].filter((f) => !dropped.has(f.id));
        if (!fresh.length) continue;
        count += fresh.length;
        if (fresh.some((f) => f.target.junction)) inkedAny = true;
        // Endings inferred for this glyph become its tags in the same edit, which the designer confirms.
        if (collected.tags?.has(gname)) steps.push({ op: 'tagEndings', args: { glyph: gname, endings: collected.tags.get(gname).map((e) => ({ segment: e.segment })) } });
        for (const f of fresh) steps.push({ op: 'attachTreatment', glyph: gname, args: { id: f.id, type, target: f.target, params: f.params }, allMasters: true });
        if (mode === 'bake') steps.push({ op: 'bakeTreatments', glyph: gname, args: { ids: fresh.map((f) => f.id) }, allMasters: true });
      }

      const defaults = treatmentDefaults(s.font, type);
      const effective = relevantParams(type, { ...defaults, ...params });
      const summary = {
        treatment: type,
        mode,
        selector,
        ...(ending ? (type === 'serif' ? { serifs: count } : { endings: count }) : profile ? { [type === 'headComponent' ? 'ends' : 'corners']: count, source: profile.name } : shaped ? { shapes: count } : type === 'inkTrap' ? { traps: count } : { corners: count }),
        glyphs: [...new Set(steps.map((st) => st.glyph).filter(Boolean))],
        params: profile ? { ...effective, source: profile.name } : effective,
        fromFontDefaults: Object.keys(defaults).filter((k) => !(k in params) && k in effective),
        ...(ending
          ? { tagged: [...(collected.tags?.keys() ?? [])].filter((g) => steps.some((st) => st.glyph === g)) }
          : type !== 'inkTrap' ? {} : { nodesPerTrap: { notch: 2, round: 2, slot: 3 }[effective.shape] ?? 2 }),
        skipped: skipped.slice(0, 20),
        skippedCount: skipped.length,
        // Where the selector's targets were found and where the dry run ran (W1).
        ...(collected.ranIn ? { ranIn: collected.ranIn } : {}),
        dryRunIn: dryRanIn,
      };
      if (!steps.length && plan) {
        // A plan with nothing to place still answers in the plan's shape, with every skipped target and its reason.
        const diff = editDiff({ before: {}, after: {}, masterName, skipped });
        const head = `Plan (nothing changed): ${skipped.length ? 'every target was skipped' : 'no targets matched'}, so nothing would be placed.`;
        return { ...summary, planned: true, wouldApply: false, diff, text: `${head}\n${diffText(diff)}` };
      }
      if (!steps.length) {
        s.log.push({ tool: 'apply', treatment: type, placed: 0, skipped: skipped.length });
        return { ...summary, applied: false, note: skipped.length ? 'every target was skipped; see skipped for the reasons' : 'no targets matched' };
      }
      const corners = `${count} corner${count === 1 ? '' : 's'}`;
      const label = why ?? (type === 'roundCorner' ? `Round ${corners} to radius ${fmtLength(effective.radius)}` : type === 'chamfer' ? `Chamfer ${corners} by ${fmtLength(effective.length)}` : shaped ? `${type === 'inline' ? `Inline ${fmtLength(effective.width)} wide` : effective.pattern === 'hatch' ? `Hatch at ${effective.angle}°, step ${fmtLength(effective.step)},` : `${effective.count} ${effective.pattern} lines`} on ${count} shape${count === 1 ? '' : 's'}` : profile ? (type === 'headComponent' ? `Head component ${profile.name} on ${count} end${count === 1 ? '' : 's'}` : `Corner component ${profile.name} on ${count} corner${count === 1 ? '' : 's'}`) : ending && type !== 'serif'
        ? `${T.label ?? type}${effective.overshoot != null ? `, overshoot ${fmtLength(effective.overshoot)}` : ''} on ${count} ending${count === 1 ? '' : 's'}`
        : ending
        ? `Serifs ${fmtLength(effective.thickness)} thick reaching ${fmtLength(effective.extend)}${effective.bracket ? `, bracket ${fmtLength(effective.bracket)}` : ''} on ${count} ending${count === 1 ? '' : 's'}`
        : `${T.label ?? 'Ink traps'} at ${fmtLength(effective.depth)} deep on ${count} inside corner${count === 1 ? '' : 's'}`);
      const bakeJunctions = mode === 'bake' && inkedAny;
      const r = shared.tools.edit(steps, {
        why: label,
        propose,
        // Baking at a junction removes overlap, so the caller policy judges it as removeOverlap too.
        ...(bakeJunctions ? { impliedOps: ['removeOverlap'] } : {}),
        plan, skipped, caller, turn, hold, replay,
      });
      // Re-applying to a corner that already has a trap replaces its params; say so once.
      const replaced = r.warnings.filter((w) => w.startsWith('treatmentReplaced')).length;
      const folded = { ...summary, ...r, replaced, warnings: r.warnings.filter((w) => !w.startsWith('treatmentReplaced')) };
      if (plan) return folded;
      if (turn != null && s.proposals.get(r.proposal)?.heldFor) folded.next = ONE_EDIT;
      s.log.push({ tool: 'apply', treatment: type, selector: typeof selector === 'string' ? selector : (typeof target === 'string' ? target : undefined), params: effective, placed: count, mode, result: r.proposal ?? 'applied' });
      return folded;
    },
    /**
     * Draw a letter from a skeleton and the font's own measurements, in every master,
     * as one edit (one undo step) that also keeps the skeleton with the glyph (setSkeleton). target: a character ("K") or a glyph name. With no
     * skeleton the built-in one for that letter is used. A glyph that already has an
     * outline is drawn over only with replace: true.
     * @param {any} target
     * @param {{ skeleton?: object, replace?: boolean, why?: string, propose?: boolean, plan?: boolean }} [opts]
     */
    draw(target, { skeleton, replace = false, why, propose = false, plan = false } = {}) {
      if (!target) return { skeletons: Object.keys(SKELETONS), note: 'draw <letter> uses one of these, or pass your own skeleton' };
      const chars = [...String(target)];
      const name = chars.length === 1 ? glyphNameFor(chars[0].codePointAt(0)) : String(target);
      if (typeof skeleton === 'string') {
        try { skeleton = JSON.parse(skeleton); } catch (err) { throw new Error(`draw: the skeleton is not valid JSON: ${err.message}`); }
      }
      // A letter the font has a recipe for is drawn from it (src/core/letterRecipes.js); else the built-in skeleton.
      const recipes = recipesOf(s.font);
      let source = skeleton ? 'given' : Object.hasOwn(recipes, name) ? 'recipe' : 'built-in';
      let sk = skeleton;
      if (!sk && Object.hasOwn(recipes, name)) {
        try { sk = compileRecipe(name, recipes, s.font.settings?.font?.system?.names ?? {}); } catch (err) { throw new Error(`draw: ${/** @type {Error} */ (err).message}`); }
      }
      sk ??= Object.hasOwn(SKELETONS, name) ? SKELETONS[name] : undefined;
      if (!sk) throw new Error(`draw: there is no built-in skeleton for ${name}. Built in: ${Object.keys(SKELETONS).join(' ')}. Pass one as skeleton: { case: "upper", width: 0.7, sides: ["straight", "round"], strokes: [{ points: [["stem/2", 0], ["stem/2", "H"]], width: "stem", cap: "horizontal" }] } (expressions use W, H, stem, roundStem, thin, diag, os, xh, cap, asc).`);
      const g = glyphNamed(s.font, name);
      if (g && !replace && everyLayer(g).some(([, l]) => l.paths.length || l.components?.length)) throw new Error(`draw: ${name} already has an outline. Draw over it with replace: true (CLI: draw ${target} --replace), or edit it instead.`);
      const cp = chars.length === 1 ? chars[0].codePointAt(0) : codePointForName(name);
      const { steps, compiled } = drawSteps(s.font, name, sk, { codePoint: cp });
      const list = (k) => s.font.masters.map((m) => compiled.report[m.name][k]).join('/');
      const label = why ?? `Draw ${name} from ${skeleton ? 'a given skeleton' : source === 'recipe' ? 'its recipe' : 'its skeleton'}: stem ${list('stem')}, diagonal ${list('diagonal')}, thin ${list('thin')}`;
      const r = shared.tools.edit(steps, { toolSteps: true, why: label, glyph: name, propose, plan });
      if (!plan) s.log.push({ tool: 'draw', glyph: name, skeleton: source });
      const taken = treatmentsOf(g);
      return { ...r, glyph: name, skeleton: source, ...(taken.length ? { [r.applied ? 'detached' : 'detaches']: taken } : {}), ...(compiled.parts.length ? { parts: compiled.parts } : {}), measurements: compiled.report, measuredOn: compiled.from, assumed: compiled.assumed };
    },
  };
}
