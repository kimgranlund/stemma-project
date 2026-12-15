// The session's reference tool (src/agent/referenceTools.js, docs/design/reference-images.md):
// calibrate places the image, trace adds compatible paths in every master, compare answers with
// numbers and a diff image, offsetPaths derives the Bold, and the CLI line replays it all.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSession } from '../src/agent/session.js';
import { runCommand } from '../src/agent/cli.js';
import { createSampleFont } from '../src/data/sampleFont.js';
import { createImageShelf, makeAttachment, trimToolImages, capToolImages, toolResultText, DROPPED_TOOL_IMAGE, TOOL_IMAGE_LEFT_OUT } from '../src/agent/images.js';
import { createModelTools } from '../src/tools/modelTools.js';
import { registry } from '../src/kernel/index.js';
import { pathDirection } from '../src/core/model.js';
import { BOLT_M, renderPNG } from './fixtures/referenceShapes.js';

async function setup() {
  const session = createSession({ font: createSampleFont(), glyph: 'n' });
  const shelf = createImageShelf();
  session.useImages(shelf);
  const bytes = await renderPNG([BOLT_M], { width: 520, height: 700, k: 0.8, ox: 50, oy: 640 });
  const att = await makeAttachment({ bytes, width: 520, height: 700, name: 'bolt.png' });
  shelf.keep(att);
  return { session, att, tools: createModelTools(registry) };
}

test('calibrate, trace and compare the bolt M through the model tool, then derive the Bold', async () => {
  const { session, att, tools } = await setup();
  const call = async (input) => {
    const r = await tools.dispatch(session, 'reference', input);
    assert.equal(r.isError, false, String(r.content));
    return r;
  };
  let r = await call({ action: 'calibrate', image: att.ref, glyph: 'M.alt', left: 50 });
  const cal = JSON.parse(/** @type {string} */ (r.content));
  assert.deepEqual(cal.ink, [50, 0, 550, 700]);
  assert.match(r.cli, /^reference \{"action":"calibrate"/);
  const light = () => session.font.glyphs['M.alt'].layers['m-light'];
  assert.equal(light().backgroundImage.image, att.ref);
  assert.equal(session.font.glyphs['M.alt'].layers['m-bold'].backgroundImage, undefined, 'placed in this master only');

  r = await call({ action: 'trace', glyph: 'M.alt', mode: 'polygon' });
  const traced = JSON.parse(/** @type {string} */ (r.content));
  assert.equal(traced.outlines.length, 1);
  assert.equal(light().paths[0].points.length, BOLT_M.length);
  assert.equal(pathDirection(light().paths[0]), 'counterclockwise');
  const bold = () => session.font.glyphs['M.alt'].layers['m-bold'];
  assert.deepEqual(bold().paths[0].points.map((p) => p.id), light().paths[0].points.map((p) => p.id), 'the same points in every master');
  // Tracing again over the paths needs replace.
  assert.equal((await tools.dispatch(session, 'reference', { action: 'trace', glyph: 'M.alt' })).isError, true);

  r = await call({ action: 'compare', glyph: 'M.alt' });
  assert.ok(Array.isArray(r.content));
  const [text, image] = /** @type {any[]} */ (r.content);
  const score = JSON.parse(text.text);
  assert.ok(score.iou >= 0.98 && score.pass, `IoU ${score.iou}`);
  assert.equal(image.type, 'image');
  assert.equal(image.source.media_type, 'image/png');
  assert.match(toolResultText(r.content), /\[image\]$/);

  // The Bold: 15 units bolder all round, same points; the Light is unchanged.
  await runCommand(session, 'edit [{"op":"offsetPaths","glyph":"M.alt","master":"Bold","args":{"distance":15}}] -- Bold is 15 units bolder');
  assert.equal(bold().paths[0].points.length, light().paths[0].points.length);
  assert.notDeepEqual(bold().paths[0].points.map((p) => [p.x, p.y]), light().paths[0].points.map((p) => [p.x, p.y]));
  const check = session.tools.check('M.alt');
  const resolved = typeof check?.then === 'function' ? await check : check;
  assert.ok(!JSON.stringify(resolved).includes('incompatible'), JSON.stringify(resolved).slice(0, 400));

  // The CLI line replays the trace on a fresh session that holds the same image.
  const again = await setup();
  await runCommand(again.session, `reference ${JSON.stringify({ action: 'calibrate', image: att.ref, glyph: 'M.alt', left: 50 })}`);
  await runCommand(again.session, 'reference {"action":"trace","glyph":"M.alt","mode":"polygon"}');
  assert.deepEqual(again.session.font.glyphs['M.alt'].layers['m-light'].paths[0].points.map((p) => [p.x, p.y]), light().paths[0].points.map((p) => [p.x, p.y]));
});

test('reference refuses what it cannot do, and says what to do instead', async () => {
  const { session, tools } = await setup();
  const err = async (input, re) => { const r = await tools.dispatch(session, 'reference', input); assert.equal(r.isError, true); assert.match(String(r.content), re); };
  await err({ action: 'compare', glyph: 'n' }, /name the image|calibrate first/);
  await err({ action: 'calibrate', image: `sha256:${'1'.repeat(64)}` }, /no image sha256:1+ in this chat/);
  await err({ action: 'calibrate', image: 'cat.png' }, /must be sha256:/);
});

test('trace counts every master\'s paths, since addPath and deletePath run in all of them', async () => {
  const { session, att, tools } = await setup();
  await tools.dispatch(session, 'reference', { action: 'calibrate', image: att.ref, glyph: 'M.alt' });
  // A path in the Bold only, as an imported file can have (addPath itself always runs in every master).
  const bold = session.font.glyphs['M.alt'].layers['m-bold'];
  bold.paths.push({ id: 'p9', closed: true, points: [{ id: 'n1', kind: 'node', x: 0, y: 0 }, { id: 'n2', kind: 'node', x: 10, y: 0 }, { id: 'n3', kind: 'node', x: 10, y: 10 }] });
  assert.equal(session.font.glyphs['M.alt'].layers['m-light'].paths.length, 0);
  let r = await tools.dispatch(session, 'reference', { action: 'trace', glyph: 'M.alt' });
  assert.equal(r.isError, true);
  assert.match(String(r.content), /already has paths \(in Bold\)/);
  r = await tools.dispatch(session, 'reference', { action: 'trace', glyph: 'M.alt', replace: true });
  assert.equal(r.isError, true);
  assert.match(String(r.content), /masters hold different paths \(Light: none; Bold: p9\)/);
});

test('a calibration that comes back as a proposal says it waits on the person', async () => {
  const { session, att, tools } = await setup();
  session.font.settings.agent.alwaysPropose.push('addImage');
  const r = await tools.dispatch(session, 'reference', { action: 'calibrate', image: att.ref, glyph: 'n' });
  assert.equal(r.isError, false, String(r.content));
  const out = JSON.parse(/** @type {string} */ (r.content));
  assert.ok(out.applied.proposal, JSON.stringify(out.applied));
  assert.match(out.next, /waiting for the person to accept it/);
});

test('older diff images are dropped past four, down to the newest two; the person\'s images stay, and the thinking after the first change goes', () => {
  const img = { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAAA' } };
  const result = (id) => ({ role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: [{ type: 'text', text: 'IoU' }, img] }] });
  const call = (id) => ({ role: 'assistant', content: [{ type: 'thinking', thinking: '', signature: `s${id}` }, { type: 'tool_use', id, name: 'reference', input: {} }] });
  const four = [{ role: 'user', content: [img, { type: 'text', text: 'trace this' }] }, call('a'), result('a'), call('b'), result('b'), call('c'), result('c'), call('d'), result('d')];
  assert.equal(trimToolImages(four), four, 'four or fewer: the same array back, so the history holds');
  const messages = [...four, call('e'), result('e'), { role: 'assistant', content: [{ type: 'thinking', thinking: '', signature: 'sz' }, { type: 'text', text: 'Closer.' }] }];
  const out = trimToolImages(messages);
  assert.deepEqual(out[0], messages[0], 'the person\'s image stays');
  for (const i of [2, 4, 6]) assert.equal(out[i].content[0].content[1].text, DROPPED_TOOL_IMAGE);
  for (const i of [8, 10]) assert.equal(out[i].content[0].content[1].type, 'image');
  assert.equal(out[1], messages[1], 'thinking before the first change stays, the same message');
  for (const m of out.slice(3)) if (m.role === 'assistant') assert.ok(m.content.every((b) => b.type !== 'thinking'), 'no thinking after the first change');
  assert.equal(out.at(-1).content[0].text, 'Closer.');
  assert.equal(messages[2].content[0].content[1].type, 'image', 'the input is not changed');
  assert.equal(messages[3].content[0].type, 'thinking', 'the input is not changed');
});

test('within a request, a tool image past the cap is left out before it is sent; nothing sent changes', () => {
  const img = { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAAA' } };
  const sent = [{ role: 'user', content: [{ type: 'tool_result', tool_use_id: 'a', content: [img, img] }] }];
  const fresh = [{ type: 'tool_result', tool_use_id: 'b', content: [{ type: 'text', text: 'IoU' }, img, img] }];
  const out = capToolImages(fresh, sent, { max: 3 });
  assert.equal(out[0].content[1].type, 'image');
  assert.equal(out[0].content[2].text, TOOL_IMAGE_LEFT_OUT);
  assert.equal(fresh[0].content[2].type, 'image', 'the input is not changed');
  const text = [{ type: 'tool_result', tool_use_id: 'c', content: 'no image' }];
  assert.equal(capToolImages(text, sent, { max: 0 })[0], text[0]);
});

test('the eval image is the fixture bolt M, and matchesImage fails an outline that does not cover it', async () => {
  const { readFileSync } = await import('node:fs');
  const { assertOne } = await import('../evals/run.mjs');
  const file = new Uint8Array(readFileSync(new URL('../evals/images/bolt-m.png', import.meta.url)));
  assert.deepEqual(file, await renderPNG([BOLT_M], { width: 520, height: 700, k: 0.8, ox: 60, oy: 640 }), 'evals/images/bolt-m.png is rendered from BOLT_M');
  const font = createSampleFont();
  const layer = font.glyphs.n.layers['m-light'];
  const place = { x: -75, y: -75, height: 875 };
  const at = { matchesImage: 'n/Light', image: 'images/bolt-m.png', ...place, minIou: 0.9 };
  assert.match(String(assertOne(at, { font })), /matches images\/bolt-m.png at IoU 0\.\d+, expected at least 0.9/);
  // The fixture's own outline, placed the same way, passes.
  const bolt = { ...layer, paths: [{ id: 'p1', closed: true, points: BOLT_M.map(([x, y], i) => ({ id: `n${i}`, x, y, type: 'line' })) }] };
  font.glyphs.n.layers['m-light'] = bolt;
  assert.equal(assertOne(at, { font }), null);
});

test('score sets the reference style beside the outline facet by facet, and names the facets that are off', async () => {
  const { session, att, tools } = await setup();
  const { vocab } = await import('../src/vocab/index.js');
  const { MATRIX_FACETS } = await import('../src/reference/index.js');
  assert.deepEqual(MATRIX_FACETS.filter((f) => !vocab.get(f)), [], 'every row names a vocabulary concept');
  const call = async (input) => { const r = await tools.dispatch(session, 'reference', input); assert.equal(r.isError, false, String(r.content)); return JSON.parse(/** @type {string} */ (r.content)); };
  await call({ action: 'calibrate', image: att.ref, glyph: 'M.alt' });
  await call({ action: 'trace', glyph: 'M.alt', mode: 'polygon' });
  let m = await call({ action: 'score', glyph: 'M.alt' });
  assert.deepEqual(m.off, [], JSON.stringify(m.rows));
  assert.equal(m.matched, m.scored);
  // Type quality comes first (#339): six rows of the glyph's own outline, and the verdict leads with them.
  assert.deepEqual(m.quality.rows.map((/** @type {any} */ r) => r.check), ['extremes', 'handles', 'smoothness', 'stems', 'nodes', 'notches']);
  assert.match(m.verdict, /^type quality: .*\. Fidelity: /);
  // A node added on a straight edge is over the node budget: the quality rows name it, fidelity is unchanged.
  const path = session.font.glyphs['M.alt'].layers[session.font.masters[0].id].paths[0];
  const [, b] = path.points.filter((/** @type {any} */ p) => p.kind === 'node');
  await runCommand(session, `edit [{"op":"insertNode","glyph":"M.alt","master":"Light","args":{"segment":"s${b.id.slice(1)}","at":{"arc":0.5}}}] -- An extra node`);
  m = await call({ action: 'score', glyph: 'M.alt' });
  assert.ok(m.quality.failing.includes('nodes'), JSON.stringify(m.quality.rows));
  assert.match(m.verdict, /^type quality: .* Fix these before fidelity: nodes at n/);
  await runCommand(session, 'undo');
  m = await call({ action: 'score', glyph: 'M.alt' });
  const stroke = m.rows.find((r) => r.facet === 'design-quality:stroke-width');
  assert.ok(Math.abs(stroke.reference - 100) <= 3 && stroke.match, JSON.stringify(stroke));
  // 15 units bolder all round: the strokes are 30 units thicker, and the matrix says so.
  await runCommand(session, 'edit [{"op":"offsetPaths","glyph":"M.alt","master":"Light","args":{"distance":15}}] -- Too bold');
  m = await call({ action: 'score', glyph: 'M.alt' });
  assert.ok(m.off.includes('design-quality:stroke-width'), JSON.stringify(m.off));
  assert.match(m.verdict, /facets match; off: .*stroke-width/);
  const thick = m.rows.find((r) => r.facet === 'design-quality:stroke-width');
  assert.ok(thick.difference >= 25 && thick.difference <= 35, JSON.stringify(thick));
});

test('score: a facet measurable on one side only is off, ink share is over the shared window, and curves add no corners', async () => {
  const { scoringMatrix } = await import('../src/reference/matrix.js');
  const brief = (gap) => ({ weight: { inkShare: 0.5 }, stroke: { median: 100, thick: 100, thin: 100 }, contrast: 1, slant: 0, letters: [{ width: 50, height: 70 }], corners: { sharpShare: null }, spacing: gap === null ? null : { gapToStem: gap } });
  const m = scoringMatrix(brief(1), brief(null));
  assert.deepEqual(m.off, ['property:spacing'], 'a lost second letter is a difference, not a skipped row');
  assert.match(String(m.rows.find((r) => r.facet === 'design-quality:corner-sharpness').match), /null/, 'unmeasurable on both sides stays out');

  // A heavier drawing: its extra ink shows in the weight row, measured over one window for both.
  const { session, att, tools } = await setup();
  const call = async (input) => { const r = await tools.dispatch(session, 'reference', input); assert.equal(r.isError, false, String(r.content)); return JSON.parse(/** @type {string} */ (r.content)); };
  await call({ action: 'calibrate', image: att.ref, glyph: 'M.alt' });
  await call({ action: 'trace', glyph: 'M.alt', mode: 'polygon' });
  await runCommand(session, 'edit [{"op":"offsetPaths","glyph":"M.alt","master":"Light","args":{"distance":15}}] -- Too bold');
  const heavy = await call({ action: 'score', glyph: 'M.alt' });
  const w = heavy.rows.find((r) => r.facet === 'design-quality:weight');
  assert.equal(w.match, false, JSON.stringify(w));

  // An O traced as curves scores clean: the drawing's corners and slant come from its vector outline.
  const ringSession = createSession({ font: createSampleFont(), glyph: 'n' });
  const shelf = createImageShelf();
  ringSession.useImages(shelf);
  const { ring } = await import('./fixtures/referenceShapes.js');
  const bytes = await renderPNG(ring(), { width: 600, height: 700, k: 0.8, ox: 100, oy: 630 });
  const o = await makeAttachment({ bytes, width: 600, height: 700, name: 'o.png' });
  shelf.keep(o);
  const ocall = async (input) => { const r = await tools.dispatch(ringSession, 'reference', input); assert.equal(r.isError, false, String(r.content)); return JSON.parse(/** @type {string} */ (r.content)); };
  await ocall({ action: 'calibrate', image: o.ref, glyph: 'O.alt' });
  await ocall({ action: 'trace', glyph: 'O.alt' });
  const om = await ocall({ action: 'score', glyph: 'O.alt' });
  assert.deepEqual(om.off, [], JSON.stringify(om.rows));
});

test('an image the chat is sending is the tools\' to use during its own turn (issue #276)', async () => {
  const session = createSession({ font: createSampleFont(), glyph: 'n' });
  const shelf = createImageShelf();
  session.useImages(shelf);
  const bytes = await renderPNG([BOLT_M], { width: 520, height: 700, k: 0.8, ox: 50, oy: 640 });
  const att = await makeAttachment({ bytes, width: 520, height: 700, name: 'bolt.png' });
  const tools = createModelTools(registry);
  const calibrate = () => tools.dispatch(session, 'reference', { action: 'calibrate', image: att.ref, glyph: 'M' });
  // Before the composer hands it over, the tools cannot see it, as the issue reported.
  const before = await calibrate();
  assert.equal(before.isError, true);
  assert.match(String(before.content), /no image sha256:/);
  // The composer holds the images of the message it sends, so calibrate finds one in that turn.
  shelf.hold(att);
  assert.deepEqual(shelf.pending(), {}, 'held, not yet the project\'s');
  assert.deepEqual(shelf.all(), [], 'held, not yet the chat\'s');
  const r = await calibrate();
  assert.equal(r.isError, false, String(r.content));
  assert.equal(session.font.glyphs.M.layers[session.state.master].backgroundImage.image, att.ref);
  assert.equal(Object.keys(shelf.pending([att.hash])).length, 1, 'placed mid-turn, a save writes it');
  // A dropped turn whose image a layer now traces over keeps it, so the canvas draws it and a save writes it.
  shelf.settle([att], { kept: false, used: [att.hash] });
  assert.equal(shelf.get(att.ref), att);
  assert.equal(Object.keys(shelf.pending()).length, 1);
});

test('a dropped turn lets its held images go; a kept one keeps them (issue #276)', async () => {
  const bytes = await renderPNG([BOLT_M], { width: 52, height: 70, k: 0.08, ox: 5, oy: 64 });
  const att = await makeAttachment({ bytes, width: 52, height: 70, name: 'bolt.png' });
  const shelf = createImageShelf();
  shelf.hold(att);
  assert.equal(shelf.get(att.ref), att);
  shelf.settle([att], { kept: false, used: [] });
  assert.equal(shelf.get(att.ref), null, 'nothing a later turn or a replayed script could place');
  assert.deepEqual(shelf.all(), []);
  assert.deepEqual(shelf.pending([att.hash]), {});
  shelf.hold(att);
  shelf.settle([att], { kept: true });
  assert.deepEqual(shelf.all(), [att]);
  assert.equal(Object.keys(shelf.pending()).length, 1);
  // An image the open project already has on disk is not held again.
  const disk = createImageShelf();
  await disk.loaded([[`attachments/${att.hash}.png`, bytes]]);
  disk.hold(att);
  disk.settle([att], { kept: false });
  assert.equal(disk.get(att.ref).name, `attachments/${att.hash}.png`, 'still the project\'s own copy');
});
