// What the first save after an open loses of the files on disk, by the problem that explains it: for the tests of
// src/store/lostItems.js, and for the table of a font's losses in a pull request.
import { createMemoryFS } from '../../src/store/fs.js';
import { itemsNoPlaceExplains, lostItems } from '../../src/store/lostItems.js';
import { findProjectRoot, loadProject, saveProject } from '../../src/store/project.js';

/** @typedef {import('../../src/store/openingReport.js').OpeningProblem} OpeningProblem */

const text = (/** @type {Uint8Array | string} */ data) => (typeof data === 'string' ? data : new TextDecoder().decode(data));

/**
 * The files a save with no edit replaced or removed, and each that loses something as `kinds of problem: items`.
 * @param {Iterable<[string, Uint8Array | string]>} before @param {(path: string) => Uint8Array | string | null | undefined} after
 * @param {OpeningProblem[]} problems of the open @param {string} root the project's folder with its slash, or nothing
 */
export function losses(before, after, problems, root) {
  const places = problems.filter((p) => p.altered).flatMap((p) => p.places ?? []);
  /** @type {Record<string, string>} */
  const lost = {};
  let replaced = 0;
  for (const [path, data] of before) {
    const now = after(path) ?? null, file = path.slice(root.length);
    if (file.startsWith('cache/') || (now !== null && text(now) === text(data))) continue;
    replaced++;
    const items = lostItems(file, data, now);
    if (!items.length) continue;
    const left = itemsNoPlaceExplains(file, items, places);
    const kinds = new Set(places.filter((p) => itemsNoPlaceExplains(file, items, [p]).length < items.length).map((p) => /** @type {string} */ (p.kind)));
    if (left.length) kinds.add('dropped');
    lost[file] = `${[...kinds].join(', ')}: ${items.map((i) => i.at.join(' ') + (i.was === undefined ? '' : `=${i.was}`)).join('; ')}`;
  }
  return { replaced, lost };
}

/** Open a tree of files, a project or a folder of UFOs, and save it with no edit. @param {Iterable<[string, Uint8Array | string]>} files */
export async function firstSave(files) {
  const before = new Map(files), fs = createMemoryFS([...before]);
  const { font, report } = await loadProject(fs);
  const root = findProjectRoot([...before.keys()]);
  if (root === null) font.project = { dir: '', sourcesDir: font.project.sourcesDir, manifest: { id: '01MAFZEZA6MGM219AMEV9Z9SE0', sources: { designspace: [font.project.sourcesDir, font.designspace.file ?? 'x.designspace'].filter(Boolean).join('/') } } };
  await saveProject(fs, font);
  return { font, files: fs.files, ...losses(before, (p) => fs.files.get(p), report.problems, root ? `${root}/` : '') };
}
