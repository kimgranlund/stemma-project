// Questions with choices and canvas threads (tools.ask / tools.answer), against a real
// session: no DOM. The cards themselves are checked in the browser smoke.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSampleFont } from '../src/data/sampleFont.js';
import { createSession } from '../src/agent/session.js';
import { runCommand } from '../src/agent/cli.js';

const fresh = () => createSession({ font: createSampleFont(), glyph: 'n' });
const trap = (depth) => `apply inkTrap 'n / all >> corner[concave][turnAngle>=80]' --depth ${depth} --propose`;

test('ask stores an open question, tells the agent to end its turn, and shows in context', () => {
  const s = fresh();
  const r = s.tools.ask({ question: 'Which serif?', choices: ['Bracketed', 'Slab'], fields: { Height: 40 } });
  assert.equal(r.question, '$q1');
  assert.deepEqual(r.choices, ['1. Bracketed', '2. Slab']);
  assert.match(r.next, /End your turn/);
  const q = s.state.questions.get('$q1');
  assert.equal(q.status, 'open');
  assert.deepEqual(q.fields, { Height: '40' });
  assert.ok(JSON.stringify(s.tools.context()).includes('$q1'));
});

test('ask refuses bad input: no question, too few choices, a point that is not there, a variant that is not a proposal', () => {
  const s = fresh();
  assert.throws(() => s.tools.ask({ choices: ['a', 'b'] }), /question/);
  assert.throws(() => s.tools.ask({ question: 'x', choices: ['only'] }), /2 to 6/);
  assert.throws(() => s.tools.ask({ question: 'x', choices: ['a', 'b'], at: ['n/Light/n999'] }), /not a point/);
  assert.throws(() => s.tools.ask({ question: 'x', variants: ['$p1', '$p2'] }), /not an open proposal/);
});

test('answer by number or label, with changed fields and a comment, as one line for the chat', () => {
  const s = fresh();
  s.tools.ask({ question: 'Which serif?', choices: ['Bracketed', 'Slab'], fields: { Height: 40 } });
  assert.throws(() => s.tools.answer('$q1', { choice: 3 }), /choose 1 to 2/);
  assert.throws(() => s.tools.answer('$q1', { choice: 1, fields: { Width: 2 } }), /no field Width/);
  const r = s.tools.answer('$q1', { choice: 'slab', fields: { Height: 36 }, comment: 'Keep it low.' });
  assert.equal(r.choice, 2);
  assert.equal(r.text, 'Answer to $q1 (Which serif?): 2. Slab; Height 36 (changed by me). Keep it low.');
  assert.throws(() => s.tools.answer('$q1', { choice: 1 }), /already answered/);
});

test('a question with variants accepts the chosen proposal and rejects the rest', async () => {
  const s = fresh();
  await runCommand(s, trap('0.4stem'));
  await runCommand(s, trap('0.8stem'));
  const r = await runCommand(s, 'ask {"question":"Which depth?","variants":["$p1","$p2"],"at":["n/Light/n19"]}');
  assert.match(r.choices[1], /^2\. B · Ink traps at 0\.8 stem/);
  assert.equal(r.thread, 'shown on the canvas with 2 variants');
  const a = await runCommand(s, 'answer $q1 B -- deeper');
  assert.equal(a.accepted, '$p2');
  assert.equal(s.state.proposals.size, 0);
  const traps = s.font.glyphs.n.layers[s.state.master].treatments.filter((t) => t.type === 'inkTrap');
  assert.equal(traps.length, 1);
  assert.equal(traps[0].params.depth, '0.8stem');
});

test('the canvas marks: one per point of an open question, in the shown glyph and master only', () => {
  const s = fresh();
  s.tools.ask({ question: 'Which corner?', choices: ['This one', 'That one'], at: ['n/Light/n19', 'n/Light/n2'] });
  const marks = s.questionMarks();
  assert.deepEqual(marks.map((m) => m.n), [1, 2]);
  assert.ok(marks.every((m) => typeof m.x === 'number' && typeof m.y === 'number'));
  s.canvas.setMaster(s.font.masters[1].id);
  assert.deepEqual(s.questionMarks(), []);
  s.canvas.setMaster(s.font.masters[0].id);
  s.tools.answer('$q1', { choice: 1 });
  assert.deepEqual(s.questionMarks(), []);
});

test('a message tagged /$q1 carries the question as context', () => {
  const s = fresh();
  s.tools.ask({ question: 'Which serif?', choices: ['Bracketed', 'Slab'] });
  const c = s.questionContext('$q1');
  assert.equal(c.label, '$q1 · Which serif?');
  assert.match(c.note, /about \$q1, "Which serif\?" \(open\)\. Choices: 1\. Bracketed; 2\. Slab/);
  assert.equal(s.questionContext('$q9'), null);
});

test('only the person answers: the model has ask but no answer, and exports and skills are never variants', async () => {
  const { createModelTools } = await import('../src/tools/modelTools.js');
  const s = fresh();
  const names = createModelTools(s.registry).names();
  assert.ok(names.includes('ask'));
  assert.ok(!names.includes('answer'));
  await runCommand(s, trap('0.4stem'));
  s.state.exports.set('$p9', { id: '$p9', kind: 'skill', why: 'A skill' });
  assert.throws(() => s.tools.ask({ question: 'Which?', variants: ['$p1', '$p9'] }), /\$p9 is not an open proposal/);
});

test('words alone answer a question: no choice, the comment is the answer, and variants stay open', async () => {
  const s = fresh();
  s.tools.ask({ question: 'Which part of the n is the junk?', choices: ['The stem', 'The shoulder'] });
  const r = s.tools.answer('$q1', { comment: 'the two small boxes that were already removed' });
  assert.equal(r.choice, null);
  assert.equal(r.text, 'Answer to $q1 (Which part of the n is the junk?): none of the choices; in my own words: the two small boxes that were already removed');
  assert.equal(s.state.questions.get('$q1').status, 'answered');
  // Neither a choice nor words is no answer.
  s.tools.ask({ question: 'Which?', choices: ['a', 'b'] });
  assert.throws(() => s.tools.answer('$q2', {}), /own words/);
  assert.throws(() => s.tools.answer('$q2', { comment: '  ' }), /own words/);
  // The CLI spells it with the words after --.
  // With no id too, and a later " -- " stays in the words.
  const c = await runCommand(s, 'answer -- neither -- the bowl');
  assert.match(c.text, /none of the choices; in my own words: neither -- the bowl$/);
  await runCommand(s, trap('0.4stem'));
  await runCommand(s, trap('0.8stem'));
  await runCommand(s, 'ask {"question":"Which depth?","variants":["$p1","$p2"]}');
  const v = await runCommand(s, 'answer $q3 -- shallower than both');
  assert.match(v.text, /variants are still open/);
  assert.equal(s.state.proposals.size, 2);
});

test('ask reads an address back part by part when it names no point', () => {
  const s = fresh();
  // A full address with its path, of the glyph in view, is a point.
  assert.equal(s.tools.ask({ question: 'x', choices: ['a', 'b'], at: ['n/Light/p1/n19'] }).question, '$q1');
  // Kim's screenshot: the model wrote the glyph in view's point under another glyph's name.
  assert.throws(() => s.tools.ask({ question: 'x', choices: ['a', 'b'], at: ['o/Light/p1/n19'] }), (err) =>
    /o in Light has no point n19\. The glyph in view is n; the first part of an address is the glyph name\. An address is glyph\/master\/point \(the path is optional\), such as n\/Light\/n2, or the point id alone \(n2\)/.test(err.message));
  assert.throws(() => s.tools.ask({ question: 'x', choices: ['a', 'b'], at: ['Q/Light/n19'] }), /names glyph "Q", which the font does not have/);
  assert.throws(() => s.tools.ask({ question: 'x', choices: ['a', 'b'], at: ['n/Heavy/n19'] }), /names master "Heavy", which the font does not have/);
});
