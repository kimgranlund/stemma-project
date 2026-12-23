// Stops in the steps a save takes in a folder on disk (bin/host.mjs), for test/folderWrites.test.js and
// test/saveAfterCutSave.test.js: node:fs/promises is changed for every module that imports it.
import fsp from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';

/**
 * Run fn while each step under folder from the at-th on fails, or only that one (once). A write that fails
 * leaves half its bytes, as a full disk does. refuse(what, path) may fail a step by an error code of its own.
 * @param {string} folder @param {{ at?: number, once?: boolean, refuse?: (what: string, path: string) => string | null | undefined }} how
 * @param {() => Promise<any>} fn @returns {Promise<{ steps: string[], error: any, value: any }>}
 */
export async function withStops(folder, { at = Infinity, once = false, refuse = () => null }, fn) {
  const { writeFile, rename, rm } = fsp;
  // The host writes to the resolved path, and macOS's temporary folder is a link.
  const roots = [await fsp.realpath(folder), folder];
  /** @type {string[]} */
  const steps = [];
  const fails = (/** @type {string} */ what, /** @type {any} */ path) => {
    const root = roots.find((r) => String(path).startsWith(r));
    if (!root) return null;
    const code = refuse(what, String(path));
    if (code) return Object.assign(new Error(`${code}: ${what}`), { code });
    const n = steps.push(`${what} ${String(path).slice(root.length + 1)}`) - 1;
    return n === at || (!once && n > at) ? Object.assign(new Error(`stopped at ${what}`), { code: 'ENOSPC' }) : null;
  };
  /** @type {any} */ (fsp).writeFile = async (/** @type {any} */ p, /** @type {any} */ d, /** @type {any} */ o) => {
    const err = fails('write', p);
    if (err) { if (err.code === 'ENOSPC') await writeFile(p, Buffer.from(d).subarray(0, Buffer.from(d).length >> 1), o); throw err; }
    return writeFile(p, d, o);
  };
  /** @type {any} */ (fsp).rename = async (/** @type {any} */ a, /** @type {any} */ b) => { const err = fails('rename', b); if (err) throw err; return rename(a, b); };
  // Taking away an unfinished file works on a full disk, and is no step of its own.
  /** @type {any} */ (fsp).rm = async (/** @type {any} */ p, /** @type {any} */ o) => { const err = /\.stemma-tmp$/.test(String(p)) ? null : fails('remove', p); if (err) throw err; return rm(p, o); };
  syncBuiltinESMExports();
  try { return { value: await fn(), error: null, steps }; } catch (error) { return { value: null, error, steps }; } finally {
    Object.assign(fsp, { writeFile, rename, rm });
    syncBuiltinESMExports();
  }
}
