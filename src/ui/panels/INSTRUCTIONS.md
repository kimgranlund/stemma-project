# Add a panel

A left-rail panel is one file in this folder and one line in `index.js`. Nothing else changes: the rail button, the pane section, the saved layout and mounting come from the list.

1. Copy `layers.js` to `<id>.js`. Keep a pure model function (`layersModel`) that tests can call without a DOM, and a default export with `id`, `label`, `icon`, `title` and `mount(el, ctx)`. `icon` is a Phosphor icon's name: copy its SVG into `src/vendor/phosphor/` and add its `.icon-<name>` rule to the Icons section of `src/app.css` (`src/vendor/phosphor/README.md`).
2. Write the pane as a Solid component and set `mount: solidPanel(Component)` (`solid.js`); it returns the disposer from `render`. Build markup with `tpl` from `solid.js`, never by importing Solid's `html` module yourself: it needs `document` as it loads, and `solid.js` loads it only in the page, so the panel file still loads in Node tests. Read state only through `ctx.ui` accessors and `createMemo` (or `ctx.ui.effect(compute, apply)`, returning its disposer). Self-close void elements (`<input ... />`); the template parser halts otherwise.
3. Change the font only through `ctx.session.tools` or `ctx.session.canvas`, so every change is an op with undo and a CLI spelling.
4. Add the panel to a group's `subpanes` in `index.js` (`groupPanel` in `group.js`: `stack` for panes used together, `tabs` for panes visited apart), or to `PANELS` as a pane of its own. The rail shows `PANELS` after Selection, in list order. A subpane's id stays a pane id: `ctx.openPane('<id>')` opens its group there.
5. Test the pure part in `test/panels.test.js`, run `npm run indexes`, then `npm run check`.

Two panels never share a file. If two threads need the same pane, one owns the file and the other adds to it after it lands.

Host behaviour: the pane is mounted when it opens and stopped when another pane opens or it closes, so a closed pane costs nothing; in a tabbed group only the open tab is mounted. Style a subpane by `[data-subpane="<id>"]`, not `[data-pane]`, which is its group's. The host empties the body after stopping it, opening the pane that is already open does nothing, and a `mount` that throws shows a failure line in the pane instead of stopping the app. Don't call `ctx.openPane` while mounting. Event handlers may read `session.state` (tools see their own writes; signals lag until a flush). A panel that navigates takes `ctx.viewport` (`get`, `set`, `fit`) to move and restore the canvas view, and a label too wide for the 48 px rail adds a shorter `railLabel`.
