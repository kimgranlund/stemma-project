// The browser timing smokes, run against a dev server this script starts and stops: the 4 ms
// frame budget (browser-smoke.cjs: a 20-node drag and a pan on a 500-node glyph) and the open
// and export limits (perf-smoke.cjs: open under 5 s, each export under 10 s). CI runs it on
// every pull request (docs/design/code-rubric.md, decision of 13 December 2026).
//
//   npm run smoke:timing          needs Playwright's Chromium: npx playwright install chromium
//   PORT=5180 npm run smoke:timing

import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const port = process.env.PORT ?? '5174';
const url = `http://127.0.0.1:${port}/`;
const SMOKES = [['scripts/browser-smoke.cjs', url], ['scripts/perf-smoke.cjs', url]];

const server = spawn(process.execPath, ['scripts/serve.mjs'], { cwd: root, env: { ...process.env, PORT: port }, stdio: ['ignore', 'pipe', 'inherit'] });
const stop = () => { if (server.exitCode === null) server.kill(); };
process.on('exit', stop);

/** Wait until the server answers, or fail after 15 s. */
async function ready() {
  for (const t0 = Date.now(); Date.now() - t0 < 15000;) {
    if (server.exitCode !== null) throw new Error(`the dev server exited with code ${server.exitCode}`);
    try { if ((await fetch(url)).ok) return; } catch { /* not listening yet */ }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`the dev server did not answer at ${url} within 15 s`);
}

/** Run one smoke; resolve to its exit code. */
const run = (file, arg) => new Promise((done) => {
  console.log(`\n$ node ${file} ${arg}`);
  spawn(process.execPath, [file, arg], { cwd: root, stdio: 'inherit' }).on('exit', (code) => done(code ?? 1));
});

let failed = 0;
try {
  await ready();
  for (const [file, arg] of SMOKES) if (await run(file, arg)) failed++;
} catch (err) {
  console.error(`FAIL ${err.message}`);
  failed++;
}
stop();
console.log(failed ? `\n${failed} timing smoke(s) failed.` : '\nTiming smokes passed.');
process.exitCode = failed ? 1 : 0;
