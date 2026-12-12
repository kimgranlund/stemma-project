// A background image: a picture placed behind one master's layer of a glyph, to trace over
// (Glyphs calls it the layer's background image). The layer holds only the placement,
//   layer.backgroundImage = { image: 'sha256:<hex>', x, y, height, opacity }
// in font units: (x, y) is the picture's lower left corner and height its height, so its width
// follows from its own proportions. The bytes live in the project folder at
// attachments/<hex>.<ext>, named by the SHA-256 of the bytes (docs/design/chat-images.md).

export const IMAGE_REF = /^sha256:[0-9a-f]{64}$/;

/** File extensions of the image types the chat accepts, as the project folder names them. */
const IMAGE_EXTS = ['png', 'jpg', 'gif', 'webp'];

/** The hex digest of an image reference, with or without its sha256: prefix; null if it is not one. */
export function imageHash(ref) {
  const s = String(ref ?? '').toLowerCase();
  const hex = s.startsWith('sha256:') ? s.slice(7) : s;
  return /^[0-9a-f]{64}$/.test(hex) ? hex : null;
}

/** Every layer of a glyph: its masters and its smart layers. */
function layersOf(glyph) {
  return [...Object.values(glyph.layers ?? {}), ...Object.values(glyph.smartLayers ?? {}).flat()];
}

/** The hashes of the images a font's layers place behind them, each once. */
export function backgroundImageHashes(font) {
  const out = new Set();
  for (const g of Object.values(font.glyphs ?? {})) {
    for (const l of layersOf(g)) {
      const h = imageHash(l?.backgroundImage?.image);
      if (h) out.add(h);
    }
  }
  return [...out];
}

/** The paths an image with this hash may have in the project folder, one per type. */
export const attachmentCandidates = (hash) => IMAGE_EXTS.map((ext) => `attachments/${hash}.${ext}`);
