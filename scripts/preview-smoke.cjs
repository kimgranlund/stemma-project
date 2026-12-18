#!/usr/bin/env node
// Check a built static preview in Chromium, served from a sub-path the way
// GitHub Pages serves it. Needs Playwright with Chromium (not a dependency).
//   node scripts/build-preview.mjs --src . --out /tmp/site --scope main --label main
//   node scripts/preview-smoke.cjs /tmp/site
// Serves DIR at http://127.0.0.1:PORT/stemma-project/pr/1/, then checks: the
// page loads without errors, the chat shows the preview label and replay mode
// without asking a gateway, the first recorded turn plays (a tool call appears
// and the n gains a node), no request goes to /api/, and a save lands in this
// preview's own storage folder (OPFS previews/<scope>/), not the shared root.

const { chromium } = require('playwright');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const dir = path.resolve(process.argv[2] ?? '/tmp/site');
const prefix = '/stemma-project/pr/1/';
const types = { '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json', '.css': 'text/css', '.sse': 'text/event-stream' };

const server = http.createServer((req, res) => {
  const p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (!p.startsWith(prefix)) { res.writeHead(404).end(); return; }
  let file = path.join(dir, p.slice(prefix.length));
  if (!file.startsWith(dir)) { res.writeHead(404).end(); return; }
  if (fs.existsSync(file) && fs.statSync(file).isDirectory()) file = path.join(file, 'index.html');
  if (!fs.existsSync(file)) { res.writeHead(404).end(); return; }
  res.writeHead(200, { 'content-type': types[path.extname(file)] ?? 'application/octet-stream' }).end(fs.readFileSync(file));
});

(async () => {
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  const url = `http://127.0.0.1:${server.address().port}${prefix}`;
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1400, height: 860 } });
  const errors = [], api = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  page.on('request', (r) => { if (new URL(r.url()).pathname.includes('/api/')) api.push(r.url()); });
  const fail = (msg) => { console.error('FAIL', msg); process.exitCode = 1; };
  try {
    await page.goto(url);
    await page.waitForFunction(() => window.stemma?.chat);
    const mode = await page.textContent('[data-chat-mode]');
    if (!/replay/.test(mode)) fail(`chat mode: ${mode}`); else console.log(`ok chat mode "${mode}"`);
    const scope = await page.getAttribute('meta[name="stemma-storage-scope"]', 'content');

    // The recording is four requests; it plays in order whatever is typed.
    const before = await page.evaluate(() => JSON.stringify(stemma.session.font.glyphs.n));
    const requests = ["add a point in the middle of the n's shoulder", 'which half', 'add an ink trap where the shoulder joins the stem', 'which corner'];
    for (const [i, text] of requests.entries()) {
      await page.fill('#chat textarea', text);
      await page.press('#chat textarea', 'Enter');
      await page.waitForFunction((n) => !document.getElementById('chat').classList.contains('busy') && document.querySelectorAll('#chat .msg.user').length === n, i + 1, { timeout: 15000 });
      await page.waitForTimeout(200);
    }
    const tools = await page.$$eval('#chat .msg.tool', (els) => els.map((e) => e.textContent.split('\n')[0]));
    const chatErrors = await page.$$eval('#chat .msg.error', (els) => els.map((e) => e.textContent));
    const after = await page.evaluate(() => JSON.stringify(stemma.session.font.glyphs.n));
    if (chatErrors.length) fail(`chat errors: ${chatErrors.join(' | ')}`);
    if (!tools.some((t) => /^> (edit|apply)/.test(t))) fail(`no edit replayed: ${tools.join(' | ')}`); else console.log(`ok replayed ${tools.length} tool calls, edits: ${tools.filter((t) => /^> (edit|apply)/.test(t)).join(' | ')}`);
    if (after === before) fail('the n did not change'); else console.log('ok the replayed edits changed the n');

    // The trace (src/agent/chatPanel.js): an edit step draws its glyph before and after, and the summary folds the steps.
    const trace = await page.evaluate(() => {
      const edit = document.querySelector('#chat .trace-step.edit');
      const t = edit?.closest('.agent-trace');
      if (!t) return null;
      const steps = t.querySelector('.trace-steps'), summary = t.querySelector('.trace-summary');
      const drawn = edit.querySelectorAll('.glyph-thumb').length;
      summary.click();
      const folded = { height: steps.getBoundingClientRect().height, expanded: summary.getAttribute('aria-expanded') };
      summary.click();
      return { drawn, folded, reopened: steps.getBoundingClientRect().height };
    });
    if (!trace) fail('no trace with an edit step');
    else if (trace.drawn < 2) fail(`the edit step drew ${trace.drawn} glyphs, not a before and an after`);
    else if (trace.folded.height !== 0 || trace.folded.expanded !== 'false' || !(trace.reopened > 0)) fail(`the trace does not fold: ${JSON.stringify(trace)}`);
    else console.log(`ok the trace draws the edit (${trace.drawn} glyphs) and folds`);
    const fit = await page.evaluate(() => ({ doc: document.documentElement.scrollHeight, win: innerHeight }));
    if (fit.doc > fit.win) fail(`the page outgrew the window after the turns: ${fit.doc} > ${fit.win}`); else console.log('ok the page still fits the window');

    await page.evaluate(() => stemma.run('save')); // the CLI save goes through the page's own (scoped) store
    const saved = await page.waitForFunction(async (scope) => {
      const root = await navigator.storage.getDirectory();
      const names = async (d) => { const out = []; for await (const [n] of d.entries()) out.push(n); return out; };
      try {
        const own = await (await (await root.getDirectoryHandle('previews')).getDirectoryHandle(scope));
        const inside = await names(own);
        return inside.length ? { inside, top: await names(root) } : false;
      } catch { return false; }
    }, scope, { timeout: 30000, polling: 250 }).then((h) => h.jsonValue()).catch(() => null);
    if (!saved) fail(`nothing saved under previews/${scope}`);
    else if (saved.top.some((n) => n !== 'previews')) fail(`the save also wrote to the shared root: ${saved.top}`);
    else console.log(`ok saved under previews/${scope}/ (${saved.inside.join(', ')})`);

    if (api.length) fail(`requests to the gateway: ${api.join(', ')}`); else console.log('ok no request to /api/');
    if (errors.length) fail(`page errors: ${errors.join(' | ')}`); else console.log('ok no page errors');
  } finally {
    await browser.close();
    server.close();
  }
})();
