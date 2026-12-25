// Rebuild the editor's offline specimens from the reviewed public ledger. No download,
// benchmark queries, answer keys or font files go into the browser.
// node scripts/build-chat-specimens.mjs <directory of F001.ttf, …> [--check]
// harfbuzzjs 1.6.4 glyphToPath, checked 2026-12-25 against capture-font-digit.mjs.
import assert from 'node:assert/strict';
import {readFile, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import * as hb from 'harfbuzzjs';
import {buildPilot, captures} from '../evals/references/numeral-pilot.mjs';
import {captureFontDigit} from './capture-font-digit.mjs';
import {buildCollection} from '../src/reference/index.js';
import {writeCollectionApproval} from '../src/agent/collectionApprovals.js';

const pilot = await buildPilot();
assert.equal(pilot.pin.digest, 'sha256:6eeb8c132cdcd54e989d427b9e85d5bb3c0b7cf7657b6717efdac8db74706b92');
const ledger = await readFile(new URL('../evals/references/numeral-sources.csv', import.meta.url), 'utf8');
const observations = [], graphics = {};
const context = { ...pilot.context, pins: new Map(), sources: new Map() };
for (const [path, data] of pilot.files) {
  if (!path.startsWith('observations/')) continue;
  const row = JSON.parse(new TextDecoder().decode(data));
  if (row.locator.kind !== 'font' || !row.claims.length) continue;
  const {sourceId, id} = row;
  const digit = row.identity.at(-1).character;
  const {family, release, fileDigest, glyphIds, rasters} = captures[sourceId];
  const record = ledger.split('\n').find(line => line.startsWith(sourceId + ',' + family + ','));
  assert(record?.includes(fileDigest.slice(7)) && record.includes(',yes,yes,yes,specimen graphics only,'));
  const bytes = await readFile(join(process.argv[2], sourceId + '.ttf'));
  const got = await captureFontDigit({sourceId, familyId:family, styleId:sourceId, digit, expectedGlyphId:glyphIds[digit],
    release, fileDigest, ppem:250, at:'2026-12-22T00:00:00Z', permissions:{process:true}}, () => bytes);
  assert.equal(got.rasterDigest, rasters[digit]);
  assert.equal(got.observation.id, id);
  assert.deepEqual(got.pin, pilot.context.pins.get(id));
  const font = new hb.Font(new hb.Face(new hb.Blob(new Uint8Array(bytes)), 0));
  graphics[id] = {style:record.split(',')[2], path:font.glyphToPath(glyphIds[digit])};
  context.pins.set(id, got.pin);
  context.sources.set(sourceId, pilot.context.sources.get(sourceId));
  observations.push(row);
}
assert.equal(observations.length, 33);
const {pin, files} = await buildCollection({id:'stemma-numeral-samples', version:'1', observations}, context);
const approval = writeCollectionApproval(pin, context);
const slots = [...files].map(([path,data]) => [path,new TextDecoder().decode(data)]);
const output = new URL('../src/agent/numeralSamples.json', import.meta.url);
const text = JSON.stringify({pin, approval, slots, graphics}) + '\n';
if (process.argv.includes('--check')) assert.ok(await readFile(output,'utf8') === text,'Rebuild the chat specimens');
else await writeFile(output,text);
console.log(pin.digest, observations.length, text.length);
