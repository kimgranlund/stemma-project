// The session's view tool: what the canvas and the page show, set by the agent, the CLI or a
// script (docs/design/agent-tool-api.md, "The agent changes the view"). One call sets any of the
// scene and split, the text line and its occurrence, the Proof's text, gap, kerning and calt, the
// glyph and master in view, the selection, the all-masters mode, the zones overlay, the Masters
// inspector, cut mode and the picked cut, and (in the page) the open pane, the right tab, the
// canvas tool and the zoom. A view change is never an undo step and never touches the font.
//
// The parts apply in a fixed order, the one replay needs: split and focus, scene, line and proof
// text, glyph and master (each clears the selection), selection, modes, page parts. Every field is
// checked before any applies, and a failure part-way puts the view back, so a refused call changes nothing.

import { masterById, glyphNamed } from '../core/model.js';
import { namesForText } from '../core/text.js';
import { sceneById } from '../core/scenes.js';
import { PAGE_ACTIONS } from '../tools/modelTools.js';

/** The view fields a call can change, so a refused call puts them back. */
const VIEW_STATE = ['scene', 'split', 'focus', 'line', 'lineText', 'occurrence', 'proofText', 'proofGap', 'proofKerning', 'proofFeatures', 'glyph', 'master', 'allMasters', 'showZones', 'hidden', 'inspect', 'cutMode', 'cutPick'];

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
      check(req);
      const kept = Object.fromEntries(VIEW_STATE.map((k) => [k, s[k]]));
      const keptSelection = [...s.selection];
      const keptUi = { ...s.ui };
      try { return apply(req); } catch (err) {
        // A failure the checks could not see (an occurrence out of range): the view goes back as it was.
        Object.assign(s, kept);
        s.selection = new Set(keptSelection);
        s.ui = keptUi;
        for (const why of ['scene', 'glyph', 'master', 'selection', 'mode']) shared.emit(why);
        throw err;
      }
    },
  };

  /** Resolve a master by id or name, or null. */
  function masterOf(/** @type {any} */ name) {
    return masterById(s.font, name) ?? s.font.masters.find((/** @type {any} */ x) => x.name.toLowerCase() === String(name).toLowerCase()) ?? null;
  }

  /**
   * Every field checked against the view it will meet, before anything changes.
   * @param {ViewRequest} req
   */
  function check(req) {
    const split = req.split === undefined ? s.split : req.split === 'off' ? null : req.split;
    if (req.split !== undefined && req.split !== 'off' && !sceneById(req.split)) throw new Error(`view: no scene "${req.split}" for split. Scenes: letter, line, masters, proof, grid, table, or off.`);
    if (req.focus === 'split' && !split) throw new Error('view: focus split needs a split; give a split scene first');
    if (req.scene !== undefined && !sceneById(req.scene)) throw new Error(`view: no scene "${req.scene}". Scenes: letter, line, masters, proof, grid, table.`);
    let glyph = s.glyph;
    if (req.line) {
      const names = namesForText(s.font, req.line);
      if (!names.length) throw new Error(`view: no glyph in this font spells "${req.line}"`);
      if (!names.includes(glyph)) glyph = names[0];
    }
    if (req.glyph !== undefined) {
      if (!glyphNamed(s.font, req.glyph)) throw new Error(`view: no glyph ${req.glyph} in this font. context lists the glyphs.`);
      glyph = req.glyph;
    }
    let master = s.master;
    if (req.master !== undefined) {
      const m = masterOf(req.master);
      if (!m) throw new Error(`view: no master ${req.master}. Masters: ${s.font.masters.map((/** @type {any} */ x) => x.name).join(', ')}.`);
      master = m.id;
    }
    if (req.compare !== undefined && req.compare !== 'auto' && !masterOf(req.compare)) throw new Error(`view: no master ${req.compare} to compare with. Masters: ${s.font.masters.map((/** @type {any} */ x) => x.name).join(', ')}, or auto.`);
    const layer = s.font.glyphs[glyph].layers[master];
    if (req.select !== undefined) {
      const have = new Set([...(layer?.paths ?? []).flatMap((/** @type {any} */ p) => p.points.map((/** @type {any} */ q) => q.id)), ...(layer?.anchors ?? []).map((/** @type {any} */ a) => a.id)]);
      const missing = req.select.map((x) => String(x).split('/').pop() ?? '').filter((id) => !have.has(id));
      if (missing.length) throw new Error(`view: no ${missing.join(', ')} in ${glyph} (${masterName(master)}); select takes ids of points or anchors in the glyph in view, [] clears it`);
    }
    if (req.cut !== undefined && !(layer?.treatments ?? []).some((/** @type {any} */ x) => x.id === req.cut)) throw new Error(`view: no placed treatment ${req.cut} in ${glyph} (${masterName(master)}); cuts lists them`);
    if (req.zoom !== undefined && req.zoom !== 'fit' && !(typeof req.zoom === 'number' && req.zoom > 0)) throw new Error(`zoom is "fit" or a scale above 0 (1 is 100%), not ${req.zoom}`);
    if (req.offer !== undefined && !Object.hasOwn(PAGE_ACTIONS, req.offer)) throw new Error(`no page action "${req.offer}". Page actions: ${Object.keys(PAGE_ACTIONS).join(', ')}.`);
    const m = s.ui?.manifest;
    if (m) {
      for (const [k, list] of /** @type {const} */ ([['pane', 'panes'], ['tab', 'tabs'], ['tool', 'tools']])) {
        const v = req[k];
        if (v === undefined || (k === 'pane' && v === 'closed')) continue;
        if (!m[list].some((/** @type {any} */ x) => x.id === v)) throw new Error(`setUi: no ${k} "${v}". ${k[0].toUpperCase()}${k.slice(1)}s: ${m[list].map((/** @type {any} */ x) => x.id).join(', ')}.`);
      }
    }
  }

  /**
   * Apply a checked request in the fixed order.
   * @param {ViewRequest} req
   */
  function apply(req) {
    {
      const c = canvas();
      const notes = [];
      if (req.split !== undefined) c.setSplit(req.split === 'off' ? null : req.split);
      if (req.focus !== undefined) {
        if (req.focus === 'split' && !s.split) throw new Error('view: focus split needs a split; give a split scene first');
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
        if (!glyphNamed(s.font, req.glyph)) throw new Error(`view: no glyph ${req.glyph} in this font. context lists the glyphs.`);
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
    }
  }
}
