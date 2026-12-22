// Offline WebMCP parity (#796). Use the same Chromium switch and APIs as
// scripts/webmcp-smoke.cjs. Serve only local Stemma source modules.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright';

export async function browserLookups({ pin, files }, approval, inputs, marker) {
  const browser = await chromium.launch({ args: ['--enable-blink-features=WebMCP'] });
  const origin = 'http://localhost:5173';
  try {
    const context = await browser.newContext({ serviceWorkers: 'block' });
    await context.route('**/*', async route => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) return route.abort();
      if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: '<!doctype html>' });
      if (!/^\/src\/[a-z0-9./_-]+\.(js|json)$/i.test(url.pathname)) return route.abort();
      const body = await readFile(new URL('../..' + url.pathname, import.meta.url));
      return route.fulfill({ body, contentType: url.pathname.endsWith('.js') ? 'text/javascript' : 'application/json' });
    });
    const page = await context.newPage();
    const logs = [];
    page.on('console', message => logs.push(message.text()));
    page.on('pageerror', error => logs.push(error.message));
    await page.goto(origin);
    const result = await page.evaluate(async ({ pin, slots, approval, inputs }) => {
      const { createSession } = await import('/src/agent/session.js');
      const { createSampleFont } = await import('/src/data/sampleFont.js');
      const { collectionProvider } = await import('/src/agent/collectionApprovals.js');
      const { createMemoryFS } = await import('/src/store/fs.js');
      const { createProjectStore } = await import('/src/store/store.js');
      const { createWorkerPool } = await import('/src/workers/pool.js');
      const { createModelTools } = await import('/src/tools/modelTools.js');
      const { registerWebMcp } = await import('/src/doors/webmcp.js');
      const pool = createWorkerPool({ size: 1 });
      const session = createSession({ font: createSampleFont(), pool });
      const tools = createModelTools(session.registry);
      session.numerals.connect(createProjectStore(createMemoryFS()), collectionProvider(() => approval));
      const files = new Map(slots.map(([path, text]) => [path, new TextEncoder().encode(text)]));
      await session.numerals.install({ pin, files });
      const manager = document.modelContext;
      await registerWebMcp({ manager, session, tools });
      const tool = (await manager.getTools()).find(t => t.name === 'lookupReference');
      const state = () => JSON.stringify([session.font, [...session.state.selection], session.state.undoStack,
        session.state.redoStack, session.words.toJSON()]);
      const before = state(), replies = [];
      for (const input of inputs) {
        replies.push(JSON.parse(await manager.executeTool(tool, input)));
        if (state() !== before) throw new Error('Reference lookup changed the project.');
      }
      pool.terminate();
      return { read: tool.annotations.readOnlyHint, replies, script: session.scriptText() };
    }, { pin, slots: [...files].map(([path, bytes]) => [path, new TextDecoder('utf-8', { fatal: true }).decode(bytes)]),
      approval, inputs });
    assert.equal(result.read, true);
    if (marker) assert.ok(!JSON.stringify([result, logs]).includes(marker));
    return result.replies;
  } finally {
    await browser.close();
  }
}
