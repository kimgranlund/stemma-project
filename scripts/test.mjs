// npm test: every test file in parallel, then the ones that time something each on their own, so the other
// files' work does not land in their timings (docs/design/code-rubric.md, 2026-12-14). Flags after
// `npm test --`, such as --test-name-pattern or --import ./setup.js, go to every run. Naming test
// files (*.test.js) instead, as in `npm test -- test/ids.test.js`, runs just those, with the
// flags, in one run. --watch watches the first run only, since it never ends.
//
// The Check workflow divides the same files between machines (code-rubric.md, 2026-12-26): --shard=1/3, 2/3 and 3/3 run the
// first group, and --alone the rest. scripts/test-seconds.json says what the slower files take there, taken by hand from the
// log of CI run 52002822214. It decides only how even the groups are, never what runs, so it may go out of date: take it again
// when one machine takes much longer than the others. Exports: ALONE, testFiles, shards and runsFor, which run nothing.
import { spawnSync } from 'node:child_process';
import { readFileSync, readdirSync, realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

/** Test files that time something, so nothing may run beside them. */
export const ALONE = ['test/budget.test.js', 'test/fontImport.test.js'];
/** How many machines the other files are divided between. */
export const SHARDS = 3;

/** Every test file, in an order that is the same on every machine. @returns {string[]} */
export const testFiles = () => /** @type {string[]} */ (readdirSync(new URL('../test/', import.meta.url), { recursive: true })).map((f) => `test/${f.replaceAll('\\', '/')}`).filter((f) => f.endsWith('.test.js')).sort();

/**
 * Divide files into groups that take about as long: the slowest first, each to the group with the least so far.
 * @param {string[]} files @param {Record<string, number>} seconds what a file took; one that is not in it counts as 1 @param {number} [n] @returns {string[][]}
 */
export function shards(files, seconds, n = SHARDS) {
  const cost = (/** @type {string} */ f) => (Object.hasOwn(seconds, f) ? seconds[f] : 1);
  const groups = Array.from({ length: n }, () => ({ files: /** @type {string[]} */ ([]), total: 0 }));
  for (const f of [...files].sort((a, b) => cost(b) - cost(a) || (a < b ? -1 : 1))) {
    const g = groups.reduce((least, x) => (x.total < least.total ? x : least));
    g.files.push(f);
    g.total += cost(f);
  }
  return groups.map((g) => g.files);
}

/**
 * What each run of node --test is given. @param {string[]} args @param {string[]} files @param {Record<string, number>} seconds @returns {string[][]}
 */
export function runsFor(args, files, seconds) {
  const ours = args.filter((a) => /^--(shard|alone)\b/.test(a)), rest = args.filter((a) => !ours.includes(a));
  const named = rest.some((a) => !a.startsWith('-') && /\.test\.[cm]?js$/.test(a));
  if (ours.length > 1 || (ours.length && named)) throw new Error('npm test: give one of --shard=N/3, --alone or the names of test files');
  const together = files.filter((f) => !ALONE.includes(f)), alone = ALONE.filter((f) => files.includes(f)).map((f) => [f]);
  let groups = named ? [[]] : [together, ...alone];
  if (ours[0] === '--alone') groups = alone;
  else if (ours.length) {
    const [, n, of] = /^--shard=(\d+)\/(\d+)$/.exec(ours[0]) ?? [];
    if (Number(of) !== SHARDS || !(Number(n) >= 1 && Number(n) <= SHARDS)) throw new Error(`npm test: ${ours[0]} is not one of --shard=1/${SHARDS} to --shard=${SHARDS}/${SHARDS}`);
    groups = [shards(together, seconds)[Number(n) - 1]];
  }
  // node --test passes when it is given nothing to run.
  if (!groups.length || (!named && groups.some((g) => !g.length))) throw new Error('npm test: there is no test file to run');
  return groups.map((g) => [...rest, ...g]);
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  /** @type {string[][]} */
  let runs = [];
  try { runs = runsFor(process.argv.slice(2), testFiles(), JSON.parse(readFileSync(new URL('./test-seconds.json', import.meta.url), 'utf8'))); } catch (err) { console.error(/** @type {Error} */ (err).message); process.exit(2); }
  for (const run of runs) {
    const r = spawnSync(process.execPath, ['--test', ...run], { stdio: 'inherit' });
    if (r.error) { console.error(`npm test could not start node --test: ${r.error.message}`); process.exit(1); }
    if (r.status !== 0) process.exit(r.status ?? 1);
  }
}
