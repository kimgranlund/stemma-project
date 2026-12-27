// Chat to canvas against the normal editor entry point. Network model traffic is intercepted.
import assert from 'node:assert/strict';
import { chromium, webkit } from 'playwright';
import { createAppServer } from './serve.mjs';

const app = createAppServer({port:0, replay:'gateway/replay'});
await app.listen();
try {
  for (const [engine,width,colorScheme] of [[chromium,1280,'dark'],[webkit,1280,'light'],[chromium,320,'light'],[webkit,390,'dark']]) {
    if (process.argv.includes('--chromium') && engine !== chromium) continue;
    const options = {viewport:{width,height:760},colorScheme};
    // WebKit needs disk storage for a real project save, as in webkit-save-smoke.cjs.
    const disk = engine === webkit && width === 1280;
    const browser = disk ? await engine.launchPersistentContext('', options) : await engine.launch();
    try {
      const page = await browser.newPage(disk ? undefined : options);
      const errors = [], posts = [];
      page.on('pageerror',e=>errors.push(e.message));
      let release;
      const held = new Promise(resolve=>{release=resolve;});
      await page.route('**/api/messages',async route=>{posts.push(route.request().postData()); await held; await route.abort();});
      page.setDefaultTimeout(5000);
      await page.goto('http://127.0.0.1:'+app.port+'/');
      await page.waitForFunction(()=>window.stemma?.chat);
      const font = ()=>page.evaluate(()=>JSON.stringify(stemma.session.font));
      const before = await font();
      const input = page.locator('#chat textarea');
      const board = page.locator('.ref-compare-board');
      const latest = page.locator('.ref-compare-chat').last();
      async function chat() {
        if (!(await input.isVisible())) await page.locator('#agent-toggle:visible, #tab-chat:visible').first().click();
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
      assert.equal(await latest.locator('a[href$="OFL.txt"]').count(),3);
      const compare = board.locator('ui-segmented [data-mode="all"]');
      await compare.focus();
      await page.keyboard.press('ArrowRight');
      assert.equal(await page.evaluate(()=>document.activeElement.dataset.mode),'detail');
      await page.keyboard.press('Enter');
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
      let expectedNote, saved;
      if (width===1280) {
        await page.keyboard.press('p');
        const stage = await page.locator('#stage').boundingBox();
        for (const [x,y] of [[100,140],[190,140],[190,220]]) await page.mouse.click(stage.x+x,stage.y+y);
        const drawing = ()=>page.evaluate(()=>stemma.halves.main.pen.drawing);
        assert.ok(await drawing());
        await ask('Find a 2 with a ball terminal curling inward');
        await board.waitFor();
        // The click gives the board pointer focus. Alt-Enter must not commit the draft underneath.
        await board.locator('.ref-compare-column').first().click();
        await page.keyboard.press('Alt+Enter');
        assert.ok(await drawing());
        assert.ok(await board.isVisible());
        assert.equal(await font(),before);
        await board.locator('button[data-mode="detail"]').click();
        await page.keyboard.press('Escape');
        await board.waitFor({state:'hidden'});
        assert.ok(await drawing());
        await latest.locator('[data-compare]').click();
        await page.evaluate(()=>document.activeElement.blur());
        for (const key of ['Enter','Meta+a','Meta+z','Control+z']) await page.keyboard.press(key);
        assert.ok(await drawing());
        assert.equal(await font(),before);
        await page.keyboard.press('Escape');
        await page.keyboard.press('Escape');
        assert.ok(!await drawing());
        await latest.locator('[data-compare]').click();
        await page.click('#split-toggle');
        await page.click('#split-half',{position:{x:30,y:300}});
        await page.click('#scenes [data-scene="masters"]');
        await page.locator('#stage-split').waitFor();
        await latest.locator('[data-compare]').click();
        await page.locator('#stage-split').click({position:{x:70,y:90}});
        assert.equal(await board.isVisible(),false);
        await page.click('#split-toggle');
        await latest.locator('[data-compare]').click();
        await page.evaluate(()=>stemma.run('edit setWidth width=700 -- Wider by hand'));
        assert.ok(await board.isVisible());
        assert.deepEqual(await paths(),full);
        assert.ok(await latest.locator('[data-more]').isDisabled());
        // Save must reach Stemma from the default board focus and from the page.
        for (const modifier of ['Meta','Control']) {
          if (modifier === 'Control') {
            await page.evaluate(()=>stemma.run('edit setWidth width=710 -- Another edit'));
            await page.evaluate(()=>document.activeElement.blur());
          } else await board.locator('[data-return]').focus();
          assert.ok(await page.evaluate(()=>stemma.files.files.dirty()));
          const edited = await font();
          await page.keyboard.press('ControlOrMeta+z');
          assert.equal(await font(),edited,'Undo cannot edit the hidden canvas');
          const prevented = await page.evaluate(mod => !document.activeElement.dispatchEvent(
            new KeyboardEvent('keydown',{key:'s',code:'KeyS',metaKey:mod==='Meta',ctrlKey:mod==='Control',bubbles:true,cancelable:true})
          ),modifier);
          assert.ok(prevented,modifier+'+S must suppress browser Save Page');
          await page.waitForFunction(()=>!stemma.files.files.dirty());
          for (const [key,id] of [['k','cmdk'],['/','shortcuts-sheet']]) {
            await page.keyboard.press(modifier+'+'+key);
            await page.locator('#'+id+'[open]').waitFor();
            await page.keyboard.press('Escape');
            await page.waitForFunction(id=>!document.getElementById(id).open && !document.activeElement.closest('dialog'),id);
            assert.ok(await board.isVisible());
          }
        }
        await page.click('[data-return]');
        await page.click('#tool-palette [data-tool="select"]');
        await latest.locator('[data-compare]').click();
        saved = await page.evaluate(()=> {
          const {glyph,master}=stemma.session.state;
          return {id:stemma.files.files.projectId,glyph,master};
        });
        assert.ok(saved.id);
        // Observe a real browser copy event without writing to the system clipboard.
        const caption = await board.locator('[data-caption]').evaluate(node=>{
          const selection = window.getSelection();
          selection.selectAllChildren(node);
          document.addEventListener('copy',e=>{
            e.preventDefault();
            node.dataset.copied = String(selection);
          },{once:true});
          return node.textContent;
        });
        assert.ok(caption);
        await page.keyboard.press('ControlOrMeta+c');
        assert.equal(await board.locator('[data-caption]').getAttribute('data-copied'),caption,'Copy selected page text');
        await page.evaluate(()=>window.getSelection().removeAllRanges());
        const scale = ()=>page.evaluate(()=>stemma.view.toScreen(100,100));
        const originalScale = await scale();
        // Browser zoom remains available, but the covered drawing must not zoom.
        for (const [key,code] of [['=','Equal'],['-','Minus'],['0','Digit0']]) {
          const allowed=await page.evaluate(({key,code})=>{
            const mac=/Mac/.test(navigator.platform);
            return document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{
              key,code,metaKey:mac,ctrlKey:!mac,bubbles:true,cancelable:true,
            }));
          },{key,code});
          assert.ok(allowed,'browser zoom '+key);
          assert.deepEqual(await scale(),originalScale);
        }
        const snapshot = ()=>page.evaluate(()=>{
          const {glyph,master,selection}=stemma.session.state;
          return {glyph,master,selection:[...selection],origin:stemma.view.toScreen(0,0),note:stemma.session.selectionContext()?.note};
        });
        await page.evaluate(()=>{
          const s=stemma.session;
          const layer=s.font.glyphs[s.state.glyph].layers[s.state.master];
          s.canvas.setSelection(layer.paths.flatMap(path=>path.points.map(p=>p.id)));
        });
        const original=await snapshot(), unchanged=await font();
        assert.ok(original.selection.length>1 && original.note);
        expectedNote=original.note;
        const targets = [
          board.locator('.ref-compare-column').first(), compare,
          latest.locator('[data-compare]'), latest.locator('.ref-compare-strip button').first(),
        ];
        for (const target of targets) {
          for (const key of ['Tab','Shift+Tab']) {
            await target.click();
            const start=await page.evaluateHandle(()=>document.activeElement);
            await page.keyboard.press(key);
            assert.deepEqual(await snapshot(),original,key+' changed hidden selection');
            assert.ok(await page.evaluate(el=>document.activeElement!==el,start),key+' must move focus');
            await start.dispose();
            assert.equal(await font(),unchanged);
            assert.ok(await board.isVisible());
          }
        }
      }
      await ask('What is this glyph?');
      await page.waitForSelector('#chat.busy',{state:'attached'});
      for (const [request,family] of [['Find a 3 with an inline','Bungee Inline'],['/references 5','References / 5']]) {
        await page.evaluate(text=>stemma.chat.deliver(text,{typed:true}),request);
        await board.getByText(family).first().waitFor();
      }
      release();
      await page.waitForEvent('requestfailed',{predicate:r=>r.url().endsWith('/api/messages'),timeout:1200}).catch(()=>{ /* The route may already have aborted the request. */ });
      assert.equal(posts.length,1);
      assert.ok(!posts[0].includes('Ribeye') && !posts[0].includes('curling inward'));
      if (saved) {
        assert.ok(posts[0].includes(JSON.stringify(expectedNote).slice(1,-1)),'next request carries the original selection');
        // A fresh page must read back the edit from this disposable profile.
        await page.reload();
        await page.waitForFunction(()=>window.stemma?.chat);
        const reopenedWidth = await page.evaluate(async ({id,glyph,master})=>{
          await stemma.run('open '+id+' --discard');
          return stemma.session.font.glyphs[glyph].layers[master].width;
        },saved);
        assert.equal(reopenedWidth,710);
      }
      assert.deepEqual(errors,[]);
      console.log(engine.name(),width,colorScheme,'passed');
    } finally {await browser.close();}
  }
} finally {app.server.close();}
