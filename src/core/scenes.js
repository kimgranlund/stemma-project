// Scenes: what the canvas shows (docs/design/screen-layout.md). Three scenes
// edit on the SVG stage (Letter, Line, Masters); three are views of the font
// that open a glyph on a double-click (Proof, Grid, Table). No DOM here: the
// helpers lay glyphs out in font units and run in Node tests.

import { checkCompatibility } from './checks.js';
import { textForNames, textToGlyphs } from './text.js';
import { glyphNameOf } from './ids.js';
import { layerInView, masterOfTarget, glyphNamed } from './model.js';
/** @import { Vec, Layer, Font, Master } from './types.js' */
/** Something drawn beside the active glyph, in font units from its origin. @typedef {{ offset: number, width: number }} Entry */
/** An entry of Line (with index) or Masters (with master). @typedef {Entry & { name: string, index?: number, master?: string }} SceneEntry */
/** Where a scene's box stops vertically. @typedef {{ descender?: number, ascender?: number }} VerticalMetrics */
/** What localStorage offers that the scenes use. @typedef {{ getItem: (key: string) => string | null, setItem: (key: string, value: string) => void }} SceneStorage */

/**
 * The parts of the glyph the canvas can hide, as Glyphs' View menu toggles them (Glyphs 4 Handbook, Edit View >
 * Glyph Display > View Options, read 10 December 2026). All are shown at first; hiding one changes only the view.
 * The CLI spells each `scene show ID on|off`, and the View menu in the canvas bar lists them.
 */
export const VIEW_PARTS = /** @type {const} */ ([
  { id: 'nodes', label: 'Nodes and handles' },
  { id: 'metrics', label: 'Metrics' },
  { id: 'anchors', label: 'Anchors' },
  { id: 'image', label: 'Background image' },
  { id: 'fill', label: 'Fill' },
]);

export const SCENES = [
  { id: 'letter', label: 'Letter', canvas: true, title: 'One glyph, its neighbours as ghosts' },
  { id: 'line', label: 'Line', canvas: true, title: 'Edit inside a line of text: type the line, click a glyph to edit it' },
  { id: 'masters', label: 'Masters', canvas: true, title: 'The glyph in every master side by side, the selection linked' },
  { id: 'proof', label: 'Proof', canvas: false, title: 'A proof you type into, in every master and three sizes; its bar\'s Samples button keeps proof texts and compares them with a build (the sample tool)' },
  { id: 'grid', label: 'Grid', canvas: false, title: 'Every glyph as a cell; double-click to open one' },
  { id: 'table', label: 'Table', canvas: false, title: 'Every glyph with its unicode, widths, nodes and state' },
];

/** @param {unknown} id */
export const sceneById = (id) => SCENES.find((s) => s.id === String(id ?? '').toLowerCase() || s.label.toLowerCase() === String(id ?? '').toLowerCase()) ?? null;

/** The Proof scene's text: what the person typed, else the glyphs in view and then every glyph.
 * @param {Font} font
 * @param {string | null | undefined} proofText
 * @param {string[]} inView
 * @returns {string}
 */
export function proofTextOf(font, proofText, inView) {
  if (proofText) return proofText;
  return `${textForNames(font, inView)} ${textForNames(font, Object.keys(font.glyphs))}`.trim();
}

/**
 * The gap picked in Proof (#72), as it stands now: { index, pair } with the pair's current names,
 * or null when the text no longer has that pair at that index (the glyphs in view changed, a
 * glyph was deleted). The stored gap holds glyph ids, { index, ids }, so a rename keeps it.
 * @param {Font} font
 * @param {readonly { glyph?: string | null }[]} runs
 * @param {{ index: number, ids: string[] } | null | undefined} gap
 */
export function proofGapAt(font, runs, gap) {
  if (!gap) return null;
  const pair = gap.ids.map((id) => glyphNameOf(font, id));
  return pair[0] && pair[1] && runs[gap.index]?.glyph === pair[0] && runs[gap.index + 1]?.glyph === pair[1] ? { index: gap.index, pair } : null;
}

/**
 * The Proof text's runs: what textToGlyphs makes of proofTextOf.
 * @param {Font} font
 * @param {string | null | undefined} proofText
 * @param {string[]} inView
 */
export const proofRunsOf = (font, proofText, inView) => textToGlyphs(font, proofTextOf(font, proofText, inView));

/** The gap between masters in the Masters scene, in font units. */
export const MASTER_GAP = 160;

/**
 * The glyphs around the one being edited (names[index]), in font units from its origin:
 * [{ name, index, offset, width }] for every glyph in the line but that one.
 * @param {Font} font
 * @param {string[]} names
 * @param {number} index
 * @param {string} master
 */
export function lineEntries(font, names, index, master) {
  const i = Math.min(Math.max(0, index), names.length - 1);
  const active = names[i];
  // master may be an intermediate layer in view ('m1~i1', #251): the glyph edited is drawn from it, its neighbours from the master.
  const mid = masterOfTarget(master);
  /** @param {string} n */
  const width = (n) => glyphNamed(font, n)?.layers[mid]?.width ?? 0;
  /** @type {(Entry & { name: string, index: number })[]} */
  const out = [];
  let x = 0;
  for (let j = i - 1; j >= 0; j--) { x -= width(names[j]); out.push({ name: names[j], index: j, offset: x, width: width(names[j]) }); }
  x = layerInView(font.glyphs[active], master)?.width ?? width(active);
  for (let j = i + 1; j < names.length; j++) { out.push({ name: names[j], index: j, offset: x, width: width(names[j]) }); x += width(names[j]); }
  return out;
}

/**
 * The other masters of a glyph, laid out in master order with a gap between
 * them, in font units from the current master's origin: [{ master, name, offset, width }].
 * With an intermediate layer in view (current 'm1~i1', #251) it sits right after its master,
 * which is then one of the others.
 * @param {Font} font
 * @param {string} glyph
 * @param {string} current
 */
export function masterEntries(font, glyph, current) {
  const g = glyphNamed(font, glyph);
  const ms = font.masters;
  const sub = String(current).includes('~');
  const i = Math.max(0, ms.findIndex((m) => m.id === masterOfTarget(current)));
  /** @param {Master} m */
  const width = (m) => g?.layers[m.id]?.width ?? 0;
  /** @type {(Entry & { master: string, name: string })[]} */
  const out = [];
  let x = 0;
  for (let j = sub ? i : i - 1; j >= 0; j--) { x -= width(ms[j]) + MASTER_GAP; out.push({ master: ms[j].id, name: ms[j].name, offset: x, width: width(ms[j]) }); }
  x = (sub ? layerInView(g, current)?.width ?? 0 : width(ms[i])) + MASTER_GAP;
  for (let j = i + 1; j < ms.length; j++) { out.push({ master: ms[j].id, name: ms[j].name, offset: x, width: width(ms[j]) }); x += width(ms[j]) + MASTER_GAP; }
  return out;
}

/** The entry whose advance box holds a point in font units (between descender and ascender), or null.
 * @template {Entry} E
 * @param {E[]} entries
 * @param {Vec} p
 * @param {VerticalMetrics} [metrics]
 * @returns {E | null}
 */
export function entryAt(entries, p, metrics = {}) {
  const lo = metrics.descender ?? -250, hi = metrics.ascender ?? 750;
  if (p.y < lo || p.y > hi) return null;
  return entries.find((e) => p.x >= e.offset && p.x <= e.offset + e.width) ?? null;
}

/** The box (font units) a canvas scene fits: the active glyph and everything drawn beside it.
 * @param {Entry[]} entries
 * @param {number} width
 * @param {VerticalMetrics} [metrics]
 */
export function sceneBox(entries, width, metrics = {}) {
  let xMin = 0, xMax = width;
  for (const e of entries) { xMin = Math.min(xMin, e.offset); xMax = Math.max(xMax, e.offset + e.width); }
  return { xMin, xMax, yMin: metrics.descender ?? -250, yMax: metrics.ascender ?? 750 };
}

/** The Table scene's rows: one per glyph, with what an inventory needs.
 * @param {Font} font
 */
export function tableRows(font) {
  const masters = font.masters;
  return Object.entries(font.glyphs).map(([name, g]) => {
    /** @type {Record<string, Layer>} */
    const layers = Object.fromEntries(masters.map((m) => [m.id, g.layers[m.id]]).filter(([, l]) => l));
    /** @param {Layer | undefined} l */
    const nodes = (l) => (l?.paths ?? []).reduce((n, p) => n + p.points.filter((q) => q.kind === 'node').length, 0);
    const problems = checkCompatibility(layers);
    return {
      name,
      unicodes: (g.unicodes ?? []).map((u) => `U+${u.toString(16).toUpperCase().padStart(4, '0')}`),
      widths: masters.map((m) => g.layers[m.id]?.width ?? null),
      nodes: masters.map((m) => nodes(g.layers[m.id])),
      components: [...new Set(masters.flatMap((m) => (g.layers[m.id]?.components ?? []).map((c) => c.base)))],
      treatments: [...new Set(masters.flatMap((m) => (g.layers[m.id]?.treatments ?? []).map((t) => t.type)))],
      compatible: problems.length === 0,
      problem: problems[0]?.message ?? null,
      empty: masters.every((m) => !(g.layers[m.id]?.paths?.length) && !(g.layers[m.id]?.components?.length)),
    };
  });
}

const KEY = 'stemma.scenes.v1';

/**
 * Whether a half shows an editing scene (Letter, Line or Masters): the main half's or, with a split, the split half's.
 * @param {{ scene: string, split?: string | null }} s
 */
export const editingInView = (s) => Boolean(sceneById(s.scene)?.canvas || sceneById(s.split)?.canvas);

/** The saved scenes, split and texts, checked: an unknown scene falls back to Letter, an unknown split to none.
 * @param {SceneStorage | null | undefined} storage
 */
export function readScenes(storage) {
  /** @type {any} */
  let raw = null;
  try { raw = JSON.parse(storage?.getItem(KEY) ?? 'null'); } catch { raw = null; }
  const r = raw && typeof raw === 'object' ? raw : {};
  return {
    scene: sceneById(r.scene)?.id ?? 'letter',
    proofText: typeof r.proofText === 'string' && r.proofText.length ? r.proofText.slice(0, 2000) : null,
    lineText: typeof r.lineText === 'string' && r.lineText.length ? r.lineText.slice(0, 500) : null,
    split: sceneById(r.split)?.id ?? null,
    focus: r.focus === 'split' && sceneById(r.split) ? 'split' : 'main',
    // The Proof's simulated features (#69): only calt so far, on unless saved off.
    proofFeatures: { calt: r.proofFeatures?.calt !== false },
  };
}

/**
 * Save the scenes, split and texts.
 * @param {SceneStorage | null | undefined} storage
 * @param {{ scene: string, proofText?: string | null, lineText?: string | null, split?: string | null, focus?: string, proofFeatures?: { calt?: boolean } }} v
 */
export function writeScenes(storage, v) {
  try { storage?.setItem(KEY, JSON.stringify({ scene: v.scene, proofText: v.proofText ?? null, lineText: v.lineText ?? null, split: v.split ?? null, focus: v.focus ?? 'main', proofFeatures: { calt: v.proofFeatures?.calt !== false } })); } catch { /* not kept */ }
}
