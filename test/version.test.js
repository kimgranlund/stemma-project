// The version has one home for the app (src/core/version.js), and package.json, its lock and the release notes agree with it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { VERSION } from '../src/core/version.js';
import { APP_VERSION } from '../src/store/project.js';
import { createMcpServer } from '../src/doors/mcp.js';

const read = (/** @type {string} */ p) => readFile(new URL(`../${p}`, import.meta.url), 'utf8');

test('the app, package.json and its lock have one version, and the newest release notes are for it', async () => {
  const lock = JSON.parse(await read('package-lock.json'));
  assert.deepEqual([JSON.parse(await read('package.json')).version, lock.version, lock.packages[''].version, APP_VERSION], [VERSION, VERSION, VERSION, `Stemma ${VERSION}`]);
  // The first heading, whatever its form: one that is written otherwise fails here and is not passed over.
  const newest = (await read('docs/releases.md')).match(/^## .*$/m)?.[0] ?? '';
  assert.match(newest, /^## \d+\.\d+\.\d+, \d{1,2} [A-Z][a-z]+ \d{4}$/);
  assert.equal(newest.slice(3).split(',')[0], VERSION);
});

test('what the app says of itself comes from there: a problem report, and the MCP server', async () => {
  assert.match(await read('src/app.js'), /app: \{ name: 'Stemma prototype', version: VERSION,/);
  const server = createMcpServer({ session: /** @type {any} */ ({}), tools: /** @type {any} */ ({ definitions: () => [] }) });
  const said = /** @type {any} */ (await server.handle({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } } }));
  assert.equal(said.result.serverInfo.version, VERSION);
});
