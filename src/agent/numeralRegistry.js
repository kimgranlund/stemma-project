// Session access to pinned numeral collections (#794). Only the host can supply trusted release
// records. A project carries requests for those releases and never grants itself access.
import { ulid } from '../core/ids.js';
import { COLLECTION_LIMITS, validateCollection, extractNumerals } from '../reference/index.js';

/**
 * @typedef {Parameters<typeof validateCollection>[1]} Pin
 * @typedef {Parameters<typeof validateCollection>[2]} Context
 * @typedef {Awaited<ReturnType<typeof validateCollection>>} Package
 * @typedef {{ observations: any[], sources: any[], vocabularyVersion: string }} Manifest
 * @typedef {Package & { manifest: Manifest, assertCurrent?: () => void }} Release
 * @typedef {(pin: Pin) => (Context & { assertCurrent?: () => void }) | null | undefined} Provider
 */

const decode = new TextDecoder();
/** @param {Package} pkg @param {string} path */
function read(pkg, path) {
  return JSON.parse(decode.decode(pkg.files.get(path)));
}

/** @param {Pin} pin */
function checkedPin(pin) {
  if (!pin || Object.keys(pin).length !== 3) throw new Error('Expected only a collection id, version and digest');
  const { id, version, digest } = pin;
  if (![id, version].every(s => typeof s === 'string' && s.trim()) || typeof digest !== 'string' || !/^sha256:[0-9a-f]{64}$/.test(digest)) {
    throw new Error('Expected a collection id, version and SHA-256 digest');
  }
  return Object.freeze({ id, version, digest });
}

// Compare the pinned grants and the latest grants, for the original and this exact derivative.
// An export also returns readable pixels, so display permission is required in both cases.
/** @param {Release} pkg @param {any} entry @param {Context} current @param {'display'|'redistribute'} use */
function permitted(pkg, entry, current, use) {
  const { id, sourceId, preview } = entry;
  const { locator, release } = read(pkg, entry.path);
  const digest = locator.imageHash ?? locator.fileDigest;
  const source = current.sources.get(sourceId);
  const grant = current.previews?.get(id);
  const original = pkg.manifest.sources.find(s => s.id === sourceId && s.digest === digest);
  return source?.release === release && grant && grant.digest === preview.digest
    && grant.width === preview.width && grant.height === preview.height
    && grant.evidenceDigest === (locator.recordDigest ?? locator.fileDigest)
    && [original?.permissions, source?.assets.get(digest), preview.permissions, grant.permissions]
      .every(p => p?.store === true && p.process === true && p.display === true && p[use] === true);
}

/**
 * A load can only publish into the session generation it started in. Pins survive an unavailable
 * installation so an unrelated save cannot advance a project to a different release.
 * @param {any} state @param {(why: string) => void} emit
 */
export function createNumeralRegistry(state, emit) {
  /** @type {any} */
  let store;
  /** @type {Provider} */
  let provider = () => null;
  /** @type {Map<string, Pin>} */
  let pins = new Map();
  /** @type {Map<string, Release>} */
  let active = new Map();
  const session = ulid();
  // Replacing the private records resets their revision to zero. Give each map its own generation
  // without keeping a prior project's records alive.
  const generations = new WeakMap();
  function cursorScope() {
    const records = state.references ?? state;
    if (!generations.has(records)) generations.set(records, ulid());
    return [session, project, request, revision, generations.get(records), state.referencesRev].join('/');
  }
  let project = 0, request = 0, revision = 0, saved = 0;

  /** @param {Pin} pin */
  function approvals(pin) {
    const context = provider(pin);
    if (!context) throw new Error('No trusted approval for this collection pin');
    return context;
  }

  /** @param {Pin} pin */
  async function load(pin) {
    try {
      const context = approvals(pin);
      const files = await store.readCollection({ digest: pin.digest, limits: COLLECTION_LIMITS });
      if (!files.size) throw new Error('Missing installation');
      const pkg = await validateCollection(files, pin, context).catch(() => {
        throw new Error('Changed or invalid collection. Reinstall the exact approved release.');
      });
      context.assertCurrent?.();
      return { ...pkg, pin, assertCurrent: context.assertCurrent, manifest: /** @type {Manifest} */ (read(pkg, 'manifest.json')) };
    } catch (err) {
      throw new Error(`Collection ${pin.digest}: ${String(err)}`);
    }
  }

  /** @param {Pin} pin */
  function resolve(pin) {
    const pkg = active.get(pin.id);
    if (!pkg || pkg.pin.digest !== pin.digest || pkg.pin.version !== pin.version) throw new Error('Collection pin is unavailable or stale');
    pkg.assertCurrent?.();
    return pkg;
  }

  return {
    /** @param {any} storage @param {Provider} [context] */
    connect(storage, context = () => null) { store = storage; provider = context; },
    reset() {
      project++;
      request++;
      active.clear();
      pins.clear();
      saved = ++revision;
    },
    get cursorScope() { return cursorScope(); },
    /** @param {string} scope */
    assertCursor(scope) {
      if (scope !== cursorScope()) throw new Error('Stale reference cursor. Repeat the query.');
      for (const pkg of active.values()) pkg.assertCurrent?.();
    },
    get project() { return project; },
    get dirty() { return revision !== saved; },
    get revision() { return revision; },
    get pins() { return [...pins.values()]; },
    /** @param {number} written */
    saved(written) { if (written === revision) saved = written; },

    /** @param {Pin[]} wanted */
    async restore(wanted) {
      const ticket = ++request;
      active.clear();
      if (!Array.isArray(wanted)) throw new Error('Expected a list of collection pins');
      const next = new Map(wanted.map(checkedPin).map(pin => [pin.id, pin]));
      if (next.size !== wanted.length) throw new Error('Duplicate collection id');
      pins = next;
      const ready = new Map();
      const problems = [];
      for (const pin of pins.values()) {
        try { ready.set(pin.id, await load(pin)); }
        catch (error) { problems.push(String(error)); }
        if (ticket !== request) return;
      }
      active = ready;
      if (problems.length) throw new Error(problems.join('\n'));
    },

    /** A failed update leaves the previous release and its project pin intact. @param {Package} input */
    async install(input) {
      const ticket = ++request;
      const pin = checkedPin(input.pin);
      const context = approvals(pin);
      const pkg = await validateCollection(input.files, pin, context);
      context.assertCurrent?.();
      if (ticket !== request) throw new Error('Superseded collection install');
      await store.writeCollection({ digest: pin.digest, files: pkg.files });
      const verified = await load(pin);
      if (ticket !== request) throw new Error('Superseded collection install');
      active.set(pin.id, verified);
      pins.set(pin.id, pin);
      revision++;
      emit('references');
      return pin;
    },

    /** @param {Pin} pin */
    vocabularyVersion(pin) { return resolve(pin).manifest.vocabularyVersion; },
    /** @param {Pin} pin */
    observations(pin) {
      const pkg = resolve(pin);
      return pkg.manifest.observations.map(entry => read(pkg, entry.path));
    },
    /** @param {Pin} pin @param {string} id */
    preview(pin, id) {
      const pkg = resolve(pin);
      const entry = pkg.manifest.observations.find(e => e.id === id);
      if (!entry?.preview || !permitted(pkg, entry, approvals(pkg.pin), 'display')) return null;
      const { path, width, height } = entry.preview;
      return { width, height, rgba: pkg.files.get(path)?.slice() };
    },
    /** @param {Pin} pin */
    exportCollection(pin) {
      const pkg = resolve(pin);
      const current = approvals(pkg.pin);
      for (const entry of pkg.manifest.observations) {
        if (entry.preview && !permitted(pkg, entry, current, 'redistribute')) throw new Error('Redistribution denied for this preview');
      }
      return structuredClone(pkg.files);
    },

    // No cache or packaging path for project images, observations or derived crops.
    /** @param {string} id @param {Parameters<typeof extractNumerals>[1]} options */
    async derive(id, options) {
      const { references, referencesRev } = state;
      const record = references.get(id);
      if (!record) throw new Error('Missing project reference');
      const result = await extractNumerals(record, options);
      if (references !== state.references || referencesRev !== state.referencesRev || record !== references.get(id)) {
        throw new Error('Stale project reference');
      }
      return result;
    },
  };
}
