// Check the exact snapshot before recording either engine. No checkout or previous result is served.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { chromium, webkit } from 'playwright';
import { build } from './build.mjs';
import { serve, snapshot } from './serve.mjs';
import { checkReplay } from './replay-check.mjs';

// The runner and its assertions should describe the same commit as the archived guide.
execFileSync('git', ['diff', '--exit-code', 'HEAD', '--', 'design-system', 'scripts/build-preview.mjs']);
const { dir, sha, builtAt, hashes } = await build();
const record = { sha, builtAt, hashes, browsers: {} };
const engines = { Chromium: chromium, WebKit: webkit };
const result = join(dir, 'checked.json');
const site = join(dir, 'site');
console.log('Checking guide at ' + sha);

async function run(check) {
  const { base, server, hashes: actual } = await serve(dir);
  try {
    assert.deepEqual(actual, hashes);
    for (const [name, engine] of Object.entries(engines)) {
      const browser = await engine.launch();
      try { await check(browser, name, base); } finally { await browser.close(); }
    }
  } finally {
    server.close();
  }
}

await run(async (browser, name, base) => {
  await checkReplay(browser, base, sha);
  record.browsers[name] = browser.version();
  console.log(name + ' ' + browser.version() + ' passed both replays');
});
record.checkedAt = new Date().toISOString();
writeFileSync(result, JSON.stringify(record, null, 2) + '\n');

// Negative fixtures in the disposable output. A changed asset or revision invalidates the result.
async function state(expected) {
  const { base, server } = await serve(dir);
  try {
    const response = await fetch(base + 'design-system/review.json');
    assert.equal((await response.json()).state, expected);
  } finally { server.close(); }
}

try {
  writeFileSync(result, JSON.stringify({ ...record, sha: 'wrong' }));
  await state('stale');
  writeFileSync(result, JSON.stringify(record, null, 2) + '\n');
  const asset = join(site, 'design-system', 'guide.css');
  const original = readFileSync(asset);
  unlinkSync(asset);
  await state('stale');
  writeFileSync(asset, '/* replaced */');
  await state('stale');
  writeFileSync(asset, original);
  const extra = join(site, 'design-system', 'private.md');
  writeFileSync(extra, 'Unintended source');
  assert.throws(() => snapshot(site), /Unexpected review file/);
  unlinkSync(extra);
  writeFileSync(asset, '/* /home/reviewer/private */');
  assert.throws(() => snapshot(site), /Private path/);
  writeFileSync(asset, original);
  await run(async (browser, name, base) => {
    const page = await browser.newPage({ viewport: { width: 320, height: 840 } });
    page.setDefaultTimeout(8000);
    await page.goto(base + 'design-system/#evidence');
    await page.waitForSelector('#evidence[data-review-state=checked]');
    assert.ok((await page.innerText('#engines')).includes(name + ' ' + browser.version()));
    assert.equal(await page.locator('[data-result]').count(), 2);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320);
    await page.selectOption('#review-filter', 'simulated');
    assert.equal(await page.locator('#evidence article:visible').count(), 1);
    await page.selectOption('#theme', 'dark');
    await page.click('#evidence article:visible h3 a');
    await page.waitForSelector('#specimen [data-agent-mark=ended]');
    assert.equal(await page.innerText('#mode'), 'Simulated reply');
    assert.equal(await page.inputValue('#theme'), 'system');
  });
} catch (error) {
  unlinkSync(result);
  throw error;
}
console.log('Review the checked guide with node design-system/serve.mjs ' + JSON.stringify(dir));
