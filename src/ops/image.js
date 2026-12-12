// image namespace: addImage, setImage, deleteImage.
//
// A background image to trace over: a picture the chat received, placed behind one master's
// layer of a glyph (src/core/backgroundImage.js). The layer keeps only the placement, by the
// image's hash; the bytes are in the project's attachments/ folder. Nothing here touches the
// outline, and each master has its own placement, as each master is drawn on its own.

import { IMAGE_REF } from '../core/backgroundImage.js';
import { masterById } from '../core/model.js';
/** @import { Registry } from '../core/registry.js' */
/** @import { Layer } from '../core/types.js' */

const REF = { type: 'string', description: 'The image, by the SHA-256 of its bytes: sha256: and 64 hex digits, as the chat names it' };
const PLACE = {
  x: { type: 'number', description: 'Left edge of the image in font units' },
  y: { type: 'number', description: 'Bottom edge of the image in font units' },
  height: { type: 'number', minimum: 1, description: 'Height of the image in font units; its width follows from its proportions' },
  opacity: { type: 'number', minimum: 0.05, maximum: 1, description: 'How strongly it shows, 0.05 to 1' },
};

/** Where an image goes when nothing says: from the descender to the ascender, at the origin, half strength. */
/** @param {Layer} layer @param {any} font the font, or { masters: [] } when the step has none */
function defaultPlacement(layer, font) {
  const m = masterById(font ?? { masters: [] }, layer.masterId)?.metrics ?? {};
  const bottom = m.descender ?? -250;
  const top = m.ascender ?? 750;
  return { x: 0, y: bottom, height: top > bottom ? top - bottom : 1000, opacity: 0.5 };
}

/** @param {Registry} registry */
export function register(registry) {
  registry.define({
    name: 'addImage',
    namespace: 'image',
    summary: 'Place an image from the chat behind this master\'s layer of the glyph, to trace over. Only this master: place it in another master too only when asked. By default it runs from the descender to the ascender, from x 0, at half strength. It replaces any image the layer had.',
    args: { type: 'object', properties: { image: REF, ...PLACE }, required: ['image'], additionalProperties: false },
    inverse: 'deleteImage',
    masters: 'local',
    example: { image: `sha256:${'0'.repeat(64)}`, height: 700 },
    run(layer, { image, ...place }, ctx) {
      if (!IMAGE_REF.test(image.toLowerCase())) return ctx.fail(`image must be sha256: and 64 hex digits, as the chat names an image it was sent; got ${image}`);
      const before = layer.backgroundImage ?? null;
      const next = { image: image.toLowerCase(), ...defaultPlacement(layer, ctx.env?.font), ...place };
      layer.backgroundImage = next;
      return { image: next.image, placement: next, replaced: before?.image ?? null };
    },
  });

  registry.define({
    name: 'setImage',
    namespace: 'image',
    summary: 'Move, size or fade the background image of this master\'s layer: x and y are its lower left corner, height its height in font units, opacity 0.05 to 1.',
    args: { type: 'object', properties: PLACE, additionalProperties: false },
    effects: { idempotent: true },
    masters: 'local',
    example: { x: 40, y: -20, height: 760, opacity: 0.3 },
    run(layer, place, ctx) {
      const before = layer.backgroundImage;
      if (!before) return ctx.fail(`${layer.glyph} has no background image in this master; place one with addImage`);
      if (!Object.keys(place).length) return ctx.fail('give x, y, height or opacity');
      layer.backgroundImage = { ...before, ...place };
      return { placement: layer.backgroundImage, before };
    },
  });

  registry.define({
    name: 'deleteImage',
    namespace: 'image',
    summary: 'Take the background image off this master\'s layer. The image stays in the project and the chat.',
    args: { type: 'object', properties: {}, additionalProperties: false },
    effects: { destructive: true },
    masters: 'local',
    example: {},
    run(layer, _args, ctx) {
      const before = layer.backgroundImage;
      if (!before) return ctx.fail(`${layer.glyph} has no background image in this master`);
      delete layer.backgroundImage;
      return { removed: before.image };
    },
  });
}
