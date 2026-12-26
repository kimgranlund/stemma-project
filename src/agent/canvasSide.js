// The canvas side of the session: what the canvas calls while the person edits
// (preview, commitSteps, selection, scenes, glyph and master in view). Drags go
// through the same operations as the agent's edits.

import { registry } from '../kernel/index.js';
import { runStepsOnFont } from '../core/compose.js';
import { seqFloorOf } from './seqFloor.js';
import { resolveBindings } from '../core/bindings.js';
import { masterById, defaultMasterOf, splitTarget, layerInView, glyphNamed } from '../core/model.js';
import { SCENES, sceneById, VIEW_PARTS } from '../core/scenes.js';
import { glyphIdOf } from '../core/ids.js';
import { kerningGaps } from '../core/kerning.js';
import { PAGE_ACTIONS, jsonBody } from '../tools/modelTools.js';
import { changesNothing, readOnlyRefusal, refuseDesignersStep } from './commitTools.js';

/** How many find lines the Find pane remembers. */
const RECENT_FINDS = 8;
/** @import { TicketCard } from '../diag/tickets.js' */

/** shared: the session's state and helpers, built by createSession in session.js. */

export function canvasSide(shared) {
  const { s, emit, currentGlyph, keepMasterInView, finish, diffGlyphs, applyGlyphChanges, summarizeWarnings, pruneSelection, proofRuns, proofGapNow: currentGap } = shared;

  /** The page's handler for requestUi, or null outside the page. */
  let pageHandler = null;

  /**
   * A gesture's warnings without the placements that could not follow before it either: edit says those each time, and
   * a drag would repeat them at every release. Asked before the gesture lands.
   * @param {{ code: string, message: string, glyph?: string }[]} warnings
   */
  function newWarnings(warnings) {
    if (!warnings.some((w) => w.code === 'bindingUnresolved')) return warnings;
    const before = resolveBindings(s.font, [s.glyph]).problems;
    return warnings.filter((w) => w.code !== 'bindingUnresolved' || !before.some((p) => w.glyph === p.glyph && w.message.startsWith(`${p.glyph} ${p.id}: ${p.reason};`)));
  }

  const side = {
    /** Show a transient glyph during a drag; nothing reaches history. */
    preview(glyphData) {
      s.preview = glyphData ? { glyph: s.glyph, data: glyphData } : null;
      emit('preview');
    },
    /**
     * Run steps from the canvas as one undo step (a gesture). Same operations, same log, and a
     * `gesture` line in the session script (record: false when the gesture command itself runs it).
     * Placements in other glyphs bound live to what moved follow in the same step, as with edit (#970).
     * @param {any[]} steps @param {string} label @param {{ allMasters?: boolean, record?: boolean }} [opts]
     */
    commitSteps(steps, label, { allMasters = s.allMasters || undefined, record = true } = {}) {
      // A gesture writes the glyph directly, so a caller that changes nothing (a CI run replaying one) is refused here.
      if (changesNothing(shared.callerNow())) throw readOnlyRefusal('gesture', shared.callerNow(), 'run a canvas gesture');
      refuseDesignersStep(shared.callerNow(), 'gesture', 'run a canvas gesture', 'Make the change with edit, which takes the same steps.');
      const before = shared.script.begin();
      const given = label;
      const g = currentGlyph();
      const onFont = steps.find((step) => registry.has(step?.op) && registry.get(step.op).scope === 'font');
      if (onFont) throw new Error(`gesture: ${onFont.op} works on the font, and a gesture on the glyph in view; run it with edit.`);
      // Each step runs on the glyph in view, whatever glyph it names.
      const r = runStepsOnFont(registry, s.font, s.master, steps.map((step) => ({ ...step, glyph: s.glyph })), { allMasters, ...seqFloorOf(s, shared.script, shared.whoNow().replay) });
      shared.script.useOps(steps.map((step) => step.op));
      const { before: was, after } = diffGlyphs(s.font, r.font);
      /** @type {Record<string, { before: any, after: any }>} */
      const glyphs = { [s.glyph]: { before: g, after: g } };
      for (const name of Object.keys(after)) glyphs[name] = { before: was[name], after: finish(was[name], after[name]) };
      const warnings = newWarnings(r.warnings);
      s.preview = null;
      applyGlyphChanges(Object.fromEntries(Object.entries(glyphs).map(([name, x]) => [name, x.after])));
      if (allMasters && registry.get(steps[0]?.op)?.masters !== 'all') label = `${label} (all masters)`;
      const entry = { label, ...shared.stepAuthor(shared.callerNow()), glyphs };
      s.undoStack.push(entry);
      shared.unseen.moved(entry, 'redo', false);
      s.redoStack = [];
      pruneSelection();
      s.log.push({ tool: 'gesture', label, steps, glyph: s.glyph, master: s.master, ...(allMasters !== undefined ? { allMasters } : {}) });
      // The script line replays the gesture through the same method, on the glyph and master the view lines name.
      const scope = allMasters === true ? ' --all-masters' : allMasters === false ? ' --this-master' : '';
      if (record) shared.script.record(`gesture ${jsonBody(steps, `${scope} -- ${given}`)}${scope} -- ${given}`, { by: 'person', before });
      emit('gesture');
      return { warnings: summarizeWarnings(warnings) };
    },
    /**
     * Treatment editing mode: the canvas marks treatment targets (cuts) and a click picks one
     * instead of selecting points. Picking never changes the outline.
     */
    setCutMode(on) { s.cutMode = !!on; if (!on) s.cutPick = null; emit('selection'); },
    /** Show the master's overshoot zones on the canvas, with the nodes inside or outside them marked (#78). */
    setShowZones(on) { s.showZones = !!on; emit('selection'); },
    /**
     * Show or hide one part of the glyph on the canvas (VIEW_PARTS in src/core/scenes.js), as Glyphs' View menu does.
     * A view change: no op, no undo step. Returns the parts now hidden.
     * @param {string} part @param {boolean} on
     */
    setShown(part, on) {
      if (!VIEW_PARTS.some((p) => p.id === part)) throw new Error(`No view part "${part}"; the parts are ${VIEW_PARTS.map((p) => p.id).join(', ')}`);
      const rest = (s.hidden ?? []).filter((/** @type {string} */ x) => x !== part);
      s.hidden = on ? rest : VIEW_PARTS.map((p) => p.id).filter((id) => rest.includes(id) || id === part);
      emit('selection');
      return s.hidden;
    },
    /**
     * The Masters scene's inspector (#65): on, it draws each source's path order, first nodes and
     * direction, the actual midpoint, and (each switch on its own) segment types and displaced
     * landmarks. A view change: no op, no undo step, so picking another comparison source never
     * moves a point. null turns it off; fields left out keep their value. compare is a master id
     * or name, or null for the master in view (or the first master with a finding).
     * @param {{ compare?: string | null, segments?: boolean, landmarks?: boolean } | null} next
     */
    setInspect(next) {
      if (next == null) { if (s.inspect) { s.inspect = null; emit('selection'); } return null; }
      const was = s.inspect ?? { compare: null, segments: true, landmarks: true };
      let compare = next.compare === undefined ? was.compare : next.compare;
      if (compare != null) {
        const m = masterById(s.font, compare);
        if (!m) throw new Error(`No master ${compare}. Masters: ${s.font.masters.map((x) => x.name).join(', ')}; or "auto" for the master in view.`);
        if (m.id === defaultMasterOf(s.font).id) throw new Error(`${m.name} is the default master, the reference the inspector compares against; pick another master, or "auto".`);
        compare = m.id;
      }
      s.inspect = { compare, segments: next.segments ?? was.segments, landmarks: next.landmarks ?? was.landmarks };
      // Turning it on opens the Masters scene, where it draws (the pane, the CLI and the agent alike).
      // Unless a half shows it already: the focused half's scene becomes Masters.
      if (s.scene !== 'masters' && s.split !== 'masters') {
        if (s.split && s.focus === 'split') s.split = 'masters'; else s.scene = 'masters';
        emit('scene');
      }
      emit('selection');
      return s.inspect;
    },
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
    /**
     * The edit view's text line: glyph names, and the text that spelled them when one did (its
     * spaces and missing characters break pairs). The occurrence goes back to the glyph's first.
     * @param {string[] | null} names
     * @param {{ text?: string | null }} [opts]
     */
    setLine(names, { text = null } = {}) {
      s.line = Array.isArray(names) && names.length ? [...names] : null;
      s.lineText = s.line && typeof text === 'string' ? text : null;
      s.occurrence = null;
      emit('glyph');
    },
    /**
     * Edit one occurrence in the line (issue #63): index counts from 0 over the glyphs in view,
     * so the second V of "AVAV" (index 3) stays apart from the first (index 1). A view change:
     * no op, no undo step. Another occurrence of the same glyph keeps the selection, because the
     * points are the same points.
     * @param {number} index
     */
    setOccurrence(index) {
      const names = shared.glyphsInView();
      if (!Number.isInteger(index) || !names[index]) throw new Error(`No occurrence ${index}: the line has ${names.length} glyphs (${names.join(' ')}), counted from 0.`);
      let fell = false;
      if (names[index] !== s.glyph) { s.glyph = names[index]; s.selection.clear(); s.highlight = null; fell = keepMasterInView(); }
      s.occurrence = { index, glyphId: glyphIdOf(s.font, s.glyph) };
      emit('glyph');
      if (fell) emit('master');
      return index;
    },
    /**
     * The scene of the focused half (src/core/scenes.js): letter, line, masters, proof, grid or table.
     * Either half can show any scene; two editing halves edit the same glyph, master and selection.
     */
    setScene(id) {
      const sc = sceneById(id);
      if (!sc) throw new Error(`Unknown scene "${id}". Scenes: ${SCENES.map((x) => x.id).join(', ')}.`);
      if (s.split && s.focus === 'split') {
        if (s.split !== sc.id) { s.split = sc.id; emit('scene'); }
        return sc.id;
      }
      if (s.scene !== sc.id) { s.scene = sc.id; emit('scene'); }
      return sc.id;
    },
    /**
     * Split the canvas: id is the split half's scene (any scene; letter, line or masters makes it a
     * second editing canvas on the same glyph); null or false closes the split.
     */
    setSplit(id) {
      if (id == null || id === false) {
        if (s.split) { s.split = null; s.focus = 'main'; emit('scene'); }
        return null;
      }
      const sc = sceneById(id);
      if (!sc) throw new Error(`The split half shows a scene (${SCENES.map((x) => x.id).join(', ')}), not "${id}"; as in "scene split masters".`);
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
    setProofText(text) {
      const next = typeof text === 'string' && text.length ? text : null;
      if (next !== s.proofText) s.proofGap = null; // a gap is an index into the text, so a new text drops it
      s.proofText = next;
      emit('scene');
    },
    /**
     * Pick the gap between two letters of the Proof text (#72): index i is the gap after the
     * text's i-th run, counted from 0 (a character, a space, or one /name), and both sides must
     * be glyphs. null clears it. The gap is kept by glyph ids and dropped when the text no longer
     * has that pair there. Returns { index, pair } with the pair's names, or null.
     */
    setProofGap(index) {
      if (index == null) { if (s.proofGap) { s.proofGap = null; emit('scene'); } return null; }
      const runs = proofRuns();
      const gaps = kerningGaps(runs);
      if (!gaps.includes(index)) throw new Error(`No gap ${index} between two letters in the proof text. ${gapList(runs, gaps)}`);
      s.proofGap = { index, ids: [glyphIdOf(s.font, runs[index].glyph), glyphIdOf(s.font, runs[index + 1].glyph)] };
      emit('scene');
      return currentGap();
    },
    /** The picked gap as it stands now, { index, pair } with current names, or null. */
    proofGap: currentGap,
    /**
     * The active occurrence of the sample showing in Proof (#86): { sample, index, text }, index
     * into the text's characters (null when the sample has no active letter yet), or null. The files service sets it on recall, step and cancel; it
     * shows only while the proof text is the sample's text.
     */
    setProofOccurrence(occ) {
      const next = occ ? { sample: String(occ.sample), index: occ.index == null ? null : Number(occ.index), text: String(occ.text) } : null;
      if (JSON.stringify(next) !== JSON.stringify(s.proofOccurrence)) { s.proofOccurrence = next; emit('scene'); }
      return next;
    },
    /** Kerning in the Proof scene on or off. Off is a view switch: the kerning data stays as it is. */
    setProofKerning(on) { if (s.proofKerning !== !!on) { s.proofKerning = !!on; emit('scene'); } return s.proofKerning; },
    /**
     * Find lines run in the Find pane, newest first, put before those it has: each line once, the last RECENT_FINDS of
     * them. View state: no undo step. With after, they go behind, as a reopened project's do behind any run meanwhile.
     * @param {string[]} lines @param {{ after?: boolean }} [opts]
     */
    addRecentFinds(lines, { after = false } = {}) {
      const all = after ? [...s.recentFinds, ...lines] : [...lines, ...s.recentFinds];
      s.recentFinds = [...new Set(all.map((l) => l.trim()).filter(Boolean))].slice(0, RECENT_FINDS);
      emit('recent-finds');
    },
    /** The project's features.fea files, one { ufo, path, definesCalt } per master's UFO that has one; null when none was read. */
    setFeatureCode(files) { s.featureCode = files ? [files].flat().map((f) => ({ ufo: f.ufo ?? null, path: f.path, definesCalt: !!f.definesCalt })) : null; emit('scene'); },
    /** Turn a feature the Proof simulates on or off (calt only, for now). The font is not changed. */
    setProofFeature(tag, on) {
      if (tag !== 'calt') throw new Error(`scene features: the proof simulates calt only, not ${tag}`);
      if (s.proofFeatures[tag] !== !!on) { s.proofFeatures = { ...s.proofFeatures, [tag]: !!on }; emit('scene'); }
      return s.proofFeatures;
    },
    setGlyph(name) {
      if (!glyphNamed(s.font, name)) return;
      s.glyph = name; s.occurrence = null; s.selection.clear(); s.highlight = null; s.cutPick = null;
      const fell = keepMasterInView(); // an intermediate layer this glyph has no drawing for falls back to its master
      emit('glyph');
      if (fell) emit('master');
    },
    /**
     * Put a layer in view: a master (by id or name), or one of the glyph in view's intermediate layers as a layer
     * target, 'm1~i1' or 'Light~i1' (#251). An intermediate the glyph has no drawing for is refused, with the reason.
     * @param {string} id
     */
    setMaster(id) {
      const [mid, sid] = splitTarget(id);
      const m = masterById(s.font, mid);
      if (!m) return;
      const target = sid ? `${m.id}~${sid}` : m.id;
      if (sid && !(s.font.designspace?.intermediates ?? []).some((/** @type {any} */ im) => im.id === sid && im.master === m.id)) throw new Error(`No intermediate layer ${sid} in master ${m.name}. Intermediates: ${(s.font.designspace?.intermediates ?? []).filter((/** @type {any} */ im) => im.master === m.id).map((/** @type {any} */ im) => `${m.name}~${im.id} ${im.name}`).join(', ') || 'none'}.`);
      if (sid && !layerInView(currentGlyph(), target)) throw new Error(`${s.glyph} has no layer at ${m.name}~${sid}; open a glyph that has one, or add it with addIntermediate.`);
      s.master = target; s.viewNote = null; s.selection.clear(); emit('master'); // a fallback note from a glyph opened just before is stale now
    },
    clearHighlight() { s.highlight = null; s.lastFind = null; emit('highlight'); },
    /**
     * What the page shows around the canvas, for the agent's context (docs/design/agent-tool-api.md,
     * "What the agent sees of the screen"). The page sets the manifest once and then the pane, tab or
     * tool as each changes; fields left out keep their value, and pane null means the left pane is
     * closed. A view record only: no op, no undo step, no emit, since nothing on screen redraws from it.
     * @param {{ manifest?: any, pane?: string | null, tab?: string, tool?: string }} next
     */
    setUi(next) {
      const ui = { ...s.ui, ...(next.manifest !== undefined ? { manifest: next.manifest } : {}) };
      const known = (kind, list, value) => {
        if (value == null || !ui.manifest) return value ?? null;
        if (!ui.manifest[list].some((x) => x.id === value)) throw new Error(`setUi: no ${kind} "${value}". ${kind[0].toUpperCase()}${kind.slice(1)}s: ${ui.manifest[list].map((x) => x.id).join(', ')}.`);
        return value;
      };
      if (next.pane !== undefined) ui.pane = known('pane', 'panes', next.pane);
      if (next.tab !== undefined) ui.tab = known('tab', 'tabs', next.tab);
      if (next.tool !== undefined) ui.tool = known('tool', 'tools', next.tool);
      s.ui = ui;
      return ui;
    },
    /**
     * Ask the page to open a pane, show a tab, take a tool or zoom (the view tool; docs/design/agent-tool-api.md).
     * In the page a handler (src/app.js) carries it out and reports back through setUi; with no page
     * (a test, the command line) pane, tab and tool are recorded as they are and zoom has nothing to do.
     * Ids are checked against the UI manifest when there is one. Returns { ui, note? }.
     * offer puts a button for a PAGE_ACTIONS step in the chat; run (the person's CLI only) starts one.
     * @param {{ pane?: string | null, tab?: string, tool?: string, zoom?: 'fit' | number, offer?: string, run?: string, why?: string }} next
     */
    requestUi(next) {
      const { zoom, offer, run, why, ...parts } = next;
      if (parts.pane === 'closed') parts.pane = null;
      if (zoom !== undefined && zoom !== 'fit' && !(typeof zoom === 'number' && zoom > 0)) throw new Error(`zoom is "fit" or a scale above 0 (1 is 100%), not ${zoom}`);
      for (const a of [offer, run]) if (a !== undefined && !Object.hasOwn(PAGE_ACTIONS, a)) throw new Error(`no page action "${a}". Page actions: ${Object.keys(PAGE_ACTIONS).join(', ')}.`);
      // Checked first, so a bad id changes nothing on the page either.
      side.setUi(parts);
      if (!pageHandler) {
        if (run !== undefined) throw new Error(`${PAGE_ACTIONS[run]} needs the page: it is a step in the browser, not in the font.`);
        const notes = [...(zoom !== undefined ? ['No page is attached, so there is no zoom to set.'] : []), ...(offer !== undefined ? [`No page is attached, so there is no button to offer; the person picks "${PAGE_ACTIONS[offer]}" in the app.`] : [])];
        return { ui: s.ui, ...(notes.length ? { note: notes.join(' ') } : {}) };
      }
      pageHandler({ ...parts, ...(zoom !== undefined ? { zoom } : {}), ...(offer !== undefined ? { offer: { id: offer, label: PAGE_ACTIONS[offer], why } } : {}), ...(run !== undefined ? { run } : {}) });
      return { ui: s.ui, ...(offer !== undefined ? { offered: PAGE_ACTIONS[offer] } : {}) };
    },
    /**
     * The page's handler for requestUi: it opens the pane, selects the tab, takes the tool and zooms.
     * @param {((req: { pane?: string | null, tab?: string, tool?: string, zoom?: 'fit' | number, offer?: { id: string, label: string, why?: string }, run?: string, draft?: TicketCard }) => void) | null} fn
     */
    handleUiRequests(fn) { pageHandler = fn; },
    /**
     * Show a ticket draft (tools.ticket) as a card in the chat whose button opens the Report form
     * filled in. False with no page attached: the draft stays in the session.
     * @param {TicketCard} draft
     */
    offerDraft(draft) {
      if (!pageHandler) return false;
      pageHandler({ draft });
      return true;
    },
    /** The opt-in "move in all masters" mode for gestures. */
    setAllMasters(on) { s.allMasters = !!on; emit('mode'); },
  };
  return side;
}

/** The gaps a person can pick, for an error message: "Gaps: 0 (T o), 2 (o n)" or "No gaps". */
function gapList(runs, gaps) {
  if (!gaps.length) return 'The text has no two letters side by side.';
  return `Gaps: ${gaps.slice(0, 40).map((i) => `${i} (${runs[i].glyph} ${runs[i + 1].glyph})`).join(', ')}${gaps.length > 40 ? ', …' : ''}`;
}
