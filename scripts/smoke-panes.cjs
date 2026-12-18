// Opening a rail pane in a browser smoke the way a person does. Most panes are subpanes of a group
// (src/ui/panels/index.js): a subpane opens by its group's rail button, then its tab when the group
// has tabs. The groups are read from the page's own PANELS, so this file keeps no copy of them.
// openPane returns the subpane's or pane's selector. Required by the smokes that open panes.

/** A subpane's group id, or null for a pane of its own, from the page's PANELS. */
const groupOf = (page, id) => page.evaluate(async (i) => {
  const { PANELS } = await import('./src/ui/panels/index.js');
  return PANELS.find((p) => (p.subpanes ?? []).some((s) => s.id === i))?.id ?? null;
}, id);

/** Open a pane or subpane by its id; a pane already open stays open. */
async function openPane(page, id) {
  const group = await groupOf(page, id);
  const paneSel = group ? `[data-subpane="${id}"]` : `[data-pane="${id}"]`;
  const rail = group ?? id;
  if ((await page.getAttribute(`[data-rail="${rail}"]`, 'aria-expanded')) !== 'true') await page.click(`[data-rail="${rail}"]`);
  const tab = page.locator(`[data-subtab="${id}"]`);
  if ((await tab.count()) && (await tab.getAttribute('aria-selected')) !== 'true') await tab.click();
  await page.waitForSelector(paneSel);
  return paneSel;
}

module.exports = { openPane };
