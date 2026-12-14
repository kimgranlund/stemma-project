// The scoring matrix (docs/design/reference-images.md): the reference's style brief beside the
// drawing's, one row per measurable facet, each named by its concept in the design-quality
// vocabulary scheme. A style request is judged on these rows; an exact trace on IoU (compare.js).
// Genre and historical class are judged from the image, never measured, so they are not rows.

/**
 * A facet: the concept it measures, how to read it from a brief, its unit, and how close counts
 * as a match (within rel of the reference value, or within abs, whichever is looser).
 * @typedef {{ facet: string, read: (b: any) => number | null, unit: string, rel?: number, abs?: number }} Facet
 */

/** @type {Facet[]} */
const FACETS = [
  { facet: 'design-quality:weight', read: (b) => b.weight.inkShare, unit: 'share of the window that is ink', rel: 0.1, abs: 0.01 },
  { facet: 'design-quality:stroke-width', read: (b) => b.stroke.median, unit: 'font units', rel: 0.1, abs: 4 },
  { facet: 'design-quality:thick-stroke', read: (b) => b.stroke.thick, unit: 'font units', rel: 0.1, abs: 4 },
  { facet: 'design-quality:thin-stroke', read: (b) => b.stroke.thin, unit: 'font units', rel: 0.15, abs: 4 },
  { facet: 'design-quality:contrast', read: (b) => b.contrast, unit: 'thick over thin', rel: 0.15, abs: 0.1 },
  { facet: 'design-quality:slant', read: (b) => b.slant, unit: 'degrees, right lean positive', abs: 2 },
  { facet: 'design-quality:proportion', read: (b) => (b.letters[0]?.height ? Math.round((b.letters[0].width / b.letters[0].height) * 100) / 100 : null), unit: 'width over height of the first letter', rel: 0.05, abs: 0.02 },
  { facet: 'design-quality:corner-sharpness', read: (b) => b.corners.sharpShare, unit: 'share of corners turning 85° or more', abs: 0.15 },
  { facet: 'property:spacing', read: (b) => b.spacing?.gapToStem ?? null, unit: 'gap between letters over stroke width', rel: 0.15, abs: 0.1 },
];

/** The concepts the matrix rows name, for the vocabulary check. */
export const MATRIX_FACETS = FACETS.map((f) => f.facet);

/**
 * Compare two style briefs facet by facet.
 * @param {any} reference the reference's brief (briefReference) @param {any} drawing the drawing's brief over the same window
 */
export function scoringMatrix(reference, drawing) {
  const rows = FACETS.map(({ facet, read, unit, rel = 0, abs = 0 }) => {
    const ref = read(reference), drawn = read(drawing);
    if (ref == null && drawn == null) return { facet, reference: null, drawing: null, unit, match: null };
    // Measurable on one side only (a second letter or a thin stroke lost, or gained): that is a difference, so it counts as off.
    if (ref == null || drawn == null) return { facet, reference: ref ?? null, drawing: drawn ?? null, unit, match: false };
    const diff = Math.round((drawn - ref) * 100) / 100;
    const allowed = Math.max(Math.abs(ref) * rel, abs);
    return { facet, reference: ref, drawing: drawn, difference: diff, unit, match: Math.abs(drawn - ref) <= allowed + 1e-9 };
  });
  const scored = rows.filter((r) => r.match !== null);
  const matched = scored.filter((r) => r.match).length;
  return { rows, matched, scored: scored.length, off: scored.filter((r) => !r.match).map((r) => r.facet) };
}
