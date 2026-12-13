// The session's view tool: what the canvas and the page show, set by the agent, the CLI or a
// script (docs/design/agent-tool-api.md, "The agent changes the view"). One call sets any of the
// scene and split, the text line and its occurrence, the Proof's text, gap, kerning and calt, the
// glyph and master in view, the selection, the all-masters mode, the zones overlay, the Masters
// inspector, cut mode and the picked cut, and (in the page) the open pane, the right tab, the
// canvas tool and the zoom. A view change is never an undo step and never touches the font.
//
// The parts apply in a fixed order, the one replay needs: split and focus, scene, line and proof
// text, glyph and master (each clears the selection), selection, modes, page parts.

import { masterById } from '../core/model.js';
import { namesForText } from '../core/text.js';

/**
 * What view() takes. Every field is optional; a field left out keeps its value.
 * @typedef {{
 *   scene?: string, split?: string, focus?: 'main' | 'split',
 *   line?: string, at?: number, proofText?: string,
 *   glyph?: string, master?: string, select?: string[],
 *   gap?: number | 'off', kerning?: boolean, calt?: boolean,
 *   zones?: boolean, inspect?: boolean, compare?: string, allMasters?: boolean,
 *   cutMode?: boolean, cut?: string,
 *   pane?: string, tab?: string, tool?: string, zoom?: 'fit' | number, offer?: string, why?: string,
 * }} ViewRequest
 */

/** shared: the session's state and helpers, built by createSession in session.js. */
export function viewTools(shared) {
  const { s, glyphsInView, masterName, screenNow } = shared;
  /** The canvas side, set after it is built (session.js). */
  const canvas = () => shared.api.canvas;

  /** The view as the agent reads it back after a change. */
  function summary(notes) {
    return {
      scene: s.scene, ...(s.split ? { split: s.split, focus: s.focus } : {}),
      glyph: s.glyph, master: masterName(s.master), inView: glyphsInView(),
      selection: [...s.selection], allMasters: !!s.allMasters,
      ...(s.proofText != null ? { proofText: s.proofText } : {}),
      ...(s.proofGap ? { gap: canvas().proofGap() } : {}),
      view: screenNow(),
      ...(notes.length ? { notes } : {}),
    };
  }

  return {
    /**
     * Change what the canvas and the page show. Returns the view afterwards.
     * @param {ViewRequest} [req]
     */
    view(req = {}) {
      const c = canvas();
      const notes = [];
      if (req.split !== undefined) c.setSplit(req.split === 'off' ? null : req.split);
      if (req.focus !== undefined) {
        if (req.focus === 'split' && !s.split) throw new Error('view: focus split needs a split; give split proof, grid or table first');
        c.setFocus(req.focus);
      }
      if (req.scene !== undefined) c.setScene(req.scene);
      if (req.line !== undefined) {
        const names = namesForText(s.font, req.line);
        if (req.line && !names.length) throw new Error(`view: no glyph in this font spells "${req.line}"`);
        c.setLine(names.length ? names : null, { text: req.line || null });
        if (names.length && !names.includes(s.glyph)) c.setGlyph(names[0]);
      }
      if (req.at !== undefined) c.setOccurrence(req.at);
      if (req.proofText !== undefined) c.setProofText(req.proofText);
      if (req.glyph !== undefined) {
        if (!s.font.glyphs[req.glyph]) throw new Error(`view: no glyph ${req.glyph} in this font. context lists the glyphs.`);
        c.setGlyph(req.glyph);
      }
      if (req.master !== undefined) {
        const m = masterById(s.font, req.master) ?? s.font.masters.find((/** @type {any} */ x) => x.name.toLowerCase() === String(req.master).toLowerCase());
        if (!m) throw new Error(`view: no master ${req.master}. Masters: ${s.font.masters.map((/** @type {any} */ x) => x.name).join(', ')}.`);
        c.setMaster(m.id);
      }
      if (req.select !== undefined) {
        const layer = s.font.glyphs[s.glyph].layers[s.master];
        const have = new Set([...(layer?.paths ?? []).flatMap((/** @type {any} */ p) => p.points.map((/** @type {any} */ q) => q.id)), ...(layer?.anchors ?? []).map((/** @type {any} */ a) => a.id)]);
        const ids = req.select.map((x) => String(x).split('/').pop() ?? '');
        const missing = ids.filter((id) => !have.has(id));
        if (missing.length) throw new Error(`view: no ${missing.join(', ')} in ${s.glyph} (${masterName(s.master)}); select takes ids of points or anchors in the glyph in view, [] clears it`);
        c.setSelection(ids, { byAgent: true });
      }
      if (req.allMasters !== undefined) c.setAllMasters(req.allMasters);
      if (req.gap !== undefined) c.setProofGap(req.gap === 'off' ? null : req.gap);
      if (req.kerning !== undefined) c.setProofKerning(req.kerning);
      if (req.calt !== undefined) c.setProofFeature('calt', req.calt);
      if (req.zones !== undefined) c.setShowZones(req.zones);
      if (req.inspect !== undefined) c.setInspect(req.inspect ? {} : null);
      if (req.compare !== undefined) c.setInspect({ compare: req.compare === 'auto' ? null : req.compare });
      if (req.cutMode !== undefined) c.setCutMode(req.cutMode);
      if (req.cut !== undefined) {
        // A placed treatment by id (t1), as cuts lists them: the same pick a click in cut mode makes.
        const layer = s.font.glyphs[s.glyph].layers[s.master];
        const t = (layer?.treatments ?? []).find((/** @type {any} */ x) => x.id === req.cut);
        if (!t) throw new Error(`view: no placed treatment ${req.cut} in ${s.glyph} (${masterName(s.master)}); cuts lists them`);
        c.setCutMode(true);
        c.pickCut({ hit: { target: t.target, treatment: t.id, type: t.type, distance: 0 } });
      }
      const page = {};
      for (const k of /** @type {const} */ (['pane', 'tab', 'tool', 'zoom', 'offer', 'why'])) if (req[k] !== undefined) page[k] = req[k];
      let offered = null;
      if (Object.keys(page).length) {
        const r = c.requestUi(page);
        if (r.note) notes.push(r.note);
        offered = r.offered ?? null;
      }
      return { ...summary(notes), ...(offered ? { offered: `A button "${offered}" is in the chat; the person clicks it.` } : {}) };
    },
  };
}
