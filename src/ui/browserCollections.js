// Browser operator interface (#830). Independent approvals live beside the app's other local
// settings. The project, its project id and URLs never select a root or supply a grant.
// WHATWG HTML Living Standard, Web storage, checked 2026-12-22.
// https://html.spec.whatwg.org/multipage/webstorage.html#the-localstorage-attribute
import { approvedCollection, collectionKey, collectionProvider } from '../agent/session.js';
import { createStoreClient } from '../store/client.js';

/** @param {string | null} [scope] */
export function browserCollections(scope = null) {
  /** @param {string} hex */
  const key = hex => 'stemma.collection.' + JSON.stringify([scope || null, hex]);
  const collectionContext = collectionProvider(hex => localStorage.getItem(key(hex)));
  /** @type {ReturnType<typeof createStoreClient> | undefined} */
  let client;
  const store = () => client ??= createStoreClient({ scope });
  /** @param {string} digest */
  const revoke = digest => localStorage.removeItem(key(collectionKey(digest)));
  return {
    collectionContext, revoke,
    /** @param {Parameters<typeof approvedCollection>[0]} pkg @param {string} approval */
    async install(pkg, approval) {
      const { pin, files } = await approvedCollection(pkg, approval);
      await store().writeCollection({ digest: pin.digest, files });
      localStorage.setItem(key(collectionKey(pin.digest)), approval);
    },
    /** @param {string} digest */
    async remove(digest) {
      revoke(digest);
      await store().removeCollection({ digest });
    },
  };
}
