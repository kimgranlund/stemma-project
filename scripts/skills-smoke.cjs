#!/usr/bin/env node
// Skills smoke test in a real browser. Needs Playwright with Chromium (not a
// dependency of this repo). Start the server first, in replay mode so no key
// is used: npm start -- --replay gateway/replay
//   node scripts/skills-smoke.cjs [url] [screenshot.png]
// Checks: the page lists the built-in skills; /skills in the chat box runs the
// CLI; /ink-traps sends the skill's text with the request (read from the request
// body the page posts) and shows the skill step; an unknown /name is refused in
// the chat log; a skill proposal (writeskill) shows as a card and Save skill saves it. In replay the model's answer is a recording, so only the page's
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
  // A skill the agent writes: a proposal card with the description and tools in view, saved only by the click.
  const text = '---\nname: smoke-traps\ndescription: Put live ink traps on the sharp inside corners of the glyph in view.\ntags: [inkTrap]\ntools: [find, apply, check]\n---\n1. find the sharp inside corners.\n2. apply inkTrap.\n3. check.\n';
  const held = await page.evaluate((t) => stemma.run(`writeskill ${JSON.stringify({ action: 'create', text: t, why: 'Smoke test skill' })}`), text);
  if (!held.proposal) fail(`writeskill: ${JSON.stringify(held)}`);
  const card = page.locator(`[data-chat-log] .decision.full[data-decision="${held.proposal}"]`);
  await card.waitFor();
  const cardText = await card.textContent();
  if (!/New skill smoke-traps/.test(cardText) || !/Put live ink traps/.test(cardText) || !/Tools: find, apply, check/.test(cardText)) fail(`card: ${cardText}`);
  else ok('the skill proposal shows as a card with its description and tools');
  if ((await page.evaluate(() => stemma.run('skills smoke traps'))).skills.some((k) => k.name === 'smoke-traps')) fail('the skill is active before it was saved');
  if (shot) { await card.screenshot({ path: shot.replace(/\.png$/, '-card.png') }); ok('card screenshot'); }
  await card.getByRole('button', { name: 'Save skill' }).click();
  await page.waitForFunction((id) => !stemma.session.state.exports.has(id), held.proposal);
  const after = await page.evaluate(() => stemma.run('skills smoke traps'));
  const saved = after.skills.find((k) => k.name === 'smoke-traps');
  if (saved?.source !== 'project') fail(`after Save skill: ${JSON.stringify(after)}`);
  else ok('Save skill saved it as a project skill');
  await page.waitForFunction((id) => document.querySelector(`[data-decision="${id}"]`)?.textContent.includes('Saved skill smoke-traps'), held.proposal);
  ok('the card closes as "Saved skill"');
  if (shot) { await page.locator('#chat').screenshot({ path: shot }); ok(`screenshot ${shot}`); }
  if (errors.length) fail(`page errors: ${errors.join(' | ')}`);
  await browser.close();
  if (failed) process.exit(1);
  console.log('skills smoke passed');
})();
