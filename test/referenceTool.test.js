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
import { encodeRGBPNG } from '../src/reference/png.js';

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

test('a replayed trace starts from the counters its "# seq" line gives (#1034)', async () => {
  const { session, att, tools } = await setup();
  await tools.dispatch(session, 'reference', { action: 'calibrate', image: att.ref, glyph: 'M.alt' });
  const line = tools.cliLine('reference', { action: 'trace', glyph: 'M.alt', mode: 'polygon' });
  await runCommand(session, '# seq {"M.alt":{"m-light":40,"m-bold":40}}', { replay: true });
  await runCommand(session, line, { replay: true });
  for (const m of ['m-light', 'm-bold']) assert.ok(session.font.glyphs['M.alt'].layers[m].paths.every((p) => Number(p.id.slice(1)) >= 40), m);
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

// Issue #499: a hatched letter comes back as its envelope with a live hatch, and compare judges the
// letterform without the lines and reports the lines beside it.
const HATCHED_O = 'images/hatched-o.png';
async function hatchedSetup(file = HATCHED_O) {
  const { readFileSync } = await import('node:fs');
  const session = createSession({ font: createSampleFont(), glyph: 'n' });
  const shelf = createImageShelf();
  session.useImages(shelf);
  const att = await makeAttachment({ bytes: new Uint8Array(readFileSync(new URL(`../evals/${file}`, import.meta.url))), width: 0, height: 0, name: file });
  shelf.keep(att);
  const tools = createModelTools(registry);
  const call = async (/** @type {any} */ input) => {
    const r = await tools.dispatch(session, 'reference', input);
    assert.equal(r.isError, false, String(r.content));
    const text = Array.isArray(r.content) ? r.content.filter((b) => b.type === 'text').map((b) => b.text).join('\n') : r.content;
    return JSON.parse(/** @type {string} */ (text));
  };
  return { session, att, call };
}

test('a tight loop the trace reads as an inline is traced again as drawn, as the result advises (#537)', async () => {
  const { session, att, call } = await hatchedSetup('images/tight-l.png');
  await call({ action: 'calibrate', image: att.ref, glyph: 'l.script', baseline: 300, top: 30, height: 700 });
  const drawn = () => session.font.glyphs['l.script'].layers['m-light'];
  const first = await call({ action: 'trace', glyph: 'l.script' });
  assert.ok(first.inline);
  assert.match(first.next, /trace it again with asDrawn and replace/);
  assert.deepEqual([drawn().paths.length, drawn().treatments.length], [1, 1]);
  const again = await call({ action: 'trace', glyph: 'l.script', asDrawn: true, replace: true });
  assert.equal(again.inline, undefined);
  assert.doesNotMatch(again.next, /asDrawn/);
  assert.deepEqual([drawn().paths.length, drawn().treatments?.length ?? 0], [2, 0]);
  assert.ok((await call({ action: 'compare', glyph: 'l.script', asDrawn: true })).pass);
});

test('hatch (#499): trace attaches the lines as a live hatch in the same edit, and says whether it drew', async () => {
  const { session, att, call } = await hatchedSetup();
  await call({ action: 'calibrate', image: att.ref, glyph: 'O.hatch', left: 50 });
  const t = await call({ action: 'trace', glyph: 'O.hatch' });
  assert.equal(t.lineFill.fontAngle, 30);
  assert.ok(Math.abs(t.lineFill.pitch - 8 * 7 / 3) < 0.05 * 8 * 7 / 3, `pitch ${t.lineFill.pitch}`);
  assert.ok(t.lineFill.stem > 0);
  assert.deepEqual({ drawn: t.fill.drawn, dropped: t.fill.dropped <= 4 }, { drawn: true, dropped: true }, JSON.stringify(t.fill));
  assert.ok(t.fill.lineCount > 30, JSON.stringify(t.fill));
  for (const m of session.font.masters) {
    const layer = session.font.glyphs['O.hatch'].layers[m.id];
    assert.equal(layer.paths.length, 2, `${m.name}: the envelope's outer and counter`);
    const [h] = layer.treatments;
    assert.deepEqual({ type: h.type, target: h.target, pattern: h.params.pattern, angle: h.params.angle }, { type: 'fillLines', target: { shape: '*' }, pattern: 'hatch', angle: 30 });
    // The step and weight are in stems, the ratio of the measured pitch and weight to the traced stem.
    assert.equal(h.params.step, `${Math.round((t.lineFill.pitch / t.lineFill.stem) * 1000) / 1000}stem`);
    assert.equal(h.params.weight, `${Math.round((t.lineFill.weight / t.lineFill.stem) * 1000) / 1000}stem`);
  }
  // The treatment resolves its stems against the same stroke-width rule on the same traced paths.
  const { liveLayer, treatmentEnv } = await import('../src/treatments/index.js');
  const m0 = session.font.masters[0];
  const drawn = liveLayer(session.font.glyphs['O.hatch'].layers[m0.id], treatmentEnv(session.font, m0.id)).applied[0];
  assert.ok(Math.abs(drawn.stem - t.lineFill.stem) <= 0.1, `the treatment's stem ${drawn.stem} against the reader's ${t.lineFill.stem}`);
  // One undo step takes back the paths and the hatch together, and no step removed overlap.
  const steps = session.state.log.findLast((/** @type {any} */ e) => e.tool === 'edit').steps;
  assert.ok(!steps.some((/** @type {any} */ s) => s.op === 'removeOverlap'), 'a step the model can reach never removes overlap (PR 536)');
  assert.equal(steps.filter((/** @type {any} */ s) => s.op === 'attachTreatment').length, 1);

  // Compare judges the letterform alone and reports the lines against the reference's.
  const c = await call({ action: 'compare', glyph: 'O.hatch' });
  assert.ok(c.pass && c.iou >= 0.95, `IoU ${c.iou} on the envelope`);
  assert.equal(c.fill.drawn, true);
  assert.ok(c.fill.match && c.fill.angleOff <= 3 && c.fill.stepOff <= 0.1, JSON.stringify(c.fill));
  const sc = await call({ action: 'score', glyph: 'O.hatch' });
  assert.equal(sc.fill.drawn, true, 'score carries the same block');
  // With the lines drawn the outline is many strips, which would fail an IoU against the envelope:
  // compare as drawn judges them, and the hatch is off once its angle is wrong.
  const id = session.font.glyphs['O.hatch'].layers[session.font.masters[0].id].treatments[0].id;
  await runCommand(session, `tune O.hatch/${id} --angle 60`);
  const off = await call({ action: 'compare', glyph: 'O.hatch' });
  assert.ok(off.pass, 'the letterform still passes');
  assert.ok(!off.fill.match && off.fill.angleOff === 30, JSON.stringify(off.fill));
  assert.match(off.next, /tune --angle 30/);
  // A hatch too fine to draw (past the line cap) is placed but not drawn, and compare says to tune
  // it rather than attach another. Tune refuses such a step, so it is set on the placement as a
  // later change to the outline or an older file would leave it.
  for (const m of session.font.masters) Object.assign(session.font.glyphs['O.hatch'].layers[m.id].treatments[0].params, { angle: 30, step: 4, weight: 1 });
  const fine = await call({ action: 'compare', glyph: 'O.hatch' });
  assert.deepEqual({ drawn: fine.fill.drawn, placed: fine.fill.placed }, { drawn: false, placed: id }, JSON.stringify(fine.fill));
  assert.match(fine.next, new RegExp(`placed but not drawn.*tune ${id}`));
  // Without the hatch, the lines are missing and compare says so.
  await runCommand(session, `edit [{"op":"detachTreatment","glyph":"O.hatch","args":{"ids":["${id}"]}}] -- No lines`);
  const bare = await call({ action: 'compare', glyph: 'O.hatch' });
  assert.equal(bare.fill.drawn, false);
  assert.match(bare.next, /the lines are missing/);
});

test('hatch (#499): a trace held as a proposal still reports whether its hatch draws', async () => {
  const { session, att, call } = await hatchedSetup();
  await call({ action: 'calibrate', image: att.ref, glyph: 'O.hatch', left: 50 });
  session.font.settings.agent.alwaysPropose.push('attachTreatment');
  const t = await call({ action: 'trace', glyph: 'O.hatch' });
  assert.ok(t.applied.proposal, JSON.stringify(t.applied));
  assert.equal(t.fill.drawn, true, JSON.stringify(t.fill));
  assert.match(t.next, /proposal/);
});

test('hatch (#499): the oblique ink scan passes the right lines and fails a solid shape, a skipped line, a mirrored angle and heavy lines', async () => {
  const { assertOne } = await import('../evals/run.mjs');
  // Strips at `angle`, `step` apart and `weight` thick, centred on (300, 300), 400 units long.
  const strips = (/** @type {number} */ angle, /** @type {number} */ step, /** @type {number} */ weight, /** @type {number[]} */ js) => js.map((j, i) => {
    const t = (angle * Math.PI) / 180, d = { x: Math.cos(t), y: Math.sin(t) }, n = { x: -d.y, y: d.x };
    const c = { x: 300 + n.x * j * step, y: 300 + n.y * j * step };
    const corner = (/** @type {number} */ a, /** @type {number} */ b) => ({ x: c.x + d.x * a + n.x * b, y: c.y + d.y * a + n.y * b });
    return { id: `p${i}`, closed: true, points: [corner(-200, -weight / 2), corner(200, -weight / 2), corner(200, weight / 2), corner(-200, weight / 2)].map((p, k) => ({ id: `n${i * 4 + k}`, ...p, kind: 'node' })) };
  });
  const lines = [-4, -3, -2, -1, 0, 1, 2, 3, 4];
  const scan = { ink: 'n/Light', angle: 120, through: [300, 300], runs: [8, 10], widths: 7, gaps: 11.7, relativeTolerance: 0.15 };
  const graded = (/** @type {any[]} */ paths) => {
    const font = createSampleFont();
    font.glyphs.n.layers['m-light'] = { ...font.glyphs.n.layers['m-light'], paths, treatments: [] };
    return assertOne(scan, { font });
  };
  assert.equal(graded(strips(30, 18.7, 7, lines)), null, 'the right lines pass');
  assert.match(String(graded(strips(30, 200, 170, [0]))), /has 1 runs of ink/, 'a solid shape fails');
  assert.match(String(graded(strips(30, 18.7, 7, lines.filter((j) => j % 2 === 0)))), /runs of ink|gaps/, 'a hatch missing every other line fails');
  assert.match(String(graded(strips(150, 18.7, 7, lines))), /widths|gaps/, 'lines at the mirrored angle (gaps doubled) fail');
  assert.match(String(graded(strips(30, 18.7, 8.4, lines))), /widths/, 'lines 20% too heavy fail');
  assert.match(String(assertOne({ ...scan, through: undefined }, { font: createSampleFont() })), /needs through/);
  // One width or gap for every run fails when there is no run, or no gap, to hold it to. The keys
  // are left out, not set to undefined, so each check reaches the guard it names.
  const { runs: _r, widths: _w, gaps: _g, ...bare } = scan;
  const looseGraded = (/** @type {any[]} */ paths, /** @type {any} */ check) => {
    const font = createSampleFont();
    font.glyphs.n.layers['m-light'] = { ...font.glyphs.n.layers['m-light'], paths, treatments: [] };
    return assertOne(check, { font });
  };
  assert.match(String(looseGraded([], { ...bare, widths: 7 })), /widths \[\], expected each 7/, 'an empty layer fails widths: 7');
  assert.match(String(looseGraded([], { ...bare, gaps: 11.7 })), /gaps \[\], expected each 11\.7/, 'an empty layer fails gaps: 11.7');
  assert.match(String(looseGraded(strips(30, 18.7, 7, [0]), { ...bare, gaps: 11.7 })), /gaps \[\], expected each 11\.7/, 'one run fails a single-number gaps');
});

test('inkRunsAlong scans the way its angle turns: a strip at 20° read along 110° and along 70° (review of PR 548)', async () => {
  const { inkRunsAlong } = await import('../src/measure/ink.js');
  // A strip 7 wide whose centre line runs at 20° through the origin, counterclockwise, y up.
  const t = (20 * Math.PI) / 180, d = { x: Math.cos(t), y: Math.sin(t) }, n = { x: -d.y, y: d.x };
  const at = (/** @type {string} */ id, /** @type {number} */ s, /** @type {number} */ o) => ({ id, x: d.x * s + n.x * o, y: d.y * s + n.y * o, kind: 'node' });
  const layer = { paths: [{ id: 'p1', closed: true, points: [at('n1', -500, -3.5), at('n2', 500, -3.5), at('n3', 500, 3.5), at('n4', -500, 3.5)] }] };
  // At right angles to it (110°) the scan crosses it once, 7 wide, centred on the origin.
  const across = inkRunsAlong(/** @type {any} */ (layer), { angle: 110, through: [0, 0] });
  assert.equal(across.length, 1);
  assert.ok(Math.abs(across[0][0] + 3.5) < 1e-6 && Math.abs(across[0][1] - 3.5) < 1e-6, JSON.stringify(across));
  // At 70° the scan meets it at 50° to it, so the run is 7 / sin 50° long; mirrored (−70°, the
  // wrong turn) it would meet it at 90° and read 7.
  const slant = inkRunsAlong(/** @type {any} */ (layer), { angle: 70, through: [0, 0] });
  const want = 7 / Math.sin((50 * Math.PI) / 180);
  assert.equal(slant.length, 1);
  assert.ok(Math.abs(slant[0][1] - slant[0][0] - want) < 1e-6, `${JSON.stringify(slant)}, expected ${want} long`);
});

// Issue #549: lines that follow the letter's form are counted across its strokes and come back as live flow lines.
async function linedSetup(/** @type {any} */ shape) {
  const { linedC, linedLetter } = await import('./fixtures/referenceShapes.js');
  const { encodePalettePNG } = await import('../src/reference/png.js');
  const c = typeof shape === 'string' ? linedLetter(/** @type {any} */ (shape)) : linedC(shape);
  if (shape.foot) c.mask.fill(0, shape.foot * c.width);
  const session = createSession({ font: createSampleFont(), glyph: 'n' });
  const shelf = createImageShelf();
  session.useImages(shelf);
  const att = await makeAttachment({ bytes: await encodePalettePNG(c.width, c.height, c.mask, [[255, 255, 255], [0, 0, 0]]), width: c.width, height: c.height, name: 'c.png' });
  shelf.keep(att);
  const call = async (/** @type {any} */ input) => { const r = await session.tools.reference(input); return r.toolContent ?? r; };
  await call({ action: 'calibrate', image: att.ref, glyph: 'C.line', left: 50 });
  return { c, session, call };
}

test('lines that follow the form (#549): the reader counts them, and the letter it gives has its lines where the drawing has them', async () => {
  const { linedC } = await import('./fixtures/referenceShapes.js');
  const { lineFillOf } = await import('../src/reference/linefill.js');
  for (const shape of [{}, { open: 0 }, { open: 20 }, { open: 66 }, { outer: 160, inner: 100, lines: 7, weight: 3.8 }, { outer: 120, inner: 80, lines: 5, weight: 3.6 }, { outer: 180, inner: 120, lines: 10, weight: 2.8 }]) {
    const { lines = 6, weight = 3.2, outer = 150, inner = 102 } = /** @type {any} */ (shape);
    const c = linedC(shape), r = lineFillOf(c.mask, c.width, c.height), at = JSON.stringify(shape);
    assert.equal(r.along?.count, lines, at);
    assert.ok(Math.abs(r.along.weight - weight) <= 0.7 && Math.abs(r.along.pitch - (outer - inner) / lines) <= 0.7, `${at}: ${JSON.stringify(r.along)}`);
    let both = 0, either = 0;
    for (let p = 0; p < c.solid.length; p++) { if (c.solid[p] && r.envelope?.[p]) both++; if (c.solid[p] || r.envelope?.[p]) either++; }
    assert.ok(both / either > 0.98, `${at}: the letter matches at ${both / either}`);
  }
  // Arcs whose number changes round the letter have no one count.
  const a = linedC({ open: 0 }), b = linedC({ open: 0, lines: 8, weight: 2.6 });
  const mixed = a.mask.map((v, p) => (p % a.width < a.width / 2 ? v : b.mask[p]));
  const m = lineFillOf(mixed, a.width, a.height);
  assert.deepEqual([m.lineFill, m.direction?.mode, m.along], [true, 'follows-form', null]);
});

test('lines that follow the form (#549): trace and strokes attach them live, and compare counts them', async () => {
  for (const action of ['trace', 'strokes']) {
    const { session, call } = await linedSetup({});
    const t = await call({ action, glyph: 'C.line', asDrawn: false });
    assert.deepEqual(t.fill, { drawn: true, lines: 6 }, action);
    assert.equal(t.fillNote, undefined);
    const units = 700 / 300; // the C is 300 px tall, placed 700 units tall
    assert.ok(Math.abs(t.lineFill.weight - 3.2 * units) < units / 2 && Math.abs(t.lineFill.pitch - 8 * units) < units / 2, JSON.stringify(t.lineFill));
    for (const m of session.font.masters) {
      const [f] = session.font.glyphs['C.line'].layers[m.id].treatments;
      assert.deepEqual({ type: f.type, target: f.target, pattern: f.params.pattern, count: f.params.count }, { type: 'fillLines', target: { shape: '*' }, pattern: 'flow', count: 6 });
      assert.match(String(f.params.weight), /^0\.\d+stem$/);
    }
    const c = await call({ action: 'compare', glyph: 'C.line' });
    assert.ok(c.pass && c.fill.drawn && c.fill.match, JSON.stringify(c));
    assert.ok(Math.abs(c.fill.weight - c.fill.reference.weight) < 0.1 * c.fill.reference.weight, JSON.stringify(c.fill));
  }
  const { session, call } = await linedSetup({});
  await call({ action: 'trace', glyph: 'C.line' });
  const id = session.font.glyphs['C.line'].layers[session.font.masters[0].id].treatments[0].id;
  await runCommand(session, `tune C.line/${id} --count 4`);
  const off = await call({ action: 'compare', glyph: 'C.line' });
  assert.deepEqual([off.pass, off.fill.lines, off.fill.match], [true, 4, false]);
  assert.match(off.next, /tune --count 6/);
  await runCommand(session, `tune C.line/${id} --count 6`);
  await runCommand(session, `tune C.line/${id} --weight 12`);
  const heavy = await call({ action: 'compare', glyph: 'C.line' });
  assert.deepEqual([heavy.fill.lines, heavy.fill.match], [6, false]);
  assert.match(heavy.next, /tune --weight 0\.\d+stem/);
  for (const m of session.font.masters) Object.assign(session.font.glyphs['C.line'].layers[m.id].treatments[0].params, { count: 30 });
  const thick = await call({ action: 'compare', glyph: 'C.line' });
  assert.deepEqual([thick.fill.drawn, thick.fill.placed], [false, id]);
  assert.match(thick.next, /placed but not drawn/);
  await runCommand(session, `edit [{"op":"detachTreatment","glyph":"C.line","args":{"ids":["${id}"]}}] -- No lines`);
  const bare = await call({ action: 'compare', glyph: 'C.line' });
  assert.equal(bare.fill.drawn, false);
  assert.match(bare.next, /pattern flow and count 6/);
});

test('lines that follow the form (#549): on a letter with contrast the lines keep the weight read', async () => {
  const { call } = await linedSetup({ outer: 190, inner: 120, contrast: 30, lines: 7, weight: 5.2 });
  const t = await call({ action: 'trace', glyph: 'C.line' });
  assert.deepEqual(t.fill, { drawn: true, lines: 7 });
  const c = await call({ action: 'compare', glyph: 'C.line' });
  assert.ok(c.fill.match && c.fill.weightOff < 0.02, JSON.stringify([t.lineFill, c.fill]));
});

test('lines that follow the form (#549): an image cropped to the ink reads as one with paper round it', async () => {
  const { linedC } = await import('./fixtures/referenceShapes.js');
  const { silhouetteOf } = await import('../src/reference/index.js');
  const c = linedC({});
  let x0 = c.width, x1 = 0, y0 = c.height, y1 = 0;
  for (let p = 0; p < c.mask.length; p++) if (c.mask[p]) { const x = p % c.width, y = (p - x) / c.width; x0 = Math.min(x0, x); x1 = Math.max(x1, x + 1); y0 = Math.min(y0, y); y1 = Math.max(y1, y + 1); }
  const k = silhouetteOf(/** @type {any} */ ({ width: c.width, height: c.height, mask: c.mask }), { x0, y0, x1, y1 }, 1);
  let both = 0, either = 0;
  for (let p = 0; p < c.solid.length; p++) { if (c.solid[p] && k.ref.mask[p]) both++; if (c.solid[p] || k.ref.mask[p]) either++; }
  assert.ok(both / either > 0.985, `the letter matches at ${both / either}`);
});

/** A glyph of the sample font filled with eight flow lines and drawn at 8 px a line, with the letter they fill. @param {string} glyph @param {number} units a line's share of the stroke */
async function linedSample(glyph, units) {
  const { fillPolygons } = await import('../src/reference/raster.js');
  const { liveLayer, treatmentEnv } = await import('../src/treatments/index.js');
  const { flattenPath } = await import('../src/core/model.js');
  const from = createSession({ font: createSampleFont(), glyph }), m = from.font.masters[0].id;
  from.tools.edit([{ op: 'attachTreatment', glyph, args: { type: 'fillLines', target: { shape: '*' }, params: { pattern: 'flow', count: 8, weight: 0.4 * units } } }], { why: 'Test', glyph });
  const layer = from.font.glyphs[glyph].layers[m], k = 8 / units, width = Math.ceil(760 * k), height = Math.ceil(860 * k);
  const fill = (/** @type {any[]} */ paths) => fillPolygons(paths.map((p) => flattenPath(p, 12).map((q) => ({ x: (q.x + 70) * k, y: (780 - q.y) * k }))), width, height);
  return { width, height, mask: fill(liveLayer(layer, treatmentEnv(from.font, m)).layer.paths), solid: fill(layer.paths) };
}

test('lines that follow the form (#549): strokes that cross are joined, so the lines draw', async () => {
  const { encodePalettePNG } = await import('../src/reference/png.js');
  const { width, height, mask } = await linedSample('v', 5);
  const session = createSession({ font: createSampleFont(), glyph: 'n' }), shelf = createImageShelf();
  session.useImages(shelf);
  const att = await makeAttachment({ bytes: await encodePalettePNG(width, height, mask, [[255, 255, 255], [0, 0, 0]]), width, height, name: 'v.png' });
  shelf.keep(att);
  await session.tools.reference({ action: 'calibrate', image: att.ref, glyph: 'v.line' });
  const t = await session.tools.reference({ action: 'strokes', glyph: 'v.line', asDrawn: false });
  assert.ok(t.count > 1, 'two strokes or more');
  assert.deepEqual(t.fill, { drawn: true, lines: 8 });
});

test('lines that follow the form (#549): the joints they leave open are filled, and an opening between two ends is not', async () => {
  const { linedC, linedLetter, linedA } = await import('./fixtures/referenceShapes.js');
  const { lineFillOf } = await import('../src/reference/linefill.js');
  const { partsOf } = await import('../src/reference/bitmap.js');
  const match = (/** @type {Uint8Array} */ a, /** @type {Uint8Array} */ b) => { let both = 0, either = 0; for (let p = 0; p < a.length; p++) { if (a[p] && b[p]) both++; if (a[p] || b[p]) either++; } return both / either; };
  for (const name of /** @type {const} */ (['T', 'H', 'plus'])) {
    const l = linedLetter(name), r = lineFillOf(l.mask, l.width, l.height), envelope = /** @type {Uint8Array} */ (r.envelope);
    assert.equal(r.along?.count, 6, name);
    assert.equal(partsOf(envelope, l.width, l.height).parts.length, 1, `${name} is one piece`);
    assert.ok(match(envelope, l.solid) > 0.95, `${name}: ${match(envelope, l.solid)}`);
  }
  // An n's arch leaves its stem at a slant; ends that do not face each other would fill too far.
  const n = await linedSample('n', 5), inside = /** @type {Uint8Array} */ (lineFillOf(n.mask, n.width, n.height).envelope);
  assert.ok(match(inside, n.solid) > 0.99, `n: ${match(inside, n.solid)}`);
  // An A's stroke ends touch at their corners, and are still told apart.
  const a = linedA(), filled = /** @type {Uint8Array} */ (lineFillOf(a.mask, a.width, a.height).envelope);
  assert.equal(partsOf(filled, a.width, a.height).parts.length, 1, 'the A is one piece');
  assert.ok(match(filled, a.solid) > 0.97, `A: ${match(filled, a.solid)}`);
  // A nearly closed C whose lower end is uneven: its outer lines stop 16 px before the inner ones.
  const u = linedC({ open: 12 });
  for (const m of [u.mask, u.solid]) for (let p = 0; p < m.length; p++) {
    const dx = (p % u.width) + 0.5 - u.width / 2, dy = Math.floor(p / u.width) + 0.5 - u.height / 2, r = Math.hypot(dx, dy);
    if (dx > 0 && dy > 0 && r > 126 && (Math.atan2(dy, dx) - (12 * Math.PI) / 180) * r < 16) m[p] = 0;
  }
  const open = match(/** @type {Uint8Array} */ (lineFillOf(u.mask, u.width, u.height).envelope), u.solid);
  assert.ok(open > 0.98, `the uneven C stays open: ${open}`);
  // A nearly closed C whose lines end raggedly: the odd bits of edge between them are no third end.
  const g = linedC({ open: 10, outer: 120, inner: 80, lines: 5, weight: 3.6 }), ragged = g.mask.slice();
  for (let p = 0; p < ragged.length; p++) {
    const dx = (p % g.width) - g.width / 2, dy = Math.floor(p / g.width) - g.height / 2, r = Math.hypot(dx, dy);
    if ((Math.abs(Math.atan2(dy, dx)) - Math.PI / 18) * r < (Math.floor(r / 8) * 37 + 75 * 13 + (dy > 0 ? 5 : 0)) % 20) ragged[p] = 0;
  }
  const still = match(/** @type {Uint8Array} */ (lineFillOf(ragged, g.width, g.height).envelope), g.solid);
  assert.ok(still > 0.96, `the ragged C stays open: ${still}`);
  // A T whose stem starts two strokes below its bar: three ends face one another, too far apart to be a joint.
  const t = linedLetter('T');
  t.mask.fill(0, 76 * t.width, 170 * t.width);
  assert.ok(partsOf(/** @type {Uint8Array} */ (lineFillOf(t.mask, t.width, t.height).envelope), t.width, t.height).parts.length > 1, 'the far stem stays apart');
  // An L's two ends and a nearly closed C's: two ends only, so nothing is filled between them.
  const l = linedLetter('L'), c = linedC({ open: 10 });
  assert.equal(partsOf(/** @type {Uint8Array} */ (lineFillOf(l.mask, l.width, l.height).envelope), l.width, l.height).parts.length, 2);
  assert.ok(match(/** @type {Uint8Array} */ (lineFillOf(c.mask, c.width, c.height).envelope), c.solid) > 0.98);
});

test('lines that follow the form (#549): a letter with joints comes back whole, with its lines on the ink', async () => {
  for (const [name, action] of [['T', 'trace'], ['H', 'trace'], ['plus', 'trace'], ['T', 'strokes'], ['H', 'strokes']]) {
    const { call } = await linedSetup(name);
    const t = await call({ action, glyph: 'C.line', asDrawn: false });
    assert.deepEqual(t.fill, { drawn: true, lines: 6 }, `${name} ${action}`);
    const c = await call({ action: 'compare', glyph: 'C.line' });
    assert.ok(c.pass && c.fill.match, `${name} ${action}: ${JSON.stringify(c.fill)} at ${c.iou}`);
  }
});

test('lines that follow the form (#549): where flow lines are refused, the next step names what tunes them', async () => {
  // An O cut off near its foot is too thin there for its lines.
  const { call } = await linedSetup({ open: 0, foot: 290 });
  const t = await call({ action: 'trace', glyph: 'C.line' });
  assert.deepEqual([t.fill.drawn, t.fill.lines], [false, 0]);
  assert.match(t.next, /tune --count, --weight/);
});

/** An H, 300 x 360 pixels, whose 60-pixel stems carry a 10-pixel channel, with a bar of the given thickness. @param {number} bar */
async function inlineH(bar) {
  const W = 300, H = 360, ink = [[40, 30, 100, 330], [200, 30, 260, 330], [100, 175, 200, 175 + bar]], paper = [[65, 55, 75, 305], [225, 55, 235, 305]];
  const has = (/** @type {number[][]} */ boxes, /** @type {number} */ x, /** @type {number} */ y) => boxes.some((b) => x >= b[0] && x < b[2] && y >= b[1] && y < b[3]);
  const rgb = new Uint8Array(W * H * 3).fill(255);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (has(ink, x, y) && !has(paper, x, y)) rgb.fill(0, (y * W + x) * 3, (y * W + x) * 3 + 3);
  const session = createSession({ font: createSampleFont(), glyph: 'n' }), shelf = createImageShelf();
  session.useImages(shelf);
  const att = await makeAttachment({ bytes: await encodeRGBPNG(W, H, rgb), width: W, height: H, name: 'h.png' });
  shelf.keep(att);
  const call = async (/** @type {any} */ input) => /** @type {any} */ (await session.tools.reference(input));
  await call({ action: 'calibrate', image: att.ref, glyph: 'H.inline', height: 700, left: 0 });
  return { session, call };
}

test('strokes and trace say whether the inline they attach draws, and why not (#537)', async () => {
  for (const action of ['strokes', 'trace']) {
    // A 12-pixel bar is too thin for a channel as wide as the stems'.
    const thin = await inlineH(12), r = await thin.call({ action, glyph: 'H.inline' });
    assert.ok(r.inline, `${action} reads the inline`);
    assert.equal(r.channel.drawn, false);
    for (const m of ['Light', 'Bold']) assert.match(r.channel.reason, new RegExp(`${m}: the stroke near .* is too thin for an inline`));
    assert.match(r.next, /^the inline did not draw \(Light: .*\); if it is too thin, folds or comes too close, tune it \(width, endWall\); if its strokes cannot be followed, detach it; then compare/);
    assert.equal(/trace it again with asDrawn and replace$/.test(r.next), action === 'trace', r.next);
    const thick = await inlineH(45), ok = await thick.call({ action, glyph: 'H.inline' });
    assert.deepEqual(ok.channel, { drawn: true });
    assert.doesNotMatch(ok.next, /did not draw/);
  }
  // While the drawing waits for the person, the proposal's glyph is judged.
  const held = await inlineH(12);
  held.session.font.settings.agent.alwaysPropose.push('attachTreatment');
  const w = JSON.parse(String((await createModelTools(registry).dispatch(held.session, 'reference', { action: 'trace', glyph: 'H.inline' })).content));
  assert.ok(w.applied.proposal, 'the drawing waits');
  assert.equal(held.session.font.glyphs['H.inline'].layers['m-light'].paths.length, 0, 'nothing is drawn yet');
  assert.match(w.channel.reason, /too thin for an inline/);
});

test('compare and score name an inline the drawing lacks (#537)', async () => {
  const { session, call } = await inlineH(45);
  // The letter drawn solid: its three strokes without the channel.
  const solid = [[[0, 0], [140, 0], [140, 700], [0, 700]], [[373, 0], [513, 0], [513, 700], [373, 700]], [[120, 257], [393, 257], [393, 362], [120, 362]]];
  session.tools.edit(solid.map((points) => ({ op: 'addPath', glyph: 'H.inline', args: { points, closed: true } })), { why: 'A solid H', glyph: 'H.inline' });
  const hint = /looks like it has an inline, a channel about 2[234](\.\d)? units wide .* if its strokes are solid, apply inline at that width$/;
  const c = await call({ action: 'compare', glyph: 'H.inline' }), r = c.toolContent ?? c;
  assert.equal(r.pass, false);
  assert.equal(r.inline.channels > 0, true);
  assert.match(r.inline.note, /compared as drawn/);
  assert.match(r.next, hint);
  assert.match((await call({ action: 'score', glyph: 'H.inline' })).verdict, hint);
  // Read as drawn, the image has no inline to name.
  const asDrawn = await call({ action: 'compare', glyph: 'H.inline', asDrawn: true }), d = asDrawn.toolContent ?? asDrawn;
  assert.deepEqual([d.inline, d.next, d.iou], [undefined, undefined, r.iou]);
  // Another treatment is no inline.
  await session.tools.apply('inkTrap', 'H.inline / all >> corner[concave]', { depth: 5 });
  assert.ok(session.font.glyphs['H.inline'].layers['m-light'].treatments.length);
  const trapped = await call({ action: 'compare', glyph: 'H.inline' });
  assert.match((trapped.toolContent ?? trapped).next, hint);
  // A channel drawn as outlines passes as it is: there is nothing to apply.
  const channel = [58, 432].map((x) => [[x, 58], [x, 642], [x + 23, 642], [x + 23, 58]]);
  session.tools.edit(channel.map((points) => ({ op: 'addPath', glyph: 'H.inline', args: { points, closed: true } })), { why: 'The channel as outlines', glyph: 'H.inline' });
  const cut = await call({ action: 'compare', glyph: 'H.inline' }), o = cut.toolContent ?? cut;
  assert.deepEqual([o.pass, o.next], [true, undefined], `IoU ${o.iou}`);
  assert.match((await call({ action: 'score', glyph: 'H.inline' })).verdict, /Fidelity: all \d+ measured facets match$/);
  // With the inline live, the numbers pass and nothing is left to say.
  await call({ action: 'trace', glyph: 'H.inline', replace: true });
  const live = await call({ action: 'compare', glyph: 'H.inline' }), l = live.toolContent ?? live;
  assert.deepEqual([l.pass, l.next], [true, undefined], `IoU ${l.iou}`);
  assert.doesNotMatch((await call({ action: 'score', glyph: 'H.inline' })).verdict, /Inline:/);
  // Detached, the channel is missed again.
  const id = session.font.glyphs['H.inline'].layers['m-light'].treatments[0].id;
  session.tools.edit([{ op: 'detachTreatment', glyph: 'H.inline', args: { ids: [id] } }], { why: 'Solid again', glyph: 'H.inline' });
  const off = await call({ action: 'compare', glyph: 'H.inline' });
  assert.match((off.toolContent ?? off).next, hint);
});

test('trace with replace takes the cuts on nodes with the paths they sat on, so check has none to report (#537)', async () => {
  const { session, call } = await inlineH(45);
  const on = () => (session.font.glyphs['H.inline'].layers['m-light'].treatments ?? []).map((/** @type {any} */ t) => `${t.type} ${Object.keys(t.target)[0]}`);
  session.tools.edit([{ op: 'addPath', glyph: 'H.inline', args: { points: [[0, 0], [100, 0], [100, 700], [0, 700]], closed: true } }], { why: 'A bar', glyph: 'H.inline' });
  await session.tools.apply('roundCorner', 'H.inline / all >> corner', { radius: 20 });
  const rounded = on();
  assert.deepEqual([...new Set(rounded)], ['roundCorner node']);
  await call({ action: 'trace', glyph: 'H.inline', replace: true });
  assert.deepEqual(on(), ['inline shape'], 'only the inline read from the image is left');
  const { warnings } = await session.tools.check('H.inline');
  assert.deepEqual(warnings.filter((/** @type {any} */ w) => w.code === 'treatmentSkipped'), []);
  session.tools.history('undo');
  assert.deepEqual(on(), rounded, 'one undo brings the cuts back');
});

test('strokes with replace takes a treatment on a junction with the paths it sat on, in one undo step (#537)', async () => {
  const { session, call } = await inlineH(45);
  const types = () => session.font.glyphs['H.inline'].layers['m-light'].treatments?.map((/** @type {any} */ t) => [t.type, Object.keys(t.target)[0]]) ?? [];
  const bar = (/** @type {number[][]} */ points) => ({ op: 'addPath', glyph: 'H.inline', args: { points, closed: true } });
  session.tools.edit([bar([[0, 0], [100, 0], [100, 700], [0, 700]]), bar([[50, 300], [400, 300], [400, 400], [50, 400]])], { why: 'Two bars', glyph: 'H.inline' });
  await session.tools.apply('inkTrap', 'H.inline / all >> corner[concave]', { depth: 20 });
  const trapped = types();
  assert.ok(trapped.length && trapped.every(([type, on]) => type === 'inkTrap' && on === 'junction'), `traps on junctions: ${JSON.stringify(trapped)}`);
  const r = await call({ action: 'strokes', glyph: 'H.inline', replace: true });
  assert.deepEqual(types(), [['inline', 'shape']], 'only the inline read from the image is left');
  assert.deepEqual(r.channel, { drawn: true });
  session.tools.history('undo');
  assert.deepEqual(types(), trapped, 'one undo brings the traps back');
});
