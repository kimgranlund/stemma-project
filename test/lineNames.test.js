// A quoted name in a command line is that name, whatever it holds: the command's own options, a lone --, =, | or ;
// (#875; docs/design/agent-tool-api.md, 23 December 2026). Each line is run with such a name and with a plain one, and must do the same.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSampleFont } from '../src/data/sampleFont.js';
import { COMMAND_SPECS } from '../src/agent/commandSpecs.js';
import { hideQuoted, takeOption } from '../src/core/words.js';
import { splitTop, splitWhy } from '../src/agent/pipeline.js';
import { setup } from './support/files.js';

const SKELETON = `'{"case":"lower","width":0.7,"sides":["straight","straight"],"strokes":[{"points":[["W/2",0],["W/2","xh"]],"width":"stem"}]}'`;
/**
 * Each command's lines with a name in them (q: as a word, n: as it is, inside quotes or JSON; w: a word that ends in more)
 * and an option or a why after it, or why it has none. The plain name's word has no quotes. A line that is an array runs its
 * first lines before the one that is compared. One that starts with ! reads the name by a grammar of its own (a selector, an
 * expression, a proof text), so only that the whole name reached it is compared.
 * @type {Record<string, string | ((q: string, n: string, w: (end: string) => string) => (string | string[])[])>}
 */
const LINES = {
  status: 'takes nothing', masters: 'all or current', undo: 'no name', history: 'takes nothing', projects: 'takes nothing', storage: 'free or nothing',
  checkpoints: 'takes nothing', words: 'all or nothing', gap: 'a number', report: 'takes nothing', diagnostics: 'export', reference: 'one JSON object', lookupreference: 'one JSON object',
  // A selector keeps the quotes in it, so both names stand in quotes here.
  find: (q, n) => [`find glyphs(name="${n}")`, `find glyphs(name="${n}") / all >> node --as $a`, `!find "${n}" --as $a`, `!find n / all >> node --as "$${n}"`],
  select: (q) => [`select --ids ${q}`],
  inspect: (q, n, w) => [[`glyph ${q}`, `inspect ${w('/Light/p1')} --full`], [`glyph ${q}`, `inspect --full ${w('/Light/p1')}`]],
  measure: (q, n, w) => [`measure length ${w('/Light/p1')}`],
  uses: (q) => [`uses ${q} --master Bold`, `uses --master Bold ${q}`],
  metrics: (q) => [`metrics ${q} --master Bold`, `metrics --master Bold ${q}`],
  kerning: (q) => [`kerning ${q} --master Bold`],
  spacing: (q) => [`spacing ${q} --master Bold`, `spacing refresh ${q} --master Bold -- why`],
  interpolate: (q) => [`interpolate ${q} wght=500 --design`],
  landmarks: (q) => [`landmarks ${q} --reference Bold`],
  anatomy: (q) => [`anatomy ${q} --taper 6 --horizontal`, `anatomy --taper 6 ${q}`, `anatomy ${q} --tag -- why`],
  edit: (q, n) => [
    `edit setWidth width=700 --glyph ${q} --master Bold -- why`, `edit setWidth --glyph ${q} width=700 --this-master -- why`, `edit setWidth width=700 --glyph ${q} --plan -- why`,
    `propose setWidth width=700 --glyph ${q} --all-masters -- why`, `edit addAnchor name=${q} x=1 y=2 --glyph o -- why`,
    `edit [{"op":"setWidth","glyph":${JSON.stringify(n)},"args":{"width":700}}] --master Bold -- why`, `edit setWidth width=700 --glyph ${q} --why "a -- b"`,
  ],
  glyph: (q) => [`glyph ${q}`],
  master: (q) => [`master ${q}`],
  gesture: (q, n) => [`gesture [{"op":"addAnchor","args":{"name":${JSON.stringify(n)},"x":1,"y":2}}] --all-masters -- why`],
  accept: (q, n) => [[`propose [{"op":"setWidth","glyph":"n","args":{"width":700}},{"op":"setWidth","glyph":${JSON.stringify(n)},"args":{"width":700}}] -- why`, `accept $p1 --except ${q}`], [`propose setWidth width=700 --glyph ${q} -- why`, `accept $p1 --glyphs ${q}`]],
  reject: (q) => [`reject ${q}`],
  check: (q) => [`check ${q} --strict`],
  render: 'a proposal, which has a test of its own',
  help: (q) => [`help ${q}`],
  command: (q) => [`command metrics ${q} --master Bold`, `command edit setWidth width=700 --glyph ${q} -- why`],
  explain: (q) => [`explain setWidth width=700 --on ${q} --master Bold`],
  define: (q) => [`define ${q}`],
  apply: (q) => [`!apply inkTrap ${q} --depth 20 -- why`, `apply inkTrap --ids ${q} --depth 20 -- why`],
  cuts: (q) => [`cuts ${q} --master Bold`],
  tune: (q) => [`tune t1 --glyph ${q} --depth 20 -- why`],
  recipes: (q) => [`recipes ${q} --build -- why`],
  draw: (q) => [`draw ${q} --skeleton ${SKELETON} --replace -- why`],
  system: (q) => [[`draw ${q} --skeleton ${SKELETON} --replace -- why`, `system redraw ${q} --plan -- why`], `!system name bar=${q} --case upper -- why`],
  project: (q) => [`project checkpoint ${q}`],
  save: (q) => [`save --as ${q}`],
  new: (q) => [`new ${q} --master Regular`],
  open: (q) => [[`save --as ${q}`, `open ${q} --discard`]],
  delete: (q) => [[`save --as ${q}`, 'save --as Spare', `delete ${q} --permanently`]],
  checkpoint: (q) => [`checkpoint ${q} -- why`],
  restore: (q) => [[`checkpoint ${q} -- why`, `restore ${q}`]],
  export: (q) => [`export otf --only ${q} --propose`],
  skill: (q) => [`skill ${q}`],
  skills: 'words to look for, no name',
  writeskill: (q) => [`writeSkill draft ${q}`],
  ask: (q, n) => [`ask {"question":"Which?","choices":["a",${JSON.stringify(n)}]}`],
  // A word with = in it is a field of the answer, in quotes too.
  answer: (q, n) => [[`ask {"question":"Which?","choices":["a",${JSON.stringify(n)}]}`, `answer $q1 ${q} -- why`].map((l) => l.replace(' z=1', ''))],
  sample: (q) => [`sample save ${q} EVE --size 40`, `sample save S ${q} --size 40`],
  derive: (q) => [`derive set ${q} --angle 9`],
  ticket: (q, n) => [`ticket {"kind":"feature","title":${JSON.stringify(n)},"fields":{"problem":"p","proposal":"q"}}`],
  view: (q) => [`view --glyph ${q} --master Bold`],
  scene: (q) => [`scene proof ${q}`, `!scene line ${q} --at 99`],
};
const PLAIN = 'plainname';

/** What a line does in a font with a glyph of this name: did, its answer or error and what it changed, and the font. @param {string} name @param {string | string[]} line @param {boolean} [known] false: the line names another glyph, which the font does not have */
async function outcome(name, line, known = true) {
  const font = /** @type {any} */ (createSampleFont());
  font.glyphs[name] = { ...structuredClone(font.glyphs.o), name, id: 'gnamed', unicodes: [] };
  const { session, run, downloads } = setup({ font }), before = session.font;
  const lines = [line].flat();
  for (const l of lines.slice(0, -1)) await run(l).catch((/** @type {any} */ err) => { if (known) throw err; });
  let said;
  try { said = { result: await run(/** @type {string} */ (lines.at(-1)).replace(/^!/, '')) }; } catch (err) { said = { error: /** @type {Error} */ (err).message }; }
  const { state } = session;
  // What a run makes anew, and a file's name, which spells a name its own way, are left out.
  const read = (/** @type {any} */ v) => JSON.stringify(v).replaceAll(name, '<name>').replaceAll(name.replace(' z=1', ''), '<name>').replace(/"(id|projectId|saved|dir|opening)":("[^"]*"|[\d.]+)/g, '"$1":0').replace(/"[^"]*\.glif"/g, '0');
  const did = read({
    ...said, changed: Object.values(session.font.glyphs).filter((g) => g !== before.glyphs[g.name]), undo: state.undoStack.map((/** @type {any} */ e) => [e.label, e.by]), open: [...state.proposals.values()].map((p) => [p.why, Object.keys(p.after)]), exports: [...state.exports.values()].map((p) => p.kind),
    view: [state.glyph, state.master, state.scene, state.proofText, [...state.selection]], sets: [...state.sets.keys()], samples: session.files.sample({ action: 'list' }).samples, questions: [...state.questions.values()],
    projects: (await session.files.list?.())?.map((/** @type {any} */ p) => p.name) ?? null, downloads: downloads.length,
  });
  return { did, font: read(session.font) };
}

test('a quoted name that holds the command\'s own options, a why and separators is read as a plain name is', async (t) => {
  const commands = Object.keys(COMMAND_SPECS).filter((c) => !COMMAND_SPECS[c].alias);
  assert.deepEqual(commands.filter((c) => !Object.hasOwn(LINES, c)), [], 'give the command its lines with a name in them, or say why it has none');
  let compared = 0;
  for (const cmd of commands) {
    const lines = LINES[cmd];
    if (typeof lines === 'string') continue;
    for (const flag of [...Object.keys(COMMAND_SPECS[cmd].flags ?? {}), 'why']) {
      for (const name of [`o --${flag} x -- y z=1 | undo ; q's w`, `o -- y z=1 | undo ; q's w --${flag} $x`]) {
        const bare = (/** @type {string} */ n) => lines(n, n, (end) => n + end), odd = lines(`"${name}"`, name, (end) => `"${name}${end}"`), plain = bare(PLAIN), other = bare('elsewhere');
        for (const i of odd.keys()) {
          const got = await outcome(name, odd[i]), want = await outcome(PLAIN, plain[i]);
          for (const [line, r, as] of [[plain[i], want, PLAIN], [odd[i], got, name]]) assert.notEqual(r.did, (await outcome(as, other[i], false)).did, `${line}: what it did tells whether the name was read: ${r.did}`);
          if (!String(odd[i]).startsWith('!')) { assert.equal(got.did, want.did, String(odd[i])); assert.equal(got.font, want.font, String(odd[i])); }
          compared++;
        }
      }
    }
  }
  t.diagnostic(`${compared} lines compared`);
});

test('a proposal in quotes is drawn as the one without them', async () => {
  const { run } = setup();
  await run('propose setWidth width=900 -- why');
  const drawn = (await run('render $p1')).svg;
  assert.notEqual(drawn, (await run('render')).svg);
  assert.equal((await run('render "$p1"')).svg, drawn);
});

test('a line is split in the same places for every command: a quote or a bracket with no partner hides no why', async () => {
  const { run } = setup();
  for (const [line, name, why] of [["checkpoint 'til later -- Kim's idea", "'til later", "Kim's idea"], ['checkpoint Last --', 'Last', ''], ['checkpoint a(b -- why :)', 'a(b', 'why :)'], ['checkpoint A -- one -- two', 'A', 'one -- two'], ['checkpoint 5" -- why "so"', '5"', 'why "so"']]) {
    await run(line);
    assert.equal((await run('checkpoints')).find((/** @type {any} */ c) => c.name === name)?.why, why, line);
  }
  const of = (/** @type {string} */ line) => { const { body, why: said } = splitWhy(line); return [body, said]; };
  assert.deepEqual(of('edit addAnchor name=k:"a -- b" x=1 y=2 -- w'), ['edit addAnchor name=k:"a -- b" x=1 y=2', 'w']);
  assert.deepEqual(of('apply inkTrap n --shape k:"a -- b" -- w'), ['apply inkTrap n --shape k:"a -- b"', 'w']);
  assert.deepEqual(of('spacing refresh n --'), ['spacing refresh n', '']);
  assert.deepEqual(splitTop('metrics (a -- b) ; undo', ';'), ['metrics (a -- b) ; undo'], 'nothing after a why runs');
  assert.deepEqual(splitTop('metrics (a ; [b ; c] ; d) ; undo', ';'), ['metrics (a ; [b ; c] ; d)', 'undo'], 'a bracket keeps its separators');
  await assert.rejects(run('anatomy n --taper "6"'), /not "\\"6\\""/);
});

test('a line with its quoted values filled in keeps every other character in its place', () => {
  const same = (/** @type {string} */ line, /** @type {string} */ want) => assert.equal(hideQuoted(line), want);
  same('metrics "a -- b" --master Bold', 'metrics "xxxxxx" --master Bold');
  same("Kim's --as it's", "Kim's --as it's");
  same('note 5" wide -- a "b c"', 'note 5" wide -- a "xxx"');
  same('[{"a":"say \\"x -- y\\" ["}] --glyph "q r" -- w', '[{"x":"xxxxxxxxxxxxxxxx"}] --glyph "xxx" -- w');
  same("checkpoint 'til later -- Kim's idea", "checkpoint 'til later -- Kim's idea");
  same("spacing 'til later --master Bold -- Kim's idea", "spacing 'til later --master Bold -- Kim's idea");
  same('name=k:"a -- b" x=1', 'name=k:"xxxxxx" x=1');
  for (const end of [' ', ',', ')', ']', '}', ':', '', '/', '-', '.', '=', '"']) same(`a "b c"${end}`, `a "xxx"${end}`);
  for (const end of ['s', 'É', '9', '\u{1d5d4}']) same(`a "b c"${end}`, `a "b c"${end}`);
  same('--glyph n [{"a":"o\\" --plan \\"x"}] -- w', '--glyph n [{"x":"xxxxxxxxxxxxxx"}] -- w');
  same('ask {"a":"b" -- c "d e"', 'ask {"x":"x" -- c "xxx"');
  same('[draft] -- why', '[draft] -- why');
  same('[draft "a b" -- why', '[draft "xxx" -- why');
  assert.deepEqual(takeOption('[{"a":"say \\"hi"}] --glyph "q r"', 'glyph'), { value: 'q r', rest: '[{"a":"say \\"hi"}]' });
});

test('a body or a quote that does not close is looked for once, so a long line takes no longer than its length', () => {
  // 64 KB took seconds when each quote looked to the end of the line again.
  for (const line of [`["${'\\"'.repeat(32000)}`, `'a ${'[" '.repeat(20000)}`, `${'[" '.repeat(20000)}${' "'.repeat(10000)}`, ' "a"b'.repeat(13000)]) {
    const t = performance.now();
    assert.equal(hideQuoted(line).length, line.length);
    assert.ok(performance.now() - t < 500, line.slice(0, 12));
  }
});

test('a quote before a slash closes its value, so what is in it runs nothing', async () => {
  const { session, run } = setup();
  await run('checkpoint "v1 ; edit setWidth width=999 --glyph o -- x"/final');
  assert.deepEqual([(await run('checkpoints')).length, session.state.undoStack.length], [1, 0]);
  await assert.rejects(run('apply inkTrap "o --plan x"/all --depth 20 -- why'));
  assert.doesNotMatch(session.scriptText(), /^# plan/m);
});

test('a string in a JSON body keeps its escaped quotes and the flags between them', async () => {
  for (const flag of ['plan', 'nonsense']) {
    const { session, run } = setup(), name = `a " --${flag} " b`;
    await run(`edit [{"op":"addAnchor","args":{"name":${JSON.stringify(name)},"x":1,"y":2}}] -- why`);
    assert.ok(Object.values(session.layer.anchors ?? {}).some((/** @type {any} */ a) => a.name === name), name);
  }
});

test('edit and propose without an operation, and the two scopes together, are refused by the command that was typed', async () => {
  const { session, run } = setup();
  for (const cmd of ['edit', 'propose']) for (const rest of ['', ' -- x', ' --glyph o -- x', ' --this-master -- x', ...(cmd === 'edit' ? [' --plan', ' --plan -- x'] : [])]) {
    await assert.rejects(run(cmd + rest), new RegExp(`${cmd}: give an operation, as in ${cmd} setWidth width=640 -- Wider n`), cmd + rest);
  }
  for (const cmd of ['edit', 'propose', 'explain']) await assert.rejects(run(`${cmd} setWidth width=700 --this-master --every-master -- x`), new RegExp(`^Error: ${cmd}: give --this-master or --every-master, not both`));
  assert.equal(session.state.undoStack.length, 0);
});
