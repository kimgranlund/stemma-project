// Offline Chat routing and the reviewed specimen identities.
import test from 'node:test';
import assert from 'node:assert/strict';
import { referencePhrase, createReferenceReader } from '../src/agent/chatReferences.js';
import { createSession } from '../src/agent/session.js';
import { createSampleFont } from '../src/data/sampleFont.js';

test('only reference requests enter the local reader', () => {
  for (const text of ['Draw a 2 with a ball terminal', 'Find every corner', 'Show me 3', 'Make it heavier',
    'Find a 2 with a different width and move it', '/status', '/reference trace', 'Compare these handles']) {
    assert.equal(referencePhrase(text), null, text);
  }
  assert.equal(referencePhrase('Show me references for 3'), '3');
  assert.equal(referencePhrase('/references 5'), '5');
  assert.equal(referencePhrase('/references'), 'help');
});

test('the reference reader pages exact matches without installing anything into the font', async () => {
  const session = createSession({font:createSampleFont()});
  const read = createReferenceReader(session);
  const before = JSON.stringify(session.font);
  const phrase = referencePhrase('Show me three different ways to draw a 2 with an inward-curling ball terminal.');
  const first = await read(phrase);
  assert.deepEqual(first.items.map(i => i.family), ['Ribeye','Elsie','Abril Fatface']);
  assert.ok(first.items.every(i => i.image?.rgba.some(Boolean) && i.digit === '2' && i.witnesses.length === 2));
  assert.ok(first.cursor);
  const next = await read(phrase, first.cursor);
  assert.equal(next.items[0].style, 'Black');
  assert.equal(next.cursor, null);
  for (const digit of ['2','3','5']) {
    let cursor = null;
    const ids = new Set();
    do {
      const page = await read(digit, cursor);
      for (const i of page.items) {
        assert.equal(i.digit, digit);
        assert.ok(i.image && !ids.has(i.occurrence));
        ids.add(i.occurrence);
      }
      cursor = page.cursor;
      if (!cursor) assert.equal(ids.size + page.omitted, 11);
    } while (cursor);
    assert.equal(ids.size,10); // The structured search caps the ranked set at ten.
  }
  assert.equal((await read('Find a 5 with a line fill')).items[0].family,'Monoton');
  assert.equal((await read('Find a 3 with an inline')).items[0].family,'Bungee Inline');
  assert.equal((await read('Find a 4 with a ball terminal')).items.length,0);
  assert.ok((await read('Find a 2 with a ball terminal and inward curl')).question);
  assert.deepEqual(session.numerals.pins, []);
  assert.equal(session.numerals.dirty,false);
  assert.equal(JSON.stringify(session.font),before);
});

test('an unavailable project collection cannot silently fall back to the samples', async () => {
  const session = createSession({font:createSampleFont()});
  await assert.rejects(session.numerals.restore([{id:'missing',version:'1',digest:'sha256:'+'a'.repeat(64)}]));
  assert.equal(session.numerals.pins.length,1);
  await assert.rejects(createReferenceReader(session)('Find a 2 with a ball terminal'));
});

test('every shipped vector matches its independent capture, style and source licence without the fonts', async () => {
  const { readFile } = await import('node:fs/promises');
  const { renderDigitMask } = await import('../scripts/capture-font-digit.mjs');
  const { captures } = await import('../evals/references/numeral-pilot.mjs');
  const ledger = (await readFile('evals/references/numeral-sources.csv','utf8')).split('\n');
  const { graphics, credits } = JSON.parse(await readFile('src/vendor/numerals/specimens.json','utf8'));
  const { slots, approval, vectorGrant } = JSON.parse(await readFile('src/agent/numeralSamples.json','utf8'));
  const rows = slots.filter(([name]) => name.startsWith('observations/')).map(([,text]) => JSON.parse(text));
  assert.equal(rows.length,33);
  assert.equal(Object.keys(graphics).length,33);
  assert.equal(Object.keys(credits).length,11);
  assert.equal(JSON.parse(approval).previews.length,33);
  assert.ok(vectorGrant.display && vectorGrant.redistribute);
  const seen = new Set();
  for (const row of rows) {
    const {sourceId, id} = row;
    const digit = row.identity.at(-1).character;
    const {family, boxes, rasters, fileDigest} = captures[sourceId];
    const {style, designer, licence, notice} = credits[sourceId];
    const line = ledger.find(l=>l.startsWith(sourceId+','));
    assert.ok(line.startsWith([sourceId,family,style,designer.includes(',') ? '"'+designer+'"' : designer,''].join(',')));
    assert.ok(line.includes(','+licence+',yes,yes,yes,specimen graphics only,'));
    assert.match(notice,/Copyright/i);
    assert.match(notice,/SIL OPEN FONT LICENSE Version 1.1/);
    assert.equal(row.locator.fileDigest,fileDigest);
    const graphic = graphics[id];
    assert.equal(graphic.sourceId,sourceId);
    const [x,y,r,t] = boxes[digit];
    const commands = graphic.path.match(/[MLQZ][^MLQZ]*/g).map(command => ({
      type:command[0], values:command.slice(1).split(/[ ,]+/).filter(Boolean).map(Number)
    }));
    const face = {glyphExtents:()=>({xBearing:x,yBearing:t,width:r-x,height:y-t}),glyphToJson:()=>commands};
    const result = await renderDigitMask(face,row.locator.glyphId,250,graphic.upem);
    assert.equal(result.rasterDigest,rasters[digit],sourceId+' '+digit);
    seen.add(sourceId+digit);
  }
  assert.equal(seen.size,33);
});
