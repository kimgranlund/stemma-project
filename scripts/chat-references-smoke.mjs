// Chat to canvas against the normal editor entry point. Network model traffic is intercepted.
import assert from 'node:assert/strict';
import { chromium, webkit } from 'playwright';
import { createAppServer } from './serve.mjs';

const app = createAppServer({port:0, replay:'gateway/replay'});
await app.listen();
try {
  for (const [engine,width,colorScheme] of [[chromium,1280,'dark'],[webkit,1280,'light'],[chromium,320,'light'],[webkit,390,'dark']]) {
    const browser = await engine.launch();
    try {
      const page = await browser.newPage({viewport:{width,height:760},colorScheme});
      const errors = [], posts = [];
      page.on('pageerror',e=>errors.push(e.message));
      await page.route('**/api/messages',route=>{posts.push(route.request().postData()); return route.abort();});
      page.setDefaultTimeout(5000);
      await page.goto('http://127.0.0.1:'+app.port+'/');
      await page.waitForFunction(()=>window.stemma?.chat);
      const font = ()=>page.evaluate(()=>JSON.stringify(stemma.session.font));
      const before = await font();
      const input = page.locator('#chat textarea');
      const board = page.locator('.ref-compare-board');
      const latest = page.locator('.ref-compare-chat').last();
      async function chat() {
        if (!(await input.isVisible())) await page.click('#agent-toggle');
      }
      async function ask(text) {
        await chat();
        await input.fill(text);
        await input.press('Enter');
      }
      await chat();
      await input.fill('Keep my draft.');
      await page.click('[data-references]');
      await board.waitFor();
      assert.equal(await input.inputValue(),'Keep my draft.');
      const paths = ()=>board.locator('path').evaluateAll(rows=>rows.map(r=>r.getAttribute('d')));
      const full = await paths();
      assert.equal(new Set(full).size,3);
      assert.deepEqual(await latest.locator('path').evaluateAll(rows=>rows.map(r=>r.getAttribute('d'))),full);
      await page.click('[data-mode="detail"]');
      assert.equal(await page.locator('.ref-compare-mark:visible').count(),3);
      await page.click('.ref-compare-column[data-pick="0"]');
      await page.keyboard.press('ArrowRight');
      await page.click('[data-mode="solo"]');
      assert.deepEqual(await paths(),[full[1]]);
      await page.keyboard.press('Escape');
      await board.waitFor({state:'hidden'});
      await chat();
      await latest.locator('[data-draft]').click();
      assert.match(await input.inputValue(),/^Keep my draft\.\nPropose an original 2 .*hairline/);
      await latest.locator('[data-more]').click();
      await board.getByText('Elsie Black').waitFor();
      await ask('Find a 3 with an inline');
      await board.getByText('Bungee Inline').waitFor();
      await ask('Find a 5 with a line fill');
      await board.getByText('Monoton').waitFor();
      await ask('Find a 4 with a ball terminal');
      await latest.filter({hasText:'No confirmed matches'}).waitFor();
      assert.equal(await board.isVisible(),false);
      await ask('Show me three different ways to draw a 2 with an inward-curling ball terminal.');
      await board.waitFor();
      assert.deepEqual(await paths(),full);
      await page.click('[data-return]');
      assert.equal(await font(),before);
      assert.equal(posts.length,0);
      await ask('What is this glyph?');
      await page.waitForEvent('requestfailed',{predicate:r=>r.url().endsWith('/api/messages'),timeout:1200}).catch(()=>{ /* The route may already have aborted the request. */ });
      assert.equal(posts.length,1);
      assert.ok(!posts[0].includes('Ribeye') && !posts[0].includes('curling inward'));
      assert.deepEqual(errors,[]);
      console.log(engine.name(),width,colorScheme,'passed');
    } finally {await browser.close();}
  }
} finally {app.server.close();}
