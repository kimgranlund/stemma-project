// Read-only Node installation for #830. The operator owns this tree, including all its parents.
// Resolve only a checked digest and numbered slots. The project and manifest supply no file names.
import { closeSync, constants, fstatSync, lstatSync, openSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, sep } from 'node:path';
import { collectionKey, collectionProvider } from '../src/agent/collectionApprovals.js';
import { COLLECTION_LIMITS } from '../src/reference/index.js';

/** @param {string} path */
function directory(path) {
  if (!lstatSync(path).isDirectory()) throw new Error('Expected a directory without links');
  return path;
}

/** @param {string} root @param {string} project */
function installation(root, project) {
  if (!isAbsolute(root)) throw new Error('Expected an absolute installation root');
  const base = realpathSync(directory(root));
  // On --from the project is opened before its destination exists. Resolve the closest existing
  // parent first so a symlink in that parent cannot hide an overlap with the installation.
  let parent = project;
  while (!lstatSync(parent, { throwIfNoEntry: false })) {
    if (parent === dirname(parent)) throw new Error('Missing project parent');
    parent = dirname(parent);
  }
  const target = join(realpathSync(parent), relative(parent, project));
  for (const delta of [relative(base, target), relative(target, base)]) {
    if (!isAbsolute(delta) && delta !== '..' && !delta.startsWith('..' + sep)) throw new Error('Keep collections separate from projects');
  }
  return base;
}

/** @param {string} path @param {number} budget */
function read(path, budget) {
  if (!lstatSync(path).isFile()) throw new Error('Expected a regular file');
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > budget) throw new Error('Unexpected collection file');
    return readFileSync(fd);
  } finally {
    closeSync(fd);
  }
}

/** @param {string} project @param {string} [root] */
export function nodeCollections(project, root = process.env.STEMMA_COLLECTIONS) {
  const collectionContext = collectionProvider(key => {
    if (!root) return null;
    const dir = directory(join(installation(root, project), 'approvals'));
    return new TextDecoder('utf-8', { fatal: true }).decode(read(join(dir, key + '.json'), COLLECTION_LIMITS.bytes));
  });

  /** @param {{ digest: string }} args */
  async function readCollection({ digest }) {
    const files = new Map();
    try {
      const packages = directory(join(installation(root ?? '', project), 'packages'));
      const base = directory(join(packages, collectionKey(digest)));
      let left = COLLECTION_LIMITS.bytes;
      /** @param {string} path */
      function add(path) {
        if (files.size >= 1 + 2 * COLLECTION_LIMITS.observations) throw new Error('Too many files');
        const budget = path.startsWith('observations/') ? Math.min(left, COLLECTION_LIMITS.observationBytes) : left;
        const data = read(join(base, path), budget);
        files.set(path, data);
        left -= data.length;
      }
      for (const name of readdirSync(base)) {
        if (name === 'manifest.json') add(name);
        else {
          if (name !== 'observations' && name !== 'previews') throw new Error('Unexpected collection folder');
          for (const slot of readdirSync(directory(join(base, name)))) {
            const path = name + '/' + slot;
            if (!/^(observations\/\d{1,4}\.json|previews\/\d{1,4}\.rgba)$/.test(path)) throw new Error('Unexpected slot');
            add(path);
          }
        }
      }
      return files;
    } catch {
      throw new Error('Missing or unsafe collection installation. Reinstall the exact package under STEMMA_COLLECTIONS without links.');
    }
  }
  return { collectionContext, readCollection };
}
