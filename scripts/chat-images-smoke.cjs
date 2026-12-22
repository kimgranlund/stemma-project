#!/usr/bin/env node
// Images in the chat, in the browser (docs/design/chat-images.md).
// Needs Playwright with Chromium (not a dependency of this repo). Start the
// server first, replaying so no key is needed: npm start -- --replay gateway/replay
//   node scripts/chat-images-smoke.cjs [url] [--shots DIR]
// In the light and the dark theme it pastes a large image into the message box
// and drops a second on the composer, then checks: each waits as a chip with a
// thumbnail and its size; the large one was shrunk to 1,568 px; × removes one;
// a send that fails puts the image back; Send posts one image block (base64, before the words) to the gateway; the log
// shows the thumbnail and the script names the image by hash; a save writes it
// to attachments/ in the project's OPFS folder; the report form lists it,
// carries its bytes only when "Include the chat's images" is ticked, and takes
// a pasted screenshot; and visible text keeps 4.5:1 contrast.

const { chromium } = require('playwright');
const fs = require('node:fs');
const path = require('node:path');
const { contrastReport } = require('./smoke-contrast.cjs');

const args = process.argv.slice(2);
const url = args.find((a) => !a.startsWith('--') && !args[args.indexOf(a) - 1]?.startsWith('--shots')) ?? 'http://localhost:5173/';
const shots = args.includes('--shots') ? args[args.indexOf('--shots') + 1] : null;
const fail = (msg) => { console.error('FAIL', msg); process.exitCode = 1; };
const ok = (msg) => console.log('ok', msg);

/** In the page: a PNG File of w×h with a black letter on white, drawn on a canvas. */
const makeImage = async ({ w, h, name, letter }) => {
  const c = new OffscreenCanvas(w, h);
  const g = c.getContext('2d');
  g.fillStyle = '#fff'; g.fillRect(0, 0, w, h);
  g.fillStyle = '#000'; g.font = `${Math.round(h * 0.7)}px serif`; g.fillText(letter, w * 0.3, h * 0.75);
  const blob = await c.convertToBlob({ type: 'image/png' });
  return new File([blob], name, { type: 'image/png' });
};

async function run(browser, scheme, schemaCheck) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, colorScheme: scheme, permissions: ['clipboard-read', 'clipboard-write'] });
  const page = await context.newPage();
  const errors = [];
  const INJECTED = /not reachable|Failed to fetch|ERR_FAILED|net::/;
  page.on('pageerror', (e) => { if (!INJECTED.test(e.message)) errors.push(e.message); });
  page.on('console', (m) => { if (m.type() === 'error' && !INJECTED.test(m.text())) errors.push(m.text()); });
  const shot = async (name) => { if (shots) await page.screenshot({ path: path.join(shots, `chat-images-${scheme}-${name}.png`), scale: 'device' }); };
  await page.goto(url);
  await page.waitForFunction(() => window.stemma?.chat);
  await page.click('#tab-chat');

  // Paste a 4000×3000 image into the message box, and drop an 800×600 one on the composer.
  await page.evaluate(async (src) => {
    const make = eval(src);
    const ta = document.querySelector('#chat textarea');
    const paste = new DataTransfer(); paste.items.add(await make({ w: 4000, h: 3000, name: 'g-sketch.png', letter: 'g' }));
    ta.dispatchEvent(new ClipboardEvent('paste', { clipboardData: paste, bubbles: true, cancelable: true }));
    // Chips appear as each image is ready; wait for the paste so the order is fixed.
    while (!document.querySelector('[data-chat-images] .image-chip')) await new Promise((r) => setTimeout(r, 20));
    const drop = new DataTransfer(); drop.items.add(await make({ w: 800, h: 600, name: 'terminal.png', letter: 'r' }));
    const form = document.querySelector('#chat form');
    form.dispatchEvent(new DragEvent('dragover', { dataTransfer: drop, bubbles: true, cancelable: true }));
    form.dispatchEvent(new DragEvent('drop', { dataTransfer: drop, bubbles: true, cancelable: true }));
  }, `(${makeImage})`);
  await page.waitForFunction(() => document.querySelectorAll('[data-chat-images] .image-chip').length === 2, null, { timeout: 10000 }).catch(() => {});
  const labels = await page.$$eval('[data-chat-images] .image-chip .context-label', (els) => els.map((e) => e.textContent));
  if (labels.join('|') !== 'g-sketch.png · 1568×1176|terminal.png · 800×600') fail(`${scheme}: chips ${JSON.stringify(labels)}`); else ok(`${scheme}: a paste and a drop wait as chips; the 4000×3000 one shrank to 1568×1176`);
  const thumbs = await page.$$eval('[data-chat-images] .image-thumb', (els) => els.filter((e) => e.complete && e.naturalWidth > 0).length);
  if (thumbs !== 2) fail(`${scheme}: ${thumbs} thumbnails drawn`); else ok(`${scheme}: each chip has its thumbnail`);
  await shot('chips');
  for (const r of await page.evaluate(contrastReport)) if (r.ratio < 4.5) fail(`${scheme}: text under 4.5:1: ${r.sel} "${r.text}" ${r.ratio}:1`);

  // The companion action drafts a request only. Keep typed words and leave commands alone.
  const draft = page.locator('#chat textarea');
  const companion = page.getByRole('button', { name: 'Draw companion', exact: true });
  const pane = page.locator('[data-resize="right"]');
  await pane.press('Home');
  if (await companion.evaluate(el => el.getBoundingClientRect().right > el.closest('form').getBoundingClientRect().right)) {
    fail(`${scheme}: companion shortcut overflows the narrow composer`);
  }
  await shot('companion-narrow');
  const detail = 'Keep the round terminals.';
  await draft.fill(detail);
  await companion.press('Enter');
  const request = await draft.inputValue();
  if (!request.startsWith('/draw-companion Propose ') || !request.endsWith(detail) || await companion.isVisible() ||
      !await draft.evaluate(el => el === document.activeElement) || await page.evaluate(() => stemma.chat.script() || stemma.chat.busy)) {
    fail(`${scheme}: companion keyboard draft ${request}`);
  } else ok(`${scheme}: Draw companion leaves a single editable request, without sending`);
  await shot('companion');
  if (await draft.evaluate(el => el.scrollTop !== 0)) fail(`${scheme}: companion command scrolled out of view`);
  for (const line of ['> status', '/help', '/$q1']) {
    await draft.fill(line);
    if (await companion.isVisible()) fail(`${scheme}: offered to replace ${line}`);
  }
  await draft.fill('');
  await companion.waitFor();
  await page.evaluate(() => stemma.session.beginTurn());
  await companion.waitFor({ state: 'hidden' });
  await page.evaluate(() => stemma.session.endTurn());
  await companion.waitFor();
  await page.evaluate(() => stemma.session.setProjectSkills([{
    path: 'draw-companion.md',
    text: '---\nname: draw-companion\ndescription: Read the context.\ntags: [anatomy:stem]\ntools: [context]\n---\n1. Read context.',
  }]));
  await companion.waitFor({ state: 'hidden' });
  await page.evaluate(() => stemma.session.setProjectSkills([]));
  await companion.click();
  if (!(await draft.inputValue()).startsWith('/draw-companion Propose ')) fail(`${scheme}: missing companion proposal`);
  await draft.fill('');
  await pane.press('Shift+ArrowLeft');
  await pane.press('Shift+ArrowLeft');

  // × removes the dropped one.
  await page.click('[data-chat-images] .image-chip:nth-child(2) .context-remove');
  const left = await page.$$eval('[data-chat-images] .image-chip', (els) => els.length);
  if (left !== 1) fail(`${scheme}: ${left} chips after remove`); else ok(`${scheme}: × leaves an image out`);

  // A send that fails (the gateway unreachable) keeps nothing, and the image waits again.
  await page.route('**/api/messages', (r) => r.abort());
  await page.fill('#chat textarea', 'draw a g like this one');
  await page.press('#chat textarea', 'Enter');
  await page.waitForFunction(() => !stemma.chat.busy);
  await page.unroute('**/api/messages');
  const back = await page.$$eval('[data-chat-images] .image-chip', (els) => els.length);
  if (back !== 1 || (await page.evaluate(() => stemma.chat.script()))) fail(`${scheme}: after a failed send ${back} chips`); else ok(`${scheme}: a failed send puts the image back and leaves the script empty`);

  // Send: one image block, base64, then its name, the note on the view and the words, to the gateway.
  const posted = page.waitForRequest((r) => r.url().endsWith('/api/messages') && r.method() === 'POST');
  await page.fill('#chat textarea', 'draw a g like this one');
  await page.press('#chat textarea', 'Enter');
  const body = JSON.parse((await posted).postData());
  const content = body.messages.at(-1).content.filter((b) => !(b.type === 'text' && b.text.startsWith('<skills')));
  const img = content[0];
  if (content.map((b) => b.type).join() !== 'image,text,text,text' || !content[2].text.startsWith('[View when') || content[3].text !== 'draw a g like this one' || !content[1].text.includes(`sha256:${await page.evaluate(async (b64) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))))].map((x) => x.toString(16).padStart(2, '0')).join(''), img.source.data)}`) || img.source.type !== 'base64' || !/^image\/(png|jpeg)$/.test(img.source.media_type) || /\s/.test(img.source.data)) fail(`${scheme}: sent ${JSON.stringify(content.map((b) => b.type))}`);
  else ok(`${scheme}: Send posts the image as a base64 ${img.source.media_type} block, named by its hash, ahead of the words (${Math.round(img.source.data.length * 3 / 4 / 1024)} KB)`);
  await page.waitForFunction(() => !stemma.chat.busy);
  const chipsAfter = await page.$$eval('[data-chat-images] .image-chip', (els) => els.length);
  if (await companion.isVisible()) fail(`${scheme}: companion action without an image`);
  if (chipsAfter) fail(`${scheme}: ${chipsAfter} chips stayed after sending`);
  const logThumb = await page.$$eval('#chat .msg.images .image-thumb', (els) => els.length);
  // Two: the failed send's message stays in the log as it was typed, then the one that went.
  if (logThumb !== 2) fail(`${scheme}: ${logThumb} thumbnails in the log`); else ok(`${scheme}: the log shows the image under each message`);
  const script = await page.evaluate(() => stemma.chat.script());
  const ref = script.match(/^# image (sha256:[0-9a-f]{64}) attachments\/[0-9a-f]{64}\.(png|jpg) 1568x1176$/m);
  if (!ref) fail(`${scheme}: script ${script.slice(0, 200)}`); else ok(`${scheme}: the script names the image ${ref[1].slice(0, 19)}…`);
  await shot('sent');

  // Save: the image lands in attachments/ in the project folder in OPFS.
  await page.evaluate(() => stemma.run('save'));
  const stored = await page.evaluate(async (hash) => {
    const walk = async (dir, at = '') => {
      const out = [];
      for await (const [name, h] of dir.entries()) out.push(...(h.kind === 'directory' ? await walk(h, `${at}${name}/`) : [`${at}${name}`]));
      return out;
    };
    return (await walk(await navigator.storage.getDirectory())).filter((p) => p.includes(`attachments/${hash}`));
  }, ref?.[1].slice(7));
  if (stored.length !== 1) fail(`${scheme}: ${stored.length} attachment files in OPFS`); else ok(`${scheme}: Save wrote ${stored[0].split('/').slice(-2).join('/')} to the project in OPFS`);

  // The report form: the image is listed; its bytes go in only when ticked; a pasted screenshot joins.
  await page.evaluate(() => stemma.problems.openForm());
  await page.waitForTimeout(150);
  const preview = () => page.$eval('#report-dialog [data-preview]', (e) => e.textContent);
  const copied = async () => { await page.click('#report-dialog [data-act="copy-json"]'); return JSON.parse(await page.evaluate(() => navigator.clipboard.readText())); };
  let r = await copied();
  if (r.chat?.turns?.at(-1)?.images?.[0]?.ref !== ref?.[1] || r.images) fail(`${scheme}: report turn images ${JSON.stringify(r.chat?.turns?.at(-1)?.images)}, bytes ${Boolean(r.images)}`);
  else ok(`${scheme}: the report lists the image by hash, without its bytes`);
  await page.check('#report-dialog [name="inc-images"]');
  await page.evaluate(async (src) => {
    const make = eval(src);
    const dt = new DataTransfer(); dt.items.add(await make({ w: 1280, h: 800, name: 'bug.png', letter: '?' }));
    document.querySelector('#report-dialog textarea[name="expected"]').dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
  }, `(${makeImage})`);
  await page.waitForFunction(() => document.querySelectorAll('[data-report-shots] .image-chip').length === 1, null, { timeout: 10000 }).catch(() => {});
  await page.waitForTimeout(150);
  r = await copied();
  const sources = (r.images ?? []).map((i) => `${i.source}:${i.width}x${i.height}`).join();
  if (sources !== 'chat:1568x1176,report:1280x800' || schemaCheck(r).length) fail(`${scheme}: report images ${sources}, schema ${JSON.stringify(schemaCheck(r))}`);
  else ok(`${scheme}: ticked, the JSON carries the chat's image and the pasted screenshot, and passes the schema`);
  const pv = await preview();
  if (!/bytes of base64, in the copied JSON/.test(pv) || pv.includes(r.images[0].data.slice(0, 200))) fail(`${scheme}: the preview shows base64`); else ok(`${scheme}: the preview shows sizes, not base64`);
  await page.click('#report-dialog [data-view="issue"]');
  await page.waitForTimeout(120);
  const issue = await preview();
  if (!/2 images in the report JSON/.test(issue) || issue.includes(r.images[0].data.slice(0, 40))) fail(`${scheme}: issue text ${issue.slice(0, 300)}`); else ok(`${scheme}: the issue text says the images are in the JSON and holds no bytes`);
  await shot('report');
  for (const c of await page.evaluate(contrastReport)) if (c.ratio < 4.5) fail(`${scheme}: form text under 4.5:1: ${c.sel} "${c.text}" ${c.ratio}:1`);
  await page.keyboard.press('Escape');

  // Trace: the log's button places the image behind the glyph in view, in this master, as one undo step.
  await page.click('#chat .msg.images .image-sent:last-child .image-trace');
  await page.waitForFunction(() => document.querySelector('#background image.bg-image'), null, { timeout: 5000 }).catch(() => {});
  const placed = await page.evaluate(() => ({ bg: stemma.session.layer.backgroundImage, href: document.querySelector('#background image')?.getAttribute('href') ?? '', box: document.querySelector('#background image')?.getBBox().height ?? 0, label: stemma.session.state.undoStack.at(-1)?.label }));
  if (placed.bg?.image !== ref?.[1] || !placed.href.startsWith('blob:') || !placed.box || !/^Trace over/.test(placed.label ?? '')) fail(`${scheme}: trace ${JSON.stringify(placed)}`);
  else ok(`${scheme}: Trace places the image behind the n (y ${placed.bg.y}, height ${placed.bg.height}) as the undo step "${placed.label}"`);
  await page.evaluate(() => stemma.run('edit setImage opacity=0.3'));
  await page.waitForFunction(() => document.querySelector('#background image')?.getAttribute('opacity') === '0.3', null, { timeout: 3000 }).catch(() => {});
  const op = await page.$eval('#background image', (e) => e.getAttribute('opacity'));
  if (op !== '0.3') fail(`${scheme}: opacity ${op}`); else ok(`${scheme}: setImage fades it`);
  await shot('trace');

  // Saved and opened on a fresh page, the image is read back from attachments/ and drawn again.
  await page.evaluate(() => stemma.run('save'));
  const pid = await page.evaluate(() => stemma.session.font.project.manifest.id);
  await page.reload();
  await page.waitForFunction(() => window.stemma?.chat);
  if (await page.$('#background image')) fail(`${scheme}: an image before the project is open`);
  await page.evaluate((id) => stemma.run(`open ${id} --discard`), pid);
  await page.waitForFunction(() => document.querySelector('#background image.bg-image'), null, { timeout: 5000 }).catch(() => {});
  const again = await page.evaluate(() => ({ href: document.querySelector('#background image')?.getAttribute('href') ?? '', box: document.querySelector('#background image')?.getBBox().height ?? 0, op: document.querySelector('#background image')?.getAttribute('opacity') }));
  if (!again.href.startsWith('blob:') || !again.box || again.op !== '0.3') fail(`${scheme}: reopened ${JSON.stringify(again)}`); else ok(`${scheme}: reopened, the project's own copy of the image is drawn behind the n`);
  await shot('reopened');

  if (errors.length) fail(`${scheme}: page errors: ${errors.join(' | ')}`); else ok(`${scheme}: no page errors`);
  await context.close();
}

(async () => {
  const { validate } = await import('../src/core/schema.js');
  const { reportSchema } = await import('../src/diag/reportSchema.js');
  const schemaCheck = (r) => validate(reportSchema, r, 'report');
  if (shots) fs.mkdirSync(shots, { recursive: true });
  const browser = await chromium.launch();
  try { for (const scheme of ['light', 'dark']) await run(browser, scheme, schemaCheck); } finally { await browser.close(); }
})();
