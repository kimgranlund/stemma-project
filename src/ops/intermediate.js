// master namespace, intermediate layers (a Glyphs brace layer, a designspace sparse layer source):
// addIntermediate, setIntermediate, deleteIntermediate. Issue #234, slice 4.
//
// The list of intermediates is font data (font.designspace.intermediates: { id, name, master,
// location }), and each glyph's drawing there is glyph.intermediates[id]. A glyph's points there
// are addressed with a tilde after the master, s/Light~i1/p1/n4, as a smart layer's are, so every
// point operation works on them, and a structural edit (src/core/compose.js forAllMasters) runs in
// them too. Locations are design coordinates by axis tag; an axis left out sits where the
// intermediate's master sits, as glyphsLib fills a brace layer's missing coordinates.

import { clone } from '../core/model.js';
import { blendLayers, sourcesAt } from '../core/interpolate.js';
import { mustGlyph } from './util.js';
import { mustMaster, designAxesOf, sameTreatments } from './master.js';
/** @import { Registry } from '../core/registry.js' */

const glyphName = { type: 'string', format: 'glyph-name', description: 'The glyph, such as s' };
const location = { type: 'object', additionalProperties: { type: 'number' }, description: 'Design coordinates by axis tag, such as { "wght": 155 }; an axis left out sits where the master sits' };
const id = { type: 'string', description: 'The intermediate layer, such as i1' };

const round3 = (/** @type {number} */ x) => Math.round(x * 1000) / 1000;
const near = (/** @type {number} */ a, /** @type {number} */ b) => Math.abs(a - b) < 1e-6;

/** A number as a brace layer name prints it: 155, 87.5. */
const num = (/** @type {number} */ v) => String(round3(v));

/** Why an intermediate layer cannot have this name: other programs could not read it in the sources, or Stemma would give it back as something else (#988, isSmartLayer in src/store/ufoLayers.js). @param {string} name @returns {string | null} */
function layerNameProblem(name) {
  if (!name.trim()) return 'an intermediate layer needs a name';
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f\ufffe\uffff]/.test(name) || /\p{Cs}/u.test(name)) return 'the name of a layer cannot contain control characters';
  if (/^com\.stemma\.smart\.\d+$/.test(name)) return `${name} is the name Stemma gives a UFO layer that holds smart layers`;
  return null;
}

/** The Glyphs 3 name of a brace layer at a location: its coordinates in axis order, {155} or {155, 100}. */
function braceName(/** @type {any[]} */ axes, /** @type {Record<string, number>} */ loc) {
  return `{${axes.map((a) => num(loc[a.tag])).join(', ')}}`;
}

/**
 * A full design location for an intermediate of `master`: the given coordinates, the master's for the rest,
 * checked to lie inside the axes and off every master.
 * @param {any} font @param {any} master @param {Record<string, number>} given @param {any} ctx
 * @returns {Record<string, number>}
 */
function placeOf(font, master, given, ctx) {
  const axes = designAxesOf(font);
  for (const tag of Object.keys(given ?? {})) if (!axes.some((a) => a.tag === tag)) return ctx.fail(`${tag} is not an axis of this font (axes: ${axes.map((a) => a.tag).join(', ')})`);
  const loc = Object.fromEntries(axes.map((a) => [a.tag, given?.[a.tag] ?? master.location?.[a.tag] ?? a.default]));
  for (const a of axes) {
    const v = loc[a.tag];
    if (!Number.isFinite(v)) return ctx.fail(`${a.tag} must be a number`);
    if (v < a.min - 1e-9 || v > a.max + 1e-9) return ctx.fail(`${a.tag} ${v} is outside the axis (${a.min} to ${a.max}, design coordinates); an intermediate layer sits inside the masters' space`);
  }
  const on = font.masters.find((/** @type {any} */ m) => axes.every((a) => near(m.location?.[a.tag] ?? a.default, loc[a.tag])));
  if (on) return ctx.fail(`${braceName(axes, loc)} is where the master ${on.name} sits; an intermediate layer goes between masters. Edit ${on.name} itself`);
  return loc;
}

const sameLoc = (/** @type {any[]} */ axes, /** @type {any} */ a, /** @type {any} */ b) => axes.every((x) => near(a?.[x.tag] ?? x.default, b?.[x.tag] ?? x.default));

/**
 * The glyph's drawing at `loc` as it is drawn there now (through any intermediates it already has),
 * rounded to thousandths; or the master's own layer. Point ids and live treatments come from one layer the blend
 * uses, so every treatment finds its target and the new layer matches the others: the master's where it takes part, or the
 * heaviest that does. Treatments are not blended; where the layers' differ, a warning says whose it has.
 * @param {any} font @param {any} g @param {any} master @param {Record<string, number>} loc @param {string} copy @param {any} ctx
 */
function startingLayer(font, g, master, loc, copy, ctx) {
  const own = g.layers[master.id];
  if (!own) return ctx.fail(`${g.name} has no layer in ${master.name}, so it has nothing to start the intermediate from`);
  if (copy === 'master') return clone(own);
  const axes = designAxesOf(font);
  const { src, problem } = sourcesAt(font, g, loc, axes);
  if (!src) return ctx.fail(problem ?? '');
  if (src.some((s) => !s.layer)) return ctx.fail(`${g.name} is missing in a master this location needs; use copy "master" to start from ${master.name}'s drawing`);
  const r = blendLayers(src.map((s) => s.layer), src.map((s) => s.w), g.name);
  if (r.reason || !r.layer) return ctx.fail(`${g.name} can't be blended at ${braceName(axes, loc)} (${r.reason}); use copy "master" to start from ${master.name}'s drawing`);
  const b = /** @type {any} */ (r.layer);
  const { treatments: _own, ...base } = clone(own);
  const parts = src.filter((s) => Math.abs(s.w) > 1e-9);
  const from = parts.find((s) => s.layer === own) ?? parts.reduce((a, s) => (s.w > a.w ? s : a));
  const first = /** @type {any} */ (from.layer);
  if (!parts.every((s) => sameTreatments(s.layer, first))) ctx.warn('treatmentsFromDonor', `live treatments differ between the layers ${g.name} blends at ${braceName(axes, loc)}; the new layer has ${from.label}'s, so its drawing may change there`);
  return {
    ...base, width: round3(b.width), seq: Math.max(own.seq ?? 0, ...src.map((s) => s.layer.seq ?? 0)),
    ...(first.treatments?.length ? { treatments: clone(first.treatments) } : {}),
    paths: b.paths.map((/** @type {any} */ p, /** @type {number} */ i) => ({ ...first.paths[i], points: p.points.map((/** @type {any} */ q, /** @type {number} */ j) => ({ ...first.paths[i].points[j], x: round3(q.x), y: round3(q.y) })) })),
    ...(b.anchors ? { anchors: b.anchors.map((/** @type {any} */ a) => ({ ...a, x: round3(a.x), y: round3(a.y) })) } : {}),
    ...(b.components ? { components: b.components.map((/** @type {any} */ c) => ({ ...c, transform: c.transform.map(round3) })) } : {}),
  };
}

/** @param {any} font @param {string} ref @param {any} ctx */
function mustIntermediate(font, ref, ctx) {
  const list = font.designspace?.intermediates ?? [];
  const im = list.find((/** @type {any} */ x) => x.id === ref) ?? list.find((/** @type {any} */ x) => x.name === ref);
  if (!im) return ctx.fail(`no intermediate layer ${ref}. Intermediate layers: ${list.map((/** @type {any} */ x) => `${x.name} (${x.id})`).join(', ') || 'none'}`);
  return im;
}

/** @param {Registry} registry */
export function register(registry) {
  registry.define({
    name: 'addIntermediate',
    inverse: 'deleteIntermediate',
    namespace: 'master',
    scope: 'font',
    summary: 'Add an intermediate layer (a Glyphs brace layer) to a glyph: its own drawing at a location between the masters, drawn as the glyph blends there now (copy "master" starts from the master\'s drawing). Address its points as glyph/Master~i1/p1/n4.',
    args: {
      type: 'object',
      properties: {
        glyph: glyphName, master: { type: 'string', description: 'The master it belongs to, by name or id' }, location,
        copy: { type: 'string', enum: ['interpolate', 'master'], description: 'What it starts as: the glyph blended there (interpolate, the default) or the master\'s drawing' },
      },
      required: ['glyph', 'master', 'location'], additionalProperties: false,
    },
    effects: { structural: true },
    masters: 'all',
    example: { glyph: 's', master: 'Light', location: { wght: 155 } },
    run(font, { glyph, master, location: given, copy = 'interpolate' }, ctx) {
      const g = mustGlyph(font, glyph, ctx);
      const m = mustMaster(font, master, ctx);
      const loc = placeOf(font, m, given, ctx);
      const axes = designAxesOf(font);
      const list = font.designspace?.intermediates ?? [];
      const clash = list.find((/** @type {any} */ x) => g.intermediates?.[x.id] && sameLoc(axes, x.location, loc));
      if (clash) return ctx.fail(`${glyph} already has the intermediate layer ${clash.name} (${clash.id}) there`);
      // Glyphs at one place of one master share one intermediate, as glyphsLib gives them one sparse source.
      let im = list.find((/** @type {any} */ x) => x.master === m.id && sameLoc(axes, x.location, loc));
      if (!im) {
        const used = list.map((/** @type {any} */ x) => Number(String(x.id).slice(1))).filter(Number.isFinite);
        im = { id: `i${Math.max(0, ...used) + 1}`, name: braceName(axes, loc), master: m.id, location: loc };
        font.designspace = { ...font.designspace, intermediates: [...list, im] };
      }
      const layer = startingLayer(font, g, m, loc, copy, ctx);
      font.glyphs[glyph] = { ...g, intermediates: { ...(g.intermediates ?? {}), [im.id]: { ...layer, masterId: m.id } } };
      return { created: [im.id], intermediate: im.id, name: im.name };
    },
  });

  registry.define({
    name: 'setIntermediate',
    namespace: 'master',
    scope: 'font',
    summary: 'Move an intermediate layer to another location, or rename it, in every glyph that has it; no outline changes.',
    args: { type: 'object', properties: { id, location, name: { type: 'string', description: 'Its name, such as {155}' } }, required: ['id'], additionalProperties: false },
    effects: { structural: true, idempotent: true },
    masters: 'all',
    example: { id: 'i1', location: { wght: 160 } },
    run(font, { id: ref, location: given, name }, ctx) {
      const im = mustIntermediate(font, ref, ctx);
      const axes = designAxesOf(font), wrong = name === undefined ? null : layerNameProblem(name);
      if (wrong) return ctx.fail(`${wrong}; the usual name is its place, ${braceName(axes, im.location)}`);
      const m = mustMaster(font, im.master, ctx);
      const loc = given ? placeOf(font, m, { ...im.location, ...given }, ctx) : im.location;
      if (given) {
        const holders = Object.values(font.glyphs).filter((/** @type {any} */ g) => g.intermediates?.[im.id]);
        for (const other of font.designspace?.intermediates ?? []) {
          if (other.id === im.id || !sameLoc(axes, other.location, loc)) continue;
          const both = holders.find((/** @type {any} */ g) => g.intermediates?.[other.id]);
          if (both) return ctx.fail(`${both.name} already has the intermediate layer ${other.name} (${other.id}) there`);
        }
      }
      const renamed = name ?? (given && im.name === braceName(axes, im.location) ? braceName(axes, loc) : im.name);
      font.designspace = { ...font.designspace, intermediates: (font.designspace?.intermediates ?? []).map((/** @type {any} */ x) => (x.id === im.id ? { ...x, location: loc, name: renamed } : x)) };
      return { intermediate: im.id, name: renamed };
    },
  });

  registry.define({
    name: 'deleteIntermediate',
    aliases: ['removeIntermediate'],
    namespace: 'master',
    scope: 'font',
    summary: 'Delete a glyph\'s intermediate layer, or with no glyph, the intermediate layer in every glyph. The glyph then blends between its masters there.',
    args: { type: 'object', properties: { id, glyph: glyphName }, required: ['id'], additionalProperties: false },
    effects: { structural: true, destructive: true },
    masters: 'all',
    example: { id: 'i1', glyph: 's' },
    run(font, { id: ref, glyph }, ctx) {
      const im = mustIntermediate(font, ref, ctx);
      const names = glyph ? [glyph] : Object.keys(font.glyphs).filter((n) => font.glyphs[n].intermediates?.[im.id]);
      for (const n of names) {
        const g = mustGlyph(font, n, ctx);
        if (!g.intermediates?.[im.id]) return ctx.fail(`${n} has no layer in the intermediate ${im.name} (${im.id}). Its intermediate layers: ${Object.keys(g.intermediates ?? {}).join(', ') || 'none'}`);
        const { [im.id]: _gone, ...rest } = g.intermediates;
        const next = { ...g };
        if (Object.keys(rest).length) next.intermediates = rest; else delete next.intermediates;
        font.glyphs[n] = next;
      }
      // The intermediate itself goes when no glyph draws there any more.
      const left = Object.values(font.glyphs).some((/** @type {any} */ g) => g.intermediates?.[im.id]);
      if (!left) font.designspace = { ...font.designspace, intermediates: (font.designspace?.intermediates ?? []).filter((/** @type {any} */ x) => x.id !== im.id) };
      return { deleted: names, intermediateKept: left };
    },
  });
}
