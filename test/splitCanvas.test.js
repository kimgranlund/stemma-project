// The split half as a second editing canvas (docs/design/screen-layout.md, "Split"):
// both halves read one session, so an edit in either shows in both and is one undo
// step; the session commands spell it; and a drag frame that redraws two stages
// stays inside the 4 ms frame budget (W6). The browser smoke (scripts/scenes-smoke.cjs)
// drags on the real page.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSampleFont } from '../src/data/sampleFont.js';
import { createSession } from '../src/agent/session.js';
import { runCommand } from '../src/agent/cli.js';
import { registry } from '../src/kernel/index.js';
import { createView, inHand } from '../src/canvas/view.js';
import { createStage } from '../src/canvas/render.js';
import { drawHalf, fitHalf, followOrigin, holdPresses, keptViewHolds, pressPlace, refitHalf, stillFitted } from '../src/canvas/stageHalf.js';
import { sceneContext, sceneEntryAt, sceneFitBox } from '../src/canvas/sceneContext.js';
import { createSelectTool } from '../src/canvas/selectTool.js';
import { createPenTool } from '../src/canvas/penTool.js';
import { createNavTool } from '../src/canvas/navTool.js';
import { IS_MAC } from '../src/canvas/keymap.js';
import { masterById, findPoint } from '../src/core/model.js';
import { readFileSync } from 'node:fs';
import { editingInView, sceneById, VIEW_PARTS } from '../src/core/scenes.js';

const BUDGET_MS = 4;
const median = (a) => [...a].sort((x, y) => x - y)[a.length >> 1];

// Just enough SVG for createStage and renderFrame: elements that take attributes, children and markup.
function fakeSvg() {
  const doc = { createElementNS: (_ns, tag) => el(tag) };
  function el(tag) {
    return {
      tag, attrs: {}, children: [], dataset: {}, ownerDocument: doc, innerHTML: '', parent: null,
      setAttribute(k, v) { this.attrs[k] = String(v); },
      appendChild(c) { c.parent = this; this.children.push(c); return c; },
      remove() { if (this.parent) this.parent.children.splice(this.parent.children.indexOf(this), 1); },
    };
  }
  globalThis.document = /** @type {any} */ (doc);
  return el('svg');
}

/** A half as drawHalf reads it, with no pointer tools (they need a window). */
function fakeHalf(name, scene) {
  const view = createView();
  const svg = fakeSvg();
  return { name, scene, view, svg, stage: createStage(/** @type {any} */ (svg), { idPrefix: name === 'main' ? '' : `${name}-` }), select: { ui: { marquee: null, triangle: null } }, pen: { overlay: () => null }, measure: { overlay: () => null }, kept: new Map(), lastScene: null, frameMs: 0 };
}

/** What app.js shares between the halves each frame. */
function sharedParts(s, layer = s.layer) {
  return {
    layer, live: s.live(layer).layer, metrics: masterById(s.font, s.state.master).metrics,
    selection: s.state.selection, agentSelection: false, highlight: new Set(), ghost: null, ghostMoved: null, notes: [],
    contextKey: `${s.state.glyph}|${s.state.master}|${s.font.rev}`, tool: 'select', cuts: null, zones: null, background: null,
  };
}

/** Every keyed element a stage holds for an id, with its attributes. */
function nodeAttrs(stage, id) {
  const out = [];
  const walk = (e) => { for (const c of e.children) { if (c.attrs && (c.attrs.cx !== undefined || c.attrs.x !== undefined)) out.push(c.attrs); walk(c); } };
  walk(stage.groups.nodes);
  return { count: out.length, id };
}

test('the split half takes an editing scene; the focused half changes, and Masters opens where you are', async () => {
  const s = createSession({ font: createSampleFont(), glyph: 'n' });
  const r = await runCommand(s, 'scene split masters');
  assert.deepEqual([r.scene, r.split, r.focus], ['letter', 'masters', 'main']);
  assert.ok(editingInView(s.state));
  await runCommand(s, 'scene focus split');
  await runCommand(s, 'scene line "nonv"');
  assert.deepEqual([s.state.scene, s.state.split], ['letter', 'line'], 'the focused split half changes, the main half keeps Letter');
  // Turning the inspector on opens Masters in the focused half; with Masters in a half already, nothing moves.
  s.canvas.setInspect({ on: true });
  assert.deepEqual([s.state.scene, s.state.split], ['letter', 'masters']);
  await runCommand(s, 'scene focus main');
  s.canvas.setInspect(null);
  s.canvas.setInspect({ on: true });
  assert.deepEqual([s.state.scene, s.state.split], ['letter', 'masters'], 'Masters already shows in the split half');
  // The same editing scene in both halves is allowed: a close-up beside the whole glyph.
  await runCommand(s, 'scene split letter');
  assert.deepEqual([s.state.scene, s.state.split], ['letter', 'letter']);
  await runCommand(s, 'scene split off');
  assert.ok(editingInView(s.state));
  await runCommand(s, 'scene proof');
  assert.equal(editingInView(s.state), false);
});

test('two editing halves draw the one model: an edit shows in both and is one undo step', async () => {
  const s = createSession({ font: createSampleFont(), glyph: 'n' });
  await runCommand(s, 'scene split masters');
  const main = fakeHalf('main', () => 'letter');
  const split = fakeHalf('split', () => 'masters');
  for (const h of [main, split]) drawHalf(h, s, sharedParts(s));
  const nodes = (h) => nodeAttrs(h.stage, 'n2').count;
  assert.ok(nodes(main) > 0 && nodes(main) === nodes(split), 'both stages draw the same points of the glyph in view');
  assert.equal(split.stage.groups.nodes.attrs.id, 'split-nodes', 'the second stage has ids of its own');
  assert.equal(main.stage.groups.nodes.attrs.id, 'nodes');
  const before = findPoint(s.layer, 'n2').point.x;
  const depth = s.state.undoStack.length;
  s.tools.edit([{ op: 'moveNodes', args: { ids: ['n2'], dx: 10, dy: 0 } }], { why: 'From the split half' });
  assert.equal(findPoint(s.layer, 'n2').point.x, before + 10);
  assert.equal(s.state.undoStack.length, depth + 1, 'one undo step, whichever half the edit came from');
  // The Masters half's own glyph is the edited layer, and its neighbours are the other masters' layers.
  const ctx = sceneContext(s, 'masters');
  assert.deepEqual(ctx.entries.map((e) => e.master).sort(), s.font.masters.filter((m) => m.id !== s.state.master).map((m) => m.id).sort());
  for (const h of [main, split]) drawHalf(h, s, sharedParts(s));
  assert.equal(main.stage.cache.matrix, split.stage.cache.matrix, 'both views start alike; each zooms on its own');
  s.tools.history('undo');
  assert.equal(findPoint(s.layer, 'n2').point.x, before, 'undo from either half undoes the one step');
});

test('each half fits its own scene, and a click on another master in the Masters half reads that half', async () => {
  const s = createSession({ font: createSampleFont(), glyph: 'n' });
  const letter = sceneFitBox(s, 'letter');
  const masters = sceneFitBox(s, 'masters');
  assert.ok(masters.xMax - masters.xMin > letter.xMax - letter.xMin, 'Masters fits every master, Letter one glyph');
  assert.ok(masters.yMin < letter.yMin, 'with room for the master names');
  const other = sceneContext(s, 'masters').entries[0];
  const hit = sceneEntryAt(s, 'masters', { x: other.offset + other.width / 2, y: 100 });
  assert.equal(hit.master, other.master);
  assert.equal(sceneEntryAt(s, 'letter', { x: 10, y: 10 }), null, 'Letter has nothing to switch to');
});

test('a view that is still the fitted one follows its half; one that was zoomed or panned stays (#749)', () => {
  const s = createSession({ font: createSampleFont(), glyph: 'n' });
  const half = fakeHalf('main', () => 'letter');
  let size = { width: 800, height: 700 };
  half.svg.getBoundingClientRect = () => size;
  const at = () => [half.view.zoom, half.view.tx, half.view.ty];
  refitHalf(half, s, 40);
  assert.deepEqual(at(), [0.6, 100, 600], 'a view never fitted stays');
  fitHalf(half, s, 40);
  const wide = at();
  assert.ok(stillFitted(half));
  refitHalf(half, s, 90);
  assert.deepEqual(at(), wide, 'the same size fits nothing again');
  size = { width: 400, height: 700 };
  refitHalf(half, s, 40);
  const slim = at();
  assert.notDeepEqual(slim, wide);
  fitHalf(half, s, 40);
  assert.deepEqual(at(), slim, 'it is what Fit gives at the new size');
  size = { width: 400, height: 500 };
  refitHalf(half, s, 40);
  const low = at();
  assert.notDeepEqual(low, slim, 'a change of height alone fits it too');
  size = { width: 400, height: 700 };
  half.held = true;
  refitHalf(half, s, 40);
  assert.deepEqual(at(), low, 'a gesture on it holds the view');
  half.held = false;
  refitHalf(half, s, 40);
  assert.deepEqual(at(), slim);
  // The origin moves to another glyph of the line: the view is still the fitted one.
  followOrigin(half, 120);
  assert.equal(half.view.tx, slim[1] + 120);
  assert.ok(stillFitted(half));
  for (const move of [() => half.view.pan(0, 1), () => half.view.pan(7, 0), () => half.view.zoomAt(1.25, 200, 300), () => half.view.fit({ xMin: 0, xMax: 100, yMin: 0, yMax: 100 }, 400, 700, 0)]) {
    fitHalf(half, s, 40);
    move();
    const moved = at();
    followOrigin(half, 0);
    size = { width: size.width + 100, height: 700 };
    refitHalf(half, s, 40);
    assert.deepEqual(at(), moved, `${move} is the person's`);
  }
});

test('a half is held from the first press on it to the last release anywhere, and told once', () => {
  const input = new EventTarget(), page = new EventTarget();
  const send = (to, type, pointerId) => to.dispatchEvent(Object.assign(new Event(type), { pointerId }));
  const ac = new AbortController();
  let releases = 0;
  const presses = holdPresses(input, page, () => { releases++; }, ac.signal);
  send(page, 'pointerup', 1);
  assert.deepEqual([presses.held, releases], [false, 0], 'a press elsewhere is no gesture here');
  send(input, 'pointerdown', 1);
  send(input, 'pointerdown', 2);
  send(page, 'pointerup', 1);
  assert.deepEqual([presses.held, releases], [true, 0], 'a second finger still holds it');
  send(page, 'pointercancel', 2);
  assert.deepEqual([presses.held, releases], [false, 1]);
  ac.abort();
  send(input, 'pointerdown', 3);
  assert.equal(presses.held, false, 'its listeners go with the signal');
});

test('a press whose release was never heard ends with proof that the pointer is up, and with nothing less', () => {
  const input = new EventTarget(), page = new EventTarget();
  const send = (to, type, pointerId, more = {}) => to.dispatchEvent(Object.assign(new Event(type), { pointerId, pointerType: 'mouse', isPrimary: true, buttons: 1, ...more }));
  let releases = 0;
  const presses = holdPresses(input, page, () => { releases++; }, new AbortController().signal);
  const state = () => [presses.held, releases];
  send(input, 'pointerdown', 1);
  // A drag that goes on: moves with the button down, a menu or another window in front, a pen or a second finger elsewhere.
  send(page, 'pointermove', 1);
  send(page, 'contextmenu', 1);
  send(page, 'blur', 1);
  send(page, 'pointermove', 7, { pointerType: 'pen', buttons: 0 });
  send(page, 'pointerdown', 8, { pointerType: 'touch' });
  assert.deepEqual(state(), [true, 0]);
  send(page, 'pointermove', 1, { buttons: 0 });
  assert.deepEqual(state(), [false, 1], 'the mouse moves with no button down');
  send(page, 'pointermove', 1, { buttons: 0 });
  assert.deepEqual(state(), [false, 1], 'told once');
  // A finger or a pen comes back under another id.
  send(input, 'pointerdown', 20, { pointerType: 'touch' });
  send(page, 'pointerdown', 21, { pointerType: 'touch', isPrimary: false });
  assert.deepEqual(state(), [true, 1], 'a second finger is not the first one coming back');
  send(page, 'pointerdown', 22, { pointerType: 'touch' });
  assert.deepEqual(state(), [true, 1], 'a first finger is down again, so the lost one is up, and nothing moves under the new press');
  send(page, 'pointerup', 22, { pointerType: 'touch' });
  assert.deepEqual(state(), [false, 2], 'the end of the new press ends the hold');
  send(page, 'pointerdown', 23, { pointerType: 'touch' });
  assert.equal(presses.held, false, 'with nothing held, a press elsewhere holds nothing');
});

test('a kept view is put back only where it was taken, and never where there was no scene (#754)', () => {
  const kept = { fitted: false, scene: 'letter', split: false };
  assert.equal(keptViewHolds(kept, 'letter', false), true);
  for (const [what, view, scene, split] of /** @type {[string, any, string | null, boolean][]} */ ([
    ['fitted', { ...kept, fitted: true }, 'letter', false], ['another scene', kept, 'word', false], ['a scene that is gone', kept, null, false],
    ['no scene, then or now', { ...kept, scene: null }, null, false], ['Split has opened', kept, 'letter', true], ['Split has closed', { ...kept, split: true }, 'letter', false],
  ])) assert.equal(keptViewHolds(view, scene, split), false, what);
});

test('the tools hear the end of the last press once: from the browser where the stage does, else from the stage (#754)', () => {
  const input = new EventTarget(), page = new EventTarget(), told = /** @type {number[]} */ ([]);
  input.addEventListener('pointercancel', (/** @type {any} */ e) => { told.push(e.pointerId); });
  const send = (/** @type {EventTarget[]} */ to, /** @type {string} */ type, /** @type {number} */ pointerId) => to.forEach((t) => t.dispatchEvent(Object.assign(new Event(type), { pointerId, pointerType: 'touch', isPrimary: pointerId === 1, buttons: 1 })));
  holdPresses(input, page, () => {}, new AbortController().signal);
  // The page hears a press before the stage does, and a release after it.
  const onStage = [input, page], down = [page, input], onPane = [page], after = (/** @type {string} */ what, /** @type {number[]} */ cancels) => { assert.deepEqual(told.splice(0), cancels, what); };
  send(down, 'pointerdown', 1); send(onStage, 'pointerup', 1);
  after('let go on the stage, which the tools hear themselves', []);
  send(down, 'pointerdown', 1); send(onPane, 'pointerup', 1);
  after('the same pointer let go over a pane, though the stage heard it the time before', [1]);
  send(down, 'pointerdown', 1); send(onStage, 'pointercancel', 1);
  after('cancelled by the browser, and not told again', [1]);
  send(down, 'pointerdown', 1); send(down, 'pointerdown', 2); send(onPane, 'pointerup', 1);
  after('a finger before the last has no drag to end', []);
  send(onPane, 'pointerup', 2);
  after('the last one has', [2]);
  send(down, 'pointerdown', 1); send(down, 'pointerdown', 2); send(onStage, 'pointerup', 1); send(onPane, 'pointerup', 2);
  after('what the stage heard was the other finger', [2]);
});

/** A page that hears in a browser's order: first what captures (hear with capture), and after the stage the rest. */
function phasedPage() {
  const captures = new EventTarget(), rest = new EventTarget();
  return {
    addEventListener: (/** @type {string} */ type, /** @type {any} */ fn, /** @type {any} */ o) => (o?.capture ? captures : rest).addEventListener(type, fn, o),
    hear: (/** @type {Event} */ e, capture = false) => (capture ? captures : rest).dispatchEvent(e),
  };
}

test('a lost press is over although the page stops the event that proves it', () => {
  for (const type of ['pointermove', 'pointerdown']) {
    const input = new EventTarget(), page = phasedPage(), cancelled = /** @type {number[]} */ ([]);
    const event = (/** @type {string} */ t) => Object.assign(new Event(t), { pointerId: 1, pointerType: 'mouse', isPrimary: true, buttons: 0 });
    input.addEventListener('pointercancel', (/** @type {any} */ e) => { cancelled.push(e.pointerId); assert.equal(e.bubbles, false, 'the page is not told of a cancel the browser did not make'); });
    holdPresses(input, /** @type {any} */ (page), () => {}, new AbortController().signal);
    input.dispatchEvent(event('pointerdown'));
    page.hear(event(type), true); // and no further
    assert.deepEqual(cancelled, [1], type);
  }
});

/** A half's Select tool and Pen on a fake stage that can move, hide or change its scene: zoom 0.5, so 20 px are 40 units. */
function pressRig({ font = /** @type {any} */ (createSampleFont()), before = (/** @type {any} */ _s) => {} } = {}) {
  const kept = { window: globalThis.window, document: globalThis.document };
  const page = /** @type {any} */ (phasedPage()), doc = { documentElement: { dataset: {} }, querySelector: () => null };
  Object.assign(globalThis, { window: page, document: doc });
  const ac = new AbortController();
  const home = { left: 288, top: 44 };
  const s = createSession({ font, glyph: 'n' });
  const now = { rect: home, tool: 'select', lasso: false, clicks: 0, errors: /** @type {string[]} */ ([]) };
  before(s);
  const scene = () => (sceneById(s.state.scene)?.canvas ? s.state.scene : null);
  const input = /** @type {any} */ (Object.assign(new EventTarget(), { ownerDocument: doc, setPointerCapture() {}, getBoundingClientRect: () => now.rect }));
  const place = pressPlace({ input, svg: input, session: s, scene, held: () => presses.held, signal: ac.signal });
  const shown = createView({ zoom: 0.5, tx: 100, ty: 500, away: place.away, turned: place.turned }), view = inHand(shown);
  const shared = { session: s, view, input, requestRender() {} };
  const select = createSelectTool({ ...shared, isActive: () => now.tool === 'select', lasso: () => now.lasso, onEmptyClick: () => { now.clicks++; }, onStatus: (/** @type {any} */ x) => { if (x.error) now.errors.push(x.error); } });
  const pen = createPenTool({ .../** @type {any} */ (shared), isActive: () => now.tool === 'pen' && scene() !== null, signal: ac.signal });
  const nav = createNavTool({ .../** @type {any} */ (shared), tool: () => now.tool, isActive: () => scene() !== null, signal: ac.signal });
  const presses = holdPresses(input, page, () => {}, ac.signal);
  /** One event at a page point. id: the mouse is 1, a first finger 2, a second 3. off: on a pane, where the stage does not hear it. */
  const send = (/** @type {string} */ type, /** @type {number} */ x, /** @type {number} */ y, id = 1, { buttons = 1, button = 0, off = false } = {}) => {
    const event = () => Object.assign(new Event(type), { pointerId: id, pointerType: id === 1 ? 'mouse' : 'touch', isPrimary: id < 3, button, buttons, clientX: x, clientY: y });
    page.hear(event(), true); if (!off) input.dispatchEvent(event()); page.hear(event());
  };
  return {
    s, now, home, view, shown, page, pen, nav, select, presses, send,
    /** Put the stage somewhere and show a scene, with Split on when it says so. */
    go: (/** @type {any} */ rect, /** @type {string} */ to) => { now.rect = rect; s.canvas.setSplit(to === 'split' ? 'letter' : null); if (to !== 'split') s.canvas.setScene(to); },
    /** A font point on the page, with the stage at home. */
    at: (/** @type {number} */ x, /** @type {number} */ y) => { const q = view.toScreen(x, y); return { x: q.x + home.left, y: q.y + home.top }; },
    node: (/** @type {string} */ id) => { const q = /** @type {any} */ (findPoint(s.layer, id)).point; return [q.x, q.y]; },
    dispose: () => { select.dispose(); ac.abort(); Object.assign(globalThis, kept); },
  };
}

test('an undo in the middle of a press leaves a pan going, and lets go of the Pen\'s handle (#754)', () => {
  const { s, now, view, pen, send, at, dispose } = pressRig();
  try {
    s.tools.edit([{ op: 'setWidth', args: { width: 600 } }], { why: 'Wider' });
    const { tx } = view;
    send('pointerdown', 400, 300, 1, { button: 1, buttons: 4 }); send('pointermove', 410, 300, 1, { buttons: 4 });
    s.tools.history('undo');
    send('pointermove', 425, 300, 1, { buttons: 4 }); send('pointerup', 425, 300, 1, { button: 1, buttons: 0 });
    assert.equal(view.tx - tx, 25, 'the view goes on under the hand');
    s.tools.history('redo');
    now.tool = 'pen';
    const { x, y } = at(100, 100), handles = () => JSON.stringify(pen.overlay()?.filter((i) => i.cls === 'pen-handle'));
    send('pointerdown', x, y); send('pointermove', x + 20, y);
    assert.equal(pen.pressing, true);
    s.tools.history('undo');
    assert.equal(pen.pressing, false);
    const left = handles();
    send('pointermove', x + 60, y); send('pointerup', x + 60, y);
    assert.equal(handles(), left, 'the node stays with the handle it had');
  } finally { dispose(); }
});

/** What can become of a canvas during a drag: where its stage then is, and what its half shows. */
const CANVAS_GOES = {
  'hidden': [{ left: 0, top: 0 }, 'proof'], 'hidden at the page\'s corner': [{ left: 288, top: 44 }, 'proof'],
  'moved': [{ left: 48, top: 44 }, 'letter'], 'moved down': [{ left: 288, top: 90 }, 'letter'],
  'another scene': [{ left: 288, top: 44 }, 'line'], 'split': [{ left: 288, top: 44 }, 'split'],
};

test('a drag ends where it was when its canvas is hidden, moved, split or another scene, whatever comes back (issue #958)', () => {
  for (const [name, [there, scene]] of [['the same canvas', [{ left: 288, top: 44 }, 'letter']], ...Object.entries(CANVAS_GOES)]) for (const back of [false, true]) {
    const where = `${name}${back ? ', then back' : ''}`, follows = name === 'the same canvas';
    const { s, now, home, view, pen, send, go, at, node, dispose } = pressRig();
    try {
      /** Press at a font point, drag 20 px (40 units) right, change the canvas, drag 20 px more, let go. */
      const drag = (/** @type {number} */ fx, /** @type {number} */ fy) => {
        const { x, y } = at(fx, fy);
        send('pointerdown', x, y); send('pointermove', x + 20, y);
        go(there, scene);
        send('pointermove', x + 40, y);
        if (back) { go(home, 'letter'); send('pointermove', x + 40, y); }
        send('pointerup', x + 40, y);
        // Nothing is held any more: a pointer that only hovers is read where it is.
        send('pointermove', x, y);
        assert.equal(view.holding, false, `${where}: a hover after the release`);
        go(home, 'letter');
      };
      const moved = follows ? 80 : 40;
      drag(290, 505);
      assert.deepEqual([...node('n16'), s.state.undoStack.length], [290 + moved, 505, 1], `${where}: a point, as one undo step`);
      drag(20, 620);
      assert.deepEqual([...s.state.selection], [], `${where}: a marquee over nothing selects nothing`);
      send('pointerdown', 398, 292); go(there, scene); send('pointerup', 398, 292); go(home, 'letter');
      assert.equal(now.clicks, follows ? 1 : 0, `${where}: a press on empty canvas is a click where it began`);
      // A press whose release was never heard, then another once the canvas has changed: the new one begins there.
      send('pointerdown', 398, 292); go(there, scene); send('pointerdown', 500, 292);
      assert.equal(view.holding, false, `${where}: the press after a lost release is not held`);
      send('pointerup', 500, 292); go(home, 'letter');
      now.tool = 'pen';
      drag(300, 250);
      const ends = () => /** @type {any[]} */ (pen.overlay()).filter((o) => o.cls === 'pen-handle').map((o) => o.p.x).sort((a, b) => a - b);
      const pulled = pen.pressing ? null : ends();
      assert.deepEqual(pulled, [300 - moved, 300 + moved], `${where}: the Pen's handle`);
      send('pointermove', 900, 90);
      assert.deepEqual(ends(), pulled, `${where}: the Pen lets go of its handle`);
      pen.cancel();
      // The canvas goes before the first move: nothing had moved, so nothing is written.
      now.tool = 'select';
      const font = s.font, [nx, ny] = node('n16'), q = at(nx, ny);
      send('pointerdown', q.x, q.y); go(there, scene); send('pointermove', q.x + 20, q.y);
      if (back) go(home, 'letter');
      send('pointermove', q.x + 40, q.y); send('pointerup', q.x + 40, q.y);
      assert.equal(s.font === font, !follows, `${where}: held still until then`);
    } finally { dispose(); }
  }
});

test('a scene or a split that comes and goes between two moves ends the drag, a stage that moves away and back does not (issue #958)', () => {
  for (const [name, [there, scene]] of Object.entries(CANVAS_GOES)) {
    const { view, home, send, go, at, node, dispose } = pressRig();
    try {
      const { x, y } = at(290, 505);
      send('pointerdown', x, y); send('pointermove', x + 20, y);
      view.pan(20, 0); send('pointermove', x + 40, y);
      assert.equal(view.holding, false, `${name}: the person's own pan`); // it took the drawing along: still 20 px
      go(there, scene); go(home, 'letter');
      send('pointermove', x + 60, y); send('pointerup', x + 60, y);
      assert.deepEqual(node('n16'), [scene === 'letter' ? 370 : 330, 505], name);
    } finally { dispose(); }
  }
});

test('a stage that shifts by less than a pixel is no move, and by a pixel it is (issue #958)', () => {
  for (const [left, top, held] of /** @type {[number, number, boolean][]} */ ([[0.9, 0, false], [-0.9, 0, false], [0, 0.9, false], [1, 0, true], [0, -1, true]])) {
    const { view, home, send, go, at, dispose } = pressRig();
    try {
      const { x, y } = at(290, 505);
      send('pointerdown', x, y);
      go({ left: home.left + left, top: home.top + top }, 'letter');
      send('pointermove', x + 20, y);
      assert.equal(view.holding, held, `${left}, ${top}`);
    } finally { dispose(); }
  }
});

/** The kinds of drag, each on something n has and o or v has too: what is pressed, and where it is in a layer. */
const LETTER_DRAGS = {
  'a point': ['n2', (/** @type {any} */ l) => findPoint(l, 'n2')?.point],
  'a segment': ['n3', (/** @type {any} */ l) => findPoint(l, 'n3')?.point],
  'a handle': ['h6', (/** @type {any} */ l) => findPoint(l, 'h6')?.point],
  'an anchor': ['a1', (/** @type {any} */ l) => l.anchors?.find((/** @type {any} */ a) => a.id === 'a1')],
  'a component': ['c1', (/** @type {any} */ l) => { const t = l.components?.find((/** @type {any} */ c) => c.id === 'c1')?.transform; return t && { x: t[4], y: t[5] }; }],
};

/** pressRig with an anchor in every glyph and a component in n and v, of the same ids, on open space, so that a drag has somewhere wrong to land. */
function letterRig() {
  const font = /** @type {any} */ (createSampleFont());
  for (const name of ['n', 'o', 'v']) for (const layer of Object.values(font.glyphs[name].layers)) {
    layer.anchors = [{ id: 'a1', name: 'top', x: 900, y: 650 }];
    if (name !== 'o') layer.components = [{ id: 'c1', base: 'o', transform: [1, 0, 0, 1, 1200, 0] }];
  }
  const rig = pressRig({ font }), { s } = rig;
  const [light, bold] = s.font.masters.map((/** @type {any} */ m) => m.id);
  const layer = (/** @type {string} */ glyph, /** @type {string} */ master) => s.font.glyphs[glyph].layers[master];
  return { ...rig, light, bold, layer, undone: () => s.state.undoStack.length };
}

/** Where the view goes in the middle of a drag of n in Light. */
const VIEW_LEAVES = {
  'Bold': (/** @type {any} */ s, /** @type {string} */ bold) => s.canvas.setMaster(bold), 'v': (/** @type {any} */ s) => s.canvas.setGlyph('v'), 'o': (/** @type {any} */ s) => s.canvas.setGlyph('o'),
};
const home = (/** @type {any} */ s, /** @type {string} */ light) => { s.canvas.setGlyph('n'); s.canvas.setMaster(light); };

test('a drag edits only the glyph and master it began in, with what it had when another came into view (issue #963)', () => {
  for (const [what, [id, find]] of Object.entries(LETTER_DRAGS)) for (const [to, leave] of Object.entries(VIEW_LEAVES)) for (const then of ['let go', 'dragged on', 'back at once', 'back']) {
    const where = `${what} of n, ${to} in view, ${then}`;
    const { s, light, bold, layer, undone, send, at, dispose } = letterRig();
    try {
      const was = find(layer('n', light)), { x, y } = what === 'a component' ? at(1200 + 70, 250) : what === 'a segment' ? at(100, 0) : at(was.x, was.y);
      const others = () => JSON.stringify([layer('n', bold), s.font.glyphs.v, s.font.glyphs.o]), before = others();
      send('pointerdown', x, y);
      assert.ok(s.state.selection.has(id) && s.state.selection.size === (what === 'a segment' ? 2 : 1), `${where}: pressed`);
      send('pointermove', x + 20, y);
      const shown = find(s.layer);
      leave(s, bold);
      assert.equal(s.state.preview, null, `${where}: nothing of it is drawn in what came into view`);
      if (then !== 'back at once' && then !== 'let go') send('pointermove', x + 40, y);
      assert.equal(s.state.preview, null, where);
      if (then.startsWith('back')) {
        home(s, light);
        assert.deepEqual(find(s.layer), shown, `${where}: what it had shows again`);
        send('pointermove', x + 60, y);
      }
      const view = [s.state.glyph, s.state.master];
      send('pointerup', x + 40, y);
      const now = find(layer('n', light));
      assert.deepEqual([now.x, now.y, undone()], [Math.round(shown.x), Math.round(shown.y), 1], where);
      assert.notEqual(now.x, was.x, where);
      assert.ok(others() === before, `${where}: nothing else is edited`);
      assert.deepEqual([s.state.glyph, s.state.master, s.state.preview], [...view, null], `${where}: the view stays`);
      s.tools.history('undo');
      assert.deepEqual(find(layer('n', light)), was, `${where}: one undo takes it back`);
    } finally { dispose(); }
  }
});

test('a drag let go with another glyph in view is the edit it would have been, in all masters too (issue #963)', () => {
  const labels = [], glyphs = [];
  for (const away of [false, true]) {
    const { s, send, at, dispose } = letterRig();
    try {
      // A master without the node is left out, as the gesture leaves it out.
      const { proposal } = s.tools.edit([{ op: 'deleteNodes', args: { ids: ['n16'] }, glyph: 'n', master: 'Bold', scope: 'this' }], { why: 'none in Bold' });
      s.tools.commit(proposal);
      s.canvas.setAllMasters(true);
      for (const [id, ...with_] of [['n2'], ['n16'], ['h6'], ['a1'], ['n16', 'c1']]) {
        s.canvas.setSelection([id, ...with_]);
        const q = findPoint(s.layer, id)?.point ?? s.layer.anchors[0], { x, y } = at(q.x, q.y);
        send('pointerdown', x, y); send('pointermove', x + 20, y + 6);
        if (away) s.canvas.setGlyph('v');
        send('pointerup', x + 20, y + 6);
        s.canvas.setGlyph('n');
      }
      labels.push(s.state.undoStack.slice(-5).map((/** @type {any} */ u) => u.label));
      glyphs.push(JSON.stringify(s.font.glyphs.n.layers));
    } finally { dispose(); }
  }
  assert.deepEqual(labels[1], labels[0]);
  assert.deepEqual(labels[0], ['Move (all masters)', 'Move (all masters)', 'Move handle (all masters)', 'Move anchor (all masters)', 'Move component (all masters)']);
  assert.equal(glyphs[1], glyphs[0]);
});

test('an accent bound to a dragged anchor follows at the release, whether another glyph came into view or not (issue #970)', () => {
  for (const all of [false, true]) {
    const fonts = [];
    for (const away of [false, true]) {
      const { s, light, bold, layer, undone, send, at, dispose } = letterRig();
      try {
        const font = structuredClone(s.font);
        for (const l of Object.values(font.glyphs.v.layers)) { l.components = [{ id: 'c1', base: 'n', transform: [1, 0, 0, 1, 0, 0] }, { id: 'c2', base: 'o', transform: [1, 0, 0, 1, 800, 650], bind: { mode: 'live', anchor: 'top' } }]; }
        for (const l of Object.values(font.glyphs.o.layers)) l.anchors = [{ id: 'a1', name: '_top', x: 100, y: 0 }];
        s.loadFont(font);
        s.canvas.setAllMasters(all);
        const accent = () => [light, bold].map((m) => layer('v', m).components[1].transform.slice(4)), was = accent();
        const { x, y } = at(900, 650);
        send('pointerdown', x, y); send('pointermove', x + 20, y + 10);
        assert.deepEqual(accent(), was, 'not before the release');
        if (away) s.canvas.setGlyph('o');
        send('pointerup', x + 20, y + 10);
        const { x: ax, y: ay } = layer('n', light).anchors[0];
        assert.notEqual(ax, 900);
        assert.deepEqual(accent(), [[ax - 100, ay], all ? [ax - 100, ay] : was[1]], `all masters ${all}, away ${away}`);
        fonts.push(JSON.stringify(Object.values(s.font.glyphs).map((g) => g.layers)));
        assert.equal(undone(), 1);
        s.tools.history('undo');
        assert.deepEqual(accent(), was, 'one undo');
      } finally { dispose(); }
    }
    assert.equal(fonts[1], fonts[0]);
  }
});

test('a drag whose glyph, master or font is gone by the release writes nothing (issue #963)', () => {
  const GONE = {
    'glyph deleted': (/** @type {any} */ s) => s.tools.edit([{ op: 'deleteGlyph', args: { glyph: 'n' } }], { why: 'gone' }),
    'master deleted': (/** @type {any} */ s) => s.tools.edit([{ op: 'deleteMaster', args: { master: 'Bold' } }], { why: 'gone' }),
    'glyph left, then deleted': (/** @type {any} */ s) => { s.canvas.setGlyph('v'); s.tools.edit([{ op: 'deleteGlyph', args: { glyph: 'n' } }], { why: 'gone' }); },
    'glyph left, then the point deleted': (/** @type {any} */ s) => { s.canvas.setGlyph('v'); return s.tools.edit([{ op: 'deleteNodes', glyph: 'n', args: { ids: ['n2'] } }], { why: 'gone' }); },
    'the same font opened again': (/** @type {any} */ s) => s.loadFont(s.font),
  };
  for (const [name, go] of Object.entries(GONE)) for (const more of [false, true]) {
    const { s, send, at, node, dispose } = pressRig();
    try {
      s.canvas.setMaster(s.font.masters[1].id); // Bold: the default master cannot be deleted
      const { x, y } = at(...node('n2'));
      send('pointerdown', x, y); send('pointermove', x + 20, y);
      assert.ok(s.state.preview, name);
      const r = go(s);
      assert.ok(!r?.proposal, `${name}: ${JSON.stringify(r)}`);
      const font = s.font;
      if (more) send('pointermove', x + 40, y);
      send('pointerup', x + 40, y);
      assert.ok(s.font === font && !s.state.preview, name);
    } finally { dispose(); }
  }
});

test('a font opened again with the drag\'s own glyph and master in view gets nothing of it (issue #968)', () => {
  for (const more of [false, true]) {
    const { s, now, send, at, node, dispose } = pressRig();
    try {
      const { glyph, master } = s.state, { x, y } = at(...node('n2'));
      send('pointerdown', x, y); send('pointermove', x + 20, y);
      s.loadFont(s.font);
      assert.deepEqual([s.state.glyph, s.state.master], [glyph, master]);
      const font = s.font;
      if (more) send('pointermove', x + 40, y);
      send('pointerup', x + 40, y);
      assert.ok(s.font === font && !s.state.preview && !s.state.undoStack.length && !now.errors.length, `more ${more}`);
    } finally { dispose(); }
  }
});

test('a drag whose master or glyph is gone says nothing (issue #968)', () => {
  for (const op of [{ op: 'deleteMaster', args: { master: 'Bold' } }, { op: 'deleteGlyph', args: { glyph: 'n' } }]) {
    const { s, now, send, at, node, dispose } = pressRig();
    try {
      s.canvas.setMaster(s.font.masters[1].id);
      const { x, y } = at(...node('n2'));
      send('pointerdown', x, y); send('pointermove', x + 20, y);
      s.tools.edit([op], { why: 'gone' });
      send('pointerup', x + 20, y);
      assert.deepEqual(now.errors, [], op.op);
    } finally { dispose(); }
  }
});

/** What turns the view in the middle of a drag, by another hand than the person's: the agent's zoom, or a fit after a rename. */
const VIEW_TURNS = {
  'a zoom': (/** @type {any} */ v) => v.zoomAt(2, 300, 300), 'a fit': (/** @type {any} */ v) => v.fit({ xMin: 0, yMin: 0, xMax: 500, yMax: 700 }, 800, 600), 'a pan': (/** @type {any} */ v) => v.pan(30, 0),
  'a view put back': (/** @type {any} */ v) => v.set({ zoom: 1, tx: 0, ty: 0 }), 'a zoom, then the wheel': (/** @type {any} */ v, /** @type {any} */ own) => { v.zoomAt(2, 300, 300); own.pan(5, 0); },
  'a zoom and back': (/** @type {any} */ v) => { v.zoomAt(2, 300, 300); v.zoomAt(0.5, 300, 300); },
};

test('a drag ends where it was when anything but the person\'s hand turns the view (issue #968)', () => {
  for (const [name, turn] of Object.entries(VIEW_TURNS)) {
    const { s, now, view, shown, pen, send, at, node, dispose } = pressRig();
    try {
      const start = { zoom: shown.zoom, tx: shown.tx, ty: shown.ty }, home = () => shown.set(start);
      const { x, y } = at(290, 505);
      send('pointerdown', x, y); send('pointermove', x + 20, y);
      turn(shown, view);
      send('pointermove', x + 40, y);
      assert.ok(view.holding && s.state.preview, `${name}: what it had still shows`);
      send('pointerup', x + 40, y);
      assert.deepEqual([...node('n16'), s.state.undoStack.length], [330, 505, 1], name);
      // The next press is read in the view as it is now.
      const again = at(80, 0);
      send('pointerdown', again.x, again.y); send('pointermove', again.x + 20 * shown.zoom, again.y); send('pointerup', again.x + 20 * shown.zoom, again.y);
      assert.deepEqual(node('n2'), [100, 0], `${name}: the next drag`);
      home();
      const empty = at(-50, 700);
      send('pointerdown', empty.x, empty.y); turn(shown, view); send('pointerup', empty.x, empty.y);
      assert.equal(now.clicks, 0, `${name}: a press on empty canvas is no click on what is there now`);
      home();
      now.tool = 'pen';
      const p = at(700, 250);
      send('pointerdown', p.x, p.y); send('pointermove', p.x + 20, p.y); turn(shown, view); send('pointermove', p.x + 40, p.y); send('pointerup', p.x + 40, p.y);
      assert.deepEqual(/** @type {any[]} */ (pen.overlay()).filter((o) => o.cls === 'pen-handle').map((o) => o.p.x).sort((a, b) => a - b), [660, 740], `${name}: the Pen's handle`);
    } finally { dispose(); }
  }
});

test('the person\'s own zoom and pan, and a fit that changes nothing, leave a drag going (issue #968)', () => {
  const OWN = {
    'their zoom': (/** @type {any} */ own) => own.zoomAt(2, 300, 300), 'their pan': (/** @type {any} */ own) => own.pan(30, 10), 'their box': (/** @type {any} */ own) => own.fit({ xMin: 0, yMin: 0, xMax: 500, yMax: 700 }, 800, 600),
    'their fit key': (/** @type {any} */ _own, /** @type {any} */ v) => v.byHand(() => v.fit({ xMin: 0, yMin: 0, xMax: 500, yMax: 700 }, 800, 600)),
    'one within another': (/** @type {any} */ own, /** @type {any} */ v) => v.byHand(() => { own.pan(5, 0); v.pan(5, 0); }),
    'a fit of a fitted view': (/** @type {any} */ _own, /** @type {any} */ v) => v.set({ zoom: v.zoom, tx: v.tx, ty: v.ty }),
  };
  for (const [name, turn] of Object.entries(OWN)) {
    const { view, shown, home, send, at, node, dispose } = pressRig();
    try {
      const { x, y } = at(290, 505);
      send('pointerdown', x, y); send('pointermove', x + 20, y);
      turn(view, shown);
      const under = shown.toModel(x + 40 - home.left, y - home.top);
      send('pointermove', x + 40, y);
      assert.equal(view.holding, false, name);
      send('pointerup', x + 40, y);
      assert.deepEqual(node('n16'), [Math.round(under.x), Math.round(under.y)], name);
    } finally { dispose(); }
  }
});

test('what is no change of glyph or master leaves a drag going (issue #963)', () => {
  const move = (/** @type {string} */ glyph, /** @type {string} */ id, dy = 10) => [{ op: 'moveNodes', args: { ids: [id], dx: 0, dy }, glyph }];
  const MEANWHILE = {
    'an edit of another glyph': (/** @type {any} */ s) => s.tools.edit(move('v', 'n2'), { why: 'agent' }),
    'an edit of this one': (/** @type {any} */ s) => s.tools.edit(move('n', 'n20'), { why: 'agent' }),
    'a rename of this glyph': (/** @type {any} */ s) => s.tools.edit([{ op: 'renameGlyph', args: { glyph: 'n', to: 'n.alt' } }], { why: 'agent' }),
    'a selection': (/** @type {any} */ s) => s.canvas.setSelection(['n3'], { byAgent: true }),
    'the split half in another scene': (/** @type {any} */ s) => s.canvas.setSplit('masters'),
  };
  for (const [name, act] of Object.entries(MEANWHILE)) {
    const { s, view, send, at, node, dispose } = pressRig();
    try {
      s.canvas.setSplit('letter');
      s.tools.edit(move('v', 'n3'), { why: 'undone' }); s.tools.history('undo'); // a step to redo, which an edit clears
      const [fx, fy] = node('n2'), { x, y } = at(fx, fy);
      send('pointerdown', x, y); send('pointermove', x + 20, y);
      act(s);
      send('pointermove', x + 40, y);
      assert.ok(!view.holding && s.state.preview, name);
      send('pointerup', x + 40, y);
      assert.deepEqual(node('n2'), [fx + 80, fy], name);
    } finally { dispose(); }
  }
  // Both land when the agent moves the node that is being dragged.
  const { s, send, at, node, dispose } = pressRig();
  try {
    const [fx, fy] = node('n2'), { x, y } = at(fx, fy);
    send('pointerdown', x, y); send('pointermove', x + 20, y);
    s.tools.edit(move('n', 'n2'), { why: 'agent' });
    send('pointermove', x + 40, y); send('pointerup', x + 40, y);
    assert.deepEqual([...node('n2'), s.state.undoStack.length], [fx + 80, fy + 10, 2]);
  } finally { dispose(); }
});

test('a marquee, a Lasso and a press on empty canvas end with their glyph (issue #963)', () => {
  for (const lasso of [false, true]) for (const back of [false, true]) {
    const { s, now, send, at, dispose } = pressRig();
    try {
      now.lasso = lasso;
      const a = at(-50, 700), b = at(700, -50);
      send('pointerdown', a.x, a.y); send('pointermove', b.x, a.y);
      s.canvas.setGlyph('v');
      if (back) s.canvas.setGlyph('n');
      for (const [x, y] of [[b.x, b.y], [a.x, b.y], [a.x, a.y]]) send('pointermove', x, y);
      send('pointerup', a.x, a.y);
      assert.deepEqual([...s.state.selection], [], `lasso ${lasso}, back ${back}: nothing of the other glyph is selected`);
      send('pointerdown', a.x, a.y); s.canvas.setGlyph('o'); send('pointerup', a.x, a.y);
      assert.equal(now.clicks, 0, 'a click on the glyph that was there opens none that is there now');
    } finally { dispose(); }
  }
});

test('the Pen closes no path in a glyph it did not draw in (issue #963)', () => {
  for (const [to, leave] of Object.entries(VIEW_LEAVES)) {
    const { s, now, pen, send, at, dispose } = pressRig();
    try {
      now.tool = 'pen';
      const font = s.font, first = at(700, 100);
      for (const p of [first, at(800, 100), at(800, 300)]) { send('pointerdown', p.x, p.y); send('pointerup', p.x, p.y); }
      send('pointerdown', first.x, first.y); // the first node again: letting go closes the path
      leave(s, s.font.masters[1].id);
      send('pointerup', first.x, first.y); // before the next frame, where the overlay would have dropped it
      assert.ok(s.font === font && !pen.drawing, to);
    } finally { dispose(); }
  }
});

test('the Pen\'s handle ends with its glyph, there and back too (issue #963)', () => {
  for (const [to, leave] of [['nothing', () => {}], ...Object.entries(VIEW_LEAVES)]) {
    const { s, now, pen, view, send, at, dispose } = pressRig();
    try {
      now.tool = 'pen';
      const light = s.state.master, { x, y } = at(700, 250);
      send('pointerdown', x, y); send('pointermove', x + 20, y);
      if (to !== 'nothing') { leave(s, s.font.masters[1].id); home(s, light); } // between two frames, so the draft is still there
      send('pointermove', x + 40, y); send('pointerup', x + 40, y);
      const ends = /** @type {any[]} */ (pen.overlay()).filter((o) => o.cls === 'pen-handle').map((o) => o.p.x).sort((a, b) => a - b);
      assert.deepEqual(ends, to === 'nothing' ? [620, 780] : [660, 740], to);
      send('pointermove', x, y);
      assert.equal(view.holding, false, `${to}: a hover after the release`);
    } finally { dispose(); }
  }
});

test('a drag that has ended leaves the other half\'s alone (issue #963)', () => {
  const { s, send, at, node, dispose } = pressRig(), rect = { left: 900, top: 44 };
  const input = /** @type {any} */ (Object.assign(new EventTarget(), { ownerDocument: document, setPointerCapture() {}, getBoundingClientRect: () => rect }));
  const view = createView({ zoom: 0.5, tx: 100, ty: 500 }), other = createSelectTool({ session: s, view, input, requestRender() {} });
  try {
    const first = at(...node('n16'));
    send('pointerdown', first.x, first.y, 2); send('pointermove', first.x + 20, first.y, 2);
    s.canvas.setGlyph('v');
    const v2 = findPoint(s.layer, 'n2').point, q = view.toScreen(v2.x, v2.y);
    const finger = (/** @type {string} */ type, /** @type {number} */ dx) => input.dispatchEvent(Object.assign(new Event(type), { pointerId: 3, pointerType: 'touch', button: 0, buttons: 1, clientX: rect.left + q.x + dx, clientY: rect.top + q.y }));
    finger('pointerdown', 0); finger('pointermove', 20);
    assert.equal(findPoint(s.layer, 'n2').point.x, v2.x + 40, 'the second finger\'s drag is shown');
    finger('pointerup', 20); send('pointerup', first.x + 20, first.y, 2);
    assert.deepEqual([s.font.glyphs.v, s.font.glyphs.n].map((g, i) => findPoint(g.layers[s.state.master], ['n2', 'n16'][i]).point.x), [v2.x + 40, 330]);
  } finally { other.dispose(); dispose(); }
});

test('a second finger ends the first one\'s drag, and what that showed goes with it (issue #963)', () => {
  const { s, send, at, node, dispose } = pressRig();
  try {
    const font = s.font, n16 = at(...node('n16')), empty = at(700, 700);
    send('pointerdown', n16.x, n16.y, 2); send('pointermove', n16.x + 20, n16.y, 2);
    assert.ok(s.state.preview);
    send('pointerdown', empty.x, empty.y, 3);
    assert.equal(s.state.preview, null);
    send('pointerup', empty.x, empty.y, 3); send('pointerup', n16.x + 20, n16.y, 2);
    assert.ok(s.font === font && !s.state.preview);
  } finally { dispose(); }
});

/** What makes it plain that the button is up, after a release that was never heard. Each leaves the pointer up. */
const PROOFS = {
  'a move with no button down': (/** @type {any} */ r, /** @type {number} */ x, /** @type {number} */ y) => r.send('pointermove', x + 90, y + 30, 1, { buttons: 0 }),
  'a press on a pane, let go over the canvas': (/** @type {any} */ r, /** @type {number} */ x, /** @type {number} */ y) => { r.send('pointerdown', 10, 10, 1, { off: true }); r.send('pointermove', x + 90, y); r.send('pointerup', x + 90, y, 1, { buttons: 0 }); },
  'a press on empty canvas': (/** @type {any} */ r) => { r.send('pointerdown', 1200, 60); r.send('pointerup', 1200, 60, 1, { buttons: 0 }); },
  'the capture lost': (/** @type {any} */ r, /** @type {number} */ x, /** @type {number} */ y) => { r.send('lostpointercapture', x, y, 1, { buttons: 0 }); r.send('pointermove', x + 90, y); r.send('pointerup', x + 90, y, 1, { buttons: 0 }); },
  'the pointer cancelled': (/** @type {any} */ r) => r.send('pointercancel', 0, 0, 1, { buttons: 0 }),
};

test('a drag whose release is never heard is written once, where the pointer last was with the button down (issue #754)', () => {
  for (const [proof, prove] of Object.entries(PROOFS)) for (const [what, [id, find]] of Object.entries(LETTER_DRAGS)) {
    const where = `${what}, ${proof}`, rig = letterRig();
    try {
      const { s, light, layer, undone, send, at } = rig, was = find(layer('n', light));
      const { x, y } = what === 'a component' ? at(1200 + 70, 250) : what === 'a segment' ? at(100, 0) : at(was.x, was.y);
      send('pointerdown', x, y); send('pointermove', x + 20, y);
      const shown = find(s.layer);
      prove(rig, x, y);
      const now = find(layer('n', light));
      assert.deepEqual([now.x, now.y, undone(), s.state.preview, rig.presses.held], [Math.round(shown.x), Math.round(shown.y), 1, null, false], where);
      assert.notEqual(now.x, was.x, where);
      const { font } = s;
      send('pointermove', x + 60, y, 1, { buttons: 0 }); send('pointerup', x + 60, y, 1, { buttons: 0 });
      assert.ok(s.font === font && !s.state.preview, `${where}: nothing later`);
      s.tools.history('undo');
      assert.deepEqual(find(layer('n', light)), was, `${where}: one undo takes ${id} back`);
    } finally { rig.dispose(); }
  }
});

test('a press whose release is never heard is no click: not the first of a double one, and none on empty canvas (issue #754)', () => {
  for (const [proof, prove] of Object.entries(PROOFS)) for (const [what, [, find]] of Object.entries(LETTER_DRAGS)) {
    const where = `${what}, ${proof}`, rig = letterRig();
    try {
      const { s, light, layer, send, at, now } = rig, was = find(layer('n', light)), { font } = s;
      const { x, y } = what === 'a component' ? at(1200 + 70, 250) : what === 'a segment' ? at(100, 0) : at(was.x, was.y);
      const click = () => { send('pointerdown', x, y); send('pointerup', x, y, 1, { buttons: 0 }); };
      send('pointerdown', x, y); prove(rig, x, y);
      const { size } = s.state.selection;
      click();
      assert.ok(s.font === font && s.state.glyph === 'n' && s.state.selection.size <= Math.max(size, 2), `${where}: one click`);
      if (what === 'a point') { click(); assert.equal(s.state.undoStack.at(-1)?.label, 'Toggle smooth', `${where}: two are a double click`); }
      const clicks = now.clicks, empty = at(700, 700);
      send('pointerdown', empty.x, empty.y);
      send(...(proof === 'the pointer cancelled' ? /** @type {const} */ (['pointercancel', empty.x, empty.y]) : /** @type {const} */ (['pointermove', empty.x, empty.y])), 1, { buttons: 0 });
      assert.equal(now.clicks, clicks, `${where}: a press on empty canvas`);
    } finally { rig.dispose(); }
  }
});

test('a new press on the thing just dragged, its release unheard, begins a drag of its own (issue #754)', () => {
  const { s, send, at, node, dispose } = pressRig();
  try {
    const { x, y } = at(290, 505);
    send('pointerdown', x, y); send('pointermove', x + 20, y);
    send('pointerdown', x + 20, y); send('pointermove', x + 30, y); send('pointerup', x + 30, y, 1, { buttons: 0 });
    assert.deepEqual([...node('n16'), s.state.undoStack.length], [350, 505, 2]);
  } finally { dispose(); }
});

test('every other drag on the canvas ends with a lost release too (issue #754)', () => {
  for (const [proof, prove] of Object.entries(PROOFS)) {
    const rig = pressRig(), { s, now, view, pen, nav, select, send, at } = rig;
    try {
      const { font } = s, { x, y } = at(-40, 640), far = at(600, -40);
      const hover = () => send('pointermove', x + 200, y + 200, 1, { buttons: 0 });
      for (const lasso of [false, true]) {
        now.lasso = lasso;
        send('pointerdown', x, y); send('pointermove', at(130, 640).x, y); send('pointermove', at(130, 640).x, far.y);
        const { size } = s.state.selection;
        assert.ok(size && select.ui.marquee, proof);
        send(...(proof === 'the capture lost' ? /** @type {const} */ (['lostpointercapture', 0, 0]) : proof === 'the pointer cancelled' ? /** @type {const} */ (['pointercancel', 0, 0]) : /** @type {const} */ (['pointermove', far.x, far.y])), 1, { buttons: 0 });
        hover();
        assert.deepEqual([s.state.selection.size, select.ui.marquee, select.dragging], [size, null, false], `${proof}: ${lasso ? 'a Lasso' : 'a marquee'} keeps what it had taken`);
      }
      const seen = () => [view.zoom, view.tx, view.ty];
      send('pointerdown', x, y, 1, { button: 1, buttons: 4 }); send('pointermove', x + 20, y, 1, { buttons: 4 });
      let was = seen();
      prove(rig, x, y); hover();
      assert.deepEqual(seen(), was, `${proof}: a pan with the middle button`);
      now.tool = 'hand';
      send('pointerdown', x, y); send('pointermove', x + 20, y);
      was = seen();
      if (proof === 'a press on empty canvas') hover(); else prove(rig, x, y); // the Hand pans with that press, or not at all
      hover();
      assert.deepEqual(seen(), was, `${proof}: the Hand`);
      now.tool = 'zoom';
      send('pointerdown', x, y); send('pointermove', x + 60, y + 60);
      if (proof === 'a press on empty canvas') hover(); else prove(rig, x, y);
      assert.deepEqual([seen(), nav.ui.marquee, nav.dragging], [was, null, false], `${proof}: a Zoom box zooms nothing`);
      now.tool = 'pen';
      const handles = () => /** @type {any[]} */ (pen.overlay()).filter((o) => o.cls === 'pen-handle').map((o) => Math.round(o.p.x));
      const p = at(300, 250);
      send('pointerdown', p.x, p.y); send('pointermove', p.x + 20, p.y);
      const pulled = handles();
      if (proof === 'a press on empty canvas') hover(); else prove(rig, p.x, p.y);
      hover();
      assert.deepEqual([pen.drawing, pen.pressing, handles()], [true, false, pulled], `${proof}: the Pen lets go of its handle and keeps its draft`);
      pen.cancel();
      assert.ok(s.font === font, `${proof}: nothing is written`);
      // The press that closes a path closes it.
      for (const [px, py] of [[500, 250], [600, 250], [600, 350]]) { const q = at(px, py); send('pointerdown', q.x, q.y); send('pointerup', q.x, q.y, 1, { buttons: 0 }); }
      const q = at(500, 250);
      send('pointerdown', q.x, q.y);
      if (proof === 'a press on empty canvas') hover(); else prove(rig, q.x, q.y);
      assert.deepEqual([s.state.undoStack.map((/** @type {any} */ u) => u.label), pen.drawing], [['Draw path'], false], `${proof}: the closing press`);
    } finally { rig.dispose(); }
  }
});

test('a lost press that no longer has the drag ends nothing, and a lost capture does not say that the button is up (issue #754)', () => {
  const { s, send, at, node, presses, dispose } = pressRig();
  try {
    const { x, y } = at(290, 505), empty = at(700, 700);
    send('pointerdown', empty.x, empty.y); // the mouse; its release is lost, and a finger takes the drag
    send('pointerdown', x, y, 2); send('pointermove', x + 20, y, 2);
    send('lostpointercapture', empty.x, empty.y);
    send('pointermove', empty.x, empty.y, 1, { buttons: 0, off: true });
    send('pointermove', x + 40, y, 2); send('pointerup', x + 40, y, 2);
    assert.deepEqual([...node('n16'), s.state.undoStack.length], [370, 505, 1]);
    send('pointerdown', x + 40, y); send('lostpointercapture', x + 40, y);
    assert.equal(presses.held, true, 'nothing may move under a button that is still down');
    send('pointerup', x + 40, y);
    assert.equal(presses.held, false);
  } finally { dispose(); }
});

test('a second button that comes and goes leaves a drag going, and a release the stage does not hear ends it (issue #754)', () => {
  for (const off of [false, true]) {
    const { s, send, at, node, select, dispose } = pressRig();
    try {
      const { x, y } = at(290, 505);
      send('pointerdown', x, y); send('pointermove', x + 20, y);
      send('pointermove', x + 20, y, 1, { buttons: 5 }); send('lostpointercapture', x + 20, y, 1, { buttons: 1 }); // as Chromium does
      send('pointermove', x + 40, y); send('pointerup', x + 90, y, 1, { buttons: 0, off });
      assert.deepEqual([...node('n16'), s.state.undoStack.length, select.dragging], [370, 505, 1, false], `on a pane ${off}`);
    } finally { dispose(); }
  }
});

test('an undo or a redo drops an open drag, and what it took can come back (issue #754)', () => {
  const step = (/** @type {any} */ s, /** @type {string} */ glyph) => s.tools.edit([{ op: 'moveNodes', args: { ids: ['n2'], dx: 0, dy: 10 }, glyph }], { why: 'step' });
  for (const action of ['undo', 'redo']) for (const key of [false, true]) for (const glyph of ['n', 'v']) for (const lost of [false, true]) {
    const where = `${action} in ${glyph}, by key ${key}, release lost ${lost}`, { s, page, send, at, node, select, dispose } = pressRig();
    try {
      step(s, glyph); step(s, glyph); s.tools.history('undo');
      const { x, y } = at(290, 505), was = node('n16');
      send('pointerdown', x, y); send('pointermove', x + 20, y);
      if (key) page.hear(Object.assign(new Event('keydown'), { key: 'z', code: 'KeyZ', metaKey: IS_MAC, ctrlKey: !IS_MAC, shiftKey: action === 'redo' })); else s.tools.history(action);
      assert.deepEqual([s.state.preview, select.dragging, s.state.undoStack.length], [null, false, action === 'undo' ? 0 : 2], where);
      send('pointermove', x + 40, y, 1, { buttons: lost ? 0 : 1 }); send('pointerup', x + 40, y, 1, { buttons: 0 });
      assert.deepEqual([node('n16'), s.state.redoStack.length], [was, action === 'undo' ? 2 : 0], `${where}: nothing is written later`);
    } finally { dispose(); }
  }
  // With nothing to take back, the key drops the drag all the same. The Pen's closing press closes nothing, and its draft stays.
  const { s, now, page, pen, send, at, dispose } = pressRig();
  try {
    const { font } = s, n16 = at(290, 505);
    send('pointerdown', n16.x, n16.y); send('pointermove', n16.x + 20, n16.y);
    page.hear(Object.assign(new Event('keydown'), { key: 'z', code: 'KeyZ', metaKey: IS_MAC, ctrlKey: !IS_MAC }));
    send('pointermove', n16.x + 40, n16.y, 1, { buttons: 0 });
    assert.ok(s.font === font && !s.state.preview, 'nothing to undo');
    step(s, 'v'); now.tool = 'pen';
    for (const [px, py] of [[500, 250], [600, 250], [600, 350]]) { const q = at(px, py); send('pointerdown', q.x, q.y); send('pointerup', q.x, q.y, 1, { buttons: 0 }); }
    const q = at(500, 250);
    send('pointerdown', q.x, q.y); s.tools.history('undo'); send('pointermove', q.x, q.y, 1, { buttons: 0 });
    assert.deepEqual([pen.drawing, pen.pressing, s.state.undoStack.length, s.state.redoStack.length], [true, false, 0, 1]);
    const click = (/** @type {{ x: number, y: number }} */ c) => { send('pointerdown', c.x, c.y); send('pointerup', c.x, c.y, 1, { buttons: 0 }); };
    click(at(500, 400));
    assert.ok(pen.drawing, 'a press elsewhere goes on with the path');
    click(q);
    assert.equal(s.state.undoStack.at(-1)?.label, 'Draw path', 'one on the first node closes it');
  } finally { dispose(); }
});

test('a half that is disposed of leaves no subscription behind (rule P7)', () => {
  const heard = new Set(), rig = pressRig({ before: (s) => {
    const { subscribe } = s;
    s.subscribe = (/** @type {any} */ fn) => { heard.add(fn); const off = subscribe(fn); return () => { heard.delete(fn); off(); }; };
  } });
  try { assert.equal(heard.size, 4, 'the press rule, the Pen, and the Select tool twice'); } finally { rig.dispose(); }
  assert.equal(heard.size, 0);
});

test('a second finger is read where it lands, not where the first one is held (issue #958)', () => {
  for (const [name, [there, scene]] of Object.entries(CANVAS_GOES)) for (const px of [0, 3, 9, 20]) {
    const where = `${name}, after ${px} px`;
    const { s, home, view, send, go, at, node, dispose } = pressRig();
    try {
      const before = s.font, first = at(290, 505), empty = { x: there.left + 300, y: there.top + 60 };
      send('pointerdown', first.x, first.y, 2);
      if (px) send('pointermove', first.x + px, first.y, 2);
      go(there, scene);
      for (let i = 0; i < 2; i++) {
        send('pointerdown', empty.x, empty.y, 3);
        assert.equal(view.holding, false, `${where}: tap ${i + 1}`);
        send('pointerup', empty.x, empty.y, 3);
        assert.deepEqual([...s.state.selection], [], `${where}: tap ${i + 1} on empty canvas selects nothing`);
      }
      send('pointermove', first.x + 30, first.y, 2); send('pointerup', first.x + 30, first.y, 2);
      assert.ok(s.font === before && !s.state.undoStack.length, `${where}: a double tap on empty canvas edits nothing`);
      // The second finger's own drag, begun on the canvas as it is now, stops when that goes; the first finger does not move it on.
      go(home, 'letter');
      const n16 = at(290, 505);
      send('pointerdown', n16.x + 200, n16.y, 2);
      send('pointerdown', n16.x, n16.y, 3); send('pointermove', n16.x + 20, n16.y, 3);
      go(there, scene);
      send('pointermove', n16.x + 260, n16.y, 2); send('pointermove', n16.x + 40, n16.y, 3);
      send('pointerup', n16.x + 40, n16.y, 3); send('pointerup', n16.x + 260, n16.y, 2);
      assert.deepEqual([...node('n16'), s.state.undoStack.length], [330, 505, 1], `${where}: the second finger's drag`);
    } finally { dispose(); }
  }
});

test('a drag frame that redraws two editing halves stays inside the frame budget', () => {
  const s = createSession({ font: createSampleFont(), glyph: 'n' });
  s.canvas.setSplit('masters');
  s.canvas.setSelection(['n2']);
  const halves = [fakeHalf('main', () => 'letter'), fakeHalf('split', () => 'masters')];
  let layer = s.layer;
  const times = [];
  for (let i = 0; i < 45; i++) {
    // What a drag does each frame: one op on the layer, then every editing half redraws from it.
    layer = registry.apply(layer, { op: 'moveNodes', args: { ids: ['n2'], dx: i % 2 ? -1 : 1, dy: 0 } }).layer;
    const t0 = performance.now();
    const shared = sharedParts(s, layer);
    for (const h of halves) drawHalf(h, s, shared);
    times.push(performance.now() - t0);
  }
  const ms = median(times.slice(5));
  assert.ok(ms < BUDGET_MS, `two halves took ${ms.toFixed(2)} ms a frame (median), over the ${BUDGET_MS} ms budget`);
});

test('the mark cloud is drawn on a selected anchor in an editing half, and not in the Masters half', async () => {
  const s = createSession({ font: createSampleFont(), glyph: 'n' });
  const r = await runCommand(s, 'edit [{"op":"addAnchor","args":{"name":"top","x":280,"y":560}},{"op":"addAnchor","args":{"name":"_top","x":10,"y":20},"glyph":"v"}] -- Anchors');
  assert.ok(r.applied, JSON.stringify(r));
  const top = s.layer.anchors.find((a) => a.name === 'top');
  s.canvas.setSelection([top.id]);
  const main = fakeHalf('main', () => 'letter');
  const split = fakeHalf('split', () => 'masters');
  for (const h of [main, split]) drawHalf(h, s, sharedParts(s));
  const clouds = (h) => h.stage.groups.context.innerHTML.match(/<path class="context cloud"[^>]*>/g) ?? [];
  assert.equal(clouds(main).length, 1, 'v is drawn once, as a cloud mark');
  assert.match(clouds(main)[0], /transform="translate\(270 540\)"/, 'moved so v\'s _top sits on n\'s top');
  assert.deepEqual(clouds(split), [], 'the Masters scene draws no cloud');
  s.canvas.setSelection([]);
  drawHalf(main, s, sharedParts(s));
  assert.deepEqual(clouds(main), [], 'nothing selected, no cloud');
});

test('the View menu hides parts in both halves: the stage carries data-hide, and hidden anchors are not drawn', async () => {
  const s = createSession({ font: createSampleFont(), glyph: 'n' });
  s.tools.edit([{ op: 'addAnchor', args: { name: 'top', x: 250, y: 600 } }], { why: 'An anchor to hide' });
  await runCommand(s, 'scene split masters');
  const halves = [fakeHalf('main', () => 'letter'), fakeHalf('split', () => 'masters')];
  const draw = () => { for (const h of halves) drawHalf(h, s, sharedParts(s)); };
  const anchorsDrawn = (h) => h.stage.groups.selection.innerHTML.includes('class="anchor');
  draw();
  for (const h of halves) assert.ok(!h.svg.dataset.hide && anchorsDrawn(h), `${h.name}: all shown at first`);
  await runCommand(s, 'scene show nodes off');
  await runCommand(s, 'scene show anchors off');
  draw();
  for (const h of halves) {
    assert.equal(h.svg.dataset.hide, 'nodes anchors', `${h.name}: the stage names the hidden parts for app.css`);
    assert.equal(anchorsDrawn(h), false, `${h.name}: the renderer leaves the anchors out`);
  }
  await runCommand(s, 'scene show nodes on');
  await runCommand(s, 'scene show anchors on');
  draw();
  for (const h of halves) assert.ok(h.svg.dataset.hide === '' && anchorsDrawn(h), `${h.name}: shown again`);
});

test('every view part the renderer does not leave out has a data-hide rule in app.css that names a stage group', () => {
  const css = readFileSync(new URL('../src/app.css', import.meta.url), 'utf8');
  const groups = Object.keys(createStage(/** @type {any} */ (fakeSvg())).groups);
  const byRenderer = new Set(['anchors']); // drawHalf passes anchors: false (the test above)
  for (const { id } of VIEW_PARTS.filter((p) => !byRenderer.has(p.id))) {
    const rules = [...css.matchAll(new RegExp(`\\.stage\\[data-hide~="${id}"\\] ([^,{]+)`, 'g'))].map((m) => m[1].trim());
    assert.ok(rules.length > 0, `app.css hides ${id}`);
    for (const target of rules) {
      const layer = target.match(/^\[data-layer="([^"]+)"\]$/)?.[1];
      if (layer) assert.ok(groups.includes(layer), `${id}: [data-layer="${layer}"] is a group of the stage`);
      else assert.match(target, /^\.outline(-fill|\.live)$/, `${id}: hides the outline's fill`);
    }
  }
  // With the fill hidden, a live treatment's outline is a stroke like the others: one screen pixel at any zoom.
  assert.match(css.match(/\.stage\[data-hide~="fill"\] \.outline\.live \{([^}]*)\}/)?.[1] ?? '', /vector-effect: non-scaling-stroke/);
});
