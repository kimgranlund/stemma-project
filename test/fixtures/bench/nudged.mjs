// A broken path-ops backend for the bench's --compare check (test/benchInkOutline.test.js): every point
// 0.005 units right, too close for the xor's area to see, and caught by comparing points by id.
import { jsBackend } from '../../../src/pathops/index.js';

export default {
  name: 'nudged',
  fit: jsBackend.fit,
  boolean(subject, clip, op) {
    const r = jsBackend.boolean(subject, clip, op);
    r.paths = r.paths.map((p) => ({ ...p, points: p.points.map((q) => ({ ...q, x: q.x + 0.005 })) }));
    return r;
  },
};
