// A broken path-ops backend for the bench's --compare check (test/benchInkOutline.test.js): the right
// outlines with the wrong ids, which breaks the contract that ids match across masters and backends.
import { jsBackend } from '../../../src/pathops/index.js';

export default {
  name: 'renamed',
  fit: jsBackend.fit,
  boolean(subject, clip, op) {
    const r = jsBackend.boolean(subject, clip, op);
    r.paths = r.paths.map((p) => ({ ...p, points: p.points.map((q) => ({ ...q, id: q.id + 'z' })) }));
    return r;
  },
};
