// Skia's PathOps as a path-ops backend, for the WebAssembly benchmark only (docs/design/bezier-editor-spec.md,
// "WebAssembly path booleans, benchmarked"). Two builds of the same code: pathkit-wasm 1.0.0 (Skia's PathOps
// toolkit alone, 2022) and canvaskit-wasm 0.42.0 (current Skia, the whole 2D library). Both BSD-3-Clause, npm,
// checked 16 December 2026. Neither is a dependency of this repo: the package is loaded from a folder outside
// it (--modules), installed there with `npm i --no-save pathkit-wasm@1.0.0 canvaskit-wasm@0.42.0`.
//
//   const backend = await loadSkia({ modules, build: 'pathkit' | 'canvaskit' })
//
// Skia returns bare contours; scripts/bench-backends/recover.mjs rebuilds the source map the contract needs,
// and its time is counted, so the comparison is on the whole contract, not the raw operation. `stats` splits
// the time into marshalling (model paths into Skia and back out as commands), the operation, and recovery.

import { readFileSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { segmentsOf, segmentCubic } from '../../src/core/model.js';
import { fitPoints } from '../../src/pathops/js/fit.js';
import { recoverSource, contoursFromCmds } from './recover.mjs';

// The operation's name in each build: PathKit's PathOp.UNION, CanvasKit's PathOp.Union.
const OPS = { union: ['UNION', 'Union'], intersection: ['INTERSECT', 'Intersect'], difference: ['DIFFERENCE', 'Difference'], xor: ['XOR', 'XOR'] };

/** @param {{ modules: string, build: 'pathkit' | 'canvaskit' }} opts */
export async function loadSkia({ modules, build }) {
  const require = createRequire(join(modules, 'node_modules', 'x.js'));
  const pkg = build === 'pathkit' ? 'pathkit-wasm' : 'canvaskit-wasm';
  let glue;
  try { glue = require.resolve(`${pkg}/bin/${build}.js`); } catch {
    throw new Error(`${pkg} is not in ${modules}. Install it there with: npm i --no-save ${pkg}`);
  }
  const wasmFile = glue.replace(/\.js$/, '.wasm');
  const t0 = performance.now();
  // Node's fetch cannot read a file path, so hand Emscripten the bytes.
  const K = await require(glue)({ wasmBinary: readFileSync(wasmFile) });
  const initMs = performance.now() - t0;

  const stats = { marshalMs: 0, opMs: 0, recoverMs: 0, unmatched: 0 };
  const isPK = build === 'pathkit';
  const winding = isPK ? K.FillType.WINDING : K.FillType.Winding;

  /** Model paths into one Skia path (closed paths only; the caller keeps open ones). */
  function toSkia(paths) {
    const b = isPK ? K.NewPath() : new K.PathBuilder();
    b.setFillType(winding);
    for (const path of paths) {
      if (!path.closed) continue;
      const segs = segmentsOf(path);
      if (!segs.length) continue;
      const first = segmentCubic(path, segs[0])[0];
      b.moveTo(first.x, first.y);
      for (const seg of segs) {
        const c = segmentCubic(path, seg);
        if (seg.type === 'line') b.lineTo(c[3].x, c[3].y);
        else b.cubicTo(c[1].x, c[1].y, c[2].x, c[2].y, c[3].x, c[3].y);
      }
      b.close();
    }
    if (isPK) return b;
    const p = b.detachAndDelete ? b.detachAndDelete() : b.snapshot();
    return p;
  }
  /** Skia's commands as [verb, ...coords] arrays. CanvasKit gives one flat Float32Array. */
  function cmdsOf(p) {
    const raw = p.toCmds();
    if (isPK) return raw;
    const out = [];
    const n = { [K.MOVE_VERB]: 2, [K.LINE_VERB]: 2, [K.CUBIC_VERB]: 6, [K.CLOSE_VERB]: 0, [K.QUAD_VERB]: 4, [K.CONIC_VERB]: 5 };
    const verb = { [K.MOVE_VERB]: 0, [K.LINE_VERB]: 1, [K.CUBIC_VERB]: 4, [K.CLOSE_VERB]: 5, [K.QUAD_VERB]: 2, [K.CONIC_VERB]: 3 };
    for (let i = 0; i < raw.length;) { const v = raw[i]; out.push([verb[v], ...raw.slice(i + 1, i + 1 + n[v])]); i += 1 + n[v]; }
    return out;
  }

  function boolean(subject, clip = [], op = 'union') {
    if (!OPS[op]) throw new Error(`Unknown boolean ${op}. Use union, intersection, difference or xor.`);
    let t = performance.now();
    const a = toSkia(subject);
    const b = clip.length || op !== 'union' ? toSkia(clip) : null;
    stats.marshalMs += performance.now() - t;
    t = performance.now();
    let r;
    if (isPK) {
      if (b) { r = a.op(b, K.PathOp[OPS[op][0]]); b.delete(); } else r = a.simplify();
    } else {
      r = b ? K.Path.MakeFromOp(a, b, K.PathOp[OPS[op][1]]) : a._makeSimplified?.() ?? a.makeSimplified();
      b?.delete();
    }
    stats.opMs += performance.now() - t;
    t = performance.now();
    const contours = contoursFromCmds(cmdsOf(r ?? a));
    if (isPK) a.delete(); else { a.delete(); r?.delete(); }
    stats.marshalMs += performance.now() - t;
    t = performance.now();
    const out = recoverSource([...subject, ...clip], contours);
    stats.recoverMs += performance.now() - t;
    stats.unmatched += out.unmatched;
    return { paths: out.paths, source: out.source, changed: out.changed };
  }

  return {
    name: `${build} (Skia PathOps, WebAssembly)`,
    boolean,
    fit: fitPoints, // Skia has no curve fitting; the JS fit stays.
    stats,
    initMs,
    wasmBytes: statSync(wasmFile).size,
    glueBytes: statSync(glue).size,
  };
}
