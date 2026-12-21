// A glyph's first master, which the treatments that count from it (the inline, and the flow pattern of fill with
// lines) match every other layer to, so that the glyph's layers interpolate.

/**
 * The glyph's first master's layer, when it is not this one. The layer drawn is the env's (`layer`, such as 'm1~i1'),
 * so an intermediate layer of the first master matches the first too; without it, the layer's own master.
 * @param {any} layer @param {any} env
 */
export function firstLayer(layer, env) {
  const layers = layer && env?.glyphs?.[layer.glyph]?.layers;
  const first = layers ? Object.keys(layers)[0] : null;
  return first && first !== (env?.layer ?? layer.masterId) ? layers[first] : null;
}

/** The layer drawn, by name: its master's, or an intermediate layer's ('Light~i1 ({500})'). @param {any} layer @param {any} env */
export const layerName = (layer, env) => env?.sources?.find((/** @type {any} */ s) => s.target === env.layer)?.name ?? env?.master?.name ?? layer.masterId;
