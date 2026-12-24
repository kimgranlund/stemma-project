// about.html: its plates are the ones the code draws today, and what it links to in the repo exists.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { fill, plates } from '../scripts/build-about.mjs';

const root = new URL('../', import.meta.url);
const page = readFileSync(new URL('about.html', root), 'utf8');

test('about: every plate on the page is the one the code draws today', async () => {
  for (const name of Object.keys(plates)) assert.equal(page.split(`<!-- plate:${name} -->`).length, 2, `${name} is on the page once`);
  assert.ok(await fill(page) === page, 'about.html is stale: run node scripts/build-about.mjs');
});

test('about: a plate that was changed by hand is drawn again', async () => {
  const spoiled = page.replace('one registry', 'two registries');
  assert.notEqual(spoiled, page);
  assert.ok(await fill(spoiled) === page);
});

test('about: every repo file the page links to exists', () => {
  const links = [...page.matchAll(/(?:href|src)="([^"]+)"/g)].map((m) => m[1]);
  const files = links.map((l) => l.replace('https://github.com/kimgranlund/stemma-project/blob/main/', '').replace(/#.*$/, '')).filter((l) => l && !/^(https?:|data:)/.test(l));
  assert.ok(files.length > 6);
  for (const file of files) assert.ok(existsSync(new URL(file, root)), file);
});
