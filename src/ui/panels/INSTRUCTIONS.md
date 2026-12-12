# Add a panel

A left-rail panel is one file in this folder and one line in `index.js`. Nothing else changes: the rail button, the pane section, the saved layout and mounting come from the list.

1. Copy `layers.js` to `<id>.js`. Keep a pure `…Html()` (or a pure model function) that tests can call without a DOM, and a default export with `id`, `label`, `icon`, `title` and `mount(el, ctx)`.
2. In `mount`, read state only through `ctx.ui` accessors inside `ctx.ui.effect(compute, apply)`, and return what `ui.effect` returns (a Solid panel returns the disposer from `render(...)`). The host empties the body after stopping it, opening the pane that is already open does nothing, and a `mount` that throws shows a failure line in the pane instead of stopping the app. Don't call `ctx.openPane` while mounting. Event handlers may read `session.state` (tools see their own writes; signals lag until a flush). A panel that navigates takes `ctx.viewport` (`get`, `set`, `fit`) to move and restore the canvas view, and a label too wide for the 48 px rail adds a shorter `railLabel`. The pane is mounted when it opens and stopped when another pane opens or it closes, so a closed pane costs nothing.
3. Change the font only through `ctx.session.tools` or `ctx.session.canvas`, so every change is an op with undo and a CLI spelling.
4. Add the panel to `PANELS` in `index.js`. The rail shows panels after Glyphs, in list order.
5. Test the pure part in `test/panels.test.js`, run `npm run indexes`, then `npm run check`.

Two panels never share a file. If two threads need the same pane, one owns the file and the other adds to it after it lands.
