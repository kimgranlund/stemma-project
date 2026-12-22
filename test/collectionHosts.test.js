// #830 through the binary, the Node file service and the same approval provider the editor uses.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, rename, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { writeCollectionApproval, collectionProvider, approvedCollection } from '../src/agent/collectionApprovals.js';
import { createNumeralRegistry } from '../src/agent/numeralRegistry.js';
import { zipTree } from '../src/store/zip.js';
import { hostCollection, projectWith, snapshot } from './fixtures/hostCollection.js';

async function temporary(t) {
  const base = await mkdtemp(join(tmpdir(), 'stemma-host-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  return base;
}

function child(root, args) {
  const deny = 'import {Socket} from "node:net";Socket.prototype.connect=globalThis.fetch=()=>{throw Error("offline")};';
  const result = spawnSync(process.execPath, ['--import', 'data:text/javascript,' + encodeURIComponent(deny), ...args],
    { encoding: 'utf8', env: { STEMMA_COLLECTIONS: root } });
  assert.equal(result.status, 0, result.stderr);
  assert.ok(!result.stderr.includes(root), result.stderr);
  return result;
}

// The second process receives only a durable citation and a stale session token from the first.
function fresh(root, folder, previous = null, from = '') {
  const { stdout } = child(root, ['--input-type=module', '-e', `
    import { openHost } from './bin/host.mjs';
    const { session, opened } = await openHost({ folder: process.argv[1], from: process.argv[3] || null });
    const api = session.numerals;
    const previous = JSON.parse(process.argv[2]);
    let rows = [], pixels = null, stale = false;
    if (previous) {
      try { api.assertCursor(previous.cursor); } catch { stale = true; }
    }
    const pin = previous?.pin ?? api.pins[0];
    try {
      rows = api.observations(pin);
      pixels = [...api.preview(pin, previous?.id ?? rows[0].id).rgba];
    } catch (error) { if (!opened.problems.length) throw error; }
    console.log(JSON.stringify({ pins: api.pins, rows, pixels, stale, cursor: api.cursorScope, problems: opened.problems }));
  `, folder, JSON.stringify(previous), from]);
  return JSON.parse(stdout);
}

test('fresh offline processes revalidate durable citations and refuse session cursors and revoked approvals', async t => {
  const base = await temporary(t);
  const { root, pin, row, record, rgba } = await hostCollection(base);
  const { folder, settings } = await projectWith(base);
  const run = () => child(root, ['bin/stemma.mjs', folder, '-e', 'check all']);
  assert.doesNotMatch(run().stderr, /collection/i);
  await writeFile(settings, JSON.stringify([pin]));
  const original = await snapshot(folder);
  assert.doesNotMatch(run().stderr, /collection/i);
  const first = fresh(root, folder);
  const citation = { cursor: first.cursor, pin: first.pins[0], id: first.rows[0].id };
  const again = fresh(root, folder, citation);
  assert.deepEqual(again.problems, []);
  assert.deepEqual(again.rows, [row]);
  assert.deepEqual(again.pins, [pin]);
  assert.deepEqual(again.pixels, [...rgba]);
  assert.equal(again.stale, true);
  const archive = join(base, 'Fixture.stemma.zip');
  await writeFile(archive, await zipTree(new Map(original)));
  const imported = fresh(root, join(base, 'nested', 'Copy.stemma'), citation, archive);
  assert.deepEqual(imported.problems, []);
  assert.deepEqual(imported.rows, [row]);
  await rm(record);
  const denied = fresh(root, folder, citation);
  assert.deepEqual(denied.pins, [pin]);
  assert.deepEqual(denied.rows, []);
  assert.equal(denied.pixels, null);
  assert.match(run().stderr, /approval/);
  assert.deepEqual(await snapshot(folder), original);
});

test('no fallback, path disclosure, project grant or linked approved slot, even with a newer release', async t => {
  const base = await temporary(t);
  const { root, release, record, pin, approval } = await hostCollection(base);
  await hostCollection(base, '2');
  const { folder, settings } = await projectWith(base, pin);
  async function refuses(request, why) {
    await writeFile(settings, JSON.stringify([request]));
    const original = await snapshot(folder);
    const result = child(root, ['bin/stemma.mjs', folder, '-e', 'check all']);
    assert.match(result.stderr, why);
    assert.doesNotMatch(result.stderr + result.stdout, /SENTINEL|opaque|Référence/);
    assert.deepEqual(await snapshot(folder), original);
  }
  await refuses({ ...pin, grant: JSON.parse(approval), path: '../SENTINEL' }, /only a collection/);
  await refuses({ ...pin, digest: '../SENTINEL' }, /SHA-256/);
  await refuses({ ...pin, digest: 'sha256:' + '0'.repeat(64) }, /approval/);
  await refuses({ ...pin, version: '2' }, /approval/);
  const external = join(base, 'SENTINEL');
  await rename(record, external);
  await symlink(external, record);
  await refuses(pin, /approval/);
  await rm(record);
  await rename(external, record);
  const rows = join(release, 'observations');
  await rename(rows, external);
  await symlink(external, rows);
  await refuses(pin, /unsafe collection/);
  await rm(rows);
  await rename(external, rows);
  await writeFile(join(rows, '0.json'), 'SENTINEL');
  await refuses(pin, /Changed or invalid/);
  await rm(release, { recursive: true });
  await refuses(pin, /Missing or unsafe/);
});

test('approval is required before reading, after loading, and for every active release access', async t => {
  const { pin, files, row, approval, context } = await hostCollection(await temporary(t));
  const state = { references: new Map(), referencesRev: 0 };
  const api = createNumeralRegistry(state, () => {});
  let text = null, reads = 0;
  const provider = collectionProvider(() => text);
  api.connect({ async readCollection() { reads++; return files; } }, provider);
  await assert.rejects(api.restore([pin]), /approval/);
  assert.equal(reads, 0);
  text = approval;
  const pending = api.restore([pin]);
  text = null;
  await assert.rejects(pending, /approval/);
  assert.throws(() => api.observations(pin), /unavailable/);
  text = approval;
  await api.restore([pin]);
  assert.deepEqual(api.observations(pin), [row]);
  await assert.rejects(api.restore([{ ...pin, id: 'other' }, pin]), /approval/);
  assert.deepEqual(api.observations(pin), [row]);
  await api.restore([pin]);
  const previous = api.cursorScope;
  state.references = new Map();
  assert.throws(() => api.assertCursor(previous), /Stale/);
  const scope = api.cursorScope;
  api.assertCursor(scope);
  context.previews.get(row.id).permissions.display = false;
  text = writeCollectionApproval(pin, context);
  for (const read of [() => api.observations(pin), () => api.exportCollection(pin),
    () => api.preview(pin, row.id), () => api.assertCursor(scope)]) assert.throws(read, /approval changed/);
  await assert.rejects(api.restore([pin]), /Changed or invalid/);
  assert.deepEqual(api.pins, [pin]);
  assert.throws(() => api.assertCursor(scope), /Stale/);
});

test('opaque identifiers and inventory metadata round-trip without widening numeral observations', async t => {
  const { pin, files, row, context } = await hostCollection(await temporary(t));
  const inventory = { scalars: ['A', 'Ω', '🌿', '\u0301', '\ue000', ' ', '\u00a0'], sequence: ['e', '\u0301'], glyph: 'opaque/Δ' };
  const source = context.pins.get(row.id);
  context.pins.set(row.id, { ...source, instance: { ...source.instance, inventory } });
  const approval = writeCollectionApproval(pin, context);
  const provider = collectionProvider(() => approval);
  assert.deepEqual(provider(pin).pins.get(row.id).instance.inventory, inventory);
  const { files: verified } = await approvedCollection({ pin, files }, approval);
  const manifest = JSON.parse(new TextDecoder().decode(verified.get('manifest.json')));
  assert.ok(Object.values(manifest.coverage).every(entry => !entry.count));
  const bad = JSON.parse(approval);
  bad.pins.push(...bad.pins);
  assert.throws(() => collectionProvider(() => JSON.stringify(bad))(pin), /Invalid/);
  row.identity[0].character = 'Ω';
  files.set('observations/0.json', new TextEncoder().encode(JSON.stringify(row)));
  await assert.rejects(approvedCollection({ pin, files }, approval), /character/);
});
