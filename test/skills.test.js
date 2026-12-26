import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createSampleFont } from '../src/data/sampleFont.js';
import { createSession } from '../src/agent/session.js';
import { createChat, readSlash } from '../src/agent/chat.js';
import { runCommand } from '../src/agent/cli.js';
import { parseSkillText, readSkill, createSkillSet, skillText, SkillError, LIMITS, BUILTIN_SKILLS } from '../src/skills/index.js';
import { createMemoryFS } from '../src/store/fs.js';
import { saveProject, loadProject } from '../src/store/project.js';
import { openedMessage, problemLine } from '../src/store/openingReport.js';
import { setup } from './support/files.js';
import { turnEvents } from './support/sse.js';

const repo = (p) => fileURLToPath(new URL(`../${p}`, import.meta.url));
const fresh = (opts = {}) => createSession({ font: createSampleFont(), glyph: 'n', ...opts });

const skill = (over = {}, body = 'Do the thing.') => {
  const meta = { name: 'tidy-n', description: 'Tidy the n.', tags: '[glyph]', tools: '[context, find]', ...over };
  const lines = Object.entries(meta).filter(([, v]) => v !== undefined).map(([k, v]) => `${k}: ${v}`);
  return `---\n${lines.join('\n')}\n---\n${body}\n`;
};
const check = (text, path = 'skills/tidy-n.md', opts = {}) => readSkill(text, path, opts);

// ---------------------------------------------------------------- the file

test('frontmatter: inline lists, block lists, quotes and comments', () => {
  const { meta, body } = parseSkillText([
    '---',
    'name: ink-traps   # a comment',
    'description: "Add traps: notches, at joins"',
    'tags: [inkTrap, "concaveCorner"]',
    'triggers:',
    '  - "ink trap"',
    "  - 'it''s filling in'",
    'tools: [context, find]',
    '---',
    '# Steps',
    '',
  ].join('\n'), 'ink-traps.md');
  assert.deepEqual(meta, { name: 'ink-traps', description: 'Add traps: notches, at joins', tags: ['inkTrap', 'concaveCorner'], triggers: ['ink trap', "it's filling in"], tools: ['context', 'find'] });
  assert.equal(body, '# Steps');
});

test('frontmatter errors name the line', () => {
  assert.throws(() => parseSkillText('no frontmatter'), SkillError);
  assert.throws(() => parseSkillText('---\nname: x\n'), /no closing ---/);
  assert.throws(() => parseSkillText('---\nname x\n---\n'), /x\.md|skill\.md:2: expected "key: value"/);
  assert.throws(() => parseSkillText('---\n- a\n---\n'), /:2: a "- item" line must follow/);
  assert.throws(() => parseSkillText('---\ntags: [a, b\n---\n'), /:2: a list must close/);
  assert.throws(() => parseSkillText('---\nname: a\nname: b\n---\n'), /:3: name is given twice/);
  assert.throws(() => parseSkillText('---\ndescription: |\n---\n'), /multi-line values are not supported/);
});

test('every rule of a skill file is checked', () => {
  assert.deepEqual(check(skill()).problems, []);
  const cases = [
    [skill({ name: undefined }), /name is required/],
    [skill({ name: 'Tidy_N' }, 'x'), /lower-case words joined by hyphens/],
    [skill(), /must match the file name/, 'skills/other.md'],
    [skill({ name: 'undo' }), /is a command/, 'skills/undo.md'],
    [skill({ name: 'anatomy' }), /is a command|is a tool name/, 'skills/anatomy.md'],
    [skill({ description: undefined }), /description is required/],
    [skill({ description: 'x'.repeat(LIMITS.description + 1) }), /the limit is 250/],
    [skill({ tags: '[]' }), /tags needs at least one/],
    [skill({ tags: '[ink trap]' }), /not a vocabulary concept id; did you mean treatment:ink-trap\?/],
    [skill({ tags: '[blorp]' }), /add the term to src\/vocab\/schemes/],
    [skill({ tools: '[]' }), /tools needs at least one tool/],
    [skill({ tools: '[context, hammer]' }), /"hammer" is not a tool/],
    [skill({ tools: '[context, skill]' }), /skill is always allowed/],
    [skill({ tools: '[context, command]' }), /a skill may not list command/],
    [skill({ ops: '[moveNodes]' }), /tools must include edit/],
    [skill({ tools: '[edit]', ops: '[teleport]' }), /"teleport" is not an operation/],
    [skill({ scope: 'n >> node' }), /scope .* is not a glyph filter/],
    [skill({ colour: 'red' }), /unknown key colour/],
    [skill({ tags: 'glyph' }), /tags must be a list/],
    [skill({}, ''), /the body is empty/],
    [skill({}, 'x'.repeat(LIMITS.body + 1)), /the limit is 10000/],
  ];
  for (const [text, re, path] of cases) {
    const r = check(text, path);
    assert.ok(r.problems.some((p) => re.test(p)), `${re} in ${JSON.stringify(r.problems)}`);
  }
});

test('a skill that only reads is marked read-only; one with edit tools edits', () => {
  assert.equal(check(skill()).record.effect, 'read-only');
  assert.equal(check(skill({ tools: '[context, apply]' })).record.effect, 'edits');
});

// ---------------------------------------------------------------- the registry

test('the built-in registry is up to date and every built-in passes the strict check', () => {
  execFileSync(process.execPath, [repo('scripts/build-skills.mjs'), '--check'], { stdio: 'pipe' });
  const files = readdirSync(repo('src/skills/builtin')).filter((f) => f.endsWith('.md'));
  assert.equal(BUILTIN_SKILLS.length, files.length);
  assert.ok(BUILTIN_SKILLS.length >= 4);
  for (const k of BUILTIN_SKILLS) {
    const r = readSkill(readFileSync(repo(`src/skills/builtin/${k.name}.md`), 'utf8'), `${k.name}.md`, { strict: true });
    assert.deepEqual(r.problems, [], k.name);
    // The skill tool's text is returned as is, never cut by the 16,000-character result limit.
    assert.ok(skillText({ ...k, source: 'built-in' }).length < 16000);
  }
});

test('a built-in that applies a treatment can read and change one that is there', () => {
  const applies = BUILTIN_SKILLS.filter((/** @type {any} */ s) => s.tools.includes('apply'));
  assert.ok(applies.length > 1);
  for (const s of applies) assert.deepEqual(['cuts', 'tune'].filter((t) => !s.tools.includes(t)), [], s.name);
});

test('a project skill overrides a built-in by name; an invalid one is reported, not loaded', () => {
  const s = fresh({
    skills: [
      { path: 'skills/ink-traps.md', text: skill({ name: 'ink-traps', description: 'Our house ink traps.', tags: '[inkTrap]', tools: '[context, apply]' }) },
      { path: 'skills/broken.md', text: '---\nname: broken\n---\n' },
    ],
  });
  const k = s.skills.get('ink-traps');
  assert.equal(k.source, 'project');
  assert.equal(k.overrides, 'built-in');
  assert.equal(k.description, 'Our house ink traps.');
  assert.equal(s.skills.get('broken'), null);
  assert.ok(s.skills.problems.some((p) => /broken\.md: description is required/.test(p)));
  assert.ok(s.tools.skill().problems.length);
});

test('a project skill may tag with labels; unknown tags are dropped and queued, never guessed', () => {
  const s = fresh({ skills: [{ path: 'skills/tidy-n.md', text: skill({ tags: '[ink trap, swashiness]' }) }] });
  const k = s.skills.get('tidy-n');
  assert.deepEqual(k.tags, ['inkTrap']);
  assert.ok(s.skills.warnings.some((w) => /"swashiness" is not in Stemma's vocabulary/.test(w)));
  const q = s.words.get('swashiness');
  assert.ok(q, 'queued');
  assert.deepEqual(q.sources, ['skill tidy-n']);
});

test('match finds skills from vocabulary terms and trigger phrases', () => {
  const set = createSkillSet({ builtins: BUILTIN_SKILLS });
  assert.equal(set.match('add some ink-bleed wells to the n')[0].name, 'ink-traps');
  assert.equal(set.match('please space the o')[0].name, 'spacing-from-sides');
  assert.deepEqual(set.match('bake bread'), []);
});

test('the catalog lists names and descriptions, and drops triggers then skills to fit its cap', () => {
  const set = createSkillSet({ builtins: BUILTIN_SKILLS });
  const full = set.catalog();
  assert.match(full.text, /^<skills>\n/);
  assert.match(full.text, /- ink-traps: Add ink traps .*use when: ink trap/);
  assert.ok(!full.text.includes('## Steps'), 'bodies stay out of the catalog');
  const small = set.catalog({ maxChars: full.text.length - 1 });
  assert.ok(!small.text.includes('use when'));
  const tiny = set.catalog({ maxChars: 400 });
  assert.ok(tiny.left.length > 0);
  assert.match(tiny.text, /more not listed/);
});

// ---------------------------------------------------------------- CLI

test('the CLI lists, matches and prints skills; a skill name is not a command', async () => {
  const s = fresh();
  assert.equal((await runCommand(s, 'skills')).count, BUILTIN_SKILLS.length);
  assert.deepEqual((await runCommand(s, 'skills ink trap')).skills.map((k) => k.name), ['ink-traps']);
  const text = await runCommand(s, 'skill ink-traps');
  assert.match(text, /^<skill name="ink-traps" source="built-in">/);
  assert.match(text, /Tools while this skill is active: context, find, inspect, cuts, apply, tune, check/);
  await assert.rejects(runCommand(s, 'skill inktrap'), /Did you mean ink-traps\?/);
  await assert.rejects(runCommand(s, 'ink-traps'), /is a skill, not a command/);
});

test('readSlash: a skill is loaded, a command or an unknown name is refused', () => {
  const set = fresh().skills;
  assert.equal(readSlash('add traps', set), null);
  const r = readSlash('/ink-traps on the n please', set);
  assert.equal(r.skill.name, 'ink-traps');
  assert.equal(r.rest, 'on the n please');
  assert.equal(readSlash('/ink-traps', set).rest, '');
  assert.throws(() => readSlash('/undo', set), /is a command/);
  assert.throws(() => readSlash('/teleport x', set), /neither a command nor a skill/);
});

// ---------------------------------------------------------------- in the chat

function scripted(turns) {
  const requests = [];
  const transport = async function* (messages) {
    requests.push(structuredClone(messages));
    const t = turns.shift();
    if (!t) throw new Error('no more scripted turns');
    for (const ev of t) yield ev;
  };
  return { transport, requests };
}
const call = (id, name, input) => turnEvents([{ type: 'tool_use', id, name, input }], { stopReason: 'tool_use' });
const answer = (text = 'Done.') => turnEvents([{ type: 'text', text }]);
const TRAPS = '@current / all >> corner[concave][sharp]';
const traps = (s, m = 'm-light') => (s.font.glyphs.n.layers[m].treatments ?? []).filter((t) => t.type === 'inkTrap').length;

function chatWith(turns, session = fresh()) {
  const { transport, requests } = scripted(turns);
  const events = [];
  const chat = createChat({ session, transport, onEvent: (e) => events.push(e) });
  return { chat, session, requests, events };
}

test('the catalog opens the conversation once, and again only when the skill set changes', async () => {
  const { chat, session, requests } = chatWith([answer(), answer(), answer()]);
  await chat.send('hello');
  await chat.send('again');
  assert.match(requests[0][0].content[0].text, /^<skills set="[0-9a-f]{8}">/);
  assert.equal(requests[0][0].content.at(-1).text, 'hello');
  assert.equal(requests[1].at(-1).content, 'again', 'no second catalog');
  // A project with its own skill changes the set: the next request carries a fresh catalog. Earlier messages stay as they were.
  session.loadFont(session.font, { skills: [{ path: 'skills/tidy-n.md', text: skill() }] });
  await chat.send('third');
  assert.deepEqual(requests[2][0], requests[0][0]);
  assert.match(requests[2].at(-1).content[0].text, /- tidy-n: Tidy the n\./);
});

test('/name sends the skill text with the request and makes it active; the transcript records it', async () => {
  const { chat, session, requests, events } = chatWith([call('t1', 'apply', { treatment: 'inkTrap', target: TRAPS }), answer()]);
  assert.equal(await chat.send('/ink-traps on the n'), true);
  const first = requests[0].at(-1).content;
  assert.match(first.at(-2).text, /^<skill name="ink-traps" source="built-in">/);
  assert.equal(first.at(-1).text, 'on the n');
  assert.ok(events.some((e) => e.type === 'step' && e.skill === 'ink-traps'));
  assert.equal(traps(session), 1);
  assert.equal(chat.script(), `# request: on the n\nglyph n\nmaster Light\nskill ink-traps\napply inkTrap ${TRAPS}\n# end of request`);
  // Only the designer's words go to the unknown-word queue, not the skill's.
  assert.equal(session.words.open().length, 0);
});

test('an active skill refuses tools it does not list; the font and undo stay as they were', async () => {
  const del = { steps: [{ op: 'deleteNodes', args: { ids: ['n7'] } }], why: 'Remove a point' };
  const { chat, session, requests, events } = chatWith([
    call('t1', 'skill', { name: 'ink-traps' }),
    call('t2', 'edit', del),
    call('t3', 'apply', { treatment: 'inkTrap', target: TRAPS }),
    answer(),
  ]);
  const before = JSON.stringify(session.font.glyphs.n);
  assert.equal(await chat.send('add ink traps to the n'), true);
  const refused = requests[2].at(-1).content[0];
  assert.equal(refused.is_error, true);
  assert.equal(refused.refused, undefined, 'the refused flag stays in the page');
  assert.match(refused.content, /edit is not allowed while the skill ink-traps is active\. Allowed: context, find, inspect, cuts, apply, tune, check, skill, describe/);
  assert.ok(events.some((e) => e.type === 'tool' && e.refused));
  // The refused edit changed nothing and has no CLI line, so a replayed script never runs it.
  assert.equal(chat.script(), `# request: add ink traps to the n\nglyph n\nmaster Light\nskill ink-traps\napply inkTrap ${TRAPS}\n# end of request`);
  assert.equal(traps(session), 1);
  assert.equal(session.state.undoStack.length, 1);
  assert.notEqual(JSON.stringify(session.font.glyphs.n), before);
  // Limits end with the request.
  assert.deepEqual(chat.activeSkills, []);
});

test('a skill with ops limits the operations edit may use', async () => {
  const { chat, session, requests } = chatWith([
    call('t1', 'skill', { name: 'spacing-from-sides' }),
    call('t2', 'edit', { steps: [{ op: 'moveNodes', args: { ids: ['n7'], dx: 5, dy: 0 } }], why: 'Nudge' }),
    call('t3', 'edit', { steps: [{ op: 'setSidebearings', args: { left: 70 } }], why: 'Space the n' }),
    answer(),
  ]);
  assert.equal(await chat.send('space the n'), true);
  assert.match(requests[2].at(-1).content[0].content, /edit: moveNodes is not allowed .* edit may use only: setSidebearings, setWidth/);
  assert.equal(session.tools.context().metrics.Light.left, 70);
});

test('a skill that lists an op by its old name allows the op under its new name', async () => {
  const session = fresh();
  session.loadFont(session.font, { skills: [{ path: 'skills/tidy-n.md', text: skill({ tools: '[context, edit]', ops: '[retract]' }) }] });
  const { chat, requests } = chatWith([
    call('t1', 'skill', { name: 'tidy-n' }),
    call('t2', 'edit', { steps: [{ op: 'deleteHandles', args: { ids: ['h5'] } }], why: 'Retract' }),
    answer(),
  ], session);
  assert.equal(await chat.send('tidy the n'), true);
  assert.doesNotMatch(JSON.stringify(requests[2].at(-1).content), /is not allowed/);
});

test('refusals have their own limit and message, and are not counted as malformed calls', async () => {
  const del = (id) => call(id, 'edit', { steps: [{ op: 'deleteNodes', args: { ids: ['n7'] } }], why: 'x' });
  const { chat, events } = chatWith([call('t0', 'skill', { name: 'outline-review' }), del('a'), del('b'), del('c'), del('d'), answer()]);
  assert.equal(await chat.send('review the n'), false);
  assert.match(events.at(-1).message, /asked 4 times in a row for tools the skill outline-review does not allow\. No edits were applied/);
  // Like the call budget's stop, the turn is kept, closed with the note.
  assert.equal(chat.messages.at(-1).role, 'assistant');
  assert.match(chat.messages.at(-1).content[0].text, /does not allow/);
});

test('refused rounds count against the call budget, and the budget note still arrives', async () => {
  const del = (id) => call(id, 'edit', { steps: [{ op: 'deleteNodes', args: { ids: ['n7'] } }], why: 'x' });
  const { transport, requests } = scripted([call('t0', 'skill', { name: 'outline-review' }), del('a'), del('b'), answer()]);
  const chat = createChat({ session: fresh(), transport, limits: { maxRounds: 4, warnRounds: 2 } });
  assert.equal(await chat.send('review the n'), true);
  assert.match(requests[3].at(-1).content.at(-1).text, /\[Stemma budget\] This is the last model call/);
  assert.equal(requests[3].at(-1).content[0].is_error, true);
});

// ---------------------------------------------------------------- the .stemma folder

test('project skills load from skills/ and a save leaves them alone', async () => {
  const fs = createMemoryFS();
  const r = await saveProject(fs, createSampleFont());
  const path = `${r.root}/skills/tidy-n.md`;
  await fs.write(path, new TextEncoder().encode(skill()));
  await fs.write(`${r.root}/skills/notes.txt`, new TextEncoder().encode('not a skill'));
  const loaded = await loadProject(fs);
  assert.deepEqual(loaded.skills.map((k) => k.path), ['skills/tidy-n.md']);
  const s = fresh();
  s.loadFont(loaded.font, { skills: loaded.skills });
  assert.equal(s.skills.get('tidy-n').source, 'project');
  const again = await saveProject(fs, s.font);
  assert.ok(!again.written.some((p) => p.includes('/skills/')));
  assert.deepEqual(again.removed, []);
  assert.ok(fs.files.has(path));
});

test('opening a project reports its skills and their problems', async () => {
  const a = setup();
  const saved = await a.files.save();
  await a.rootFS.write(`projects/${saved.projectId}/${saved.saved}/skills/tidy-n.md`, new TextEncoder().encode(skill()));
  await a.rootFS.write(`projects/${saved.projectId}/${saved.saved}/skills/bad.md`, new TextEncoder().encode('oops'));
  const o = await a.files.open({ project: saved.projectId });
  assert.ok(o.notes.includes('1 project skill: tidy-n'), JSON.stringify(o.notes));
  assert.ok(o.problems.some((p) => /bad\.md: a skill starts with a --- line/.test(p.problem)));
});

test('a problem of the whole skill set names no file, so the opening report says it once (#731)', async () => {
  const a = setup();
  const saved = await a.files.save();
  const at = `projects/${saved.projectId}/${saved.saved}/skills`;
  for (let i = 0; i <= LIMITS.skills; i++) await a.rootFS.write(`${at}/tidy-${i}.md`, new TextEncoder().encode(skill({ name: `tidy-${i}` })));
  // A file name may hold a colon, and it is still the file the message is about.
  await a.rootFS.write(`${at}/a:b.md`, new TextEncoder().encode('oops'));
  const o = await a.files.open({ project: saved.projectId });
  const many = `There are ${LIMITS.skills + 1 + BUILTIN_SKILLS.length} skills; only the first ${LIMITS.skills} by name are offered.`;
  assert.deepEqual(o.problems.find((p) => p.problem === many), { problem: many });
  const bad = o.problems.find((p) => /a skill starts with/.test(p.problem));
  assert.equal(bad.file, 'skills/a:b.md');
  assert.equal(problemLine(bad), bad.problem, 'the file is said once');
  assert.equal(openedMessage(o).split('There are').length, 2, 'the app says it once too');
});

test('the app\'s message and the binary\'s lines are built by one function (#731)', () => {
  assert.equal(problemLine({ glyph: 'n', problem: 'node ids differ' }), 'n node ids differ');
  assert.equal(problemLine({ file: 'skills/x.md', problem: 'skills/x.md: no name' }), 'skills/x.md: no name');
  assert.equal(problemLine({ file: 'skills/x.md', problem: 'skills/x.md:2: a list must close' }), 'skills/x.md:2: a list must close');
  assert.equal(problemLine({ problem: '1 glyph had no Stemma glyph id' }), '1 glyph had no Stemma glyph id');
  assert.equal(openedMessage({ opened: 'Brisa', from: 'a zip', notes: [], problems: [] }), 'Opened Brisa from a zip');
  assert.equal(openedMessage({ opened: 'Brisa', from: 'a zip', notes: ['read-only'], problems: [{ file: 'skills/x.md', problem: 'skills/x.md: no name' }, { glyph: 'n', problem: 'node ids differ' }] }),
    'Opened Brisa from a zip · read-only · skills/x.md: no name · n node ids differ');
});

test('COMMANDS lists every command the CLI answers, so no skill can take a command name', async () => {
  const { COMMANDS } = await import('../src/tools/commands.js');
  // COMMANDS is generated from cli.js's command table; this holds the committed list to it.
  const { commandsModule } = await import('../scripts/build-registries.mjs');
  const { COMMAND_TABLE } = await import('../src/agent/cli.js');
  const text = commandsModule(Object.keys(COMMAND_TABLE), COMMANDS);
  const listed = [...text.matchAll(/'([^']+)'/g)].map((m) => m[1]);
  assert.deepEqual(listed, COMMANDS);
});

test('tags are stored ids; a code name is still read for one release, with a warning each time', () => {
  const s = fresh({ skills: [
    { path: 'skills/tidy-n.md', text: skill({ tags: '[treatment:ink-trap]' }) },
    { path: 'skills/tidy-o.md', text: skill({ name: 'tidy-o', tags: '[inkTrap]' }) },
  ] });
  assert.deepEqual(s.skills.get('tidy-n').tags, ['inkTrap']);
  assert.deepEqual(s.skills.get('tidy-o').tags, ['inkTrap']);
  const warned = s.skills.warnings.filter((w) => /code name; write treatment:ink-trap/.test(w));
  assert.equal(warned.length, 1);
  assert.match(warned[0], /tidy-o\.md/);
});

test("a built-in skill's draft writes stored ids, so it reads back with no warning", () => {
  const s = fresh();
  const draft = s.tools.writeSkill('draft', { name: 'ink-traps' });
  const text = String(draft.text ?? draft);
  assert.match(text, /tags: \[treatment:ink-trap, geometric-detail:concave-corner, anatomy:crotch\]/);
  const body = text.slice(text.indexOf('---'), text.lastIndexOf('</skill-draft>'));
  const front = body.slice(0, body.indexOf('---', 3) + 3);
  const r = readSkill(`${front}\nDo the thing.\n`, 'skills/ink-traps.md', { strict: false });
  assert.deepEqual(r.warnings ?? [], []);
});

test('a built-in skill lists every tool its steps name, so no step is refused while it is active', async () => {
  const { createModelTools } = await import('../src/tools/modelTools.js');
  const { registry } = await import('../src/kernel/index.js');
  const { ALWAYS_ALLOWED } = await import('../src/skills/skill.js');
  const tools = new Set(createModelTools(registry).names());
  // make-skill names edit and check as words in the skill it writes (ops, writeSkill's check action), and refuses edits on purpose.
  for (const file of readdirSync(repo('src/skills/builtin')).filter((f) => f !== 'make-skill.md')) {
    const s = parseSkillText(readFileSync(repo(`src/skills/builtin/${file}`), 'utf8'));
    const allowed = new Set([...s.meta.tools, ...ALWAYS_ALLOWED]);
    const named = [...s.body.matchAll(/`([a-zA-Z]+)\b[^`]*`/g)].map((m) => m[1]).filter((w) => tools.has(w));
    assert.deepEqual([...new Set(named.filter((w) => !allowed.has(w)))], [], `${file} names tools it does not list`);
  }
});

test('while a skill is active command is refused, whatever the skill lists, and the message sends nobody to another skill', async () => {
  const wide = call('t2', 'command', { line: 'edit setWidth width=700 -- Wider' });
  const { chat, session, requests } = chatWith([call('t1', 'skill', { name: 'ink-traps' }), wide, answer(), wide, answer()]);
  const before = session.font;
  assert.equal(await chat.send('add ink traps to the n'), true);
  const refused = requests[2].at(-1).content[0];
  assert.equal(refused.is_error, true);
  assert.match(refused.content, /^command is not allowed while the skill ink-traps is active\. Allowed: context, find,/);
  assert.doesNotMatch(refused.content, /another skill|, command/);
  assert.equal(session.font, before);
  // The skill's limits end with the request.
  assert.equal(await chat.send('and wider'), true);
  assert.equal(session.font.glyphs.n.layers['m-light'].width, 700, 'with no skill active it runs');
  // A skill that got past the check with command in its list is refused it too.
  const lists = createSession({ font: createSampleFont(), glyph: 'n' });
  const ink = lists.skills.get('ink-traps'), get = lists.skills.get.bind(lists.skills);
  lists.skills.get = (/** @type {string} */ n) => (n === 'ink-traps' ? { ...ink, tools: [...ink.tools, 'command'] } : get(n));
  const second = chatWith([call('t1', 'skill', { name: 'ink-traps' }), wide, answer()], lists);
  await second.chat.send('add ink traps to the n');
  assert.match(second.requests[2].at(-1).content[0].content, /^command is not allowed/);
});
