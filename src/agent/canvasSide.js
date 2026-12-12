// The canvas side of the session: what the canvas calls while the person edits
// (preview, commitSteps, selection, scenes, glyph and master in view). Drags go
// through the same operations as the agent's edits.

import { registry } from '../ops/index.js';
import { runStepsOnGlyph } from '../core/compose.js';
import { masterById } from '../core/model.js';
import { SCENES, sceneById } from '../core/scenes.js';

/** shared: the session's state and helpers, built by createSession in session.js. */
export function canvasSide(shared) {
  const { s, emit, currentGlyph, finish, replaceGlyph, summarizeWarnings, pruneSelection } = shared;

  return {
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
     * no op, no undo step. The selection stays when the glyph does.
     * @param {number} index
     */
    setOccurrence(index) {
      const names = shared.glyphsInView();
      if (!Number.isInteger(index) || !names[index]) throw new Error(`No occurrence ${index}: the line has ${names.length} glyphs (${names.join(' ')}), counted from 0.`);
      if (names[index] !== s.glyph) { s.glyph = names[index]; s.selection.clear(); s.highlight = null; }
      s.occurrence = index;
      emit('glyph');
      return index;
    },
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
    setGlyph(name) { if (s.font.glyphs[name]) { s.glyph = name; s.occurrence = null; s.selection.clear(); s.highlight = null; emit('glyph'); } },
    setMaster(id) { if (masterById(s.font, id)) { s.master = masterById(s.font, id).id; s.selection.clear(); emit('master'); } },
    clearHighlight() { s.highlight = null; s.lastFind = null; emit('highlight'); },
    /** The opt-in "move in all masters" mode for gestures. */
    setAllMasters(on) { s.allMasters = !!on; emit('mode'); },
  };
}
