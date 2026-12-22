// One synthetic release and project shared by the offline Node and Chromium host checks (#830).
import { mkdir, writeFile, readFile, readdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { openHost } from '../../bin/host.mjs';
import { writeCollectionApproval } from '../../src/agent/collectionApprovals.js';
import { digestOf } from '../../src/core/digest.js';
import { vocab } from '../../src/vocab/index.js';
import { buildCollection, OBSERVATION_SCHEMA } from '../../src/reference/index.js';

export async function hostCollection(base, version = '1') {
  const rgba = Uint8Array.of(80, 40, 255, 255);
  const id = 'opaque/𝄞-e\u0301-Ø', sourceId = 'Å/Ω';
  const locator = { kind: 'font', fileDigest: await digestOf(Uint8Array.of(42)), faceIndex: 0,
    glyphId: 257, box: [0, 0, 50, 50], render: { engine: 'fixture', version: '1', ppem: null, hinting: false } };
  const instance = { familyId: 'É', styleId: null, alternate: '𝄞', axes: { wght: 473.5 }, features: { ss01: 1 },
    form: null, script: 'Latn', spacing: null };
  const row = { schema: OBSERVATION_SCHEMA, id, sourceId, release: '1', locator, instance, parts: [], claims: [],
    identity: [{ revision: 1, basis: 'judged', producer: 'fixture', method: 'inspect', methodVersion: '1',
      character: '3', evidence: { occurrenceId: id, partId: null, digest: locator.fileDigest },
      review: { status: 'pending', disputed: false, by: 'fixture', at: '2026-12-22T00:00:00Z', reason: 'await review' } }] };
  const permissions = { store: true, process: true, display: true, redistribute: true };
  const context = {
    vocab, vocabularyVersion: 'terms-1', methods: new Map([['inspect', new Set(['1'])]]),
    pins: new Map([[id, { sourceId, release: '1', locator, instance, glyphCount: 258 }]]),
    sources: new Map([[sourceId, { release: '1', assets: new Map([[locator.fileDigest, permissions]]) }]]),
    previews: new Map([[id, { width: 1, height: 1, digest: await digestOf(rgba),
      evidenceDigest: locator.fileDigest, permissions }]]),
  };
  const { pin, files } = await buildCollection({ id: 'Référence/🌿', version, observations: [row], previews: new Map([[id, rgba]]) }, context);
  const approval = writeCollectionApproval(pin, context);
  const root = join(base, 'library'), key = pin.digest.slice(7);
  const release = join(root, 'packages', key), record = join(root, 'approvals', key + '.json');
  for (const [path, data] of [...files].map(([slot, bytes]) => [join(release, slot), bytes]).concat([[record, approval]])) {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, data);
  }
  return { root, release, record, pin, files, approval, context, row, rgba };
}

export async function projectWith(base, pin) {
  const folder = join(base, 'Fixture.stemma');
  await openHost({ folder, family: 'Fixture' });
  const settings = join(folder, 'settings', 'collections.json');
  await mkdir(dirname(settings), { recursive: true });
  if (pin) await writeFile(settings, JSON.stringify([pin]));
  return { folder, settings };
}

export async function snapshot(folder) {
  const files = [];
  for (const entry of await readdir(folder, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const path = join(entry.parentPath, entry.name);
    files.push([path.slice(folder.length + 1), new Uint8Array(await readFile(path))]);
  }
  return files.sort(([a], [b]) => a.localeCompare(b));
}
