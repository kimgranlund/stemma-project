// One isolated font face for a built binary (issue #86): the exact bytes the
// designer received, loaded under a family name made from their digest, so it
// can never be confused with an installed font or an earlier build. Loading a
// new build releases the face before it; a failed load leaves no face behind
// and reports why. Nothing is installed on the system.
//
//   const slot = createBinaryFaceSlot();                    // FontFace and document.fonts by default
//   const { family } = await slot.load(bytes, 'sha256:…');  // use family in CSS or SVG font-family
//   slot.release();

export function createBinaryFaceSlot({ FontFaceClass = globalThis.FontFace, fontSet = globalThis.document?.fonts } = {}) {
  let current = null; // { face, family, digest }

  function release() {
    if (current) fontSet?.delete(current.face);
    current = null;
  }

  return {
    /** Load bytes as a fresh face; the previous one is released first, whether or not this load succeeds. */
    async load(bytes, digest) {
      if (!FontFaceClass || !fontSet) throw new Error('This browser cannot load a font from bytes (no FontFace).');
      release();
      const family = `stemma-build-${String(digest).replace(/^sha256:/, '').slice(0, 16)}`;
      const face = new FontFaceClass(family, bytes);
      try {
        await face.load();
      } catch (err) {
        return { family: null, digest, error: `The build ${digest} did not load as a font: ${err?.message ?? err}` };
      }
      fontSet.add(face);
      current = { face, family, digest };
      return { family, digest };
    },
    release,
    get current() { return current && { family: current.family, digest: current.digest }; },
  };
}
