// The decision cards' state (src/ui/decisions.js) and the layout helpers
// (src/ui/layout.js), against a real session: no DOM.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSampleFont } from '../src/data/sampleFont.js';
import { createSession } from '../src/agent/session.js';
import { runCommand } from '../src/agent/cli.js';
import { createDecisionTracker } from '../src/ui/decisions.js';
import { clampWidth, readLayout, writeLayout, PANES } from '../src/ui/layout.js';

const fresh = () => {
  const session = createSession({ font: createSampleFont(), glyph: 'n' });
  return { session, t: createDecisionTracker(session) };
};
const nudge = (dx = 4) => [{ op: 'nudgeNodes', args: { ids: ['n2'], dx, dy: 0 } }];

test('a proposal arrives as a full card, shrinks to a link when the person sends, and reads Decided after Apply', () => {
  const { session, t } = fresh();
  const p = session.tools.edit(nudge(), { why: 'Widen the stem', propose: true });
  assert.deepEqual(t.sync(), [p.proposal]);
  assert.equal(t.view(p.proposal).size, 'full');
  assert.equal(t.view(p.proposal).text, 'Decision: Widen the stem');
  t.userSent();
  assert.equal(t.view(p.proposal).size, 'link');
  assert.deepEqual(t.open, [p.proposal]);
  t.expand(p.proposal);
  assert.equal(t.view(p.proposal).size, 'full');
  session.tools.commit(p.proposal);
  t.sync();
  const v = t.view(p.proposal);
  assert.equal(v.status, 'decided');
  assert.equal(v.size, 'link');
  assert.equal(v.text, 'Decided: Widen the stem');
  assert.equal(v.canUndo, true);
  assert.deepEqual(t.open, []);
});

test('direct edits never make a card; nor does a sync with nothing new', () => {
  const { session, t } = fresh();
  session.tools.edit(nudge(), { why: 'Direct' });
  assert.deepEqual(t.sync(), []);
  assert.deepEqual(t.ids, []);
});

test('Undo is offered only while the decision is the newest undo step, and follows undo and redo', () => {
  const { session, t } = fresh();
  const p = session.tools.edit(nudge(), { why: 'Widen the stem', propose: true });
  t.sync();
  session.tools.commit(p.proposal);
  t.sync();
  session.tools.edit(nudge(2), { why: 'A later edit' });
  t.sync();
  let v = t.view(p.proposal);
  assert.equal(v.canUndo, false);
  assert.match(v.undoNote, /Later edits/);
  assert.throws(() => t.undo(p.proposal), /Later edits/);
  session.tools.history('undo'); // the later edit
  assert.equal(t.view(p.proposal).canUndo, true);
  t.undo(p.proposal);
  v = t.view(p.proposal);
  assert.equal(v.status, 'undone');
  assert.equal(v.text, 'Undone: Widen the stem');
  assert.equal(v.canUndo, false);
  session.tools.history('redo');
  v = t.view(p.proposal);
  assert.equal(v.status, 'decided');
  assert.equal(v.canUndo, true);
});

test('a commit where every glyph went stale binds no undo step, even an earlier one with the same label', () => {
  const { session, t } = fresh();
  const p = session.tools.edit([{ op: 'insertNode', args: { segment: 's7', at: { arc: 0.5 } } }], { why: 'Widen the stem', propose: true });
  t.sync();
  // An edit with the same words removes the segment the proposal splits: the proposal can no longer apply.
  session.tools.edit([{ op: 'deleteNodes', args: { ids: ['n7'] } }], { why: 'Widen the stem' });
  const c = session.tools.commit(p.proposal);
  assert.deepEqual(c.accepted, []);
  t.sync();
  const v = t.view(p.proposal);
  assert.equal(v.status, 'stale');
  assert.equal(v.canUndo, false);
  assert.equal(v.text, 'Not applied: Widen the stem (its glyphs were changed or deleted since)');
});

test('a partial accept reads which glyphs were left out', async () => {
  const { session, t } = fresh();
  const p = session.tools.edit([{ op: 'nudgeNodes', args: { ids: ['n/Bold/p1/n2'], dx: 3, dy: 0 } }, { op: 'nudgeNodes', args: { ids: ['o/Bold/p1/n2'], dx: 3, dy: 0 } }], { why: 'Two glyphs', propose: true });
  t.sync();
  await runCommand(session, `accept ${p.proposal} --glyphs n`);
  t.sync();
  const v = t.view(p.proposal);
  assert.equal(v.status, 'partial');
  assert.equal(v.text, 'Decided for n: Two glyphs (o left out)');
});

test('reject, from the CLI or the agent, ends the card the same way', async () => {
  const { session, t } = fresh();
  const a = session.tools.edit(nudge(), { why: 'A', propose: true });
  const b = session.tools.edit(nudge(), { why: 'B', propose: true });
  assert.deepEqual(t.sync(), [a.proposal, b.proposal]);
  await runCommand(session, `reject ${a.proposal}`);
  session.tools.commit(b.proposal, { reject: true });
  t.sync();
  assert.equal(t.view(a.proposal).text, 'Rejected: A');
  assert.equal(t.view(b.proposal).text, 'Rejected: B');
});

test('alwaysPropose: an export waits as a card; another project opening closes open cards', () => {
  const { session, t } = fresh();
  const id = session.holdExport({ format: 'zip', why: 'Export the project', summary: { contents: '.stemma.zip', notes: [] } });
  t.sync();
  assert.equal(t.view(id).kind, 'export');
  session.loadFont(createSampleFont());
  t.sync();
  assert.equal(t.view(id).status, 'closed');
  assert.deepEqual(t.open, []);
});

test('proposals reopened from a saved project, or open before the tracker started, make no card', () => {
  const { session, t } = fresh();
  const before = session.tools.edit(nudge(), { why: 'Before', propose: true });
  t.seed();
  const reopened = session.tools.edit(nudge(), { why: 'Saved', propose: true });
  session.state.proposals.get(reopened.proposal).fileId = '01J…'; // files.js sets this right after the edit
  assert.deepEqual(t.sync(), []);
  assert.equal(t.view(before.proposal), null);
});

test('pane widths are clamped and the saved layout is checked field by field', () => {
  assert.equal(clampWidth('left', 10), PANES.left.min);
  assert.equal(clampWidth('left', 999), PANES.left.max);
  assert.equal(clampWidth('right', 300.4), 300);
  assert.equal(clampWidth('right', NaN), PANES.right.start);
  const mem = new Map();
  const storage = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, v) };
  assert.deepEqual(readLayout(storage), { left: 240, right: 360, sized: { left: false, right: false }, rail: 'glyphs', tab: 'chat', glyphList: false });
  writeLayout(storage, { left: 500, right: 100, rail: null, tab: 'changes', glyphList: false });
  assert.deepEqual(readLayout(storage), { left: 360, right: 280, sized: { left: true, right: true }, rail: null, tab: 'changes', glyphList: false });
  storage.setItem('stemma.layout.v1', '{not json');
  assert.deepEqual(readLayout(storage), { left: 240, right: 360, sized: { left: false, right: false }, rail: 'glyphs', tab: 'chat', glyphList: false });
  storage.setItem('stemma.layout.v1', JSON.stringify({ rail: 'nope', tab: 'nope' }));
  assert.deepEqual(readLayout(storage), { left: 240, right: 360, sized: { left: false, right: false }, rail: 'glyphs', tab: 'chat', glyphList: false });
});

test('settling the agent\'s own proposal tells the agent what happened; the person\'s own proposals tell it nothing', async () => {
  const { agentProposal, decisionReply, hearsLater } = await import('../src/ui/decisions.js');
  const { session } = fresh();
  const mine = session.tools.edit(nudge(), { why: 'Mine', propose: true });
  assert.equal(agentProposal(session, mine.proposal), null);
  const p = session.asAgent(() => session.tools.edit(nudge(6), { why: 'Widen the stem', propose: true }));
  const asked = agentProposal(session, p.proposal);
  assert.deepEqual(asked, { id: p.proposal, why: 'Widen the stem', kind: 'edit', confirm: false });
  const r = session.tools.commit(p.proposal, { byPerson: true });
  assert.equal(decisionReply(asked, 'accept', r), `I accepted ${p.proposal} (Widen the stem): applied to n.`);
  assert.equal(decisionReply(asked, 'reject', { rejected: p.proposal }), `I rejected ${p.proposal} (Widen the stem).`);
  assert.equal(decisionReply(asked, 'accept', null, 'it is stale'), `I tried to accept ${p.proposal} (Widen the stem), but it failed: it is stale`);
  assert.equal(decisionReply({ ...asked, kind: 'export' }, 'accept', { exported: 'Sample-Light.otf' }), `I accepted ${p.proposal} (Widen the stem): exported Sample-Light.otf.`);
  assert.equal(decisionReply({ ...asked, confirm: true }, 'accept', { accepted: ['n'], stale: ['o'] }), `I confirmed ${p.proposal} (Widen the stem): applied to n; left out o: changed or deleted since the proposal.`);
  // Only a rejected export waits for the person's next message.
  const waits = ['edit', 'skill', 'export'].flatMap((kind) => [['accept'], ['reject'], ['reject', 'gone']].filter(([action, error]) => hearsLater({ kind }, /** @type {any} */ (action), error)).map((a) => [kind, ...a]));
  assert.deepEqual(waits, [['export', 'reject']]);
});
