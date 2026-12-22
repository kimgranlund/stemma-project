// Temporary folders that a test removes when it ends, also when it fails: `const dir = await tempDir('stemma-ci-')`.
// Importing this file adds the hook to every test of the file that imports it. Only folders made here are removed,
// since other runs on the same computer keep theirs in the same place.
import { afterEach } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** @type {string[]} */
const made = [];
afterEach(async () => { for (const dir of made.splice(0)) await rm(dir, { recursive: true, force: true, maxRetries: 3 }); });

/** A new, empty folder in the system's temporary folder, removed when the running test ends. @param {string} prefix */
export async function tempDir(prefix) {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  made.push(dir);
  return dir;
}
