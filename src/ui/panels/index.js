// The panel host's list: every left-rail panel that lives in its own file.
// A panel is a module whose default export is a Panel; adding one is a new
// file here and one line in PANELS, never an edit to app.js, layout.js or
// index.html (src/ui/panels/INSTRUCTIONS.md). The rail shows them after
// Glyphs, in this order.

import layers from './layers.js';
import masters from './masters.js';
import components from './components.js';
import samples from './samples.js';
import italic from './italic.js';
import recipes from './recipes.js';
import alternates from './alternates.js';
import kerning from './kerning.js';
import zones from './zones.js';
import spacing from './spacing.js';
import treatments from './treatments.js';

/**
 * @typedef {object} PanelContext
 * @property {any} session   the session: tools, canvas and state (read state through ui, not here)
 * @property {any} ui        the view state's Solid accessors and ui.effect (src/ui/viewState.js)
 * @property {(name: string | null) => void} openPane   open another rail pane (or null to close)
 * @property {(name: string) => void} selectTab  show a right-pane tab
 * @property {import('./componentsModel.js').Viewport} [viewport]
 *   the canvas zoom and pan (get, set, fit), for a panel that navigates and must put the view back
 *
 * @typedef {object} Panel
 * @property {string} id      the rail id, also the pane's data-pane and the saved layout's rail value
 * @property {string} label   the rail label and the pane heading
 * @property {string} [railLabel]  a shorter rail label when label is too wide for the 48 px rail (the pane heading keeps label)
 * @property {string} icon    the rail button's icon: a Phosphor name with a file in src/vendor/phosphor/ and an
 *   `.icon-<name>` rule in src/app.css
 * @property {string} title   the rail button's tooltip
 * @property {(el: HTMLElement, ctx: PanelContext) => (void | (() => void))} mount
 *   draw into el while the pane is open; return a function that stops it (ui.effect returns one)
 */

/** @type {Panel[]} */
export const PANELS = [
  layers,
  masters,
  components,
  samples,
  italic,
  recipes,
  alternates,
  kerning,
  zones,
  spacing,
  treatments,
];
