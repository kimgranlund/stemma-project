// S3: every file format has a reader and a writer with mirror names, and survives a round trip.
// One row per format: the pair of functions, and a fixture written and read back. Geometry is
// compared as each format keeps it (outlines, advance widths, components, kerning); a format that
// keeps ids (UFO, .stemma) must keep them too.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSampleFont } from '../src/data/sampleFont.js';
import { readSources, writeSources } from '../src/store/ufo.js';
import { readGlif, writeGlif } from '../src/store/glif.js';
import { readGlyphs } from '../src/store/glyphsApp/readGlyphs.js';
import { writeGlyphs } from '../src/store/glyphsApp/writeGlyphs.js';
import { readPackage, writePackage } from '../src/store/glyphsApp/package.js';
import { parseOpenStep, writeOpenStep } from '../src/store/glyphsApp/openstep.js';
import { parsePlist, writePlist } from '../src/formats/plist.js';
import { unzipTree, zipTree } from '../src/store/zip.js';
import { loadProject, saveProject } from '../src/store/project.js';
import { readCollectionApproval, writeCollectionApproval } from '../src/agent/collectionApprovals.js';
import { vocab } from '../src/vocab/index.js';
import { createMemoryFS } from '../src/store/fs.js';

/** A font as UFO files, opened again: the shape every reader below returns. */
function opened() {
  const w = writeSources(createSampleFont(), 'src');
  const font = readSources(w.files, w.designspace).font;
  // The fixture has outlines in every master, so an empty comparison cannot pass by accident.
  assert.ok(Object.values(font.glyphs).every((g) => font.masters.every((m) => g.layers[m.id]?.paths.length)));
  return font;
}

/** What a format keeps of a font, by glyph and master name, with ids left out unless asked for. */
function outlines(font, { ids = false } = {}) {
  const out = {};
  for (const g of Object.values(font.glyphs)) {
    for (const m of font.masters) {
      const l = g.layers[m.id];
      if (!l) continue;
      out[`${g.name}/${m.name}`] = {
        width: l.width,
        paths: l.paths.map((p) => ({ closed: p.closed, points: p.points.map((q) => [q.x, q.y, q.type, ...(ids ? [q.id] : [])]) })),
        components: (l.components ?? []).map((c) => [c.base, ...c.transform]),
      };
    }
  }
  return out;
}

const FORMATS = [
  {
    format: 'UFO 3 and designspace',
    read: readSources, write: writeSources,
    roundTrip: () => {
      const font = opened();
      const w = writeSources(font, 'src');
      const back = readSources(w.files, w.designspace).font;
      assert.deepEqual(outlines(back, { ids: true }), outlines(font, { ids: true }));
      assert.deepEqual(back.kerning ?? null, font.kerning ?? null);
    },
  },
  {
    format: '.glif',
    read: readGlif, write: writeGlif,
    roundTrip: () => {
      const font = opened();
      for (const g of Object.values(font.glyphs)) for (const m of font.masters) {
        const back = readGlif(writeGlif(g, g.layers[m.id], { isDefault: m.id === font.defaultMaster }), m.id);
        assert.equal(back.name, g.name);
        assert.deepEqual(back.layer.paths, g.layers[m.id].paths, `${g.name} in ${m.name}`);
        assert.equal(back.layer.width, g.layers[m.id].width);
      }
    },
  },
  {
    format: '.glyphs',
    read: readGlyphs, write: writeGlyphs,
    roundTrip: () => {
      const font = opened();
      const w = writeSources(font, 'src');
      const { text } = writeGlyphs(font, w.files, 'src');
      const r = readGlyphs(text, { fileName: 'Sample.glyphs' });
      assert.deepEqual(r.report.problems, []);
      const back = readSources(r.tree, r.designspace).font;
      assert.deepEqual(outlines(back), outlines(font));
      // Written again, the file is the same text: nothing drifts on a second trip.
      assert.equal(writeGlyphs(back, r.tree, 'src').text.replace(/date = [^;]*;/, ''), text.replace(/date = [^;]*;/, ''));
    },
  },
  {
    format: '.glyphspackage',
    read: readPackage, write: writePackage,
    roundTrip: () => {
      const font = opened();
      const w = writeSources(font, 'src');
      const { doc } = writeGlyphs(font, w.files, 'src');
      const files = new Map([...writePackage(doc)].map(([p, t]) => [`Sample.glyphspackage/${p}`, t]));
      assert.deepEqual(readPackage(files), parseOpenStep(writeOpenStep(doc)));
    },
  },
  {
    format: 'OpenStep property list (.glyphs syntax)',
    read: parseOpenStep, write: writeOpenStep,
    roundTrip: () => {
      const data = { '.formatVersion': '3', name: 'a "b" \\ c', list: ['1', ['2', '-3.5', 'l'], ''], '@MMK_L_A': { B: '-30' } };
      assert.deepEqual(parseOpenStep(writeOpenStep(data)), data);
    },
  },
  {
    format: 'XML property list',
    read: parsePlist, write: writePlist,
    roundTrip: () => {
      const data = { ascender: 750, name: 'Sample & <Co>', list: [1, 2.5, 'x'], nested: { on: true, off: false } };
      assert.deepEqual(parsePlist(writePlist(data)), data);
    },
  },
  {
    format: '.stemma.zip',
    read: unzipTree, write: zipTree,
    roundTrip: async () => {
      const files = new Map([['a.txt', new TextEncoder().encode('one')], ['folder/b.bin', new Uint8Array([0, 255, 7])]]);
      const back = await unzipTree(await zipTree(files));
      assert.deepEqual([...back.keys()].sort(), [...files.keys()].sort());
      for (const [p, bytes] of files) assert.deepEqual(new Uint8Array(back.get(p)), bytes, p);
    },
  },
  {
    format: 'collection-approval/1',
    read: readCollectionApproval, write: writeCollectionApproval,
    roundTrip: () => {
      const pin = { id: 'Ég/🌿', version: '1', digest: 'sha256:' + '1'.repeat(64) };
      const context = { vocab, vocabularyVersion: 'terms-1', pins: new Map(), previews: new Map(),
        methods: new Map([['inspect', new Set(['1'])]]),
        sources: new Map([['Ω', { release: null, assets: new Map() }]]) };
      const text = writeCollectionApproval(pin, context);
      assert.deepEqual(readCollectionApproval(text, pin), context);
      assert.equal(writeCollectionApproval(pin, readCollectionApproval(text, pin)), text);
    },
  },
  {
    format: '.stemma project folder',
    read: loadProject, write: saveProject,
    roundTrip: async () => {
      const fs = createMemoryFS();
      const font = opened();
      await saveProject(fs, font, { now: Date.parse('2026-12-12T00:00:00Z') });
      const back = (await loadProject(fs)).font;
      assert.deepEqual(outlines(back, { ids: true }), outlines(font, { ids: true }));
    },
  },
];

test('each format names its reader and writer as a mirror pair', () => {
  const MIRRORS = [['read', 'write'], ['parse', 'write'], ['load', 'save'], ['unzip', 'zip']];
  for (const { format, read, write } of FORMATS) {
    const ok = MIRRORS.some(([r, w]) => read.name.startsWith(r) && write.name.startsWith(w) && read.name.slice(r.length) === write.name.slice(w.length));
    assert.ok(ok, `${format}: ${read.name} / ${write.name} do not mirror`);
  }
});

for (const { format, roundTrip } of FORMATS) {
  test(`round trip: ${format}`, roundTrip);
}
