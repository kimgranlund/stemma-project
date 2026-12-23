// A quoted name in a command line is that name, whatever it holds: the command's own options, a lone --, =, | or ;
// (#875; docs/design/agent-tool-api.md, 23 December 2026). Each line is run with such a name and with a plain one, and must do the same.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSampleFont } from '../src/data/sampleFont.js';
import { COMMAND_SPECS } from '../src/agent/commandSpecs.js';
import { hideQuoted, takeOption } from '../src/core/words.js';
import { setup } from './support/files.js';

const SKELETON = `'{"case":"lower","width":0.7,"sides":["straight","straight"],"strokes":[{"points":[["W/2",0],["W/2","xh"]],"width":"stem"}]}'`;
/**
 * Each command's lines with a name in them (q: quoted, n: as it is) and an option or a why after it, or why it has none.
 * A line that is an array runs its first lines before the one that is compared. One that starts with ! has a rule of its own for
 * names (a set's name is one word), so only that the whole name reached it is compared.
 * @type {Record<string, string | ((q: string, n: string) => (string | string[])[])>}
 */
const LINES = {
  status: 'takes nothing', masters: 'all or current', undo: 'no name', history: 'takes nothing', projects: 'takes nothing', storage: 'free or nothing',
  checkpoints: 'takes nothing', words: 'all or nothing', gap: 'a number', report: 'takes nothing', diagnostics: 'export', reference: 'one JSON object', lookupreference: 'one JSON object',
  find: (q, n) => [`!find n / all >> node --as "$${n}"`, `!find 'n / all >> node' --as "$${n}"`],
  select: (q, n) => [`select --ids "${n}"`],
  inspect: (q, n) => [`inspect "${n}/Light/p1" --full`, `inspect --full "${n}/Light/p1"`],
  measure: (q, n) => [`measure length "${n}/Light/p1"`],
  uses: (q) => [`uses ${q} --master Bold`, `uses --master Bold ${q}`],
  metrics: (q) => [`metrics ${q} --master Bold`, `metrics n ${q} --master Bold`],
  kerning: (q) => [`kerning ${q} --master Bold`],
  spacing: (q) => [`spacing ${q} --master Bold`, `spacing refresh ${q} --master Bold -- why`],
  interpolate: (q) => [`interpolate ${q} wght=500 --design`],
  landmarks: (q) => [`landmarks ${q} --reference Bold`],
  anatomy: (q) => [`anatomy ${q} --taper 6 --horizontal`, `anatomy --taper=6 ${q}`, `anatomy ${q} --tag -- why`],
  edit: (q, n) => [
    `edit setWidth width=700 --glyph ${q} --master Bold -- why`, `edit setWidth --glyph ${q} width=700 --this-master -- why`, `edit setWidth width=700 --glyph ${q} --plan -- why`,
    `propose setWidth width=700 --glyph ${q} --all-masters -- why`, `edit addAnchor name=${q} x=1 y=2 --glyph o -- why`,
    `edit [{"op":"setWidth","glyph":${JSON.stringify(n)},"args":{"width":700}}] --master Bold -- why`, `edit setWidth width=700 --glyph ${q} --why "a -- b"`,
  ],
  glyph: (q) => [`glyph ${q}`],
  master: (q) => [`master ${q}`],
  gesture: (q, n) => [`gesture [{"op":"addAnchor","args":{"name":${JSON.stringify(n)},"x":1,"y":2}}] --all-masters -- why`],
  accept: (q) => [[`propose [{"op":"setWidth","glyph":"n","args":{"width":700}},{"op":"setWidth","glyph":"o","args":{"width":700}}] -- why`, `accept $p1 --except ${q}`], [`propose setWidth width=700 --glyph ${q} -- why`, `accept $p1 --glyphs ${q}`]],
  reject: (q) => [`reject ${q}`],
  check: (q) => [`check ${q} --strict`],
  render: (q) => [`render ${q}`],
  help: (q) => [`help ${q}`],
  explain: (q) => [`explain setWidth --on ${q} --master Bold --width 700`],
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
  skills: (q) => [`skills ${q}`],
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

/** What a line does in a font with a glyph of this name: its answer or error, and everything it could change. @param {string} name @param {string | string[]} line */
async function outcome(name, line) {
  const font = /** @type {any} */ (createSampleFont());
  font.glyphs[name] = { ...structuredClone(font.glyphs.o), name, id: 'gnamed', unicodes: [] };
  const { session, run, downloads } = setup({ font });
  const lines = [line].flat();
  for (const l of lines.slice(0, -1)) await run(l);
  let said;
  try { said = { result: await run(/** @type {string} */ (lines.at(-1)).replace(/^!/, '')) }; } catch (err) { said = { error: /** @type {Error} */ (err).message }; }
  const { state } = session;
  const text = JSON.stringify({
    ...said, font: session.font, undo: state.undoStack.map((/** @type {any} */ e) => [e.label, e.by]), open: [...state.proposals.values()].map((p) => [p.why, Object.keys(p.after)]), exports: [...state.exports.values()].map((p) => p.kind),
    view: [state.glyph, state.master, state.scene, state.proofText, [...state.selection]], sets: [...state.sets.keys()], samples: session.files.sample({ action: 'list' }).samples, questions: [...state.questions.values()],
    projects: (await session.files.list?.())?.map((/** @type {any} */ p) => p.name) ?? null, downloads: downloads.length,
  });
  // What a run makes anew, and a file's name, which spells a name its own way, are left out.
  return { text: text.replaceAll(name, '<name>').replaceAll(name.replace(' z=1', ''), '<name>').replace(/"(id|projectId|saved|dir|opening)":("[^"]*"|[\d.]+)/g, '"$1":0').replace(/"[^"]*\.glif"/g, '0') };
}

test('a quoted name that holds the command\'s own options, a why and separators is read as a plain name is', async (t) => {
  const commands = Object.keys(COMMAND_SPECS).filter((c) => !COMMAND_SPECS[c].alias);
  assert.deepEqual(commands.filter((c) => !Object.hasOwn(LINES, c)), [], 'give the command its lines with a name in them, or say why it has none');
  let compared = 0;
  for (const cmd of commands) {
    const lines = LINES[cmd];
    if (typeof lines === 'string') continue;
    for (const flag of [...Object.keys(COMMAND_SPECS[cmd].flags ?? {}), 'why']) {
      const name = `o --${flag} x -- y z=1 | undo ; q's w`;
      const [odd, plain] = [lines(`"${name}"`, name), lines(`"${PLAIN}"`, PLAIN)];
      for (const i of odd.keys()) {
        const got = await outcome(name, odd[i]), want = await outcome(PLAIN, plain[i]);
        assert.ok(want.text.includes('<name>'), `${plain[i]}: the name shows in what it did`);
        if (String(odd[i]).startsWith('!')) assert.ok(got.text.includes('<name>'), String(odd[i]));
        else assert.equal(got.text, want.text, String(odd[i]));
        compared++;
      }
    }
  }
  t.diagnostic(`${compared} lines compared`);
});

test('a line with its quoted values filled in keeps every other character in its place', () => {
  const same = (/** @type {string} */ line, /** @type {string} */ want) => assert.equal(hideQuoted(line), want);
  same('metrics "a -- b" --master Bold', 'metrics "xxxxxx" --master Bold');
  same("Kim's --as it's", "Kim's --as it's");
  same('note 5" wide -- a "b c"', 'note 5" wide -- a "xxx"');
  same('[{"a":"say \\"x -- y\\" ["}] --glyph "q r" -- w', '[{"x":"xxxxxxxxxxxxxxxx"}] --glyph "xxx" -- w');
  same('[draft] -- why', '[draft] -- why');
  same('[draft "a b" -- why', '[draft "xxx" -- why');
  assert.deepEqual(takeOption('[{"a":"say \\"hi"}] --glyph "q r"', 'glyph'), { value: 'q r', rest: '[{"a":"say \\"hi"}]' });
});
