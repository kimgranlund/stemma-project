// What an editing stage draws around the glyph being edited, by scene. Each
// half of a split runs this for its own scene, from the one session, so two
// editing halves always read the same glyph, master, selection and occurrence
// (docs/design/screen-layout.md, "Split"). No DOM here: Node tests call it.

import { findPoint, masterById, masterOfTarget, targetLabel } from '../core/model.js';
import { lineEntries, masterEntries, entryAt, sceneBox } from '../core/scenes.js';
import { inspectionInView } from '../core/inspection.js';
import { inspectGuides } from './inspectGuides.js';
/** @import { SceneEntry } from '../core/scenes.js' */

/**
 * The scene around the edited glyph, in font units from its origin:
 *   letter   its neighbours in the text line (or font order) as ghosts
 *   line     the whole text line in full ink; a click on a glyph edits it
 *   masters  the glyph in every other master, labelled, the selection linked; a click edits that master
 * Returns { entries, fitted?, context, labels?, marks?, guides?, span, inspectError? }.
 * @param {any} session
 * @param {string} scene letter, line or masters
 */
export function sceneContext(session, scene) {
  const s = session.state;
  const m = s.master; // the layer in view: a master, or an intermediate layer of one ('m1~i1', #251)
  const mid0 = masterOfTarget(m);
  const font = session.font;
  // Neighbours draw what they draw: treatments and components included. They stay on the master
  // when an intermediate layer is in view: only the glyph being edited is drawn from it.
  const ink = (/** @type {string} */ name, mid = mid0) => session.live(font.glyphs[name].layers[mid], mid).layer;
  const metrics = masterById(font, mid0).metrics;
  const spanOf = (/** @type {any[]} */ entries) => {
    const box = sceneBox(entries, session.layer.width);
    return [Math.round(box.xMin - 2000), Math.round(box.xMax + 2000)];
  };
  if (scene === 'masters') {
    const entries = masterEntries(font, s.glyph, m);
    const base = metrics.descender ?? -250;
    const labels = [{ x: session.layer.width / 2, y: base - 90, text: targetLabel(font, m), active: true },
      ...entries.map((e) => ({ x: e.offset + e.width / 2, y: base - 90, text: e.name }))];
    // Linked: the selected points' twins (ids are shared across masters).
    const marks = [];
    for (const e of entries) {
      const layer = font.glyphs[s.glyph].layers[e.master];
      for (const id of s.selection) {
        const p = findPoint(layer, id)?.point;
        if (p) marks.push({ x: p.x + e.offset, y: p.y });
      }
    }
    const context = entries.map((e) => ({ layer: ink(s.glyph, e.master), offset: e.offset, cls: 'solid' }));
    if (!s.inspect) return { entries, context, labels, marks, span: spanOf(entries) };
    // The inspector (#65): guides over the sources, and the actual midpoint after the last master.
    let report = null;
    try { report = inspectionInView(font, s); } catch (err) { return { entries, context, labels, marks, span: spanOf(entries), inspectError: `Inspector: ${/** @type {Error} */ (err).message}` }; }
    const widths = Object.fromEntries(font.masters.map((/** @type {any} */ x) => [x.id, font.glyphs[s.glyph].layers[x.id]?.width ?? 0]));
    const g = inspectGuides(report, { inspect: s.inspect, master: m, entries, width: session.layer.width, metrics, widths });
    const fitted = g.box ? [...entries, { master: null, name: 'midpoint', offset: g.box.xMin, width: g.box.xMax - g.box.xMin }] : entries;
    return { entries, fitted, context: [...context, ...g.context], labels: [...labels, ...g.labels], marks, guides: g.guides, span: spanOf(fitted) };
  }
  const names = session.glyphsInView();
  // Which occurrence is edited is session state (issue #63), so the agent and the canvas agree.
  const entries = lineEntries(font, names, session.occurrence()?.index ?? names.indexOf(s.glyph), m);
  const solid = scene === 'line' ? 'solid' : null;
  return { entries, context: entries.map((e) => ({ layer: ink(e.name), offset: e.offset, cls: solid })), span: spanOf(entries) };
}

/**
 * What a click on empty canvas in the Line or Masters scene hits: the entry under the point
 * ({ master } in Masters, { index } in Line), or null. Letter has nothing to switch to.
 * @param {any} session @param {string} scene @param {{ x: number, y: number }} p
 */
export function sceneEntryAt(session, scene, p) {
  if (scene !== 'line' && scene !== 'masters') return null;
  const { entries } = sceneContext(session, scene);
  return entryAt(/** @type {SceneEntry[]} */ (entries), p, masterById(session.font, masterOfTarget(session.state.master)).metrics);
}

/**
 * The box (font units) an editing scene fits: Letter the glyph between descender and ascender,
 * Line and Masters everything in the scene, Masters with room for the master names under the baseline.
 * @param {any} session @param {string} scene
 */
export function sceneFitBox(session, scene) {
  const layer = session.layer;
  const m = masterById(session.font, masterOfTarget(session.state.master)).metrics;
  if (scene === 'letter') {
    const pts = layer.paths.flatMap((/** @type {any} */ p) => p.points);
    let xMin = 0, xMax = layer.width, yMin = m.descender ?? -250, yMax = m.ascender ?? 750;
    for (const q of pts) { xMin = Math.min(xMin, q.x); xMax = Math.max(xMax, q.x); yMin = Math.min(yMin, q.y); yMax = Math.max(yMax, q.y); }
    return { xMin, xMax, yMin, yMax };
  }
  const sc = sceneContext(session, scene);
  const box = sceneBox(sc.fitted ?? sc.entries, layer.width, m);
  if (scene === 'masters') box.yMin -= 140;
  return box;
}
