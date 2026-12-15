// The UI's lengths (docs/design/ui-geometry.md): the table in src/ui/uiGeometry.js holds the system's identities,
// matches the ui-geometry skill's affine preset at 13 px, and agrees with the layout's own start widths.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { LENGTHS, ROOT, lengthsAt, snapped, identityProblems, tokensCss } from '../src/ui/uiGeometry.js';
import { PANES, NARROW_MAX } from '../src/ui/layout.js';
import { COLORS } from '../src/ui/uiColors.js';
import { TOKENS } from '../src/ui/uiMaterial.js';

test('the identities hold at the root size, and a broken table fails them', () => {
  const px = lengthsAt();
  assert.deepEqual(identityProblems(px), []);
  // Negative control: a control height that is not S + 2I, and a fractional length.
  const broken = { ...px, '--control-h': px['--control-h'] + 2, '--inset': 4.5 };
  const found = identityProblems(broken);
  assert.ok(found.some((p) => p.startsWith('h = S + 2I')), found.join('\n'));
  assert.ok(found.some((p) => p.includes('not a whole px')), found.join('\n'));
});

test('the lengths are the affine preset\'s at n = 13 (derive.mjs --preset affine --n 13, 2026-12-15)', () => {
  const px = lengthsAt(ROOT);
  const want = {
    '--n': 13, '--line-body': 18, '--text-small': 11, '--text-kicker': 9, '--text-title': 15, '--text-heading': 16,
    '--inset': 4, '--text-edge': 8, '--button-end': 13, '--slot': 18, '--control-h': 26, '--control-h-inline': 18,
    '--icon-sm': 13, '--icon-lg': 18, '--radius': 7, '--radius-inner': 4, '--frame-pad': 4, '--segment-row': 18,
    '--radius-frame': 7, '--radius-row': 4, '--card-pad': 18, '--radius-card': 13, '--radius-dialog': 17,
    '--panel-inset': 18, '--page-inset': 26, '--gutter': 8, '--header-h': 44, '--target': 24,
  };
  for (const [t, v] of Object.entries(want)) assert.equal(px[t], v, t);
  // The two blends that land on half a pixel, snapped and named.
  assert.deepEqual(snapped(ROOT).map(([t]) => t), ['--icon-md', '--mark']);
  assert.equal(px['--icon-md'], 16);
});

test('the lines move with n, and fixed lengths do not', () => {
  const at14 = lengthsAt(14);
  assert.equal(at14['--control-h'], 30); // 4n − 26
  assert.equal(at14['--target'], 24);
  assert.equal(at14['--pane-left'], 240);
});

test('every token is declared once, and the pane start widths match the layout\'s', () => {
  const names = LENGTHS.map(([t]) => t);
  assert.equal(new Set(names).size, names.length);
  const px = lengthsAt();
  assert.equal(px['--pane-left'], PANES.left.start);
  assert.equal(px['--pane-right'], PANES.right.start);
  // The panes float below the rail, both panes and 400 px of canvas, so the rail width has one home here too.
  assert.equal(NARROW_MAX + 1, px['--rail-w'] + px['--pane-left'] + px['--pane-right'] + 400);
});

test('app.css reads only declared tokens', () => {
  const css = readFileSync(new URL('../src/app.css', import.meta.url), 'utf8');
  const declared = new Set([...LENGTHS.map(([t]) => t), ...tokensCss().matchAll(/(--shadow-[a-z]+):/g)].map((x) => (Array.isArray(x) ? x[1] : x)));
  // Colour and material tokens (src/ui/uiColors.js, src/ui/uiMaterial.js) and the properties app.css sets itself.
  const colours = new Set([...COLORS.map(([t]) => t), ...TOKENS.map(([t]) => t), ...[...css.matchAll(/(--[a-z-]+):/g)].map((m) => m[1])]);
  const used = [...css.matchAll(/var\((--[a-z-]+)/g)].map((m) => m[1]);
  const unknown = [...new Set(used.filter((t) => !declared.has(t) && !colours.has(t) && !['--icon', '--left-pane', '--right-pane'].includes(t)))];
  assert.deepEqual(unknown, []);
});
