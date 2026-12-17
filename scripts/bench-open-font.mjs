// Times opening a compiled font as a project (docs/design/opening-compiled-fonts.md, decision of 16
// December 2026) on a crafted font (test/fixtures/craftedFont.js) of --glyphs glyphs of 105 points
// each (18,900: 1.98 million points; 37,800: 3.97 million, under the 4 million a font may hold).
//
//   node --expose-gc scripts/bench-open-font.mjs [--glyphs 18900] [--max-major-gc-ms N]
//   node scripts/bench-open-font.mjs --browser http://localhost:5173/ [--glyphs 37800] [--font file.otf]
//
// In Node it runs the store worker's import on a store in memory, then its copy to storage, then two
// saves with no edit, and prints each one's time, the time spent in major garbage collections and the
// peak resident memory. --max-major-gc-ms fails the run (exit 1) when the major collections of the import
// and its copy (a collection's entry can come after the step that caused it) take longer: the import
// writes no glif text and makes no second model, so at 2 million points they stay well under a second
// (measured 16 December 2026; see the decision).
// With --browser it drives a running `npm start` in Playwright's Chromium, as the gate for the point
// limit (section 5 of the page-side plan; the decision of 17 December 2026): the font goes in through
// the File menu's font input; a one-glyph edit and a save are made while the copy to browser storage
// still runs; then two saves with no edit, a one-glyph edit and a save; then the page is loaded again
// and the project reopened from browser storage. For each phase it prints the wall time, the longest
// main-thread task (longtask) and the renderer processes' peak resident memory, page and store worker
// together; the copy's longest task leaves out the edit made during it. Last comes one `gate` line
// with the rows the gate table holds, so runs can be put side by side.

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
  let peak = 0, peakAll = 0;
  const sampler = setInterval(() => { const kb = rss(renderers()); peak = Math.max(peak, kb); peakAll = Math.max(peakAll, kb); }, 200);
  const gate = {};
  try {
    const page = await b.newPage();
    // Every long task, with its start, so a window of the run (the copy, less the edit made in it) can be read.
    const ready = async () => {
      await page.waitForFunction(() => window.stemma?.session?.font && window.stemma?.files);
      await page.evaluate(() => {
        window.__tasks = [];
        new PerformanceObserver((l) => { for (const e of l.getEntries()) window.__tasks.push([e.startTime, e.duration]); }).observe({ type: 'longtask', buffered: true });
      });
    };
    const now = () => page.evaluate(() => performance.now());
    /** The longest task that started in [from, to), leaving out those that started in a skipped window. */
    const longest = (from, to = Infinity, skip = []) => page.evaluate(([a, z, out]) => Math.round(Math.max(0, ...window.__tasks
      .filter(([t]) => t >= a && t < z && !out.some(([s, e]) => t >= s && t < e)).map(([, d]) => d))), [from, to === Infinity ? 1e15 : to, skip]);
    const print = (what, fields) => console.log(JSON.stringify({ phase: what, ...fields, peakRendererMB: Math.round(peak / 1024) }));
    const settle = () => page.waitForTimeout(300); // a long task is reported after it ends
    /** One phase: its wall time, longest task and peak memory. */
    const phase = async (what, fn) => {
      peak = rss(renderers());
      const t0 = await now(), w0 = Date.now();
      const out = await fn();
      const ms = Date.now() - w0;
      await settle();
      const fields = { ms, longestTask: await longest(t0), ...(out ?? {}) };
      print(what, fields);
      return fields;
    };
    const projectOf = () => page.evaluate(() => window.stemma.session.font.project?.manifest?.id ?? null);
    const save = () => page.evaluate(async () => ({ filesChanged: (await window.stemma.files.save()).filesChanged }));
    const edit = () => page.evaluate(() => {
      const s = window.stemma.session, name = Object.keys(s.font.glyphs)[5], m = s.font.masters[0].id;
      s.tools.edit([{ op: 'setWidth', args: { width: s.font.glyphs[name].layers[m].width + 7 } }], { glyph: name });
    });

    await page.goto(url);
    await ready();
    const before = await projectOf();
    // The open, to the font shown: the project changes when loadFont has the page's own font.
    peak = rss(renderers());
    const tOpen = await now(), wOpen = Date.now();
    await page.setInputFiles('[data-act=font-input]', file);
    await page.waitForFunction((id) => (window.stemma.session.font.project?.manifest?.id ?? null) !== id, before, { timeout: 600000, polling: 100 });
    const shownMs = Date.now() - wOpen, tShown = await now(), wShown = Date.now();
    const id = await projectOf();
    // The copy to browser storage runs on in the store worker; edit one glyph and save while it does.
    const tEdit = await now();
    const wEdit = Date.now();
    await edit();
    const editMs = Date.now() - wEdit;
    await settle();
    const tEditEnd = await now();
    const editDuringCopy = await longest(tEdit, tEditEnd);
    const wSave = Date.now();
    const saved = await save(); // queued behind the copy, then answered
    const saveDuringCopyMs = Date.now() - wSave;
    await page.evaluate(() => window.stemma.files.store.list()); // answers once the copy is done
    const copyAfterShownMs = Date.now() - wShown;
    await settle();
    const tCopyEnd = await now();
    print('open', { ms: shownMs, longestTask: await longest(tOpen, tShown) });
    print('edit one glyph during the copy', { ms: editMs, longestTask: editDuringCopy });
    print('copy to storage, after shown', { ms: copyAfterShownMs, longestTask: await longest(tShown, tCopyEnd, [[tEdit, tEditEnd]]), saveDuringCopyMs, ...saved });
    Object.assign(gate, {
      openLongestTask: await longest(tOpen, tShown), shownMs, editDuringCopyLongestTask: editDuringCopy,
      copyLongestTask: await longest(tShown, tCopyEnd, [[tEdit, tEditEnd]]), copyAfterShownMs, saveDuringCopyMs,
    });
    gate.firstSaveMs = (await phase('first save, no edit', save)).ms;
    gate.secondSaveMs = (await phase('second save, no edit', save)).ms;
    gate.editLongestTask = (await phase('edit one glyph', edit)).longestTask;
    gate.saveAfterEditMs = (await phase('save after the edit', save)).ms;
    // Reopen from browser storage in a page loaded afresh: the store worker reads the project back.
    await page.reload();
    await ready();
    const reopen = await phase('reopen from storage', async () => {
      await page.evaluate((project) => window.stemma.files.files.open({ project, discard: true }), id);
      await page.waitForFunction((p) => window.stemma.session.font.project?.manifest?.id === p, id, { timeout: 600000, polling: 100 });
    });
    Object.assign(gate, { reopenShownMs: reopen.ms, reopenLongestTask: reopen.longestTask });
  } finally {
    clearInterval(sampler);
    await b.close();
    await server.close();
  }
  console.log(JSON.stringify({ phase: 'gate', ...gate, peakRendererMB: Math.round(peakAll / 1024) }));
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
