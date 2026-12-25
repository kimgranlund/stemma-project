// Rebuild the editor's offline specimens from the reviewed public ledger. No download,
// benchmark queries, answer keys or font files go into the browser.
// node scripts/build-chat-specimens.mjs <directory of F001.ttf and matching F001.txt OFL notices, …> [--check]
// harfbuzzjs 1.6.4 glyphToPath, checked 2026-12-25 against capture-font-digit.mjs.
import assert from 'node:assert/strict';
import {readFile, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import * as hb from 'harfbuzzjs';
import {buildPilot, captures} from '../evals/references/numeral-pilot.mjs';
import {captureFontDigit, renderDigitMask} from './capture-font-digit.mjs';
import {digestOf} from '../src/core/digest.js';
import {buildCollection} from '../src/reference/index.js';
import {writeCollectionApproval} from '../src/agent/collectionApprovals.js';

// OFL.txt for each exact source_url revision in numeral-sources.csv (checked 2026-12-25).
const notices = {
  "F001": "aba8997e16b1e3888c6e855ba883c70d96bd4375bff8cb9c7ce0f097200f74b8",
  "F010": "d5787a50dde5be6c6daecab9ed459939b1bc37cff0d0e00257eaf1ec2cf4c16c",
  "F014": "35dca6122235851d236bd861124f4a893d409eba021cd8c6a292a19df0f4640d",
  "F015": "35dca6122235851d236bd861124f4a893d409eba021cd8c6a292a19df0f4640d",
  "F022": "0c3f4763f49c2cd37757a2856ad470aec6a416981ac6d6e3f900c1128be39de7",
  "F023": "0c3f4763f49c2cd37757a2856ad470aec6a416981ac6d6e3f900c1128be39de7",
  "F026": "0623888cc2391c6c9853c04eafa7f687fef1a8328bbb848feab05d9e2a98764d",
  "F042": "585c6d2da8bcd8ffa651e0016f2e992a6891b625143a46a1dacf00699a817d9a",
  "F047": "a47e5daeda73568969395c656823102678f2eefb0d7d7ecb47aac4cc17e42204",
  "F054": "9acc45e5ba18b5b38868fad1f51c03df4f5d7a43061d46314843de45c4444233",
  "F122": "d1bf0acea511ad1f4de53e942cffb8ab0e67c03c6203d6f390d71105d52c33f0"
};
if (!process.argv[2] || process.argv[2].startsWith('--')) {
  throw new Error('Supply the directory of pinned F001.ttf, F001.txt and matching files for each style before --check.');
}
const pilot = await buildPilot();
assert.equal(pilot.pin.digest, 'sha256:6eeb8c132cdcd54e989d427b9e85d5bb3c0b7cf7657b6717efdac8db74706b92');
const ledger = await readFile(new URL('../evals/references/numeral-sources.csv', import.meta.url), 'utf8');
const observations = [], graphics = {}, credits = {}, previews = new Map();
const context = { ...pilot.context, pins: new Map(), sources: new Map(), previews: new Map() };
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
  const {mask, width:w, height:h, rasterDigest} = await renderDigitMask(font, glyphIds[digit], 250, font.face.upem);
  assert.equal(rasterDigest, rasters[digit]);
  // Reduce the verified y-up, four-sample capture to a y-down specimen image.
  const width = Math.ceil(w/4), height = Math.ceil(h/4);
  const rgba = new Uint8Array(width * height * 4);
  for (let y=0; y<height; y++) for (let x=0; x<width; x++) {
    let ink = 0;
    for (let j=y*4; j<Math.min(h,y*4+4); j++) for (let i=x*4; i<Math.min(w,x*4+4); i++) ink += mask[j*w+i];
    rgba[((height-1-y)*width+x)*4+3] = Math.round(255*ink/16);
  }
  const [, , style, designer] = record.match(/"[^"]*"|[^,]+/g);
  const licence = record.split(',yes,yes,yes,')[0].split(',').at(-1);
  assert.ok(licence.startsWith('https://github.com/google/fonts/blob/') && licence.endsWith('/OFL.txt'));
  const notice = await readFile(join(process.argv[2], sourceId + '.txt'),'utf8');
  assert.equal(await digestOf(new TextEncoder().encode(notice)), 'sha256:'+notices[sourceId], sourceId+' licence changed');
  assert.match(notice,/Copyright/i);
  assert.match(notice,/SIL OPEN FONT LICENSE Version 1.1/);
  credits[sourceId] = {style, designer:designer.replaceAll('"',''), licence, notice};
  graphics[id] = {sourceId, upem:font.face.upem, path:font.glyphToPath(glyphIds[digit])};
  previews.set(id,rgba);
  context.previews.set(id,{width,height,digest:await digestOf(rgba),evidenceDigest:fileDigest,
    permissions:{store:true, process:true, display:true, redistribute:true}});
  context.pins.set(id, got.pin);
  context.sources.set(sourceId, pilot.context.sources.get(sourceId));
  observations.push(row);
}
assert.equal(observations.length, 33);
const {pin, files} = await buildCollection({id:'stemma-numeral-samples', version:'2', observations, previews}, context);
const approval = writeCollectionApproval(pin, context);
const slots = [...files].map(([path,data]) => [path,path.endsWith('.rgba') ? Buffer.from(data.filter((_,i)=>i%4===3)).toString('base64') : new TextDecoder().decode(data)]);
const artwork = {generated:'by scripts/build-chat-specimens.mjs; do not edit by hand', graphics, credits};
const vectors = JSON.stringify(artwork);
const vectorGrant = {collection:pin.digest, digest:await digestOf(new TextEncoder().encode(vectors)),
  scope:'33 numeral specimens only', display:true, redistribute:true};
const vendor = new URL('../src/vendor/numerals/specimens.json',import.meta.url);
if (process.argv.includes('--check')) assert.ok(await readFile(vendor,'utf8') === vectors+'\n','Rebuild the artwork');
else await writeFile(vendor,vectors+'\n');
const output = new URL('../src/agent/numeralSamples.json', import.meta.url);
const text = JSON.stringify({generated:'by scripts/build-chat-specimens.mjs; do not edit by hand', pin, approval, slots, vectorGrant}) + '\n';
if (process.argv.includes('--check')) assert.ok(await readFile(output,'utf8') === text,'Rebuild the chat specimens');
else await writeFile(output,text);
console.log(pin.digest, observations.length, text.length);
