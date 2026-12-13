// Tracing over an image (docs/design/chat-images.md): the image ops, the placement in the glyph's
// lib, the bytes in the project's attachments/ folder, and the stage's markup.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fromBase64, makeAttachment, attachmentPath, createImageShelf } from '../src/agent/images.js';
import { createSession } from '../src/agent/session.js';
import { runCommand } from '../src/agent/cli.js';
import { createSampleFont } from '../src/data/sampleFont.js';
import { createMemoryFS } from '../src/store/fs.js';
import { createProjectStore } from '../src/store/store.js';
import { createFileService } from '../src/store/files.js';
import { readGlif, writeGlif } from '../src/store/glif.js';
import { registry } from '../src/kernel/index.js';
import { imageHash, backgroundImageHashes, attachmentCandidates } from '../src/core/backgroundImage.js';
import { backgroundMarkup } from '../src/canvas/render.js';

const PNG = fromBase64('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC');
const png = () => makeAttachment({ bytes: PNG, width: 1, height: 1, name: 'sketch.png' });
const NOW = 1765465200000;

function setup() {
  const session = createSession({ font: createSampleFont(), glyph: 'n' });
  const shelf = createImageShelf();
  session.useImages(shelf);
  return { session, shelf };
}

test('an image reference is sha256: and 64 hex digits, in any case', () => {
  const hex = 'ab'.repeat(32);
  assert.equal(imageHash(`sha256:${hex}`), hex);
  assert.equal(imageHash(`SHA256:${hex.toUpperCase()}`), hex);
  assert.equal(imageHash(hex), hex);
  assert.equal(imageHash('sha256:abc'), null);
  assert.equal(imageHash(null), null);
  assert.deepEqual(attachmentCandidates(hex), ['png', 'jpg', 'gif', 'webp'].map((e) => `attachments/${hex}.${e}`));
});

test('addImage places an image behind this master only, from the descender to the ascender', async () => {
  const { session, shelf } = setup();
  const a = await png();
  shelf.keep(a);
  const light = session.state.master;
  const m = session.font.masters.find((x) => x.id === light).metrics;
  await runCommand(session, `edit addImage image=${a.ref} -- Trace over the sketch`);
  assert.deepEqual(session.layer.backgroundImage, { image: a.ref, x: 0, y: m.descender, height: m.ascender - m.descender, opacity: 0.5 });
  const other = session.font.masters.find((x) => x.id !== light).id;
  assert.equal(session.font.glyphs.n.layers[other].backgroundImage, undefined, 'each master has its own');
  // The outline is untouched.
  assert.deepEqual(session.layer.paths, createSampleFont().glyphs.n.layers[light].paths);
  assert.deepEqual(backgroundImageHashes(session.font), [a.hash]);
  // Placement given in the step wins over the default; a second image replaces the first.
  await runCommand(session, `edit addImage image=${a.ref} x=40 y=-10 height=720 opacity=0.25`);
  assert.deepEqual(session.layer.backgroundImage, { image: a.ref, x: 40, y: -10, height: 720, opacity: 0.25 });
});

test('setImage moves, sizes and fades it; deleteImage takes it off; each is one undo step', async () => {
  const { session, shelf } = setup();
  const a = await png();
  shelf.keep(a);
  await runCommand(session, `edit addImage image=${a.ref}`);
  const placed = session.layer.backgroundImage;
  await runCommand(session, 'edit setImage x=25 opacity=0.3');
  assert.deepEqual(session.layer.backgroundImage, { ...placed, x: 25, opacity: 0.3 });
  await runCommand(session, 'edit deleteImage');
  assert.equal(session.layer.backgroundImage, undefined);
  await runCommand(session, 'undo');
  assert.deepEqual(session.layer.backgroundImage, { ...placed, x: 25, opacity: 0.3 });
  await runCommand(session, 'undo');
  assert.deepEqual(session.layer.backgroundImage, placed);
  await runCommand(session, 'undo');
  assert.equal(session.layer.backgroundImage, undefined);
});

test('the image ops refuse what would draw nothing or nothing sensible', async () => {
  const { session } = setup();
  // An image the chat was never sent and the project does not hold.
  await assert.rejects(runCommand(session, `edit addImage image=sha256:${'cd'.repeat(32)}`), /no image sha256:cd.* in this chat or this project/);
  const add = registry.get('addImage');
  const layer = () => ({ glyph: 'n', masterId: 'x', paths: [], width: 500 });
  assert.throws(() => add.fn(layer(), { image: 'sha256:abc' }), /64 hex digits/);
  assert.throws(() => add.fn(layer(), { image: `sha256:${'ab'.repeat(32)}`, height: 0 }), /below the minimum 1/);
  assert.throws(() => add.fn(layer(), { image: `sha256:${'ab'.repeat(32)}`, opacity: 0 }), /below the minimum 0.05/);
  assert.throws(() => registry.get('setImage').fn(layer(), { x: 1 }), /no background image in this master; place one with addImage/);
  assert.throws(() => registry.get('deleteImage').fn(layer(), {}), /no background image/);
  // With no image lookup (a script replayed in Node), the step runs on its hash alone.
  const bare = createSession({ font: createSampleFont(), glyph: 'n' });
  await runCommand(bare, `edit addImage image=sha256:${'cd'.repeat(32)}`);
  assert.equal(bare.layer.backgroundImage.image, `sha256:${'cd'.repeat(32)}`);
});

test('the placement goes in the layer\'s glif lib under com.stemma.backgroundImage and reads back', () => {
  const font = createSampleFont();
  const mid = font.masters[1].id;
  const g = font.glyphs.n;
  const layer = { ...g.layers[mid], backgroundImage: { image: `sha256:${'ab'.repeat(32)}`, x: 12.5, y: -250, height: 1000, opacity: 0.4 } };
  const text = writeGlif(g, layer, { isDefault: false });
  assert.match(text, /<key>com\.stemma\.backgroundImage<\/key>/);
  const back = readGlif(text, mid);
  assert.deepEqual(back.layer.backgroundImage, layer.backgroundImage);
  assert.equal(back.layer.lib?.['com.stemma.backgroundImage'], undefined, 'read into the layer, not left in its lib');
});

test('a traced image is saved to attachments/ and comes back when the project is opened again', async () => {
  const rootFS = createMemoryFS();
  const store = createProjectStore(rootFS);
  const { session, shelf } = setup();
  const files = createFileService({ store, session, attachments: shelf, now: () => NOW, newSessionId: () => 'test0001' });
  const a = await png();
  // Sent while no project was saved, then the project is opened again: the image is no longer
  // the project's own, but a layer traces over it, so the save still writes it.
  shelf.keep(a);
  shelf.opened();
  assert.deepEqual(shelf.pending(), {});
  await runCommand(session, `edit addImage image=${a.ref}`);
  const saved = await files.save();
  const path = (await rootFS.list('')).find((p) => p.endsWith(`/${saved.saved}/${attachmentPath(a)}`));
  assert.ok(path, 'attachments/<sha256>.png is in the project folder');

  // A fresh page: a new session and an empty shelf open the project.
  const s2 = createSession({ font: createSampleFont(), glyph: 'n' });
  const shelf2 = createImageShelf();
  s2.useImages(shelf2);
  const files2 = createFileService({ store, session: s2, attachments: shelf2, now: () => NOW });
  const out = await files2.open({ project: saved.projectId });
  assert.deepEqual(out.notes.filter((n) => /background image/.test(n)), []);
  assert.deepEqual(shelf2.get(a.ref).bytes, PNG);
  assert.equal(shelf2.all().length, 0, 'the project\'s images are not the chat\'s');
  assert.deepEqual(shelf2.pending([a.hash]), {}, 'already on disk, so not written again');
  assert.deepEqual(s2.font.glyphs.n.layers[session.state.master].backgroundImage, session.layer.backgroundImage);
  // And the image can be placed again in another master.
  s2.state.master = s2.font.masters[1].id;
  await runCommand(s2, `edit addImage image=${a.ref}`);
});

test('opening a project whose image is missing says so, and the shelf refuses bytes that do not match their name', async () => {
  const shelf = createImageShelf();
  const a = await png();
  assert.deepEqual(await shelf.loaded([[`attachments/${'ab'.repeat(32)}.png`, PNG]]), [], 'the bytes hash to another name');
  assert.deepEqual(await shelf.loaded([[attachmentPath(a), PNG]]), [a.hash]);

  const rootFS = createMemoryFS();
  const store = createProjectStore(rootFS);
  const session = createSession({ font: createSampleFont(), glyph: 'n' });
  const files = createFileService({ store, session, attachments: createImageShelf(), now: () => NOW });
  await runCommand(session, `edit addImage image=sha256:${'cd'.repeat(32)}`);
  const saved = await files.save();
  const files2 = createFileService({ store, session: createSession({ font: createSampleFont(), glyph: 'n' }), attachments: createImageShelf(), now: () => NOW });
  const out = await files2.open({ project: saved.projectId });
  assert.ok(out.notes.some((n) => /1 background image is not in the project's attachments folder, or does not match its name: sha256:cdcdcdcdcdcd…/.test(n)), out.notes.join('; '));
});

test('the stage draws the image upright from its lower left corner, or a dashed square while it is missing', () => {
  assert.equal(backgroundMarkup(null), '');
  const at = { x: 10, y: -250, height: 1000, opacity: 0.5 };
  const svg = backgroundMarkup({ ...at, href: 'blob:x/1' });
  assert.match(svg, /^<image class="bg-image" transform="translate\(10 750\) scale\(1 -1\)" href="blob:x\/1" width="20000" height="1000" preserveAspectRatio="xMinYMin meet" opacity="0.5"\/>$/);
  const missing = backgroundMarkup({ ...at, href: null });
  assert.match(missing, /class="bg-image missing"/);
  assert.match(missing, /image not found/);
  assert.match(backgroundMarkup({ ...at, href: '"><script>' }), /href="&quot;&gt;&lt;script&gt;"/);
});

test('a placement from a file is checked: anything malformed is kept as lib data and never drawn', () => {
  const font = createSampleFont();
  const mid = font.masters[0].id;
  const g = font.glyphs.n;
  const good = { image: `sha256:${'ab'.repeat(32)}`, x: 0, y: -250, height: 1000, opacity: 0.5 };
  const bad = [
    { ...good, opacity: '1"/><image href="x" onerror="alert(1)' },
    { ...good, image: 42 },
    { ...good, height: 0 },
    { ...good, x: 'left' },
    'sha256:abc',
    [1, 2],
  ];
  for (const v of bad) {
    const text = writeGlif(g, { ...g.layers[mid], lib: { 'com.stemma.backgroundImage': v } });
    const back = readGlif(text, mid);
    assert.equal(back.layer.backgroundImage, undefined, JSON.stringify(v));
    assert.deepEqual(back.layer.lib?.['com.stemma.backgroundImage'], v, 'kept unchanged for the next save');
  }
  // An opacity out of range is clamped, and an upper-case hash is read in lower case.
  const text = writeGlif(g, { ...g.layers[mid], lib: { 'com.stemma.backgroundImage': { ...good, image: good.image.toUpperCase().replace('SHA256', 'sha256'), opacity: 7 } } });
  assert.deepEqual(readGlif(text, mid).layer.backgroundImage, { ...good, opacity: 1 });
  // And the stage writes numbers only, whatever a layer holds.
  const svg = backgroundMarkup({ href: 'blob:x/1', x: '1"><b', y: 0, height: 10, opacity: '1"/><image onerror="x' });
  assert.doesNotMatch(svg, /onerror|<b/);
  assert.equal((svg.match(/<image/g) ?? []).length, 1);
});

test('save as writes the images the copy traces over, and the export summary says where images go', async () => {
  const rootFS = createMemoryFS();
  const store = createProjectStore(rootFS);
  const { session, shelf } = setup();
  const files = createFileService({ store, session, attachments: shelf, now: () => NOW, newSessionId: () => 'test0001' });
  const a = await png();
  shelf.keep(a);
  shelf.opened();
  await runCommand(session, `edit addImage image=${a.ref}`);
  // The first save is a save as: nothing is on disk yet.
  const out = await files.saveAs({ familyName: 'Trace Copy' });
  const path = (await rootFS.list('')).find((p) => p.includes(`/${out.saved}/`) && p.endsWith(attachmentPath(a)));
  assert.ok(path, 'the copy holds attachments/<sha256>.png');
  assert.deepEqual(out.notes?.filter?.((n) => /background image/.test(n)) ?? [], []);
  const ufo = await files.export({ format: 'ufo', propose: true });
  assert.ok(ufo.notes.some((n) => /1 glyph traces over an image; the UFOs keep its placement in com\.stemma\.backgroundImage/.test(n)), ufo.notes.join('; '));
  assert.ok((await files.export({ format: 'glyphs', propose: true })).notes.some((n) => /Glyphs export leaves the images behind/.test(n)));
});
