// A broken path-ops backend for the bench's --compare check (test/benchInkOutline.test.js): it keeps the
// path count and ids but moves the last path of every union 5 units right, so only geometry catches it.
import { jsBackend } from '../../../src/pathops/index.js';

export default {
  name: 'shifted',
  fit: jsBackend.fit,
  boolean(subject, clip, op) {
    const r = jsBackend.boolean(subject, clip, op);
    const last = r.paths[r.paths.length - 1];
    if (last) r.paths[r.paths.length - 1] = { ...last, points: last.points.map((p) => ({ ...p, x: p.x + 5 })) };
    return r;
  },
};
