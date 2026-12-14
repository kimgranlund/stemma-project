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

test('the form\'s YAML quotes what YAML would read otherwise: a reserved word, ": ", a comma in a label', () => {
  const k = { id: 'x', label: 'No', description: 'Steps: what you did', labels: ['area:a,b', 'null', 'plain'], fields: [{ id: 'f', label: 'On', description: 'Simple text', required: true }] };
  const y = issueForm(k, '# head');
  assert.match(y, /^name: "No"$/m);
  assert.match(y, /^description: "Steps: what you did"$/m);
  assert.match(y, /^labels: \["area:a,b", "null", plain\]$/m);
  assert.match(y, /^      label: "On"$/m);
  assert.match(y, /^      description: Simple text$/m, 'a safe string stays plain');
});

test('a code field with ``` inside gets a longer fence', () => {
  assert.equal(ticketBody('bug', { 'what-happened': 'x', steps: 'a ``` b' }), '### What happened\n\nx\n\n### Steps\n\n````shell\na ``` b\n````');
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

test('a long bug draft still fits the link: errors and what was expected go first, the details last', () => {
  const steps = Array.from({ length: 300 }, (_, i) => `edit nudgeNodes ids=n${i} dx=1`).join('\n');
  const d = checkTicket({ kind: 'bug', title: 'Undo moves Light', fields: { 'what-happened': 'Undo moved Light.', steps } });
  const errors = Array.from({ length: 30 }, (_, i) => ({ id: `d${i}`, first: 0, last: 0, count: 1, source: 'tool', level: 'error', message: `failed ${i} ${'x'.repeat(100)}` }));
  const r = buildReport({ title: d.title, type: d.kind, details: ticketBody(d.kind, d.fields), labels: d.labels, entries: errors, expected: 'y'.repeat(3000) });
  const full = issueText(r);
  assert.ok(full.length > 8000, 'the case is long enough to need cutting');
  const body = new URL(issueUrl(r)).searchParams.get('body');
  assert.ok(issueUrl(r).length <= 8000);
  assert.ok(!body.includes('failed 0') && !body.includes('yyyy'), 'the errors and what was expected are gone'); assert.match(body, /…and 30 earlier/);
  assert.ok(body.startsWith('### What happened\n\nUndo moved Light.\n\n### Steps\n\n```shell\nedit nudgeNodes ids=n0'), 'the draft stays, cut');
  assert.equal((body.match(/^```/gm) ?? []).length % 2, 0, 'a cut inside the fence closes it');
});

test('a bug draft is the issue body as it stands: one "What happened", no wrapper headings', () => {
  const d = checkTicket({ kind: 'bug', title: 'Undo moves Light', fields: { 'what-happened': 'Undo moved Light.', expected: 'Only Bold.' } });
  const text = issueText(buildReport({ title: d.title, details: ticketBody(d.kind, d.fields), script: 'edit nudgeNodes ids=n2 dx=1' }));
  assert.equal(text.match(/### What happened/g).length, 1);
  assert.ok(!text.includes('### Details') && !text.includes('### Steps (the chat'), text);
  // Negative control: a plain report with free text in Details keeps its headings.
  assert.match(issueText(buildReport({ title: 'It broke', details: 'more words' })), /### What happened\nIt broke\n\n### Details\nmore words/);
});

test('a draft\'s details and labels are redacted like the rest: no key, no disk path, and points only with outlines', () => {
  const d = checkTicket({ kind: 'bug', title: 'x', fields: { 'what-happened': 'sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123 at /Users/kim/font.ufo', steps: 'edit [{"op":"addPath","args":{"points":[[0,0],[10,10],[20,20]]}}]' } });
  const details = ticketBody(d.kind, d.fields);
  const r = buildReport({ title: d.title, details, labels: ['sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123'] });
  const json = JSON.stringify(r);
  assert.ok(!json.includes('abcdefghijklmnop'), 'no key');
  assert.ok(!json.includes('/Users/kim'), 'no disk path');
  assert.ok(!json.includes('[10,10]'), 'no points with outlines off');
  assert.ok(!issueUrl(r).includes('abcdefghijklmnop'), 'no key in the link');
  // Negative control: with outlines on, the points stay in the JSON.
  assert.ok(JSON.stringify(buildReport({ title: d.title, details, outlines: true })).includes('[10,10]'));
});

test('a cut inside a longer fence closes with that fence, and a draft\'s Expected is not repeated', () => {
  const steps = [...Array.from({ length: 300 }, (_, i) => `edit nudgeNodes ids=n${i} dx=1`), 'a ``` b'].join('\n');
  const d = checkTicket({ kind: 'bug', title: 't', fields: { 'what-happened': 'x', steps, expected: 'Only Bold.' } });
  const r = buildReport({ title: d.title, details: ticketBody(d.kind, d.fields), expected: 'typed in the box' });
  const body = new URL(issueUrl(r)).searchParams.get('body');
  assert.match(body, /…\n````\n\n/, 'the four-backtick fence is closed before the JSON block');
  const text = issueText(r);
  assert.equal(text.match(/^### Expected$/gm).length, 1);
  assert.match(text, /### Also expected\ntyped in the box/);
});
