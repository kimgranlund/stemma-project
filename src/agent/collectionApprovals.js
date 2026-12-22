// Independent operator decisions for an exact collection release (#830). The approval identifies
// occurrences, methods and grants. It supplies no code, paths, vocabulary definitions or query keys.
import { vocab } from '../vocab/index.js';
import { COLLECTION_LIMITS, validateCollection } from '../reference/index.js';

/**
 * @typedef {Parameters<typeof validateCollection>[1]} Pin
 * @typedef {Parameters<typeof validateCollection>[2]} Context
 */

/** @param {string} digest */
export function collectionKey(digest) {
  if (typeof digest !== 'string' || !/^sha256:[0-9a-f]{64}$/.test(digest)) throw new Error('Expected a collection SHA-256 digest');
  return digest.slice(7);
}

/** Encode only the operator's inputs, never the runtime vocabulary. @param {Pin} pin @param {Context} context */
export function writeCollectionApproval({ id, version, digest }, { vocabularyVersion, pins, methods, sources, previews }) {
  collectionKey(digest);
  return JSON.stringify({
    schema: 'collection-approval/1', pin: { id, version, digest }, vocabularyVersion, pins: [...pins],
    methods: [...methods].map(([name, versions]) => [name, [...versions]]),
    sources: [...sources].map(([name, { release, assets }]) => [name, { release, assets: [...assets] }]),
    previews: [...(previews ?? [])],
  });
}

/** @param {string} text @param {Pin} pin @returns {Context} */
export function readCollectionApproval(text, pin) {
  if (text.length > COLLECTION_LIMITS.bytes) throw new Error('Oversized approval');
  const record = JSON.parse(text);
  /** @type {Context} */
  const context = {
    vocab, vocabularyVersion: record.vocabularyVersion, pins: new Map(record.pins),
    methods: new Map(record.methods.map(/** @param {[string, string[]]} pair */ ([name, versions]) => [name, new Set(versions)])),
    sources: new Map(record.sources.map(/** @param {[string, any]} pair */ ([name, { release, assets }]) => [name, { release, assets: new Map(assets) }])),
    previews: new Map(record.previews),
  };
  // Require the operator format byte for byte. This also rejects duplicate keys, ambiguous map
  // entries, an approval for a different id or version, and extra top-level fields.
  if (writeCollectionApproval(pin, context) !== text) throw new Error('Mismatched approval');
  return context;
}

/**
 * Load only on request. Keep the snapshot for comparison with the host's current record, including
 * during asynchronous opens. Never expose host errors, filesystem locations or JSON fragments.
 * @param {(key: string) => string | null} read
 */
export function collectionProvider(read) {
  /** @param {string} key */
  function current(key) {
    try {
      const text = read(key);
      if (text) return text;
    } catch {
      // Storage refusal and a missing approval have the same remedy.
    }
    throw new Error('No trusted approval. Check the host installation and approve this exact release.');
  }
  /** @param {Pin} pin */
  return pin => {
    const key = collectionKey(pin.digest);
    const text = current(key);
    try {
      return { ...readCollectionApproval(text, pin), assertCurrent() {
        if (current(key) !== text) throw new Error('Collection approval changed. Reopen the project.');
      } };
    } catch {
      throw new Error('Invalid collection approval. Install the operator record for this exact release.');
    }
  };
}

/** @param {Awaited<ReturnType<typeof validateCollection>>} pkg @param {string} approval */
export async function approvedCollection({ pin, files }, approval) {
  const context = collectionProvider(() => approval)(pin);
  return validateCollection(files, pin, context);
}
