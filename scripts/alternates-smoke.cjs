#!/usr/bin/env node
// Alternates smoke test (the Alternates pane and the Proof's calt simulation). Needs Playwright
// with Chromium (not a dependency of this repo). Start the server first: npm start
//   node scripts/alternates-smoke.cjs [url] [--shots DIR]
// In the light and the dark theme: draws o.ss01, opens the Alternates pane, types a draft and
// sees its pairs, a mismatched pairing flagged and an unequal one refused with Set disabled;
// sets a repeat rule from the pane, sees the trace of "noon" replace the second o and the proof
// draw o.ss01 there; turns calt off in the pane and sees the proof draw plain o; undo takes the
// rule back; with the pane open, every visible piece of text has 4.5:1 contrast; no page errors.

const { chromium } = require('playwright');
const { openPane } = require('./smoke-panes.cjs');
const path = require('node:path');
const { contrastReport } = require('./smoke-contrast.cjs');

const args = process.argv.slice(2);
const url = args.find((a) => !a.startsWith('--') && !args[args.indexOf(a) - 1]?.startsWith('--shots')) ?? 'http://localhost:5173/';
const shots = args.includes('--shots') ? args[args.indexOf('--shots') + 1] : null;
const fail = (msg) => { console.error('FAIL', msg); process.exitCode = 1; };
const ok = (msg) => console.log('ok', msg);
const expect = (cond, scheme, msg, detail = '') => (cond ? ok(`${scheme}: ${msg}`) : fail(`${scheme}: ${msg} ${detail}`));

async function run(browser, scheme) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, colorScheme: scheme, deviceScaleFactor: shots ? 2 : 1 });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await page.goto(url);
  await page.evaluate(() => { localStorage.clear(); });
  await page.reload();
  await page.waitForFunction(() => window.stemma?.chat);
  const shot = async (name) => { if (shots) await page.screenshot({ path: path.join(shots, `${scheme}-${name}.png`) }); };
  await page.evaluate(async () => {
    await stemma.run('edit createGlyph name=o.ss01 width=580 -- An alternate o');
    await stemma.run('edit addRectangle x=60 y=0 width=460 height=500 --glyph o.ss01 -- Draw it');
  });

  await openPane(page, 'alternates');
  await page.waitForSelector('[data-alt-defaults]');
  const pane = page.locator('[data-subpane="alternates"]');
  expect(/No calt rule/.test(await pane.innerText()), scheme, 'the pane says there is no rule yet');

  // A draft with unequal lists is refused, and Set stays disabled.
  await page.fill('[data-alt-defaults]', 'n o');
  await page.fill('[data-alt-alternates]', 'o.ss01');
  expect(/same length/.test(await pane.innerText()) && await page.isDisabled('[data-alt-set]'), scheme, 'an unequal draft is refused with Set disabled');
  // A pairing whose names differ is flagged for review.
  await page.fill('[data-alt-defaults]', 'n');
  expect((await page.locator('.alternates-pairs li[data-review]').count()) === 1, scheme, 'n -> o.ss01 is flagged for review');

  // Set a repeat rule from the pane.
  await page.fill('[data-alt-defaults]', 'o');
  await page.selectOption('[data-alt-mode]', 'repeat');
  await page.click('[data-alt-set]');
  await page.waitForTimeout(100);
  const mode = await page.evaluate(() => Object.values(stemma.session.state.font.glyphs).find((g) => g.alternates?.calt)?.alternates.calt.mode);
  expect(mode === 'repeat', scheme, 'Set sends a repeat rule', mode);

  await page.fill('[data-alt-trace-text]', 'noon');
  await page.waitForTimeout(50);
  // Each traced glyph is a row (input, output, advance); the glyph before it, the rule and the origin are in its title.
  const rows = await page.$$eval('.alternates-trace li', (lis) => lis.map((li) => [...li.querySelectorAll('code, .row-value')].map((c) => c.textContent.trim()).concat(li.dataset.rule ?? '', (li.title.match(/origin (\d+)/) ?? [])[1]).join('|')));
  expect(rows.join(' / ') === 'n|n|560||0 / o|o|560||560 / o|o.ss01|580|calt|1120 / n|n|560||1700', scheme, 'the trace of noon replaces the second o and moves the last n', rows.join(' / '));
  // Without its colour a replaced row still says which rule replaced it, and the arrow and the advance are read as words.
  const spoken = await page.$$eval('.alternates-trace li', (lis) => lis.map((li) => { const c = li.cloneNode(true); for (const x of c.querySelectorAll('[aria-hidden="true"]')) x.remove(); return c.textContent.replace(/\s+/g, ' ').trim(); }));
  expect(spoken[2] === 'o becomes o.ss01 by calt advance 580' && spoken[0] === 'n becomes n advance 560', scheme, 'the trace reads as words and names the rule', JSON.stringify(spoken));
  // Hundreds of rows scroll in the pane: the hidden words in rows below the fold must not make the page itself scroll.
  await page.fill('[data-alt-trace-text]', 'no'.repeat(150));
  await page.waitForFunction(() => document.querySelectorAll('.alternates-trace li').length === 300);
  const tall = await page.evaluate(() => ({ page: document.documentElement.scrollHeight, window: innerHeight }));
  expect(tall.page <= tall.window, scheme, 'a long trace leaves the page as tall as the window', JSON.stringify(tall));
  await page.fill('[data-alt-trace-text]', 'noon');
  await page.waitForFunction(() => document.querySelectorAll('.alternates-trace li').length === 4);
  await contrast(page, scheme, 'pane');
  await shot('pane');

  // The proof draws the alternate, and the pane's switch turns it off.
  await page.evaluate(() => { stemma.run('scene proof noon'); });
  await page.waitForTimeout(150);
  const drawn = () => page.$$eval('#scene-view .proof-glyph', (ps) => ps.slice(0, 4).map((p) => p.dataset.glyph).join(' '));
  expect(await drawn() === 'n o o.ss01 n', scheme, 'the proof draws o.ss01 for the second o', await drawn());
  await shot('proof-on');
  await page.click('[data-alt-calt]');
  await page.waitForTimeout(150);
  expect(await drawn() === 'n o o n', scheme, 'calt off: the proof draws plain o', await drawn());
  await page.evaluate(() => { stemma.run('scene features calt on'); });
  await page.waitForTimeout(100);
  expect(await page.isChecked('[data-alt-calt]') && await drawn() === 'n o o.ss01 n', scheme, 'the CLI turns calt back on in the pane and the proof');

  // The gap readout names the pair as drawn: o.ss01 and n, not o and n.
  await page.evaluate(() => stemma.session.canvas.setProofGap(2));
  await page.waitForTimeout(100);
  const readout = await page.$eval('#scene-view [data-proof-readout]', (el) => el.textContent);
  expect(/o\.ss01/.test(readout), scheme, 'the gap readout names the alternate the proof draws', readout);
  await page.evaluate(() => stemma.session.canvas.setProofGap(null));
  await page.evaluate(() => { stemma.run('undo'); });
  await page.waitForTimeout(100);
  expect(/No calt rule/.test(await pane.innerText()) && await drawn() === 'n o o n', scheme, 'undo takes the rule back');
  expect(await page.inputValue('[data-alt-defaults]') === '' && !(await pane.innerText()).includes('Done:'), scheme, 'after undo the fields and the note follow the font');
  // An edit from the CLI or the agent shows in the pane's fields at once.
  await page.evaluate(() => { stemma.run('edit setAlternates defaults=o alternates=o.ss01 mode=repeat -- From the agent'); });
  await page.waitForTimeout(100);
  expect(await page.inputValue('[data-alt-defaults]') === 'o' && await page.inputValue('[data-alt-mode]') === 'repeat' && await page.isDisabled('[data-alt-set]'), scheme, "an agent's edit fills the fields, with nothing to set");
  await page.click('[data-alt-delete]');
  await page.waitForTimeout(100);
  expect(/Done: Delete the contextual alternates rule/.test(await pane.innerText()), scheme, 'Delete keeps its note');
  // With nothing found, the pane says how to find glyphs; with a find, the hint goes.
  const hint = () => page.isVisible('#alt-found-hint');
  const describedBy = () => page.getAttribute('[data-alt-add-found]', 'aria-describedby');
  const hinted = await hint() && await describedBy() === 'alt-found-hint';
  // Capture: the glyphs of a find become the defaults, and a suffix names their alternates.
  await page.evaluate(async () => { await stemma.session.tools.find('o,n / all >> node'); });
  await page.waitForTimeout(100);
  const foundLabel = await page.innerText('[data-alt-add-found]');
  expect(hinted && !(await hint()) && await describedBy() === null, scheme, 'the find hint shows, and describes the button, until there is a find');
  await page.click('[data-alt-add-found]');
  await page.click('[data-alt-by-suffix]');
  await page.waitForTimeout(50);
  const captured = [await page.inputValue('[data-alt-defaults]'), await page.inputValue('[data-alt-alternates]')].join(' | ');
  expect(/Add found glyphs \(2\)/.test(foundLabel) && /^(o n|n o) \| (o\.ss01 n\.ss01|n\.ss01 o\.ss01)$/.test(captured), scheme, 'Add found takes the find, and the suffix names the alternates', `${foundLabel}: ${captured}`);
  // Add the glyph in view, then again: it is added once.
  await page.fill('[data-alt-defaults]', 'n');
  const inView = await page.evaluate(() => stemma.session.state.glyph);
  await page.click('[data-alt-add-view]');
  await page.click('[data-alt-add-view]');
  expect(await page.inputValue('[data-alt-defaults]') === (inView === 'n' ? 'n' : `n ${inView}`), scheme, 'Add takes the glyph in view, once', await page.inputValue('[data-alt-defaults]'));
  // features.fea with its own calt in the default master: a warning tied to Set.
  await page.fill('[data-alt-defaults]', 'o');
  await page.fill('[data-alt-alternates]', 'o.ss01');
  await page.evaluate(() => stemma.session.canvas.setFeatureCode([{ path: 'sources/Test.ufo/features.fea', definesCalt: true }]));
  await page.waitForTimeout(50);
  expect(/features\.fea defines calt too/.test(await page.innerText('[data-alt-fea]')) && await page.getAttribute('[data-alt-set]', 'aria-describedby') === 'alt-fea' && !(await page.isDisabled('[data-alt-set]')), scheme, 'a calt block in features.fea warns beside Set');
  await contrast(page, scheme, 'pane with the fea warning');
  await shot('fea-warning');
  await page.evaluate(() => stemma.session.canvas.setFeatureCode(null));
  await page.waitForTimeout(50);
  expect(!(await page.locator('[data-alt-fea]').count()) && !(await page.getAttribute('[data-alt-set]', 'aria-describedby')), scheme, 'without it, the warning goes');

  // The proof's calt switch is view state and survives a reload, as the proof text does (#69).
  await page.evaluate(() => stemma.run('scene features calt off'));
  await page.waitForTimeout(50);
  await page.reload();
  await page.waitForFunction(() => window.stemma?.chat);
  // The rail remembers its open pane, so the Alternates pane may already be showing.
  if (!(await page.isVisible('[data-alt-calt]'))) await openPane(page, 'alternates');
  await page.waitForSelector('[data-alt-calt]');
  expect(await page.evaluate(() => stemma.session.state.proofFeatures.calt) === false && !(await page.isChecked('[data-alt-calt]')), scheme, 'calt off survives a reload, in the session and the pane');
  await page.evaluate(() => stemma.run('scene features calt on'));
  if (errors.length) fail(`${scheme}: page errors: ${errors.join('; ')}`); else ok(`${scheme}: no page errors`);
  await context.close();
}

async function contrast(page, scheme, where) {
  const low = (await page.evaluate(contrastReport)).filter((r) => r.ratio < 4.5);
  expect(!low.length, scheme, `${where}: every visible piece of text has 4.5:1 contrast`, low.map((r) => `${r.sel} "${r.text}" ${r.ratio}:1`).join('; '));
}

(async () => {
  const browser = await chromium.launch();
  for (const scheme of ['light', 'dark']) await run(browser, scheme);
  await browser.close();
})();
