// The lengths of Stemma's chrome (docs/design/ui-geometry.md): every padding, height, radius, gap, icon and
// type size outside the glyph canvas, as a line a·n + b in the root font size n. One home: this table.
// scripts/build-tokens.mjs writes it out as the custom properties in src/tokens.css, and every rule in
// src/app.css reads those properties instead of a number. The lint check `raw-px` fails a new px value
// anywhere else, so a length can't drift from the system again.
//
// The system is the ui-geometry skill's affine preset at n = 13 (Kim's pick, 2026-12-15), its lines read with
// `derive.mjs --preset affine --n 13 --lines`. Its source rows are Affine UI's own (@affine-ui/tokens 0.43.0, as
// the skill fitted them). The glyph canvas's font-space geometry (units per em, zoom, node and handle drawing)
// stays out; only the hit target of a node or handle reads `--target`.
//
// Main exports: ROOT, LENGTHS, lengthsAt(n), tokensCss(n), identityProblems(px).

/** The root font size n in px: the body text and the input every line reads. */
export const ROOT = 13;

/**
 * Every length as [token, a, b, symbol, meaning]: px = a·n + b. A length whose line lands on half a pixel is
 * snapped to the nearest whole px (crisp), and `snapped` lists them so the report can say which. A row with a = 0
 * is a fixed length that no font size moves: a floor (the pointer target), a hairline, or a content size.
 * @type {readonly [string, number, number, string, string][]}
 */
export const LENGTHS = [
  // Unit: the text sizes and their line heights. The line height is a length, never a ratio, so a line of text is
  // always a whole number of px and a control's height is a decision, not a side effect of 1.45 × 13.
  // One size in the chrome, Figma's (Decisions, 18 December 2026): every word in the rail, bars, panes, menus and
  // controls is --text-ui; weight, not size, carries rank. The chat reads one step up, at --text-read,
  // and a reply's headings step up from there a pixel at a time (Decisions, 26 December 2026). The
  // geometry still comes from n = 13: --n and --line-body are the root the lengths below are lines in.
  ['--n', 1, 0, 'F', 'the root of the geometry (13 px); no text is set in it'],
  ['--line-body', 2, -8, 'body-md line', 'the slot S; the chat\'s line'],
  ['--text-ui', 1, -2, 'ui', 'every word in the chrome: rail, bars, panes, menus, controls'],
  ['--line-ui', 2, -10, 'ui line', 'the chrome\'s line height'],
  ['--text-read', 1, -1, 'read', 'the chat: the agent\'s replies, your messages, cards'],
  ['--text-head-lg', 1, 2, 'read + 3', 'a first heading in a reply'],
  ['--text-head-md', 1, 1, 'read + 2', 'a second heading in a reply'],
  ['--text-head-sm', 1, 0, 'read + 1', 'a third heading in a reply; the ranks under it are --text-read and --text-ui'],
  ['--line-head', 2, -6, 'head line', 'the line of a first or second heading'],
  ['--text-code', 1, -2, 'code', 'monospace: the command line, tool lines, traces'],
  ['--line-code', 2, -10, 'code line', 'monospace line height'],
  ['--border', 0, 1, 'b', 'every border and rule'],
  // Tier 1, controls.
  ['--inset', 1, -9, 'I', 'inset at an icon edge; the gap between an icon and its label'],
  ['--composite-edge', 0.5, -4.5, 'D', 'the edge of a part joined to another'],
  ['--text-edge', 2, -18, 'T = 2I', 'where text starts inside a field, menu row, list row or table edge'],
  ['--button-end', 2, -13, 'button end', 'a text button\'s empty end'],
  ['--slot', 2, -8, 'S', 'the icon box inside a control'],
  ['--control-h', 4, -26, 'h = S + 2I', 'button, field, select and segmented-control height'],
  ['--control-h-inline', 2, -8, 'h_o = S + 2g_c', 'a control inside a line of text or a dense row'],
  ['--title-bar', 4, -24, 'B = h + 2', 'a bar holding one row of controls'],
  ['--icon-sm', 1, 0, 'a.sm', 'an icon set in a line of text'],
  ['--icon-md', 1.5, -4, 'a.md', 'an icon in a control (15.5, snapped to 16)'],
  ['--icon-lg', 2, -8, 'a.lg', 'an icon that fills the slot: the rail'],
  ['--mark', 1.5, -4, 'checkbox box', 'checkbox, radio and status dots (15.5, snapped to 16)'],
  ['--badge', 2, -8, 'badge = S', 'a count on a tab or the bell'],
  ['--badge-dot', 2, -18, 'badge dot = T', 'a dot with no count: the Agent dot, the Saved dot'],
  ['--radius', 1, -6, 'r(κ ¾)', 'controls'],
  ['--radius-inner', 1, -9, 'r_o = r − m_c', 'a part inside a control: a chip\'s remove button, a code span'],
  ['--focus-w', 0, 2, 'w', 'focus ring width'],
  ['--focus-o', 0, 0, 'o', 'focus ring offset'],
  ['--target', 0, 24, 'T_hit', 'the smallest pointer target (WCAG 2.2, 2.5.8): controls, canvas nodes and handles'],
  ['--gap-hosted', 1, -9, 'm_c', 'controls hosted in a group, a mark beside its label'],
  ['--gap-grouped', 2, -18, 'grouped', 'controls side by side'],
  // Tier 2, collections: menus, lists, segmented controls, tabs.
  ['--frame-pad', 1, -9, 'd_c', 'the padding of a menu, a segmented control or a floating bar'],
  ['--segment-row', 2, -8, 'h − 2d_c', 'a segment, or a menu\'s caption: one row plus its padding is a control height. A menu row a person clicks is a full control height, so stacked rows meet the target'],
  ['--radius-frame', 1, -6, 'r_frame', 'a menu or a floating bar'],
  ['--radius-row', 1, -9, 'r_row', 'a menu row or a segment, concentric with its frame'],
  ['--tooltip-w', 16, 16, 'tooltip', 'a floating card\'s width'],
  ['--popover-w', 24, -16, 'popover', 'a popover or a narrow form column'],
  // Tier 3, containers: cards, dialogs, panes.
  ['--card-pad', 2, -8, 'd', 'a card\'s padding: proposals, decision cards, questions'],
  ['--radius-card', 2, -13, 'R = h/2', 'a card or popover corner'],
  ['--radius-dialog', 3, -22, 'h/2 + I', 'a dialog corner'],
  ['--dialog-pad', 4, -26, 'd_d', 'a dialog\'s padding'],
  ['--panel-inset', 2, -8, 'panel inset', 'a pane\'s padding: the left pane and the right pane\'s tabs'],
  ['--collection-inset', 2, -18, '2I', 'a list\'s or a table\'s edge'],
  ['--gap-blocks', 1, -4, 'd/2', 'blocks inside a group'],
  ['--gap-groups', 2, -8, 'd', 'groups, a header and its content, content and its actions'],
  ['--gap-fields', 2, -13, 'field gap', 'form fields side by side or stacked'],
  ['--gap-label', 1, -9, 'label gap', 'a field label and its control'],
  ['--dialog-w', 32, 32, 'dialog', 'a dialog\'s width: the line bar'],
  ['--panel-w', 16, 16, 'panel', 'a menu\'s or a canvas thread\'s width'],
  // Tier 4, layout.
  ['--page-inset', 4, -26, 'M', 'the edge of a scene that fills the canvas'],
  ['--gutter', 2, -18, 'G', 'between cells of a grid'],
  ['--header-h', 6, -34, 'header', 'the top bar'],
  ['--measure', 44, 0, 'measure', 'the longest line of reading text'],
  // Fixed content sizes: not lines in n, named here so no rule types the number twice.
  ['--rail-w', 0, 48, 'rail', 'the rail\'s column (layout.js NARROW_MAX counts it)'],
  ['--pane-left', 0, 240, 'left pane', 'the left pane\'s start width (layout.js PANES.left.start)'],
  ['--pane-right', 0, 360, 'right pane', 'the right pane\'s start width (layout.js PANES.right.start)'],
  ['--thumb-sm', 0, 48, 'thumbnail', 'a glyph cell, a variant, an image in the log'],
  ['--thumb-md', 0, 72, 'thumbnail', 'a recipe preview, a compared master'],
  ['--thumb-lg', 0, 96, 'thumbnail', 'a cell of the Grid scene'],
  ['--preview-h', 0, 140, 'preview', 'the Masters pane\'s scrubbed shape'],
  ['--scroll-sm', 0, 220, 'scroll box', 'a short scrolling box: command output, a skill\'s text'],
  ['--scroll-md', 0, 320, 'scroll box', 'the ⌘K list'],
  ['--scroll-lg', 0, 460, 'scroll box', 'the problem report\'s preview'],
  ['--palette-w', 0, 560, 'palette', 'the ⌘K palette: a command and its kind on one line'],
  ['--dialog-wide', 0, 820, 'wide dialog', 'the problem report: a form and its preview side by side'],
];

/**
 * Each token's px at the root size n, snapped to whole px. Fixed rows ignore n.
 * @param {number} [n]
 * @returns {Record<string, number>}
 */
export function lengthsAt(n = ROOT) {
  /** @type {Record<string, number>} */
  const out = {};
  for (const [token, a, b] of LENGTHS) out[token] = Math.round(a * n + b);
  return out;
}

/** The tokens whose line lands off the whole-px grid at n: [token, exact, snapped]. */
export function snapped(n = ROOT) {
  return LENGTHS.filter(([, a, b]) => !Number.isInteger(a * n + b)).map(([token, a, b]) => [token, a * n + b, Math.round(a * n + b)]);
}

// Elevation (ui-geometry axiom 8): a shadow is four layers whose offset doubles each step, blur twice the offset,
// and alpha falls by ¾ while the four add up to one budget, light or dark. A higher level scales the lengths,
// never the alpha, so it casts a wider halo, not a darker one. Lengths are in q, which is 1px in affine.
const ELEVATION = { levels: { raised: 0.5, popup: 1, floating: 1.5, modal: 2 }, layers: 4, decay: 0.75, budget: { light: 0.19, dark: 0.45 } };

/** The box-shadow of an elevation level in a scheme. @param {number} s @param {'light'|'dark'} scheme */
function shadow(s, scheme) {
  const { layers, decay, budget } = ELEVATION;
  const weights = Array.from({ length: layers }, (_, k) => decay ** k);
  const sum = weights.reduce((x, y) => x + y, 0);
  const r = (/** @type {number} */ v) => Number(v.toFixed(4));
  return weights.map((w, k) => {
    const y = s * 2 ** (k - 2);
    return `0 ${r(y)}px ${r(2 * y)}px rgb(0 0 0 / ${r((budget[scheme] * w) / sum)})`;
  }).join(', ');
}

/**
 * The custom properties, light scheme in :root and the dark scheme's shadows twice, as the colour tokens are
 * (src/ui/uiColors.js colorsCss): under its media query on a root with no theme class, and under the .dark class a
 * chosen theme puts on the root (src/ui/theme.js).
 */
export function tokensCss(n = ROOT) {
  const px = lengthsAt(n);
  const width = Math.max(...LENGTHS.map(([t]) => t.length));
  const row = ([token, a, b, symbol, what]) => {
    const line = a === 0 ? 'fixed' : `${a === 1 ? '' : a}n ${b < 0 ? '−' : '+'} ${Math.abs(b)}`.replace(' + 0', '');
    return `  ${`${token}:`.padEnd(width + 1)} ${px[token]}px; /* ${symbol}: ${line}. ${what} */`;
  };
  const shadows = (/** @type {'light'|'dark'} */ scheme, indent) => Object.entries(ELEVATION.levels)
    .map(([level, s]) => `${indent}--shadow-${level}: ${shadow(s, scheme)};`).join('\n');
  const snaps = snapped(n).map(([t, x, y]) => `${t} ${x} → ${y}`).join(', ');
  return [
    '/* Generated by scripts/build-tokens.mjs from src/ui/uiGeometry.js; do not edit by hand. */',
    `/* The UI's lengths: the ui-geometry skill's affine preset at n = ${n}px (docs/design/ui-geometry.md). */`,
    `/* Snapped to whole px: ${snaps || 'none'}. */`,
    ':root {',
    ...LENGTHS.map(row),
    shadows('light', '  '),
    '}',
    '@media (prefers-color-scheme: dark) {',
    '  :root:not(.light):not(.dark) {',
    shadows('dark', '    '),
    '  }',
    '}',
    ':root.dark {',
    shadows('dark', '  '),
    '}',
    '',
  ].join('\n');
}

/**
 * The system's identities, checked on a table of px (ui-geometry, "Identities"): an empty list when they hold.
 * @param {Record<string, number>} px
 */
export function identityProblems(px) {
  const out = [];
  const eq = (/** @type {string} */ what, /** @type {number} */ x, /** @type {number} */ y) => { if (x !== y) out.push(`${what}: ${x} ≠ ${y}`); };
  eq('h = S + 2I', px['--control-h'], px['--slot'] + 2 * px['--inset']);
  eq('T = 2I', px['--text-edge'], 2 * px['--inset']);
  eq('a segment and its padding make one control height', px['--segment-row'] + 2 * px['--frame-pad'], px['--control-h']);
  eq('a card corner is half a control', px['--radius-card'], px['--control-h'] / 2);
  eq('a line of body text fills the slot', px['--line-body'], px['--slot']);
  if (px['--control-h'] < px['--target']) out.push(`h ${px['--control-h']} is under the pointer target ${px['--target']}`);
  if (px['--radius'] > px['--control-h'] / 2) out.push('r is more than half a control');
  if (px['--icon-lg'] > px['--slot']) out.push('the largest icon is wider than the slot');
  for (const [t, v] of Object.entries(px)) if (!Number.isInteger(v) || v < 0) out.push(`${t} is ${v}, not a whole px`);
  return out;
}
