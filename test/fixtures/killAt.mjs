// Preloaded (node --import) by test/inPlaceWrites.test.js: the process kills itself, with SIGKILL, at the KILL_AT-th step it
// takes under KILL_IN (a write, a rename or a removal, from 0). A write has then put KILL_PART of its bytes there (0 to 1).
import fsp from 'node:fs/promises';
import { writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';

const { KILL_IN = '', KILL_AT, KILL_PART } = process.env;
const { writeFile, rename, rm } = fsp;
let steps = 0;
const now = (/** @type {any} */ path) => String(path).startsWith(KILL_IN) && steps++ === Number(KILL_AT);
const die = () => { process.kill(process.pid, 'SIGKILL'); for (;;); };
/** @type {any} */ (fsp).writeFile = async (/** @type {any} */ p, /** @type {any} */ d, /** @type {any} */ o) => {
  if (now(p)) { const b = Buffer.from(d); try { writeFileSync(p, b.subarray(0, Math.floor(b.length * Number(KILL_PART))), o); } catch { /* the folder refuses it: killed all the same */ } die(); }
  return writeFile(p, d, o);
};
/** @type {any} */ (fsp).rename = async (/** @type {any} */ a, /** @type {any} */ b) => { if (now(b)) die(); return rename(a, b); };
/** @type {any} */ (fsp).rm = async (/** @type {any} */ p, /** @type {any} */ o) => { if (now(p)) die(); return rm(p, o); };
syncBuiltinESMExports();
