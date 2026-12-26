// The panel host (src/ui/panels/): every panel is a well-formed module, the
// saved layout accepts panel ids, and the Layers panel's markup is pure.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PANELS } from '../src/ui/panels/index.js';
import { layersModel, shapeRows } from '../src/ui/panels/layers.js';
import { mastersModel, locationText, outOfStepText, freeMasterName, shortError, scrubPlace, scrubStart, previewBox, scrubText, parseAxisMap, axisFormArgs, axisMapText } from '../src/ui/panels/masters.js';
import { readLayout, RAIL_ITEMS, paneHomes } from '../src/ui/layout.js';
import { groupPanel, readTab, writeTab, readFolded, writeFolded } from '../src/ui/panels/group.js';
import { layerMetrics } from '../src/core/model.js';
import { createSampleFont } from '../src/data/sampleFont.js';

const store = (v) => ({ getItem: () => JSON.stringify(v), setItem() {} });

test('every panel and subpane has an id, label, icon, title and mount, and no id is taken twice', () => {
  const all = PANELS.flatMap((p) => [p, ...(p.subpanes ?? [])]);
  const ids = all.map((p) => p.id);
  assert.equal(new Set([...ids, ...RAIL_ITEMS]).size, ids.length + RAIL_ITEMS.length);
  for (const p of all) {
    for (const k of ['id', 'label', 'icon', 'title']) assert.equal(typeof p[k], 'string', `${p.id}.${k}`);
    assert.equal(typeof p.mount, 'function');
  }
  assert.ok(ids.includes('layers'));
});

test('the rail has seven panes: four groups join Glyphs, Selection and Find, and Samples opens from the Proof bar', () => {
  assert.deepEqual(PANELS.map((p) => [p.id, p.label, p.layout ?? null, (p.subpanes ?? []).map((s) => s.id)]), [
    ['structure', 'Layers', 'stack', ['layers', 'components', 'treatments']],
    ['metrics', 'Metrics', 'stack', ['spacing', 'kerning']],
    ['designspace', 'Masters', 'tabs', ['masters', 'zones', 'italic']],
    ['features', 'Features', 'tabs', ['recipes', 'alternates']],
  ]);
  const homes = paneHomes(PANELS);
  assert.equal(homes.get('zones'), 'designspace');
  assert.equal(homes.get('kerning'), 'metrics');
});

test('the saved layout keeps a panel rail only when that panel is registered', () => {
  assert.equal(readLayout(store({ rail: 'layers' }), [...RAIL_ITEMS, 'layers']).rail, 'layers');
  assert.equal(readLayout(store({ rail: 'layers' })).rail, 'glyphs', 'an unknown rail falls back to Glyphs');
  assert.equal(readLayout(store({ rail: null }), [...RAIL_ITEMS, 'layers']).rail, null);
});

// ---------------------------------------------------------------- Pane groups (group.js)
/** Just enough DOM for group.js: elements with children, attributes, dataset, listeners and focus. */
function fakeDoc() {
  const doc = {
    activeElement: null,
    createTextNode: (t) => ({ textContent: t }),
    createElement(tag) {
      const el = {
        tag, ownerDocument: doc, children: [], attrs: {}, dataset: {}, listeners: {}, className: '', id: '', title: '', type: '', tabIndex: 0,
        get textContent() { return this._text ?? this.children.map((c) => c.textContent).join(''); },
        set textContent(t) { this._text = t; this.children = []; },
        append(...kids) { this._text = undefined; this.children.push(...kids); },
        setAttribute(k, v) { this.attrs[k] = String(v); },
        getAttribute(k) { return this.attrs[k] ?? null; },
        addEventListener(type, fn, { signal } = {}) { (this.listeners[type] ??= []).push(fn); signal?.addEventListener('abort', () => { this.listeners[type] = this.listeners[type].filter((f) => f !== fn); }); },
        fire(type, e = {}) { for (const fn of this.listeners[type] ?? []) fn({ preventDefault() {}, ...e }); },
        focus() { doc.activeElement = this; },
        scrollIntoView() { this.scrolled = (this.scrolled ?? 0) + 1; },
        find(pred) { for (const c of this.children) { if (pred(c)) return c; const f = c.find?.(pred); if (f) return f; } return null; },
        findAll(pred, out = []) { for (const c of this.children) { if (pred(c)) out.push(c); c.findAll?.(pred, out); } return out; },
      };
      return el;
    },
  };
  return doc;
}
const memStore = () => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)) }; };
/** A subpane that records its mounts and stops; throwOn: 'mount' or 'stop'. */
function fakeSub(id, log, throwOn = null) {
  return {
    id, label: id[0].toUpperCase() + id.slice(1), icon: 'stack', title: `${id} pane`,
    mount(el) {
      log.push(`mount ${id}`);
      if (throwOn === 'mount') throw new Error('boom');
      el.append({ textContent: `${id} body` });
      return () => { log.push(`stop ${id}`); if (throwOn === 'stop') throw new Error('boom'); };
    },
  };
}
const quiet = (fn) => { const e = console.error; console.error = () => {}; try { return fn(); } finally { console.error = e; } };

test('a stacked group mounts every subpane under its header; one that fails shows a line in its place, and every stop runs', () => {
  const log = [], seen = [];
  const g = groupPanel({ id: 'st', label: 'Stack', icon: 'stack', title: 'Stack', layout: 'stack', subpanes: [fakeSub('a', log, 'stop'), fakeSub('b', log, 'mount'), fakeSub('c', log)], headings: { a: 'First' } });
  const el = fakeDoc().createElement('div');
  const stop = quiet(() => g.mount(el, { onSubpane: (id) => seen.push(id) }));
  const secs = el.children;
  assert.deepEqual(secs.map((x) => x.dataset.subpane), ['a', 'b', 'c']);
  assert.equal(secs[0].children[0].textContent, 'First', 'a heading replaces a label that repeats the group');
  assert.equal(secs[1].children[0].textContent, 'B');
  assert.match(secs[1].textContent, /B failed to open/);
  assert.match(secs[2].textContent, /c body/);
  assert.deepEqual(seen, ['st'], 'a stack reports its own id');
  g.show('c');
  assert.equal(secs[2].scrolled, 1);
  assert.deepEqual(seen, ['st', 'st'], 'a stack reports its own id even when a subpane is asked for');
  quiet(stop);
  assert.deepEqual(log, ['mount a', 'mount b', 'mount c', 'stop a', 'stop c'], 'a stop that throws does not stop the others');
});

test('a subpane sets its own header: a stacked one its section\'s count and actions, a tab the pane\'s; each is emptied when it stops', () => {
  const doc = fakeDoc();
  /** A subpane that writes a count and adds one action to the head it is given. */
  const headSub = (id) => ({ id, label: id, icon: 'stack', title: id, mount(el, ctx) { ctx.head.setCount(`${id}3`); ctx.head.actions.append(doc.createElement('button')); return () => {}; } });
  const storage = memStore();
  const stack = groupPanel({ id: 'st', label: 'Stack', icon: 'stack', title: 'Stack', layout: 'stack', subpanes: [headSub('a'), headSub('b')] });
  const paneCount = { text: '' }, paneActions = doc.createElement('span');
  const paneHead = { setCount: (t) => { paneCount.text = t; }, actions: paneActions };
  let el = doc.createElement('div');
  let stop = stack.mount(el, { storage, head: paneHead });
  const count = (id) => el.find((x) => x.dataset?.subpane === id).find((x) => x.className === 'section-count');
  const actions = (id) => el.find((x) => x.dataset?.subpane === id).find((x) => x.className === 'section-actions');
  assert.equal(count('a').textContent, 'a3');
  assert.equal(count('b').textContent, 'b3');
  assert.equal(actions('a').children.length, 1);
  assert.equal(paneCount.text, '', 'a stacked subpane leaves the pane header alone');
  el.find((x) => x.id === 'st-fold-a').fire('click');
  assert.equal(count('a').textContent, '', 'folding empties the section count');
  assert.equal(actions('a').children.length, 0, 'and its actions');
  stop();
  const tabs = groupPanel({ id: 'tb', label: 'Tabs', icon: 'stack', title: 'Tabs', layout: 'tabs', subpanes: [headSub('x'), headSub('y')] });
  el = doc.createElement('div');
  stop = tabs.mount(el, { storage, head: paneHead, subpane: 'x' });
  assert.equal(paneCount.text, 'x3');
  assert.equal(paneActions.children.length, 1);
  tabs.show('y');
  assert.equal(paneCount.text, 'y3', 'the open tab writes the pane header');
  assert.equal(paneActions.children.length, 1, 'the closed tab\'s actions are gone');
  stop();
});

test('a stacked subpane folds away unmounted, stays folded when the group opens again, and opens when asked for by id', () => {
  const log = [], seen = [], storage = memStore();
  const g = groupPanel({ id: 'st', label: 'Stack', icon: 'stack', title: 'Stack', layout: 'stack', subpanes: [fakeSub('a', log), fakeSub('b', log)] });
  const doc = fakeDoc();
  let el = doc.createElement('div');
  let stop = g.mount(el, { storage, onSubpane: (id) => seen.push(id) });
  const fold = (id) => el.find((x) => x.id === `st-fold-${id}`);
  const body = (id) => el.find((x) => x.id === `st-body-${id}`);
  assert.equal(fold('b').attrs['aria-expanded'], 'true');
  assert.equal(fold('b').attrs['aria-controls'], 'st-body-b');
  fold('b').fire('click');
  assert.deepEqual(log, ['mount a', 'mount b', 'stop b'], 'folding stops the subpane');
  assert.equal(fold('b').attrs['aria-expanded'], 'false');
  assert.equal(body('b').hidden, true);
  assert.equal(body('b').textContent, '');
  assert.equal(readFolded(storage, 'b'), true);
  stop();
  log.length = 0;
  el = doc.createElement('div');
  stop = g.mount(el, { storage });
  assert.deepEqual(log, ['mount a'], 'a folded subpane is not mounted when the group opens again');
  g.show('b');
  assert.deepEqual(log, ['mount a', 'mount b'], 'opening it by id unfolds it');
  assert.equal(readFolded(storage, 'b'), false);
  fold('a').fire('click');
  fold('a').fire('click');
  assert.deepEqual(log, ['mount a', 'mount b', 'stop a', 'mount a']);
  stop();
  writeFolded(storage, 'a', true);
  el = doc.createElement('div');
  g.mount(el, { storage, subpane: 'a' })();
  assert.equal(readFolded(storage, 'a'), false, 'a pane opened on a folded subpane unfolds it');
  // The section's own state decides, not storage: with writes refused, a folded subpane asked for by id still opens.
  const refusing = { getItem: () => null, setItem() { throw new Error('quota'); } };
  log.length = 0;
  el = doc.createElement('div');
  stop = g.mount(el, { storage: refusing });
  fold('b').fire('click');
  assert.equal(fold('b').attrs['aria-expanded'], 'false');
  g.show('b');
  assert.equal(fold('b').attrs['aria-expanded'], 'true');
  assert.equal(body('b').hidden, false);
  assert.deepEqual(log, ['mount a', 'mount b', 'stop b', 'mount b']);
  fold('b').fire('click');
  fold('b').fire('click');
  assert.deepEqual(log.slice(-2), ['stop b', 'mount b'], 'a second fold and unfold by click works with writes refused');
  assert.equal(fold('b').attrs['aria-expanded'], 'true');
  stop();
});

test('a tabbed group mounts only the open tab, remembers it, and opens on a subpane it is asked for', () => {
  const log = [], seen = [], storage = memStore();
  const spec = { id: 'tb', label: 'Tabs', icon: 'stack', title: 'Tabs', layout: /** @type {const} */ ('tabs'), subpanes: [fakeSub('a', log), fakeSub('b', log), fakeSub('c', log)] };
  const g = groupPanel(spec);
  const doc = fakeDoc();
  let el = doc.createElement('div');
  let stop = g.mount(el, { storage, onSubpane: (id) => seen.push(id) });
  const tabs = () => el.findAll((x) => x.attrs?.role === 'tab');
  const panel = () => el.find((x) => x.attrs?.role === 'tabpanel');
  assert.deepEqual(log, ['mount a'], 'only the first tab mounts');
  assert.deepEqual(tabs().map((t) => t.attrs['aria-selected']), ['true', 'false', 'false']);
  assert.equal(panel().dataset.subpane, 'a');
  tabs()[2].fire('click');
  assert.deepEqual(log, ['mount a', 'stop a', 'mount c']);
  assert.equal(panel().dataset.subpane, 'c');
  assert.equal(panel().attrs['aria-labelledby'], 'tb-tab-c');
  assert.equal(readTab(storage, spec), 'c');
  // Arrow keys from a tab reached by the keyboard move and focus; after a click (pointer focus) they stay the canvas's.
  tabs()[2].fire('keydown', { key: 'ArrowRight' });
  assert.equal(panel().dataset.subpane, 'a', 'the arrows wrap');
  assert.equal(doc.activeElement, tabs()[0]);
  tabs()[0].dataset.focusBy = 'pointer';
  tabs()[0].fire('keydown', { key: 'ArrowRight' });
  assert.equal(panel().dataset.subpane, 'a');
  assert.deepEqual(seen, ['a', 'c', 'a']);
  g.show('b');
  assert.equal(panel().dataset.subpane, 'b');
  stop();
  assert.equal(log.at(-1), 'stop b');
  tabs()[0].fire('click');
  assert.equal(log.at(-1), 'stop b', 'a stopped group takes its listeners with it');
  // Mounted again, it opens on the remembered tab, or on the subpane the pane was opened by.
  el = doc.createElement('div');
  stop = g.mount(el, { storage });
  assert.equal(panel().dataset.subpane, 'b');
  stop();
  el = doc.createElement('div');
  g.mount(el, { storage, subpane: 'c' })();
  assert.equal(log.at(-2), 'mount c');
  writeTab(storage, 'tb', 'gone');
  assert.equal(readTab(storage, spec), 'a', 'a saved tab that no longer exists falls back to the first');
  assert.equal(readTab({ getItem: () => '{bad' }, spec), 'a');
});

test('the Layers panel lists masters, paths, treatments and endings for the glyph in view', () => {
  const font = createSampleFont();
  const m = layersModel(font, 'n', 'm-bold');
  assert.deepEqual(m.masters.map((x) => [x.id, x.current]), font.masters.map((x) => [x.id, x.id === 'm-bold']));
  assert.equal(m.glyph, 'n');
  assert.ok(m.paths.length && m.paths.every((p) => /^p\d+$/.test(p.id) && /^\d+ nodes/.test(p.text)));
  assert.equal(m.endings, null, 'not confirmed yet');
  assert.equal(layersModel(font, 'n', 'nope'), null);
});

test('the Layers panel shape list selects shapes, follows the canvas selection and moves paths in the order', async () => {
  const { createSession } = await import('../src/agent/session.js');
  const s = createSession({ font: createSampleFont() });
  s.canvas.setGlyph('o'); // the pane shows, and its buttons edit, the glyph in view
  const layer = () => s.font.glyphs.o.layers['m-light'];
  const rows = shapeRows(layer(), []);
  assert.deepEqual(rows.map((r) => r.id), layer().paths.map((p) => p.id));
  const [a, b] = rows;
  assert.equal(rows.length, 2, "o's outer and inner contour");
  assert.equal(a.up, null, 'the first path cannot move up');
  assert.equal(b.down, null, 'the last path cannot move down');
  assert.deepEqual(a.down, [b.id, a.id]);
  assert.deepEqual(b.up, [b.id, a.id]);
  // Selecting a row's ids lights it, and only it; a partly selected path is not selected.
  s.canvas.setSelection(b.select);
  assert.deepEqual(shapeRows(layer(), [...s.state.selection]).map((r) => r.selected), [false, true]);
  assert.equal(shapeRows(layer(), b.select.slice(1)).find((r) => r.id === b.id).selected, false);
  // The order a row offers is one setPathOrder away, in every master.
  s.canvas.commitSteps([{ op: 'setPathOrder', args: { order: b.up } }], 'Move up');
  for (const m of s.font.masters) assert.deepEqual(s.font.glyphs.o.layers[m.id].paths.map((p) => p.id), b.up);
  // A component row selects the component and never moves.
  const withComponent = { paths: [], components: [{ id: 'c1', base: 'n' }] };
  assert.deepEqual(shapeRows(withComponent, ['c1']), [{ id: 'c1', kind: 'component', name: 'n', text: 'component', select: ['c1'], points: ['c1'], selected: true, up: null, down: null }]);
  // A path is named by its place in the order, as Figma names layers; the id stays beside it.
  assert.deepEqual(shapeRows(layer(), []).map((r) => r.name), ['Path 1', 'Path 2']);
});

test('the Layers pane model: each master with its location, no live treatments (Cuts lists them), endings named by part', async () => {
  const font = createSampleFont();
  const m = layersModel(font, 'n', 'm-light');
  assert.deepEqual(m.masters.map((x) => [x.name, x.where, x.current]), font.masters.map((x) => [x.name, Object.entries(x.location).map(([k, v]) => `${k} ${v}`).join(', '), x.id === 'm-light']));
  assert.equal('live' in m, false);
  assert.equal(m.endings, null, 'no confirmed endings yet');
  font.glyphs.n = { ...font.glyphs.n, anatomy: { endings: [{ segment: 's3', nodes: ['n2', 'n3'], part: 'terminal' }] } };
  assert.deepEqual(layersModel(font, 'n', 'm-light').endings, [{ id: 's3', name: 'Terminal', text: 'n2 to n3' }]);
  const { typeName } = await import('../src/ui/panels/treatments.js');
  assert.deepEqual(['inkTrap', 'roundEnding', 'serif', null].map(typeName), ['Ink trap', 'Round ending', 'Serif', '']);
});

test("a panel file loads in Node: Solid's html tag is loaded only where there is a DOM", async () => {
  const { tpl, solidPanel } = await import('../src/ui/panels/solid.js');
  assert.throws(() => tpl`<p></p>`, /needs a DOM/);
  assert.equal(typeof solidPanel(() => null), 'function');
});

test('the Alternates pane checks a draft as typed: pairs, review flags, refusals, and nothing to set when it matches the rule', async () => {
  const { draftModel, draftFromRule, parseNames, namesFromAddresses, alternatesBySuffix, addNames, feaCaltPath } = await import('../src/ui/panels/alternates.js');
  const { baseFont, withRule } = await import('./support/alternates.js');
  const font = baseFont('T');
  assert.deepEqual(parseNames(' B, C\n/Ccedilla '), ['B', 'C', 'Ccedilla']);
  const ok = draftModel(font, { defaults: 'B C', alternates: 'B.ss01 C.ss01', mode: 'class' });
  assert.equal(ok.canSet, true);
  assert.deepEqual(ok.step, { op: 'setAlternates', args: { defaults: ['B', 'C'], alternates: ['B.ss01', 'C.ss01'], mode: 'class' } });
  const swapped = draftModel(font, { defaults: 'C Ccedilla', alternates: 'Ccedilla.ss01 C.ss01', mode: 'class' });
  assert.deepEqual(swapped.pairs.map((p) => p.review), [true, true]);
  assert.equal(swapped.canSet, true, 'a flagged pairing can be sent; it arrives as a proposal');
  const bad = draftModel(font, { defaults: 'B C', alternates: 'B.ss01', mode: 'class' });
  assert.equal(bad.canSet, false);
  assert.match(bad.problems.join(' '), /same length/);
  assert.equal(draftModel(font, { defaults: '', alternates: '', mode: 'class' }).canSet, false);
  const ruled = withRule(font, ['B', 'C'], 'repeat');
  assert.deepEqual(draftFromRule(ruled), { defaults: 'B C', alternates: 'B.ss01 C.ss01', mode: 'repeat' });
  assert.equal(draftModel(ruled, draftFromRule(ruled)).canSet, false, 'the rule as it stands has nothing to set');
  assert.equal(draftModel(ruled, { ...draftFromRule(ruled), mode: 'class' }).canSet, true);
  assert.equal(draftModel(ruled, { defaults: 'C B', alternates: 'C.ss01 B.ss01', mode: 'repeat' }).same, true, 'the same pairs in another order are the same rule');
  assert.equal(draftModel(ruled, { defaults: 'C B', alternates: 'B.ss01 C.ss01', mode: 'repeat' }).same, false);
  // Capture: the glyphs of a find in the order found, once each, and alternates named by a suffix.
  assert.deepEqual(namesFromAddresses(['C/Regular/p1/n4', 'B/Regular', 'C/Bold/p1', 'O']), ['C', 'B', 'O']);
  assert.equal(alternatesBySuffix('B C', '.ss01'), 'B.ss01 C.ss01');
  assert.equal(alternatesBySuffix('B C', 'alt'), 'B.alt C.alt');
  assert.equal(alternatesBySuffix('B C', ' '), '');
  assert.deepEqual(namesFromAddresses(null), []);
  assert.equal(addNames('B C', ['C', 'D', 'D', 'B', 'E']), 'B C D E', 'each once, in order');
  // calt in the default master's features.fea: a warning, and Set stays open (the CLI can set the rule too).
  const dir = font.masters[0].ufo?.dir ?? null;
  const code = [{ ufo: dir, path: 'sources/T.ufo/features.fea', definesCalt: true }];
  const fea = draftModel(font, { defaults: 'B', alternates: 'B.ss01', mode: 'class' }, { featureCode: code });
  assert.equal(fea.feaCalt, 'sources/T.ufo/features.fea');
  assert.equal(fea.canSet, true);
  assert.equal(feaCaltPath(font, [{ ufo: 'Other.ufo', path: 'x', definesCalt: true }]), dir === 'Other.ufo' ? 'x' : null, 'another master\'s file is not the one export reads');
  assert.equal(feaCaltPath(font, [{ ufo: dir, path: 'x', definesCalt: false }]), null);
});

test('the Masters panel lists intermediate layers with their master, location and glyphs', async () => {
  const font = createSampleFont();
  const [light] = font.masters;
  const tag = Object.keys(light.location)[0];
  const n = font.glyphs.n;
  const withIm = {
    ...font,
    designspace: { ...font.designspace, intermediates: [{ id: 'i1', name: '{450}', master: light.id, location: { ...light.location, [tag]: 450 } }] },
    glyphs: { ...font.glyphs, n: { ...n, intermediates: { i1: { ...n.layers[light.id] } } } },
  };
  const m = mastersModel(withIm);
  assert.equal(m.intermediates.length, 1);
  assert.deepEqual({ ...m.intermediates[0], location: undefined }, { id: 'i1', name: '{450}', master: { id: light.id, name: light.name }, location: undefined, glyphs: ['n'] });
  assert.equal(m.intermediates[0].location.find((c) => c.tag === tag).design, 450);
  assert.deepEqual(mastersModel(font).intermediates, []);
});

test('the Masters panel lists masters, axes and instances, and the glyphs out of step', async () => {
  const font = createSampleFont();
  const m = mastersModel(font);
  assert.deepEqual(m.masters.map((x) => x.id), font.masters.map((x) => x.id));
  assert.equal(m.masters.filter((x) => x.isDefault).length, 1);
  assert.equal(m.axes.length, new Set(font.masters.flatMap((x) => Object.keys(x.location ?? {}))).size);
  assert.deepEqual(m.problems, []);
  for (const x of m.masters) assert.equal(outOfStepText(x), null, `${x.name} starts in step`);
  assert.match(locationText(m.masters[0].location), /^\w+ -?\d/);
  assert.equal(freeMasterName(font, 'Bold'), 'Bold 2');
  assert.equal(freeMasterName(font, 'Heavy'), 'Heavy');

  // A one-master repair that drops a node leaves n out of step in that master only.
  const other = m.masters.find((x) => !x.isDefault).id;
  const glyph = font.glyphs.n;
  const layer = glyph.layers[other];
  const path = layer.paths[0];
  const cut = { ...glyph, layers: { ...glyph.layers, [other]: { ...layer, paths: [{ ...path, points: path.points.slice(1) }, ...layer.paths.slice(1)] } } };
  const after = mastersModel({ ...font, glyphs: { ...font.glyphs, n: cut } });
  assert.deepEqual(after.masters.find((x) => x.id === other).incompatible, ['n']);
  assert.match(outOfStepText(after.masters.find((x) => x.id === other)), /1 glyph out of step/);
  for (const x of after.masters.filter((y) => y.id !== other)) assert.deepEqual(x.incompatible, []);

  // A glyph with no layer in a master is listed as missing there, not as out of step.
  const { [other]: _gone, ...rest } = glyph.layers;
  const gap = mastersModel({ ...font, glyphs: { ...font.glyphs, n: { ...glyph, layers: rest } } }).masters.find((x) => x.id === other);
  assert.deepEqual([gap.incompatible, gap.missing], [[], ['n']]);
  assert.match(outOfStepText(gap), /1 with no layer/);
  assert.equal(shortError('deleteMaster: no master X\nExample: {}'), 'deleteMaster: no master X');
});

test('the Masters panel shows instances in user coordinates, and a linked one by its master', async () => {
  const { createSession } = await import('../src/agent/session.js');
  const session = createSession({ font: createSampleFont() });
  const def = mastersModel(session.state.font).masters.find((x) => x.isDefault);
  const tag = def.location[0].tag;
  session.tools.edit([{ op: 'addInstance', args: { styleName: 'Mid', location: { [tag]: def.location[0].user } } }, { op: 'addInstance', args: { styleName: 'Same', linkedMaster: def.id } }], { why: 'test' });
  const m = mastersModel(session.state.font);
  assert.deepEqual(m.instances.map((i) => i.styleName), ['Mid', 'Same']);
  assert.equal(m.instances[0].location[0].user, def.location[0].user);
  assert.equal(m.instances[1].linkedMaster.id, def.id);

  // With a map, a master's design location shows its user value beside it, and the instance stays in user space.
  const axis = m.axes[0];
  const map = [[axis.minimum, axis.minimum], [axis.maximum, axis.maximum * 2]]; // the default (the minimum) stays put
  const r = session.tools.edit([{ op: 'setAxis', args: { axis: axis.id, map } }], { why: 'map' });
  assert.ok(r.applied, JSON.stringify(r));
  const mapped = mastersModel(session.state.font);
  const other = mapped.masters.find((x) => !x.isDefault);
  assert.equal(other.location[0].mapped, true);
  const d = other.location[0].design;
  assert.ok(Math.abs(other.location[0].user - (axis.minimum + (d - axis.minimum) * (axis.maximum - axis.minimum) / (2 * axis.maximum - axis.minimum))) < 1e-9);
  assert.match(locationText(other.location), /\(user \d+(\.\d+)?\)/);
  assert.deepEqual(mapped.axes[0].map, map);
  assert.equal(mapped.instances[0].location[0].user, def.location[0].user, 'a user-space instance keeps its user value');
  assert.match(locationText(mapped.instances[0].location, 'user'), new RegExp(`^${tag} ${def.location[0].user}$`));
});

// ---------------------------------------------------------------- Components (#62)
import { usesModel, placementsModel, transformWords, resolveTrail, goToGlyph, goBack, TRAIL_LIMIT, selectedPaths, partName, editWords, offsetSteps, decomposeStep, placementAcross } from '../src/ui/panels/componentsModel.js';
import { createSession } from '../src/agent/session.js';
import { runCommand } from '../src/agent/cli.js';

async function usesSession() {
  const s = createSession({ font: createSampleFont() });
  const edit = (steps) => runCommand(s, `edit ${JSON.stringify(steps)} -- build`);
  await edit([{ op: 'createGlyph', args: { glyph: 'linked' } }, { op: 'addComponent', args: { base: 'o' } }]);
  await edit([{ op: 'createGlyph', args: { glyph: 'nested' } }, { op: 'addComponent', args: { base: 'linked', x: 20 } }]);
  await edit([{ op: 'createGlyph', args: { glyph: 'twice' } }, { op: 'addComponent', args: { base: 'o' } }, { op: 'addComponent', args: { base: 'o', x: 650 } }]);
  return s;
}

test('Components: "Used in" lists each route once, nested ones with the glyph they pass through', async () => {
  const s = await usesSession();
  const m = usesModel(s.font, 'o', 'm-light');
  assert.equal(m.complete, true);
  assert.match(m.verdict, /changes 3 glyphs, 4 placements \(1 through another component\)/);
  assert.deepEqual(m.rows.map((r) => [r.host, r.via, r.where]), [
    ['linked', '', 'at 0, 0'], ['nested', 'linked', 'at 20, 0'], ['twice', '', 'at 0, 0'], ['twice', '', 'at 650, 0'],
  ]);
  assert.match(usesModel(s.font, 'n', 'm-light').verdict, /n is not placed as a component in Light/);
  assert.deepEqual(placementsModel(s.font, 'twice', 'm-light').map((p) => [p.base, p.where, p.exists]), [['o', 'at 0, 0', true], ['o', 'at 650, 0', true]]);
});

test('Components: a transform reads in words, and a mirrored placement says so', () => {
  assert.equal(transformWords([1, 0, 0, -1, 0, 700]), 'at 0, 700, mirrored top to bottom');
  assert.equal(transformWords([-1, 0, 0, 1, 500, 0]), 'at 500, 0, mirrored left to right');
  assert.equal(transformWords([0.5, 0, 0, 0.5, 1.25, 0]), 'at 1.25, 0, scaled 0.5 × 0.5');
});

test('Components: going to a host and back restores glyph, master, selection and viewport, and never touches the font', async () => {
  const s = await usesSession();
  s.canvas.setGlyph('o');
  s.canvas.setMaster('m-bold');
  const ids = s.font.glyphs.o.layers['m-bold'].paths[0].points.slice(0, 2).map((p) => p.id);
  s.canvas.setSelection(ids);
  const rev = s.font.rev, undo = s.state.undoStack.length;
  let vp = { zoom: 2, tx: 10, ty: 20 }, fits = 0;
  const viewport = { get: () => vp, set: (v) => { vp = v; }, fit: () => { fits++; vp = { zoom: 1, tx: 0, ty: 0 }; } };
  let trail = goToGlyph(s, [], 'nested', viewport);
  assert.equal(s.state.glyph, 'nested');
  assert.equal(fits, 1, 'the host is fitted in view');
  assert.equal(trail.length, 1);
  trail = goBack(s, trail, viewport);
  assert.deepEqual([s.state.glyph, s.state.master, [...s.state.selection].sort()], ['o', 'm-bold', [...ids].sort()]);
  assert.deepEqual(vp, { zoom: 2, tx: 10, ty: 20 });
  assert.deepEqual(trail, []);
  assert.equal(s.font.rev, rev, 'going and coming back made no revision');
  assert.equal(s.state.undoStack.length, undo, 'and no undo step');
});

test('Components: the way back survives a rename, drops deleted points and dead stops, and is capped', async () => {
  const s = await usesSession();
  s.canvas.setGlyph('o');
  const ids = s.font.glyphs.o.layers['m-light'].paths[0].points.slice(0, 2).map((p) => p.id);
  s.canvas.setSelection([...ids, 'n999']);
  const trail = goToGlyph(s, [], 'twice');
  await runCommand(s, `edit ${JSON.stringify([{ op: 'renameGlyph', args: { glyph: 'o', to: 'o.round' } }])} -- rename`);
  const { stop } = resolveTrail(s.font, trail);
  assert.equal(stop.glyph, 'o.round', 'the stop holds the glyph id, so a rename keeps the way back');
  assert.deepEqual(stop.selection.sort(), [...ids].sort(), 'a point that is gone is not selected again');
  assert.equal(resolveTrail(s.font, [{ ...trail[0], glyphId: 'gone' }]).stop, null, 'a stop whose glyph is gone is dropped');
  let long = [];
  for (let i = 0; i < TRAIL_LIMIT + 5; i++) long = goToGlyph(s, long, i % 2 ? 'twice' : 'nested');
  assert.equal(long.length, TRAIL_LIMIT);
});

test('Components: the list follows an edit and its undo', async () => {
  const s = await usesSession();
  await runCommand(s, `edit ${JSON.stringify([{ op: 'createGlyph', args: { glyph: 'thrice' } }, { op: 'addComponent', args: { base: 'o', x: 5 } }])} -- more`);
  assert.equal(usesModel(s.font, 'o', 'm-light').rows.length, 5);
  await runCommand(s, 'undo');
  assert.equal(usesModel(s.font, 'o', 'm-light').rows.length, 4);
});
// ---------------------------------------------------------------- Samples and Italic (issues #86, #85)

test('the Samples popover opens under its button and stays inside the window', async () => {
  const { popoverPlace } = await import('../src/ui/samplesPopover.js');
  assert.deepEqual(popoverPlace({ left: 400, right: 470, bottom: 60 }, 296, 1440, 8), { left: 400, top: 68 });
  assert.deepEqual(popoverPlace({ left: 1300, right: 1370, bottom: 60 }, 296, 1440, 8), { left: 1136, top: 68 }, 'pulled in from the right edge');
  assert.deepEqual(popoverPlace({ left: 2, right: 40, bottom: 30.4 }, 296, 1440, 8), { left: 8, top: 38 }, 'kept off the left edge');
});

test('the Samples panel lists samples, marks the one showing and offers to save the proof text', async () => {
  const { samplesModel, compareModel } = await import('../src/ui/panels/samples.js');
  const samples = [{ name: 'EVE', text: 'EVE', occurrence: 2, from: { kind: 'source' } }, { name: 'Ho', text: 'Ho', occurrence: null, from: { kind: 'build', digest: `sha256:${'ab'.repeat(32)}` } }];
  const m = samplesModel({ samples, showing: { sample: 'EVE', occurrence: 2 }, proofText: 'HOH' });
  assert.deepEqual(m.rows.map((r) => [r.name, r.on]), [['EVE', true], ['Ho', false]]);
  assert.equal(m.rows[0].occurrence, 'at E (2)');
  assert.equal(m.rows[1].build?.short, 'from build abababab');
  assert.equal(m.showing, true, 'the pane offers the way back to the text before the recall');
  assert.equal(m.canSave, true);
  assert.equal(samplesModel({ samples: [], showing: null, proofText: null }).canSave, false, 'nothing to save without a proof text');
  assert.equal(samplesModel({ samples: [], showing: null, proofText: '<b>' }).saveText, '“<b>”', 'the text is kept as typed; the template sets it as text, never as markup');

  const r = {
    sample: 'EVE', text: 'AV', digest: `sha256:${'cd'.repeat(32)}`, identity: { known: true, superseded: false, stale: true, note: 'The font has changed.' },
    measured: 'advances', note: 'No shaping engine ran.', differences: 1, missingInBinary: [],
    runs: [{ char: 'A', differences: ['offset to the next glyph -40 in the source, -30 in the binary'] }, { char: 'V' }],
    active: { index: 1, char: 'V', gaps: [{ between: ['A', 'V'], at: [0, 1], source: -40, binary: -30 }] },
  };
  const c = compareModel(r);
  assert.equal(c.status, 'built before the last change');
  assert.equal(c.differs, '1 character differ');
  assert.deepEqual(c.active?.gaps, [{ text: 'AV: -40 in the source, -30 in the binary', differs: true }]);
  assert.deepEqual(c.diffs, [{ char: 'A', text: 'offset to the next glyph -40 in the source, -30 in the binary' }]);
});

test('the Italic panel shows a form per upright, and its fields become the same derive call as the CLI', async () => {
  const { italicModel, recipeInput } = await import('../src/ui/panels/italic.js');
  const { setup } = await import('./support/files.js');
  const { session, run } = setup();
  await run('derive set Light --angle 9 --swap n=o');
  const list = session.files.derive({ action: 'list' });
  assert.deepEqual(list.uprights.map((u) => u.styleName), ['Light', 'Bold']);
  const [light, bold] = italicModel(list).rows;
  assert.equal(light.styleName, 'Light');
  assert.deepEqual(light.status, { kind: 'builds', styleName: 'Light Italic', styleMap: light.status.styleMap });
  assert.equal(light.swaps, 'n=o');
  assert.equal(light.angle, '9');
  assert.deepEqual(bold.status, { kind: 'none' });
  assert.equal(bold.placeholder, 'Bold Italic');

  const input = recipeInput('m-bold', { angle: '12', styleName: ' ', swaps: 'o=v , ', enabled: 'on' });
  assert.deepEqual(input, { action: 'set', target: 'm-bold', angle: 12, enabled: true, swaps: ['o=v'] });
  const set = session.act('derive', input);
  assert.match(session.scriptText(), /^derive set m-bold --angle 12 --swap o=v --on$/m, 'the pane\'s set is a line in the session script');
  assert.equal(typeof set.undoLabel, 'string', 'and one undo step');
  assert.equal(set.builds.styleName, 'Bold Italic');
  assert.equal(set.recipe.angle, 12);
  const p = session.files.derive({ action: 'preview', target: 'm-bold', glyph: 'n' });
  assert.match(p.svg.upright, /^<svg[^>]*><path[^>]*fill="currentColor"[^>]*d="M/);
  assert.notEqual(p.svg.upright, p.svg.derived, 'the derived drawing is slanted');
  assert.equal(p.glyph, 'n');
  assert.equal(p.from, 'Bold');
  assert.equal(p.angle, 12);
});

test('the Italic panel turns a recipe off and on again, and escapes what the person typed', async () => {
  const { italicModel, recipeInput } = await import('../src/ui/panels/italic.js');
  const { setup } = await import('./support/files.js');
  const { session } = setup();
  const f = session.files;
  f.derive(recipeInput('m-light', { angle: '9', styleName: 'Lean <i> & co' }));
  let [light] = italicModel(f.derive({ action: 'list' })).rows;
  assert.deepEqual(light.status, { kind: 'off' }, 'an unchecked Build it box keeps the recipe and builds nothing');
  assert.equal(light.enabled, false);
  assert.equal(light.recipeStyleName, 'Lean <i> & co', 'the model keeps the text as typed; the template sets it as a value, never as markup');
  f.derive(recipeInput('m-light', { angle: '9', styleName: 'Light Italic', enabled: 'on' }));
  [light] = italicModel(f.derive({ action: 'list' })).rows;
  assert.equal(light.status.kind, 'builds', 'checking the box builds it again');
  assert.equal(light.status.styleName, 'Light Italic');
  assert.equal(light.enabled, true);
});

test('the Recipes panel classifies each line and draws a ready one on its anchors, without changing the font', async () => {
  const { setup } = await import('./support/files.js');
  const { recipesModel, recipePreview, previewOf } = await import('../src/ui/panels/recipes.js');
  const { planRecipes } = await import('../src/agent/recipes.js');
  const { session: s } = setup();
  s.tools.edit([
    { op: 'createGlyph', args: { char: 'U' } },
    { op: 'addRectangle', args: { x: 60, y: 0, width: 480, height: 700 } },
    { op: 'addAnchor', args: { name: 'top', x: 300, y: 700 } },
    { op: 'createGlyph', args: { glyph: 'dieresiscomb', unicodes: ['U+0308'], category: 'Mark', width: 0 } },
    { op: 'addRectangle', args: { x: 40, y: 40, width: 40, height: 40 } },
    { op: 'addAnchor', args: { name: '_top', x: 100, y: 0 } },
    { op: 'addAnchor', args: { name: 'top', x: 100, y: 120 } },
    { op: 'createGlyph', args: { glyph: 'acutecomb', unicodes: ['U+0301'], category: 'Mark', width: 0 } },
    { op: 'addRectangle', args: { x: 20, y: 20, width: 40, height: 80 } },
    { op: 'addAnchor', args: { name: '_top', x: 40, y: 0 } },
  ], { why: 'Fixture' });
  const font = s.font;
  const [plan] = planRecipes(font, ['U+dieresiscomb+acutecomb=Udieresisacute']);
  const view = recipePreview(font, plan, 'm-light');
  // dieresiscomb at (200,700): its square from (240,740); acutecomb at (260,820): its bar from (280,840) to (320,920).
  assert.equal(view.width, s.font.glyphs.U.layers['m-light'].width);
  assert.match(view.d, /M240 740/);
  assert.match(view.d, /280 840/);
  assert.equal(view.box[3], 920);
  const model = recipesModel(font, 'U+dieresiscomb+acutecomb=Udieresisacute\nU+ringcomb=Uring', 'm-light');
  assert.deepEqual(model?.items.map((i) => [i.ready, i.status]), [[true, 'Ready'], [false, 'Missing glyph']]);
  assert.equal(model?.ready, 1);
  assert.equal(model?.total, 2);
  assert.deepEqual(model?.items.map((i) => !!i.drawing), [true, false], 'only the ready recipe is drawn');
  assert.match(model?.items[0].drawing?.d ?? '', /M240 740/);
  assert.equal(s.font, font, 'previewing changes nothing');
  assert.equal(s.font.glyphs.Udieresisacute, undefined);
  assert.equal(recipesModel(font, '', 'm-light'), null, 'no lines: the pane shows how to write one');
  // The preview: the picked recipe while it can be drawn, and never a ready one with no drawing in this master (#572).
  const [a, b, c] = [{ recipe: 'a', ready: true, drawing: null }, { recipe: 'b', ready: true, drawing: {} }, { recipe: 'c', ready: true, drawing: {} }];
  assert.equal(previewOf([a, b, c], null), b);
  assert.equal(previewOf([a, b, c], 'c'), c);
  assert.equal(previewOf([a, b, c], 'a'), b);
  assert.equal(previewOf([a], 'a'), null);
  const twice = recipesModel(font, 'U+dieresiscomb=Q\nU+acutecomb=Q', 'm-light');
  assert.deepEqual(twice?.items.map((i) => i.status), ['Built twice', 'Built twice'], 'two lines building one glyph are both blocked');
  assert.equal(twice?.ready, 0);
});

// ---------------------------------------------------------------- Zones (#78)
import { zonesModel } from '../src/ui/panels/zonesModel.js';

test('Zones: each master lists its misses first, the master in view on top, and a master without zones says so', () => {
  const font = createSampleFont();
  font.masters = font.masters.map((m) => (m.id === 'm-light' ? { ...m, zones: { xHeight: 4, baseline: -12 } } : m));
  const [first, second] = zonesModel(font, 'n', 'm-bold');
  assert.equal(first.master, 'm-bold');
  assert.equal(first.zones, '');
  assert.deepEqual(first.rows, []);
  assert.equal(second.zones, 'xHeight +4, baseline -12');
  assert.deepEqual(second.rows[0], { id: 'n16', y: 505, metric: 'xHeight', place: 'outside', words: 'outside the zone at xHeight, 1 off' });
  assert.equal(second.counts.outside, 1);
  assert.ok(second.counts.on >= 4, 'the nodes on the baseline and the x-height line');
});

test('Components extract: a selection names the closed paths it touches; the op makes the part, places it, and one undo takes it back', async () => {
  const { createSession } = await import('../src/agent/session.js');
  const s = createSession({ font: createSampleFont() });
  s.canvas.setGlyph('o');
  const layer = () => s.font.glyphs.o.layers[s.state.master];
  const [outer, inner] = layer().paths;
  const node = outer.points.find((p) => p.type !== 'offcurve');
  // A node and a segment on the outer path, and the inner path by id: both paths, in layer order.
  assert.deepEqual(selectedPaths(layer(), [inner.id, node.id, 's' + node.id.slice(1)]), { paths: [outer.id, inner.id], open: [] });
  assert.deepEqual(selectedPaths(layer(), ['n999']), { paths: [], open: [] });
  assert.equal(partName(s.font, 'o'), 'o.part1');
  const ink = layerMetrics(layer(), s.font);
  const undo = s.state.undoStack.length;
  const r = s.tools.edit([{ op: 'convertPathsToComponent', args: { glyph: 'o', paths: [inner.id], name: partName(s.font, 'o') } }], { why: 'extract' });
  assert.equal(editWords(r), '');
  assert.ok(s.font.glyphs['o.part1']);
  assert.deepEqual(layer().components.map((c) => c.base), ['o.part1']);
  assert.equal(partName(s.font, 'o'), 'o.part2');
  assert.deepEqual(placementsModel(s.font, 'o', s.state.master).map((p) => [p.base, p.x, p.y]), [['o.part1', 0, 0]]);
  assert.deepEqual(layerMetrics(layer(), s.font).bounds, ink.bounds, 'the ink stays where it was');
  assert.equal(s.state.undoStack.length, undo + 1);
  await runCommand(s, 'undo');
  assert.ok(!s.font.glyphs['o.part1'] && !layer().components?.length);
});

test('Components edit: offsets and decompose find each master\'s own placement id, through tools.edit', async () => {
  const { createSession } = await import('../src/agent/session.js');
  const s = createSession({ font: createSampleFont() });
  s.canvas.setGlyph('o');
  const [light, bold] = s.font.masters.map((m) => m.id);
  // A path drawn in Light only uses up an id there, so the placement ids differ between masters.
  s.canvas.commitSteps([{ op: 'addPath', args: { points: [[900, 900], [950, 900], [950, 950]] }, master: light }], 'spend an id', { allMasters: false });
  s.canvas.commitSteps([{ op: 'deletePath', args: { path: s.font.glyphs.o.layers[light].paths.at(-1).id }, master: light }], 'tidy', { allMasters: false });
  s.canvas.setGlyph('o');
  // addComponent takes each master's own next id (convertPathsToComponent gives one id everywhere).
  s.tools.edit([{ op: 'addComponent', glyph: 'o', args: { base: 'n' } }], { why: 'place' });
  const idIn = (mid) => s.font.glyphs.o.layers[mid].components[0].id;
  assert.notEqual(idIn(light), idIn(bold), 'the fixture gives different ids');
  assert.deepEqual(placementAcross(s.font, 'o', light, idIn(light), [light, bold]).ids, { [light]: idIn(light), [bold]: idIn(bold) });
  // All masters: each master moves its own placement by the same amount.
  const steps = offsetSteps(s.font, 'o', light, idIn(light), 'x', 12, true);
  assert.deepEqual(steps.map((x) => [x.master, x.args.id, x.args.dx]), [[light, idIn(light), 12], [bold, idIn(bold), 12]]);
  const undo = s.state.undoStack.length;
  const r = s.tools.edit(steps, { why: 'move' });
  assert.equal(editWords(r), '');
  assert.deepEqual([light, bold].map((mid) => placementsModel(s.font, 'o', mid)[0].x), [12, 12]);
  assert.equal(s.state.undoStack.length, undo + 1);
  assert.deepEqual(offsetSteps(s.font, 'o', light, idIn(light), 'x', 12, true), [], 'no step when nothing moves');
  // decomposeComponents names one id for every master, so differing ids are refused in words.
  assert.match(decomposeStep(s.font, 'o', light, idIn(light)).problem, /different ids/);
  assert.equal(editWords({ applied: false, reason: 'touches 30 glyphs' }), 'Proposed for review: touches 30 glyphs.');
});

test('Components edit: a placement with the same id everywhere decomposes back into paths in every master', async () => {
  const { createSession } = await import('../src/agent/session.js');
  const s = createSession({ font: createSampleFont() });
  s.canvas.setGlyph('o');
  const inner = s.font.glyphs.o.layers[s.state.master].paths[1].id;
  s.tools.edit([{ op: 'convertPathsToComponent', args: { glyph: 'o', paths: [inner], name: 'o.part1' } }], { why: 'extract' });
  s.canvas.setGlyph('o');
  const id = s.font.glyphs.o.layers[s.state.master].components[0].id;
  const d = decomposeStep(s.font, 'o', s.state.master, id);
  assert.deepEqual(d, { step: { op: 'decomposeComponents', glyph: 'o', args: { ids: [id] } } });
  const r = s.tools.edit([d.step], { why: 'decompose' });
  assert.equal(r.applied, true, JSON.stringify(r.reason));
  for (const m of s.font.masters) {
    assert.equal(s.font.glyphs.o.layers[m.id].components?.length ?? 0, 0);
    assert.equal(s.font.glyphs.o.layers[m.id].paths.length, 2);
  }
  assert.deepEqual(selectedPaths(undefined, ['n2']), { paths: [], open: [] }, 'no layer, no paths');
});

// ---------------------------------------------------------------- Spacing (#63)
import { spacingModel, spacingSteps, keyNudge } from '../src/ui/panels/spacingModel.js';

test('Spacing: the occurrence, its neighbours and pairs, and a left nudge that moves the ink, grows the advance and undoes in one step', async () => {
  const s = createSession({ font: createSampleFont() });
  await runCommand(s, 'scene line "vo vo" --at 3');
  let m = spacingModel(s.font, s.occurrence(), s.state.master, s.glyphsInView());
  assert.equal(m.where, 'o, 2 of 2 in the line');
  assert.deepEqual([m.left, m.right], ['v', null]);
  assert.deepEqual(m.pairs.left, { pair: ['v', 'o'], value: 0, from: 'no kerning record' });
  assert.equal(m.pairs.right, null, 'no pair at the end of the line');
  assert.deepEqual(m.others, [1, 3]);
  const before = { ...m.metrics };
  const undo = s.state.undoStack.length;
  s.canvas.commitSteps(spacingSteps(s.font, 'o', [s.state.master], 'left', { value: before.lsb + 10 }), 'left', { allMasters: false });
  m = spacingModel(s.font, s.occurrence(), s.state.master, s.glyphsInView());
  assert.deepEqual([m.metrics.lsb, m.metrics.rsb, m.metrics.width], [before.lsb + 10, before.rsb, before.width + 10], 'the ink shifts 10 and the advance grows 10');
  assert.equal(s.occurrence().index, 3, 'the edit keeps the occurrence');
  assert.equal(s.state.undoStack.length, undo + 1);
  await runCommand(s, 'undo');
  m = spacingModel(s.font, s.occurrence(), s.state.master, s.glyphsInView());
  assert.deepEqual(m.metrics, before, 'one undo restores it');
});

test('Spacing: an empty glyph takes a width but no bearings, and keys nudge by 1 or 10', async () => {
  const s = createSession({ font: createSampleFont() });
  await runCommand(s, `edit ${JSON.stringify([{ op: 'createGlyph', args: { glyph: 'space.alt', width: 200 } }])} -- empty`);
  s.canvas.setGlyph('space.alt');
  const m = spacingModel(s.font, s.occurrence(), s.state.master, s.glyphsInView());
  assert.equal(m.empty, true);
  const mid = s.state.master;
  assert.deepEqual(spacingSteps(s.font, 'space.alt', [mid], 'left', { delta: 1 }), []);
  assert.deepEqual(spacingSteps(s.font, 'space.alt', [mid], 'width', { delta: 10 }), [{ op: 'setWidth', args: { width: 210 }, master: mid, allMasters: false }]);
  assert.deepEqual(spacingSteps(s.font, 'space.alt', [mid], 'width', { value: 200 }), [], 'no step when nothing changes');
  assert.deepEqual([keyNudge('ArrowUp', false), keyNudge('ArrowDown', true), keyNudge('a', false)], [1, -10, 0]);
});

test('Spacing: with All masters on, a nudge adds to each master its own value instead of copying the one in view', async () => {
  const s = createSession({ font: createSampleFont() });
  const ids = s.font.masters.map((m) => m.id);
  assert.ok(ids.length > 1);
  s.canvas.setGlyph('o');
  // Make the masters differ first, so a copied value would show.
  s.canvas.commitSteps(spacingSteps(s.font, 'o', [ids[1]], 'left', { delta: 7 }), 'bold only', { allMasters: false });
  const lsb = (mid) => layerMetrics(s.font.glyphs.o.layers[mid], s.font).left;
  const before = ids.map(lsb);
  const undo = s.state.undoStack.length;
  s.canvas.commitSteps(spacingSteps(s.font, 'o', ids, 'left', { delta: 10 }), 'all', { allMasters: false });
  assert.deepEqual(ids.map(lsb), before.map((v) => Math.round(v + 10)));
  assert.equal(s.state.undoStack.length, undo + 1, 'one undo step for every master');
});

test('Spacing: a value is rounded to the grid, and a nudge that rounds back to the same value makes no step', () => {
  const font = createSampleFont();
  const mid = font.masters[0].id;
  const grid = { ...font, settings: { ...font.settings, font: { ...(font.settings?.font ?? {}), rounding: { enabled: true, grid: 10 } } } };
  const now = layerMetrics(grid.glyphs.o.layers[mid], grid).left;
  assert.equal(now % 10, 0, 'the fixture o sits on the 10 grid');
  assert.deepEqual(spacingSteps(grid, 'o', [mid], 'left', { value: now + 7 }).map((x) => x.args.left), [now + 10]);
  assert.deepEqual(spacingSteps(grid, 'o', [mid], 'left', { delta: 3 }), [], '+3 rounds back to the same value, so no step');
  assert.deepEqual(spacingSteps(font, 'o', [mid], 'left', { delta: 3 }).map((x) => x.args.left), [now + 3], 'on the 1 grid it moves');
});

test('Spacing: a pair kerned by group says which group record sets it', async () => {
  const s = createSession({ font: createSampleFont() });
  s.tools.edit({ op: 'setKerningGroup', args: { glyphs: ['v'], side: 'right', group: 'v' } });
  s.tools.edit({ op: 'setKerningPair', args: { first: '@v', second: 'o', value: -20 } });
  await runCommand(s, 'scene line "vo" --at 1');
  const m = spacingModel(s.font, s.occurrence(), s.state.master, s.glyphsInView());
  assert.equal(m.pairs.left.value, -20);
  assert.match(m.pairs.left.from, /@v o/);
});

test('the Masters panel scrubber spells places for interpolate and labels what it draws', async () => {
  const font = createSampleFont();
  const m = mastersModel(font);
  const start = scrubStart(m.axes);
  assert.deepEqual(start, { wght: m.axes[0].default });
  // A value set for an axis is clamped to it; a value for an axis that is gone is dropped.
  assert.deepEqual(scrubStart(m.axes, { wght: 5000, wdth: 90 }), { wght: m.axes[0].maximum });
  assert.equal(scrubPlace({ wght: 512.345, wdth: 90 }), 'wght=512.345,wdth=90');
  const s = createSession({ font, glyph: 'n' });
  const r = await s.tools.interpolate('n', { at: scrubPlace({ wght: 500 }), outline: true });
  const [p] = r.places;
  assert.equal(scrubText(p, r.collapsed), 'Light 0.5 + Bold 0.5; width 580');
  assert.equal(scrubText(p, ['p1 at wght=500']), 'Light 0.5 + Bold 0.5; width 580; p1 collapses here');
  assert.equal(scrubText({ problem: 'path counts differ between masters' }), 'path counts differ between masters');
  // y up: the box runs from the ascender (750) down to the descender (-250), padded by 20.
  assert.equal(previewBox(font, p), '-20 -770 620 1040');
});

test('the Cuts panel model: rows for placed and free corners, explicit and inherited params, mixed values, per master', async () => {
  const { createSession } = await import('../src/agent/session.js');
  const { treatmentsModel, parseParam } = await import('../src/ui/panels/treatments.js');
  const { teeFont } = await import('./helpers.js');
  const s = createSession({ font: teeFont(), glyph: 'T' });
  await s.tools.apply('inkTrap', ['nx4x8'], { shape: 'round', depth: 15 });
  const schemas = { inkTrap: s.tools.describe('inkTrap').params.properties };
  // Nothing picked: one placed row and one free corner, no params.
  const none = treatmentsModel(s.tools.cuts('T'), null, schemas);
  assert.deepEqual(none.rows.map((r) => [r.id, r.where]), [['t1', 'nx4x8'], [null, 'nx2x8']]);
  assert.deepEqual(none.params, []);
  // t1 picked: depth and shape are set here, aperture comes from the font default.
  const one = treatmentsModel(s.tools.cuts('T'), s.tools.tune(['t1']), schemas);
  const p = Object.fromEntries(one.params.map((x) => [x.name, x]));
  assert.equal(p.depth.value, '15');
  assert.equal(p.depth.explicit, 'all');
  assert.equal(p.aperture.explicit, 'none');
  assert.equal(p.aperture.inherited, '0.35thinstem');
  assert.deepEqual(p.shape.choices, ['notch', 'round', 'slot']);
  assert.deepEqual(one.masters.map((m) => [m.name, m.drawn]), [['Light', true], ['Bold', true]]);
  assert.match(one.masters[1].facts, /depth 15, aperture 21, stem 110/);
  // Two placements that disagree on depth: mixed, and "set on some" where only one overrides.
  await s.tools.apply('inkTrap', ['nx2x8'], { depth: 25 });
  const two = treatmentsModel(s.tools.cuts('T'), s.tools.tune(['t1', 't2']), schemas);
  const q = Object.fromEntries(two.params.map((x) => [x.name, x]));
  assert.equal(q.depth.mixed, true);
  assert.equal(q.shape.explicit, 'some');
  assert.deepEqual(two.picked, ['t1', 't2']);
  // Field text back to values.
  assert.equal(parseParam('40'), 40);
  assert.equal(parseParam('0.5stem'), '0.5stem');
  assert.deepEqual(parseParam('{"Light": 20, "Bold": 40}'), { Light: 20, Bold: 40 });
  assert.throws(() => parseParam('{Light: 20}'), /not valid JSON/);
});

test('tune with nothing to set only reports, and changes nothing', async () => {
  const { createSession } = await import('../src/agent/session.js');
  const { teeFont } = await import('./helpers.js');
  const s = createSession({ font: teeFont(), glyph: 'T' });
  await s.tools.apply('inkTrap', ['nx4x8'], { depth: 15 });
  const before = s.font.glyphs.T, undo = s.state.undoStack.length;
  const r = s.tools.tune(['t1']);
  assert.equal(r.inspect, true);
  assert.equal(r.placements[0].explicit.depth, 15);
  assert.equal(s.font.glyphs.T, before);
  assert.equal(s.state.undoStack.length, undo);
});

test('Masters pane: an axis map is typed as user and design pairs, one per comma', () => {
  assert.deepEqual(parseAxisMap('100 20, 400 80, 900 200'), { map: [[100, 20], [400, 80], [900, 200]] });
  assert.deepEqual(parseAxisMap('50:25,100=100, 75 → 60, 80->70'), { map: [[50, 25], [100, 100], [75, 60], [80, 70]] });
  assert.deepEqual(parseAxisMap('  '), { map: [] });
  assert.match(parseAxisMap('100 20, 400').error, /"400" is not a pair/);
  assert.match(parseAxisMap('100 20 30').error, /not a pair/);
  assert.match(parseAxisMap('a b').error, /not a pair/);
  assert.equal(axisMapText([[50, 25], [100, 100]]), '50 25, 100 100');
});

test('Masters pane: the axis form builds addAxis, or setAxis with only what changed, and an add on the three-master font is one undo step', async () => {
  const add = axisFormArgs({ tag: 'wdth', name: '', minimum: '50', default: '100', maximum: '100', hidden: false, map: '50 25, 100 100' });
  assert.deepEqual(add, { op: 'addAxis', args: { tag: 'wdth', minimum: 50, default: 100, maximum: 100, map: [[50, 25], [100, 100]] } });
  assert.match(axisFormArgs({ tag: '', minimum: '1', default: '1', maximum: '2' }).error, /tag/);
  assert.match(axisFormArgs({ tag: 'toolong', minimum: '1', default: '1', maximum: '2' }).error, /tag/);
  assert.match(axisFormArgs({ tag: 'wdth', minimum: '50', default: '', maximum: '100' }).error, /minimum, a default and a maximum/);
  assert.match(axisFormArgs({ tag: 'wdth', minimum: '50', default: '100', maximum: '100', map: '50' }).error, /not a pair/);
  const axis = { id: 'axis2', name: 'Width', minimum: 50, maximum: 100, map: [[50, 25], [100, 100]] };
  assert.equal(axisFormArgs({ name: 'Width', minimum: '50', maximum: '100', map: '50 25, 100 100' }, axis), null, 'nothing changed');
  assert.deepEqual(axisFormArgs({ name: 'Width', minimum: '50', maximum: '100', map: '50 30, 100 100' }, axis), { op: 'setAxis', args: { axis: 'axis2', map: [[50, 30], [100, 100]] } });
  // An untouched field parses back to the very map, fractions and all, so a rename sends no map.
  const frac = { id: 'axis3', name: 'Height', minimum: 50, maximum: 100, map: [[50, 33.3333], [100, 100]] };
  assert.deepEqual(axisFormArgs({ name: 'Tall', minimum: '50', maximum: '100', map: axisMapText(frac.map) }, frac), { op: 'setAxis', args: { axis: 'axis3', name: 'Tall' } });
  assert.deepEqual(axisFormArgs({ name: 'Width', minimum: '40', maximum: '120', map: '50 25, 100 100' }, axis), { op: 'setAxis', args: { axis: 'axis2', minimum: 40, maximum: 120 } });
  assert.match(axisFormArgs({ name: 'Width', minimum: 'x', maximum: '100', map: '' }, axis).error, /numbers/);
  const plain = { id: 'axis1', name: 'Weight', minimum: 300, maximum: 700, map: [] };
  assert.equal(axisFormArgs({ name: 'Weight', minimum: '300', maximum: '700', map: '300 300, 700 700' }, plain), null, 'an identity map on an unmapped axis is no change');
  assert.deepEqual(axisFormArgs({ name: 'Width', minimum: '50', maximum: '100', map: '' }, axis), { op: 'setAxis', args: { axis: 'axis2', map: [] } }, 'clearing the field removes the map');
  assert.deepEqual(axisFormArgs({ tag: 'HGHT', name: 'Height', minimum: '0', default: '0', maximum: '100', hidden: true, map: '' }), { op: 'addAxis', args: { tag: 'HGHT', name: 'Height', minimum: 0, default: 0, maximum: 100, hidden: true } });
  assert.match(axisFormArgs({ tag: 'a b', minimum: '1', default: '1', maximum: '2' }).error, /tag/);

  const { createSession } = await import('../src/agent/session.js');
  const { threeMasterFont } = await import('./helpers.js');
  const s = createSession({ font: threeMasterFont(), glyph: 'n' });
  const depth = s.state.undoStack.length;
  s.tools.edit([add], { why: 'Add axis wdth' });
  assert.equal(s.state.undoStack.length, depth + 1, 'one undo step');
  const m = mastersModel(s.font);
  const wdth = m.axes.find((a) => a.tag === 'wdth');
  assert.deepEqual(wdth.map, [[50, 25], [100, 100]]);
  assert.ok(s.font.masters.every((x) => x.location.wdth === 100), 'every master sits at the design default');
  // The form's map, edited, is one setAxis; a map that does not rise is the op's refusal, and nothing changes.
  const before = JSON.stringify(s.font.designspace);
  assert.throws(() => s.tools.edit([axisFormArgs({ name: 'Width', minimum: '50', maximum: '100', map: '50 25, 40 100' }, wdth)], { why: 'Bad map' }), /increase in both columns/);
  assert.equal(JSON.stringify(s.font.designspace), before, 'a refused map leaves the designspace as it was');
  assert.equal(s.state.undoStack.length, depth + 1, 'and no undo step');
  // With the axis in place, a master can be added on it from the same pane's form.
  s.tools.edit([{ op: 'addMaster', args: { name: 'Condensed', from: 'm-regular', copy: 'outlines', location: { wdth: 25 } } }], { why: 'Add master Condensed' });
  assert.equal(s.font.masters.length, 4);
});

// ---------------------------------------------------------------- The inspector and the shortcuts sheet
import { SHORTCUTS, opensSheet } from '../src/ui/shortcuts.js';
import { inspectorTitle, setTypedPosition, typedField, NODE_TYPES } from '../src/ui/inspector.js';
import { keyText } from '../src/ui/keyLabels.js';
import { canvasKey } from '../src/canvas/keymap.js';

test('key labels say Ctrl where the canvas takes Ctrl, and stay as written on a Mac', () => {
  for (const t of ['⌘K', 'Undo (Cmd-Z)', 'Cmd- or Ctrl-scroll']) assert.equal(keyText(t, false), t);
  assert.equal(keyText('Find glyphs (⌘K, or find in the chat)', true), 'Find glyphs (Ctrl-K, or find in the chat)');
  assert.equal(keyText('Nudge 1; Shift 10; Cmd 100', true), 'Nudge 1; Shift 10; Ctrl 100');
  assert.equal(keyText('Cmd- or Ctrl-scroll', true), 'Ctrl-scroll', 'one key, named once');
  assert.equal(keyText('Ctrl-Option: mirror; Option-click a line', true), 'Ctrl-Alt: mirror; Alt-click a line');
  for (const [k, what] of SHORTCUTS.flatMap((g) => g.rows)) assert.doesNotMatch(keyText(`${k} ${what}`, true), /Cmd|⌘|Option/);
});

test('off the Mac, Ctrl-arrow is the nudge by 100 the sheet names, and Ctrl-/ opens the sheet', () => {
  const key = (/** @type {Record<string, unknown>} */ e) => /** @type {KeyboardEvent} */ (/** @type {unknown} */ ({ metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, ...e }));
  for (const mac of [true, false]) {
    const cmd = { metaKey: mac, ctrlKey: !mac };
    assert.deepEqual(canvasKey(key({ key: 'ArrowRight', code: 'ArrowRight', ...cmd }), { mac }), canvasKey(key({ key: 'ArrowRight', code: 'ArrowRight', metaKey: true }), { mac: true }));
    assert.equal(opensSheet(key({ key: '/', code: 'Slash', ...cmd })), true);
  }
  assert.equal(opensSheet(key({ key: '/', code: 'Slash' })), false);
});

test('every Cmd key with a letter in the shortcuts sheet is one the canvas takes, on a Mac and off it', () => {
  // Cmd-K and Cmd-/ are the page's (cmdk.js, shortcuts.js), not the canvas's.
  const keys = SHORTCUTS.flatMap((g) => g.rows).map(([k]) => k).filter((k) => /Cmd-/.test(k) && !/^Cmd-(K|\/|\s)/.test(k));
  assert.ok(keys.length >= 5, keys.join());
  for (const k of keys) for (const mac of [true, false]) {
    const letter = k.slice(-1);
    const e = { key: letter.toLowerCase(), code: `Key${letter}`, metaKey: mac, ctrlKey: !mac, shiftKey: /Shift/.test(k), altKey: /Opt/.test(k) };
    assert.ok(canvasKey(e, { mac }), `${k} does nothing${mac ? '' : ' off the Mac'}`);
  }
});

test('the shortcuts sheet lists every group once, each with rows, and Cmd-/ or Ctrl-/ alone opens it', () => {
  const titles = SHORTCUTS.map((g) => g.title);
  assert.equal(new Set(titles).size, titles.length);
  for (const g of SHORTCUTS) assert.ok(g.rows.length > 0 && g.rows.every(([k, v]) => k && v), g.title);
  assert.ok(SHORTCUTS.some((g) => g.rows.some(([k]) => k === 'Cmd-/')), 'the sheet names its own key');
  assert.equal(opensSheet(/** @type {any} */ ({ key: '/', metaKey: true })), true);
  assert.equal(opensSheet(/** @type {any} */ ({ key: '/', ctrlKey: true })), true);
  assert.equal(opensSheet(/** @type {any} */ ({ key: '/' })), false, 'a bare slash is typing');
  assert.equal(opensSheet(/** @type {any} */ ({ key: '/', code: 'Slash', metaKey: true, shiftKey: true })), false);
  assert.equal(opensSheet(/** @type {any} */ ({ key: '/', code: 'Digit7', metaKey: true, shiftKey: true })), true, 'a German layout types / with Shift-7');
  assert.equal(opensSheet(/** @type {any} */ ({ key: '/', code: 'Slash', ctrlKey: true, altKey: true })), false);
});

test('the inspector names what is selected, and offers the three node types setNodeType takes', () => {
  assert.equal(inspectorTitle(/** @type {any} */ ({ kind: 'one', point: { kind: 'node', id: 'n4' } })), 'Node n4');
  assert.equal(inspectorTitle(/** @type {any} */ ({ kind: 'one', point: { kind: 'handle', id: 'h2' } })), 'Handle h2');
  assert.equal(inspectorTitle(/** @type {any} */ ({ kind: 'many', count: 3, components: 1 })), '2 points and 1 component');
  assert.equal(inspectorTitle(/** @type {any} */ ({ kind: 'component', id: 'c1' })), 'Component c1');
  assert.equal(inspectorTitle(/** @type {any} */ ({ kind: 'none' })), '');
  assert.deepEqual(NODE_TYPES.map((t) => t.type), ['corner', 'smooth', 'g2']);
});

test('a typed coordinate is written to what it was typed for, whatever is selected or in view by then (#926)', async () => {
  const { createSession } = await import('../src/agent/session.js');
  const s = createSession({ font: createSampleFont(), glyph: 'n' });
  s.canvas.setMaster('m-light');
  s.canvas.commitSteps([{ op: 'addComponent', args: { base: 'o', transform: [1, 0, 0, 1, 900, 0] } }], 'Place o');
  const placed = s.layer.components[0].id;
  const handle = s.layer.paths[0].points.find((/** @type {any} */ q) => q.kind === 'handle').id;
  /** Every glyph's drawing but the one written to, to show that nothing else moved. */
  const rest = () => JSON.stringify(Object.entries(s.font.glyphs).map(([name, g]) => [name, Object.entries(g.layers).filter(([m]) => name !== 'n' || m !== 'm-light')]));
  const at = (/** @type {string} */ id) => ({ history: s.state.undoStack, glyphId: s.font.glyphs.n.id, master: 'm-light', id });
  const x = (/** @type {string} */ id) => {
    const layer = s.font.glyphs.n.layers['m-light'];
    return layer.paths[0].points.find((/** @type {any} */ q) => q.id === id)?.x ?? layer.components.find((/** @type {any} */ c) => c.id === id)?.transform[4];
  };
  const others = rest();
  const views = /** @type {[string, () => void][]} */ ([
    ['another node', () => { s.canvas.setGlyph('n'); s.canvas.setMaster('m-light'); s.canvas.setSelection(['n7']); }],
    ['another master', () => { s.canvas.setMaster('m-bold'); s.canvas.setSelection(['n7']); }],
    ['another glyph', () => { s.canvas.setGlyph('o'); s.canvas.setMaster('m-light'); s.canvas.setSelection(['n2']); }],
  ]);
  for (const [i, [what, look]] of views.entries()) for (const id of ['n2', handle, placed]) {
    look();
    const { glyph, master, undoStack } = s.state, steps = undoStack.length, selection = [...s.state.selection], n7 = x('n7');
    assert.equal(setTypedPosition(s, at(id), 'x', 300 + i), true);
    assert.equal(x(id), 300 + i, `${id} with ${what} in view`);
    assert.equal(x('n7'), n7, 'the node selected stays where it is');
    assert.equal(rest(), others, 'no other glyph or master changed');
    assert.equal(s.state.undoStack.length, steps + 1, 'one undo step');
    assert.deepEqual([s.state.glyph, s.state.master, [...s.state.selection]], [glyph, master, selection], 'the view stays');
    assert.equal(setTypedPosition(s, at(id), 'x', 300 + i), false, 'the value it has already is no step');
  }
  // An undo between typing and leaving: the value typed is where it lands, not the distance it was typed from.
  s.tools.history('undo');
  assert.equal(setTypedPosition(s, at('n2'), 'x', 444), true);
  assert.equal(x('n2'), 444);
  // Gone by then: the node, the component, the glyph.
  s.tools.edit([{ op: 'deleteNodes', glyph: 'n', args: { ids: ['n2'] } }, { op: 'deleteComponent', glyph: 'n', args: { id: placed } }], { why: 'Delete both' });
  const font = s.font;
  for (const target of [at('n2'), at(placed), { ...at('n7'), glyphId: 'none' }, { ...at('n7'), master: 'm-none' }]) assert.equal(setTypedPosition(s, target, 'x', 10), false);
  assert.equal(s.font, font, 'nothing was written');
});

test('with All masters on, a typed coordinate moves every master, also after another glyph came into view', async () => {
  const { createSession } = await import('../src/agent/session.js');
  for (const view of ['n', 'o']) {
    const s = createSession({ font: createSampleFont(), glyph: 'n' });
    s.canvas.setMaster('m-light');
    s.canvas.setAllMasters(true);
    const xs = () => s.font.masters.map((/** @type {any} */ m) => s.font.glyphs.n.layers[m.id].paths[0].points.find((/** @type {any} */ q) => q.id === 'n2').x);
    const was = xs(), light = s.font.masters.findIndex((/** @type {any} */ m) => m.id === 'm-light');
    s.canvas.setGlyph(view);
    setTypedPosition(s, { history: s.state.undoStack, glyphId: s.font.glyphs.n.id, master: 'm-light', id: 'n2' }, 'x', was[light] + 7);
    assert.deepEqual(xs(), was.map((/** @type {number} */ v) => v + 7), view);
    assert.equal(s.state.undoStack.at(-1).label, 'Set position (all masters)', view);
  }
});

test('with All masters on and the node missing in one master, the others move, whatever is in view', async () => {
  const { createSession } = await import('../src/agent/session.js');
  const drawn = ['n', 'o'].map((view) => {
    const font = structuredClone(createSampleFont());
    const [path] = font.glyphs.n.layers['m-bold'].paths;
    path.points = path.points.filter((/** @type {any} */ q) => q.id !== 'n2');
    const s = createSession({ font, glyph: 'n' });
    s.canvas.setMaster('m-light');
    s.canvas.setAllMasters(true);
    s.canvas.setGlyph(view);
    assert.equal(setTypedPosition(s, { history: s.state.undoStack, glyphId: s.font.glyphs.n.id, master: 'm-light', id: 'n2' }, 'x', 333), true);
    assert.equal(s.state.undoStack.length, 1);
    return s.font.glyphs.n.layers;
  });
  assert.equal(drawn[0]['m-light'].paths[0].points.find((/** @type {any} */ q) => q.id === 'n2').x, 333);
  assert.deepEqual(drawn[1], drawn[0], 'the same drawing as the gesture makes');
});

test('a typed coordinate is not written into a font opened meanwhile, the same project reopened included', async () => {
  const { createSession } = await import('../src/agent/session.js');
  const s = createSession({ font: createSampleFont(), glyph: 'n' });
  s.canvas.setMaster('m-light');
  const at = { history: s.state.undoStack, glyphId: s.font.glyphs.n.id, master: 'm-light', id: 'n2' };
  setTypedPosition(s, at, 'x', 100);
  s.tools.history('undo');
  assert.equal(setTypedPosition(s, at, 'x', 101), true, 'an edit and an undo keep the font open');
  s.loadFont({ ...s.font }, { glyph: 'n' });
  const { font } = s;
  assert.equal(setTypedPosition(s, at, 'x', 777), false);
  assert.equal(s.font, font);
});

// ---------------------------------------------------------------- The width and height of the selected points
import { mountBoundsControl } from '../src/canvas/boundsControl.js';
import { createRoot } from '../src/vendor/solid/solid-js/solid.js';

test('a typed width is for the points, glyph, master and font it was typed for (#951)', async () => {
  const { createSession } = await import('../src/agent/session.js');
  /** The control on just enough of a page: its two inputs, their listeners and the focus. */
  const open = (allMasters = false, ids = ['n2', 'n7']) => {
    const input = () => ({ value: '', on: /** @type {Record<string, (e?: any) => void>} */ ({}), addEventListener(/** @type {string} */ type, /** @type {() => void} */ fn) { this.on[type] = fn; } });
    const parts = /** @type {Record<string, any>} */ ({ '[data-ink]': {}, '[data-axis="width"]': input(), '[data-axis="height"]': input(), select: { value: 'center' } });
    const s = createSession({ font: createSampleFont(), glyph: 'n' });
    s.canvas.setMaster('m-light');
    s.canvas.setAllMasters(allMasters);
    s.canvas.setSelection(ids);
    const said = /** @type {any[]} */ ([]);
    const control = mountBoundsControl({ session: s, root: /** @type {any} */ ({ querySelector: (/** @type {string} */ q) => parts[q] }), onStatus: (m) => said.push(m) });
    const w = parts['[data-axis="width"]'], page = /** @type {any} */ (globalThis);
    const had = page.document;
    page.document = { activeElement: null };
    try { control.update(); } finally { page.document = had; }
    /** Types a width, changes what is current as leave does, and leaves the field. */
    const type = (/** @type {string} */ text, /** @type {() => void} */ leave) => {
      page.document = { activeElement: w };
      try { w.value = text; leave(); control.update(); page.document.activeElement = null; w.on.blur(); } finally { page.document = had; }
    };
    const span = (/** @type {string} */ m) => { const x = (/** @type {string} */ id) => s.font.glyphs.n.layers[m].paths[0].points.find((/** @type {any} */ q) => q.id === id)?.x; return x('n7') - x('n2'); };
    return { s, type, span, said };
  };
  for (const all of [false, true]) for (const leave of [(/** @type {any} */ c) => c.setSelection(['n3', 'n4']), (/** @type {any} */ c) => c.setGlyph('o'), (/** @type {any} */ c) => c.setMaster('m-bold')]) {
    const { s, type, span, said } = open(all), bold = span('m-bold');
    type('300', () => leave(s.canvas));
    assert.equal(span('m-light'), 300, String(leave));
    assert.equal(span('m-bold') !== bold, all, 'the other master moves only with All masters on');
    assert.deepEqual(s.state.undoStack.map((/** @type {any} */ e) => e.label), [`Set width of selection${all ? ' (all masters)' : ''}`]);
    assert.ok(said.every((m) => !m.error), JSON.stringify(said));
  }
  for (const leave of [(/** @type {any} */ s) => s.loadFont({ ...s.font }, { glyph: 'n' }), (/** @type {any} */ s) => s.tools.edit([{ op: 'deleteNodes', args: { ids: ['n2'] } }], { why: 'Delete' })]) {
    const { s, type } = open(false, ['n2', 'n3', 'n7']); // two of the three are left, enough to resize
    let font;
    type('300', () => { leave(s); s.canvas.setSelection(['n3', 'n7']); font = s.font; });
    assert.equal(s.font, font, 'written nowhere');
  }
});

test('a field taken down writes the value still waiting, and no blank or value put back (#951)', async () => {
  const page = /** @type {any} */ (globalThis), had = page.document;
  /** @param {(on: any, input: any) => void} act @returns {Promise<string[]>} what was written */
  const written = async (act) => {
    const wrote = /** @type {string[]} */ ([]), input = { value: '80', isConnected: true };
    const [on, down] = createRoot((/** @type {() => void} */ dispose) => [typedField((el) => { wrote.push(el.value); }, () => 80), dispose]);
    const type = (/** @type {string} */ text) => { input.value = text; on.input({ currentTarget: input }); };
    page.document = { activeElement: input };
    try { act({ ...on, type }, input); down(); await Promise.resolve(); } finally { page.document = had; }
    return wrote;
  };
  const leave = (/** @type {any} */ on, /** @type {any} */ input, /** @type {any} */ to = null) => { page.document.activeElement = to; on.blur({ currentTarget: input }); };
  assert.deepEqual(await written((on) => on.type('777')), ['777']);
  assert.deepEqual(await written((on, input) => { on.type('777'); leave(on, input, input); }), ['777'], 'the window lost the focus, not the field');
  assert.deepEqual(await written((on) => { on.type('777'); on.type(''); }), [], 'a blank');
  assert.deepEqual(await written((on) => { on.type('777'); on.type('80'); }), [], 'put back');
  assert.deepEqual(await written((on, input) => { on.type('777'); input.value = '90'; leave(on, input); input.value = '777'; }), [], 'reset and left, then the same number by an edit');
});
