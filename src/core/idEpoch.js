// The mark of a layer whose point ids came to name other points (#65), and the form of it that files and proposals keep (#1034).
// renamePoints and setLayerFrom set layer.idEpoch; an open proposal made under another mark is refused, since its steps
// would land on other points.
//
//   r…, t…        ids were renamed, or a transfer brought other ids: saved as it is
//   s…~r…, s…~    a transfer brought other points under the ids there were, which only its own session refuses for:
//                 what is saved is the mark it follows, after the ~, or nothing

/** @import { Glyph, Layer } from './types.js' */

/** A short hash of a text, the same on every computer (FNV-1a, 32 bits), so a replay gives the same mark (rule C3). @param {string} text */
function fnv1a(text) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193) >>> 0;
  return h.toString(36);
}

/** The key of a layer's lib that keeps its mark. */
export const EPOCH_KEY = 'com.stemma.idEpoch';

/** Whether a value read from a file or a record is a mark one of the two operations set. @param {unknown} v @returns {v is string} */
export const isSavedEpoch = (v) => typeof v === 'string' && /^[rt][0-9a-z]{1,7}$/.test(v);

/** The part of a layer's mark that is saved, if any. A damaged record can bring one that is not text. @param {unknown} mark */
export const savedEpoch = (mark) => { const v = typeof mark === 'string' && mark.startsWith('s') ? mark.slice(mark.indexOf('~') + 1) : mark; return isSavedEpoch(v) ? v : undefined; };

/** The mark after a rename. @param {string | undefined} mark the one before @param {string} map the ids renamed */
export const epochOfRename = (mark, map) => `r${fnv1a(`${mark ?? ''}|${map}`)}`;

/** The mark after a transfer: from what the layer had to what it has. @param {string | undefined} mark @param {boolean} sameIds @param {string} change */
export const epochOfTransfer = (mark, sameIds, change) => (sameIds ? `s${fnv1a(`${mark ?? ''}|${change}`)}~${savedEpoch(mark) ?? ''}` : `t${fnv1a(`${mark ?? ''}|${change}`)}`);

/** Every layer of a glyph through fn; the glyph as it is otherwise. @param {any} g @param {(l: any) => any} fn */
const eachLayer = (g, fn) => {
  const all = (/** @type {Record<string, any>} */ o) => Object.fromEntries(Object.entries(o).map(([k, l]) => [k, Array.isArray(l) ? l.map(fn) : fn(l)]));
  return { ...g, layers: all(g.layers), ...(g.intermediates ? { intermediates: all(g.intermediates) } : {}), ...(g.smartLayers ? { smartLayers: all(g.smartLayers) } : {}) };
};

/** A glyph with its marks as its files have them, in each layer's lib: an earlier Stemma reads and keeps them there. @param {Glyph} g @returns {any} */
export const glyphAsSaved = (g) => eachLayer(g, ({ idEpoch, ...l }) => {
  const mark = savedEpoch(idEpoch);
  return mark ? { ...l, lib: { ...l.lib, [EPOCH_KEY]: mark } } : l;
});

/** glyphAsSaved turned back, as a file's layer is read. @param {any} g @returns {Glyph} */
export const glyphFromSaved = (g) => eachLayer(g, (l) => {
  if (!isSavedEpoch(l.lib?.[EPOCH_KEY])) return l;
  const { [EPOCH_KEY]: idEpoch, ...lib } = l.lib, { lib: _, ...rest } = l;
  return { ...rest, ...(Object.keys(lib).length ? { lib } : {}), idEpoch };
});
