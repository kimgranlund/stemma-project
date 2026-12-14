// Tickets the agent drafts (tools.ticket) and the ticket kinds they follow (src/diag/ticketKinds.json):
// a draft is checked against its kind, kept in the session, offered to the page as a card, and becomes
// a report and a GitHub issue link with the kind's fields and labels. The font never changes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createSampleFont } from '../src/data/sampleFont.js';
import { createSession } from '../src/agent/session.js';
import { runCommand } from '../src/agent/cli.js';
import { TICKET_KINDS, ticketKind, checkTicket, ticketBody, issueForm } from '../src/diag/tickets.js';
import { buildReport, issueText, issueUrl } from '../src/diag/report.js';
import { reportSchema } from '../src/diag/reportSchema.js';
import { validate } from '../src/core/schema.js';

const fresh = () => createSession({ font: createSampleFont(), glyph: 'n' });
const REF = `sha256:${'d3'.repeat(32)}`;
const lineFill = {
  kind: 'feature', title: 'Line-fill treatment: fill glyphs with lines that follow the stroke',
  fields: { problem: 'Each glyph needs dozens of hand-drawn strands.', proposal: '- Attaches live, like inkTrap.\n- Modes: flow, concentric.', reference: REF },
  labels: ['enhancement', 'area:treatments'], images: [REF],
};

test('the kinds are bug, feature and question, each with a required field and labels', () => {
  assert.deepEqual(TICKET_KINDS.map((k) => k.id), ['bug', 'feature', 'question']);
  for (const k of TICKET_KINDS) {
    assert.ok(k.fields.some((f) => f.required), `${k.id} has a required field`);
    assert.ok(k.labels.length, `${k.id} has labels`);
    assert.equal(new Set(k.fields.map((f) => f.id)).size, k.fields.length, `${k.id} field ids are unique`);
  }
});

test('a draft is refused with what to fix: kind, title, a missing or unknown field, a label, a shortened image ref', () => {
  assert.throws(() => checkTicket({ ...lineFill, kind: 'chore' }), /kind is bug, feature, question/);
  assert.throws(() => checkTicket({ ...lineFill, title: ' ' }), /title/);
  assert.throws(() => checkTicket({ ...lineFill, fields: { problem: 'x' } }), /needs proposal .*Its fields: problem \(required\), proposal \(required\)/);
  assert.throws(() => checkTicket({ ...lineFill, fields: { ...lineFill.fields, summary: 'x' } }), /no field summary/);
  assert.throws(() => checkTicket({ ...lineFill, labels: ['feature', 'treatments'] }), /has no label feature, treatments\. A feature always gets enhancement; add only these: area:components/);
  assert.throws(() => checkTicket({ kind: 'bug', title: 'x', fields: { 'what-happened': 'x', report: '{}' } }), /the person's to fill/);
  assert.equal(checkTicket({ kind: 'bug', title: 'x', fields: { 'what-happened': 'x', report: '{}' } }, { by: 'person' }).fields.report, '{}');
  assert.throws(() => checkTicket({ ...lineFill, images: ['sha256:d315492c…8371'] }), /not shortened/);
  // Negative control: the same draft, well formed, passes.
  assert.equal(checkTicket(lineFill).kind, 'feature');
});

test('a draft always carries its kind\'s labels, and empty optional fields are left out', () => {
  const d = checkTicket({ kind: 'question', title: 'Why does Bold move?', fields: { question: 'Why?', context: '  ' } });
  assert.deepEqual(d.labels, ticketKind('question').labels);
  assert.deepEqual(checkTicket({ ...lineFill, labels: ['area:export'] }).labels, ['enhancement', 'area:export']);
  assert.deepEqual(Object.keys(d.fields), ['question']);
});

test('the body is the kind\'s fields in order, as "### Label" sections, a code field fenced', () => {
  const body = ticketBody('bug', { expected: 'n stays', 'what-happened': 'n moved', steps: 'edit nudgeNodes ids=n2 dx=4' });
  assert.equal(body, '### What happened\n\nn moved\n\n### Steps\n\n```shell\nedit nudgeNodes ids=n2 dx=4\n```\n\n### Expected\n\nn stays');
});

test('each kind\'s GitHub issue form is generated from it and committed fresh', () => {
  for (const k of TICKET_KINDS) {
    const text = readFileSync(new URL(`../.github/ISSUE_TEMPLATE/${k.id}.yml`, import.meta.url), 'utf8');
    assert.equal(text, issueForm(k, text.split('\n')[0]), `${k.id}.yml matches the kind`);
    for (const f of k.fields) assert.ok(text.includes(`    id: ${f.id}\n`), `${k.id}.yml has ${f.id}`);
  }
});

test('ticket keeps the draft, offers it to the page once, and leaves the font and the undo stack alone', () => {
  const s = fresh();
  const offered = [];
  s.canvas.handleUiRequests((req) => offered.push(req));
  const before = JSON.stringify(s.font);
  const r = s.tools.ticket(lineFill);
  assert.equal(r.draft, '$d1');
  assert.equal(r.kind, 'Feature request');
  assert.deepEqual(r.fields, ['problem', 'proposal', 'reference']);
  assert.match(r.next, /Nothing is sent until they do/);
  assert.equal(JSON.stringify(s.font), before);
  assert.equal(s.state.undoStack.length, 0);
  assert.equal(offered.length, 1);
  assert.equal(offered[0].draft.id, '$d1');
  assert.match(offered[0].draft.body, /^### Problem\n\nEach glyph/);
  assert.deepEqual(offered[0].draft.labels, ['enhancement', 'area:treatments']);
});

test('with no page, the draft is kept and the agent is told; a missing chat image is named', () => {
  const s = fresh();
  s.useImages({ get: () => null });
  const r = s.tools.ticket(lineFill);
  assert.match(r.next, /No page is attached/);
  assert.match(r.note, /has no image sha256:d3/);
  assert.ok(s.state.tickets.has('$d1'));
});

test('the CLI spells it ticket {json}, and the script line replays to the same draft', async () => {
  const s = fresh();
  const line = `ticket ${JSON.stringify(lineFill)}`;
  const r = await runCommand(s, line);
  assert.equal(r.draft, '$d1');
  const replay = fresh();
  for (const l of s.state.script.map((e) => e.line)) await runCommand(replay, l);
  assert.deepEqual(replay.state.tickets.get('$d1').fields, s.state.tickets.get('$d1').fields);
  await assert.rejects(() => runCommand(fresh(), 'ticket feature please'), /give the draft as JSON/);
});

test('a drafted feature request becomes a report that passes the schema, an issue of its fields, and a link with its labels', () => {
  const d = checkTicket(lineFill);
  const r = buildReport({ title: d.title, type: d.kind, details: ticketBody(d.kind, d.fields), labels: d.labels, include: { chat: false, ops: false, errors: false } });
  assert.deepEqual(validate(reportSchema, r, 'report'), []);
  const text = issueText(r);
  assert.ok(text.startsWith('### Problem\n\nEach glyph'), 'the issue opens with the fields');
  assert.ok(!text.includes('### What happened'), 'a feature request has no "what happened"');
  const q = new URL(issueUrl(r)).searchParams;
  assert.equal(q.get('labels'), 'enhancement,area:treatments');
  assert.equal(q.get('title'), d.title);
  // A plain problem report keeps its shape: no type, and the bug kind's labels.
  const plain = buildReport({ title: 'It broke' });
  assert.equal(plain.type, undefined);
  assert.equal(new URL(issueUrl(plain)).searchParams.get('labels'), 'bug');
});

test('a very long draft still fits the link: the details are cut last', () => {
  const d = checkTicket({ ...lineFill, fields: { ...lineFill.fields, proposal: 'x'.repeat(9000) } });
  const r = buildReport({ title: d.title, type: d.kind, details: ticketBody(d.kind, d.fields), labels: d.labels });
  const url = issueUrl(r);
  assert.ok(url.length <= 8000, `${url.length} characters`);
  assert.match(new URL(url).searchParams.get('body'), /### Problem/);
});
