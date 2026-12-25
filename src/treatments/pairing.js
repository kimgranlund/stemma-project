// Whether the outlines the masters draw can be blended point by point, by the export's rule. A treatment can cut
// another segment in one master than in the next, so the stored outlines can pair where the drawn ones do not.

import { segmentsOf } from '../core/model.js';
/** @import { Path } from '../core/types.js' */

/**
 * Why the closed paths of a glyph's sources do not pair, in the export's words; null when they do.
 * @param {Path[][]} sources each source's closed paths, in order @returns {string | null}
 */
export function pairingProblem(sources) {
  const [first] = sources;
  if (sources.some((paths) => paths.length !== first.length)) return `${sources.map((paths) => paths.length).join(' / ')} closed paths in the masters`;
  const kinds = (/** @type {Path} */ p) => segmentsOf(p).map((s) => (s.handles.length ? 'curve' : 'line')).join();
  const i = first.findIndex((p, k) => sources.some((paths) => kinds(paths[k]) !== kinds(p)));
  return i < 0 ? null : `path ${i + 1} has a line in one master where another has a curve, or more segments`;
}
