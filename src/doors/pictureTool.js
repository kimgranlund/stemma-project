// The picture tool: a picture of a glyph for an MCP host, which has no canvas to look at
// (docs/design/agent-tool-api.md, "Doors"; issue #362). Read-only: it draws what the font draws in one
// master (live treatments and components drawn in) as a PNG, or a proposal's before, after and difference
// side by side, so the host's model or its person can judge a proposal before the designer accepts it.
//
//   const picture = createPictureTool();
//   createMcpServer({ session, tools, extraTools: [picture] })
//   await picture.run(session, { glyph: 'n', master: 'Bold', size: 256 })
//     -> [{ type: 'text', text: '{"glyph":"n",…}' }, { type: 'image', source: { type: 'base64', media_type: 'image/png', data } }]
//
// It is an MCP tool only, not a model tool: the chat's model sees the canvas through its own tools, and
// its tool list changes only with a recorded run that says a change helps (rubric X10). It is not named
// render: the session tool and command line of that name answer with SVG text (src/agent/readTools.js).
// It runs only on a surface whose manifest says render: png (src/surfaces/), and is refused elsewhere.

import { masterById, splitTarget } from '../core/model.js';
import { renderOutlines, toBase64, PICTURE_SIZE, PICTURE_LONG_EDGE, CHANGE_LEGEND } from '../reference/index.js';
import { refusal } from '../surfaces/index.js';

/** The surface capability the tool cannot run without. */
const NEEDS = Object.freeze(['render:png']);

const DESCRIPTION = `A picture of one glyph in one master, as a PNG image: black ink on white, as the font draws it (live treatments and components drawn in), with grey lines for the baseline, the x-height, the cap height and the two sides of the advance width. With a proposal it shows three panels, left to right: the glyph before, after, and the difference (${CHANGE_LEGEND}); the glyph may be one the proposal changes or one built from a glyph it changes. The text beside the image says how pixels map to font units. Use it to look at a shape or to judge a proposal before the designer accepts it. Effect: read-only.`;

const INPUT_SCHEMA = Object.freeze({
  type: 'object',
  properties: {
    glyph: { type: 'string', description: 'The glyph name. Default: the glyph in view, or with a proposal the first glyph it changes.' },
    master: { type: 'string', description: 'A master by name or id. Default: the master in view.' },
    size: { type: 'integer', minimum: PICTURE_SIZE.min, maximum: PICTURE_SIZE.max, description: `The height asked for, in pixels. Default ${PICTURE_SIZE.default}. The picture is this tall unless it would then be wider than ${PICTURE_LONG_EDGE} pixels (a wide glyph, or the three panels of a proposal), when it is scaled down to that width; the text beside the image gives the size it has.` },
    proposal: { type: 'string', description: 'An open proposal, as $p1: draw the glyph before and after it, and the difference.' },
  },
  additionalProperties: false,
});

const round = (/** @type {number} */ v, places = 3) => Math.round(v * 10 ** places) / 10 ** places;

/**
 * The picture tool, in the shape createMcpServer takes as an extra tool.
 * @returns {import('./mcp.js').ExtraTool}
 */
export function createPictureTool() {
  return {
    name: 'picture',
    description: DESCRIPTION,
    inputSchema: INPUT_SCHEMA,
    effect: 'read-only',
    needs: NEEDS,
    /** @param {any} session @param {any} input */
    async run(session, input = {}) {
      // The surface first, as every tool with a need is asked: refused whole before it reads anything.
      const no = refusal(NEEDS);
      if (no) throw new Error(`picture: ${no.problem}`);
      const unknown = Object.keys(input).filter((k) => !Object.hasOwn(INPUT_SCHEMA.properties, k));
      if (unknown.length) throw new Error(`picture: no argument ${unknown.join(', ')}; it takes ${Object.keys(INPUT_SCHEMA.properties).join(', ')}.`);
      for (const k of ['glyph', 'master', 'proposal']) if (input[k] !== undefined && (typeof input[k] !== 'string' || !input[k])) throw new Error(`picture: ${k} is a name, as a string.`);
      const size = input.size ?? PICTURE_SIZE.default;
      if (!Number.isInteger(size) || size < PICTURE_SIZE.min || size > PICTURE_SIZE.max) throw new Error(`picture: size is the height asked for in pixels, a whole number from ${PICTURE_SIZE.min} to ${PICTURE_SIZE.max}, not ${JSON.stringify(input.size)}.`);
      const s = session.state, font = session.font;
      const master = masterById(font, input.master ?? splitTarget(s.master)[0]);
      if (!master) throw new Error(`picture: no master ${input.master}. Masters: ${font.masters.map((/** @type {any} */ m) => m.name).join(', ')}.`);

      /** @type {any} */
      let proposal = null;
      /** The fonts to draw from: the session's, or the proposal's before and after. @type {any[]} */
      let fonts = [font];
      if (input.proposal !== undefined) {
        // A proposal is named with its $, and found without it too.
        const id = [input.proposal, `$${input.proposal}`].find((k) => s.proposals.has(k) || s.exports.has(k));
        proposal = id ? s.proposals.get(id) : null;
        const sides = proposal ? session.proposalFonts(id) : null;
        if (!sides) throw new Error(`picture: ${id ? `${id} is an export proposal, which changes no glyph` : `no open proposal ${input.proposal}`}. Open proposals that change glyphs: ${[...s.proposals.keys()].join(', ') || 'none'}.`);
        fonts = [sides.before, sides.after];
      }
      const changed = proposal ? Object.keys(proposal.after) : [];
      const glyph = input.glyph ?? (proposal ? changed[0] : s.glyph);
      const changes = `It changes ${changed.join(', ') || 'no glyph (font data only)'}`;
      if (glyph === undefined) throw new Error(`picture: ${proposal.id} changes no glyph (font data only), so name the glyph to draw.`);
      if (fonts.every((f) => !f.glyphs[glyph])) throw new Error(proposal ? `picture: no glyph ${glyph}, before or after ${proposal.id}. ${changes}.` : `picture: no glyph ${glyph}.`);

      /**
       * What the glyph draws in the master, read from one font: its own paths with its treatments applied
       * and its components drawn from that font's glyphs; null when it has no layer there (or is not in it).
       */
      const sides = fonts.map((f) => {
        const layer = f.glyphs[glyph]?.layers?.[master.id];
        return layer ? { paths: session.live(layer, master.id, f).layer.paths, width: layer.width ?? 0 } : null;
      });
      if (sides.every((x) => !x)) throw new Error(`picture: ${glyph} has no layer in ${master.name}.`);
      // A glyph the proposal does not name is drawn when what it draws changes: a composite of a changed base.
      if (proposal && !changed.includes(glyph) && JSON.stringify(sides[0]) === JSON.stringify(sides[1])) throw new Error(`picture: ${proposal.id} does not change ${glyph}, nor anything ${glyph} draws in ${master.name}. ${changes}.`);
      for (const [k, x] of sides.entries()) {
        const bad = (x?.paths ?? []).find((/** @type {any} */ p) => p.points.some((/** @type {any} */ q) => !Number.isFinite(q.x) || !Number.isFinite(q.y)));
        if (bad) throw new Error(`picture: ${glyph} cannot be drawn in ${master.name}${proposal ? ` ${k ? 'after' : 'before'} ${proposal.id}` : ''}: path ${bad.id} has a point whose position is not a finite number. inspect shows its points.`);
      }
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
      const notes = [
        ...(filled.every((n) => !n) ? [`${glyph} has no closed path in ${master.name}, so nothing is filled.`] : []),
        ...(proposal && sides.some((x) => !x) ? [`${glyph} ${sides[0] ? 'is deleted by' : 'is made by'} ${proposal.id}, so one panel is empty.`] : []),
        ...(proposal && !changed.includes(glyph) ? [`${proposal.id} does not change ${glyph} itself: it changes a glyph ${glyph} is built from.`] : []),
        ...(picture.fitted ? [`At ${size} pixels tall the picture would be wider than ${PICTURE_LONG_EDGE} pixels, so it is scaled down to ${picture.width} × ${picture.height}.`] : []),
      ];
      const text = {
        glyph, master: master.name, ...(proposal ? { proposal: proposal.id } : {}),
        image: { width: picture.width, height: picture.height, type: 'image/png' },
        panels: picture.panels,
        // One panel's grid, so a pixel can be read as a font unit and back; every panel has the same one.
        panel: { width: f.width, height: f.height, gap: picture.gap, unitsPerPixel: round(f.unitsPerPixel), left: round(f.left, 1), top: round(f.top, 1) },
        advanceWidth: proposal && widths.length === 2 && widths[0] !== widths[1] ? { before: widths[0], after: widths[1] } : widths[0],
        shows: `black: ink; grey lines: baseline, x-height, cap height, x = 0 and the advance width. Pixel (c, r) of a panel is font unit (left + c × unitsPerPixel, top − r × unitsPerPixel).${proposal ? ` Difference: ${CHANGE_LEGEND}.` : ''}`,
        ...(notes.length ? { note: notes.join(' ') } : {}),
      };
      return [
        { type: 'text', text: JSON.stringify(text) },
        { type: 'image', source: { type: 'base64', media_type: 'image/png', data: toBase64(picture.png) } },
      ];
    },
  };
}
