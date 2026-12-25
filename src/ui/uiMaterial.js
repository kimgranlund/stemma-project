// The material of Stemma's chrome (docs/design/ui-materials.md): how each chrome part is painted, never how big it is.
// The ui-materials skill (Claude design plugin, read 15 December 2026) describes a part by three attributes, what it
// is: its layer (base or overlay), its relief (ground, raised, etched, recessed) and its face (neutral, solid,
// emissive, display); and a material by four settings, how it paints: lighting, transmission, delineation, chroma.
//
// Stemma's material is Flat (no light, opaque, filled, in colour): an instrument reads by its marks, not its
// shading. Under `prefers-contrast: more` and in forced colours, delineation turns to line: every neutral face takes
// the page and every edge the strong line, with no cast, so a person who asked for more contrast gets edges instead
// of tints. A material never changes a length: every edge here is the 1 px border the part already has, and only its
// colour changes, so no box moves between the two tables.
//
// PARTS names every chrome part with its attributes and the rule in src/app.css that paints it;
// test/uiMaterial.test.js holds the attributes to the skill's rules and each rule to the tokens its attributes name.
// scripts/build-tokens.mjs writes TOKENS into src/tokens.css.
//
// Main exports: MATERIAL, TOKENS, PARTS, tokensFor(part), partProblems(parts), materialCss().

/** @typedef {'base' | 'overlay'} PartLayer */
/** @typedef {'ground' | 'raised' | 'etched' | 'recessed'} Relief */
/** @typedef {'neutral' | 'solid' | 'emissive' | 'display'} Face */
/** @typedef {'raised' | 'popup' | 'floating' | 'modal'} Level */
/**
 * @typedef {object} Part
 * @property {string} selector the rule in src/app.css that paints the part
 * @property {PartLayer} layer
 * @property {Relief} relief
 * @property {Face} face
 * @property {Level} [level] the elevation level it casts at (ui-geometry): overlays and cards only
 * @property {boolean} [operable] a boundary a person acts on (a field, a control): its edge is the strong line
 * @property {string} what
 */

/** The preset and its four settings (ui-materials › Material presets). */
export const MATERIAL = {
  name: 'flat',
  settings: { lighting: 'none', transmission: 'opaque', delineation: 'fill', chroma: 'colour' },
  // The media under which delineation turns to line (ui-materials › Invariants).
  line: '(prefers-contrast: more), (forced-colors: active)',
};

/**
 * The material tokens: [token, fill value, line value, what]. Values read the colour tokens of src/ui/uiColors.js
 * and the elevation shadows of src/ui/uiGeometry.js, never a colour or a length of their own.
 * @type {readonly [string, string, string, string][]}
 */
export const TOKENS = [
  ['--ground-face', 'var(--panel)', 'var(--bg)', 'the chrome itself: the bar, the rail, the panes'],
  ['--ground-edge', 'var(--line)', 'var(--line-strong)', 'where one region of the chrome meets another'],
  ['--recessed-face', 'var(--bg)', 'var(--bg)', 'cut into the chrome: the canvas, the scene views, wells of code and output'],
  ['--recessed-edge', 'var(--line)', 'var(--line-strong)', 'a well’s ring'],
  ['--field-face', 'var(--bg)', 'var(--bg)', 'a field a person types into: a recess that holds'],
  ['--field-edge', 'var(--line-strong)', 'var(--line-strong)', 'a field’s ring: an operable boundary'],
  ['--raised-face', 'var(--panel)', 'var(--bg)', 'a control: a button, a select, a menu’s trigger'],
  ['--raised-edge', 'var(--line-strong)', 'var(--line-strong)', 'a control’s ring: an operable boundary'],
  ['--raised-hover-face', 'var(--panel-hover)', 'var(--bg)', 'a control under the pointer: a step past its face; under line the face stays and the ring carries it'],
  ['--raised-hover-edge', 'var(--muted)', 'var(--ink)', 'a control under the pointer: its ring darkens a step past the strong line; under line it goes to the ink'],
  // Pressed: raised → recessed while held, keeping its face (ui-materials rule 5); a state fill, so line keeps it.
  ['--pressed-face', 'var(--panel-active)', 'var(--panel-active)', 'a neutral control held down'],
  ['--solid-face', 'var(--accent)', 'var(--accent)', 'a solid face: a primary button, a pressed toggle, a chosen segment'],
  ['--solid-hover-face', 'var(--accent-hover)', 'var(--accent-hover)', 'a solid face under the pointer'],
  ['--solid-pressed-face', 'var(--accent-active)', 'var(--accent-active)', 'a solid face held down'],
  ['--on-solid', 'var(--accent-ink)', 'var(--accent-ink)', 'text and icons on a solid face'],
  ['--field-hover-edge', 'var(--muted)', 'var(--ink)', 'a field or a menu trigger under the pointer'],
  ['--card-face', 'var(--panel)', 'var(--bg)', 'a card in a pane: a decision, a proposal, a question'],
  ['--card-edge', 'var(--line)', 'var(--line-strong)', 'a card’s ring: its fill is the pane’s, so the ring is what separates it'],
  ['--overlay-face', 'var(--panel)', 'var(--bg)', 'a layer above the content: menus, floating bars, ⌘K, dialogs'],
  ['--overlay-edge', 'var(--line)', 'var(--line-strong)', 'an overlay’s ring'],
  ['--overlay-shadow-popup', 'var(--shadow-popup)', 'none', 'the cast of a menu or a popover'],
  ['--overlay-shadow-floating', 'var(--shadow-floating)', 'none', 'the cast of a floating bar or a pane over the canvas'],
  ['--overlay-shadow-modal', 'var(--shadow-modal)', 'none', 'the cast of a dialog'],
  ['--overlay-backdrop', 'var(--scrim)', 'var(--scrim)', 'behind a modal dialog'],
  // A container in the ink's fill (the problem notice) says what it is by its fill, so under line it becomes the page
  // with a ring and its text the ink (ui-materials › line-and-mono, state fills kept).
  ['--toast-face', 'var(--inverse)', 'var(--bg)', 'a notice in the ink’s fill floating over the canvas'],
  ['--toast-ink', 'var(--inverse-ink)', 'var(--ink)', 'text on that notice'],
  ['--toast-edge', 'transparent', 'var(--line-strong)', 'under line, the notice’s ring'],
  ['--row-hover-face', 'var(--panel-hover)', 'var(--bg)', 'a menu row or list row under the pointer'],
  ['--row-hover-edge', 'transparent', 'var(--line)', 'under line, a row under the pointer takes a ring instead of a fill'],
];

/**
 * Every chrome part. The selector is the rule that paints it, as written in src/app.css.
 * @type {readonly Part[]}
 */
export const PARTS = [
  { selector: '.bar', layer: 'base', relief: 'ground', face: 'neutral', what: 'the top bar' },
  { selector: '.rail', layer: 'base', relief: 'ground', face: 'neutral', what: 'the rail' },
  { selector: '.left-pane', layer: 'base', relief: 'ground', face: 'neutral', what: 'the left pane' },
  { selector: '[data-pane="glyphs"] > .pane-head', layer: 'base', relief: 'ground', face: 'neutral', what: 'the Glyphs pane’s header, which its cells scroll under' },
  { selector: '.right-pane', layer: 'base', relief: 'ground', face: 'neutral', what: 'the right pane' },
  { selector: '.ref-compare-board', layer: 'base', relief: 'recessed', face: 'neutral', what: 'read-only numeral comparison' },
  { selector: '.scene-view', layer: 'base', relief: 'recessed', face: 'neutral', what: 'a scene view over the canvas (Proof, Grid, Table)' },
  { selector: '.out', layer: 'base', relief: 'recessed', face: 'neutral', what: 'a command’s output' },
  { selector: '.msg.assistant pre', layer: 'base', relief: 'recessed', face: 'neutral', what: 'code in an agent reply' },
  { selector: '.skill-text pre', layer: 'base', relief: 'recessed', face: 'neutral', what: 'a skill’s text in its proposal' },
  { selector: '.problem .trace', layer: 'base', relief: 'recessed', face: 'neutral', what: 'a problem’s trace' },
  { selector: 'input:is(:not([type]), [type="text"], [type="number"], [type="search"]), textarea', layer: 'base', relief: 'recessed', face: 'neutral', operable: true, what: 'a text field' },
  { selector: '#cli-input', layer: 'base', relief: 'recessed', face: 'neutral', operable: true, what: 'the command line' },
  { selector: '.info-grid input', layer: 'base', relief: 'recessed', face: 'neutral', operable: true, what: 'a coordinate field in the Info panel' },
  { selector: '.report-fields input:not([type]), .report-fields select, .report-fields textarea', layer: 'base', relief: 'recessed', face: 'neutral', operable: true, what: 'the report form’s fields' },
  { selector: '.line-bar input', layer: 'base', relief: 'recessed', face: 'neutral', operable: true, what: 'the Line scene’s text' },
  { selector: '.proof-bar input', layer: 'base', relief: 'recessed', face: 'neutral', operable: true, what: 'the Proof scene’s text' },
  { selector: '.composer', layer: 'base', relief: 'recessed', face: 'neutral', operable: true, what: 'the chat composer: a field that holds its buttons' },
  { selector: '.segmented', layer: 'base', relief: 'recessed', face: 'neutral', what: 'a segmented control’s tray: relief alternates, so raised segments sit in a recess' },
  { selector: 'button', layer: 'base', relief: 'raised', face: 'neutral', level: 'raised', operable: true, what: 'a button' },
  { selector: '.glyph-cell', layer: 'base', relief: 'raised', face: 'neutral', level: 'raised', operable: true, what: 'a glyph cell in the Glyphs pane: a grid cell, pressed to show its glyph' },
  { selector: '.grid-cell', layer: 'base', relief: 'raised', face: 'neutral', level: 'raised', operable: true, what: 'a glyph cell in the Grid scene: pressed to select, Enter to open' },
  { selector: 'select', layer: 'base', relief: 'raised', face: 'neutral', level: 'raised', operable: true, what: 'a select: pressed to open a list, so a control' },
  { selector: '.menu > summary', layer: 'base', relief: 'raised', face: 'neutral', level: 'raised', operable: true, what: 'a menu’s trigger' },
  { selector: 'button.primary', layer: 'base', relief: 'raised', face: 'solid', level: 'raised', operable: true, what: 'a primary button' },
  { selector: '.segmented button[aria-pressed="true"]', layer: 'base', relief: 'raised', face: 'solid', level: 'raised', operable: true, what: 'the chosen segment: selected is a solid face that stays raised (rule 5)' },
  { selector: '.split-toggle[aria-pressed="true"]', layer: 'base', relief: 'raised', face: 'solid', level: 'raised', operable: true, what: 'the split toggle when on' },
  { selector: '.proposal', layer: 'base', relief: 'raised', face: 'neutral', level: 'popup', what: 'an edit proposal in the Decisions tab' },
  { selector: '.decision.full', layer: 'base', relief: 'raised', face: 'neutral', level: 'popup', what: 'a decision card in the chat (its edge is the card edge since 18 December 2026)' },
  { selector: '.menu-items', layer: 'overlay', relief: 'ground', face: 'neutral', level: 'popup', what: 'a menu’s list' },
  { selector: '.samples-popover', layer: 'overlay', relief: 'ground', face: 'neutral', level: 'popup', what: 'the Proof bar’s Samples popover' },
  { selector: '.axis-bar', layer: 'overlay', relief: 'ground', face: 'neutral', level: 'floating', what: 'the floating tool bar' },
  { selector: '.tension-control', layer: 'overlay', relief: 'ground', face: 'neutral', level: 'floating', what: 'the floating tension control' },
  { selector: '.layout.narrow > .left-pane', layer: 'overlay', relief: 'ground', face: 'neutral', level: 'floating', what: 'the left pane over the canvas in a narrow window' },
  { selector: '.layout.narrow > .right-pane', layer: 'overlay', relief: 'ground', face: 'neutral', level: 'floating', what: 'the right pane over the canvas in a narrow window' },
  { selector: '.decision.full.thread-pin', layer: 'overlay', relief: 'ground', face: 'neutral', level: 'floating', what: 'a canvas thread pinned over the canvas' },
  { selector: '.split-label', layer: 'overlay', relief: 'ground', face: 'neutral', level: 'floating', what: 'a split half’s label' },
  { selector: '.cmdk', layer: 'overlay', relief: 'ground', face: 'neutral', level: 'modal', what: 'the ⌘K palette' },
  { selector: '.report-dialog', layer: 'overlay', relief: 'ground', face: 'neutral', level: 'modal', what: 'the problem report dialog' },
  { selector: '.shortcuts-sheet', layer: 'overlay', relief: 'ground', face: 'neutral', level: 'modal', what: 'the keyboard shortcuts sheet' },
];

/**
 * The tokens a part's rule must paint with: its face, its edge and, for an overlay, its cast. A solid face takes the
 * accent's tokens from src/ui/uiColors.js, the same in every material but chroma.
 * @param {Part} part
 * @returns {string[]}
 */
export function tokensFor(part) {
  if (part.face === 'solid') return ['--solid-face', '--on-solid'];
  if (part.layer === 'overlay') {
    const cast = part.level === 'floating' || part.level === 'modal' ? `--overlay-shadow-${part.level}` : '--overlay-shadow-popup';
    return ['--overlay-face', '--overlay-edge', cast];
  }
  if (part.relief === 'raised') return part.level === 'raised' ? ['--raised-face', '--raised-edge'] : ['--card-face'];
  if (part.relief === 'recessed') return part.operable ? ['--field-face', '--field-edge'] : ['--recessed-face'];
  return ['--ground-face'];
}

/**
 * The skill's rules a part list can break, as readable lines (ui-materials › The taxonomy, rules 2 to 4).
 * @param {readonly Part[]} parts
 * @returns {string[]}
 */
export function partProblems(parts) {
  const out = [];
  for (const p of parts) {
    // Rule 4: compatible pairs only.
    if (p.face === 'display' && p.relief !== 'recessed') out.push(`${p.selector}: a display face is always recessed`);
    if (p.face === 'emissive' && p.relief !== 'recessed') out.push(`${p.selector}: an emissive face is a lamp in a hole, recessed`);
    // An overlay casts at popup or higher; a base part casts only when it is raised.
    if (p.layer === 'overlay' && !['popup', 'floating', 'modal'].includes(p.level ?? '')) out.push(`${p.selector}: an overlay casts at popup, floating or modal`);
    if (p.layer === 'base' && p.relief !== 'raised' && p.level) out.push(`${p.selector}: only a raised part casts in the base layer`);
    if (p.relief === 'raised' && !p.level) out.push(`${p.selector}: a raised part names its level (raised for a control, popup for a card)`);
    // An operable boundary is a control (raised) or a field (recessed); a card or a ground is never one.
    if (p.operable && !(p.relief === 'raised' && p.level === 'raised') && p.relief !== 'recessed') out.push(`${p.selector}: an operable part is a control or a field`);
  }
  return out;
}

/** The material tokens as CSS, for src/tokens.css: the fill table, then the line table under its media. */
export function materialCss() {
  const width = Math.max(...TOKENS.map(([t]) => t.length));
  const row = (/** @type {string} */ token, /** @type {string} */ value, indent, what = '') => `${indent}${`${token}:`.padEnd(width + 1)} ${value};${what ? ` /* ${what} */` : ''}`;
  return [
    `/* Material tokens: ${MATERIAL.name}, from src/ui/uiMaterial.js (docs/design/ui-materials.md). Delineation turns to line under ${MATERIAL.line}. */`,
    ':root {',
    ...TOKENS.map(([t, fill, , what]) => row(t, fill, '  ', what)),
    '}',
    `@media ${MATERIAL.line} {`,
    '  :root {',
    ...TOKENS.filter(([, fill, line]) => fill !== line).map(([t, , line]) => row(t, line, '    ')),
    '  }',
    '}',
    '',
  ].join('\n');
}
