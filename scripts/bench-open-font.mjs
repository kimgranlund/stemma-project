// Times opening a compiled font as a project (docs/design/opening-compiled-fonts.md, decision of 16
// December 2026) on a crafted font (test/fixtures/craftedFont.js) of --glyphs glyphs of 105 points
// each (18,900: 1.98 million points, under the 2 million a font may hold).
//
//   node --expose-gc scripts/bench-open-font.mjs [--glyphs 18900] [--max-major-gc-ms N]
//   node scripts/bench-open-font.mjs --browser http://localhost:5173/ [--glyphs 18900] [--font file.otf]
//
// In Node it runs the store worker's import on a store in memory, then its copy to storage, then two
// saves with no edit, and prints each one's time, the time spent in major garbage collections and the
// peak resident memory. --max-major-gc-ms fails the run (exit 1) when the major collections of the import
// and its copy (a collection's entry can come after the step that caused it) take longer: the import
// writes no glif text and makes no second model, so at 2 million points they stay well under a second
// (measured 16 December 2026; see the decision).
// With --browser it drives a running `npm start` in Playwright's Chromium: the font goes in through the
// File menu's font input, then a save with no edit, another, a one-glyph edit and a save; for each, the
// wall time, the longest main-thread task (longtask) and the renderer processes' peak resident memory,
// page and store worker together.

import { writeFileSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PerformanceObserver, constants } from 'node:perf_hooks';
import { craftedFont } from '../test/fixtures/craftedFont.js';
import { createMemoryFS } from '../src/store/fs.js';
import { createProjectStore } from '../src/store/store.js';

const argv = process.argv.slice(2);
const str = (name, d) => { const i = argv.indexOf(`--${name}`); return i >= 0 && i + 1 < argv.length ? argv[i + 1] : d; };
const num = (name, d) => {
  const v = str(name, null);
  if (v === null) return d;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 1) { console.error(`--${name} takes a number of 1 or more, as in --${name} ${d ?? 1000}; got ${v}`); process.exit(2); }
  return n;
};
const GLYPHS = num('glyphs', 18900), MAX_GC = num('max-major-gc-ms', null), BROWSER = str('browser', null), FONT = str('font', null);
const mb = (n) => Math.round(n / 1048576);

const bytes = FONT ? new Uint8Array(readFileSync(FONT)) : await craftedFont({ count: GLYPHS + 1 });
console.log(`${FONT ?? `crafted font: ${GLYPHS} glyphs, ${GLYPHS * 105} points`}, ${mb(bytes.length * 10) / 10} MB`);

if (BROWSER) await browser(BROWSER);
else await node();

async function node() {
  let major = 0;
  new PerformanceObserver((l) => { for (const e of l.getEntries()) if (e.detail?.kind === constants.NODE_PERFORMANCE_GC_MAJOR) major += e.duration; }).observe({ entryTypes: ['gc'] });
  const store = createProjectStore(createMemoryFS(), { remember: true, deferCopy: true, locks: null });
  let t = performance.now(), gc = 0;
  const lap = async (what) => {
    await new Promise((r) => setTimeout(r, 100)); // let the gc entries arrive
    const now = performance.now();
    console.log(`${what}: ${Math.round(now - t)} ms, major collections ${Math.round(major - gc)} ms, resident ${mb(process.memoryUsage().rss)} MB`);
    const spent = major - gc;
    t = performance.now(); gc = major;
    return spent;
  };
  const r = await store.importFont({ bytes, fileName: 'Bench.otf' });
  const importGc = (await lap('import (the font is open)')) + (await store.settle(), await lap('copy to storage'));
  for (const which of ['first', 'second']) {
    const s = await store.request('save', { font: r.font });
    await lap(`${which} save, no edit (${s.written.length} written, ${s.compared} compared, listed ${s.listed})`);
  }
  console.log(`peak resident ${mb(process.resourceUsage().maxRSS * 1024)} MB`);
  console.log(`major collections in the import and its copy: ${Math.round(importGc)} ms`);
  if (MAX_GC != null && importGc > MAX_GC) { console.error(`the import's major collections took ${Math.round(importGc)} ms, over --max-major-gc-ms ${MAX_GC}`); process.exit(1); }
}

async function browser(url) {
  const { chromium } = await import('playwright');
  const file = join(tmpdir(), `stemma-bench-${process.pid}.otf`);
  writeFileSync(file, bytes);
  const server = await chromium.launchServer();
  const b = await chromium.connect(server.wsEndpoint());
  const renderers = () => descendants(server.process().pid).filter((p) => { try { return readFileSync(`/proc/${p}/cmdline`, 'utf8').includes('--type=renderer'); } catch { return false; } });
  let peak = 0;
  const sampler = setInterval(() => { peak = Math.max(peak, rss(renderers())); }, 200);
  try {
    const page = await b.newPage();
    await page.goto(url);
    await page.waitForFunction(() => window.stemma?.session?.font && window.stemma?.files);
    await page.evaluate(() => { window.__tasks = []; new PerformanceObserver((l) => { for (const e of l.getEntries()) window.__tasks.push(e.duration); }).observe({ type: 'longtask', buffered: true }); });
    const phase = async (what, fn) => {
      await page.evaluate(() => { window.__tasks.length = 0; });
      peak = rss(renderers());
      const t0 = Date.now();
      const out = await fn();
      const ms = Date.now() - t0;
      await page.waitForTimeout(300);
      const longest = Math.round(Math.max(0, ...(await page.evaluate(() => window.__tasks))));
      console.log(JSON.stringify({ phase: what, ms, longestTask: longest, peakRendererMB: Math.round(peak / 1024), ...(out ?? {}) }));
    };
    const before = await page.evaluate(() => window.stemma.session.font.project?.manifest?.id ?? null);
    await phase('open', async () => {
      await page.setInputFiles('[data-act=font-input]', file);
      await page.waitForFunction((id) => (window.stemma.session.font.project?.manifest?.id ?? null) !== id, before, { timeout: 600000, polling: 100 });
      const shown = Date.now();
      await page.evaluate(() => window.stemma.files.store.list()); // queued behind the copy to storage
      return { copyAfterShownMs: Date.now() - shown };
    });
    const save = () => page.evaluate(async () => ({ filesChanged: (await window.stemma.files.save()).filesChanged }));
    await phase('first save, no edit', save);
    await phase('second save, no edit', save);
    await phase('edit one glyph', () => page.evaluate(() => {
      const s = window.stemma.session, name = Object.keys(s.font.glyphs)[5], m = s.font.masters[0].id;
      s.tools.edit([{ op: 'setWidth', args: { width: s.font.glyphs[name].layers[m].width + 7 } }], { glyph: name });
    }));
    await phase('save after the edit', save);
  } finally {
    clearInterval(sampler);
    await b.close();
    await server.close();
  }
}

/** Every process below pid (Linux /proc). @param {number} pid */
function descendants(pid) {
  const kids = new Map();
  for (const d of readdirSync('/proc').filter((x) => /^\d+$/.test(x))) {
    try {
      const st = readFileSync(`/proc/${d}/stat`, 'utf8');
      const ppid = Number(st.slice(st.lastIndexOf(')') + 2).split(' ')[1]);
      (kids.get(ppid) ?? kids.set(ppid, []).get(ppid)).push(Number(d));
    } catch { /* a process that ended while we looked */ }
  }
  const out = [], stack = [pid];
  while (stack.length) for (const k of kids.get(stack.pop()) ?? []) { out.push(k); stack.push(k); }
  return out;
}

/** Resident memory of the processes, in KB. @param {number[]} pids */
function rss(pids) {
  let kb = 0;
  for (const p of pids) {
    try { kb += Number(/VmRSS:\s+(\d+)/.exec(readFileSync(`/proc/${p}/status`, 'utf8'))?.[1] ?? 0); } catch { /* ended */ }
  }
  return kb;
}
