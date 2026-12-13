// What the session shows and points at: the glyphs in view and the occurrence being edited,
// what "this" and "these" mean, the selection's summary, the Proof text's runs and its picked
// gap, the live outline of a layer, and keeping the view on a glyph, a master and points that
// still exist. Split from session.js; each is a function of the session state, so the tool
// families, the canvas side and the API share one copy (passed on in `shared`).

import { lineOccurrence } from '../core/text.js';
import { masterById, findPoint, componentPaths, componentClosure, defaultMasterOf, unitsPerEmOf, layerInView, masterOfTarget, splitTarget, targetLabel } from '../core/model.js';
import { glyphAt } from '../core/interpolate.js';
import { isSmart } from '../core/smart.js';
import { designAxes } from '../store/ufo.js';
import { anatomyOf } from '../measure/anatomy.js';
import { liveLayer, treatmentEnv } from '../treatments/index.js';
import { glyphIdOf, glyphNameOf } from '../core/ids.js';
import { proofRunsOf, proofGapAt } from '../core/scenes.js';
import { axesOf, axisMap, instanceLocation } from '../core/designspace.js';

/**
 * The view helpers over one session's state.
 * @param {any} s the session state (sessionState.js)
 * @param {{ masterName: (id: string) => string }} helpers
 */
export function viewHelpers(s, { masterName }) {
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
    return `${parts.join(', ')} selected · ${s.glyph} / ${targetLabel(s.font, s.master)}`;
  }


  /**
   * After masters or the glyph in view change (a master or an intermediate added, deleted, undone; another
   * glyph opened), keep the view on a layer that exists. An intermediate layer in view that the glyph in view
   * has no drawing for falls back to its master (#251), and s.viewNote says so once ("A has no {500} layer;
   * showing Light."), for the status line. Returns true when the layer in view changed.
   */
  function keepMasterInView() {
    const before = s.master;
    const [mid, sid] = splitTarget(s.master);
    if (!masterById(s.font, mid)) s.master = s.font.masters.find((m) => m.id === s.font.defaultMaster)?.id ?? s.font.masters[0].id;
    // A glyph that is gone (renamed, deleted) is checked once ensureView has followed it, not here.
    else if (sid && currentGlyph() && !layerInView(currentGlyph(), s.master)) {
      const known = (s.font.designspace?.intermediates ?? []).find((/** @type {any} */ im) => im.id === sid && im.master === mid);
      s.viewNote = known
        ? `${s.glyph} has no ${known.name} layer; showing ${masterById(s.font, mid)?.name ?? mid}.`
        : `The ${targetLabel(s.font, s.master)} layer is gone; showing ${masterById(s.font, mid)?.name ?? mid}.`;
      s.master = mid;
    }
    if (s.master === before) return false;
    s.selection.clear();
    return true;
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
        unitsPerEm: unitsPerEmOf(s.font),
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
    keepMasterInView();
    // The same glyph under a new name (a rename, or undoing one) keeps its selection and highlight.
    if (!beforeId || glyphIdOf(s.font, s.glyph) !== beforeId) { s.selection.clear(); s.highlight = null; }
    return true;
  }

  /** The live outline of a layer: its treatments applied. Cached per layer. */
  function liveOf(layer, masterId = s.master) {
    // An intermediate layer is drawn with its master's treatment defaults.
    return liveLayer(layer, treatmentEnv(s.font, masterOfTarget(masterId)));
  }

  /** What a layer draws: its live outline plus its components, flattened (ids prefixed c3:...). */
  function inkOf(layer, masterId = s.master) {
    const live = liveOf(layer, masterId);
    if (!layer.components?.length) return live;
    return { ...live, layer: { ...live.layer, paths: [...live.layer.paths, ...componentPaths(layer, componentFont(layer, masterId))] } };
  }

  // On an intermediate layer ('m1~i1') a component draws its base as the font draws it at that location:
  // the base's own intermediate drawing when it has one there, else the base blended there. That is what
  // export does with a composite at a brace layer (slice 3), so the canvas matches the font (#251 follow-up).
  /** @type {{ font: any, key: string, view: any } | null} */
  let componentCache = null;
  /** @param {any} layer @param {string} target */
  function componentFont(layer, target) {
    const [mid, sid] = splitTarget(target);
    const im = sid ? (s.font.designspace?.intermediates ?? []).find((/** @type {any} */ x) => x.id === sid && x.master === mid) : null;
    if (!im) return s.font;
    const names = new Set();
    for (const c of layer.components) { names.add(c.base); componentClosure(s.font, c.base, names); }
    const key = `${target}|${[...names].sort().join(',')}`;
    if (componentCache?.font === s.font && componentCache.key === key) return componentCache.view;
    const axes = designAxes(s.font);
    const location = { ...Object.fromEntries(axes.map((/** @type {any} */ a) => [a.tag, a.default])), ...masterById(s.font, mid)?.location, ...im.location };
    const glyphs = { ...s.font.glyphs };
    for (const name of names) {
      const g = s.font.glyphs[name];
      if (!g || isSmart(g)) continue; // a smart part keeps its own drawing at the placement's values
      const r = glyphAt(s.font, name, location, { axes });
      if (r.layer) glyphs[name] = { ...g, layers: { ...g.layers, [mid]: { ...r.layer, masterId: mid } } };
    }
    const view = { ...s.font, glyphs };
    componentCache = { font: s.font, key, view };
    return view;
  }

  /**
   * Endings inferred from a glyph's outline that every master agrees on, by segment id,
   * in the default master's order: [{ segment, nodes, part: 'terminal' }].
   */
  function inferredEndings(g) {
    const mids = s.font.masters.map((m) => m.id).filter((mid) => g.layers[mid]);
    if (!mids.length) return [];
    const per = mids.map((mid) => {
      const italicAngle = masterById(s.font, mid)?.metrics?.italicAngle ?? 0;
      return anatomyOf(g.layers[mid], { upm: unitsPerEmOf(s.font), italicAngle }).endings;
    });
    return per[0].filter((e) => per.every((list) => list.some((x) => x.segment === e.segment)))
      .map((e) => ({ segment: e.segment, nodes: [e.from, e.to], part: 'terminal' }));
  }



  /** The point-id renaming the layer in view is at (renamePoints marks it), for pruneSelection. */
  function viewIdEpoch() { return layerInView(currentGlyph(), s.master)?.idEpoch ?? 0; }

  /**
   * Drop selected ids that no longer exist. epochBefore: the view's viewIdEpoch() before the change;
   * when point ids were renamed since (renamePoints, or its undo) they name other points, so the
   * selection, highlight and picked cut are dropped whole (#65).
   */
  function pruneSelection(epochBefore) {
    const layer = layerInView(currentGlyph(), s.master);
    if (!layer) return;
    if (epochBefore !== undefined && epochBefore !== (layer.idEpoch ?? 0)) { s.selection.clear(); s.highlight = null; s.cutPick = null; }
    // A selected anchor stays selected while it exists, like a point.
    const anchors = new Set((layer.anchors ?? []).map((a) => a.id));
    for (const id of [...s.selection]) if (!findPoint(layer, id) && !anchors.has(id)) s.selection.delete(id);
  }


  return {
    currentGlyph, glyphsInView, occurrenceInView, referents, selectionCounts, selectionSummary,
    proofRuns, proofGapNow, dropStaleProofGap, keepMasterInView, designspaceContext, ensureView,
    liveOf, inkOf, inferredEndings, viewIdEpoch, pruneSelection,
  };
}
