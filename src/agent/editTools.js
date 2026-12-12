// The session's tools that change the font: edit, apply, draw, script, commit,
// history, recipes, spacing and tune. Every change is { op, args } steps through
// the registry, applied directly as one undo step or held as a proposal ($pN);
// script is not built yet.

import { registry } from '../ops/index.js';
import { runStepsOnGlyph, runStepsOnFont } from '../core/compose.js';
import { planRecipes } from './recipes.js';
import { parseAddress, masterById, resolveTarget, findPoint, settingsOf, layerMetrics } from '../core/model.js';
import { checkGlyph } from '../core/checks.js';
import { inkTargetsInPool, dryRunInPool } from '../workers/jobs.js';
import { find as findSync, scopeGlyphs } from '../select/selector.js';
import { vocab } from '../vocab/index.js';
import { validate } from '../core/schema.js';
import { treatments, liveLayer, treatmentEnv, treatmentDefaults, targetId, effectiveParams } from '../treatments/index.js';
import { compileSkeleton, SKELETONS } from '../draw/index.js';
import { glyphIdOf, glyphNameOf } from '../core/ids.js';
import { resolveSpacing, refreshSteps } from '../core/spacing.js';
import { glyphNameFor, codePointForName } from '../core/unicode.js';
import { readField, fieldChanges, fieldLabel, labelledFields } from '../core/projectFields.js';
import { EXAMPLES, fmtLength, kerningSummary, describeSteps, round } from './toolOutput.js';
import { pathOps } from '../pathops/index.js';
import { designspacePreview, designspaceLines } from './designspacePreview.js';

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

/** shared: the session's state and helpers, built by createSession in session.js. */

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

/** Per glyph, each layer's id epoch (renamePoints and setLayerFrom set it), for glyphs that exist. */
function idEpochsOf(font, names) {
  return Object.fromEntries(names.filter((n) => font.glyphs[n]).map((n) => [n, Object.fromEntries(Object.entries(font.glyphs[n].layers).map(([mid, l]) => [mid, l.idEpoch ?? 0]))]));
}

/** Whether the paths a proposal's union names differ, in any master, between its preview and the glyph now. name: the glyph's name when proposed. */
function namedPathsChanged(p, name, now) {
  const was = p.before[name];
  if (!was || !now) return false;
  const ids = new Set(p.steps.filter((st) => st.op === 'removeOverlap' && (st.glyph ?? p.defaultGlyph) === name && st.args?.paths).flatMap((st) => st.args.paths));
  if (!ids.size) return false;
  const pick = (layer) => JSON.stringify((layer?.paths ?? []).filter((q) => ids.has(q.id)));
  return Object.keys({ ...was.layers, ...now.layers }).some((mid) => pick(was.layers[mid]) !== pick(now.layers[mid]));
}

export function editTools(shared) {
  const { s, whileCurrent, emit, parseQueued, masterName, finish, normalizeSteps, diffGlyphs, kerningPreview, applyGlyphChanges, newlyBrokenComponents, componentRefusal, stepMasters, metaDiff, metaStale, staleReads, fieldRecord, keepMasterInView, ensureView, summarizeWarnings, inferredEndings, pruneSelection, viewIdEpoch } = shared;

  /**
   * The glyph a corner component draws from, by name or id: one open path in every master,
   * the same structure in each. Throws a teaching error otherwise.
   */
  function profileGlyph(ref) {
    const g = s.font.glyphs[ref] ?? Object.values(s.font.glyphs).find((x) => x.id === ref);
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

  function bakeEnv() {
    const e = treatmentEnv(s.font, s.master);
    // Corner components bake from their profile glyphs: only those travel with the step.
    const used = new Set(Object.values(s.font.glyphs).flatMap((g) => Object.values(g.layers).flatMap((l) => (l.treatments ?? []).filter((t) => t.type === 'cornerComponent').map((t) => t.params?.source))));
    const glyphs = Object.fromEntries(Object.values(s.font.glyphs).filter((g) => used.has(g.id) || used.has(g.name)).map((g) => [g.name, g]));
    return { unitsPerEm: e.unitsPerEm, defaults: e.defaults, ...(Object.keys(glyphs).length ? { glyphs } : {}), masters: Object.fromEntries(s.font.masters.map((m) => [m.id, { id: m.id, name: m.name }])) };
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
      const g = s.font.glyphs[name];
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

  async function collectTargets(target) {
    const byGlyph = new Map();
    const add = (g, tg) => {
      if (!byGlyph.has(g)) byGlyph.set(g, new Map());
      byGlyph.get(g).set(targetId(tg), tg);
    };
    if (target === undefined) target = '@current / all >> corner[concave][sharp]';
    if (typeof target === 'string' && target.startsWith('$')) {
      const set = s.sets.get(target);
      if (!set) throw new Error(`No result set ${target}. Sets: ${[...s.sets.keys()].join(', ') || 'none yet'}`);
      for (const a of set.ids.map(parseAddress)) {
        const g = a.glyph ?? s.glyph;
        const layer = s.font.glyphs[g]?.layers[masterById(s.font, a.master)?.id ?? s.master];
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
    return { byGlyph, selector: String(target), ranIn: s.pool ? 'workers' : 'main thread' };
  }

  return {
    /**
     * A list of L0 steps on ids. Applies directly as one undo step when it touches
     * reviewThreshold glyphs or fewer; otherwise, or with propose: true, it returns a
     * proposal and nothing changes until commit.
     * @param {{ op: string, args?: Record<string, any>, glyph?: string, master?: string, allMasters?: boolean, scope?: 'this' | 'all' }[]} steps
     * @param {{ why?: string, glyph?: string, master?: string, allMasters?: boolean, propose?: boolean, proposeReason?: string }} [opts]
     */
    edit(steps, { why = '', glyph, master, allMasters, propose = false, proposeReason } = {}) {
      if (!Array.isArray(steps)) steps = [steps];
      // Baking needs the font's units per em, treatment defaults and master names.
      steps = steps.map((st) => (st.op === 'bakeTreatments' && !st.args?.env ? { ...st, args: { ...st.args, env: bakeEnv() } } : st));
      for (const st of steps) registry.get(st.op); // an unknown operation fails before anything runs
      // An image is placed by its hash: one the chat was never sent, or the project does not hold, would draw nothing.
      for (const st of steps) {
        const ref = st.op === 'addImage' ? st.args?.image : null;
        if (ref && s.images && !s.images.get(String(ref).toLowerCase())) throw new Error(`addImage: no image ${ref} in this chat or this project. Send it in the chat first; the chat names each image it was sent as sha256:….`);
      }
      // An old op name still works for one release; the step's result says what it is called now.
      const renames = [];
      steps = steps.map((st) => { const r = registry.renamed(st); if (!r) return st; renames.push({ ...r.warning, glyph: null }); return r.step; });
      const normalized = normalizeSteps(steps);
      const defaultGlyph = glyph ?? s.glyph;
      if (!s.font.glyphs[defaultGlyph] && !normalized.some((st) => registry.get(st.op).scope === 'font')) throw new Error(`No glyph ${defaultGlyph}`);
      const m = master ? resolveTarget(s.font, master) ?? master : s.master;
      const r = runStepsOnFont(registry, s.font, m, normalized, { allMasters, defaultGlyph });
      const { before, after } = diffGlyphs(s.font, r.font);
      // Compatibility is judged on the result, not between steps: a glyph drawn one master at a time is incompatible halfway.
      const warnings = [...renames, ...r.warnings.filter((w) => w.code !== 'incompatible').map((w) => ({ ...w, glyph: w.glyph ?? null }))];
      for (const [name, g] of Object.entries(after)) if (g) warnings.push(...checkGlyph(g).filter((w) => w.code === 'incompatible').map((w) => ({ ...w, glyph: name })));
      const id = shared.nextId('$p');
      const proposal = {
        id, why: why || describeSteps(steps), steps: normalized, master: m, allMasters, defaultGlyph,
        hasFontOps: normalized.some((st) => registry.get(st.op).scope === 'font'),
        // A restore puts back stored coordinates as they were, and a duplicated master copies them: rounding would change them.
        exact: normalized.every((st) => st.op === 'restoreGlyphs' || EXACT_NAMESPACES.includes(registry.get(st.op).namespace)),
        meta: metaDiff(s.font, r.font),
        // The exact project leaves the edit writes, and a hash of each as it was (issue #60).
        ...fieldRecord(s.font, r.font),
        before, after, order: Object.keys(r.font.glyphs), created: r.created, renamed: r.renamed,
        warnings: summarizeWarnings(warnings), fontRev: s.font.rev,
        // Which renaming of point ids each glyph's layers were at (#65): ids the steps name mean other points after one.
        idEpochs: idEpochsOf(s.font, Object.keys(after)),
        // Kerning groups and pairs live on the masters: the edit carries the masters before and after.
        masters: r.font.masters !== s.font.masters ? { before: s.font.masters, after: r.font.masters } : null,
        kerning: kerningPreview(s.font.masters, r.font.masters),
      };
      proposal.groups = atomicGroups(proposal);
      const agent = settingsOf(s.font).agent;
      const limit = agent.reviewThreshold.glyphs;
      const masters = normalized.map((st) => stepMasters(st, m, allMasters));
      // A structural edit in one master of several is an exception: the person sees its compatibility first.
      const local = s.font.masters.length > 1 && normalized.find((st) => (st.scope === 'this' && registry.get(st.op).masters === 'all') || st.op === 'renamePoints' || st.op === 'setLayerFrom');
      if (local) propose = true;
      const glyphCount = Object.keys(after).length;
      // A kerning edit counts the glyph pairs it changes against the same threshold.
      const pairCount = proposal.kerning?.pairs ?? 0;
      const listed = steps.find((st) => agent.alwaysPropose.includes(st.op));
      if (listed) propose = true;
      // An op that asks for review (a calt pairing whose names do not match) becomes a proposal.
      const review = r.warnings.find((w) => w.code === 'needsReview');
      if (review && !propose) { propose = true; proposeReason ??= `review: ${review.message}`; }
      // Anatomy tags are the designer's to confirm, once per glyph: never applied directly.
      const tags = normalized.find((st) => registry.get(st.op).namespace === 'anatomy');
      if (tags) { propose = true; proposal.personOnly = 'anatomy'; }
      // Baking a corner component cuts it loose from its profile: the designer reviews the geometry first.
      const bakesProfile = normalized.some((st) => st.op === 'bakeTreatments' && Object.values(s.font.glyphs[st.glyph ?? defaultGlyph]?.layers ?? {})
        .some((l) => (l.treatments ?? []).some((t) => t.type === 'cornerComponent' && (!st.args?.ids || st.args.ids.includes(t.id)))));
      if (bakesProfile) { propose = true; proposeReason ??= 'baking a corner component detaches it from its profile, so its geometry is reviewed first'; }
      const warningText = proposal.warnings.map((w) => `${w.code}: ${w.message}`);
      const extra = {};
      if (r.created.length) extra.created = r.created;
      if (Object.keys(r.renamed).length) extra.renamed = r.renamed;
      if (r.results?.length) extra.results = r.results.filter((x) => EXACT_NAMESPACES.includes(registry.get(x.op).namespace));
      if (!extra.results?.length) delete extra.results;
      if (proposal.meta && proposal.masters) extra.changes = ['masters', ...proposal.meta.keys];
      else if (proposal.meta) extra.changes = proposal.meta.keys;
      if (proposal.fields.length) extra.fields = labelledFields(r.font, proposal.fields);
      if (proposal.kerning) extra.kerning = kerningSummary(proposal.kerning);
      const union = unionPreview(normalized, before, after, defaultGlyph, (mid) => s.font.masters.find((x) => x.id === mid)?.name ?? mid, allMasters);
      if (union.length) extra.union = union;
      // An edit to the axes, master places or default shows what moves, with proofs (#88).
      const ds = proposal.masters || proposal.meta ? designspacePreview(s.font, r.font, defaultGlyph) : null;
      if (ds) {
        extra.designspace = ds;
        proposal.designspace = ds;
        proposal.warnings.push(...ds.warnings.map((message) => ({ code: 'sizeOrder', message, ids: [] })));
        // Names that disagree with measured heights are the person's to review: never applied directly.
        warningText.push(...ds.warnings.map((w) => `sizeOrder: ${w}`));
        if (ds.held.length) { propose = true; proposeReason ??= `review: ${ds.held[0]}`; }
      }
      if (!propose && glyphCount <= limit && pairCount <= limit) {
        s.proposals.set(id, proposal);
        s.log.push({ tool: 'edit', proposal: id, steps, why: proposal.why, direct: true });
        const c = shared.tools.commit(id);
        return { applied: true, why: proposal.why, glyphs: c.accepted, ...extra, masters, stale: c.stale, steps: steps.length, undoLabel: c.undoLabel, glyphInView: s.glyph, warnings: warningText };
      }
      s.proposals.set(id, proposal);
      s.log.push({ tool: 'edit', proposal: id, steps, why: proposal.why });
      emit('proposal');
      const reason = tags ? 'anatomy tags are confirmed by the designer, once per glyph'
        : listed ? `${listed.op} always asks for review`
          : local ? (local.op === 'renamePoints' ? 'renamePoints changes which point each id names in one master; check the pairs before accepting' : local.op === 'setLayerFrom' ? `setLayerFrom replaces ${local.args?.to ?? 'one master'}'s drawing with ${local.args?.from ?? 'another master'}'s; check the sidebearings and compatibility before accepting` : `${local.op} changes the structure of one master only; check compatibility before accepting`)
            : proposeReason ?? (propose ? 'asked to propose' : glyphCount > limit ? `touches ${glyphCount} glyphs, more than ${limit}` : `changes ${pairCount} kerning pairs, more than ${limit}`);
      return {
        proposal: id, reason, why: proposal.why, glyphs: Object.keys(after), ...extra, masters, steps: steps.length, warnings: warningText,
        ...(tags ? { accept: `Only the designer can confirm it: the Confirm button, or accept ${id}. Ask them to check the tagged endings.` } : {}),
      };
    },
    /**
     * Apply an L2 treatment. target: a $set handle, a selector (run on the ink
     * outline, so junctions of overlapping strokes count) or ids in the current
     * glyph; default 'sharp inside corners in this glyph'. params override the
     * font's defaults. mode 'live' (default) attaches the treatment; 'bake' also
     * turns it into nodes. Targets that fail in any master are skipped with a reason.
     * Goes through edit, so it applies directly with undo up to the review
     * threshold and becomes a proposal above it.
     * @param {string} treatment
     * @param {any} target
     * @param {Record<string, any>} [params]
     * @param {{ masters?: string | string[], mode?: string, why?: string, propose?: boolean }} [opts]
     */
    async apply(treatment, target, params = {}, { masters = 'all', mode = 'live', why, propose = false } = {}) {
      const type = vocab.resolve(treatment) ?? treatment;
      const T = treatments[type];
      if (!T) {
        const c = vocab.get(type);
        if (!c) s.words.add(treatment, { source: 'apply' });
        throw new Error(`apply: ${c ? `${c.prefLabel} (${type})` : treatment} is not built yet. Treatments: ${Object.keys(treatments).join(', ')}. Use find and edit with L0 steps meanwhile.`);
      }
      if (masters !== 'all') throw new Error(`apply: ${type} adds nodes, so it runs in every master to keep them compatible. Leave masters as 'all'.`);
      if (!['live', 'bake'].includes(mode)) throw new Error(`apply: mode is 'live' (default: attached and re-applied on every edit) or 'bake' (ordinary nodes), not ${mode}`);
      const problems = validate(T.params, params, 'params');
      if (problems.length) throw new Error(`apply ${type}: ${problems.join('; ')}\nExample: ${EXAMPLES[type]}`);
      // A corner component names its profile glyph; it is stored by glyph id, so a rename keeps the link.
      const profile = type === 'cornerComponent' ? profileGlyph(params.source) : null;
      if (profile) params = { ...params, source: profile.id };
      if (profile && target === undefined) throw new Error(`apply cornerComponent: name the corners, such as apply cornerComponent 'L / all >> corner[convex]' --source ${profile.name}`);

      const ending = T.targetKind === 'ending';
      const collected = ending ? collectEndings(target) : await collectTargets(target);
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
          const g = s.font.glyphs[gname];
          if (!g) continue;
          const existing = masterIds.flatMap((mid) => g.layers[mid]?.treatments ?? []);
          const taken = new Set(existing.map((t) => t.id));
          let n = 0;
          const nextId = () => { do n++; while (taken.has(`t${n}`)); taken.add(`t${n}`); return `t${n}`; };
          const reuse = (tg) => existing.find((t) => t.type === type && targetId(t.target) === targetId(tg))?.id;
          out[gname] = [...wanted.values()].map((tg) => ({ id: reuse(tg) ?? nextId(), type, target: tg, params: { ...params } }));
        }
        return out;
      };
      // Dry-run in every master, in the worker pool (W1); targets that fail anywhere are dropped
      // and the rest run again, so neighbours are judged without them. A corner component, new or
      // already on the glyph, reads its profile glyph, which a worker does not hold: those run inline.
      let freshByGlyph = {}, inline = false;
      const dry = await whileCurrent(() => {
        freshByGlyph = freshFor();
        inline = type === 'cornerComponent' || Object.keys(freshByGlyph).some((g) => Object.values(s.font.glyphs[g].layers).some((l) => l.treatments?.some((t) => t.type === 'cornerComponent')));
        return dryRunInPool(s.pool, s.font, freshByGlyph, { inline });
      }, 'apply');
      const failsOf = new Map(dry.results.map((r) => [r.glyph, r.fails]));
      const dryRanIn = s.pool && !inline ? 'workers' : 'main thread';
      for (const gname of byGlyph.keys()) {
        // A glyph deleted while the targets were found has no dry run and gets no steps.
        if (!freshByGlyph[gname] || !failsOf.has(gname)) continue;
        const fails = failsOf.get(gname);
        for (const [id, mid, reason] of fails) skipped.push({ glyph: gname, target: targetId(freshByGlyph[gname].find((f) => f.id === id).target), reason: `${masterName(mid)}: ${reason}` });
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
      const effective = { ...defaults, ...params };
      const summary = {
        treatment: type,
        mode,
        selector,
        ...(ending ? { serifs: count } : profile ? { corners: count, source: profile.name } : { traps: count }),
        glyphs: [...new Set(steps.map((st) => st.glyph).filter(Boolean))],
        params: profile ? { ...effective, source: profile.name } : effective,
        fromFontDefaults: Object.keys(defaults).filter((k) => !(k in params)),
        ...(ending
          ? { tagged: [...(collected.tags?.keys() ?? [])].filter((g) => steps.some((st) => st.glyph === g)) }
          : profile ? {} : { nodesPerTrap: { notch: 2, round: 2, slot: 3 }[effective.shape] ?? 2 }),
        skipped: skipped.slice(0, 20),
        skippedCount: skipped.length,
        // Where the selector's targets were found and where the dry run ran (W1).
        ...(collected.ranIn ? { ranIn: collected.ranIn } : {}),
        dryRunIn: dryRanIn,
      };
      if (!steps.length) {
        s.log.push({ tool: 'apply', treatment: type, placed: 0, skipped: skipped.length });
        return { ...summary, applied: false, note: skipped.length ? 'every target was skipped; see skipped for the reasons' : 'no targets matched' };
      }
      const label = why ?? (profile ? `Corner component ${profile.name} on ${count} corner${count === 1 ? '' : 's'}` : ending
        ? `Serifs ${fmtLength(effective.thickness)} thick reaching ${fmtLength(effective.extend)}${effective.bracket ? `, bracket ${fmtLength(effective.bracket)}` : ''} on ${count} ending${count === 1 ? '' : 's'}`
        : `${T.label ?? 'Ink traps'} at ${fmtLength(effective.depth)} deep on ${count} inside corner${count === 1 ? '' : 's'}`);
      const bakeJunctions = mode === 'bake' && inkedAny;
      const r = shared.tools.edit(steps, {
        why: label,
        propose: propose || bakeJunctions,
        proposeReason: bakeJunctions ? 'baking traps at junctions removes overlap, which always asks for review' : undefined,
      });
      s.log.push({ tool: 'apply', treatment: type, selector: typeof selector === 'string' ? selector : (typeof target === 'string' ? target : undefined), params: effective, placed: count, mode, result: r.proposal ?? 'applied' });
      // Re-applying to a corner that already has a trap replaces its params; say so once.
      const replaced = r.warnings.filter((w) => w.startsWith('treatmentReplaced')).length;
      return { ...summary, ...r, replaced, warnings: r.warnings.filter((w) => !w.startsWith('treatmentReplaced')) };
    },
    /**
     * @param {any} target
     * @param {{ skeleton?: object, replace?: boolean, why?: string, propose?: boolean }} [opts]
     */
    draw(target, { skeleton, replace = false, why, propose = false } = {}) {
      if (!target) return { skeletons: Object.keys(SKELETONS), note: 'draw <letter> uses one of these, or pass your own skeleton' };
      const chars = [...String(target)];
      const name = chars.length === 1 ? glyphNameFor(chars[0].codePointAt(0)) : String(target);
      if (typeof skeleton === 'string') {
        try { skeleton = JSON.parse(skeleton); } catch (err) { throw new Error(`draw: the skeleton is not valid JSON: ${err.message}`); }
      }
      const sk = skeleton ?? SKELETONS[name];
      if (!sk) throw new Error(`draw: there is no built-in skeleton for ${name}. Built in: ${Object.keys(SKELETONS).join(' ')}. Pass one as skeleton: { case: "upper", width: 0.7, sides: ["straight", "round"], strokes: [{ points: [["stem/2", 0], ["stem/2", "H"]], width: "stem", cap: "horizontal" }] } (expressions use W, H, stem, roundStem, thin, diag, os, xh, cap, asc).`);
      const steps = [];
      const g = s.font.glyphs[name];
      if (!g) {
        const cp = chars.length === 1 ? chars[0].codePointAt(0) : codePointForName(name);
        steps.push({ op: 'createGlyph', args: { name, ...(cp != null ? { unicodes: [cp] } : {}) } });
      } else {
        const ink = Object.values(g.layers).some((l) => l.paths.length || l.components?.length);
        if (ink && !replace) throw new Error(`draw: ${name} already has an outline. Draw over it with replace: true (CLI: draw ${target} --replace), or edit it instead.`);
        const first = g.layers[s.master] ?? Object.values(g.layers)[0];
        for (const p of first.paths) steps.push({ op: 'deletePath', glyph: name, args: { path: p.id }, allMasters: true });
        for (const c of first.components ?? []) steps.push({ op: 'deleteComponent', glyph: name, args: { id: c.id } });
      }
      // Measure the font without the glyph being drawn, so a redrawn H does not measure its old self.
      const { [name]: _self, ...others } = s.font.glyphs;
      const font = { ...s.font, glyphs: others };
      const compiled = compileSkeleton(font, sk, { glyph: name });
      steps.push(...compiled.steps);
      const list = (k) => s.font.masters.map((m) => compiled.report[m.name][k]).join('/');
      const label = why ?? `Draw ${name} from ${skeleton ? 'a given' : 'its'} skeleton: stem ${list('stem')}, diagonal ${list('diagonal')}, thin ${list('thin')}`;
      const r = shared.tools.edit(steps, { why: label, glyph: name, propose });
      s.log.push({ tool: 'draw', glyph: name, skeleton: skeleton ? 'given' : 'built-in' });
      return { ...r, glyph: name, skeleton: skeleton ? 'given' : 'built-in', measurements: compiled.report, measuredOn: compiled.from, assumed: compiled.assumed };
    },
    /** Code mode runs in a fresh worker; not in this prototype yet. */
    script() {
      throw new Error('script: code mode is not implemented in this prototype yet.');
    },
    /**
     * Accept a proposal (whole or by glyph), or reject it. Changes the font.
     * byPerson: the person's own accept (a button or the CLI's accept), which anatomy tags need.
     * @param {string} id
     * @param {{ reject?: boolean, glyphs?: string[], exceptGlyphs?: string[], byPerson?: boolean }} [opts]
     */
    commit(id, { reject = false, glyphs, exceptGlyphs, byPerson = false } = {}) {
      if (id && s.exports.has(id)) {
        const what = s.exports.get(id).kind === 'skill' ? 'a skill file' : 'an export';
        if (!reject) throw new Error(`${id} is ${what}. The person accepts it with the button or the command "accept ${id}"; commit cannot write files.`);
        s.exports.delete(id);
        s.log.push({ tool: 'commit', proposal: id, rejected: true });
        emit('commit');
        return { rejected: id };
      }
      const p = s.proposals.get(id ?? [...s.proposals.keys()].pop());
      if (!p) throw new Error(`No open proposal ${id ?? ''}`.trim());
      const masterSetChanged = !!p.masters && p.masters.before.map((m) => m.id).join('\n') !== p.masters.after.map((m) => m.id).join('\n');
      const group = (p.groups ?? []).find((x) => x.whole);
      if ((group || masterSetChanged) && !reject && (glyphs || exceptGlyphs)) {
        const why = group?.reason ?? 'a part of it would leave glyphs without a layer in a master';
        throw Object.assign(new Error(`${p.id} changes ${group ? group.fields.map((k) => fieldLabel(s.font, k)).join(', ') : 'the masters'} together with its glyphs; accept or reject it whole, since ${why}`), { code: 'atomic-group', proposal: p.id });
      }
      if (p.personOnly && !reject && !byPerson) {
        throw new Error(`${p.id} tags stroke endings, which the designer confirms. They accept it with the Confirm button or the command "accept ${p.id}"; commit cannot. Ask them to check the tags.`);
      }
      // A project leaf the proposal writes changed since it was made: a re-run would overwrite that change silently.
      const staleLeaves = reject ? [] : staleReads(p);
      if (staleLeaves.length) {
        const now = staleLeaves.map((f) => `${f.label} (now ${JSON.stringify(readField(s.font, f.key)) ?? 'absent'})`);
        throw Object.assign(new Error(`${p.id} is stale: ${now.join(', ')} changed since it was proposed. Reject it and make the edit again on the font as it is now. ${p.id} is still open.`), { code: 'stale-metadata', proposal: p.id, fields: staleLeaves.map((f) => f.key) });
      }
      if (reject) { s.proposals.delete(p.id); s.log.push({ tool: 'commit', proposal: p.id, rejected: true }); emit('commit'); return { rejected: p.id }; }
      // A glyph renamed while the proposal was open is found by its id and the edit follows it to its new name.
      const renamedSince = {};
      for (const [name, g] of Object.entries(p.before)) {
        const now = g?.id ? glyphNameOf(s.font, g.id) : null;
        if (now && now !== name) renamedSince[name] = now;
      }
      const follow = (name) => renamedSince[name] ?? name;
      const wanted = (name) => (!glyphs || glyphs.includes(name) || glyphs.includes(follow(name))) && !exceptGlyphs?.includes(name) && !exceptGlyphs?.includes(follow(name));
      let names = Object.keys(p.after).filter(wanted).map(follow);
      const stale = [];
      let after = p.after, order = p.order, mastersAfter = p.masters?.after ?? null, meta = p.meta;
      /** @type {any} */
      let staleDesignspace;
      const renamed = Object.keys(renamedSince).length > 0;
      const moved = renamed ? names : names.filter((name) => s.font.glyphs[name] !== p.before[name]);
      // Point ids were renamed in a glyph since the proposal was made (or the renaming was undone):
      // its steps would land on other points, so it is not rebased.
      const renumbered = Object.keys(p.after).filter(wanted).filter((name) => {
        const was = p.idEpochs?.[name], now = idEpochsOf(s.font, [follow(name)])[follow(name)];
        return was && now && Object.entries(was).some(([mid, e]) => mid in now && now[mid] !== e);
      }).map(follow);
      if (renumbered.length) {
        throw Object.assign(new Error(`${p.id} is stale: point ids in ${renumbered.join(', ')} were renamed since it was proposed, so its ids now name other points. Reject it and make the edit again. ${p.id} is still open.`), { code: 'stale-ids', proposal: p.id, glyphs: renumbered });
      }
      // A union shows its inputs before it is accepted: if the person changed those paths since, that preview
      // is no longer what would land, whichever way the edit would be run again (#76).
      const changedInputs = Object.keys(p.after).filter(wanted).filter((name) => namedPathsChanged(p, name, s.font.glyphs[follow(name)])).map(follow);
      if (changedInputs.length) {
        throw Object.assign(new Error(`${p.id} is stale: the paths it joins in ${changedInputs.join(', ')} changed since it was previewed. Reject it and make the union again on the paths as they are now. ${p.id} is still open.`), { code: 'stale-inputs', proposal: p.id, glyphs: changedInputs });
      }
      // Kerning or masters changed since the proposal was made: run the edit again on the masters as they are now.
      const mastersMoved = !!p.masters && s.font.masters !== p.masters.before;
      // A font op reads the whole font (a code point another glyph took meanwhile), so any change since counts.
      const fontMoved = p.hasFontOps && s.font.rev !== p.fontRev;
      const rerun = (moved.length && (p.hasFontOps || renamed)) || fontMoved || mastersMoved || metaStale(p.meta);
      if (rerun) {
        // The font changed while the proposal was open: run the whole edit again on it,
        // with the glyphs it names followed to their current names.
        const steps = renamed ? p.steps.map((st) => (st.glyph ? { ...st, glyph: follow(st.glyph) } : st)) : p.steps;
        try {
          const r = runStepsOnFont(registry, s.font, p.master, steps, { allMasters: p.allMasters, defaultGlyph: follow(p.defaultGlyph) });
          after = diffGlyphs(s.font, r.font).after;
          order = Object.keys(r.font.glyphs);
          mastersAfter = r.font.masters !== s.font.masters ? r.font.masters : null;
          meta = metaDiff(s.font, r.font);
          // A designspace preview the person saw no longer says what would land (#88): not accepted silently.
          if (p.designspace) {
            const now = designspacePreview(s.font, r.font, follow(p.defaultGlyph));
            // What the edit itself changes, and what it would hold for review: not the places it leaves alone.
            const shown = (d) => JSON.stringify([designspaceLines(d).filter((l) => !/^Proof of |other places? unchanged$/.test(l)), d?.held ?? []]);
            if (shown(now) !== shown(p.designspace)) staleDesignspace = now;
          }
        } catch {
          stale.push(...names, ...(p.masters ? [p.meta ? '(masters)' : 'kerning'] : []), ...(p.meta ? p.meta.keys.map((k) => `(${k})`) : []));
          names = []; mastersAfter = null; meta = null;
        }
      }
      if (staleDesignspace !== undefined) {
        const why = staleDesignspace?.held.length ? ` It would now need review: ${staleDesignspace.held[0]}.` : '';
        throw Object.assign(new Error(`${p.id} is stale: the masters, instances or axes changed since its designspace preview was shown, so it would land differently.${why} Reject it and make the edit again. ${p.id} is still open.`), { code: 'stale-designspace', proposal: p.id });
      }
      if (!rerun && moved.length) {
        // The person edited a glyph while the proposal was open: rebase that glyph by stable id.
        after = { ...p.after };
        for (const name of moved) {
          const steps = p.steps.filter((st) => (st.glyph ?? p.defaultGlyph) === name);
          try { after[name] = runStepsOnGlyph(registry, s.font.glyphs[name], p.master, steps, { allMasters: p.allMasters, env: { font: s.font } }).glyph; }
          catch { stale.push(name); }
        }
        names = names.filter((n) => !stale.includes(n));
      }
      const viewId = glyphIdOf(s.font, s.glyph);
      const viewEpoch = viewIdEpoch();
      const entry = { label: p.why, glyphs: {} };
      const changes = {};
      // A renamed glyph is rounded against the glyph it was before the rename.
      const renamedFrom = Object.fromEntries(Object.entries(p.renamed ?? {}).map(([from, to]) => [to, from]));
      for (const name of names) {
        const now = s.font.glyphs[name];
        let next = name in after ? after[name] : now;
        if (next === now) continue;
        if (next && !p.exact) next = finish(now ?? s.font.glyphs[renamedFrom[name]], next);
        entry.glyphs[name] = { before: now, after: next };
        changes[name] = next;
      }
      // Accepting part of a proposal must not leave a component pointing at a glyph
      // the person left out: refuse before anything changes, and keep the proposal open.
      const broken = newlyBrokenComponents(changes);
      if (broken.length) throw componentRefusal(p, broken, new Set(Object.keys(after).map(follow)), changes);
      s.proposals.delete(p.id);
      const accepted = Object.keys(changes);
      if (mastersAfter) entry.masters = { before: s.font.masters, after: mastersAfter };
      if (accepted.length || entry.masters || meta) {
        const orderBefore = Object.keys(s.font.glyphs);
        const fontBefore = s.font;
        applyGlyphChanges(changes, order, mastersAfter, meta?.after);
        if (meta) entry.meta = meta;
        const fields = fieldChanges(fontBefore, s.font);
        if (fields.length) entry.fields = fields;
        keepMasterInView();
        const orderAfter = Object.keys(s.font.glyphs);
        if (orderBefore.join('\n') !== orderAfter.join('\n')) entry.order = { before: orderBefore, after: orderAfter };
        s.undoStack.push(entry); s.redoStack = [];
      }
      // Show the glyph the edit created; follow a rename of the glyph in view.
      const made = (p.created ?? []).filter((n) => s.font.glyphs[n]).pop();
      const viewChanged = ensureView(made ?? p.renamed?.[s.glyph], { beforeId: viewId });
      pruneSelection(glyphIdOf(s.font, s.glyph) === viewId ? viewEpoch : undefined);
      s.log.push({ tool: 'commit', proposal: p.id, accepted, ...(entry.fields ? { fields: entry.fields.map((f) => f.key) } : {}) });
      emit('commit');
      if (viewChanged || entry.order || entry.meta || entry.masters) emit('glyph');
      return { accepted, stale, undoLabel: p.why, kerningChanged: !!entry.masters, changed: [...(entry.masters && entry.meta ? ['masters'] : []), ...(entry.meta?.keys ?? [])], ...(entry.fields ? { fields: labelledFields(s.font, entry.fields) } : {}) };
    },
    /** Undo, redo, list. Changes the font. */
    history(action = 'list') {
      if (action === 'undo' || action === 'redo') {
        const from = action === 'undo' ? s.undoStack : s.redoStack;
        const to = action === 'undo' ? s.redoStack : s.undoStack;
        const entry = from.pop();
        if (!entry) return { [action]: null };
        const changes = Object.fromEntries(Object.entries(entry.glyphs).map(([name, { before, after }]) => [name, action === 'undo' ? before : after]));
        const had = new Set(Object.keys(s.font.glyphs));
        const viewId = glyphIdOf(s.font, s.glyph);
        const viewEpoch = viewIdEpoch();
        applyGlyphChanges(changes, entry.order?.[action === 'undo' ? 'before' : 'after'], entry.masters?.[action === 'undo' ? 'before' : 'after'], entry.meta?.[action === 'undo' ? 'before' : 'after']);
        keepMasterInView();
        to.push(entry);
        // A glyph that reappears (undoing a rename or a delete, redoing a create) comes into view.
        const appeared = Object.keys(changes).filter((n) => changes[n] && !had.has(n));
        const viewChanged = ensureView(appeared.length === 1 && (!s.font.glyphs[s.glyph] || action === 'redo') ? appeared[0] : undefined, { beforeId: viewId });
        pruneSelection(glyphIdOf(s.font, s.glyph) === viewId ? viewEpoch : undefined);
        emit('history');
        if (viewChanged || entry.order || entry.meta) emit('glyph');
        return { [action]: entry.label };
      }
      return { undo: s.undoStack.map((e) => e.label), redo: s.redoStack.map((e) => e.label) };
    },
    /**
     * Draw a letter from a skeleton and the font's own measurements, in every master,
     * as one edit (one undo step). target: a character ("K") or a glyph name. With no
     * skeleton the built-in one for that letter is used. A glyph that already has an
     * outline is drawn over only with replace: true.
     */
    /**
     * Plan accented letters from recipes ("U+dieresiscomb+acutecomb=Udieresisacute"),
     * classifying each as ready or by what blocks it (src/agent/recipes.js). With
     * build: true, the ready ones are built as one edit, their marks bound live to
     * the anchors they attach by; blocked ones are reported and never built.
     */
    recipes(lines, { build = false, replace = false, why = '', propose = false } = {}) {
      const plans = planRecipes(s.font, lines, { replace });
      const shown = plans.map(({ steps, ...p }) => p);
      const ready = plans.filter((p) => p.status === 'ready');
      if (!build) return { recipes: shown, ready: ready.length, blocked: plans.length - ready.length };
      if (!ready.length) return { recipes: shown, ready: 0, blocked: plans.length, built: [] };
      const r = shared.tools.edit(ready.flatMap((p) => p.steps), { why: why || `Build ${ready.map((p) => p.target).join(', ')} from components`, propose });
      return { recipes: shown, ready: ready.length, blocked: plans.length - ready.length, built: ready.map((p) => p.target), ...r };
    },
    /**
     * Spacing links (metrics keys). action 'status' (read-only): every linked sidebearing per master,
     * with its rule, where it reads from (chain), the actual and target values, and its status, listed
     * as stale, unresolved, overridden (a master's own link over the shared one) and ok.
     * action 'refresh': bring every stale sidebearing to its target as one edit (one undo step),
     * in dependency order; any unresolved link stops the whole refresh and nothing changes.
     */
    spacing({ action = 'status', glyphs = undefined, master = undefined, why = undefined } = {}) {
      let names = typeof glyphs === 'string' ? glyphs.split(',').map((x) => x.trim()).filter(Boolean) : glyphs ?? null;
      if (names && !names.length) names = null;
      const missing = (names ?? []).filter((n) => !s.font.glyphs[n]);
      if (missing.length) throw new Error(`No glyph ${missing.join(', ')}.`);
      let mids = s.font.masters.map((m) => m.id);
      if (master) {
        const mm = masterById(s.font, master);
        if (!mm) throw new Error(`No master ${master}. Masters: ${s.font.masters.map((x) => x.name).join(', ')}`);
        mids = [mm.id];
      }
      if (action === 'refresh') {
        const { steps, blocked } = refreshSteps(s.font, mids, { glyphs: names });
        if (blocked.length) return { refreshed: false, blocked: blocked.map((b) => ({ ...b, master: masterName(b.master) })), note: 'Nothing changed: fix or remove these links, then refresh again.' };
        if (!steps.length) return { refreshed: false, note: 'Every linked sidebearing already matches its link.' };
        const r = /** @type {any} */ (shared.tools.edit(steps, { why: why || 'Refresh spacing links' }));
        const achieved = {};
        for (const st of steps) {
          const m = layerMetrics(s.font.glyphs[st.glyph].layers[st.master], s.font);
          (achieved[st.glyph] ??= {})[masterName(st.master)] = { left: round(m.left), right: round(m.right), target: st.args };
        }
        return { refreshed: !!r.applied, ...(r.proposal ? { proposal: r.proposal, reason: r.reason } : {}), undoLabel: r.undoLabel, order: steps.map((st) => `${st.glyph}/${masterName(st.master)}`), achieved, warnings: r.warnings };
      }
      if (action !== 'status') throw new Error(`spacing: action is status or refresh, not ${action}`);
      const out = { stale: [], unresolved: [], overridden: [], ok: [] };
      for (const mid of mids) {
        for (const f of resolveSpacing(s.font, mid).fields) {
          if (names && !names.includes(f.glyph)) continue;
          const row = { glyph: f.glyph, master: masterName(mid), side: f.side, rule: f.rule, scope: f.scope, actual: f.actual == null ? null : round(f.actual), target: f.target == null ? null : round(f.target), chain: f.chain, ...(f.reason ? { reason: f.reason } : {}) };
          if (f.status === 'unresolved') out.unresolved.push(row);
          else if (f.status === 'stale') out.stale.push(row);
          else out.ok.push(row);
          if (f.overridden) out.overridden.push(row);
        }
      }
      return { unit: 'fontUnit', note: 'A rule\'s target is factor × the source sidebearing + offset, read in the same master. Stale sidebearings change only when refreshed (spacing refresh).', ...out };
    },
    /**
     * Change some params of placed treatments and keep everything else (set merges into their
     * overrides; clear removes overrides so the font default applies again). refs: treatment
     * ids (t1), target ids (nx4x7) or addresses (T/Light/nx4x7) in the glyph. Every master is
     * evaluated first: if a placement would not be drawn in any master, nothing changes and the
     * answer names the master and the reason. preview: true returns the same report with an
     * open proposal (the canvas shows its ghost) to accept or reject. Otherwise one undo step.
     * With no set and no clear it changes nothing and reports the current values (inspect: true).
     * @param {string | string[]} refs
     * @param {{ set?: Record<string, any>, clear?: string[], glyph?: string, preview?: boolean, why?: string }} [o]
     */
    tune(refs, { set = {}, clear = [], glyph, preview = false, why } = {}) {
      const list = (Array.isArray(refs) ? refs : String(refs ?? '').split(/[\s,]+/)).filter(Boolean);
      if (!list.length) throw new Error('tune: name the treatments to change, such as tune t1 --depth 40 (cuts lists them)');
      // With nothing to set or clear, tune only reports: the current values, per master.
      const inspect = !Object.keys(set).length && !clear.length;
      const both = clear.filter((k) => k in set);
      if (both.length) throw new Error(`tune: ${both.join(', ')} is both set and cleared`);
      const byGlyph = new Map();
      for (const ref of list) {
        const parts = String(ref).split('/');
        const gname = parts.length > 1 ? parts[0] : glyph ?? s.glyph;
        const key = parts[parts.length - 1];
        const g = s.font.glyphs[gname];
        if (!g) throw new Error(`tune: no glyph ${gname}`);
        const placed = new Map();
        for (const layer of Object.values(g.layers)) for (const t of layer.treatments ?? []) placed.set(t.id, t);
        let ids = placed.has(key) ? [key] : [...placed.values()].filter((t) => targetId(t.target) === key).map((t) => t.id);
        if (!ids.length) throw new Error(`tune: no treatment ${key} in ${gname}. Placed: ${[...placed.values()].map((t) => `${t.id} at ${targetId(t.target)}`).join(', ') || 'none'}; apply one first`);
        if (ids.length > 1) throw new Error(`tune: ${key} in ${gname} carries ${ids.join(' and ')}; name one of them`);
        if (!byGlyph.has(gname)) byGlyph.set(gname, new Set());
        byGlyph.get(gname).add(ids[0]);
      }
      const keysOf = (t) => Object.keys(treatments[t.type].params.properties ?? {});
      const placements = [];
      const steps = [];
      let rejected = false;
      const affected = new Set();
      for (const [gname, ids] of byGlyph) {
        const g = s.font.glyphs[gname];
        for (const id of ids) {
          const anyLayer = Object.values(g.layers).find((l) => l.treatments?.some((t) => t.id === id));
          const stored = anyLayer.treatments.find((t) => t.id === id);
          const T = treatments[stored.type];
          const unknown = [...Object.keys(set), ...clear].filter((k) => !keysOf(stored).includes(k));
          if (unknown.length) throw new Error(`tune: ${stored.type} has no param ${unknown.join(', ')}. Params: ${keysOf(stored).join(', ')}`);
          const problems = validate(T.params, set, 'set');
          if (problems.length) throw new Error(`tune ${id}: ${problems.join('; ')}`);
          const params = { ...(stored.params ?? {}), ...set };
          for (const k of clear) delete params[k];
          const perMaster = {};
          for (const m of s.font.masters) {
            const layer = g.layers[m.id];
            if (!layer?.treatments?.some((t) => t.id === id)) continue;
            const env = treatmentEnv(s.font, m.id);
            // Inspecting changes nothing, so the layer as it stands is both before and after.
            const hyp = inspect ? layer : { ...layer, treatments: layer.treatments.map((t) => (t.id === id ? { ...t, params } : t)) };
            const after = liveLayer(hyp, env);
            const before = inspect ? after : liveLayer(layer, env);
            const done = after.applied.find((a) => a.id === id);
            const wasDrawn = before.applied.some((a) => a.id === id);
            if (!inspect && JSON.stringify(after.layer.paths) !== JSON.stringify(before.layer.paths)) affected.add(`${gname}/${m.name}`);
            if (done) {
              const resolved = Object.fromEntries(['depth', 'aperture', 'extend', 'thickness', 'bracket', 'stem'].filter((k) => typeof done[k] === 'number').map((k) => [k, round(done[k])]));
              perMaster[m.name] = { drawn: true, ...resolved };
            } else {
              rejected = true;
              const reason = after.skipped.find((k) => k.id === id)?.reason ?? 'not drawn';
              perMaster[m.name] = { drawn: false, reason, ...(wasDrawn ? {} : { invalidated: true }) };
            }
          }
          const defaults = treatmentDefaults(s.font, stored.type);
          placements.push({
            glyph: gname, id, type: stored.type, target: stored.target,
            explicit: params,
            inherited: Object.fromEntries(Object.entries(defaults).filter(([k]) => !(k in params))),
            effective: effectiveParams({ type: stored.type, params }, { defaults: { [stored.type]: defaults } }),
            perMaster,
          });
          steps.push({ op: 'setTreatmentParams', glyph: gname, args: { id, ...(Object.keys(set).length ? { set } : {}), ...(clear.length ? { clear } : {}) }, allMasters: true });
        }
      }
      // Several placements at once: a param they disagree on shows as mixed.
      const keys = [...new Set(placements.flatMap((p) => Object.keys(p.effective)))];
      const values = Object.fromEntries(keys.map((k) => {
        const vs = [...new Set(placements.map((p) => JSON.stringify(p.effective[k] ?? null)))];
        return [k, vs.length === 1 ? JSON.parse(vs[0]) : 'mixed'];
      }));
      const skippedMasters = placements.flatMap((p) => Object.entries(p.perMaster).filter(([, v]) => !v.drawn).map(([mname, v]) => ({ glyph: p.glyph, id: p.id, master: mname, reason: v.reason, ...(v.invalidated ? { invalidated: true } : {}) })));
      const report = { placements, values, skippedMasters, affected: [...affected] };
      if (inspect) return { inspect: true, placements, values, skippedMasters };
      if (rejected) {
        s.log.push({ tool: 'tune', refs: list, set, clear, result: 'rejected' });
        return { applied: false, rejected: true, ...report, note: 'Nothing changed: every placement must still be drawn in every master. Change the value for the masters named (a length can be per master, such as { Light: 20, Bold: 40 }) or pick other targets.' };
      }
      const what = [...Object.entries(set).map(([k, v]) => `${k} ${fmtLength(v)}`), ...clear.map((k) => `${k} back to the default`)].join(', ');
      const label = why ?? `Tune ${placements.map((p) => `${p.glyph} ${p.id}`).join(', ')}: ${what}`;
      const opts = { why: label, propose: preview, proposeReason: preview ? 'a preview: accept it to keep the change, reject it to leave everything as it was' : undefined };
      const r = /** @type {any} */ (shared.tools.edit(steps, /** @type {any} */ (opts)));
      s.log.push({ tool: 'tune', refs: list, set, clear, result: r.proposal ?? 'applied' });
      return { ...r, ...report };
    },
  };
}
