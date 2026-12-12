// The session: the harness state that the canvas, the agent and the CLI share.
// It holds the font, the current glyph, master and selection, named result
// sets ($c1), open proposals ($p1), the undo history and a log of every step.
//
// Tools (the agent's surface; each has a CLI spelling in cli.js) live in one
// file per family, and this file composes them over the shared state:
//   readTools.js      read-only and view tools (context, find, inspect, measure, uses, check ...)
//   editTools.js      tools that change the font (edit, apply, draw, script)
//   commitTools.js    commit and history: settle proposals, undo and redo
//   tuneTools.js      recipes, spacing and tune: adjust what is drawn, through edit
//   projectTools.js   project, skill, writeSkill
//   questionTools.js  ask, answer
//   canvasSide.js     what the canvas calls while the person edits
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
import { localizeArgs } from '../core/compose.js';
import { lineOccurrence } from '../core/text.js';
import { parseAddress, masterById, resolveTarget, findPoint, settingsOf, roundChangedLayers, componentPaths, brokenComponents, defaultMasterOf, isInkAddress } from '../core/model.js';
import { parseSelector, selectorOptions } from '../select/selector.js';
import { anatomyOf } from '../measure/anatomy.js';
import { vocab } from '../vocab/index.js';
import { createWordQueue } from '../vocab/queue.js';
import { liveLayer, treatmentEnv } from '../treatments/index.js';
import { readTools } from './readTools.js';
import { editTools } from './editTools.js';
import { commitTools } from './commitTools.js';
import { tuneTools } from './tuneTools.js';
import { projectTools } from './projectTools.js';
import { questionTools } from './questionTools.js';
import { canvasSide } from './canvasSide.js';
import { createResultSets } from './resultSets.js';
import { ensureGlyphIds, glyphIdOf, glyphNameOf } from '../core/ids.js';
import { kerningChanges } from '../core/kerning.js';
import { proofRunsOf, proofGapAt } from '../core/scenes.js';
import { axesOf, axisMap, instanceLocation } from '../core/designspace.js';
import { skillsFor } from '../skills/index.js';
import { PROJECT_FIELDS, fieldsDiff, applyFields, fieldChanges, readField, fieldHash, isScalarLeaf, fieldLabel } from '../core/projectFields.js';

/** Operation namespaces whose structural edits may run in one master, as a repair. */
const LOCAL_REPAIR = new Set(['node', 'handle', 'segment', 'path']);

/**
 * @param {{ font?: any, pool?: any, glyph?: string, master?: string, unknownWords?: any, skills?: { path: string, text: string }[] }} [opts]
 */
export function createSession({ font, pool = null, glyph, master, unknownWords = null, skills = [] } = {}) {
  const s = {
    font,
    pool,
    glyph: glyph ?? Object.keys(font.glyphs)[0],
    master: master ?? font.masters[0].id,
    selection: new Set(),
    showZones: false, // draw the master's overshoot zones on the canvas (the Zones pane's switch)
    inspect: null, // the Masters scene's inspector (#65): { compare: master id | null, segments, landmarks }, or null when off
    agentSelection: false,
    images: null, // { get(hash) }: the images an addImage step may place (api.useImages)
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
    lineText: null, // the text that spelled the line, when one did: its runs say where a space or a missing character breaks a pair
    occurrence: null, // { index, glyphId }: which entry of the glyphs in view is edited ("nonvon" has three n); null means the glyph's first
    scene: 'letter', // what the canvas shows: one of SCENES (src/core/scenes.js)
    proofText: null, // the Proof scene's text; null means a text made from the glyphs in view
    proofFeatures: { calt: true }, // features the Proof simulates (replaced, never mutated); off shows the text unshaped
    featureCode: null, // the project's features.fea as far as the editor needs it: { path, definesCalt }, set when a project opens
    proofGap: null, // the gap picked in Proof, { index, ids }: an index into the proof text's runs and the pair's glyph ids (#72)
    proofKerning: true, // Proof draws with kerning; off is a view switch that leaves the data alone
    proofOccurrence: null, // the active occurrence of the sample showing in Proof, { sample, index, text } (#86)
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
  const listeners = new Set();
  const emit = (why) => { dropStaleProofGap(); for (const fn of listeners) fn(why); };
  // The Proof text's runs, kept while the font, the typed text and the glyphs in view stay the same.
  // A picked gap is checked on every emit, and a drag emits many times without changing any of
  // them; the default text spells every glyph, so rebuilding it each time would cost frame time.
  // Keyed on the glyphs map, which every edit replaces (as the id index in core/ids.js is).
  /** @type {{ glyphs: any, text: string | null, view: string, runs: readonly any[] }} */
  let runsCache = { glyphs: null, text: null, view: '', runs: [] };
  function proofRuns() {
    const inView = s.proofText ? [] : glyphsInView();
    const view = inView.join('\0'); // no glyph name holds a NUL, so two views never share a key
    const c = runsCache;
    if (c.glyphs !== s.font.glyphs || c.text !== s.proofText || c.view !== view) runsCache = { glyphs: s.font.glyphs, text: s.proofText, view, runs: Object.freeze(proofRunsOf(s.font, s.proofText, inView).map((r) => Object.freeze(r))) };
    return runsCache.runs;
  }
  /** The gap picked in Proof as it stands now, { index, pair } with current names, or null. */
  const proofGapNow = () => proofGapAt(s.font, proofRuns(), s.proofGap);
  // A gap picked in Proof is an index into the proof text; when the text moves under it (the
  // glyphs in view change, a glyph is deleted, undo), drop it rather than point at another pair.
  function dropStaleProofGap() {
    if (!s.proofGap) return;
    try { if (!proofGapNow()) s.proofGap = null; } catch { s.proofGap = null; }
  }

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
   * The occurrence being edited (issue #63): its index in the glyphs in view, which of the
   * glyph's occurrences it is, and its neighbours (src/core/text.js lineOccurrence).
   */
  function occurrenceInView() {
    const names = glyphsInView();
    // The index holds only while it still points at the glyph in view, checked by id.
    const o = s.occurrence;
    let i = o && names[o.index] === s.glyph && glyphIdOf(s.font, s.glyph) === o.glyphId ? o.index : -1;
    if (i < 0) i = names.indexOf(s.glyph);
    return lineOccurrence(s.font, names, s.line ? s.lineText : null, i);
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
    // A junction (path "ink") is no point of the layer, so no op can take it.
    return ref
      .filter((addr) => !isInkAddress(addr))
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
      const allMasters = stepScope(step) ?? step.allMasters ?? (addr?.master === '*' ? true : undefined);
      const out = { op: step.op, args: registry.has(step.op) && registry.get(step.op).scope === 'font' ? args : localizeArgs(args) };
      if (glyph !== undefined) out.glyph = glyph;
      if (master !== undefined) out.master = master;
      if (step.scope !== undefined) out.scope = step.scope;
      if (allMasters !== undefined) out.allMasters = allMasters;
      // Drawing one master at a time: an addPath that names its master adds the path there only.
      else if (step.op === 'addPath' && step.master) out.allMasters = false;
      return out;
    });
  }

  /**
   * A step's explicit master scope: "this" (its master only) or "all" (every master,
   * failing whole if any master cannot take it), as allMasters; undefined for the
   * operation's own default. "this" on a structural operation is a repair of one
   * master, allowed for nodes, handles, segments and paths only.
   */
  function stepScope(step) {
    if (step.scope === undefined) return undefined;
    if (step.scope !== 'this' && step.scope !== 'all') throw new Error(`${step.op}: scope is "this" (the step's master only) or "all" (every master), not "${step.scope}"`);
    if (step.allMasters !== undefined && step.allMasters !== (step.scope === 'all')) throw new Error(`${step.op}: scope "${step.scope}" and allMasters ${step.allMasters} disagree; give one`);
    const def = registry.get(step.op);
    if (step.scope === 'this' && def.masters === 'all' && !LOCAL_REPAIR.has(def.namespace)) {
      throw new Error(`${step.op} runs in every master, so the masters stay compatible; scope "this" is for repairing one master's nodes, handles, segments or paths`);
    }
    return step.scope === 'all';
  }

  /** The master ids a step runs in, in font order: what scope resolves to. */
  function stepMasters(step, m, allMasters) {
    const def = registry.get(step.op);
    const ids = s.font.masters.map((x) => x.id);
    if (def.scope === 'font') return ids;
    const all = step.allMasters ?? allMasters ?? (def.masters === 'all' && ids.length > 1);
    return all ? ids : [step.master ?? m];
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

  /**
   * Set, add or (with undefined) remove glyphs as one font revision; order sets the glyph order,
   * masters the masters and meta whole-value project fields, in the same revision.
   */
  function applyGlyphChanges(changes, order, masters, meta = null) {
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
    s.font = { ...(meta ? applyFields(s.font, meta) : s.font), glyphs: ordered, ...(masters ? { masters } : {}), rev: (s.font.rev ?? 0) + 1 };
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
   * Typed project changes (issue #60, src/core/projectFields.js). A proposal and an undo entry carry
   * the whole-value fields an edit changes (meta: family name, default master, designspace, derived
   * italics) next to the glyph changes and the masters record (masters with their metrics and
   * kerning), as one step. fields lists the exact leaves for review; reads holds a hash of each
   * written leaf as it was, so a commit can tell that a leaf changed since (see editTools commit).
   */
  const metaDiff = (a, b) => fieldsDiff(a, b);
  const metaStale = (meta) => !!meta && meta.keys.some((k) => PROJECT_FIELDS[k].get(s.font) !== meta.before[k]);
  /** The written leaves whose value now differs from what the proposal read: [{ key, label }]. */
  function staleReads(p) {
    if (!p.reads) return [];
    return Object.entries(p.reads).filter(([key, h]) => isScalarLeaf(key) && fieldHash(readField(s.font, key)) !== h)
      .map(([key]) => ({ key, label: fieldLabel(s.font, key) }));
  }
  /** The leaves an edit writes and a hash of each as it was: { fields, reads }. */
  function fieldRecord(a, b) {
    const fields = fieldChanges(a, b);
    return { fields, reads: Object.fromEntries(fields.map((f) => [f.key, fieldHash(f.before)])) };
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

  /**
   * Run a worker job until its answer is for the font as it is now: a job carries the font
   * revision it read, and an edit that lands while it runs makes it run again (P6).
   * @param {() => Promise<{ rev: number }>} run
   * @param {string} what what the job does, for the error
   */
  async function whileCurrent(run, what) {
    for (let i = 0; i < 3; i++) {
      const r = await run();
      if (r.rev === (s.font.rev ?? 0)) return r;
    }
    throw new Error(`${what}: the font changed three times while it ran. Run it again once edits settle.`);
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

  const counters = { $c: 0, $p: 0, $q: 0 };
  const nextId = (prefix) => `${prefix}${++counters[prefix]}`;
  // What the tool families and the canvas side share. tools and api are set below.
  const shared = {
    whileCurrent, occurrenceInView, applyGlyphChanges, componentRefusal, currentGlyph, designspaceContext, diffGlyphs, emit, ensureView, finish, glyphsInView, viewIdEpoch, highlightSet, proofRuns, proofGapNow, inferredEndings, inkOf, keepMasterInView, kerningPreview, liveOf, masterName, metaDiff, metaStale, staleReads, fieldRecord, newlyBrokenComponents, normalizeSteps, parseQueued, pruneSelection, referents, replaceGlyph, resolveIds, s, stepMasters, summarizeWarnings,
    nextId, tools: null, api: null,
  };
  const families = { ...readTools(shared), ...editTools(shared), ...commitTools(shared), ...tuneTools(shared), ...projectTools(shared), ...questionTools(shared) };
  const tools = Object.fromEntries(['context', 'find', 'inspect', 'measure', 'metrics', 'uses', 'spacing', 'kerning', 'interpolate', 'landmarks', 'anatomy', 'edit', 'apply', 'cuts', 'tune', 'recipes', 'draw', 'script', 'render', 'check', 'commit', 'history', 'project', 'derive', 'sample', 'skill', 'writeSkill', 'ask', 'answer', 'describe'].map((name) => [name, families[name]]));
  shared.tools = tools;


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



  /** The point-id renaming the layer in view is at (renamePoints marks it), for pruneSelection. */
  function viewIdEpoch() { return currentGlyph()?.layers[s.master]?.idEpoch ?? 0; }

  /**
   * Drop selected ids that no longer exist. epochBefore: the view's viewIdEpoch() before the change;
   * when point ids were renamed since (renamePoints, or its undo) they name other points, so the
   * selection, highlight and picked cut are dropped whole (#65).
   */
  function pruneSelection(epochBefore) {
    const layer = currentGlyph().layers[s.master];
    if (epochBefore !== undefined && epochBefore !== (layer.idEpoch ?? 0)) { s.selection.clear(); s.highlight = null; s.cutPick = null; }
    // A selected anchor stays selected while it exists, like a point.
    const anchors = new Set((layer.anchors ?? []).map((a) => a.id));
    for (const id of [...s.selection]) if (!findPoint(layer, id) && !anchors.has(id)) s.selection.delete(id);
  }

  // ---------------------------------------------------------------- canvas side

  const canvas = canvasSide(shared);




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
    /**
     * Where the images a layer can trace over are found: { get(hash) } (the chat's image shelf,
     * src/agent/images.js). With one set, an edit that places an image it does not hold is refused.
     */
    useImages(lookup) { s.images = lookup; },
    /** The glyph names the edit view shows, in order. */
    glyphsInView,
    /** The project leaves an open proposal writes that changed since it read them: [{ key, label }]. */
    staleReads,
    /** The occurrence of the glyph in view being edited, with its neighbours (issue #63). */
    occurrence: occurrenceInView,
    /** The Proof text's runs (textToGlyphs), frozen, cached while the glyphs, the typed text and the glyphs in view stay the same. */
    proofRuns,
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
    /**
     * Replace the font with one opened from a file. Clears undo, proposals, sets and selection; the unknown-word queue becomes the project's.
     * @param {any} font
     * @param {{ glyph?: string, unknownWords?: any, skills?: { path: string, text: string }[] }} [opts]
     */
    loadFont(font, { glyph, unknownWords = null, skills = [] } = {}) {
      s.font = font;
      ensureGlyphIds(s.font);
      s.words = createWordQueue(unknownWords, { vocab });
      s.projectSkills = [...(skills ?? [])];
      s.skills = skillsFor({ project: s.projectSkills, words: s.words });
      s.glyph = glyph && font.glyphs[glyph] ? glyph : Object.keys(font.glyphs)[0];
      s.master = font.masters[0].id;
      s.selection.clear(); s.sets.clear(); s.proposals.clear(); s.exports.clear(); s.questions.clear();
      s.undoStack = []; s.redoStack = []; s.preview = null; s.highlight = null; s.lastFind = null; s.line = null; s.lineText = null; s.occurrence = null; s.proofText = null; s.proofGap = null; s.proofOccurrence = null; s.proofFeatures = { calt: true }; s.featureCode = null; s.selectionInChat = true;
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
      const id = nextId('$p');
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
  };
  shared.api = api;
  return api;
}
