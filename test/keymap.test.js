// The canvas keyboard map (src/canvas/keymap.js) against Glyphs' shortcuts, as compared in the Keyboard shortcuts
// section of docs/design/bezier-editor-spec.md: no DOM, a key event's fields in and a command out, on a Mac and off it.

import test from 'node:test';
import assert from 'node:assert/strict';
import { canvasKey, IS_MAC, yieldsToControl, onKeyboardControl, inPageText, underModal, harmsUnderModal } from '../src/canvas/keymap.js';
import { nextPoint, fitCurveSegments, fitCurveTension, invertSelection } from '../src/canvas/selectionActions.js';
import { pointsInPolygon } from '../src/canvas/hittest.js';
import { zoomBox } from '../src/canvas/navTool.js';
import { pressedIn } from '../src/ui/controls.js';
import { TOOLS, uiManifest } from '../src/ui/uiManifest.js';
import { createView } from '../src/canvas/view.js';
import { createModelTools } from '../src/tools/modelTools.js';
import { registry } from '../src/kernel/index.js';
import { makeLayer } from '../src/core/model.js';
import { createSampleFont } from '../src/data/sampleFont.js';
import { createSession } from '../src/agent/session.js';
import { createSelectTool } from '../src/canvas/selectTool.js';
import { createPenTool } from '../src/canvas/penTool.js';
import { editingInView } from '../src/core/scenes.js';

const mac = (e) => canvasKey(e, { mac: true });
const pc = (e) => canvasKey(e, { mac: false });
const key = (k, code, mods = {}) => ({ key: k, code, ...mods });

test('Option shortcuts match by key code on a Mac, where Option changes the character', () => {
  // Cmd-Option-P arrives as "π" on a US Mac layout: matching e.key missed it.
  // Cmd-Option-Shift-O is Glyphs' Remove Overlap in all masters: Stemma's union, which always runs in every master.
  assert.deepEqual(mac(key('Ø', 'KeyO', { metaKey: true, altKey: true, shiftKey: true })), { cmd: 'union' });
  // Cmd-Option-P is Glyphs' Palette: left free (Option-P types "π").
  assert.equal(mac(key('π', 'KeyP', { metaKey: true, altKey: true })), null);
  assert.equal(pc(key('p', 'KeyP', { ctrlKey: true, altKey: true })), null);
  assert.deepEqual(mac(key('∆', 'KeyJ', { altKey: true })), { cmd: 'splitCorner' });
});

test("Correct Path Direction and Tidy Up Paths answer to Glyphs' plain and all-masters spellings", () => {
  for (const altKey of [false, true]) {
    assert.deepEqual(mac(key(altKey ? '‰' : 'R', 'KeyR', { metaKey: true, shiftKey: true, altKey })), { cmd: 'correctDirection' });
    assert.deepEqual(mac(key(altKey ? 'ˇ' : 'T', 'KeyT', { metaKey: true, shiftKey: true, altKey })), { cmd: 'tidyPaths' });
    assert.deepEqual(pc(key('T', 'KeyT', { ctrlKey: true, shiftKey: true, altKey })), { cmd: 'tidyPaths' });
  }
});

test('Cmd-1 to Cmd-9 pick a master; Cmd is Ctrl off the Mac', () => {
  assert.deepEqual(mac(key('1', 'Digit1', { metaKey: true })), { cmd: 'master', index: 0 });
  assert.deepEqual(pc(key('9', 'Digit9', { ctrlKey: true })), { cmd: 'master', index: 8 });
  assert.equal(mac(key('1', 'Digit1', { ctrlKey: true })), null);
  // Cmd-0 is Zoom to Active Layer, as in Glyphs, not a tenth master.
  assert.deepEqual(mac(key('0', 'Digit0', { metaKey: true })), { cmd: 'zoom', to: 'fit' });
});

test('arrow keys nudge 1, 10 with Shift, 100 with Cmd; Ctrl-Option keeps curvature; Cmd-Option arrows stay with the browser on a Mac', () => {
  assert.deepEqual(mac(key('ArrowLeft', 'ArrowLeft')), { cmd: 'nudge', dx: -1, dy: 0, keepCurvature: false });
  assert.deepEqual(mac(key('ArrowUp', 'ArrowUp', { shiftKey: true })), { cmd: 'nudge', dx: 0, dy: 10, keepCurvature: false });
  assert.deepEqual(mac(key('ArrowDown', 'ArrowDown', { metaKey: true })), { cmd: 'nudge', dx: 0, dy: -100, keepCurvature: false });
  assert.deepEqual(mac(key('ArrowRight', 'ArrowRight', { ctrlKey: true, altKey: true })), { cmd: 'nudge', dx: 1, dy: 0, keepCurvature: true });
  assert.equal(mac(key('ArrowRight', 'ArrowRight', { metaKey: true, altKey: true })), null);
  assert.deepEqual(pc(key('ArrowRight', 'ArrowRight', { ctrlKey: true, altKey: true })), { cmd: 'nudge', dx: 1, dy: 0, keepCurvature: true });
});

test('Return toggles the node type and Option-Shift-Return makes it super-smooth; Delete keeps paths closed, Shift breaks', () => {
  assert.deepEqual(mac(key('Enter', 'Enter')), { cmd: 'nodeType', type: 'toggle' });
  assert.deepEqual(mac(key('Enter', 'Enter', { altKey: true, shiftKey: true })), { cmd: 'nodeType', type: 'g2' });
  assert.deepEqual(mac(key('Backspace', 'Backspace')), { cmd: 'delete', breakPath: false, handlesOnly: false });
  assert.deepEqual(mac(key('Backspace', 'Backspace', { shiftKey: true })), { cmd: 'delete', breakPath: true, handlesOnly: false });
  assert.deepEqual(mac(key('Delete', 'Delete', { metaKey: true })), { cmd: 'delete', breakPath: false, handlesOnly: true });
});

test('the rest of the map: undo, redo, copy, paste, union, select all, Tab, Escape and the cut mode', () => {
  assert.deepEqual(mac(key('z', 'KeyZ', { metaKey: true })), { cmd: 'undo' });
  assert.deepEqual(mac(key('z', 'KeyZ', { metaKey: true, shiftKey: true })), { cmd: 'redo' });
  assert.deepEqual(mac(key('c', 'KeyC', { metaKey: true })), { cmd: 'copy' });
  assert.deepEqual(mac(key('v', 'KeyV', { metaKey: true })), { cmd: 'paste' });
  assert.deepEqual(mac(key('O', 'KeyO', { metaKey: true, shiftKey: true })), { cmd: 'union' });
  assert.deepEqual(mac(key('a', 'KeyA', { metaKey: true })), { cmd: 'selectAll' });
  assert.deepEqual(mac(key('Tab', 'Tab', { shiftKey: true })), { cmd: 'nextPoint', dir: -1 });
  assert.deepEqual(mac(key('å', 'KeyA', { metaKey: true, altKey: true })), { cmd: 'deselectAll' });
  assert.deepEqual(mac(key('Escape', 'Escape')), { cmd: 'escape' });
  assert.deepEqual(mac(key('j', 'KeyJ')), { cmd: 'cutMode' });
  // Plain letters are tool keys (V, P, L), read by the page, not by this map.
  assert.equal(mac(key('v', 'KeyV')), null);
});

test('Tab steps through every point of the path, handles included, as the Handbook says; Shift-Tab goes back', () => {
  const layer = makeLayer('n', 'm1', 300, [{ closed: true, points: [[0, 0], [0, 50, 'o'], [50, 100, 'o'], [100, 100], [100, 0]] }]);
  const ids = layer.paths[0].points.map((q) => q.id);
  assert.equal(nextPoint(layer, new Set([ids[0]]), 1), ids[1]);
  assert.equal(nextPoint(layer, new Set([ids[1]]), 1), ids[2]);
  assert.equal(nextPoint(layer, new Set([ids[0]]), -1), ids.at(-1));
  assert.equal(nextPoint(layer, new Set(), 1), ids[0]);
  assert.equal(nextPoint(layer, new Set(ids.slice(0, 2)), -1), ids.at(-1));
});

test('Tab with several points selected steps along their own path, not the first path (review of #230)', () => {
  const layer = makeLayer('o', 'm1', 300, [
    { closed: true, points: [[0, 0], [0, 100], [100, 100]] },
    { closed: true, points: [[10, 10], [10, 50, 'o'], [50, 90, 'o'], [90, 90]] },
  ]);
  const ids = layer.paths[1].points.map((q) => q.id);
  assert.equal(nextPoint(layer, new Set([ids[0], ids[1]]), 1), ids[1]);
  assert.equal(nextPoint(layer, new Set([ids[2], ids[3]]), 1), ids[3]);
});

test('Cmd-Shift-O and Cmd-Option-A follow the letter without Option, so other layouts keep them (review of #230)', () => {
  // Dvorak: the key that types o sends KeyS, and the key at KeyO types r.
  assert.deepEqual(mac(key('O', 'KeyS', { metaKey: true, shiftKey: true })), { cmd: 'union' });
  assert.notDeepEqual(mac(key('R', 'KeyO', { metaKey: true, shiftKey: true })), { cmd: 'union' });
  // US Mac: Option-A types å, so the key code still finds it.
  assert.deepEqual(mac(key('å', 'KeyA', { metaKey: true, altKey: true })), { cmd: 'deselectAll' });
});

test("The zoom keys follow Glyphs: Cmd-Plus, Cmd-Minus, Cmd-0 the whole layer, Cmd-Option-0 actual size", () => {
  assert.deepEqual(mac(key('=', 'Equal', { metaKey: true })), { cmd: 'zoom', to: 'in' });
  assert.deepEqual(mac(key('+', 'Equal', { metaKey: true, shiftKey: true })), { cmd: 'zoom', to: 'in' });
  // A layout with + on its own key (the numeric keypad, many European layouts) still zooms in.
  assert.deepEqual(pc(key('+', 'NumpadAdd', { ctrlKey: true })), { cmd: 'zoom', to: 'in' });
  assert.deepEqual(mac(key('-', 'Minus', { metaKey: true })), { cmd: 'zoom', to: 'out' });
  assert.deepEqual(mac(key('0', 'Digit0', { metaKey: true })), { cmd: 'zoom', to: 'fit' });
  assert.deepEqual(mac(key('º', 'Digit0', { metaKey: true, altKey: true })), { cmd: 'zoom', to: 'actual' });
  assert.deepEqual(pc(key('0', 'Digit0', { ctrlKey: true })), { cmd: 'zoom', to: 'fit' });
  // On AZERTY "-" is on the 6 key: Cmd with it zooms out rather than picking master 6.
  assert.deepEqual(mac(key('-', 'Digit6', { metaKey: true })), { cmd: 'zoom', to: 'out' });
  // Without Cmd these are plain characters.
  assert.equal(mac(key('0', 'Digit0')), null);
  assert.equal(mac(key('-', 'Minus')), null);
});

test('Invert Selection is Cmd-Option-Shift-I and Fit Curve is Option-Ctrl-1 to 8', () => {
  assert.deepEqual(mac(key('ˆ', 'KeyI', { metaKey: true, altKey: true, shiftKey: true })), { cmd: 'invertSelection' });
  assert.deepEqual(pc(key('I', 'KeyI', { ctrlKey: true, altKey: true, shiftKey: true })), { cmd: 'invertSelection' });
  assert.deepEqual(mac(key('¡', 'Digit1', { ctrlKey: true, altKey: true })), { cmd: 'fitCurve', index: 0 });
  assert.deepEqual(mac(key('•', 'Digit8', { ctrlKey: true, altKey: true })), { cmd: 'fitCurve', index: 7 });
  assert.equal(mac(key('ª', 'Digit9', { ctrlKey: true, altKey: true })), null);
  // Off the Mac Ctrl is Cmd, so Ctrl-Alt-1 is still Fit Curve and not the master key.
  assert.deepEqual(pc(key('1', 'Digit1', { ctrlKey: true, altKey: true })), { cmd: 'fitCurve', index: 0 });
  assert.deepEqual(pc(key('1', 'Digit1', { ctrlKey: true })), { cmd: 'master', index: 0 });
});

test("Fit Curve's eight steps run evenly from 20% to 100%, on the curves a handle or both nodes are selected for", () => {
  assert.deepEqual([0, 1, 7].map(fitCurveTension), [0.2, 0.314, 1]);
  const layer = makeLayer('n', 'm1', 300, [{ closed: true, points: [[0, 0], [0, 50, 'o'], [50, 100, 'o'], [100, 100], [100, 0]] }]);
  const ids = layer.paths[0].points.map((q) => q.id);
  const curve = fitCurveSegments(layer, new Set([ids[1]]));
  assert.equal(curve.length, 1);
  assert.deepEqual(fitCurveSegments(layer, new Set([ids[0], ids[3]])), curve);
  // One node alone, or a line, gives nothing to fit.
  assert.deepEqual(fitCurveSegments(layer, new Set([ids[0]])), []);
  assert.deepEqual(fitCurveSegments(layer, new Set([ids[3], ids[4]])), []);
});

test('Invert Selection selects every point and anchor that was not selected', () => {
  const layer = makeLayer('n', 'm1', 300, [{ closed: true, points: [[0, 0], [0, 100], [100, 100], [100, 0]] }]);
  const ids = layer.paths[0].points.map((q) => q.id);
  assert.deepEqual(invertSelection(layer, new Set([ids[0], ids[2]])), [ids[1], ids[3]]);
  assert.deepEqual(invertSelection(layer, new Set()), ids);
});

test('The Lasso selects the points inside a free-form outline, not those in its bounding box', () => {
  const layer = makeLayer('n', 'm1', 300, [{ closed: true, points: [[0, 0], [0, 100], [100, 100], [100, 0]] }]);
  const ids = layer.paths[0].points.map((q) => q.id);
  // A triangle around (0,0), (0,100) and (100,0): its box holds (100,100) too, the outline does not.
  const tri = [{ x: -10, y: -10 }, { x: -10, y: 130 }, { x: 130, y: -10 }];
  assert.deepEqual(pointsInPolygon(layer, tri), [ids[0], ids[1], ids[3]]);
  assert.deepEqual(pointsInPolygon(layer, tri.slice(0, 2)), []);
});

test('A fit to a tiny box stays inside the zoom range, so the next click still zooms in', () => {
  const v = createView();
  v.fit({ xMin: 0, xMax: 1, yMin: 0, yMax: 1 }, 600, 600, 0);
  assert.equal(v.zoom, 20);
  v.zoomAt(2, 300, 300);
  assert.equal(v.zoom, 20);
});

test('A Zoom-tool drag asks for the box it drew; a click asks for none', () => {
  assert.equal(zoomBox({ x: 0, y: 0 }, { x: 2, y: 1 }, 5), null);
  assert.deepEqual(zoomBox({ x: 100, y: 0 }, { x: 0, y: 50 }, 5), { xMin: 0, xMax: 100, yMin: 0, yMax: 50 });
  // A thin horizontal drag still gives a box with height.
  assert.deepEqual(zoomBox({ x: 0, y: 0 }, { x: 100, y: 0 }, 10), { xMin: 0, xMax: 100, yMin: -5, yMax: 5 });
});

test("The tool keys are Glyphs': V Select, Shift-V Lasso, P Pen, L Measure, H Hand, Z Zoom", () => {
  assert.deepEqual(uiManifest([]).tools.map((t) => `${t.key} ${t.id}`), ['V select', 'Shift-V lasso', 'P pen', 'L measure', 'H hand', 'Z zoom']);
  assert.equal(new Set(TOOLS.map((t) => `${t.shift ? 'S' : ''}${t.key}`)).size, TOOLS.length);
});

test("The agent's view tool can pick every tool in the palette", () => {
  const view = createModelTools(registry).definitions().find((t) => t.name === 'view');
  assert.deepEqual(view.input_schema.properties.tool.enum, TOOLS.map((t) => t.id));
});

/** Every key press the map could read, with every set of modifiers. */
const everyPress = () => {
  const keys = [...'abcdefghijklmnopqrstuvwxyz'].map((k) => [k, `Key${k.toUpperCase()}`]).concat([...'0123456789'].map((k) => [k, `Digit${k}`]),
    ['Enter', 'Tab', 'Escape', 'Backspace', 'Delete', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown'].map((k) => [k, k]), [['=', 'Equal'], ['-', 'Minus']]);
  return keys.flatMap(([k, code]) => [...Array(16).keys()].map((m) => key(k, code, { metaKey: !!(m & 1), ctrlKey: !!(m & 2), altKey: !!(m & 4), shiftKey: !!(m & 8) })));
};

test('with only Proof, Grid or Table on screen, every key that edits the outline is refused, or no shortcut when it is plain and not Backspace (issue #950)', () => {
  // A new command that must work there is added to this list and to ANYWHERE in keymap.js; any other waits for a letter canvas.
  const anywhere = ['copy', 'cutMode', 'deselectAll', 'escape', 'invertSelection', 'master', 'nextPoint', 'paste', 'redo', 'selectAll', 'undo', 'zoom'];
  for (const onMac of [true, false]) {
    const inView = new Set(), without = new Set();
    for (const e of everyPress()) {
      const k = canvasKey(e, { mac: onMac, inView: true }), off = canvasKey(e, { mac: onMac, inView: false });
      if (k) inView.add(k.cmd);
      if (off && !off.refused) { without.add(off.cmd); assert.deepEqual(off, k, 'a key that works there means the same'); }
      else if (k) assert.deepEqual(off, e.metaKey || e.ctrlKey || e.altKey || e.key === 'Backspace' ? { ...k, refused: true } : null, JSON.stringify(e));
    }
    assert.deepEqual([...without].sort(), anywhere);
    assert.deepEqual([...inView].filter((c) => !without.has(c)).sort(), ['correctDirection', 'delete', 'fitCurve', 'nodeType', 'nudge', 'splitCorner', 'tidyPaths', 'union']);
  }
});

test('there, Backspace and a key held with Cmd, Ctrl or Alt are kept from the browser, and another plain one is the page’s (issue #950)', () => {
  const cmd = { metaKey: true }, ctrl = { ctrlKey: true }, alt = { altKey: true }, shift = { shiftKey: true };
  /** @type {[string, boolean, any, boolean][]} what is pressed, on a Mac, the key, refused */
  const rows = [
    ['Cmd-Shift-R', true, key('R', 'KeyR', { ...cmd, ...shift }), true], ['Ctrl-Shift-R', false, key('R', 'KeyR', { ...ctrl, ...shift }), true],
    ['Cmd-Option-Shift-R', true, key('‰', 'KeyR', { ...cmd, ...alt, ...shift }), true],
    ['Cmd-Shift-T', true, key('T', 'KeyT', { ...cmd, ...shift }), true], ['Ctrl-Shift-T', false, key('T', 'KeyT', { ...ctrl, ...shift }), true],
    ['Cmd-Shift-O', true, key('O', 'KeyO', { ...cmd, ...shift }), true], ['Ctrl-Shift-O', false, key('O', 'KeyO', { ...ctrl, ...shift }), true],
    ['Option-J', true, key('∆', 'KeyJ', alt), true], ['Ctrl-Option-1', true, key('1', 'Digit1', { ...ctrl, ...alt }), true],
    ...['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].flatMap((k) => /** @type {[string, boolean, any, boolean][]} */ ([
      [`Cmd-${k}`, true, key(k, k, cmd), true], [`Ctrl-${k}`, false, key(k, k, ctrl), true], [`Ctrl-${k} on a Mac`, true, key(k, k, ctrl), true],
      [`Option-${k}`, true, key(k, k, alt), true], [`Alt-${k}`, false, key(k, k, alt), true], [`Alt-Shift-${k}`, false, key(k, k, { ...alt, ...shift }), true],
      [k, true, key(k, k), false], [`Shift-${k}`, true, key(k, k, shift), false],
    ])),
    ...['Backspace', 'Delete', 'Enter'].flatMap((k) => /** @type {[string, boolean, any, boolean][]} */ ([
      [`Cmd-${k}`, true, key(k, k, cmd), true], [`Ctrl-${k}`, false, key(k, k, ctrl), true], [`Alt-${k}`, false, key(k, k, alt), true], [`Alt-Shift-${k}`, false, key(k, k, { ...alt, ...shift }), true],
      [k, true, key(k, k), k === 'Backspace'], [`Shift-${k}`, true, key(k, k, shift), k === 'Backspace'], // WebKit goes back a page on Backspace
    ])),
  ];
  for (const [name, onMac, e, refused] of rows) {
    const k = canvasKey(e, { mac: onMac, inView: false });
    assert.equal(refused ? k?.refused : k, refused ? true : null, name);
    assert.equal(canvasKey(e, { mac: onMac })?.refused, undefined, `${name} beside a letter canvas`);
  }
});

test('the Select tool and the Pen edit nothing there, keep the browser from the modified keys, and edit beside a letter canvas (issue #950)', () => {
  const kept = { window: globalThis.window, document: globalThis.document };
  const page = new EventTarget(), doc = { documentElement: { dataset: {} }, querySelector: () => null };
  Object.assign(globalThis, { window: page, document: doc });
  const ac = new AbortController();
  const s = createSession({ font: createSampleFont(), glyph: 'n' });
  const input = /** @type {any} */ (Object.assign(new EventTarget(), { ownerDocument: doc, setPointerCapture() {}, getBoundingClientRect: () => ({ left: 0, top: 0 }) }));
  const shared = { session: s, input, requestRender() {}, view: createView() };
  let hand = 'select';
  const select = createSelectTool({ ...shared, isActive: () => hand === 'select', shown: () => editingInView(s.state) });
  const pen = createPenTool({ .../** @type {any} */ (shared), isActive: () => hand === 'pen', signal: ac.signal });
  /** What a press did: whether the font changed or a proposal came, and whether the page still has the key. */
  const press = (/** @type {any} */ e, /** @type {any} */ target) => {
    const font = s.font, proposals = s.state.proposals.size;
    const event = Object.assign(new Event('keydown', { cancelable: true }), { metaKey: false, ctrlKey: false, altKey: false, shiftKey: false }, e);
    if (target) Object.defineProperty(event, 'target', { value: target });
    page.dispatchEvent(event);
    return { edited: s.font !== font || s.state.proposals.size > proposals, taken: event.defaultPrevented };
  };
  const views = [['proof', null], ['grid', null], ['table', null], ['proof', 'table'], ['letter', null], ['letter', 'proof'], ['grid', 'masters']];
  try {
    s.canvas.commitSteps([{ op: 'addRectangle', args: { x: 60, y: 200, width: 200, height: 60 } }], 'A bar across n');
    const cmd = IS_MAC ? { metaKey: true } : { ctrlKey: true };
    const presses = [
      [key('ArrowLeft', 'ArrowLeft'), ['n16']], [key('Enter', 'Enter'), ['n10']], [key('Backspace', 'Backspace'), ['n16']], [key('1', 'Digit1', { ctrlKey: true, altKey: true }), ['h5']],
      [key('ArrowLeft', 'ArrowLeft', cmd), ['n16']], [key('ArrowLeft', 'ArrowLeft', { altKey: true }), ['n16']], [key('r', 'KeyR', { ...cmd, shiftKey: true }), []], [key('o', 'KeyO', { ...cmd, shiftKey: true }), s.layer.paths.flatMap((p) => p.points.map((q) => q.id))],
    ];
    for (const [scene, split] of views) {
      s.canvas.setSplit(null); s.canvas.setScene(scene); if (split) s.canvas.setSplit(split);
      const on = [scene, split].some((x) => x === 'letter' || x === 'masters'), where = `${scene} ${split}`;
      hand = 'select';
      for (const [e, ids] of presses) {
        if (e.code === 'KeyR') s.canvas.commitSteps([{ op: 'reversePath', args: { path: s.layer.paths[0].id } }], 'Turned');
        s.canvas.setSelection(ids);
        const refused = e.metaKey || e.ctrlKey || e.altKey || e.key === 'Backspace';
        assert.deepEqual(press(e), { edited: on, taken: on || !!refused }, `${where}: ${e.code}`);
        for (const id of [...s.state.proposals.keys()]) s.tools.commit(id, { reject: true });
        while (s.state.undoStack.length > 1) s.tools.history('undo');
      }
      // A text field keeps its own, everywhere; with another tool in hand they edit nothing, and are still kept from the browser where no letter canvas shows.
      for (const own of [key('ArrowLeft', 'ArrowLeft', cmd), key('ArrowLeft', 'ArrowLeft', { altKey: true }), key('Backspace', 'Backspace')]) for (const tagName of ['INPUT', 'TEXTAREA', 'SELECT']) assert.deepEqual(press(own, { tagName }), { edited: false, taken: false }, `${where}: ${tagName}`);
      hand = 'hand';
      assert.deepEqual(press(key('r', 'KeyR', { ...cmd, shiftKey: true })), { edited: false, taken: !on }, `${where}: the Hand`);
      s.canvas.setSelection([]);
      assert.deepEqual(press(key('Backspace', 'Backspace')), { edited: false, taken: !on }, `${where}: Backspace with the Hand and nothing selected`);
      hand = 'pen';
      for (const [clientX, clientY] of [[0, 0], [90, 0], [90, 90]]) for (const type of ['pointerdown', 'pointerup']) input.dispatchEvent(Object.assign(new Event(type), { button: 0, clientX, clientY }));
      assert.ok(pen.drawing);
      assert.deepEqual(press(key('Enter', 'Enter')), { edited: on, taken: on }, `${where}: Enter with the Pen`);
      assert.equal(pen.drawing, !on, `${where}: the draft waits`);
      if (!on) assert.deepEqual([press(key('Enter', 'Enter', cmd)), pen.drawing], [{ edited: false, taken: true }, true], `${where}: Cmd-Enter with the Pen`);
      pen.cancel();
      while (s.state.undoStack.length > 1) s.tools.history('undo');
    }
  } finally { select.dispose(); ac.abort(); Object.assign(globalThis, kept); }
});

test('under a modal dialog, what would leave the page or undo behind it harms, but not in a field (issue #1128)', () => {
  assert.deepEqual([underModal({ querySelector: (/** @type {string} */ q) => (q === 'dialog:modal' ? {} : null) }), underModal({ querySelector: () => null }), underModal(undefined)], [true, false, false]);
  const cmd = IS_MAC ? { metaKey: true } : { ctrlKey: true };
  const harms = (/** @type {any} */ e, /** @type {string} */ tagName, type = 'text') => harmsUnderModal({ ...e, target: { tagName, type } });
  for (const e of [key('Backspace', 'Backspace'), key('ArrowLeft', 'ArrowLeft', cmd), key('z', 'KeyZ', cmd), key('z', 'KeyZ', { ...cmd, shiftKey: true }), key('r', 'KeyR', { ...cmd, shiftKey: true })]) {
    assert.deepEqual([harms(e, 'BODY'), harms(e, 'BUTTON'), harms(e, 'SELECT'), harms(e, 'INPUT', 'checkbox'), harms(e, 'INPUT'), harms(e, 'TEXTAREA')], [true, true, true, true, false, false], e.code);
  }
  for (const e of [key('Tab', 'Tab'), key('Enter', 'Enter'), key('Escape', 'Escape'), key(' ', 'Space'), key('ArrowDown', 'ArrowDown'), key('ArrowDown', 'ArrowDown', cmd), key('ArrowLeft', 'ArrowLeft'), key('c', 'KeyC', cmd), key('a', 'KeyA', cmd)]) assert.equal(harms(e, 'BUTTON'), false, `${e.code} is the dialog's`);
});

test('in a dialog a field nobody typed in keeps undo and redo from the browser, and no other key (#1132)', () => {
  const cmd = IS_MAC ? { metaKey: true } : { ctrlKey: true };
  const [typed, untouched] = [{ tagName: 'INPUT', type: 'text' }, { tagName: 'TEXTAREA' }], typedIn = (/** @type {any} */ f) => f === typed;
  for (const e of [key('z', 'KeyZ', cmd), key('z', 'KeyZ', { ...cmd, shiftKey: true })]) assert.deepEqual([typed, untouched].map((target) => harmsUnderModal({ ...e, target }, typedIn)), [false, true]);
  for (const e of [key('Backspace', 'Backspace'), key('ArrowLeft', 'ArrowLeft', cmd), key('a', 'KeyA', cmd), key('z', 'KeyZ')]) assert.equal(harmsUnderModal({ ...e, target: untouched }, typedIn), false, e.code);
});

test('a control reached by the keyboard keeps Enter, Delete and the bare arrows; modified keys stay the canvas’s (issue #396)', () => {
  const k = (/** @type {any} */ e) => /** @type {Record<string, any>} */ (canvasKey(e, { mac: true }));
  for (const e of [{ key: 'Enter' }, { key: 'Backspace' }, { key: 'Delete' }, { key: 'Backspace', metaKey: true }, { key: 'ArrowUp' }, { key: 'ArrowLeft', shiftKey: true }]) {
    assert.equal(yieldsToControl(k(e), e), true, JSON.stringify(e));
  }
  for (const e of [{ key: 'ArrowRight', metaKey: true }, { key: 'ArrowRight', ctrlKey: true, altKey: true }, { key: 'ArrowLeft', altKey: true }, { key: 'z', metaKey: true }, { key: 'Escape' }, { key: 'j' }, { key: 'a', metaKey: true }]) {
    assert.equal(yieldsToControl(k(e), e), false, JSON.stringify(e));
  }
  const doc = { body: {}, documentElement: {} };
  const control = (/** @type {string | undefined} */ focusBy, inStage = false) => ({ ownerDocument: doc, dataset: { focusBy }, closest: (/** @type {string} */ s) => (s === '.stage' && inStage ? {} : null) });
  assert.equal(onKeyboardControl(control('keyboard')), true);
  assert.equal(onKeyboardControl(control('pointer')), false);
  assert.equal(onKeyboardControl(control(undefined)), false);
  assert.equal(onKeyboardControl(control('keyboard', true)), false, 'a key on the canvas is the canvas’s');
  assert.equal(onKeyboardControl(doc.body), false);
  assert.equal(onKeyboardControl(null), false);
});

test("Select all is a pane's or the chat's on a control reached by the keyboard, or after a press on its text", () => {
  const within = (/** @type {string} */ scope) => ({ closest: (/** @type {string} */ q) => (q.split(', ').includes(scope) ? {} : null) });
  const page = (/** @type {string | undefined} */ pointerIn) => { const doc = /** @type {any} */ ({ body: {}, documentElement: { dataset: { pointerIn } } }); doc.body.ownerDocument = doc; return doc; };
  const button = (/** @type {string} */ focusBy, /** @type {string} */ scope, pointerIn = 'chrome') => ({ ownerDocument: page(pointerIn), dataset: { focusBy }, ...within(scope) });
  for (const scope of ['.left-pane', '.right-pane', '.scene-view']) assert.equal(inPageText(button('keyboard', scope)), true, scope);
  assert.equal(inPageText(button('pointer', '.left-pane')), false, 'a glyph picked by a click');
  assert.equal(inPageText(button('keyboard', '.toolbar', 'text')), false, 'the tool bar');
  assert.equal(inPageText(page('text').body), true, 'a press on text');
  for (const at of ['chrome', 'canvas', undefined]) assert.equal(inPageText(page(at).body), false, String(at));
  assert.equal(inPageText(undefined), false);
});

test('a press is recorded as on text in a pane or the chat, off its controls and fields', () => {
  const at = (/** @type {string[]} */ ...inside) => /** @type {any} */ ({ childNodes: [{ nodeType: 3, textContent: 'words' }], closest: (/** @type {string} */ q) => (q.split(', ').some((one) => inside.includes(one)) ? {} : null) });
  for (const pane of ['.left-pane', '.right-pane']) {
    assert.equal(pressedIn(at(pane)), 'text', pane);
    for (const control of ['button', '[tabindex]', 'label', 'input']) assert.equal(pressedIn(at(pane, control)), 'chrome', `${control} in ${pane}`);
  }
  for (const childNodes of [[], [{ nodeType: 3, textContent: '\n  ' }], [{ nodeType: 1, textContent: 'words' }]]) assert.equal(pressedIn({ ...at('.right-pane'), childNodes }), 'chrome', 'empty space');
  assert.equal(pressedIn(at('.scene-view')), 'chrome', 'beside an outline the keys stay with it');
  assert.equal(pressedIn(at()), 'chrome');
  assert.equal(pressedIn(at('.stage')), 'canvas');
});
