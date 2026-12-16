// Clipper2 as a path-ops backend, for the WebAssembly benchmark only: a speed floor, not a candidate.
// clipper2-wasm 0.4.0 (Clipper2 compiled to WebAssembly, BSL-1.0, npm, checked 16 December 2026) works on
// polygons, so each outline is flattened, clipped, and its polygons refitted to cubics with the JS fit.
// That breaks the contract's "curves stay exact" and gives no source map, so it is timed only, to show how
// fast a polygon clipper is on this workload. It is not a dependency of this repo: install it in a folder
// outside it with `npm i --no-save clipper2-wasm@0.4.0` and pass that folder as --modules.

import { readFileSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { flattenPath } from '../../src/core/model.js';
import { fitPoints } from '../../src/pathops/js/fit.js';

const OPS = { union: 'Union', intersection: 'Intersection', difference: 'Difference', xor: 'Xor' };
const STEPS = 16; // samples per curve: about 0.2 units off the curve on the bench's bowls, like the JS flattening
const PRECISION = 3; // decimal places Clipper2 keeps

/** @param {{ modules: string }} opts */
export async function loadClipper2({ modules }) {
  const require = createRequire(join(modules, 'node_modules', 'x.js'));
  let glue;
  try { glue = require.resolve('clipper2-wasm/dist/umd/clipper2z.js'); } catch {
    throw new Error(`clipper2-wasm is not in ${modules}. Install it there with: npm i --no-save clipper2-wasm@0.4.0`);
  }
  const wasmFile = glue.replace(/\.js$/, '.wasm');
  const t0 = performance.now();
  const K = await require(glue)({ wasmBinary: readFileSync(wasmFile) });
  const initMs = performance.now() - t0;
  const stats = { marshalMs: 0, opMs: 0, recoverMs: 0, unmatched: 0 };

  const toPaths = (paths) => {
    const out = new K.PathsD();
    for (const p of paths) {
      if (!p.closed) continue;
      const pts = flattenPath(p, STEPS);
      const d = K.MakePathD(pts.flatMap((q) => [q.x, q.y]));
      out.push_back(d);
      d.delete();
    }
    return out;
  };

  function boolean(subject, clip = [], op = 'union') {
    if (!OPS[op]) throw new Error(`Unknown boolean ${op}. Use union, intersection, difference or xor.`);
    let t = performance.now();
    const a = toPaths(subject), b = toPaths(clip);
    stats.marshalMs += performance.now() - t;
    t = performance.now();
    const sol = K.BooleanOpD(K.ClipType[OPS[op]], K.FillRule.NonZero, a, b, PRECISION);
    stats.opMs += performance.now() - t;
    t = performance.now();
    const polys = [];
    for (let i = 0; i < sol.size(); i++) {
      const path = sol.get(i);
      const pts = [];
      for (let k = 0; k < path.size(); k++) { const q = path.get(k); pts.push({ x: q.x, y: q.y }); q.delete(); }
      path.delete();
      polys.push(pts);
    }
    for (const x of [a, b, sol]) x.delete();
    stats.marshalMs += performance.now() - t;
    t = performance.now();
    // Refit, with fresh ids: there is no source map to recover.
    let n = 0;
    const paths = polys.map((pts, i) => {
      const cubics = fitPoints(pts, { tolerance: 0.5, closed: true });
      const points = [];
      for (const cb of cubics) points.push({ id: `h${++n}`, x: cb[1].x, y: cb[1].y, kind: 'handle' }, { id: `h${++n}`, x: cb[2].x, y: cb[2].y, kind: 'handle' }, { id: `n${++n}`, x: cb[3].x, y: cb[3].y, kind: 'node', nodeType: 'corner' });
      return { id: `px${i + 1}`, closed: true, points };
    });
    stats.recoverMs += performance.now() - t;
    return { paths, source: new Map(), changed: true };
  }

  return { name: 'clipper2 (polygons, WebAssembly; refitted, no source map)', boolean, fit: fitPoints, stats, initMs, wasmBytes: statSync(wasmFile).size, glueBytes: statSync(glue).size };
}
