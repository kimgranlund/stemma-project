// A broken path-ops backend for the bench's --compare check (test/benchInkOutline.test.js): the same
// outlines turned the other way, which the xor's area alone does not see and the signed area does.
import { jsBackend } from '../../../src/pathops/index.js';

export default async () => ({
  name: 'reversed',
  fit: jsBackend.fit,
  boolean(subject, clip, op) {
    const r = jsBackend.boolean(subject, clip, op);
    r.paths = r.paths.map((p) => ({ ...p, points: [p.points[0], ...p.points.slice(1).reverse()] }));
    return r;
  },
});
