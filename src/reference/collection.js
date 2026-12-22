// Build an immutable numeral collection and verify a complete package before installation
// (#790, docs/design/ornamental-numerals.md). A manifest cannot grant itself permissions
// or certify its own coverage. Rebuild it from the host's pins and the checked observations.
import { canonicalJSON, digestOf } from '../core/digest.js';
import { checkObservations, confirmedDetail, OBSERVATION_SCHEMA } from './observation.js';

/**
 * @typedef {{ store: boolean, process: boolean, display: boolean, redistribute: boolean }} Permissions
 * @typedef {{ release: string | null, assets: ReadonlyMap<string, Permissions> }} Source
 * @typedef {{ digest: string, width: number, height: number, evidenceDigest: string, permissions: Permissions }} Preview
 * @typedef {Parameters<typeof checkObservations>[1] & { vocabularyVersion: string,
 *   methods: ReadonlyMap<string, ReadonlySet<string>>, sources: ReadonlyMap<string, Source>,
 *   previews?: ReadonlyMap<string, Preview> }} CollectionContext
 * @typedef {{ id: string, version: string, digest: string }} CollectionPin
 * @typedef {Map<string, Uint8Array>} CollectionFiles
 */

export const COLLECTION_LIMITS = Object.freeze({
  observations: 2048, observationBytes: 128 * 1024, bytes: 16 * 1024 * 1024, pixels: 2 ** 21, depth: 16,
});
const limits = COLLECTION_LIMITS;
const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });
const manifestPath = 'manifest.json';
/** @param {number} i */
const rowPath = i => `observations/${i}.json`;
/** @param {number} i */
const previewPath = i => `previews/${i}.rgba`;

/** @param {number} n @param {keyof typeof limits} key */
function bound(n, key) {
  if (!Number.isSafeInteger(n) || n < 0 || n > limits[key]) throw new Error(`collection ${key} must not exceed ${limits[key]}`);
}

/** @param {any} value @param {number} [depth] */
function checkDepth(value, depth = 0) {
  bound(depth, 'depth');
  if (value && typeof value === 'object') for (const v of Object.values(value)) checkDepth(v, depth + 1);
}

/** @param {string} value @param {string} field */
function requireName(value, field) {
  if (typeof value !== 'string' || !value.trim()) throw new Error(`collection ${field} needs a nonblank identifier`);
}

/** @param {Permissions | undefined} p @param {string} id */
function permissions(p, id) {
  if (!p || ![p.store, p.process, p.display, p.redistribute].every(v => typeof v === 'boolean')) {
    throw new Error(`${id} needs explicit store, process, display and redistribute permissions`);
  }
  return { store: p.store, process: p.process, display: p.display, redistribute: p.redistribute };
}

/** @param {any} row @param {Uint8Array} rgba @param {Preview | undefined} grant @param {number} pixels */
function checkPreview(row, rgba, grant, pixels) {
  if (!grant || grant.evidenceDigest !== (row.locator.recordDigest ?? row.locator.fileDigest)) {
    throw new Error(`preview ${row.id} needs approval for this source revision`);
  }
  const rights = permissions(grant.permissions, row.id);
  if (!rights.store || !rights.process || !rights.redistribute) throw new Error(`preview ${row.id} lacks permission to store, process or redistribute`);
  const { width, height, digest } = grant;
  if (![width, height].every(n => Number.isSafeInteger(n) && n > 0)) throw new Error(`preview ${row.id} needs positive integer dimensions`);
  bound(pixels + width * height, 'pixels');
  if (!(rgba instanceof Uint8Array) || rgba.length !== 4 * width * height) throw new Error(`preview ${row.id} needs four RGBA bytes per pixel`);
  return { width, height, digest, permissions: rights };
}

// The four pilot facets overlap. A swash terminal counts as both ending and extension.
export const facets = {
  ending: ['anatomy:terminal', 'specimen:terminal-shape'],
  curl: ['specimen:terminal-curl'],
  extension: ['specimen:swash'],
  interior: ['specimen:observed-inline', 'specimen:line-fill'],
};

/** @param {any[]} rows @param {CollectionContext['vocab']} vocab */
function coverage(rows, vocab) {
  /** @type {Record<string, { count: number, traits: Record<string, number>, facets: Record<string, number> }>} */
  const digits = Object.fromEntries([...'0123456789'].map(d => [d, { count: 0, traits: {}, facets: {} }]));
  for (const row of rows) {
    const digit = row.identity.at(-1).character;
    if (!confirmedDetail(row, digit)) continue;
    const bucket = digits[digit];
    bucket.count++;
    // One occurrence can carry the same trait at both ends.
    const counted = new Set();
    for (const claim of row.claims) {
      const { concept, partId } = claim;
      if (counted.has(concept) || !confirmedDetail({ identity: row.identity, claims: [claim] }, digit, partId, [concept])) continue;
      counted.add(concept);
      bucket.traits[concept] = (bucket.traits[concept] ?? 0) + 1;
    }
    for (const [name, roots] of Object.entries(facets)) {
      if ([...counted].some(id => roots.some(root => vocab.isA(id, root)))) {
        bucket.facets[name] = (bucket.facets[name] ?? 0) + 1;
      }
    }
  }
  return digits;
}

/** @param {string} a @param {string} b */
const compare = (a, b) => a < b ? -1 : a > b ? 1 : 0;
/** @param {{id: string}} a @param {{id: string}} b */
const byId = (a, b) => compare(a.id, b.id);

/** @param {any[]} rows @param {CollectionContext} context */
function references(rows, context) {
  const sources = new Map();
  const methods = new Set();
  for (const row of rows) {
    const { sourceId: id, release, locator } = row;
    const digest = locator.imageHash ?? locator.fileDigest;
    const source = context.sources.get(id);
    if (!source || source.release !== release || !source.assets.has(digest)) {
      throw new Error(`source ${id} needs an approved release and original digest`);
    }
    const key = JSON.stringify([id, digest]);
    sources.set(key, { id, release, digest, permissions: permissions(source.assets.get(digest), id) });
    for (const history of [row.identity, ...row.claims.map((/** @type {any} */ c) => c.history)]) {
      for (const { method, methodVersion } of history) {
        if (!context.methods.get(method)?.has(methodVersion)) throw new Error(`method ${method} needs a supported version, got ${methodVersion}`);
        methods.add(JSON.stringify([method, methodVersion]));
      }
    }
  }
  return { sources: [...sources.keys()].sort().map(k => sources.get(k)), methods: [...methods].sort().map(k => JSON.parse(k)) };
}

/**
 * Build from trusted, in-memory JSON rows. Paths are slots in canonical order, never ids.
 * History order matters. The source records, fonts and permission decisions stay with the host.
 * @param {{id: string, version: string, observations: any[], previews?: ReadonlyMap<string, Uint8Array>}} input
 * @param {CollectionContext} context
 * @returns {Promise<{pin: CollectionPin, files: CollectionFiles}>}
 */
export async function buildCollection({ id, version, observations, previews = new Map() }, context) {
  requireName(id, 'id');
  requireName(version, 'version');
  requireName(context.vocabularyVersion, 'vocabularyVersion');
  if (!Array.isArray(observations) || !observations.length) throw new Error('collection needs at least one observation');
  bound(observations.length, 'observations');
  for (const row of observations) checkDepth(row);
  const errors = checkObservations(observations, context);
  if (errors.length) throw new Error(errors.join('\n'));

  const rows = observations.slice().sort(byId);
  const files = new Map();
  let bytes = 0, pixels = 0, included = 0;
  // Snapshot all inputs and check the entire budget before yielding for the first hash.
  const entries = rows.map((row, i) => {
    const path = rowPath(i);
    const parts = row.parts.slice().sort(byId);
    const claims = row.claims.slice().sort((/** @type {any} */ a, /** @type {any} */ b) =>
      compare(a.partId ?? '', b.partId ?? '') || compare(a.concept, b.concept));
    const data = encoder.encode(canonicalJSON({ ...row, parts, claims }));
    bound(data.length, 'observationBytes');
    bound(bytes += data.length, 'bytes');
    files.set(path, data);
    const rgba = previews.get(row.id);
    let preview = null;
    if (rgba !== undefined) {
      const grant = checkPreview(row, rgba, context.previews?.get(row.id), pixels);
      pixels += grant.width * grant.height;
      bound(bytes += rgba.length, 'bytes');
      preview = { path: previewPath(i), ...grant };
      files.set(preview.path, new Uint8Array(rgba));
      included++;
    }
    return { id: row.id, sourceId: row.sourceId, path, digest: '', preview };
  });
  if (included !== previews.size) throw new Error('each preview must name one included observation');
  const manifest = { schema: 'numeral-collection/1', id, version, observationSchema: OBSERVATION_SCHEMA,
    vocabularyVersion: context.vocabularyVersion, indexFormat: 'numeral-index/1',
    ...references(rows, context), coverage: coverage(rows, context.vocab), observations: entries };
  for (const entry of entries) {
    entry.digest = await digestOf(files.get(entry.path));
    if (entry.preview && entry.preview.digest !== await digestOf(files.get(entry.preview.path))) {
      throw new Error(`preview ${entry.id} digest differs from its approval`);
    }
  }
  const data = encoder.encode(canonicalJSON(manifest));
  bound(bytes + data.length, 'bytes');
  files.set(manifestPath, data);
  return { pin: { id, version, digest: await digestOf(data) }, files };
}

/**
 * Validate untrusted files as one revision. Never interpret paths or trust the manifest
 * as input. Return only a freshly rebuilt package on success, leaving activation to storage.
 * @param {ReadonlyMap<string, Uint8Array>} files
 * @param {CollectionPin} pin
 * @param {CollectionContext} context
 * @returns {Promise<{pin: CollectionPin, files: CollectionFiles}>}
 */
export async function validateCollection(files, pin, context) {
  if (!files.has(manifestPath)) throw new Error('collection needs manifest.json');
  if (files.size > 1 + 2 * limits.observations) throw new Error('collection has too many files for its observation limit');
  let bytes = 0, count = 0;
  for (const [path, data] of files) {
    if (!(data instanceof Uint8Array)) throw new Error('collection files must contain bytes');
    bound(bytes += data.length, 'bytes');
    if (path === manifestPath) continue;
    if (typeof path !== 'string' || !/^(observations\/(0|[1-9]\d{0,3})\.json|previews\/(0|[1-9]\d{0,3})\.rgba)$/.test(path)) {
      throw new Error('collection path must be a numbered observation or preview');
    }
    if (path.startsWith('observations/')) {
      bound(++count, 'observations');
      bound(data.length, 'observationBytes');
    }
  }
  // Keep a private snapshot through the async digest checks, including Buffer inputs.
  files = new Map([...files].map(([path, data]) => [path, new Uint8Array(data)]));
  const observations = [], previews = new Map();
  for (let i = 0; i < count; i++) {
    const data = files.get(rowPath(i));
    if (!data) throw new Error(`missing ${rowPath(i)} in collection`);
    const row = JSON.parse(decoder.decode(data));
    observations.push(row);
    const preview = files.get(previewPath(i));
    if (preview) previews.set(row?.id, preview);
  }
  if (files.size !== 1 + count + previews.size) throw new Error('unmatched preview path in collection');
  const expected = pin.digest;
  const result = await buildCollection({ id: pin.id, version: pin.version, observations, previews }, context);
  if (result.pin.digest !== expected) throw new Error('collection digest differs from the requested pin');
  for (const [path, data] of result.files) {
    const actual = files.get(path);
    if (!actual || data.length !== actual.length || data.some((b, i) => b !== actual[i])) {
      throw new Error(`${path} differs from the canonical collection`);
    }
  }
  return result;
}
