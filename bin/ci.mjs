// What a font repo's CI runs beside the binary's command lines (docs/design/cli-ideas.md, section 5):
// the workflow file `stemma init --ci` writes, the project's own eval cases (`stemma eval`), and
// before-and-after specimens against a second checkout (`stemma proof --against`). Each opens the
// folder as the ci caller (src/core/policy.js), which reads, checks and exports and is refused
// whatever would change the font, so nothing here writes a .stemma folder.
//
//   await initCi('.')                      // writes .github/workflows/stemma-font.yml for the fonts found
//   await runProjectEvals('Brisa.stemma')  // { cases, failed, results, exported } from Brisa.stemma/eval/cases/*.json
//   await proofAgainst({ folder: 'Brisa.stemma', against: 'base/Brisa.stemma', out: 'proof' })
//
// Node only (node:fs), like the host.

import { readFile, writeFile, mkdir, mkdtemp, readdir, realpath, rmdir, stat } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { basename, dirname, join, resolve, relative, sep } from 'node:path';
import { openHost } from './host.mjs';
/** @import { OpeningProblem } from '../src/store/openingReport.js' */

/** Where the workflow goes, under the repository it is written into. */
export const WORKFLOW_PATH = '.github/workflows/stemma-font.yml';

/** The repository the workflow checks Stemma out of: it is run from source, since it has no package to install. */
const STEMMA_REPOSITORY = 'kimgranlund/stemma-project';

/** Whether a path exists. @param {string} p */
async function exists(p) {
  try { await stat(p); return true; } catch (err) { if (/** @type {any} */ (err).code === 'ENOENT') return false; throw err; }
}

/** The branch a workflow is written for when the repository does not say which is its default. */
const FALLBACK_BRANCH = 'main';

/** The ref of Stemma a workflow checks out when the commit init runs from cannot be read. */
const FALLBACK_REF = 'main';

/** One git command's output, trimmed, or null when git is missing, the folder is no checkout or the command fails. @param {string} cwd @param {string[]} args @returns {Promise<string | null>} */
function git(cwd, args) {
  return new Promise((done) => {
    execFile('git', args, { cwd, encoding: 'utf8' }, (err, stdout) => done(err ? null : String(stdout).trim() || null));
  });
}

/**
 * The commit of Stemma this file runs from, for the workflow to pin its checkout to, or null when it is
 * not run from a git checkout (a copy made by npm install -g, a download without its history).
 * pushed: whether a remote branch of that checkout holds the commit; a commit that was never pushed
 * cannot be checked out by a CI run.
 * @returns {Promise<{ sha: string, pushed: boolean } | null>}
 */
export async function stemmaCommit() {
  const here = fileURLToPath(new URL('..', import.meta.url));
  const sha = await git(here, ['rev-parse', '--verify', 'HEAD']);
  if (!sha || !/^[0-9a-f]{40}$/.test(sha)) return null;
  // Asked only of a checkout whose top folder is Stemma's own, so a copy inside another repository does not get that one's commit.
  const top = await git(here, ['rev-parse', '--show-toplevel']);
  if (!top || resolve(top) !== resolve(here)) return null;
  return { sha, pushed: !!(await git(here, ['branch', '--remotes', '--contains', sha])) };
}

/**
 * A repository's default branch, for the workflow's push trigger: what its origin/HEAD points at (set by
 * git clone; `git remote set-head origin --auto` sets it later), else main.
 * @param {string} dir the repository's top folder
 * @returns {Promise<string>}
 */
export async function defaultBranch(dir) {
  const ref = await git(dir, ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD']);
  const name = ref?.replace(/^origin\//, '');
  return name && name !== 'HEAD' ? name : FALLBACK_BRANCH;
}

/**
 * The .stemma projects in a repository: folders holding a stemma.json, at its top or one folder down,
 * as '/'-separated paths from it. Dot folders and node_modules are skipped. A repository whose top
 * folder is itself the project (it holds the stemma.json) is ['.'], and nothing below it is looked at.
 * @param {string} dir
 * @returns {Promise<string[]>}
 */
export async function findFonts(dir) {
  if (await exists(join(dir, 'stemma.json'))) return ['.'];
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
 * stemmaRef: the commit of Stemma the workflow checks out (a 40-digit sha pins it; a branch name does not).
 * branch: the branch whose pushes run it, the repository's default.
 * root: for a repository whose top folder is itself the project, the folder name ending in .stemma that
 * the workflow checks it out under, since the binary opens a folder with that ending; fonts then holds
 * that one name. The base branch is checked out under .stemma-base/ with the same name.
 * @param {{ fonts: { path: string, variable: boolean }[], stemmaRef?: string, branch?: string, root?: string | null }} opts
 * @returns {string}
 */
export function workflowText({ fonts, stemmaRef = FALLBACK_REF, branch = FALLBACK_BRANCH, root = null }) {
  if (!fonts.length) throw new Error('workflowText: give at least one font, such as { path: "Brisa.stemma", variable: true }');
  if (root != null && (!root.endsWith('.stemma') || /[\\/]/.test(root) || fonts.length !== 1 || fonts[0].path !== root)) throw new Error('workflowText: root is the one folder name the repository is checked out under, such as "Brisa.stemma", and fonts holds that one path');
  if (!/^[\w./-]+$/.test(stemmaRef)) throw new Error(`workflowText: stemmaRef is a commit sha or a branch name, such as ${FALLBACK_REF}; got ${JSON.stringify(stemmaRef)}`);
  const pinned = /^[0-9a-f]{40}$/.test(stemmaRef);
  const under = (/** @type {string} */ path) => (root ? `\n          path: ${yamlString(path)}` : '');
  const entry = (/** @type {{ path: string, variable: boolean }} */ f) => `          - { path: ${yamlString(f.path)}, formats: ${yamlString(['otf', 'ttf', ...(f.variable ? ['variable'] : [])].join(' '))} }`;
  return `# Written by \`stemma init --ci\`. It is yours: read it, change it, add steps.
#
# On every pull request and every push to ${branch} it checks each font, runs the project's own eval
# cases, builds the fonts and, on a pull request, draws the glyphs that differ from the base branch.
# Every step runs Stemma as the ci caller (--ci), which reads, checks and exports and is refused
# whatever would change the font, so this workflow never writes a .stemma folder.
#
# The push trigger names ${branch}, the repository's default branch when this was written (its
# origin/HEAD; ${FALLBACK_BRANCH} where git names none). Change it below if yours has another name.
# Stemma is run from source, checked out beside the font, at the commit named in the "Check out
# Stemma" step; if the Stemma repository is private to you, give that step a token that can read it.
# PNG specimens are left out on purpose: add a Playwright step of your own to turn the SVGs into PNGs.

name: Font check

on:
  pull_request:
  push:
    branches: [${yamlString(branch)}]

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
        with:${under(/** @type {string} */ (root))}
          persist-credentials: false

      - name: Check out the base branch
        if: github.event_name == 'pull_request'
        uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
        with:
          ref: \${{ github.event.pull_request.base.sha }}
          path: ${root ? yamlString(`.stemma-base/${root}`) : '.stemma-base'}
          persist-credentials: false

${pinned
    ? `      # The commit of Stemma that wrote this file, so every run uses the same Stemma. To update, put a
      # newer commit of ${STEMMA_REPOSITORY} here (git ls-remote https://github.com/${STEMMA_REPOSITORY} main
      # prints it), or run stemma init --ci --force from a newer checkout of Stemma.`
    : `      # Not pinned: the Stemma that wrote this file was not a git checkout, so its commit is not known.
      # Put a commit of ${STEMMA_REPOSITORY} here for runs that repeat exactly (git ls-remote
      # https://github.com/${STEMMA_REPOSITORY} main prints the newest).`}
      - name: Check out Stemma
        uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
        with:
          repository: ${STEMMA_REPOSITORY}
          ref: ${stemmaRef}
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

      # Several fonts of one format come as one zip; it is unpacked here, so the artifact below is not a
      # zip inside a zip. An export that builds only some of its fonts fails the step and writes none.
      - name: Export
        run: |
          for format in $FORMATS; do
            node .stemma-tool/bin/stemma.mjs "$FONT" --ci --out dist -e "export $format"
          done
          for zip in dist/*.zip; do
            if [ -e "$zip" ]; then unzip -q -o "$zip" -d dist && rm "$zip"; fi
          done

      - name: Keep the fonts
        uses: actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9 # v7.0.2
        with:
          name: fonts-\${{ strategy.job-index }}
          path: dist/
          if-no-files-found: error

      # Before and after, as SVG, for each glyph and master that draws differently from the base branch.
      # --allow-missing: a font that is new in the pull request is not in the base branch. The step then says
      # so and draws every glyph as added; without it, a base folder that is missing fails the step.
      - name: Proof against the base branch
        if: github.event_name == 'pull_request'
        run: node .stemma-tool/bin/stemma.mjs proof "$FONT" --against ".stemma-base/$FONT" --allow-missing --out proof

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
 * The Stemma checkout is pinned to the commit this runs from (stemmaCommit), and the push trigger names
 * the repository's default branch (defaultBranch); notes says what the designer should know about either.
 * onOpened: given the problems found on opening each project, and its path as the workflow names it, as it opens.
 * @param {string} dir the repository's top folder
 * @param {{ force?: boolean, onOpened?: (problems: OpeningProblem[], path: string) => void }} [opts] force: replace a workflow that is already there
 * @returns {Promise<{ wrote: string, fonts: { path: string, variable: boolean }[], stemmaRef: string, branch: string, notes: string[] }>}
 */
export async function initCi(dir, { force = false, onOpened = () => {} } = {}) {
  const top = resolve(dir);
  if (!(await exists(top)) || !(await stat(top)).isDirectory()) throw new Error(`init --ci: ${dir} is not a folder; give the font repository's top folder, or leave it out for the current one`);
  const target = join(top, ...WORKFLOW_PATH.split('/'));
  if (!force && await exists(target)) throw new Error(`init --ci: ${target} already exists. It is yours to change by hand; to write it again from scratch, add --force.`);
  const paths = await findFonts(top);
  if (!paths.length) throw new Error(`init --ci: no .stemma project in ${top} or one folder down. Make one first, such as: stemma Brisa.stemma --from Brisa.glyphs -e save`);
  // The top folder is the project: CI checks the repository out under the folder's own name, which must end in .stemma.
  const root = paths[0] === '.' ? basename(top) : null;
  if (root != null && !root.endsWith('.stemma')) throw new Error(`init --ci: ${top} holds a project (a stemma.json) but its name does not end in .stemma, which the stemma binary needs to open it. Rename the folder, such as ${root}.stemma, and run this again; the workflow checks the repository out under that name.`);
  const fonts = [];
  for (const path of paths) {
    const host = await openHost({ folder: join(top, ...path.split('/')), caller: 'ci' });
    onOpened(host.opened.problems, root ?? path);
    fonts.push({ path: root ?? path, variable: host.session.font.masters.length > 1 });
  }
  const commit = await stemmaCommit();
  const stemmaRef = commit?.sha ?? FALLBACK_REF;
  const branch = await defaultBranch(top);
  const notes = [];
  if (!commit) notes.push(`Stemma is not pinned: this Stemma is not a git checkout, so the workflow checks out ${FALLBACK_REF}. Put a commit in the "Check out Stemma" step for runs that repeat exactly.`);
  else if (!commit.pushed) notes.push(`Stemma is pinned to ${stemmaRef}, which no remote branch of this checkout holds yet. Push it, or put a pushed commit in the "Check out Stemma" step; a CI run cannot check out a commit that was never pushed.`);
  await mkdir(join(target, '..'), { recursive: true });
  await writeFile(target, workflowText({ fonts, stemmaRef, branch, root }));
  return { wrote: target, fonts, stemmaRef, branch, notes };
}

/** A value inside a result, by a dotted path. @param {any} obj @param {string} path */
const dig = (obj, path) => path.split('.').reduce((o, k) => (o == null ? undefined : o[k]), obj);

/** What a result assertion compares with: at least one of these, and no other key beside result. */
const COMPARATORS = Object.freeze(['equals', 'matches', 'atLeast', 'atMost', 'exists']);

/** The two shapes of assertion, as a failure quotes them. */
const ASSERTION_SHAPES = '{ "error": "text" } or { "result": "a.b", "equals" | "matches" | "atLeast" | "atMost" | "exists": … }';

/**
 * What is wrong with an assertion's own shape, or null: a key it does not take (a misspelled comparator
 * would otherwise compare nothing and pass), no comparator at all, or a comparator of the wrong type.
 * @param {any} a @returns {string | null}
 */
function assertionShape(a) {
  if (!a || typeof a !== 'object' || Array.isArray(a)) return `unknown assertion ${JSON.stringify(a)}; a project eval takes ${ASSERTION_SHAPES}`;
  const kind = Object.hasOwn(a, 'error') ? 'error' : Object.hasOwn(a, 'result') ? 'result' : null;
  if (!kind) return `unknown assertion ${JSON.stringify(a)}; a project eval takes ${ASSERTION_SHAPES}`;
  const takes = kind === 'error' ? ['error'] : ['result', ...COMPARATORS];
  const extra = Object.keys(a).filter((k) => !takes.includes(k));
  if (extra.length) return `assertion ${JSON.stringify(a)} has ${extra.map((k) => `"${k}"`).join(', ')}, which ${kind === 'error' ? 'an error assertion' : 'a result assertion'} does not take, so it would compare nothing; it takes ${kind === 'error' ? '"error" alone' : `"result" and ${COMPARATORS.map((k) => `"${k}"`).join(', ')}`}`;
  if (kind === 'error') return typeof a.error === 'string' ? null : `assertion ${JSON.stringify(a)}: "error" is the text the error must match, such as "may not edit"`;
  if (typeof a.result !== 'string' || !a.result) return `assertion ${JSON.stringify(a)}: "result" is a path into what the last line returned, such as "warnings.length"`;
  if (!COMPARATORS.some((k) => Object.hasOwn(a, k))) return `assertion ${JSON.stringify(a)} names a result but nothing to compare it with; add one of ${COMPARATORS.map((k) => `"${k}"`).join(', ')}`;
  if (Object.hasOwn(a, 'matches') && typeof a.matches !== 'string') return `assertion ${JSON.stringify(a)}: "matches" is a pattern as text, such as "^<svg"`;
  for (const k of ['atLeast', 'atMost']) if (Object.hasOwn(a, k) && typeof a[k] !== 'number') return `assertion ${JSON.stringify(a)}: "${k}" is a number, such as 1`;
  if (Object.hasOwn(a, 'exists') && typeof a.exists !== 'boolean') return `assertion ${JSON.stringify(a)}: "exists" is true or false`;
  return null;
}

/**
 * Check one assertion of a project eval case; null when it holds, else what is wrong. The assertions
 * are the two of evals/geometric.json that read a result: { error: 'text' } and { result: 'a.b',
 * equals | matches | atLeast | atMost | exists }, on what the case's last line returned. An assertion
 * that would compare nothing (a misspelled or missing comparator, a key it does not take) fails.
 * @param {any} a @param {{ last: any, error: Error | null }} ctx
 * @returns {string | null}
 */
export function projectAssertion(a, { last, error }) {
  const shape = assertionShape(a);
  if (shape) return shape;
  if ('error' in a) {
    if (!error) return `expected an error matching /${a.error}/, but the lines ran`;
    return new RegExp(a.error, 'i').test(error.message) ? null : `error "${error.message}" does not match /${a.error}/`;
  }
  if (error) return `a line failed: ${error.message}`;
  const v = dig(last, String(a.result));
  if ('equals' in a && JSON.stringify(v) !== JSON.stringify(a.equals)) return `result.${a.result} is ${JSON.stringify(v)}, expected ${JSON.stringify(a.equals)}`;
  if ('matches' in a && !new RegExp(a.matches, 'i').test(String(v))) return `result.${a.result} "${v}" does not match /${a.matches}/`;
  if ('atLeast' in a && !(v >= a.atLeast)) return `result.${a.result} is ${JSON.stringify(v)}, expected at least ${a.atLeast}`;
  if ('atMost' in a && !(v <= a.atMost)) return `result.${a.result} is ${JSON.stringify(v)}, expected at most ${a.atMost}`;
  if ('exists' in a && (v !== undefined) !== a.exists) return `result.${a.result} ${a.exists ? 'is missing' : 'should be absent'}`;
  return null;
}

/**
 * Run a project's own eval cases: every eval/cases/*.json in the folder, each one case, a list of
 * cases, or { cases: [...] }. A case is { id, request?, calls: [command lines], expect: [assertions] },
 * the shape of evals/geometric.json. Each case runs on the folder opened afresh, as the ci caller, so
 * a case reads and measures and can never change the font. A folder that is missing or holds no project
 * is an error, never a pass with no cases.
 * out: where a case's export writes its files. Left out, they go to a folder of their own under the
 * system's temporary folder, which is removed again when no case exported; never the current folder.
 * onOpened: given the problems found on opening the folder, once, when the first case has opened it.
 * @param {string} folder the .stemma folder
 * @param {{ out?: string | null, onOpened?: (problems: OpeningProblem[]) => void }} [opts]
 * @returns {Promise<{ cases: number, failed: number, results: { id: string, file: string, pass: boolean, failures: string[] }[], exported: string[] }>}
 *   exported: the files the cases' exports wrote, as absolute paths
 */
export async function runProjectEvals(folder, { out = null, onOpened = () => {} } = {}) {
  const top = resolve(folder);
  if (!(await exists(top))) throw new Error(`eval: ${folder} does not exist; give the .stemma folder whose eval/cases/*.json to run, such as stemma eval Brisa.stemma`);
  if (!(await stat(top)).isDirectory() || !top.endsWith('.stemma') || !(await exists(join(top, 'stemma.json')))) throw new Error(`eval: ${folder} is not a .stemma project (a folder ending in .stemma that holds a stemma.json); give one, such as stemma eval Brisa.stemma`);
  const dir = join(top, 'eval', 'cases');
  const files = (await exists(dir)) ? (await readdir(dir)).filter((f) => f.endsWith('.json')).sort() : [];
  const results = [];
  /** @type {string[]} */
  const exported = [];
  /** @type {string | null} */
  let temp = null;
  let told = false;
  /** The folder the cases export into: the one given, else a temporary one made when the first case opens. */
  const outDir = async () => (out != null ? resolve(out) : (temp ??= await mkdtemp(join(tmpdir(), 'stemma-eval-'))));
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
      const host = await openHost({ folder, caller: 'ci', out: await outDir() });
      if (!told) onOpened(host.opened.problems);
      told = true;
      let last = null, error = null;
      for (const line of c.calls) {
        try { last = await host.run(line); } catch (err) { error = /** @type {Error} */ (err); break; }
      }
      const failures = c.expect.map((/** @type {any} */ a) => {
        // A pattern that is no regular expression fails its assertion, not the run.
        try { return projectAssertion(a, { last, error }); } catch (err) { return `assertion ${JSON.stringify(a)} could not be checked: ${/** @type {Error} */ (err).message}`; }
      }).filter(Boolean);
      exported.push(...host.exported);
      results.push({ id, file, pass: !failures.length, failures });
    }
  }
  // A temporary folder nothing was exported into is taken away again; rmdir removes only an empty one.
  if (temp && !exported.length) await rmdir(temp).catch(() => {});
  return { cases: results.length, failed: results.filter((r) => !r.pass).length, results, exported };
}

/** A glyph or master name as part of a file name. @param {string} name */
const fileWord = (name) => name.replace(/[^A-Za-z0-9._-]+/g, '_');

/**
 * Every glyph of a folder's font drawn in every master, as SVG, keyed "glyph\nmaster". The drawing is
 * the render command's: the live outline, components and treatments included.
 * @param {string} folder
 * @param {(problems: OpeningProblem[], folder: string) => void} onOpened
 * @returns {Promise<{ family: string, svgs: Map<string, string> }>}
 */
async function specimens(folder, onOpened) {
  const host = await openHost({ folder, caller: 'ci' });
  onOpened(host.opened.problems, folder);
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
 * Why the folder to compare with could not be read, and what to do about it, in place of Node's text or a parser's.
 * @param {string} against the folder as it was given @param {any} err @returns {Promise<Error>}
 */
async function baseUnreadable(against, err) {
  const at = err.path && err.path !== resolve(against) ? ` (at ${err.path})` : '';
  const why = {
    EACCES: `may not be read${at}: permission denied; give yourself read access to the folder and everything in it`,
    ELOOP: `runs into a loop of symbolic links${at}; give the .stemma folder itself, or mend the link`,
    ENOTDIR: 'runs through a file as if it were a folder; check the path and give the .stemma folder to compare with',
  }[/** @type {string} */ (err.code)];
  if (why) return new Error(`proof: --against ${against} ${why}`, { cause: err });
  if (err.message.startsWith(`${against}: `)) return err; // openHost's own words: not a .stemma folder
  // The error names its file as the project in memory has it; the manifest is named here where it is the broken one.
  const manifest = await readFile(join(resolve(against), 'stemma.json'), 'utf8').catch(() => null);
  let broken = false;
  if (manifest != null) try { JSON.parse(manifest); } catch { broken = true; } // the error in hand says why
  return new Error(`proof: --against ${against} ${broken ? 'has a broken stemma.json' : 'could not be opened'}: ${err.message.replace(/\.$/, '')}; mend that folder, or check it out again from the base branch`, { cause: err });
}

/** A path with every link in it followed, as far as it exists. @param {string} path an absolute path @returns {Promise<string>} */
async function realOf(path) {
  try { return await realpath(path); } catch { return dirname(path) === path ? path : join(await realOf(dirname(path)), basename(path)); } // missing: the part above it may be there
}

/**
 * Before-and-after specimens: each glyph and master of folder that draws differently from the same
 * one in against (a second checkout, of the base branch), written into out as SVG, with an index.md
 * that lists them. A glyph or master only one side has is listed as added or removed. Neither folder is
 * written. An against that does not exist or holds no project is an error before anything is opened or
 * written, or a mistyped path would pass as a new font. One that cannot be read is an error that names it.
 * allowMissing: take such an against as a font that is new on this branch: every drawing is then added.
 *   An out inside an against that does not exist is refused, since writing it would make that folder.
 * onOpened: given the problems found on opening each folder, and that folder, as it opens.
 * @param {{ folder: string, against: string, out: string, allowMissing?: boolean, onOpened?: (problems: OpeningProblem[], folder: string) => void }} opts
 * @returns {Promise<{ hasBase: boolean, changed: { glyph: string, master: string, kind: 'changed' | 'added' | 'removed', before: string | null, after: string | null }[], compared: number, out: string, index: string }>}
 *   hasBase: whether against held a project to compare with
 */
export async function proofAgainst({ folder, against, out, allowMissing = false, onOpened = () => {} }) {
  const base = resolve(against);
  const unreadable = async (/** @type {unknown} */ err) => { throw await baseUnreadable(against, err); };
  const there = await exists(base).catch(unreadable);
  if (there && !(await stat(base)).isDirectory()) throw new Error(`proof: --against ${against} is a file; give the .stemma folder to compare with`);
  const hasBase = there && await exists(join(base, 'stemma.json')).catch(unreadable);
  if (!hasBase && !allowMissing) throw new Error(`proof: --against ${against} ${there ? 'holds no project (no stemma.json)' : 'does not exist'}, so there is nothing to compare with; give the .stemma folder in a checkout of the base branch, or add --allow-missing if the font is new on this branch`);
  const dir = resolve(out);
  if (!there && `${await realOf(dir)}${sep}`.startsWith(`${await realOf(base)}${sep}`)) throw new Error(`proof: --out ${out} is inside --against ${against}, which does not exist, so writing there would make that folder; give an --out outside it, such as --out proof`);
  const after = await specimens(folder, onOpened);
  const before = hasBase ? await specimens(against, onOpened).catch(unreadable) : { family: null, svgs: new Map() };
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
  return { hasBase, changed, compared: keys.length, out: dir, index: join(dir, 'index.md') };
}
