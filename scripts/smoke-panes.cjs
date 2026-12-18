// Opening a rail pane in a browser smoke the way a person does. Most panes are subpanes of a group
// (src/ui/panels/index.js): a subpane opens by its group's rail button, then its tab when the group
// has tabs. Each returns the subpane's or pane's selector. Required by the smokes that open panes.

/** Each subpane's rail button, as PANELS in src/ui/panels/index.js groups them. */
const GROUP = {
  layers: 'structure', components: 'structure', treatments: 'structure',
  spacing: 'metrics', kerning: 'metrics',
  masters: 'designspace', zones: 'designspace', italic: 'designspace',
  recipes: 'features', alternates: 'features',
};

/** The selector of a pane or subpane by its id. */
const paneSel = (id) => (GROUP[id] ? `[data-subpane="${id}"]` : `[data-pane="${id}"]`);

/** Open a pane or subpane by its id; a pane already open stays open. */
async function openPane(page, id) {
  const rail = GROUP[id] ?? id;
  if ((await page.getAttribute(`[data-rail="${rail}"]`, 'aria-expanded')) !== 'true') await page.click(`[data-rail="${rail}"]`);
  const tab = page.locator(`[data-subtab="${id}"]`);
  if ((await tab.count()) && (await tab.getAttribute('aria-selected')) !== 'true') await tab.click();
  await page.waitForSelector(paneSel(id));
  return paneSel(id);
}

module.exports = { GROUP, paneSel, openPane };
