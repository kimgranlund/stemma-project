// The session: the harness state that the canvas, the agent and the CLI share.
// It holds the font, the current glyph, master and selection, named result
// sets ($c1), open proposals ($p1), the undo history and a log of every step.
//
// Tools (the agent's surface; each has a CLI spelling in cli.js):
//   context  find  inspect  measure  metrics  interpolate  landmarks  anatomy  edit  apply  script  render  check  commit  history  describe
//
// apply attaches an L2 treatment (inkTrap) as live data on each layer; the
// canvas, render and check read the live outline (session.live). Treatments
// are found on the ink outline (the union of the paths), so corners where
// overlapping strokes cross can carry a trap too.
//
// edit applies directly as one undo step labelled with its why, unless it touches
// more glyphs than the agent's reviewThreshold (20), uses an operation listed in
// alwaysPropose, or the caller asks to propose. An edit that tags anatomy (tagEndings)
// is always a proposal that only the person accepts: the agent infers tags and the
// designer confirms them once per glyph. A proposal shows on the canvas
// as a ghost until commit accepts it. Committed coordinates are rounded to the
// font's rounding grid when rounding is on; only points the edit moved or added
// are rounded, so off-grid points it did not touch stay where they were.
// Canvas drags go through the same operations via preview() and commitSteps().

import { registry } from '../ops/index.js';
import { runStepsOnGlyph, runStepsOnFont, localizeArgs } from '../core/compose.js';
import { planRecipes } from './recipes.js';
import { parseAddress, masterById, resolveTarget, findPoint, settingsOf, roundChangedLayers, layerMetrics, componentPaths, brokenComponents, defaultMasterOf } from '../core/model.js';
import { checkGlyph } from '../core/checks.js';
import { find as findSync, parseSelector, selectorOptions, scopeGlyphs } from '../select/selector.js';
import { measureLayer, measures } from '../measure/index.js';
import { anatomyOf } from '../measure/anatomy.js';
import { layerToSVG, layerToD } from '../core/svgpath.js';
import { vocab } from '../vocab/index.js';
import { createWordQueue } from '../vocab/queue.js';
import { findInPool, glyphAtInPool } from '../workers/jobs.js';
import { designAxes, readInstances, resolveLocation, mapToUser } from '../store/ufo.js';
import { glyphAtPlaces } from '../core/interpolate.js';
import { drawOutSmart } from '../core/smart.js';
import { correspondence } from '../core/correspondence.js';
import { validate } from '../core/schema.js';
import { inkOutline } from '../pathops/index.js';
import { treatments, liveLayer, treatmentEnv, treatmentDefaults, targetId, effectiveParams } from '../treatments/index.js';
import { treatmentTargets, pickTarget } from '../treatments/targets.js';
import { compileSkeleton, SKELETONS, SKELETON_FORMAT } from '../draw/index.js';
import { createModelTools } from '../tools/modelTools.js';
import { createResultSets } from './resultSets.js';
import { ensureGlyphIds, glyphIdOf, glyphNameOf } from '../core/ids.js';
import { resolveSpacing, refreshSteps } from '../core/spacing.js';
import { kerningChanges, explainPair, groupName, groupProblems, kerningMembership } from '../core/kerning.js';
import { axesOf, axisMap, instanceLocation } from '../core/designspace.js';
import { glyphNameFor, codePointForName } from '../core/unicode.js';
import { SCENES, sceneById } from '../core/scenes.js';
import { skillsFor, skillText, checkWrittenSkill, textHash, lineChanges, lineDiff, LIMITS as SKILL_LIMITS, ALWAYS_ALLOWED } from '../skills/index.js';

export function createSession({ font, pool = null, glyph, master, unknownWords = null, skills = [] } = {}) {
  const s = {
    font,
    pool,
    glyph: glyph ?? Object.keys(font.glyphs)[0],
    master: master ?? font.masters[0].id,
    selection: new Set(),
    agentSelection: false,
    sets: null, // named result sets ($c1), held by glyph and master id; see resultSets.js
    proposals: new Map(),
    questions: new Map(), // $qN: questions the agent asked the person, with choices (see tools.ask)
    exports: new Map(), // export proposals ($p ids too): files the person accepts; see src/store/files.js
    undoStack: [],
    redoStack: [],
    log: [],
    preview: null, // { glyph: name, data: glyph } while a drag is in progress
    lastFind: null, // { handle, glyphIds, count } of the last find, while its highlight shows
    line: null, // glyph names in the edit view's text line; null means the glyph in view and its neighbours in font order
    scene: 'letter', // what the canvas shows: one of SCENES (src/core/scenes.js)
    proofText: null, // the Proof scene's text; null means a text made from the glyphs in view
    split: null, // the scene in the split half beside the canvas (proof, grid or table), or null with no split
    focus: 'main', // which half the scene buttons change: 'main' or 'split'
    selectionInChat: true, // false after the person removes the selection chip from the composer, until the selection changes
    allMasters: settingsOf(font).font.moveInAllMasters, // opt-in mode: canvas gestures edit every master at once
    // Words the vocabulary did not know, with the request each came from. Kept in .stemma/vocab/unknown.json.
    words: unknownWords && typeof unknownWords.add === 'function' ? unknownWords : createWordQueue(unknownWords, { vocab }),
    skills: null, // the built-in skills with the project's own (.stemma/skills/*.md) over them; set below
    projectSkills: [], // the project's skill files as read or last saved: [{ path, text }]
  };
  // Every glyph has a stable id from the start, so result sets and proposals can hold on to it across renames.
  ensureGlyphIds(s.font);
  s.sets = createResultSets(() => s.font);
  // The canvas highlight is the last find's set, printed from the font as it is now (so it follows a rename).
  let highlightHandle = null;
  Object.defineProperty(s, 'highlight', {
    enumerable: true,
    get: () => (highlightHandle ? s.sets.get(highlightHandle)?.ids ?? null : null),
    set: (v) => { if (v != null) throw new Error('highlight is set by find; assign null to clear it'); highlightHandle = null; },
  });
  const highlightSet = (handle) => { highlightHandle = handle; };
  s.projectSkills = [...(skills ?? [])];
  s.skills = skillsFor({ project: s.projectSkills, words: s.words });
  let setCounter = 0, proposalCounter = 0, questionCounter = 0;
  const listeners = new Set();
  const emit = (why) => { for (const fn of listeners) fn(why); };

  // ---------------------------------------------------------------- helpers

  const currentGlyph = () => s.font.glyphs[s.glyph];

  /**
   * The glyphs the edit view shows, in order: the text line when one is set, else the glyph
   * in view between its neighbours in font order (what the canvas draws).
   */
  function glyphsInView() {
    const line = (s.line ?? []).filter((n) => s.font.glyphs[n]);
    if (line.length) return line.includes(s.glyph) ? line : [...line, s.glyph];
    const names = Object.keys(s.font.glyphs);
    const i = names.indexOf(s.glyph);
    const prev = names[(i - 1 + names.length) % names.length];
    const next = names[(i + 1) % names.length];
    return [...new Set([prev, s.glyph, next])];
  }

  /**
   * What "these" and "this"/"it" point at, by precedence: the selection (unless the person took it
   * off the message), then the result of the last find while it is highlighted, then the glyphs in
   * view ("these") or the glyph in view ("this", "it"). Something named earlier in the
   * conversation comes last; only the agent can see that.
   */
  function referents() {
    const mName = masterName(s.master);
    const order = ['selection', 'highlighted find result', 'glyphs in view (these) or glyph in view (this, it)', 'something named earlier in the conversation'];
    if (s.selection.size && s.selectionInChat) {
      const targets = [...s.selection].map((id) => `${s.glyph}/${mName}/${id}`);
      const r = { source: 'selection', targets, summary: selectionSummary() };
      return { these: r, this: r, order };
    }
    if (s.highlight?.length && s.lastFind) {
      const glyphs = s.lastFind.glyphIds.map((id) => glyphNameOf(s.font, id)).filter(Boolean);
      const r = { source: 'find', set: s.lastFind.handle, count: s.lastFind.count, glyphs };
      return { these: r, this: r, order };
    }
    return {
      these: { source: 'glyphs in view', glyphs: glyphsInView(), master: mName },
      this: { source: 'glyph in view', glyphs: [s.glyph], master: mName },
      order,
    };
  }

  /** The selection counted by kind: { points, handles, segments, components, paths, total }. */
  function selectionCounts() {
    const c = { nodes: 0, handles: 0, segments: 0, components: 0, paths: 0, other: 0 };
    for (const id of s.selection) {
      const k = { n: 'nodes', h: 'handles', s: 'segments', c: 'components', p: 'paths' }[String(id)[0]] ?? 'other';
      c[k]++;
    }
    return { points: c.nodes + c.handles, ...c, total: s.selection.size };
  }

  /** "16 points selected · n / Light", or null with nothing selected. */
  function selectionSummary() {
    if (!s.selection.size) return null;
    const c = selectionCounts();
    const n = (k, one, many) => (c[k] ? [`${c[k]} ${c[k] === 1 ? one : many}`] : []);
    const parts = [...n('points', 'point', 'points'), ...n('segments', 'segment', 'segments'), ...n('components', 'component', 'components'), ...n('paths', 'path', 'paths'), ...n('other', 'item', 'items')];
    return `${parts.join(', ')} selected · ${s.glyph} / ${masterName(s.master)}`;
  }

  /** Parse a selector; a word the vocabulary does not know is queued before the error goes back. */
  function parseQueued(selector, source) {
    try { return parseSelector(selector, selectorOptions(s.font)); }
    catch (err) {
      if (err?.unknownWord) {
        const { leftover } = vocab.scan(err.unknownWord);
        for (const w of leftover.length ? leftover : [err.unknownWord]) s.words.add(w, { source });
      }
      throw err;
    }
  }
  const masterName = (id) => masterById(s.font, id)?.name ?? id;

  /** Apply the font's rounding setting to a glyph about to be committed. */
  function finish(before, after) {
    const { rounding } = settingsOf(s.font).font;
    return rounding.enabled ? roundChangedLayers(before, after, rounding.grid) : after;
  }

  function replaceGlyph(name, data) {
    s.font = { ...s.font, glyphs: { ...s.font.glyphs, [name]: data }, rev: (s.font.rev ?? 0) + 1 };
  }

  /** Expand a $set handle or an id list into local ids for one glyph and master. */
  function resolveIds(ref, glyphName = s.glyph, masterId = s.master) {
    if (typeof ref === 'string' && ref.startsWith('$')) {
      const set = s.sets.get(ref);
      if (!set) throw new Error(`No result set ${ref}. Sets: ${[...s.sets.keys()].join(', ') || 'none yet'}`);
      ref = set.ids;
    }
    if (ref === undefined || ref === '@selection') return [...s.selection];
    if (typeof ref === 'string') ref = [ref];
    const mName = masterName(masterId);
    return ref
      .map(parseAddress)
      .filter((a) => (a.glyph == null || a.glyph === glyphName) && (a.master == null || a.master === '*' || a.master === mName || a.master === masterId))
      .map((a) => a.id ?? a.path);
  }

  /**
   * Normalize edit steps: local ids in the arguments, and the glyph and master a
   * full address names (n/Bold/p1/n4). A step with no glyph keeps none: it runs
   * on the glyph the edit created last, else the edit's default glyph.
   */
  function normalizeSteps(steps) {
    return steps.map((step) => {
      const args = step.args ?? {};
      const first = [args.ids?.[0], args.segments?.[0], args.id, args.segment, args.path]
        .find((x) => typeof x === 'string' && x.includes('/'));
      const addr = first ? parseAddress(first) : null;
      const glyph = step.glyph ?? addr?.glyph ?? undefined;
      let master = step.master ? resolveTarget(s.font, step.master) ?? step.master : undefined;
      if (!master && addr?.master && addr.master !== '*') master = resolveTarget(s.font, addr.master) ?? undefined;
      const allMasters = step.allMasters ?? (addr?.master === '*' ? true : undefined);
      const out = { op: step.op, args: registry.has(step.op) && registry.get(step.op).scope === 'font' ? args : localizeArgs(args) };
      if (glyph !== undefined) out.glyph = glyph;
      if (master !== undefined) out.master = master;
      if (allMasters !== undefined) out.allMasters = allMasters;
      // Drawing one master at a time: an addPath that names its master adds the path there only.
      else if (step.op === 'addPath' && step.master) out.allMasters = false;
      return out;
    });
  }

  /** The glyphs that differ between two fonts, by identity: { before, after } with undefined for absent. */
  function diffGlyphs(a, b) {
    const before = {}, after = {};
    for (const name of new Set([...Object.keys(a.glyphs), ...Object.keys(b.glyphs)])) {
      if (a.glyphs[name] === b.glyphs[name]) continue;
      before[name] = a.glyphs[name];
      after[name] = b.glyphs[name];
    }
    return { before, after };
  }

  /**
   * The glyph pairs whose kerning an edit changes, per master: { pairs: n, masters: { Bold: [{ pair, before, after }] } },
   * or null when no master's groups or pairs changed.
   */
  function kerningPreview(beforeMasters, afterMasters) {
    if (beforeMasters === afterMasters) return null;
    const out = {};
    let pairs = 0;
    for (const m of afterMasters) {
      const was = beforeMasters.find((x) => x.id === m.id);
      if (!was || (was.groups === m.groups && was.kerning === m.kerning)) continue;
      const changes = kerningChanges(was, m);
      if (changes.length) { out[m.name] = changes; pairs += changes.length; }
    }
    return { pairs, masters: out };
  }

  /** Set, add or (with undefined) remove glyphs as one font revision; order sets the glyph order. */
  function applyGlyphChanges(changes, order, masters) {
    const glyphs = { ...s.font.glyphs };
    for (const [name, g] of Object.entries(changes)) {
      if (g === undefined) delete glyphs[name];
      else glyphs[name] = g;
    }
    let ordered = glyphs;
    if (order) {
      ordered = {};
      for (const name of order) if (name in glyphs) ordered[name] = glyphs[name];
      for (const name of Object.keys(glyphs)) if (!(name in ordered)) ordered[name] = glyphs[name];
    }
    s.font = { ...s.font, glyphs: ordered, ...(masters ? { masters } : {}), rev: (s.font.rev ?? 0) + 1 };
    ensureGlyphIds(s.font); // a glyph an edit created gets its id here, not in the op, so ops stay deterministic
  }

  /**
   * Component placements that `changes` would break (a missing base or a loop) and
   * that are not broken already, so an older defect in the font never blocks an edit.
   */
  function newlyBrokenComponents(changes) {
    if (!Object.keys(changes).length) return [];
    const glyphs = { ...s.font.glyphs };
    for (const [name, g] of Object.entries(changes)) {
      if (g === undefined) delete glyphs[name];
      else glyphs[name] = g;
    }
    const candidate = { ...s.font, glyphs };
    // The changed glyphs, and every glyph that places one of them.
    const hosts = new Set(Object.keys(changes).filter((n) => glyphs[n]));
    for (const g of Object.values(glyphs)) {
      if (Object.values(g.layers).some((l) => l.components?.some((c) => c.base in changes))) hosts.add(g.name);
    }
    const idOf = (font, name) => font.glyphs[name]?.id ?? name;
    const key = (font, b) => [idOf(font, b.host), b.master, b.placement, b.base, b.reason].join('|');
    const ids = new Set([...hosts].map((n) => idOf(candidate, n)));
    const was = Object.keys(s.font.glyphs).filter((n) => ids.has(idOf(s.font, n)) || hosts.has(n));
    const before = new Set(brokenComponents(s.font, was).map((b) => key(s.font, b)));
    return brokenComponents(candidate, [...hosts]).filter((b) => !before.has(key(candidate, b)));
  }

  /** The error commit throws for a partial accept that would break components. */
  function componentRefusal(p, broken, inProposal, changes) {
    const masterName = (id) => masterById(s.font, id)?.name ?? id;
    const required = [...new Set(broken.flatMap((b) => [b.base, b.host]))]
      .filter((n) => inProposal.has(n) && !(n in changes));
    const byPlacement = new Map();
    for (const b of broken) {
      const k = `${b.host}|${b.placement}|${b.base}|${b.reason}`;
      if (!byPlacement.has(k)) byPlacement.set(k, { ...b, masters: [] });
      byPlacement.get(k).masters.push(masterName(b.master));
    }
    const list = (xs) => (xs.length > 1 ? `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}` : xs[0]);
    const lines = [...byPlacement.values()].map((b) => (b.reason === 'cycle'
      ? `${b.host} would place ${b.base} (${b.placement}) in a loop in ${list(b.masters)}.`
      : `${b.host} uses ${b.base} (${b.placement}) in ${list(b.masters)}, which this selection leaves out.`));
    const fix = required.length ? ` Include ${list(required)} to keep the new component, or revise your selection.` : ' Revise your selection.';
    const err = new Error(`${p.id} was not accepted. ${lines.join(' ')}${fix} ${p.id} is still open.`);
    Object.assign(err, { code: 'component-broken', proposal: p.id, broken: [...byPlacement.values()], required });
    return err;
  }

  /**
   * The font fields that master and designspace operations change (src/ops/master.js,
   * src/ops/designspace.js): a first slice of #60's typed project changes. A proposal and an
   * undo entry carry their before and after next to the glyph changes, as one step.
   */
  // font.masters is carried by the edit's masters record (with kerning, which lives on the masters).
  const META_KEYS = ['defaultMaster', 'designspace'];
  function metaDiff(a, b) {
    const keys = META_KEYS.filter((k) => a[k] !== b[k]);
    if (!keys.length) return null;
    const pick = (f) => Object.fromEntries(keys.map((k) => [k, f[k]]));
    return { keys, before: pick(a), after: pick(b) };
  }
  const metaStale = (meta) => !!meta && meta.keys.some((k) => s.font[k] !== meta.before[k]);
  function applyMeta(values) {
    s.font = { ...s.font, ...values, rev: (s.font.rev ?? 0) + 1 };
    for (const k of Object.keys(values)) if (values[k] === undefined) delete s.font[k];
  }
  /** After masters change (a master added, deleted, undone), keep the view on a master that exists. */
  function keepMasterInView() {
    if (!masterById(s.font, s.master)) s.master = s.font.masters.find((m) => m.id === s.font.defaultMaster)?.id ?? s.font.masters[0].id;
  }

  /**
   * Masters, axes and instances with their ids, for context: only when the font has more than one
   * master or any axis, so a single-master font's context stays short.
   */
  function designspaceContext() {
    const axes = axesOf(s.font);
    if (s.font.masters.length < 2 && !axes.length) return {};
    const def = defaultMasterOf(s.font);
    return {
      designspace: {
        unitsPerEm: s.font.unitsPerEm ?? 1000,
        defaultMaster: def.id,
        masters: s.font.masters.map((m) => ({ id: m.id, name: m.name, location: m.location ?? {}, metrics: m.metrics ?? {}, ...(m.zones ? { zones: m.zones } : {}) })),
        axes: axes.map((a) => ({ id: a.id, tag: a.tag, name: a.name, user: [a.minimum, a.default, a.maximum], ...(axisMap(a).length ? { map: axisMap(a) } : {}), ...(a.hidden ? { hidden: true } : {}) })),
        instances: (s.font.designspace?.instances ?? []).map((i) => (i.unsupported ? { id: i.id, styleName: i.styleName, keptAsWritten: i.unsupported }
          : { id: i.id, styleName: i.styleName, design: instanceLocation(s.font, i, axes), ...(i.linkedMaster ? { linkedMaster: i.linkedMaster } : {}) })),
      },
    };
  }

  /** Keep the view on a glyph that exists; returns true when the glyph in view changed. */
  function ensureView(prefer, { beforeId = null } = {}) {
    const before = s.glyph;
    if (prefer && s.font.glyphs[prefer]) s.glyph = prefer;
    if (!s.font.glyphs[s.glyph]) s.glyph = Object.keys(s.font.glyphs)[0];
    if (s.glyph === before) return false;
    // The same glyph under a new name (a rename, or undoing one) keeps its selection and highlight.
    if (!beforeId || glyphIdOf(s.font, s.glyph) !== beforeId) { s.selection.clear(); s.highlight = null; }
    return true;
  }

  function summarizeWarnings(warnings) {
    const seen = new Set();
    return warnings.filter((w) => {
      const key = `${w.code}|${w.message}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }

  // ---------------------------------------------------------------- tools

  const tools = {
    /** Current font, glyph, master, selection and open proposals. Read-only. */
    context() {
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
        selection: [...s.selection],
        ...(s.selection.size && !s.selectionInChat ? { selectionLeftOutOfChat: true } : {}),
        referents: referents(),
        sets: Object.fromEntries([...s.sets].map(([k, v]) => [k, v.count])),
        proposals: [
          ...[...s.proposals.values()].map((p) => ({ id: p.id, why: p.why, glyphs: Object.keys(p.after), ...(p.meta || p.masters ? { changes: [...(p.masters ? ['masters'] : []), ...(p.meta?.keys ?? [])] } : {}) })),
          ...[...s.exports.values()].map((p) => (p.kind === 'skill' ? { id: p.id, why: p.why, skill: p.name, action: p.action } : { id: p.id, why: p.why, export: p.format })),
        ],
        canUndo: s.undoStack.length > 0,
        ...(s.questions.size ? { questions: [...s.questions.values()].map((q) => ({ id: q.id, question: q.question, status: q.status, ...(q.answer ? { answer: q.answer.text } : {}) })) } : {}),
      };
    },

    /** Run a selector; store the matches as a named set; highlight them. Read-only. */
    async find(selector, { name, inPool = true } = {}) {
      const ctx = { glyph: s.glyph, master: s.master };
      const sel = parseQueued(selector, 'find');
      const fontWide = !sel.glyphs.current;
      const result = fontWide && inPool && s.pool ? await findInPool(s.pool, s.font, sel, ctx) : findSync(s.font, sel, ctx);
      const handle = name ?? `$c${++setCounter}`;
      s.sets.set(handle, result);
      highlightSet(handle);
      const names = [...new Set(result.ids.map((a) => parseAddress(a).glyph).filter(Boolean))];
      s.lastFind = { handle, count: result.count, glyphIds: names.map((n) => glyphIdOf(s.font, n)).filter(Boolean) };
      s.log.push({ tool: 'find', selector: String(selector), handle, count: result.count });
      emit('find');
      const { ids, parsed, ...concise } = result;
      return { handle, ...concise, ranIn: fontWide && inPool && s.pool ? 'workers' : 'main thread' };
    },

    /** Details for ids or a set handle: coordinates, types, angles, tensions. Read-only. */
    inspect(ref = '@selection', { full = false } = {}) {
      const out = [];
      const addrs = typeof ref === 'string' && ref.startsWith('$') ? s.sets.get(ref)?.ids ?? [] : null;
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
     */
    measure(prop, ref = '@selection') {
      const m = measures[vocab.resolve(prop, { expect: 'property' }) ?? prop];
      if (!m) throw new Error(`Unknown measure ${prop}. Measures: ${Object.keys(measures).join(', ')}`);
      let list = ref;
      if (typeof list === 'string' && list.startsWith('$')) {
        const set = s.sets.get(list);
        if (!set) throw new Error(`No result set ${list}. Sets: ${[...s.sets.keys()].join(', ') || 'none yet'}`);
        list = set.ids;
      }
      if (list === undefined || list === '@selection') list = [...s.selection];
      if (typeof list === 'string') list = [list];
      const addrs = list.map(parseAddress);
      const glyphs = [...new Set(addrs.map((a) => a.glyph ?? s.glyph))];
      if (glyphs.length > 1) throw new Error(`measure: one glyph at a time; these name ${glyphs.join(', ')}. Measure each glyph's ids separately.`);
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
     * Spacing metrics of any glyphs, per master (read-only): advance width, left and right
     * sidebearings and the outline's bounds. glyphs: names, "all", or none for the glyph in view.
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
        if (!mm) throw new Error(`No master ${master}. Masters: ${s.font.masters.map((x) => x.name).join(', ')}`);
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
        const r = /** @type {any} */ (tools.edit(steps, { why: why || 'Refresh spacing links' }));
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
        if (!mm) throw new Error(`No master ${master}. Masters: ${s.font.masters.map((x) => x.name).join(', ')}`);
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
      const named = at === undefined || at === null || at === '' ? [...s.font.masters.map((m) => m.name), ...instances.map((i) => i.styleName)]
        : at === 'instances' ? instances.map((i) => i.styleName)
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
        note: 'Locations are user coordinates. areaRatio is a contour\'s area over its smallest master area: near 0 means it collapses there although every master draws it.',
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
      if (!s.font.glyphs[glyphName]) throw new Error(`No glyph ${glyphName}. Glyphs: ${Object.keys(s.font.glyphs).join(', ')}`);
      const r = correspondence(s.font, glyphName, { reference });
      const count = r.masters.reduce((n, m) => n + m.findings.length, 0);
      return { ...r, count, note: count ? 'Repairs run in the named master only and are not applied here; the other masters stay as they are.' : 'Every master pairs its points with the reference as drawn.' };
    },

    /**
     * Counters and stems of a glyph in every master, found from its geometry (L1, read-only).
     * Sides and paths come back as stable addresses. horizontal: true also returns horizontal
     * pairs such as crossbars. Overlapping strokes are read as drawn, not merged.
     * Endings are inferred square stroke ends; endingTags are the designer's confirmed ones.
     * tag: true proposes the inferred endings as the glyph's tags (tagEndings), which only the
     * designer can accept; nothing else changes.
     */
    anatomy(glyphName = s.glyph, { horizontal = false, tag = false, why } = {}) {
      const g = s.font.glyphs[glyphName];
      if (!g) throw new Error(`No glyph ${glyphName}`);
      if (tag) {
        const found = inferredEndings(g);
        const r = tools.edit([{ op: 'tagEndings', args: { glyph: g.name, endings: found.map((e) => ({ segment: e.segment })) } }], {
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

    /**
     * A list of L0 steps on ids. Applies directly as one undo step when it touches
     * reviewThreshold glyphs or fewer; otherwise, or with propose: true, it returns a
     * proposal and nothing changes until commit.
     */
    edit(steps, { why = '', glyph, master, allMasters, propose = false, proposeReason } = {}) {
      if (!Array.isArray(steps)) steps = [steps];
      // Baking needs the font's units per em, treatment defaults and master names.
      steps = steps.map((st) => (st.op === 'bakeTreatments' && !st.args?.env ? { ...st, args: { ...st.args, env: bakeEnv() } } : st));
      for (const st of steps) registry.get(st.op); // an unknown operation fails before anything runs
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
      const id = `$p${++proposalCounter}`;
      const proposal = {
        id, why: why || describeSteps(steps), steps: normalized, master: m, allMasters, defaultGlyph,
        hasFontOps: normalized.some((st) => registry.get(st.op).scope === 'font'),
        // A restore puts back stored coordinates as they were, and a duplicated master copies them: rounding would change them.
        exact: normalized.every((st) => st.op === 'restoreGlyphs' || ['master', 'designspace'].includes(registry.get(st.op).namespace)),
        meta: metaDiff(s.font, r.font),
        before, after, order: Object.keys(r.font.glyphs), created: r.created, renamed: r.renamed,
        warnings: summarizeWarnings(warnings), fontRev: s.font.rev,
        // Kerning groups and pairs live on the masters: the edit carries the masters before and after.
        masters: r.font.masters !== s.font.masters ? { before: s.font.masters, after: r.font.masters } : null,
        kerning: kerningPreview(s.font.masters, r.font.masters),
      };
      const agent = settingsOf(s.font).agent;
      const limit = agent.reviewThreshold.glyphs;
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
      if (r.results?.length) extra.results = r.results.filter((x) => ['master', 'designspace'].includes(registry.get(x.op).namespace));
      if (!extra.results?.length) delete extra.results;
      if (proposal.meta && proposal.masters) extra.changes = ['masters', ...proposal.meta.keys];
      else if (proposal.meta) extra.changes = proposal.meta.keys;
      if (proposal.kerning) extra.kerning = kerningSummary(proposal.kerning);
      if (!propose && glyphCount <= limit && pairCount <= limit) {
        s.proposals.set(id, proposal);
        s.log.push({ tool: 'edit', proposal: id, steps, why: proposal.why, direct: true });
        const c = tools.commit(id);
        return { applied: true, why: proposal.why, glyphs: c.accepted, ...extra, stale: c.stale, steps: steps.length, undoLabel: c.undoLabel, glyphInView: s.glyph, warnings: warningText };
      }
      s.proposals.set(id, proposal);
      s.log.push({ tool: 'edit', proposal: id, steps, why: proposal.why });
      emit('proposal');
      const reason = tags ? 'anatomy tags are confirmed by the designer, once per glyph'
        : listed ? `${listed.op} always asks for review` : proposeReason ?? (propose ? 'asked to propose' : glyphCount > limit ? `touches ${glyphCount} glyphs, more than ${limit}` : `changes ${pairCount} kerning pairs, more than ${limit}`);
      return {
        proposal: id, reason, why: proposal.why, glyphs: Object.keys(after), ...extra, steps: steps.length, warnings: warningText,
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
      for (const [gname, wanted] of byGlyph) {
        const g = s.font.glyphs[gname];
        const existing = masterIds.flatMap((mid) => g.layers[mid]?.treatments ?? []);
        const taken = new Set(existing.map((t) => t.id));
        let n = 0;
        const nextId = () => { do n++; while (taken.has(`t${n}`)); taken.add(`t${n}`); return `t${n}`; };
        // A target that already carries this treatment keeps its id; its params are replaced.
        const reuse = (tg) => existing.find((t) => t.type === type && targetId(t.target) === targetId(tg))?.id;
        let fresh = [...wanted.values()].map((tg) => ({ id: reuse(tg) ?? nextId(), type, target: tg, params: { ...params } }));
        // Dry-run in every master; drop targets that fail anywhere, then run again
        // so neighbours are judged without them.
        for (let round = 0; round < 3 && fresh.length; round++) {
          const fail = new Map();
          for (const mid of masterIds) {
            const layer = g.layers[mid];
            if (!layer) continue;
            const hyp = { ...layer, treatments: [...(layer.treatments ?? []).filter((t) => !fresh.some((f) => f.type === t.type && targetId(f.target) === targetId(t.target))), ...fresh] };
            const r = liveLayer(hyp, treatmentEnv(s.font, mid));
            for (const sk of r.skipped) if (fresh.some((f) => f.id === sk.id) && !fail.has(sk.id)) fail.set(sk.id, `${masterName(mid)}: ${sk.reason}`);
          }
          if (!fail.size) break;
          for (const f of fresh) if (fail.has(f.id)) skipped.push({ glyph: gname, target: targetId(f.target), reason: fail.get(f.id) });
          fresh = fresh.filter((f) => !fail.has(f.id));
        }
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
      };
      if (!steps.length) {
        s.log.push({ tool: 'apply', treatment: type, placed: 0, skipped: skipped.length });
        return { ...summary, applied: false, note: skipped.length ? 'every target was skipped; see skipped for the reasons' : 'no targets matched' };
      }
      const label = why ?? (profile ? `Corner component ${profile.name} on ${count} corner${count === 1 ? '' : 's'}` : ending
        ? `Serifs ${fmtLength(effective.thickness)} thick reaching ${fmtLength(effective.extend)}${effective.bracket ? `, bracket ${fmtLength(effective.bracket)}` : ''} on ${count} ending${count === 1 ? '' : 's'}`
        : `${T.label ?? 'Ink traps'} at ${fmtLength(effective.depth)} deep on ${count} inside corner${count === 1 ? '' : 's'}`);
      const bakeJunctions = mode === 'bake' && inkedAny;
      const r = tools.edit(steps, {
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
          eligible: t.eligible, ...(t.stale ? { stale: true } : {}), placed: placedOf(t.placed),
        })),
      };
    },

    /**
     * Change some params of placed treatments and keep everything else (set merges into their
     * overrides; clear removes overrides so the font default applies again). refs: treatment
     * ids (t1), target ids (nx4x7) or addresses (T/Light/nx4x7) in the glyph. Every master is
     * evaluated first: if a placement would not be drawn in any master, nothing changes and the
     * answer names the master and the reason. preview: true returns the same report with an
     * open proposal (the canvas shows its ghost) to accept or reject. Otherwise one undo step.
     * @param {string | string[]} refs
     * @param {{ set?: Record<string, any>, clear?: string[], glyph?: string, preview?: boolean, why?: string }} [o]
     */
    tune(refs, { set = {}, clear = [], glyph, preview = false, why } = {}) {
      const list = (Array.isArray(refs) ? refs : String(refs ?? '').split(/[\s,]+/)).filter(Boolean);
      if (!list.length) throw new Error('tune: name the treatments to change, such as tune t1 --depth 40 (cuts lists them)');
      if (!Object.keys(set).length && !clear.length) throw new Error('tune: set or clear at least one param, such as --depth 40 or --clear aperture');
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
            const before = liveLayer(layer, env);
            const hyp = { ...layer, treatments: layer.treatments.map((t) => (t.id === id ? { ...t, params } : t)) };
            const after = liveLayer(hyp, env);
            const done = after.applied.find((a) => a.id === id);
            const wasDrawn = before.applied.some((a) => a.id === id);
            if (JSON.stringify(after.layer.paths) !== JSON.stringify(before.layer.paths)) affected.add(`${gname}/${m.name}`);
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
      if (rejected) {
        s.log.push({ tool: 'tune', refs: list, set, clear, result: 'rejected' });
        return { applied: false, rejected: true, ...report, note: 'Nothing changed: every placement must still be drawn in every master. Change the value for the masters named (a length can be per master, such as { Light: 20, Bold: 40 }) or pick other targets.' };
      }
      const what = [...Object.entries(set).map(([k, v]) => `${k} ${fmtLength(v)}`), ...clear.map((k) => `${k} back to the default`)].join(', ');
      const label = why ?? `Tune ${placements.map((p) => `${p.glyph} ${p.id}`).join(', ')}: ${what}`;
      const opts = { why: label, propose: preview, proposeReason: preview ? 'a preview: accept it to keep the change, reject it to leave everything as it was' : undefined };
      const r = /** @type {any} */ (tools.edit(steps, /** @type {any} */ (opts)));
      s.log.push({ tool: 'tune', refs: list, set, clear, result: r.proposal ?? 'applied' });
      return { ...r, ...report };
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
      const r = tools.edit(ready.flatMap((p) => p.steps), { why: why || `Build ${ready.map((p) => p.target).join(', ')} from components`, propose });
      return { recipes: shown, ready: ready.length, blocked: plans.length - ready.length, built: ready.map((p) => p.target), ...r };
    },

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
      const r = tools.edit(steps, { why: label, glyph: name, propose });
      s.log.push({ tool: 'draw', glyph: name, skeleton: skeleton ? 'given' : 'built-in' });
      return { ...r, glyph: name, skeleton: skeleton ? 'given' : 'built-in', measurements: compiled.report, measuredOn: compiled.from, assumed: compiled.assumed };
    },

    /** Code mode runs in a fresh worker; not in this prototype yet. */
    script() {
      throw new Error('script: code mode is not implemented in this prototype yet.');
    },

    /** SVG of the current glyph or a proposal's after state, for the model to look at. Read-only. */
    render(ref) {
      const p = typeof ref === 'string' && s.proposals.get(ref);
      const g = p ? Object.values(p.after).find(Boolean) ?? currentGlyph() : currentGlyph();
      const m = masterById(s.font, s.master);
      return layerToSVG(inkOf(g.layers[s.master], s.master).layer, { metrics: m.metrics });
    },

    /** Checks on the current glyph or a proposal. Read-only. */
    check(ref) {
      const p = typeof ref === 'string' && s.proposals.get(ref);
      const glyphs = p ? Object.values(p.after).filter(Boolean) : [currentGlyph()];
      return glyphs.flatMap((g) => [
        ...checkGlyph(g).map((w) => ({ glyph: g.name, master: masterName(w.master), code: w.code, message: w.message })),
        ...Object.entries(g.layers).flatMap(([mid, layer]) => liveOf(layer, mid).skipped.map((sk) => ({
          glyph: g.name, master: masterName(mid), code: 'treatmentSkipped', message: `${sk.id} at ${sk.target} is not drawn: ${sk.reason}`,
        }))),
      ]);
    },

    /**
     * Accept a proposal (whole or by glyph), or reject it. Changes the font.
     * byPerson: the person's own accept (a button or the CLI's accept), which anatomy tags need.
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
      if ((p.meta || masterSetChanged) && !reject && (glyphs || exceptGlyphs)) throw new Error(`${p.id} changes the masters or the designspace; accept or reject it whole, since a part of it would leave glyphs without a layer in a master`);
      if (p.personOnly && !reject && !byPerson) {
        throw new Error(`${p.id} tags stroke endings, which the designer confirms. They accept it with the Confirm button or the command "accept ${p.id}"; commit cannot. Ask them to check the tags.`);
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
      const renamed = Object.keys(renamedSince).length > 0;
      const moved = renamed ? names : names.filter((name) => s.font.glyphs[name] !== p.before[name]);
      // Kerning or masters changed since the proposal was made: run the edit again on the masters as they are now.
      const mastersMoved = !!p.masters && s.font.masters !== p.masters.before;
      if ((moved.length && (p.hasFontOps || renamed)) || mastersMoved || metaStale(p.meta)) {
        // The font changed while the proposal was open: run the whole edit again on it,
        // with the glyphs it names followed to their current names.
        const steps = renamed ? p.steps.map((st) => (st.glyph ? { ...st, glyph: follow(st.glyph) } : st)) : p.steps;
        try {
          const r = runStepsOnFont(registry, s.font, p.master, steps, { allMasters: p.allMasters, defaultGlyph: follow(p.defaultGlyph) });
          after = diffGlyphs(s.font, r.font).after;
          order = Object.keys(r.font.glyphs);
          mastersAfter = r.font.masters !== s.font.masters ? r.font.masters : null;
          meta = metaDiff(s.font, r.font);
        } catch {
          stale.push(...names, ...(p.masters ? [p.meta ? '(masters)' : 'kerning'] : []), ...(p.meta ? p.meta.keys.map((k) => `(${k})`) : []));
          names = []; mastersAfter = null; meta = null;
        }
      } else if (moved.length) {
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
        applyGlyphChanges(changes, order, mastersAfter);
        if (meta) { applyMeta(meta.after); entry.meta = meta; }
        keepMasterInView();
        const orderAfter = Object.keys(s.font.glyphs);
        if (orderBefore.join('\n') !== orderAfter.join('\n')) entry.order = { before: orderBefore, after: orderAfter };
        s.undoStack.push(entry); s.redoStack = [];
      }
      // Show the glyph the edit created; follow a rename of the glyph in view.
      const made = (p.created ?? []).filter((n) => s.font.glyphs[n]).pop();
      const viewChanged = ensureView(made ?? p.renamed?.[s.glyph], { beforeId: viewId });
      pruneSelection();
      s.log.push({ tool: 'commit', proposal: p.id, accepted });
      emit('commit');
      if (viewChanged || entry.order || entry.meta || entry.masters) emit('glyph');
      return { accepted, stale, undoLabel: p.why, kerningChanged: !!entry.masters, changed: [...(entry.masters && entry.meta ? ['masters'] : []), ...(entry.meta?.keys ?? [])] };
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
        applyGlyphChanges(changes, entry.order?.[action === 'undo' ? 'before' : 'after'], entry.masters?.[action === 'undo' ? 'before' : 'after']);
        if (entry.meta) applyMeta(entry.meta[action === 'undo' ? 'before' : 'after']);
        keepMasterInView();
        to.push(entry);
        // A glyph that reappears (undoing a rename or a delete, redoing a create) comes into view.
        const appeared = Object.keys(changes).filter((n) => changes[n] && !had.has(n));
        const viewChanged = ensureView(appeared.length === 1 && (!s.font.glyphs[s.glyph] || action === 'redo') ? appeared[0] : undefined, { beforeId: viewId });
        pruneSelection();
        emit('history');
        if (viewChanged || entry.order || entry.meta) emit('glyph');
        return { [action]: entry.label };
      }
      return { undo: s.undoStack.map((e) => e.label), redo: s.redoStack.map((e) => e.label) };
    },

    /**
     * The project's files, through the files service the page or a test attached:
     * { action: save | list | open | export | checkpoint | checkpoints | restore, ... }.
     * An export from here is always a proposal; only the person accepts it.
     * @param {{ action?: string, project?: string, discard?: boolean, format?: string, name?: string, why?: string, only?: string, keepOverlaps?: boolean, omitSkipped?: boolean }} [req]
     */
    async project({ action, project, discard, format = 'zip', name, why, only, keepOverlaps, omitSkipped } = {}) {
      const f = api.files;
      if (!f) throw new Error('project: no project store is attached to this session.');
      // Dropping unsaved changes cannot be undone, so it is the person's step, like accepting an export.
      if (discard) throw new Error(`project: the agent cannot drop unsaved changes. Save first (action save), or ask the person to run "open ${project ?? 'NAME'} --discard".`);
      switch (action) {
        case 'save': return f.save();
        case 'list': return f.list();
        case 'open': return f.open({ project });
        case 'export': return f.export({ format, propose: true, only, keepOverlaps, omitSkipped });
        case 'checkpoint': return f.checkpoint({ name, why });
        case 'checkpoints': return f.checkpoints();
        case 'restore': return f.restore({ checkpoint: name });
        default: throw new Error(`project: action is save, list, open, export, checkpoint, checkpoints or restore, not ${action}`);
      }
    },

    /**
     * Saved proof samples and comparison with a built font, through the files
     * service: { action: list | save | recall | next | prev | cancel | compare, ... }.
     * View state only; nothing here is an undo step.
     * @param {{ action?: string, name?: string, text?: string, size?: number, group?: string, at?: string, build?: string }} [input]
     */
    async sample({ action = 'list', name, text, size, group, at, build } = {}) {
      const f = api.files;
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
        default: throw new Error(`sample: action is list, save, recall, next, prev, cancel or compare, not ${action}${action === 'delete' ? '; deleting a saved sample is the designer\'s own step (sample delete NAME)' : ''}`);
      }
    },

    /**
     * Skills (src/skills): with a name, the skill's text (steps, rules, the tools it allows);
     * with a query, the skills that match it; with neither, every skill. Read-only. The chat
     * makes a loaded skill active for the rest of the request (src/agent/chat.js).
     */
    skill(name, { query } = {}) {
      const set = s.skills;
      if (name) {
        const k = set.get(name);
        if (!k) {
          const near = set.match(String(name).replace(/-/g, ' ')).slice(0, 3).map((x) => x.name);
          throw new Error(`No skill called "${name}".${near.length ? ` Did you mean ${near.join(', ')}?` : ''} Skills: ${set.list().map((x) => x.name).join(', ') || 'none'}.`);
        }
        return skillText(k);
      }
      const list = query ? set.match(query) : set.list();
      const out = { count: list.length, skills: list.map(({ name: n, description, tags, triggers, tools: tl, ops, effect, source, overrides }) => ({ name: n, description, tags, triggers, tools: tl, ...(ops.length ? { ops } : {}), effect, source, ...(overrides ? { overrides } : {}) })) };
      if (!query && (set.problems.length || set.warnings.length)) out.problems = [...set.problems, ...set.warnings];
      return out;
    },

    /**
     * Write a project skill (.stemma/skills/<name>.md), always as a proposal the
     * person accepts (files.accept): the agent never makes its own instructions
     * active. draft and check are read-only.
     *   draft [name]          the format, the tools and operations, the skills, and the record of
     *                          this session's work; with a name, that skill's current text
     *   check { text }        validate a draft as a save would
     *   create|update { text, why }   delete { name, why }   hold a proposal ($pN)
     */
    writeSkill(action, { text, name, why } = {}) {
      const set = s.skills;
      const projectFile = (n) => s.projectSkills.find((f) => f.path.replace(/^.*\//, '') === `${n}.md`) ?? null;
      if (action === 'draft') return skillDraft(name);
      if (action === 'check') {
        if (typeof text !== 'string' || !text.trim()) throw new Error('writeSkill check: give text, the whole skill file (frontmatter and body).');
        const r = checkWrittenSkill(text, { words: s.words });
        if (r.problems.length) throw new Error(`The skill has ${r.problems.length} problem${r.problems.length === 1 ? '' : 's'}:\n- ${r.problems.join('\n- ')}`);
        const { body, ...rec } = r.record;
        return { ok: true, ...rec, bodyChars: body.length, existing: set.get(rec.name)?.source ?? null, warnings: r.warnings };
      }
      if (!['create', 'update', 'delete'].includes(action)) throw new Error(`writeSkill: action is draft, check, create, update or delete, not ${action}`);
      if (!why || !String(why).trim()) throw new Error(`writeSkill ${action}: give why, one line in the designer's words; it labels the proposal.`);
      let rec = null, skillName = name;
      if (action !== 'delete') {
        if (typeof text !== 'string' || !text.trim()) throw new Error(`writeSkill ${action}: give text, the whole skill file (frontmatter and body).`);
        const r = checkWrittenSkill(text, { words: s.words });
        if (r.problems.length) throw new Error(`Nothing was proposed. The skill has ${r.problems.length} problem${r.problems.length === 1 ? '' : 's'}:\n- ${r.problems.join('\n- ')}`);
        rec = r.record;
        skillName = rec.name;
      } else if (!skillName) throw new Error('writeSkill delete: give name, the project skill to delete.');
      const file = projectFile(skillName);
      const builtIn = set.get(skillName)?.source === 'built-in' || set.get(skillName)?.overrides === 'built-in';
      if (action === 'create' && file) throw new Error(`There is already a project skill called ${skillName}. Use update to change it, or pick another name.`);
      if (action === 'create' && builtIn) throw new Error(`${skillName} is a built-in skill. Use update to replace it with a project copy, or pick another name.`);
      if (action === 'update' && !file && !builtIn) throw new Error(`No skill called ${skillName} to update. Use create. Skills: ${set.list().map((k) => k.name).join(', ')}.`);
      if (action === 'delete' && !file) throw new Error(builtIn ? `${skillName} is a built-in skill; only project skills can be deleted. Update it to replace it with a project copy.` : `No project skill called ${skillName}. Project skills: ${s.projectSkills.map((f) => f.path.replace(/^.*\//, '').replace(/\.md$/, '')).join(', ') || 'none'}.`);
      const other = [...s.exports.values()].find((p) => p.kind === 'skill' && p.name === skillName);
      const before = file?.text ?? (action === 'update' ? builtinText(skillName) : null);
      const newText = action === 'delete' ? null : (text.endsWith('\n') ? text : `${text}\n`);
      const replaces = file ? 'project' : builtIn ? 'built-in' : null;
      const id = `$p${++proposalCounter}`;
      const p = {
        id, kind: 'skill', action, name: skillName, path: `skills/${skillName}.md`, why: String(why).trim(),
        text: newText, before, baseHash: textHash(file?.text ?? null), replaces,
        record: rec ? { description: rec.description, tags: rec.tags, tools: rec.tools, ops: rec.ops, effect: rec.effect, scope: rec.scope, triggers: rec.triggers } : null,
        lines: lineChanges(before, newText ?? ''),
        diff: action === 'update' ? lineDiff(before, newText) : null,
        notes: [
          ...(other ? [`${other.id} also changes ${skillName}; accepting one makes the other stale.`] : []),
          ...(action === 'delete' && builtIn ? [`Deleting this project copy brings back the built-in ${skillName}.`] : []),
          ...(action === 'update' && !file ? [`This project copy will replace the built-in ${skillName} in this project.`] : []),
        ],
      };
      s.exports.set(id, p);
      s.log.push({ tool: 'writeSkill', proposal: id, action, name: skillName });
      emit('proposal');
      return {
        proposal: id, action, name: skillName, why: p.why, replaces, ...(p.record ?? {}), lines: p.lines,
        ...(p.notes.length ? { notes: p.notes } : {}),
        accept: `Only the designer can save it: the Save skill button, or accept ${id}. It is not active until then.`,
      };
    },

    /**
     * Ask the person a question with choices, and wait for their answer. Nothing changes in the font.
     *   question   one line
     *   choices    2 to 6 short labels; with variants, one per variant (default A, B, C, D)
     *   at         point addresses the question is about (n/Bold/n19): numbered on the canvas;
     *              with one address per choice, label i marks choice i
     *   fields     editable values the person can change before answering: { Depth: '0.6stem' }
     *   variants   2 to 4 open proposal handles ($p2 ...): the question becomes a thread on the
     *              canvas with the variants side by side; answering accepts the chosen one and
     *              rejects the rest
     * The answer arrives as the person's next message.
     * @param {{ question?: string, choices?: string[] | string, at?: string[] | string, fields?: Record<string, string | number>, variants?: string[] | string }} [input]
     */
    ask({ question, choices, at, fields, variants } = {}) {
      if (typeof question !== 'string' || !question.trim()) throw new Error('ask: give question, one line.');
      const vs = variants == null ? [] : Array.isArray(variants) ? variants : [variants];
      if (vs.length && (vs.length < 2 || vs.length > 4)) throw new Error(`ask: give 2 to 4 variants, not ${vs.length}.`);
      for (const v of vs) if (!s.proposals.has(v)) throw new Error(`ask: ${v} is not an open proposal. Make each variant with propose (or apply/edit with propose: true) first.`);
      let cs = choices == null ? [] : Array.isArray(choices) ? choices.map(String) : [String(choices)];
      if (vs.length && !cs.length) cs = vs.map((v, i) => `${'ABCD'[i]} · ${s.proposals.get(v).why ?? v}`);
      if (vs.length && cs.length !== vs.length) throw new Error(`ask: ${cs.length} choices for ${vs.length} variants; give one choice per variant, or none.`);
      if (cs.length < 2 || cs.length > 6) throw new Error(`ask: give 2 to 6 choices, not ${cs.length}.`);
      const points = (at == null ? [] : Array.isArray(at) ? at : [at]).map(String);
      for (const a of points) {
        const r = parseAddress(a);
        const g = s.font.glyphs[r.glyph ?? s.glyph];
        const m = r.master ? masterById(s.font, r.master)?.id : s.master;
        const id = r.id ?? r.path;
        if (!g || !m || !findPoint(g.layers[m], id)) throw new Error(`ask: ${a} is not a point; use an address such as ${s.glyph}/${masterName(s.master)}/n4.`);
      }
      const fs = fields && typeof fields === 'object' ? Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, String(v)])) : {};
      const id = `$q${++questionCounter}`;
      const q = { id, question: question.trim(), choices: cs, at: points, fields: fs, variants: vs, status: 'open', answer: null, glyph: s.glyph, master: s.master };
      s.questions.set(id, q);
      s.log.push({ tool: 'ask', question: id });
      emit('question');
      return { question: id, choices: cs.map((c, i) => `${i + 1}. ${c}`), ...(vs.length ? { thread: `shown on the canvas with ${vs.length} variants` } : {}), next: 'End your turn: the answer arrives as the person\'s next message.' };
    },

    /**
     * The person's answer to a question: choice by number (1-based) or label, fields changed,
     * an optional comment. With variants, the chosen proposal is accepted and the others rejected.
     * Returns { text }, the answer as a line for the chat.
     * @param {string} [id]
     * @param {{ choice?: number | string, fields?: Record<string, string | number>, comment?: string }} [input]
     */
    answer(id, { choice, fields = {}, comment } = {}) {
      const q = s.questions.get(id ?? [...s.questions.keys()].pop());
      if (!q) throw new Error(`No question ${id ?? ''}`.trim());
      if (q.status !== 'open') throw new Error(`${q.id} is already answered: ${q.answer.text}`);
      let i = typeof choice === 'number' || /^\d+$/.test(String(choice)) ? Number(choice) - 1 : q.choices.findIndex((c) => c.toLowerCase().startsWith(String(choice).toLowerCase()));
      if (!(i >= 0 && i < q.choices.length)) throw new Error(`${q.id}: choose 1 to ${q.choices.length} (${q.choices.join(' | ')})`);
      const vals = { ...q.fields };
      for (const [k, v] of Object.entries(fields ?? {})) { if (!(k in q.fields)) throw new Error(`${q.id} has no field ${k}; fields: ${Object.keys(q.fields).join(', ') || 'none'}`); vals[k] = String(v); }
      let applied = null;
      if (q.variants.length) {
        q.variants.forEach((v, j) => { if (j !== i && s.proposals.has(v)) tools.commit(v, { reject: true }); });
        if (s.proposals.has(q.variants[i])) applied = tools.commit(q.variants[i], { byPerson: true });
      }
      const changed = Object.entries(vals).filter(([k, v]) => v !== q.fields[k]);
      const text = `Answer to ${q.id} (${q.question}): ${i + 1}. ${q.choices[i]}` +
        (Object.keys(vals).length ? `; ${Object.entries(vals).map(([k, v]) => `${k} ${v}`).join(', ')}${changed.length ? ' (changed by me)' : ''}` : '') +
        (applied ? `; I accepted ${q.variants[i]}` : '') + (comment ? `. ${comment}` : '');
      q.status = 'answered';
      q.answer = { choice: i + 1, fields: vals, comment: comment ?? null, text };
      s.log.push({ tool: 'answer', question: q.id, choice: i + 1 });
      emit('question');
      return { question: q.id, choice: i + 1, label: q.choices[i], fields: vals, ...(applied ? { accepted: q.variants[i] } : {}), text };
    },

    /** Operations, vocabulary terms and the glossary. Read-only. */
    describe(name) {
      if (!name) return { operations: registry.list().map((o) => `${o.namespace}.${o.name}: ${o.summary}`), tools: modelToolDocs().map((d) => d.name), more: 'describe(<tool>) explains a tool; describe("skeleton") the format draw takes.' };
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
  };

  let toolDocs = null;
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

  /** The live outline of a layer: its treatments applied. Cached per layer. */
  function liveOf(layer, masterId = s.master) {
    return liveLayer(layer, treatmentEnv(s.font, masterId));
  }

  /** What a layer draws: its live outline plus its components, flattened (ids prefixed c3:...). */
  function inkOf(layer, masterId = s.master) {
    const live = liveOf(layer, masterId);
    if (!layer.components?.length) return live;
    return { ...live, layer: { ...live.layer, paths: [...live.layer.paths, ...componentPaths(layer, s.font)] } };
  }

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

  /** Targets for apply, grouped by glyph: Map(glyph -> Map(key -> { node } | { junction })). */
  /**
   * Endings inferred from a glyph's outline that every master agrees on, by segment id,
   * in the default master's order: [{ segment, nodes, part: 'terminal' }].
   */
  function inferredEndings(g) {
    const mids = s.font.masters.map((m) => m.id).filter((mid) => g.layers[mid]);
    if (!mids.length) return [];
    const per = mids.map((mid) => {
      const italicAngle = masterById(s.font, mid)?.metrics?.italicAngle ?? 0;
      return anatomyOf(g.layers[mid], { upm: s.font.unitsPerEm ?? 1000, italicAngle }).endings;
    });
    return per[0].filter((e) => per.every((list) => list.some((x) => x.segment === e.segment)))
      .map((e) => ({ segment: e.segment, nodes: [e.from, e.to], part: 'terminal' }));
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
    const toTarget = (g, mid, id) => {
      const src = inkOutline(s.font.glyphs[g].layers[mid]).source.get(id);
      if (src?.junction) return { junction: id };
      return { node: src?.node ?? id };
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
    // A selector: run it on the ink outline of every layer in scope.
    const sel = parseQueued(target, 'apply');
    const ctx = { glyph: s.glyph, master: s.master };
    const inkFont = { ...s.font, glyphs: Object.fromEntries(Object.entries(s.font.glyphs).map(([name, g]) => [name, {
      ...g, layers: Object.fromEntries(Object.entries(g.layers).map(([mid, layer]) => [mid, inkOutline(layer).layer])),
    }])) };
    const result = findSync(inkFont, sel, ctx);
    for (const a of result.ids.map(parseAddress)) {
      const mid = masterById(s.font, a.master)?.id ?? s.master;
      add(a.glyph, toTarget(a.glyph, mid, a.id));
    }
    return { byGlyph, selector: String(target) };
  }

  function pruneSelection() {
    const layer = currentGlyph().layers[s.master];
    for (const id of [...s.selection]) if (!findPoint(layer, id)) s.selection.delete(id);
  }

  // ---------------------------------------------------------------- canvas side

  const canvas = {
    /** Show a transient glyph during a drag; nothing reaches history. */
    preview(glyphData) {
      s.preview = glyphData ? { glyph: s.glyph, data: glyphData } : null;
      emit('preview');
    },
    /** Run steps from the canvas as one undo step (a gesture). Same operations, same log. */
    commitSteps(steps, label, { allMasters = s.allMasters || undefined } = {}) {
      const g = currentGlyph();
      const r = runStepsOnGlyph(registry, g, s.master, steps, { allMasters, env: { font: s.font } });
      const next = finish(g, r.glyph);
      s.preview = null;
      replaceGlyph(s.glyph, next);
      if (allMasters && registry.get(steps[0]?.op)?.masters !== 'all') label = `${label} (all masters)`;
      s.undoStack.push({ label, glyphs: { [s.glyph]: { before: g, after: next } } });
      s.redoStack = [];
      pruneSelection();
      s.log.push({ tool: 'gesture', label, steps });
      emit('gesture');
      return { warnings: summarizeWarnings(r.warnings) };
    },
    /**
     * Treatment editing mode: the canvas marks treatment targets (cuts) and a click picks one
     * instead of selecting points. Picking never changes the outline.
     */
    setCutMode(on) { s.cutMode = !!on; if (!on) s.cutPick = null; emit('selection'); },
    /** The result of a pick in treatment editing mode: { hit } | { ambiguous } | null. */
    pickCut(result) { s.cutPick = result ?? null; emit('selection'); },
    setSelection(ids, { byAgent = false } = {}) {
      s.selection = new Set(ids);
      s.agentSelection = byAgent;
      s.selectionInChat = true;
      emit('selection');
    },
    /** The composer's selection chip: false leaves the selection out of the chat until it changes. */
    setSelectionInChat(on) { s.selectionInChat = !!on; emit('chat-context'); },
    /** The edit view's text line (glyph names); null goes back to the glyph in view and its neighbours. */
    setLine(names) { s.line = Array.isArray(names) && names.length ? [...names] : null; emit('glyph'); },
    /**
     * The scene of the focused half (src/core/scenes.js): letter, line, masters, proof, grid or table.
     * The split half shows only proof, grid or table; the editing scenes stay in the main half.
     */
    setScene(id) {
      const sc = sceneById(id);
      if (!sc) throw new Error(`Unknown scene "${id}". Scenes: ${SCENES.map((x) => x.id).join(', ')}.`);
      if (s.split && s.focus === 'split') {
        if (sc.canvas) throw new Error(`The split half shows proof, grid or table; ${sc.label} edits, so it goes in the main half (click it first).`);
        if (s.split !== sc.id) { s.split = sc.id; emit('scene'); }
        return sc.id;
      }
      if (s.scene !== sc.id) { s.scene = sc.id; emit('scene'); }
      return sc.id;
    },
    /** Split the canvas: id is the split half's scene (proof, grid or table); null or false closes the split. */
    setSplit(id) {
      if (id == null || id === false) {
        if (s.split) { s.split = null; s.focus = 'main'; emit('scene'); }
        return null;
      }
      const sc = sceneById(id);
      if (!sc || sc.canvas) throw new Error(`The split half shows proof, grid or table, not "${id}".`);
      s.split = sc.id; emit('scene');
      return sc.id;
    },
    /** Which half the scene buttons change: 'main' or 'split'. */
    setFocus(half) {
      const h = half === 'split' && s.split ? 'split' : 'main';
      if (s.focus !== h) { s.focus = h; emit('scene'); }
      return h;
    },
    /** The Proof scene's text; empty or null goes back to the glyphs in view. */
    setProofText(text) { s.proofText = typeof text === 'string' && text.length ? text : null; emit('scene'); },
    setGlyph(name) { if (s.font.glyphs[name]) { s.glyph = name; s.selection.clear(); s.highlight = null; emit('glyph'); } },
    setMaster(id) { if (masterById(s.font, id)) { s.master = masterById(s.font, id).id; s.selection.clear(); emit('master'); } },
    clearHighlight() { s.highlight = null; s.lastFind = null; emit('highlight'); },
    /** The opt-in "move in all masters" mode for gestures. */
    setAllMasters(on) { s.allMasters = !!on; emit('mode'); },
  };

  /** The built-in text of a skill, rebuilt from its record, for an update's diff. */
  function builtinText(name) {
    const k = skillsFor({ project: [] }).get(name);
    if (!k) return null;
    const list = (xs) => `[${xs.map((x) => (/[,\s"']/.test(x) ? JSON.stringify(x) : x)).join(', ')}]`;
    return ['---', `name: ${k.name}`, `description: ${JSON.stringify(k.description)}`, `tags: ${list(k.tags)}`,
      ...(k.triggers.length ? [`triggers: ${list(k.triggers)}`] : []), `tools: ${list(k.tools)}`,
      ...(k.ops.length ? [`ops: ${list(k.ops)}`] : []), ...(k.scope ? [`scope: ${k.scope}`] : []), '---', k.body, ''].join('\n');
  }

  /** One line of the session's record for a skill draft, or null for entries that are not work. */
  function recordLine(e) {
    const json = (x) => JSON.stringify(x);
    switch (e.tool) {
      case 'find': return `find ${e.selector}    (${e.count} matches, ${e.handle})`;
      case 'edit': return `edit ${json(e.steps)}${e.direct ? '' : ' --propose'} -- ${e.why ?? ''}`;
      case 'gesture': return `(canvas) ${e.label}: ${json(e.steps)}`;
      case 'apply': return e.placed ? `apply ${e.treatment}${e.selector ? ` '${e.selector}'` : ''} ${Object.entries(e.params ?? {}).map(([k, v]) => `--${k} ${typeof v === 'string' ? v : json(v)}`).join(' ')}    (${e.placed} placed, ${e.result})` : `apply ${e.treatment}    (nothing placed)`;
      case 'draw': return `draw ${e.glyph}${e.skeleton === 'given' ? ' --skeleton ...' : ''}`;
      case 'commit': return e.rejected ? `reject ${e.proposal}` : `accept ${e.proposal}`;
      case 'checkpoint': return `checkpoint ${json(e.name)}`;
      default: return null;
    }
  }

  /** What writeSkill draft returns: plain text, so nothing is escaped, and capped well under the result limit. */
  function skillDraft(name) {
    const mt = createModelTools(registry);
    const since = s.log.map((e) => e.tool).lastIndexOf('open') + 1;
    const direct = new Set(s.log.filter((e) => e.tool === 'edit' && e.direct).map((e) => e.proposal));
    // A direct edit commits its own proposal at once: that commit is not a step of its own.
    const lines = s.log.slice(since).filter((e) => !(e.tool === 'commit' && direct.has(e.proposal))).map(recordLine).filter(Boolean);
    const shown = [];
    let chars = 0;
    for (const l of lines.reverse()) {
      const cut = l.length > 400 ? `${l.slice(0, 400)}...` : l;
      if (shown.length >= 40 || chars + cut.length > 6000) break;
      shown.unshift(cut); chars += cut.length;
    }
    const left = lines.length - shown.length;
    const out = [
      '<skill-draft>',
      'A skill is one Markdown file: frontmatter between --- lines, then the steps.',
      '---',
      'name: lower-case-words      (the file name; not a command or tool name; at most 40 characters)',
      'description: One sentence on what it does and when to use it (at most 250 characters).',
      'tags: [conceptId, ...]      (vocabulary concept ids; describe(<word>) finds them; never invent one)',
      'triggers: ["phrase a designer says", ...]   (optional, up to 12)',
      `tools: [...]                (the tools its steps call; ${ALWAYS_ALLOWED.join(', ')} are always allowed)`,
      'ops: [...]                  (optional: the operations edit may use; needs edit in tools)',
      'scope: case=lower           (optional glyph filter, advice only)',
      '---',
      `Body: numbered steps, rules and an example, at most ${SKILL_LIMITS.body} characters. Address things by selector`,
      'or measure, never by point id or index; a number the designer gave once is a default the skill states or asks for.',
      '',
      `Tools: ${mt.names().filter((n) => !ALWAYS_ALLOWED.includes(n) && n !== 'writeSkill').map((n) => `${n} (${mt.effect(n)})`).join(', ')}.`,
      `Operations for ops: ${registry.names().join(', ')}.`,
      `Skills now: ${s.skills.list().map((k) => `${k.name} (${k.source})`).join(', ') || 'none'}.`,
      '',
      `What was done since the project opened (${lines.length ? `${shown.length} of ${lines.length} entries, oldest first${left ? `; ${left} earlier ones left out` : ''}` : 'nothing yet'}):`,
      ...shown,
      ...(s.undoStack.length || s.redoStack.length ? ['', `Undo steps: ${s.undoStack.map((e) => e.label).join('; ') || 'none'}.`, ...(s.redoStack.length ? [`Undone since (left out of the skill unless asked): ${s.redoStack.map((e) => e.label).join('; ')}.`] : [])] : []),
    ];
    if (name) {
      const k = s.skills.get(name);
      const file = s.projectSkills.find((f) => f.path.replace(/^.*\//, '') === `${name}.md`);
      if (!k && !file) out.push('', `No skill called ${name} yet.`);
      else out.push('', `Current text of ${name} (${file ? 'project' : 'built-in'}):`, file ? file.text.trimEnd() : builtinText(name).trimEnd());
    }
    out.push('', 'Next: writeSkill check with the text, fix each problem, then writeSkill create (or update) with a why. It comes back as a proposal only the designer can save.', '</skill-draft>');
    return out.join('\n');
  }

  const api = {
    state: s,
    tools,
    canvas,
    registry,
    vocab,
    get font() { return s.font; },
    get glyph() { return s.preview?.data ?? currentGlyph(); },
    get layer() { return (s.preview?.data ?? currentGlyph()).layers[s.master]; },
    /** The live outline (treatments applied) of a layer, the current one by default. */
    live(layer = (s.preview?.data ?? currentGlyph()).layers[s.master], masterId = s.master) { return inkOf(layer, masterId); },
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    /** The glyph names the edit view shows, in order. */
    glyphsInView,
    /**
     * The selection as chat context for one message: { label, note, count }, or null when nothing
     * is selected or the person took the chip off.
     */
    selectionContext() {
      if (!s.selection.size || !s.selectionInChat) return null;
      const label = selectionSummary();
      const c = selectionCounts();
      const mName = masterName(s.master);
      const ids = [...s.selection];
      const shown = ids.slice(0, 40).map((id) => `${s.glyph}/${mName}/${id}`);
      const more = ids.length > shown.length ? ` and ${ids.length - shown.length} more (context lists them all)` : '';
      const note = `[Selection when this message was sent] ${label.replace(' selected · ', ' in ')}: ${shown.join(' ')}${more}. "This" and "these" in this message mean this selection. A message with no such note was sent with nothing attached.`;
      return { label, note, count: c.total };
    },
    /**
     * Numbered marks for the canvas: the points open questions ask about, in the shown glyph and
     * master. With one address per choice, mark i is choice i. [{ question, n, x, y }]
     */
    questionMarks() {
      const out = [];
      for (const q of s.questions.values()) {
        if (q.status !== 'open') continue;
        q.at.forEach((a, i) => {
          const r = parseAddress(a);
          if ((r.glyph ?? q.glyph) !== s.glyph) return;
          const m = r.master ? masterById(s.font, r.master)?.id : q.master;
          if (m !== s.master) return;
          const p = findPoint(currentGlyph().layers[m], r.id ?? r.path)?.point;
          if (p) out.push({ question: q.id, n: i + 1, x: p.x, y: p.y });
        });
      }
      return out;
    },
    /**
     * A question as chat context, for a message tagged /$q1: { label, note }, or null.
     * @param {string} id
     */
    questionContext(id) {
      const q = s.questions.get(id);
      if (!q) return null;
      const state = q.status === 'open' ? 'open' : `answered: ${q.answer.text}`;
      const note = `[This message is about ${q.id}, "${q.question}" (${state}). Choices: ${q.choices.map((c, i) => `${i + 1}. ${c}`).join('; ')}${q.variants.length ? `. Variants: ${q.variants.join(', ')}` : ''}${q.at.length ? `. Points: ${q.at.join(' ')}` : ''}.]`;
      return { label: `${q.id} · ${q.question}`, note };
    },
    /** Replace the font with one opened from a file. Clears undo, proposals, sets and selection; the unknown-word queue becomes the project's. */
    loadFont(font, { glyph, unknownWords = null, skills = [] } = {}) {
      s.font = font;
      ensureGlyphIds(s.font);
      s.words = createWordQueue(unknownWords, { vocab });
      s.projectSkills = [...(skills ?? [])];
      s.skills = skillsFor({ project: s.projectSkills, words: s.words });
      s.glyph = glyph && font.glyphs[glyph] ? glyph : Object.keys(font.glyphs)[0];
      s.master = font.masters[0].id;
      s.selection.clear(); s.sets.clear(); s.proposals.clear(); s.exports.clear(); s.questions.clear();
      s.undoStack = []; s.redoStack = []; s.preview = null; s.highlight = null; s.lastFind = null; s.line = null; s.proofText = null; s.selectionInChat = true;
      s.allMasters = settingsOf(font).font.moveInAllMasters;
      s.log.push({ tool: 'open', font: font.familyName });
      emit('font');
    },
    /** The unknown-word queue (src/vocab/queue.js): note(request), add(word), open(), toJSON(). */
    get words() { return s.words; },
    /** The skill set (src/skills/skill.js): list(), get(name), catalog(), match(text), problems. */
    get skills() { return s.skills; },
    /** Hold an export for the person to accept; returns its $p id (shared with edit proposals). */
    holdExport(data) {
      const id = `$p${++proposalCounter}`;
      s.exports.set(id, { id, kind: 'export', ...data });
      s.log.push({ tool: 'export', proposal: id, format: data.format });
      emit('proposal');
      return id;
    },
    /**
     * The project's skill files changed (an accepted skill proposal was saved): rebuild the
     * skill set. The chat sees a new signature and sends a fresh catalog with the next message.
     */
    setProjectSkills(files) {
      s.projectSkills = [...files];
      s.skills = skillsFor({ project: s.projectSkills, words: s.words });
      emit('skills');
    },
    /** Tell listeners something changed outside the tools (an export was written). */
    notify(why) { emit(why); },
    /** The files service (save, open, export), attached by the page or a test. */
    files: null,
    /** Record where the font is saved (project id and folder) without touching history. */
    setProject(project) { s.font = { ...s.font, project }; },
    /** Replace one key of the font settings (settings/font.json) as a new revision; not an undo step (issue #60). */
    setFontSetting(key, value) {
      const font = { ...(s.font.settings?.font ?? {}) };
      if (value === undefined) delete font[key]; else font[key] = value;
      s.font = { ...s.font, settings: { ...(s.font.settings ?? {}), font }, rev: (s.font.rev ?? 0) + 1 };
    },
  };
  return api;
}

const EXAMPLES = {
  inkTrap: "apply('inkTrap', '$c1', { depth: '0.5stem', shape: 'notch' })",
  cornerComponent: "apply('cornerComponent', 'L / all >> corner[convex]', { source: '_corner.foot', scaleX: 1.5, fit: 'shared' })",
  serif: "apply('serif', 'n / all >> ending', { extend: '0.75stem', thickness: '0.3stem', bracket: '0.4stem' })",
};
const SERIF_TARGETS = 'Stroke endings: the designer\'s confirmed ending tags (endingTags in anatomy). A glyph with none gets the endings inferred from its outline, and the edit becomes a proposal that tags them too; only the designer can accept it (Confirm, or accept $pN). sides: left or right puts a serif on one side only, as on the top of an n\'s stem.';

function fmtLength(v) {
  if (typeof v === 'number') return `${v} units`;
  if (typeof v === 'string') return v.replace(/^(\d*\.?\d+)\s*stems?$/, '$1 stem').replace(/^(\d*\.?\d+)\s*%\s*em$/, '$1% of the em');
  if (v && typeof v === 'object') return Object.entries(v).map(([k, x]) => `${fmtLength(x)} in ${k}`).join(', ');
  return String(v);
}

/** An edit's kerning preview for a reply: the pair count and each master's changes, as "A W: -40 → -30". */
function kerningSummary(k, max = 60) {
  const masters = {};
  for (const [name, list] of Object.entries(k.masters)) {
    masters[name] = list.slice(0, max).map((c) => `${c.pair.join(' ')}: ${c.before} → ${c.after}`);
    if (list.length > max) masters[name].push(`… and ${list.length - max} more`);
  }
  return { pairs: k.pairs, masters };
}

function describeSteps(steps) {
  return steps.map((st) => st.op).join(', ');
}

function round(rec) {
  if (rec == null) return rec;
  if (typeof rec === 'number') return Math.round(rec * 100) / 100;
  if (Array.isArray(rec)) return rec.map(round);
  if (typeof rec === 'object') return Object.fromEntries(Object.entries(rec).map(([k, v]) => [k, round(v)]));
  return rec;
}
