// The panel host's list: every left-rail pane that lives in this folder.
// A panel is a module whose default export is a Panel; adding one is a new
// file here and one line in a group below or in PANELS, never an edit to
// app.js, layout.js or index.html (src/ui/panels/INSTRUCTIONS.md). The rail
// shows them in this order, each in its rail group (railGroup, glyph work after
// Selection by default). Most panels are subpanes of a
// group (group.js): the rail has seven panes, not fourteen. Samples is not a
// rail pane: it opens from the Proof bar (src/ui/samplesPopover.js), and
// docs/design/screen-layout.md, 2026-12-18, says why.

import layers from './layers.js';
import masters from './masters.js';
import components from './components.js';
import italic from './italic.js';
import recipes from './recipes.js';
import alternates from './alternates.js';
import kerning from './kerning.js';
import zones from './zones.js';
import spacing from './spacing.js';
import treatments from './treatments.js';
import { groupPanel } from './group.js';

/** @typedef {import('./componentsModel.js').KeptView} KeptView */

/**
 * @typedef {object} PanelContext
 * @property {any} session   the session: tools, canvas and state (read state through ui, not here)
 * @property {any} ui        the view state's Solid accessors and ui.effect (src/ui/viewState.js)
 * @property {(name: string | null) => void} openPane   open another rail pane (or null to close)
 * @property {(name: string) => void} selectTab  show a right-pane tab
 * @property {import('./componentsModel.js').Viewport} [viewport]
 *   the canvas zoom and pan (get, set, fit), for a panel that navigates and must put the view back
 * @property {Storage} [storage]  where a group remembers its open tab (localStorage in the page)
 * @property {string} [subpane]   the subpane to show first, when the pane was opened by a subpane's id
 * @property {(id: string) => void} [onSubpane]  a group reports the subpane in view (or its own id for a stack)
 * @property {PaneHead} [head]  the header's count and actions while mounted: the pane's, or a stacked subpane's section's
 *
 * @typedef {object} PaneHead
 * @property {(text: string) => void} setCount  the count beside the title ('' for none), such as "12" or "3 of 40"
 * @property {HTMLElement} actions  where the panel appends its header buttons (icon buttons: ? and its one add)
 *
 * @typedef {object} Panel
 * @property {string} id      the rail id, also the pane's data-pane and the saved layout's rail value
 * @property {string} label   the rail label and the pane heading
 * @property {string} icon    the rail button's icon: a Phosphor name with a file in src/vendor/phosphor/ and an
 *   `.icon-<name>` rule in src/app.css
 * @property {string} title   the rail button's tooltip
 * @property {'glyph' | 'font' | 'find'} [railGroup]  the rail group its button joins (layout.js RAIL_GROUPS): work on the
 *   glyph in view, font-wide work, or find; glyph when left out
 * @property {(el: HTMLElement, ctx: PanelContext) => (void | (() => void))} mount
 *   draw into el while the pane is open; return a function that stops it (ui.effect returns one)
 * @property {'stack' | 'tabs'} [layout]  a group's: its subpanes stacked under headers, or one tab at a time
 * @property {Panel[]} [subpanes]  a group's panels; each keeps its id as a pane id the agent can open
 * @property {(subpane: string) => void} [show]  a group's: bring a subpane into view while it is mounted
 */

/** Layers: what the glyph in view is made of, used together, so stacked. */
const structure = groupPanel({
  id: 'structure', label: 'Layers', icon: layers.icon, title: 'Layers: masters and shapes, components and cuts of the glyph in view', railGroup: 'glyph',
  layout: 'stack', subpanes: [layers, components, treatments], headings: { layers: 'Masters and shapes' },
});
/** Metrics: spacing and kerning, read side by side. */
const metrics = groupPanel({
  id: 'metrics', label: 'Metrics', icon: spacing.icon, title: 'Metrics: spacing and kerning', railGroup: 'glyph',
  layout: 'stack', subpanes: [spacing, kerning],
});
/** Masters: the design space, visited one part at a time, so tabs. */
const designspace = groupPanel({
  id: 'designspace', label: 'Masters', icon: masters.icon, title: 'Masters: masters and axes, zones and italic', railGroup: 'font',
  layout: 'tabs', subpanes: [masters, zones, italic],
});
/** Features: glyph recipes and alternates. */
const features = groupPanel({
  id: 'features', label: 'Features', icon: recipes.icon, title: 'Features: glyph recipes and alternates', railGroup: 'font',
  layout: 'tabs', subpanes: [recipes, alternates],
});

/** @type {Panel[]} */
export const PANELS = [
  structure,
  metrics,
  designspace,
  features,
];
