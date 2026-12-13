// A background image: a picture placed behind one master's layer of a glyph, to trace over
// (Glyphs calls it the layer's background image). The layer holds only the placement,
//   layer.backgroundImage = { image: 'sha256:<hex>', x, y, height, opacity }
// in font units: (x, y) is the picture's lower left corner and height its height, so its width
// follows from its own proportions. The bytes live in the project folder at
// attachments/<hex>.<ext>, named by the SHA-256 of the bytes (docs/design/chat-images.md).

/** @import { Glyph, Font, Layer } from './types.js' */
/** A background image's placement, in font units. @typedef {{ image: string, x: number, y: number, height: number, opacity: number }} Placement */

export const IMAGE_REF = /^sha256:[0-9a-f]{64}$/;

/** File extensions of the image types the chat accepts, as the project folder names them. */
const IMAGE_EXTS = ['png', 'jpg', 'gif', 'webp'];

/** The hex digest of an image reference, with or without its sha256: prefix; null if it is not one.
 * @param {unknown} ref
 * @returns {string | null}
 */
export function imageHash(ref) {
  const s = String(ref ?? '').toLowerCase();
  const hex = s.startsWith('sha256:') ? s.slice(7) : s;
  return /^[0-9a-f]{64}$/.test(hex) ? hex : null;
}

/**
 * A placement read from a file, checked: { image, x, y, height, opacity } with a valid reference,
 * finite numbers, a positive height and an opacity from 0.05 to 1; null when it is anything else.
 * Nothing from a file reaches the stage unchecked.
 * @param {any} v
 * @returns {Placement | null}
 */
export function checkedPlacement(v) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const hex = typeof v.image === 'string' && IMAGE_REF.test(v.image.toLowerCase()) ? v.image.toLowerCase() : null;
  /** @param {string} k @returns {number | null} */
  const num = (k) => (typeof v[k] === 'number' && Number.isFinite(v[k]) ? v[k] : null);
  const [x, y, height, opacity] = ['x', 'y', 'height', 'opacity'].map(num);
  if (!hex || x === null || y === null || height === null || !(height > 0) || opacity === null) return null;
  return { image: hex, x, y, height, opacity: Math.min(1, Math.max(0.05, opacity)) };
}

/**
 * Every layer of a glyph: its masters and its smart layers.
 * @param {Glyph} glyph
 * @returns {Layer[]}
 */
function layersOf(glyph) {
  return [...Object.values(glyph.layers ?? {}), ...Object.values(glyph.smartLayers ?? {}).flat()];
}

/** The hashes of the images a font's layers place behind them, each once.
 * @param {Font} font
 * @returns {string[]}
 */
export function backgroundImageHashes(font) {
  /** @type {Set<string>} */
  const out = new Set();
  for (const g of Object.values(font.glyphs ?? {})) {
    for (const l of layersOf(g)) {
      const h = imageHash(l?.backgroundImage?.image);
      if (h) out.add(h);
    }
  }
  return [...out];
}

/**
 * The paths an image with this hash may have in the project folder, one per type.
 * @param {string} hash
 */
export const attachmentCandidates = (hash) => IMAGE_EXTS.map((ext) => `attachments/${hash}.${ext}`);
