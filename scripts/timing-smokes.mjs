// The browser timing smokes, run against a dev server this script starts and stops: the 4 ms
// frame budget (browser-smoke.cjs: a 20-node drag and a pan on a 500-node glyph) and the open
// and export limits (perf-smoke.cjs: open under 5 s, each export under 10 s), and the WebMCP
// door on the browser's real model context (webmcp-smoke.cjs, issue #363), and the glyph cells drawn only in view
// (glyph-cells-smoke.cjs: counts, the grid keyboard, focus), the rail panes (panels-smoke.cjs), the theme
// (theme-smoke.cjs), the presence marks (presence-smoke.cjs), the screen layout (layout-smoke.cjs) and the Glyphs and
// Find panes (glyphs-find-smoke.cjs). CI runs it on
// every pull request as its own job (docs/design/code-rubric.md, decision of 13 December 2026). A smoke that only
// missed a time limit gets a second try, since a slow runner can miss one once; any other failure fails at once.
//
//   npm run smoke:timing                 needs Playwright's Chromium: npx playwright install chromium
//   SMOKE_PORT=5180 npm run smoke:timing
//
// The server replays recorded model turns (--replay gateway/replay), so it never reads a key, and
// the smokes start only once that server has printed its own "Stemma prototype at" line, so a
// different server already answering on the port is never timed.

import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const port = process.env.SMOKE_PORT ?? '5174';
const url = `http://127.0.0.1:${port}/`;
// controls-smoke.cjs is not a timing smoke, but it needs the same server and browser, and the controls' keyboard and
// states have no other guard in CI (docs/design/ui-components.md). The WebMCP smoke rides along too: it needs the same
// server and the same Chromium, launched with the WebMCP switch. So does panels-smoke.cjs (Kim, 19 December 2026):
// it presses the panes' buttons, which no unit test does. It is last, after everything that is timed. theme-smoke.cjs
// follows it (docs/design/ui-colors.md, decision of 21 December 2026): the File menu's theme rows by keyboard, the
// theme before the first paint and in forced colours, none of which a unit test can see. layout-smoke.cjs and
// glyphs-find-smoke.cjs come after it (Kim, 22 December 2026; docs/design/code-rubric.md), then chat-prose-smoke.cjs,
// how a reply looks, and last dialog-keys-smoke.cjs: no unit test has a real modal dialog.
const SMOKES = [
  ['scripts/browser-smoke.cjs', url],
  ['scripts/perf-smoke.cjs', url],
  ['scripts/controls-smoke.cjs', url],
  ['scripts/glyph-cells-smoke.cjs', url],
  ['scripts/webmcp-smoke.cjs', url],
  ['scripts/panels-smoke.cjs', url],
  ['scripts/theme-smoke.cjs', url],
  ['scripts/presence-smoke.cjs', url],
  ['scripts/layout-smoke.cjs', url],
  ['scripts/glyphs-find-smoke.cjs', url],
  ['scripts/chat-references-smoke.mjs', '--chromium'],
  ['scripts/chat-prose-smoke.cjs', url],
  ['scripts/dialog-keys-smoke.cjs', url],
];

/** The exit code of a smoke that missed a time limit and found nothing else wrong (browser-smoke.cjs, perf-smoke.cjs). */
const SLOW = 3;

const env = { ...process.env };
delete env.ANTHROPIC_API_KEY;
const server = spawn(process.execPath, ['scripts/serve.mjs', '--port', port, '--replay', 'gateway/replay'], { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] });
const stop = () => { if (server.exitCode === null && server.signalCode === null) server.kill(); };
process.on('exit', stop);

/** Resolve once this server says it is listening; reject if it exits first or takes over 15 s. */
const ready = () => new Promise((resolve, reject) => {
  let out = '';
  const timer = setTimeout(() => reject(new Error(`the dev server did not start on port ${port} within 15 s`)), 15000);
  const read = (chunk) => {
    out += chunk;
    if (/Stemma prototype at /.test(out)) { clearTimeout(timer); resolve(); }
  };
  server.stdout.on('data', read);
  server.stderr.on('data', (chunk) => { out += chunk; process.stderr.write(chunk); });
  server.on('exit', (code, signal) => { clearTimeout(timer); reject(new Error(`the dev server exited (${signal ?? `code ${code}`}) before it was ready: ${out.split('\n').find((l) => /Error|EADDRINUSE/.test(l))?.trim() ?? out.trim().split('\n').at(-1) ?? 'no output'}`)); });
});

/** Run one smoke; resolve to its exit code. */
const run = (file, arg) => new Promise((done) => {
  console.log(`\n$ node ${file} ${arg}`);
  spawn(process.execPath, [file, arg], { cwd: root, stdio: 'inherit' }).on('exit', (code) => done(code ?? 1));
});

let failed = 0;
try {
  await ready();
  // It printed its line; confirm it answers before timing anything.
  const res = await fetch(url, { signal: AbortSignal.timeout(5000) });
  if (!res.ok) throw new Error(`the dev server answered ${res.status} at ${url}`);
  for (const [file, arg] of SMOKES) {
    let code = await run(file, arg);
    if (code === SLOW) {
      // `::warning::` puts the line on the run's page in GitHub, so that a budget missed often is seen.
      console.log(`${process.env.GITHUB_ACTIONS ? '::warning::' : ''}${file} missed a time limit; trying it a second time.`);
      code = await run(file, arg);
    }
    if (code) failed++;
  }
} catch (err) {
  console.error(`FAIL ${err.message}`);
  failed++;
}
stop();
console.log(failed ? `\n${failed} timing smoke(s) failed.` : '\nTiming smokes passed.');
process.exitCode = failed ? 1 : 0;
