// Runs the path-ops contract tests (test/pathops.test.js) against a WebAssembly backend, for the
// benchmark in docs/design/bezier-editor-spec.md: a backend that is faster but breaks the contract is
// not a candidate. The backend is installed in place of the JS one before the test file loads, so
// every test, the ink outline and the worker task included, runs on it.
//
//   node scripts/bench-backends/contract.mjs pathkit | canvaskit | clipper2 --modules DIR
//
// One test is expected to fail under any backend but JS: "the backend is swappable" checks that the
// default it restores is named js.

import { pathOps } from '../../src/pathops/index.js';

const [name] = process.argv.slice(2);
const i = process.argv.indexOf('--modules');
const modules = i > 0 ? process.argv[i + 1] : null;
const loaders = {
  pathkit: async () => (await import('./skia.mjs')).loadSkia({ modules, build: 'pathkit' }),
  canvaskit: async () => (await import('./skia.mjs')).loadSkia({ modules, build: 'canvaskit' }),
  clipper2: async () => (await import('./clipper2.mjs')).loadClipper2({ modules }),
};
if (!loaders[name] || !modules) {
  console.error('Usage: node scripts/bench-backends/contract.mjs pathkit | canvaskit | clipper2 --modules DIR (a folder with the package installed by npm i --no-save)');
  process.exit(2);
}
pathOps.use(await loaders[name]());
await import('../../test/pathops.test.js');
