// The render tool: a picture of a glyph for an MCP host, which has no canvas to look at
// (docs/design/agent-tool-api.md, "Doors"; issue #362). Read-only: it draws what the font draws in one
// master (live treatments and components drawn in) as a PNG, or a proposal's before, after and difference
// side by side, so the host's model or its person can judge a proposal before the designer accepts it.
//
//   const render = createRenderTool();
//   createMcpServer({ session, tools, extraTools: [render] })
//   await render.run(session, { glyph: 'n', master: 'Bold', size: 256 })
//     -> [{ type: 'text', text: '{"glyph":"n",…}' }, { type: 'image', source: { type: 'base64', media_type: 'image/png', data } }]
//
// It is an MCP tool only, not a model tool: the chat's model sees the canvas through its own tools, and
// its tool list changes only with a recorded run that says a change helps (rubric X10).

import { masterById, splitTarget } from '../core/model.js';
import { renderOutlines, PICTURE_SIZE, CHANGE_LEGEND } from '../reference/index.js';
import { toBase64 } from '../agent/images.js';

const DESCRIPTION = `A picture of one glyph in one master, as a PNG image: black ink on white, as the font draws it (live treatments and components drawn in), with grey lines for the baseline, the x-height, the cap height and the two sides of the advance width. With a proposal it shows three panels, left to right: the glyph before, after, and the difference (${CHANGE_LEGEND}). The text beside the image says how pixels map to font units. Use it to look at a shape or to judge a proposal before the designer accepts it. Effect: read-only.`;

const INPUT_SCHEMA = Object.freeze({
  type: 'object',
  properties: {
    glyph: { type: 'string', description: 'The glyph name. Default: the glyph in view, or with a proposal the first glyph it changes.' },
    master: { type: 'string', description: 'A master by name or id. Default: the master in view.' },
    size: { type: 'integer', minimum: PICTURE_SIZE.min, maximum: PICTURE_SIZE.max, description: `The picture's height in pixels. Default ${PICTURE_SIZE.default}.` },
    proposal: { type: 'string', description: 'An open proposal, as $p1: draw the glyph before and after it, and the difference.' },
  },
  additionalProperties: false,
});

const round = (/** @type {number} */ v, places = 3) => Math.round(v * 10 ** places) / 10 ** places;

/**
 * The render tool, in the shape createMcpServer takes as an extra tool.
 * @returns {import('./mcp.js').ExtraTool}
 */
export function createRenderTool() {
  return {
    name: 'render',
    description: DESCRIPTION,
    inputSchema: INPUT_SCHEMA,
    effect: 'read-only',
    /** @param {any} session @param {any} input */
    async run(session, input = {}) {
      const unknown = Object.keys(input).filter((k) => !Object.hasOwn(INPUT_SCHEMA.properties, k));
      if (unknown.length) throw new Error(`render: no argument ${unknown.join(', ')}; it takes ${Object.keys(INPUT_SCHEMA.properties).join(', ')}.`);
      for (const k of ['glyph', 'master', 'proposal']) if (input[k] !== undefined && (typeof input[k] !== 'string' || !input[k])) throw new Error(`render: ${k} is a name, as a string.`);
      const size = input.size ?? PICTURE_SIZE.default;
      if (!Number.isInteger(size) || size < PICTURE_SIZE.min || size > PICTURE_SIZE.max) throw new Error(`render: size is the picture's height in pixels, a whole number from ${PICTURE_SIZE.min} to ${PICTURE_SIZE.max}, not ${JSON.stringify(input.size)}.`);
      const s = session.state, font = session.font;
      const master = masterById(font, input.master ?? splitTarget(s.master)[0]);
      if (!master) throw new Error(`render: no master ${input.master}. Masters: ${font.masters.map((/** @type {any} */ m) => m.name).join(', ')}.`);

      /** @type {any} */
      let proposal = null;
      if (input.proposal !== undefined) {
        proposal = s.proposals.get(input.proposal) ?? s.proposals.get(`$${input.proposal}`);
        const open = [...s.proposals.keys()];
        if (!proposal) throw new Error(`render: ${s.exports.has(input.proposal) ? `${input.proposal} is an export proposal, which changes no glyph` : `no open proposal ${input.proposal}`}. Open proposals that change glyphs: ${open.join(', ') || 'none'}.`);
      }
      const changed = proposal ? Object.keys(proposal.after) : [];
      const glyph = input.glyph ?? (proposal ? changed[0] : s.glyph);
      if (proposal && !changed.includes(glyph)) throw new Error(`render: ${proposal.id} does not change ${glyph ?? 'any glyph'}. It changes ${changed.join(', ') || 'no glyph (font data only)'}.`);
      if (!proposal && !font.glyphs[glyph]) throw new Error(`render: no glyph ${glyph}.`);

      /** What a glyph draws in the master: its paths, or null when it has no layer there (or is not in the font). */
      const drawn = (/** @type {any} */ g) => {
        const layer = g?.layers?.[master.id];
        return layer ? { paths: session.live(layer, master.id).layer.paths, width: layer.width ?? 0 } : null;
      };
      const sides = proposal ? [drawn(proposal.before?.[glyph]), drawn(proposal.after[glyph])] : [drawn(font.glyphs[glyph])];
      if (sides.every((x) => !x)) throw new Error(`render: ${glyph} has no layer in ${master.name}.`);
      const widths = sides.filter(Boolean).map((x) => /** @type {{ width: number }} */ (x).width);
      const m = master.metrics ?? {};
      const picture = await renderOutlines({
        outlines: sides.map((x) => x?.paths ?? null),
        box: { xMin: Math.min(0, ...widths), xMax: Math.max(0, ...widths), yMin: Math.min(0, m.descender ?? 0), yMax: Math.max(m.ascender ?? 0, m.capHeight ?? 0, m.xHeight ?? 0) },
        size,
        guides: { xs: [0, ...new Set(widths)], ys: [0, m.xHeight, m.capHeight].filter((v) => typeof v === 'number') },
      });
      const f = picture.frame;
      const filled = sides.map((x) => (x?.paths ?? []).filter((/** @type {any} */ p) => p.closed).length);
      const text = {
        glyph, master: master.name, ...(proposal ? { proposal: proposal.id } : {}),
        image: { width: picture.width, height: picture.height, type: 'image/png' },
        panels: picture.panels,
        // One panel's grid, so a pixel can be read as a font unit and back; every panel has the same one.
        panel: { width: f.width, height: f.height, gap: picture.gap, unitsPerPixel: round(f.unitsPerPixel), left: round(f.left, 1), top: round(f.top, 1) },
        advanceWidth: proposal && widths.length === 2 && widths[0] !== widths[1] ? { before: widths[0], after: widths[1] } : widths[0],
        shows: `black: ink; grey lines: baseline, x-height, cap height, x = 0 and the advance width. Pixel (c, r) of a panel is font unit (left + c × unitsPerPixel, top − r × unitsPerPixel).${proposal ? ` Difference: ${CHANGE_LEGEND}.` : ''}`,
        ...(filled.every((n) => !n) ? { note: `${glyph} has no closed path in ${master.name}, so nothing is filled.` } : {}),
        ...(proposal && sides.some((x) => !x) ? { note: `${glyph} ${sides[0] ? 'is deleted by' : 'is made by'} ${proposal.id}, so one panel is empty.` } : {}),
      };
      return [
        { type: 'text', text: JSON.stringify(text) },
        { type: 'image', source: { type: 'base64', media_type: 'image/png', data: toBase64(picture.png) } },
      ];
    },
  };
}
