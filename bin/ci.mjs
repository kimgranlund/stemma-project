// What a font repo's CI runs beside the binary's command lines (docs/design/cli-ideas.md, section 5):
// the workflow file `stemma init --ci` writes, the project's own eval cases (`stemma eval`), and
// before-and-after specimens against a second checkout (`stemma proof --against`). Each opens the
// folder as the ci caller (src/core/policy.js), which reads, checks and exports and is refused
// whatever would change the font, so nothing here writes a .stemma folder.
//
//   await initCi('.')                      // writes .github/workflows/stemma-font.yml for the fonts found
//   await runProjectEvals('Brisa.stemma')  // { cases, failed, results } from Brisa.stemma/eval/cases/*.json
//   await proofAgainst({ folder: 'Brisa.stemma', against: 'base/Brisa.stemma', out: 'proof' })
//
// Node only (node:fs), like the host.

import { readFile, writeFile, mkdir, readdir, stat } from 'node:fs/promises';
import { join, resolve, relative, sep } from 'node:path';
import { openHost } from './host.mjs';

/** Where the workflow goes, under the repository it is written into. */
export const WORKFLOW_PATH = '.github/workflows/stemma-font.yml';

/** The repository the workflow checks Stemma out of: it is run from source, since it has no package to install. */
const STEMMA_REPOSITORY = 'kimgranlund/stemma-project';

/** Whether a path exists. @param {string} p */
async function exists(p) {
  try { await stat(p); return true; } catch (err) { if (/** @type {any} */ (err).code === 'ENOENT') return false; throw err; }
}

/**
 * The .stemma projects in a repository: folders holding a stemma.json, at its top or one folder down,
 * as '/'-separated paths from it. Dot folders and node_modules are skipped.
 * @param {string} dir
 * @returns {Promise<string[]>}
 */
export async function findFonts(dir) {
  const skip = (/** @type {string} */ name) => name.startsWith('.') || name === 'node_modules';
  /** @param {string} at */
  const folders = async (at) => (await readdir(at, { withFileTypes: true })).filter((e) => e.isDirectory() && !skip(e.name)).map((e) => join(at, e.name));
  const out = [];
  for (const top of await folders(dir)) {
    const candidates = top.endsWith('.stemma') ? [top] : (await folders(top)).filter((f) => f.endsWith('.stemma'));
    for (const f of candidates) if (await exists(join(f, 'stemma.json'))) out.push(relative(dir, f).split(sep).join('/'));
  }
  return out.sort();
}

/** A string as a double-quoted YAML scalar. @param {string} s */
const yamlString = (s) => JSON.stringify(s);

/**
 * The workflow file's text. fonts: each project's path from the repository's top and whether it has
 * more than one master (a variable font needs two). The steps: check --strict, the project's evals,
 * an export into dist/, and on a pull request a proof against the base branch, with the fonts and
 * the SVG specimens kept as artifacts.
 * @param {{ fonts: { path: string, variable: boolean }[] }} opts
 * @returns {string}
 */
export function workflowText({ fonts }) {
  if (!fonts.length) throw new Error('workflowText: give at least one font, such as { path: "Brisa.stemma", variable: true }');
  const entry = (/** @type {{ path: string, variable: boolean }} */ f) => `          - { path: ${yamlString(f.path)}, formats: ${yamlString(['otf', 'ttf', ...(f.variable ? ['variable'] : [])].join(' '))} }`;
  return `# Written by \`stemma init --ci\`. It is yours: read it, change it, add steps.
#
# On every pull request and every push to main it checks each font, runs the project's own eval
# cases, builds the fonts and, on a pull request, draws the glyphs that differ from the base branch.
# Every step runs Stemma as the ci caller (--ci), which reads, checks and exports and is refused
# whatever would change the font, so this workflow never writes a .stemma folder.
#
# Stemma is run from source, checked out beside the font. Pin its \`ref\` to a commit for runs that
# repeat exactly; if the Stemma repository is private to you, give that step a token that can read it.
# PNG specimens are left out on purpose: add a Playwright step of your own to turn the SVGs into PNGs.

name: Font check

on:
  pull_request:
  push:
    branches: [main]

permissions:
  contents: read

jobs:
  font:
    runs-on: ubuntu-latest
    timeout-minutes: 20
    strategy:
      fail-fast: false
      matrix:
        font:
${fonts.map(entry).join('\n')}
    env:
      FONT: \${{ matrix.font.path }}
      FORMATS: \${{ matrix.font.formats }}
    steps:
      - name: Check out the font
        uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
        with:
          persist-credentials: false

      - name: Check out the base branch
        if: github.event_name == 'pull_request'
        uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
        with:
          ref: \${{ github.event.pull_request.base.sha }}
          path: .stemma-base
          persist-credentials: false

      - name: Check out Stemma
        uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
        with:
          repository: ${STEMMA_REPOSITORY}
          ref: main
          path: .stemma-tool
          persist-credentials: false

      - name: Set up Node
        uses: actions/setup-node@8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce # v7.2.0
        with:
          node-version: 22

      # Every warning fails the run: masters that do not match, broken components, treatments that
      # cannot be drawn, nodes outside their overshoot zone.
      - name: Check
        run: node .stemma-tool/bin/stemma.mjs "$FONT" --ci -e 'check all --strict'

      # The cases in the font's eval/cases/*.json; a font with none passes.
      - name: Project evals
        run: node .stemma-tool/bin/stemma.mjs eval "$FONT"

      - name: Export
        run: |
          for format in $FORMATS; do
            node .stemma-tool/bin/stemma.mjs "$FONT" --ci --out dist -e "export $format"
          done

      - name: Keep the fonts
        uses: actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9 # v7.0.2
        with:
          name: fonts-\${{ strategy.job-index }}
          path: dist/
          if-no-files-found: error

      # Before and after, as SVG, for each glyph and master that draws differently from the base branch.
      - name: Proof against the base branch
        if: github.event_name == 'pull_request'
        run: node .stemma-tool/bin/stemma.mjs proof "$FONT" --against ".stemma-base/$FONT" --out proof

      - name: Keep the proof
        if: github.event_name == 'pull_request'
        uses: actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9 # v7.0.2
        with:
          name: proof-\${{ strategy.job-index }}
          path: proof/
          if-no-files-found: ignore
`;
}

/**
 * Write the workflow into a font repository. Each project found is opened as the ci caller, to learn
 * whether it has the two masters a variable font needs; nothing in it is written.
 * @param {string} dir the repository's top folder
 * @param {{ force?: boolean }} [opts] force: replace a workflow that is already there
 * @returns {Promise<{ wrote: string, fonts: { path: string, variable: boolean }[] }>}
 */
export async function initCi(dir, { force = false } = {}) {
  const top = resolve(dir);
  if (!(await exists(top)) || !(await stat(top)).isDirectory()) throw new Error(`init --ci: ${dir} is not a folder; give the font repository's top folder, or leave it out for the current one`);
  const target = join(top, ...WORKFLOW_PATH.split('/'));
  if (!force && await exists(target)) throw new Error(`init --ci: ${target} already exists. It is yours to change by hand; to write it again from scratch, add --force.`);
  const paths = await findFonts(top);
  if (!paths.length) throw new Error(`init --ci: no .stemma project in ${top} or one folder down. Make one first, such as: stemma Brisa.stemma --from Brisa.glyphs -e save`);
  const fonts = [];
  for (const path of paths) {
    const host = await openHost({ folder: join(top, ...path.split('/')), caller: 'ci' });
    fonts.push({ path, variable: host.session.font.masters.length > 1 });
  }
  await mkdir(join(target, '..'), { recursive: true });
  await writeFile(target, workflowText({ fonts }));
  return { wrote: target, fonts };
}

/** A value inside a result, by a dotted path. @param {any} obj @param {string} path */
const dig = (obj, path) => path.split('.').reduce((o, k) => (o == null ? undefined : o[k]), obj);

/**
 * Check one assertion of a project eval case; null when it holds, else what is wrong. The assertions
 * are the two of evals/geometric.json that read a result: { error: 'text' } and { result: 'a.b',
 * equals | matches | atLeast | atMost | exists }, on what the case's last line returned.
 * @param {any} a @param {{ last: any, error: Error | null }} ctx
 * @returns {string | null}
 */
export function projectAssertion(a, { last, error }) {
  if (a && typeof a === 'object' && 'error' in a) {
    if (!error) return `expected an error matching /${a.error}/, but the lines ran`;
    return new RegExp(a.error, 'i').test(error.message) ? null : `error "${error.message}" does not match /${a.error}/`;
  }
  if (error) return `a line failed: ${error.message}`;
  if (a && typeof a === 'object' && 'result' in a) {
    const v = dig(last, String(a.result));
    if ('equals' in a && JSON.stringify(v) !== JSON.stringify(a.equals)) return `result.${a.result} is ${JSON.stringify(v)}, expected ${JSON.stringify(a.equals)}`;
    if ('matches' in a && !new RegExp(a.matches, 'i').test(String(v))) return `result.${a.result} "${v}" does not match /${a.matches}/`;
    if ('atLeast' in a && !(v >= a.atLeast)) return `result.${a.result} is ${JSON.stringify(v)}, expected at least ${a.atLeast}`;
    if ('atMost' in a && !(v <= a.atMost)) return `result.${a.result} is ${JSON.stringify(v)}, expected at most ${a.atMost}`;
    if ('exists' in a && (v !== undefined) !== a.exists) return `result.${a.result} ${a.exists ? 'is missing' : 'should be absent'}`;
    return null;
  }
  return `unknown assertion ${JSON.stringify(a)}; a project eval takes { "error": "text" } or { "result": "a.b", "equals" | "matches" | "atLeast" | "atMost" | "exists": … }`;
}

/**
 * Run a project's own eval cases: every eval/cases/*.json in the folder, each one case, a list of
 * cases, or { cases: [...] }. A case is { id, request?, calls: [command lines], expect: [assertions] },
 * the shape of evals/geometric.json. Each case runs on the folder opened afresh, as the ci caller, so
 * a case reads and measures and can never change the font.
 * @param {string} folder the .stemma folder
 * @returns {Promise<{ cases: number, failed: number, results: { id: string, file: string, pass: boolean, failures: string[] }[] }>}
 */
export async function runProjectEvals(folder) {
  const dir = join(resolve(folder), 'eval', 'cases');
  const files = (await exists(dir)) ? (await readdir(dir)).filter((f) => f.endsWith('.json')).sort() : [];
  const results = [];
  for (const file of files) {
    let data;
    try { data = JSON.parse(await readFile(join(dir, file), 'utf8')); } catch (err) {
      results.push({ id: file, file, pass: false, failures: [`not JSON: ${/** @type {Error} */ (err).message}`] });
      continue;
    }
    const cases = Array.isArray(data) ? data : Array.isArray(data?.cases) ? data.cases : [data];
    for (const [i, c] of cases.entries()) {
      const id = typeof c?.id === 'string' ? c.id : `${file}#${i + 1}`;
      if (!Array.isArray(c?.calls) || !c.calls.every((/** @type {unknown} */ l) => typeof l === 'string') || !Array.isArray(c?.expect) || !c.expect.length) {
        results.push({ id, file, pass: false, failures: ['a case is { "id": "n-stems", "calls": ["measure …"], "expect": [{ "result": "…", "equals": … }] }: calls are command lines, and expect has at least one assertion'] });
        continue;
      }
      const host = await openHost({ folder, caller: 'ci' });
      let last = null, error = null;
      for (const line of c.calls) {
        try { last = await host.run(line); } catch (err) { error = /** @type {Error} */ (err); break; }
      }
      const failures = c.expect.map((/** @type {any} */ a) => projectAssertion(a, { last, error })).filter(Boolean);
      results.push({ id, file, pass: !failures.length, failures });
    }
  }
  return { cases: results.length, failed: results.filter((r) => !r.pass).length, results };
}

/** A glyph or master name as part of a file name. @param {string} name */
const fileWord = (name) => name.replace(/[^A-Za-z0-9._-]+/g, '_');

/**
 * Every glyph of a folder's font drawn in every master, as SVG, keyed "glyph\nmaster". The drawing is
 * the render command's: the live outline, components and treatments included.
 * @param {string} folder
 * @returns {Promise<{ family: string, svgs: Map<string, string> }>}
 */
async function specimens(folder) {
  const host = await openHost({ folder, caller: 'ci' });
  const { session } = host;
  const svgs = new Map();
  for (const m of session.font.masters) {
    for (const name of Object.keys(session.font.glyphs)) {
      const svg = session.asCaller('ci', () => { session.canvas.setGlyph(name); session.canvas.setMaster(m.id); return session.tools.render(); });
      svgs.set(`${name}\n${m.name}`, svg);
    }
  }
  return { family: host.opened.opened, svgs };
}

/**
 * Before-and-after specimens: each glyph and master of folder that draws differently from the same
 * one in against (a second checkout, of the base branch), written into out as SVG, with an index.md
 * that lists them. A glyph or master only one side has is listed as added or removed. against may be
 * missing (the font is new on this branch): everything is then added. Neither folder is written.
 * @param {{ folder: string, against: string, out: string }} opts
 * @returns {Promise<{ changed: { glyph: string, master: string, kind: 'changed' | 'added' | 'removed', before: string | null, after: string | null }[], compared: number, out: string, index: string }>}
 */
export async function proofAgainst({ folder, against, out }) {
  const after = await specimens(folder);
  const hasBase = await exists(join(resolve(against), 'stemma.json'));
  const before = hasBase ? await specimens(against) : { family: null, svgs: new Map() };
  const dir = resolve(out);
  await mkdir(dir, { recursive: true });
  const changed = [];
  const keys = [...new Set([...after.svgs.keys(), ...before.svgs.keys()])];
  for (const key of keys) {
    const a = after.svgs.get(key) ?? null, b = before.svgs.get(key) ?? null;
    if (a === b) continue;
    const [glyph, master] = key.split('\n');
    // A running number keeps names apart where the file system folds case (A and a) or a name was reworded.
    const stem = `${String(changed.length + 1).padStart(4, '0')}-${fileWord(glyph)}-${fileWord(master)}`;
    const files = { before: b == null ? null : `${stem}.before.svg`, after: a == null ? null : `${stem}.after.svg` };
    if (files.before) await writeFile(join(dir, files.before), /** @type {string} */ (b));
    if (files.after) await writeFile(join(dir, files.after), /** @type {string} */ (a));
    changed.push({ glyph, master, kind: /** @type {'changed' | 'added' | 'removed'} */ (b == null ? 'added' : a == null ? 'removed' : 'changed'), ...files });
  }
  const cell = (/** @type {string | null} */ f) => (f ? `![](${f})` : '');
  const index = [
    `# Proof: ${after.family}`,
    '',
    hasBase ? `Compared with \`${against}\`: ${changed.length} of ${keys.length} glyph drawings differ.` : `\`${against}\` holds no project, so every drawing is new: ${changed.length}.`,
    '',
    ...(changed.length ? ['| Glyph | Master | | Before | After |', '| --- | --- | --- | --- | --- |', ...changed.map((c) => `| ${c.glyph.replace(/\|/g, '\\|')} | ${c.master.replace(/\|/g, '\\|')} | ${c.kind} | ${cell(c.before)} | ${cell(c.after)} |`)] : ['Nothing to show.']),
    '',
  ].join('\n');
  await writeFile(join(dir, 'index.md'), index);
  return { changed, compared: keys.length, out: dir, index: join(dir, 'index.md') };
}
