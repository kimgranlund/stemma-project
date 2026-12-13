// alternates namespace: setAlternates, deleteAlternates.
//
// The font's contextual alternates (calt) rule: ordered default glyphs, each with the alternate
// it takes in context (src/core/alternates.js). The rule lives on the default glyphs' records,
// so setting it is a glyph edit with ordinary review and undo. Font operations: they replace the
// glyph objects they change and never touch outlines.

import { checkPairs, FEATURE, MODES } from '../core/alternates.js';
import { glyphIdOf } from '../core/ids.js';
/** @import { Registry } from '../core/registry.js' */

const nameList = (what) => ({ type: 'array', items: { type: 'string' }, minItems: 1, description: what });

/** Take the calt entry off every glyph that has one; returns the names changed. */
function clearRule(font) {
  const cleared = [];
  for (const [name, g] of Object.entries(font.glyphs)) {
    if (!g.alternates?.[FEATURE]) continue;
    const { [FEATURE]: _gone, ...rest } = g.alternates;
    const next = { ...g };
    if (Object.keys(rest).length) next.alternates = rest; else delete next.alternates;
    font.glyphs[name] = next;
    cleared.push(name);
  }
  return cleared;
}

/** @param {Registry} registry */
export function register(registry) {
  registry.define({
    name: 'setAlternates',
    namespace: 'alternates',
    scope: 'font',
    summary: 'Set the contextual alternates (calt) rule: the i-th default glyph takes the i-th alternate when the glyph before it, as already shaped, is a default (mode class), or the same default (mode repeat). Replaces the rule there was. A pair whose names differ in base, such as C and Ccedilla.ss01, is shown for review.',
    args: {
      type: 'object',
      properties: {
        defaults: nameList('Default glyphs, in order, such as ["B", "C"]'),
        alternates: nameList('Their alternates in the same order, such as ["B.ss01", "C.ss01"]'),
        mode: { enum: MODES, description: 'class (default): any default before it triggers; repeat: only the same default, as in the second O of BOOKKEEPER' },
      },
      required: ['defaults', 'alternates'],
      additionalProperties: false,
    },
    masters: 'all',
    example: { defaults: ['B', 'C'], alternates: ['B.ss01', 'C.ss01'], mode: 'class' },
    run(font, { defaults, alternates, mode = 'class' }, ctx) {
      const { problems, review } = checkPairs(font, defaults, alternates);
      if (problems.length) return ctx.fail(problems.join('; '));
      const ids = alternates.map((n) => glyphIdOf(font, n));
      const noId = alternates.filter((n, i) => !ids[i]);
      if (noId.length) return ctx.fail(`${noId.join(', ')} ha${noId.length === 1 ? 's' : 've'} no glyph id yet; open the font in a session first`);
      const before = clearRule(font);
      defaults.forEach((name, i) => {
        const g = font.glyphs[name];
        font.glyphs[name] = { ...g, alternates: { ...(g.alternates ?? {}), [FEATURE]: { glyph: ids[i], mode } } };
      });
      if (review.length) {
        ctx.warn('needsReview', `${review.map((p) => `${p.default} -> ${p.alternate}`).join(', ')}: the alternate's name is not its default's; check the pairing is in the order you meant`);
      }
      return { feature: FEATURE, mode, pairs: defaults.map((d, i) => ({ default: d, alternate: alternates[i] })), cleared: before.filter((n) => !defaults.includes(n)), review };
    },
  });

  registry.define({
    name: 'deleteAlternates',
    namespace: 'alternates',
    scope: 'font',
    summary: 'Delete the contextual alternates (calt) rule from every glyph. The alternate glyphs stay in the font.',
    args: { type: 'object', properties: {}, additionalProperties: false },
    effects: { destructive: true },
    masters: 'all',
    example: {},
    run(font, _args, ctx) {
      const cleared = clearRule(font);
      if (!cleared.length) ctx.warn('noRule', 'the font has no contextual alternates rule');
      return { cleared };
    },
  });
}
