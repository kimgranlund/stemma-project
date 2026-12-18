// The UI manifest: every part of the screen the designer can point at (scenes, left-rail panes,
// right-pane tabs, canvas tools and view modes), as plain data the chat agent reads through
// describe("ui") and the view note (docs/design/agent-tool-api.md, "What the agent sees of the
// screen"). It is assembled from the lists that build the screen, never typed a second time: the
// scenes from src/core/scenes.js, the rail panes from index.html's items (RAIL_INFO) and the panel
// host's list (src/ui/panels/index.js), the tabs from layout.js and the tools from TOOLS below.
// Pure, so Node tests and the agent evals build the same manifest the page does.

import { SCENES } from '../core/scenes.js';
import { RAIL_ITEMS, RAIL_INFO, TAB_INFO, TABS } from './layout.js';

/**
 * The canvas tools in the tool palette, with their keys as in Glyphs (docs/design/bezier-editor-spec.md,
 * "Keyboard shortcuts"). shift: the key is pressed with Shift (the Lasso is Shift-V; pressed again it
 * goes back to Select). app.js draws the palette from this list.
 */
export const TOOLS = [
  { id: 'select', key: 'v', label: 'Select', title: 'Select, drag and nudge points, handles and components' },
  { id: 'lasso', key: 'v', shift: true, label: 'Lasso', title: 'Select by drawing a free-form outline around points; otherwise as Select' },
  { id: 'pen', key: 'p', label: 'Pen', title: 'Draw a new path: click for corners, drag for curves' },
  { id: 'measure', key: 'l', label: 'Measure', title: 'Drag a line to read distances and the crossings with the outline' },
  { id: 'hand', key: 'h', label: 'Hand', title: 'Drag to move the view; Space held does the same with any tool' },
  { id: 'zoom', key: 'z', label: 'Zoom', title: 'Click to zoom in, Option-click to zoom out, drag a rectangle to fill the view with it' },
];

/** The key a tool shows in its title and in the manifest: "V", or "Shift-V" for the Lasso. */
export const toolKey = (/** @type {{ key: string, shift?: boolean }} */ t) => `${t.shift ? 'Shift-' : ''}${t.key.toUpperCase()}`;

/**
 * The view modes the context reports when on: each is a switch in the session state that changes
 * what the canvas shows or what a gesture does, never the font by itself.
 */
const VIEW_MODES = [
  { id: 'allMasters', label: 'All masters', title: 'Drags, nudges and node edits apply to every master at once' },
  { id: 'cutMode', label: 'Cut editing', title: 'Clicks on the canvas pick a cut target (a corner or ending) instead of points' },
  { id: 'showZones', label: 'Zones shown', title: 'The master\'s overshoot zones are drawn on the canvas, nodes inside or outside them marked', cli: 'scene zones on|off' },
  { id: 'partsHidden', label: 'Parts hidden', title: 'The View menu hides nodes, metrics, anchors, the background image or the fill on the canvas; the font is unchanged', cli: 'scene show PART on|off' },
  { id: 'inspect', label: 'Masters inspector', title: 'The Masters scene draws path order, first nodes, direction, segment types and displaced landmarks', cli: 'scene inspect on|off' },
  { id: 'proofUnkerned', label: 'Proof without kerning', title: 'The Proof scene draws the text with kerning off; the kerning data is unchanged' },
  { id: 'proofUnshaped', label: 'Proof without calt', title: 'The Proof scene shows the text without contextual alternates; the font is unchanged', cli: 'scene features calt on|off' },
];

/**
 * The agent's tools that read what each pane shows, so "this pane" or "what the Zones pane flags"
 * becomes a call. Keyed by pane id; test/uiContext.test.js holds every key to a real pane and
 * every tool to a real model tool.
 */
const PANE_READS = {
  glyphs: ['context'],
  selection: ['context', 'inspect'],
  find: ['find', 'describe'],
  layers: ['context', 'cuts'],
  masters: ['context', 'interpolate', 'check'],
  components: ['uses'],
  samples: ['sample'],
  italic: ['derive'],
  recipes: ['recipes'],
  alternates: ['sample'],
  kerning: ['kerning'],
  zones: ['check'],
  spacing: ['metrics', 'spacing'],
  treatments: ['cuts', 'tune'],
};

/**
 * The manifest for a set of panels (the panel host's list, PANELS).
 * @param {ReadonlyArray<{ id: string, label: string, title: string, subpanes?: ReadonlyArray<{ id: string, label: string, title: string }> }>} panels
 */
export function uiManifest(panels) {
  const pane = (id, label, title) => ({ id, label, title, ...(PANE_READS[id] ? { reads: PANE_READS[id] } : {}) });
  // A group (src/ui/panels/group.js) is listed with its subpanes' ids and the union of their reads,
  // then each subpane with its group: every id is one the agent can open, and opening a subpane
  // opens its group there (docs/design/agent-tool-api.md, 2026-12-18).
  const panelPanes = panels.flatMap((p) => {
    if (!p.subpanes) return [pane(p.id, p.label, p.title)];
    const subs = p.subpanes.map((s) => ({ ...pane(s.id, s.label, s.title), group: p.id }));
    const reads = [...new Set(subs.flatMap((s) => s.reads ?? []))];
    return [{ id: p.id, label: p.label, title: p.title, ...(reads.length ? { reads } : {}), subpanes: subs.map((s) => s.id) }, ...subs];
  });
  return {
    scenes: SCENES.map((s) => ({ id: s.id, label: s.label, title: s.title, edits: s.canvas })),
    panes: [
      ...RAIL_ITEMS.map((id) => pane(id, RAIL_INFO[id].label, RAIL_INFO[id].title)),
      ...panelPanes,
    ],
    tabs: TABS.map((id) => ({ id, ...TAB_INFO[id] })),
    tools: TOOLS.map((t) => ({ id: t.id, key: toolKey(t), label: t.label, title: t.title })),
    modes: VIEW_MODES.map((m) => ({ ...m })),
  };
}
