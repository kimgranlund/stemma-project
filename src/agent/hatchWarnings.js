// What an edit says of a hatch in a font with more than one master: it is drawn per master and does not blend. Said by the edit, and by
// an accept that runs its steps again (acceptWarnings.js).

import { registry } from '../kernel/index.js';
import { treatmentEnv, treatmentDefaults, liveLayer } from '../treatments/index.js';

const TREATMENT_OPS = new Set(['attachTreatment', 'setTreatmentParams', 'bakeTreatments']);

/**
 * The glyphs an edit's treatment steps ran on, by the names they have after the edit, and those of them
 * in which a hatch was baked. The steps are walked in order, as runStepsOnFont runs them: a step that
 * names no glyph runs on the last one made, and a name freed by a rename may be another glyph's later.
 * @param {any[]} steps @param {Record<string, any>[]} results one for each font operation, in order
 * @param {any[]} warnings @param {string} defaultGlyph
 */
function treatedGlyphs(steps, results, warnings, defaultGlyph) {
  let names = new Set(), baked = new Set(), at = defaultGlyph, next = 0;
  for (const st of steps) {
    if (registry.get(st.op).scope === 'font') {
      const { created = [], renamed = {} } = results[next++] ?? {};
      const now = (/** @type {string} */ n) => (Object.hasOwn(renamed, n) ? renamed[n] : n);
      at = now(created.at(-1) ?? at);
      names = new Set([...names].map(now)); baked = new Set([...baked].map(now));
    } else if (TREATMENT_OPS.has(st.op)) {
      const name = st.glyph ?? at;
      names.add(name);
      if (st.op === 'bakeTreatments' && warnings.some((w) => w.code === 'hatchBaked' && w.glyph === name)) baked.add(name);
    }
  }
  return { names, baked };
}

/**
 * A hatch is drawn per master and is not meant to interpolate (#499, Kim on 18 December 2026), so
 * attaching, tuning or baking one in a font with more than one master says so, once per glyph. A live
 * hatch is refused wherever masters blend, and so is a baked one until its mark is cleared (#540).
 * Both are read from the lines drawn, not from the steps, so a hatch that was detached or draws nothing
 * is not spoken of. Its own code, so it is never counted as an incompatible glyph.
 * A layer drawn here is the canvas's next from liveLayer's cache, unless commit rounds it into a new one.
 * @param {{ font: any, results: Record<string, any>[], warnings: any[] }} r what the steps made
 * @param {any[]} steps @param {Record<string, any>} after @param {string} defaultGlyph
 * @returns {{ code: string, message: string, ids: string[], glyph: string }[]}
 */
export function hatchWarnings({ font, results, warnings }, steps, after, defaultGlyph) {
  if ((font.masters?.length ?? 0) < 2) return [];
  // Only a hatch is drawn to look at: drawing every line-fill here would do the canvas's work twice.
  const pattern = treatmentDefaults(font, 'fillLines').pattern ?? 'flow';
  const hatched = (/** @type {any} */ g) => Object.entries(g?.layers ?? {}).some(([mid, /** @type {any} */ l]) => l.treatments?.some((/** @type {any} */ t) => t.type === 'fillLines' && (t.params?.pattern ?? pattern) === 'hatch')
    && liveLayer(l, treatmentEnv(font, mid)).layer.paths.some((/** @type {any} */ p) => p.perMaster === 'hatch'));
  const { names, baked } = treatedGlyphs(steps, results, warnings, defaultGlyph);
  return [...names].filter((name) => hatched(after[name]) || baked.has(name)).map((name) => ({
    code: 'hatchDoesNotBlend',
    message: hatched(after[name])
      ? `${name} carries a hatch, which is drawn per master and does not interpolate: a variable font or an instance between masters refuses it. Export the masters as static fonts, or remove the hatch to interpolate`
      : `${name} had a hatch, drawn per master, and its lines are now ordinary nodes that keep that mark: a variable font or an instance between masters refuses it. Export the masters as static fonts, or, once the lines correspond, clear the mark with deleteHatchMark`,
    ids: [],
    glyph: name,
  }));
}
