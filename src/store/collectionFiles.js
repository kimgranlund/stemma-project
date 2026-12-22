// Local immutable packages alongside projects. Never resolve a project id, a collection id or a
// manifest path here. Only the validated package's numbered slots may be written under its digest.
import { subFS } from './fs.js';

const manifest = 'manifest.json';
/** @param {any} root @param {string} digest */
function folder(root, digest) {
  if (typeof digest !== 'string' || !/^sha256:[0-9a-f]{64}$/.test(digest)) throw new Error('Invalid collection digest');
  return subFS(root, `collections/${digest.slice(7)}`);
}

/** @param {any} root @param {Function} holding */
export function collectionFiles(root, holding) {
  return {
    /** @param {{digest: string}} input */
    async removeCollection({ digest }) {
      const fs = folder(root, digest);
      return holding(digest, () => fs.removeTree(''));
    },

    /** @param {{digest: string, files: Map<string, Uint8Array>}} input */
    async writeCollection({ digest, files }) {
      const fs = folder(root, digest);
      return holding(digest, async () => {
        // A crash can leave even the manifest empty. Repair only from a fully verified
        // package of this digest. Leave complete installs untouched.
        const paths = await fs.list();
        let complete = paths.length === files.size && paths.includes(manifest);
        if (complete) for (const path of paths) {
          const have = await fs.read(path), want = files.get(path);
          if (!have || !want || have.length !== want.length || have.some((b, i) => b !== want[i])) {
            complete = false;
            break;
          }
        }
        if (complete) return;
        if (paths.includes(manifest)) await fs.remove(manifest);
        for (const path of paths) if (!files.has(path)) await fs.remove(path);
        for (const [path, bytes] of files) {
          if (path === manifest) continue;
          if (!/^(observations\/\d{1,4}\.json|previews\/\d{1,4}\.rgba)$/.test(path)) throw new Error('Invalid collection slot');
          await fs.write(path, bytes);
        }
        // Unfinished installs have no manifest. A retry writes the same slots before publishing it.
        await fs.write(manifest, files.get(manifest));
      });
    },

    /** @param {{digest: string, limits: { observations: number, bytes: number }}} input */
    async readCollection({ digest, limits }) {
      const fs = folder(root, digest);
      return holding(digest, async () => {
        const files = new Map();
        const paths = await fs.list();
        if (!paths.includes(manifest)) return files;
        if (paths.length > 1 + 2 * limits.observations) throw new Error('Too many collection files');
        let bytes = 0;
        for (const path of paths) {
          const data = await fs.read(path);
          if (!data || (bytes += data.length) > limits.bytes) throw new Error('Missing or oversized collection file');
          files.set(path, data);
        }
        return files;
      });
    },
  };
}
