// The SHA-256 of some bytes, as 'sha256:<64 hex>', through Web Crypto, so it runs
// in the page, a worker and Node 22. Names a built font by its exact bytes (issue #86).

export async function digestOf(bytes) {
  const d = new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256', bytes));
  return `sha256:${[...d].map((b) => b.toString(16).padStart(2, '0')).join('')}`;
}
