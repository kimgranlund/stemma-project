#!/usr/bin/env node
// Skills smoke test in a real browser. Needs Playwright with Chromium (not a
// dependency of this repo). Start the server first, in replay mode so no key
// is used: npm start -- --replay gateway/replay
//   node scripts/skills-smoke.cjs [url] [screenshot.png]
// Checks: the page lists the built-in skills; /skills in the chat box runs the
// CLI; /ink-traps sends the skill's text with the request (read from the request
// body the page posts) and shows the skill step; an unknown /name is refused in
// the chat log. In replay the model's answer is a recording, so only the page's
// side is checked here; the agent's side is in test/skills.test.js and the evals.

const { chromium } = require('playwright');

(async () => {
  const url = process.argv[2] ?? 'http://localhost:5173/';
  const shot = process.argv[3];
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1400, height: 860 }, deviceScaleFactor: shot ? 2 : 1 });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  const bodies = [];
  page.on('request', (r) => { if (r.url().endsWith('/api/messages')) bodies.push(JSON.parse(r.postData())); });
  await page.goto(url);
  await page.waitForFunction(() => window.stemma);
  let failed = false;
  const fail = (msg) => { console.error('FAIL', msg); failed = true; };
  const ok = (msg) => console.log('ok', msg);

  const list = await page.evaluate(() => stemma.run('skills'));
  if (list.count < 4 || !list.skills.some((k) => k.name === 'ink-traps')) fail(`skills: ${JSON.stringify(list)}`);
  else ok(`${list.count} built-in skills: ${list.skills.map((k) => k.name).join(', ')}`);

  const input = page.locator('#chat textarea');
  const log = page.locator('[data-chat-log]');
  const send = async (text) => { await input.fill(text); await input.press('Enter'); };

  await send('/skills ink trap');
  await page.waitForFunction(() => document.querySelector('[data-chat-log]').textContent.includes('"name": "ink-traps"'));
  ok('/skills runs as a command in the chat box');

  await send('/teleport the n');
  await page.waitForFunction(() => document.querySelector('[data-chat-log]').textContent.includes('neither a command nor a skill'));
  ok('/teleport is refused with the list of skills');

  await send('/ink-traps on the n');
  await page.waitForFunction(() => [...document.querySelectorAll('[data-chat-log] .msg.step')].some((e) => e.textContent.startsWith('Skill ink-traps')));
  ok('the skill step shows in the chat log');
  await page.waitForFunction(() => !document.querySelector('#chat').classList.contains('busy'), null, { timeout: 30000 });
  const first = bodies[0]?.messages?.at(-1)?.content;
  if (!Array.isArray(first)) fail(`request body: ${JSON.stringify(bodies[0])?.slice(0, 300)}`);
  else {
    const texts = first.map((b) => b.text);
    if (!texts[0]?.startsWith('<skills set=')) fail('the first request does not open with the skill catalog');
    else ok('the first request opens with the skill catalog');
    if (!texts.some((t) => t.startsWith('<skill name="ink-traps" source="built-in">'))) fail('the skill text was not sent');
    else ok('the skill text went with the request');
    if (texts.at(-1) !== 'on the n') fail(`the designer's words: ${JSON.stringify(texts.at(-1))}`);
    else ok('the designer\'s words are the last block');
  }
  if (shot) { await page.locator('#chat').screenshot({ path: shot }); ok(`screenshot ${shot}`); }
  if (errors.length) fail(`page errors: ${errors.join(' | ')}`);
  await browser.close();
  if (failed) process.exit(1);
  console.log('skills smoke passed');
})();
