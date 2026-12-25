// The tension slider's drag (src/canvas/tensionControl.js): it writes in the
// glyph and master it began in, with the value it had when the slider, its
// curve or its glyph went (issue #968). The page's part is a stand-in here;
// scripts/drawing-smoke.cjs drives the real slider.

import test from 'node:test';
import assert from 'node:assert/strict';
import { createSession } from '../src/agent/session.js';
import { createSampleFont } from '../src/data/sampleFont.js';
import { mountTensionControl } from '../src/canvas/tensionControl.js';
import { tensionTarget } from '../src/canvas/selectionActions.js';
import { findPoint } from '../src/core/model.js';

/** What listens on the page or on the slider. @returns {any} */
function ears() {
  const on = /** @type {{ type: string, fn: (e: any) => void, capture: boolean }[]} */ ([]);
  return {
    on,
    addEventListener(/** @type {string} */ type, /** @type {any} */ fn, { capture = false, signal = /** @type {any} */ (null) } = {}) {
      const ear = { type, fn, capture };
      on.push(ear);
      signal?.addEventListener('abort', () => on.splice(on.indexOf(ear), 1));
    },
    hear(/** @type {any} */ e, capture = false) { for (const ear of [...on]) if (ear.type === e.type && ear.capture === capture) ear.fn(e); },
  };
}

/** The slider for h14 of n in Light, its page and its half of the canvas. */
function sliderRig() {
  const kept = globalThis.window, page = ears(), ac = new AbortController();
  Object.assign(globalThis, { window: page });
  const input = /** @type {any} */ ({ ...ears(), value: '', hidden: false, thumb: 0, blurred: 0, off: false, get disabled() { return input.off; }, set disabled(off) { input.off = off; if (off) input.thumb = 0; }, blur() { input.blurred++; } });
  const parts = /** @type {any} */ ({ input, output: { value: '' }, '[data-label]': { textContent: '' } });
  const root = /** @type {any} */ ({ innerHTML: '', hidden: true, right: 960, querySelector: (/** @type {string} */ q) => parts[q], getBoundingClientRect: () => ({ right: root.hidden ? 0 : root.right }) });
  const s = createSession({ font: createSampleFont(), glyph: 'n' }), heard = new Set(), errors = /** @type {string[]} */ ([]);
  const { subscribe } = s;
  s.subscribe = (/** @type {any} */ fn) => { heard.add(fn); const off = subscribe(fn); return () => { heard.delete(fn); off(); }; };
  const control = mountTensionControl({ session: s, root, signal: ac.signal, onStatus: (x) => { if (x.error) errors.push(x.error); } });
  const [light, bold] = s.font.masters.map((/** @type {any} */ m) => m.id);
  s.canvas.setSelection(['h14']);
  control.update();
  /** An event at the slider, or elsewhere on the page, in a browser's order: the page's capture, the slider, the page. Whether the rest of the page hears it. */
  const fire = (/** @type {string} */ type, pointerId = 1, at = input, key = '') => {
    const e = { type, pointerId, key, target: at, on: true, stopPropagation() { e.on = false; } };
    page.hear(e, true);
    if (e.on && at === input) input.hear(e);
    if (e.on) page.hear(e);
    if (type === 'pointerdown' && at === input) input.thumb = pointerId;
    if (type === 'pointerup' && pointerId === input.thumb && !root.hidden) input.thumb = 0; // WebKit keeps the thumb of a slider that has gone
    return e.on;
  };
  const set = (/** @type {number} */ v) => { input.value = String(v); fire('input'); };
  /** The pointer moves, and the thumb with it while the browser holds it, button down or not. */
  const to = (/** @type {number} */ v) => { if (input.thumb) set(v); };
  return {
    escape: (at = /** @type {any} */ (null)) => fire('keydown', undefined, at, 'Escape'), // heard on the page: WebKit gives the slider no focus
    /** A key on the slider that takes it to v. */
    key: (/** @type {number} */ v) => { fire('keydown', undefined, input, 'ArrowRight'); set(v); fire('change'); fire('keyup'); },
    /** An assistive tool: no press and no key. */
    tool: (/** @type {number} */ v) => { set(v); fire('change'); },
    /** A handle of n in Light on another curve than h14's. */
    otherHandle: () => s.layer.paths[0].points.find((/** @type {any} */ q) => { const t = q.kind === 'handle' && tensionTarget(s.layer, new Set([q.id])); return t && 'segment' in t && t.segment !== /** @type {any} */ (tensionTarget(s.layer, new Set(['h14']))).segment; }).id,
    text: () => parts.output.value,
    s, light, bold, input, root, page, heard, errors, control, fire,
    /** The page redraws the slider, as app.js does after each change. */
    act: (/** @type {() => void} */ change) => { change(); control.update(); },
    to, set,
    /** Every glyph but the master's own drawing of n, and that drawing. */
    drawn: (/** @type {any} */ font = s.font) => [JSON.stringify(font.glyphs.n?.layers[light].paths), JSON.stringify([font.glyphs.n?.layers[bold], font.glyphs.v, font.glyphs.o])],
    dispose: () => { ac.abort(); Object.assign(globalThis, { window: kept }); },
  };
}

/** The paths of n in Light with the tension of h14's curve at v. */
function wanted(/** @type {number} */ v) {
  const s = createSession({ font: createSampleFont(), glyph: 'n' });
  const { path, index } = /** @type {any} */ (findPoint(s.layer, 'h14'));
  const end = path.points.slice(index).find((/** @type {any} */ q) => q.kind === 'node');
  s.canvas.commitSteps([{ op: 'setTension', args: { segments: [end.id.replace('n', 's')], tension: v } }], 'Set tension');
  return JSON.stringify(s.layer.paths);
}

/** What can come between a slider and its drag. */
const LEAVES = /** @type {Record<string, (r: any) => void>} */ ({
  'Bold': (r) => r.s.canvas.setMaster(r.bold),
  'Bold with the same handle selected': (r) => { r.s.canvas.setMaster(r.bold); r.s.canvas.setSelection(['h14']); },
  'Bold and back at once': (r) => { r.s.canvas.setMaster(r.bold); r.s.canvas.setMaster(r.light); r.s.canvas.setSelection(['h14']); },
  'v': (r) => r.s.canvas.setGlyph('v'),
  'Proof': (r) => r.s.canvas.setScene('proof'),
  'Proof and back at once': (r) => { r.s.canvas.setScene('proof'); r.s.canvas.setScene('letter'); },
  'Split, which moves the slider': (r) => { r.s.canvas.setSplit('letter'); r.root.right = 500; },
  'another curve': (r) => r.s.canvas.setSelection([r.otherHandle()]),
  'another selection': (r) => r.s.canvas.setSelection(['n2'], { byAgent: true }),
});

test('the slider\'s drag writes the value it had where it began, whatever takes the slider away (issue #968)', () => {
  const want = wanted(0.74);
  for (const [name, leave] of Object.entries(LEAVES)) {
    const r = sliderRig();
    try {
      const others = r.drawn()[1];
      r.fire('pointerdown'); r.to(0.7); r.to(0.74);
      r.act(() => leave(r));
      const elsewhere = r.s.state.glyph !== 'n' || r.s.state.master !== r.light;
      assert.equal(!!r.s.state.preview, !elsewhere, `${name}: drawn only where it began`);
      if (r.root.hidden) r.fire('change'); // as a browser does for a slider that is hidden, with the button still down
      assert.equal(r.s.state.undoStack.length, 0, `${name}: nothing before the release`);
      r.to(1); // what the pointer gives from now on is no value for this curve
      if (!elsewhere && !r.root.hidden && !name.startsWith('another')) assert.equal(r.input.value, '0.74', `${name}: the slider stays at what it had`);
      const view = [r.s.state.glyph, r.s.state.master, r.s.state.scene];
      r.fire('pointerup', 1, null); // a hidden slider hears no release
      r.control.update(); r.fire('change');
      assert.deepEqual(r.drawn(), [want, others], name);
      assert.deepEqual([r.s.state.undoStack.map((/** @type {any} */ u) => u.label), r.s.state.preview, r.s.state.glyph, r.s.state.master, r.s.state.scene], [['Set tension'], null, ...view], name);
    } finally { r.dispose(); }
  }
});

test('a slider that stays goes on, and the next drag starts afresh (issue #968)', () => {
  const STAYS = /** @type {Record<string, (r: any) => void>} */ ({
    'nothing': () => {}, 'another finger pressed': (r) => r.fire('pointerdown', 7, null), 'another finger on the slider': (r) => r.fire('pointerdown', 7), 'another finger let go': (r) => r.fire('pointerup', 7, null), 'Line': (r) => r.s.canvas.setScene('line'), 'an edit of v': (r) => r.s.tools.edit([{ op: 'moveNodes', args: { ids: ['n2'], dx: 0, dy: 9 }, glyph: 'v' }], { why: 'agent' }),
    'a rename': (r) => r.s.tools.edit([{ op: 'renameGlyph', args: { glyph: 'n', to: 'n.alt' } }], { why: 'agent' }),
  });
  for (const [name, meanwhile] of Object.entries(STAYS)) {
    const r = sliderRig();
    try {
      r.fire('pointerdown'); r.to(0.74); r.act(() => meanwhile(r)); r.to(0.9);
      r.fire('pointerup'); r.control.update();
      assert.equal(JSON.stringify(r.s.layer.paths), wanted(0.9), name);
      assert.equal(r.s.state.undoStack.filter((/** @type {any} */ u) => u.label === 'Set tension').length, 1, name);
    } finally { r.dispose(); }
  }
  const r = sliderRig();
  try {
    r.fire('pointerdown'); r.to(0.74); r.act(() => LEAVES['Bold with the same handle selected'](r)); r.fire('pointerup'); r.control.update();
    const light = r.drawn()[0];
    r.fire('pointerdown'); r.to(0.9); r.fire('pointerup');
    assert.ok(r.drawn()[0] === light && r.s.state.undoStack.length === 2, 'the next one is Bold\'s');
    r.control.update();
    r.act(() => { r.s.canvas.setMaster(r.light); r.s.canvas.setSelection(['h14']); });
    r.fire('pointerdown'); r.to(0.7); r.act(() => LEAVES['Bold with the same handle selected'](r)); r.fire('pointerup', 1, null); r.tool(0.7);
    assert.equal(r.s.state.undoStack.length, 4, 'the value just let go in Light is a change in Bold');
  } finally { r.dispose(); }
});

test('a slider let go where it was, or with Escape, writes nothing, and says nothing when its glyph is gone', () => {
  const r = sliderRig();
  try {
    const font = r.s.font, start = Number(r.input.value);
    r.fire('pointerdown'); r.to(0.9); r.to(start); r.fire('pointerup');
    assert.ok(r.s.font === font && !r.s.state.preview, 'back at the start');
    r.fire('pointerdown'); r.to(0.9);
    r.escape(); r.fire('pointerup');
    assert.ok(r.s.font === font && !r.s.state.preview && Number(r.input.value) === start, 'Escape');
    r.fire('pointerdown'); r.to(0.9);
    r.act(() => r.s.tools.edit([{ op: 'deleteGlyph', args: { glyph: 'n' } }], { why: 'gone' }));
    const gone = r.s.font;
    r.fire('pointerup');
    assert.ok(r.s.font === gone && !r.s.state.preview && !r.errors.length, 'the glyph is gone');
  } finally { r.dispose(); }
});

test('Escape ends the slider\'s drag for good, wherever it is heard, and drops it too when the slider has gone (issue #968)', () => {
  for (const [name, leave] of Object.entries({ 'in view': () => {}, ...LEAVES })) {
    const r = sliderRig();
    try {
      const { font } = r.s, start = r.input.value;
      r.fire('pointerdown'); r.to(0.74); r.act(() => leave(r)); r.escape(); r.control.update();
      assert.ok(!r.s.state.preview, `${name}: nothing left on the canvas`);
      r.to(0.9); r.control.update();
      assert.ok(!r.s.state.preview, `${name}: the pointer still down gives nothing`);
      if (name === 'in view') assert.equal(r.input.value, start);
      r.fire('pointerup');
      assert.ok(r.s.font === font, `${name}: nothing written`);
    } finally { r.dispose(); }
  }
});

test('Escape takes away only the slider\'s own preview, and the next key counts (issue #968)', () => {
  const r = sliderRig();
  try {
    r.set(0.9); r.escape(); r.key(0.74); r.control.update();
    assert.deepEqual([r.drawn()[0], r.s.state.undoStack.length], [wanted(0.74), 1], 'a key after Escape');
    r.fire('pointerdown'); r.to(0.9);
    r.act(() => r.s.canvas.setGlyph('v'));
    r.s.canvas.preview(r.s.glyph); // someone else's, in the glyph that came up
    r.escape(); r.fire('pointerup');
    assert.ok(r.s.state.preview, 'v keeps its preview');
  } finally { r.dispose(); }
});

test('an undo or a redo while the slider is held drops its drag, and what was undone can come back (#977)', () => {
  for (const press of [true, false]) for (const back of ['undo', 'redo']) {
    const r = sliderRig(), { history } = r.s.tools, where = `${back}, by a press ${press}`;
    try {
      r.s.tools.edit([{ op: 'setWidth', args: { width: 640 } }], { why: 'Wider' });
      if (back === 'redo') history('undo');
      if (press) r.fire('pointerdown');
      r.set(0.74);
      assert.ok(r.s.state.preview, where);
      r.act(() => history(back));
      assert.equal(r.s.state.preview, null, where);
      if (press) r.to(0.8);
      r.fire('pointerup'); r.fire('change');
      if (press) assert.equal(r.input.blurred, 1, `${where}: the keys go back to the canvas`);
      const { undoStack, redoStack } = r.s.state;
      assert.deepEqual([undoStack.length, redoStack.length], back === 'undo' ? [0, 1] : [1, 0], where);
      if (back === 'undo') { history('redo'); assert.equal(r.s.layer.width, 640, where); }
      r.control.update(); r.fire('pointerdown'); r.to(0.9); r.fire('pointerup');
      assert.equal(r.drawn()[0], wanted(0.9), `${where}: the next press`);
    } finally { r.dispose(); }
  }
});

test('a slider\'s drag that was left before the undo is dropped by it too (#977)', () => {
  const r = sliderRig();
  try {
    r.s.tools.edit([{ op: 'setWidth', args: { width: 640 } }], { why: 'Wider' });
    r.fire('pointerdown'); r.to(0.74); r.act(() => LEAVES.Proof(r)); r.act(() => r.s.tools.history('undo'));
    r.fire('pointerup', 1, null);
    assert.deepEqual([r.s.state.undoStack.length, r.s.state.redoStack.length, r.s.state.preview], [0, 1, null]);
  } finally { r.dispose(); }
});

test('a drag that is taken away lets go of the thumb, so the pointer over the slider later moves nothing (issue #968)', () => {
  for (const [name, leave] of Object.entries({ ...LEAVES, Escape: (/** @type {any} */ r) => r.escape(), 'Escape, then Proof': (/** @type {any} */ r) => { r.escape(); LEAVES.Proof(r); }, 'Split, then Proof': (/** @type {any} */ r) => { LEAVES['Split, which moves the slider'](r); r.to(0.8); LEAVES.Proof(r); r.root.right = 960; } })) for (const press of [false, true]) {
    const r = sliderRig();
    try {
      r.fire('pointerdown'); if (!press) r.to(0.74);
      r.act(() => leave(r)); r.to(0.8); r.fire('pointerup', 1, null);
      assert.equal(r.input.disabled, false, `${name}, press only ${press}: the slider can be used again`);
      r.act(() => { r.s.canvas.setSplit(null); r.s.canvas.setScene('letter'); r.s.canvas.setGlyph('n'); r.s.canvas.setMaster(r.light); r.s.canvas.setSelection(['h14']); });
      const { font } = r.s, { value } = r.input;
      r.to(0.6);
      assert.ok(!r.s.state.preview, `${name}, press only ${press}: nothing shows of it`);
      r.fire('pointerdown', 1, null); r.fire('pointerup', 1, null); r.control.update();
      assert.ok(r.s.font === font && !r.s.state.preview && r.input.value === value, `${name}, press only ${press}`);
      r.fire('pointerdown'); r.to(0.9); r.fire('pointerup');
      assert.equal(r.drawn()[0], wanted(0.9), `${name}: the next press`);
    } finally { r.dispose(); }
  }
});

test('a finger that goes on after the drag has ended writes nothing more, though it still moves the slider (issue #968)', () => {
  for (const [name, leave] of Object.entries({ ...LEAVES, Escape: (/** @type {any} */ r) => r.escape() })) {
    const r = sliderRig();
    try {
      const [before] = r.drawn();
      r.fire('pointerdown'); r.to(0.74); r.act(() => leave(r));
      r.set(0.9); r.fire('change'); r.fire('pointerup', 1, null); r.fire('change');
      assert.deepEqual([r.drawn()[0], r.s.state.preview], [name === 'Escape' ? before : wanted(0.74), null], name);
    } finally { r.dispose(); }
  }
});

test('a change with no press and no key, as an assistive tool makes it, is written once (issue #968)', () => {
  const r = sliderRig();
  try {
    const start = Number(r.input.value);
    r.tool(0.74);
    assert.deepEqual([r.drawn()[0], r.s.state.undoStack.length, r.s.state.preview], [wanted(0.74), 1, null]);
    r.tool(0.8); r.tool(start); // several before the page refills the slider
    assert.deepEqual([r.s.state.undoStack.length, r.s.state.preview], [3, null], 'one step each');
    r.control.update();
    r.fire('change');
    assert.equal(r.s.state.undoStack.length, 3, 'a change with nothing before it is none');
    r.act(() => LEAVES['Bold with the same handle selected'](r)); r.tool(0.9);
    assert.equal(r.s.state.undoStack.length, 4, 'in Bold');
  } finally { r.dispose(); }
});

test('a value with no change after it is dropped by what comes next (issue #968)', () => {
  for (const [name, next] of Object.entries({ ...LEAVES, Escape: (/** @type {any} */ r) => r.escape(), 'a press elsewhere': (/** @type {any} */ r) => r.fire('pointerdown', 1, null), 'a press on it': (/** @type {any} */ r) => { r.fire('pointerdown'); r.fire('pointerup'); } })) {
    if (name.startsWith('Split')) continue; // the slider only moves: the value stays shown, waiting for its change
    const r = sliderRig();
    try {
      const { font } = r.s;
      r.set(0.74); r.act(() => next(r)); r.fire('change');
      assert.ok(r.s.font === font && !r.s.state.preview, name);
    } finally { r.dispose(); }
  }
});

test('a drag whose release is never heard is dropped by the next press, and a cancelled pointer lets go (issue #968)', () => {
  for (const at of ['slider', 'canvas']) for (const escaped of [false, true]) {
    const r = sliderRig();
    try {
      const { font } = r.s, on = at === 'slider' ? r.input : null;
      r.fire('pointerdown'); r.to(0.9);
      if (escaped) r.escape();
      r.fire('pointerdown', 1, on); r.fire('pointerup', 1, on);
      assert.ok(r.s.font === font && !r.s.state.preview, `${at}, escaped ${escaped}`);
      r.control.update();
      r.fire('pointerdown'); r.to(0.74); r.fire('pointercancel', 1, null);
      assert.deepEqual([r.drawn()[0], r.s.state.undoStack.length], [wanted(0.74), 1], `${at}: the next drag`);
      r.control.update();
      r.fire('pointerdown'); r.to(0.6); r.fire('pointerdown'); r.to(0.9); r.fire('pointerup');
      assert.deepEqual([r.drawn()[0], r.s.state.undoStack.length], [wanted(0.9), 2], `${at}: the press after a lost release begins a drag of its own`);
    } finally { r.dispose(); }
  }
});

test('letting go of the slider hands the focus back to the canvas, whether it wrote or not', () => {
  const r = sliderRig();
  try {
    const start = Number(r.input.value);
    r.fire('pointerdown'); r.to(0.74); r.fire('pointerup');
    assert.deepEqual([r.s.state.undoStack.length, r.input.blurred], [1, 1]);
    r.s.tools.history('undo'); r.control.update();
    r.fire('pointerdown'); r.to(0.8); r.to(start); r.fire('pointerup');
    assert.deepEqual([r.s.state.undoStack.length, r.input.blurred], [0, 2], 'let go where it began');
    r.fire('pointerdown'); r.fire('pointerup');
    assert.equal(r.input.blurred, 2, 'a press that moved nothing leaves the focus where the press put it');
  } finally { r.dispose(); }
});

test('a key writes once for each change, and none during a drag', () => {
  const r = sliderRig();
  try {
    r.key(0.7); r.control.update(); r.key(0.74); r.control.update();
    assert.deepEqual([r.drawn()[0], r.s.state.undoStack.length], [wanted(0.74), 2]);
    r.fire('keydown'); r.set(0.7); r.fire('keyup'); r.control.update();
    assert.equal(r.s.state.undoStack.length, 3, 'WebKit sends no change for the value of the last one');
    r.key(0.74); r.control.update();
    r.fire('pointerdown'); r.to(0.8); r.key(0.81);
    assert.equal(r.s.state.undoStack.length, 4, 'the button is still down');
    r.to(0.9); r.fire('pointerup');
    assert.deepEqual([r.drawn()[0], r.s.state.undoStack.length], [wanted(0.9), 5]);
  } finally { r.dispose(); }
});

test('Escape is the slider\'s only during its drag or with the focus on it; every other key and Escape is the page\'s (issue #968)', () => {
  const r = sliderRig();
  let canvas = 0; // what the canvas hears: it listens on the page too, and did so first
  r.page.on.unshift({ type: 'keydown', capture: false, fn: () => { canvas++; } });
  try {
    assert.ok(r.escape(), 'no drag, elsewhere');
    assert.ok(!r.escape(r.input) && r.input.blurred === 1, 'no drag, on the slider: the focus goes back to the canvas');
    r.fire('pointerdown'); r.to(0.9);
    assert.ok(r.fire('keydown', undefined, null, 'a') && r.s.state.preview, 'another key during a drag');
    canvas = 0;
    assert.ok(!r.escape() && !canvas && r.input.blurred === 2 && !r.s.state.preview, 'during a drag, before the canvas hears it');
    r.to(0.8);
    assert.ok(r.escape() && !r.s.state.preview, 'the drag has ended, the button still down');
    r.fire('pointerup');
    r.fire('pointerdown'); r.to(0.9); r.act(() => r.s.canvas.setSelection(['n2']));
    assert.ok(r.escape(), 'another finger on n2: the canvas hears it');
    r.fire('pointerup', 1, null);
    assert.equal(r.s.state.undoStack.length, 0);
  } finally { r.dispose(); }
  assert.ok(r.escape(r.input), 'disposed');
});

test('the slider says the one value it is dragged to, not the curve\'s two', () => {
  const r = sliderRig();
  try {
    r.fire('pointerdown'); r.act(() => r.to(0.74));
    assert.equal(r.text(), '0.74');
    r.fire('pointerup'); r.control.update();
    assert.match(r.text(), / \/ /);
  } finally { r.dispose(); }
});

test('the slider leaves no subscription or listener behind (rule P7)', () => {
  const r = sliderRig();
  assert.ok(r.heard.size === 2 && r.page.on.length && r.input.on.length);
  r.dispose();
  assert.deepEqual([r.heard.size, r.page.on.length, r.input.on.length], [0, 0, 0]);
});
