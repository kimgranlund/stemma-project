#!/usr/bin/env node
// Questions and canvas threads smoke test (docs/design/screen-layout.md). Needs
// Playwright with Chromium (not a dependency of this repo). Start the server first: npm start
//   node scripts/questions-smoke.cjs [url] [--shots DIR]
// Checks, in the light and the dark theme: a question with choices arrives as a
// card in the chat; a question with two variants also pins a thread on the
// canvas beside its point, with a numbered mark at that point; clicking a variant
// shows it as the ghost and picks it in both copies; "Tag in chat" starts a
// /$q message with the words typed in the card; "Use B" accepts that variant,
// rejects the other, and sends the answer into the chat as the person's message;
// the pin and the marks go away; a plain question's choices are buttons and one
// click answers; words alone (Enter in the comment) answer in the person's own
// words; the composer's draft is left alone; every visible piece of text has
// 4.5:1 contrast; no page errors.

const { chromium } = require('playwright');
const path = require('node:path');

const args = process.argv.slice(2);
const url = args.find((a) => !a.startsWith('--') && !args[args.indexOf(a) - 1]?.startsWith('--shots')) ?? 'http://localhost:5173/';
const shots = args.includes('--shots') ? args[args.indexOf('--shots') + 1] : null;
const fail = (msg) => { console.error('FAIL', msg); process.exitCode = 1; };
const ok = (msg) => console.log('ok', msg);
const check = (cond, msg) => (cond ? ok(msg) : fail(msg));
const { contrastReport } = require('./smoke-contrast.cjs');

async function run(browser, scheme) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, colorScheme: scheme });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && !/Failed to load resource|\/api\//.test(m.text()) && errors.push(m.text()));
  await page.goto(url);
  await page.evaluate(() => localStorage.removeItem('stemma.scenes.v1'));
  await page.reload();
  await page.waitForFunction(() => window.stemma?.chat);
  const shot = async (name) => { if (shots) await page.screenshot({ path: path.join(shots, `${scheme}-${name}.png`) }); };
  const run = (line) => page.evaluate((l) => stemma.run(l), line);

  // A plain question with choices and a field.
  await run('ask {"question":"Which serif for the n?","choices":["Bracketed","Slab","None"],"fields":{"Height":"40"}}');
  await page.waitForSelector('#chat [data-question="$q1"] .choice');
  check(await page.locator('#chat [data-question="$q1"] .choice').count() === 3, `${scheme}: a question card with three choices`);
  check(await page.locator('#thread-pin').isHidden(), `${scheme}: no canvas thread without variants`);

  // Two variants: a thread on the canvas.
  await run("apply inkTrap 'n / all >> corner[concave][turnAngle>=80]' --depth 0.3stem --propose");
  await run("apply inkTrap 'n / all >> corner[concave][turnAngle>=80]' --depth 0.9stem --propose");
  await run('ask {"question":"Which trap depth?","variants":["$p1","$p2"],"at":["n/Light/n19"]}');
  await page.waitForSelector('#thread-pin:not([hidden]) .variant');
  await page.waitForSelector('#stage .note-mark').catch(() => {});
  check(await page.locator('#thread-pin .variant').count() === 2, `${scheme}: the canvas thread shows two variants`);
  check(await page.locator('#chat [data-question="$q2"] .variant').count() === 2, `${scheme}: the chat card shows them too`);
  check(await page.locator('#stage .note-mark').count() === 1, `${scheme}: a numbered mark at the point`);
  const [pin, mark] = await Promise.all([page.locator('#thread-pin').boundingBox(), page.locator('#stage .note-mark').boundingBox()]);
  check(Math.abs(pin.y - mark.y) < 120 && Math.abs(pin.x - mark.x) < 480, `${scheme}: the thread sits beside its mark (pin ${Math.round(pin.x)},${Math.round(pin.y)}, mark ${Math.round(mark.x)},${Math.round(mark.y)})`);
  const ghost = () => page.evaluate(() => document.querySelector('#stage .ghost')?.getAttribute('d') ?? '');
  const a = await ghost();
  await shot('thread-a');
  await page.click('#thread-pin [data-variant="1"]');
  await page.waitForTimeout(80);
  const b = await ghost();
  check(a && b && a !== b, `${scheme}: clicking B shows B as the ghost`);
  check(await page.locator('#chat [data-question="$q2"] [data-variant="1"][aria-checked="true"]').count() === 1, `${scheme}: the chat card picks B too`);
  check((await page.textContent('#thread-pin [data-act="answer"]')).trim() === 'Use B', `${scheme}: the button reads Use B`);
  await page.fill('#thread-pin [data-comment]', 'deeper reads better');
  await page.click('#thread-pin [data-act="tag"]');
  check(await page.inputValue('#chat form.composer textarea') === '/$q2 deeper reads better', `${scheme}: Tag in chat starts a /$q2 message with the words typed in the card`);
  await page.fill('#chat form.composer textarea', '');
  await shot('thread-b');
  const low = [];
  for (const r of await page.evaluate(contrastReport)) if (r.ratio < 4.5) low.push(`${r.sel} "${r.text}" ${r.ratio}:1`);
  check(!low.length, `${scheme}: text contrast 4.5:1 or more${low.length ? ` (low: ${low.slice(0, 4).join('; ')})` : ''}`);

  await page.click('#thread-pin [data-act="answer"]');
  await page.waitForTimeout(150);
  const s = await page.evaluate(() => ({
    proposals: stemma.session.state.proposals.size,
    depth: stemma.session.font.glyphs.n.layers[stemma.session.state.master].treatments?.find((t) => t.type === 'inkTrap')?.params.depth,
    status: stemma.session.state.questions.get('$q2').status,
    said: [...document.querySelectorAll('#chat [data-chat-log] .user')].map((e) => e.textContent).pop() ?? '',
  }));
  check(s.proposals === 0 && s.depth === '0.9stem' && s.status === 'answered', `${scheme}: Use B accepts B and rejects A (${JSON.stringify(s)})`);
  check(/^Answer to \$q2 .*I accepted \$p2\. deeper reads better$/.test(s.said), `${scheme}: the answer goes into the chat as the person's message ("${s.said}")`);
  check(await page.locator('#thread-pin').isHidden(), `${scheme}: the thread closes once answered`);
  check(await page.locator('#stage .note-mark').count() === 0, `${scheme}: the marks go with it`);
  await shot('answered');

  // A question with a field keeps its radios and Answer, so the field can change first.
  const said = () => page.evaluate(() => [...document.querySelectorAll('#chat [data-chat-log] .user')].map((e) => e.textContent).pop() ?? '');
  const idle = () => page.waitForFunction(() => !stemma.chat.busy);
  await idle();
  await page.check('#chat [data-question="$q1"] input[type=radio][value="1"]');
  await page.fill('#chat [data-question="$q1"] input[data-field="Height"]', '40 "or" so, it\'s fine');
  await page.click('#chat [data-question="$q1"] [data-act="answer"]');
  await page.waitForTimeout(150);
  check(/^Answer to \$q1 \(Which serif for the n\?\): 2\. Slab; Height 40 "or" so, it's fine \(changed by me\)$/.test(await said()), `${scheme}: a question with a field answers with Answer ("${await said()}")`);
  const wrote = await page.evaluate(() => stemma.session.state.script.map((e) => e.line).filter((l) => l.startsWith('answer $q1')).pop());
  check(wrote === 'answer $q1 2 "Height=40 \\u0022or\\u0022 so, it\\u0027s fine"', `${scheme}: the answer's line keeps the field as typed (${wrote})`);

  // A plain question: its choices are buttons, and one click answers, leaving the composer's draft alone.
  await idle();
  await run('ask {"question":"Which corner?","choices":["The left one","The right one"]}');
  await page.waitForSelector('#chat [data-question="$q3"] [data-choice]');
  await page.fill('#chat form.composer textarea', 'a draft of mine');
  await shot('plain-question');
  await page.click('#chat [data-question="$q3"] [data-choice="1"]');
  await page.waitForTimeout(150);
  check(await page.evaluate(() => stemma.session.state.questions.get('$q3').answer?.choice) === 2, `${scheme}: one click on a plain question's choice answers it`);
  check(/^Answer to \$q3 \(Which corner\?\): 2\. The right one$/.test(await said()), `${scheme}: the click's answer goes to the agent ("${await said()}")`);
  check(await page.inputValue('#chat form.composer textarea') === 'a draft of mine', `${scheme}: the composer's draft is left alone`);
  await page.fill('#chat form.composer textarea', '');

  // Words alone: Answer waits for them, and Enter in the comment sends them as the answer.
  await idle();
  await run('ask {"question":"Which part is the junk?","choices":["The stem","The leg"]}');
  await page.waitForSelector('#chat [data-question="$q4"] [data-choice]');
  check(await page.locator('#chat [data-question="$q4"] [data-act="answer"]').isDisabled(), `${scheme}: Answer waits for a choice or words`);
  await page.fill('#chat [data-question="$q4"] [data-comment]', 'the two small boxes');
  check(await page.locator('#chat [data-question="$q4"] [data-act="answer"]').isEnabled(), `${scheme}: words alone enable Answer`);
  await page.press('#chat [data-question="$q4"] [data-comment]', 'Enter');
  await page.waitForTimeout(150);
  check(/none of the choices; in my own words: the two small boxes$/.test(await said()), `${scheme}: Enter answers in the person's own words ("${await said()}")`);
  check((await page.textContent('#chat [data-question="$q4"]')).includes('answered: “the two small boxes”'), `${scheme}: the card reads answered with the words`);
  if (errors.length) fail(`${scheme}: page errors: ${errors.join(' | ')}`); else ok(`${scheme}: no page errors`);
  await context.close();
}

(async () => {
  const browser = await chromium.launch();
  try { for (const scheme of ['light', 'dark']) await run(browser, scheme); } finally { await browser.close(); }
})();
