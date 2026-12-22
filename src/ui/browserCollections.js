// Browser operator interface (#830). Independent approvals live beside the app's other local
// settings. The project, its project id and URLs never select a root or supply a grant.
// WHATWG HTML Living Standard, Web storage, checked 2026-12-22.
// https://html.spec.whatwg.org/multipage/webstorage.html#the-localstorage-attribute
import { ulid } from '../core/ids.js';
import { approvedCollection, collectionKey, collectionProvider } from '../agent/session.js';
import { createStoreClient } from '../store/client.js';

/** @param {string | null} [scope] */
export function browserCollections(scope = null) {
  /** @param {string} hex */
  const key = hex => 'stemma.collection.' + JSON.stringify([scope || null, hex]);
  // A revoke drops the generation as well as its record. Even a late write from another tab to
  // the old generation cannot reinstate it. No storage read until a project asks for a release.
  const collectionContext = collectionProvider(hex => {
    const name = key(hex);
    const generation = localStorage.getItem(name);
    return generation && localStorage.getItem(name + '.' + generation);
  });
  /** @type {ReturnType<typeof createStoreClient> | undefined} */
  let client;
  const store = () => client ??= createStoreClient({ scope });
  /** @param {string} digest */
  function revoke(digest) {
    const name = key(collectionKey(digest));
    const generation = localStorage.getItem(name);
    localStorage.removeItem(name);
    if (generation) localStorage.removeItem(name + '.' + generation);
  }
  return {
    collectionContext, revoke,
    /** @param {Parameters<typeof approvedCollection>[0]} pkg @param {string} approval */
    async install(pkg, approval) {
      const name = key(collectionKey(pkg.pin.digest));
      let generation = localStorage.getItem(name);
      if (!generation) {
        generation = ulid();
        localStorage.setItem(name, generation);
      }
      const assertCurrent = () => {
        if (localStorage.getItem(name) !== generation) throw new Error('Collection installation revoked. Review the grant before retrying.');
      };
      const { pin, files } = await approvedCollection(pkg, approval);
      assertCurrent();
      await store().writeCollection({ digest: pin.digest, files });
      assertCurrent();
      localStorage.setItem(name + '.' + generation, approval);
    },
    /** @param {string} digest */
    async remove(digest) {
      revoke(digest);
      await store().removeCollection({ digest });
    },
  };
}
