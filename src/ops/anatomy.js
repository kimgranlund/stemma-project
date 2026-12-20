// anatomy namespace: tagEndings, a font operation on one glyph's anatomy tags.
//
// Anatomy tags say what a part of a letter is, which geometry alone cannot settle. The agent
// infers stroke endings from the outline (src/measure/anatomy.js endings()) and proposes them;
// the designer confirms them once per glyph. A tag edit is always a proposal only the person
// accepts (src/agent/session.js), so tags on a glyph are confirmed tags.
//
// The tags live on the glyph, not on a layer, because ids match across compatible masters:
//
//   glyph.anatomy = { endings: [{ segment: 's3', nodes: ['n2', 'n3'], part: 'terminal' }] }
//
// saved in the default master's glif lib under com.stemma.anatomy. An empty list means the
// designer confirmed that the glyph has no endings (an o). Selectors read them: find
// 'n >> ending' matches the nodes of tagged endings, and apply serif goes on them.

import { segmentById, localId, glyphNamed } from '../core/model.js';
/** @import { Registry } from '../core/registry.js' */

const PARTS = ['ending', 'terminal', 'serifPart'];

/** @param {Registry} registry */
export function register(registry) {
  registry.define({
    name: 'tagEndings',
    namespace: 'anatomy',
    scope: 'font',
    summary: 'Tag the stroke endings of a glyph (the flat segment where a stroke stops, such as the foot of a stem) by segment id. Replaces the glyph\'s ending tags; an empty list says it has none. Always a proposal the designer confirms.',
    args: {
      type: 'object',
      properties: {
        glyph: { type: 'string', format: 'glyph-name', description: 'The glyph, such as n' },
        endings: {
          type: 'array',
          description: 'Every ending of the glyph: { segment: "s3" } and optionally part: terminal (no serif, the default), serifPart (it already has a drawn serif) or ending',
          items: {
            type: 'object',
            properties: { segment: { type: 'string' }, part: { type: 'string', enum: PARTS } },
            required: ['segment'],
            additionalProperties: false,
          },
        },
      },
      required: ['glyph', 'endings'],
      additionalProperties: false,
    },
    effects: { idempotent: true },
    masters: 'all',
    example: { glyph: 'n', endings: [{ segment: 's3' }, { segment: 's12' }, { segment: 's21' }] },
    run(font, { glyph, endings }, ctx) {
      const g = glyphNamed(font, glyph);
      if (!g) return ctx.fail(`no glyph ${glyph}`);
      const layers = Object.entries(g.layers);
      if (!layers.length) return ctx.fail(`${glyph} has no layers`);
      const seen = new Set();
      /** @type {{ segment: string, nodes?: string[], part?: string }[]} */
      const out = [];
      for (const e of endings) {
        const segment = localId(e.segment);
        if (!segment || !/^s\d+$/.test(segment)) return ctx.fail(`${e.segment} is not a segment id (s plus the number of the node that ends it, such as s3)`);
        if (seen.has(segment)) return ctx.fail(`${segment} is listed twice`);
        seen.add(segment);
        let nodes = null;
        for (const [mid, layer] of layers) {
          const hit = segmentById(layer, segment);
          if (!hit) return ctx.fail(`${glyph} has no segment ${segment} in master ${mid}`);
          if (hit.seg.type !== 'line') return ctx.fail(`${glyph} ${segment} is a curve in master ${mid}; an ending tag goes on a flat segment`);
          nodes ??= [hit.path.points[hit.seg.start].id, hit.path.points[hit.seg.end].id];
        }
        out.push({ segment, nodes: /** @type {string[]} */ (nodes), part: e.part ?? 'terminal' });
      }
      font.glyphs[glyph] = { ...g, anatomy: { ...(g.anatomy ?? {}), endings: out } };
      return { glyph, endings: out.map((e) => e.segment) };
    },
  });
}
