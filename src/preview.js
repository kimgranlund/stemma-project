// Static previews: the same app, published per pull request on a static host
// with no gateway and never a key (scripts/build-preview.mjs writes them). The
// build adds two meta tags to index.html:
//
//   <meta name="stemma-preview" content="preview.json">     the manifest
//   <meta name="stemma-storage-scope" content="pr-12">      where this preview keeps projects
//
// Without them (npm start), previewConfig() is null and nothing changes.

/** { manifest, scope } from the page's meta tags, or null when this is not a preview. */
export function previewConfig(doc = globalThis.document) {
  const manifest = doc?.querySelector?.('meta[name="stemma-preview"]')?.getAttribute('content');
  if (!manifest) return null;
  const scope = doc.querySelector('meta[name="stemma-storage-scope"]')?.getAttribute('content') || null;
  return { manifest, scope };
}

/**
 * Load the manifest: { label, href, ref, sha, model, turns: [url, ...] }.
 * Turn urls are relative to the manifest. Throws with a plain message on failure.
 */
export async function loadPreview(config, fetchImpl = globalThis.fetch, base = globalThis.location?.href) {
  const url = new URL(config.manifest, base);
  const res = await fetchImpl(url);
  if (!res.ok) throw new Error(`The preview manifest ${config.manifest} answered ${res.status}.`);
  const m = await res.json();
  if (!Array.isArray(m.turns) || !m.turns.every((t) => typeof t === 'string')) throw new Error('The preview manifest has no list of turns.');
  return { ...m, turns: m.turns.map((t) => new URL(t, url).href) };
}
