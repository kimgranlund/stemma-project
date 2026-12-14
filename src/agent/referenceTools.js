// The session's reference tool: draw from a reference image (docs/design/reference-images.md,
// issue #270). calibrate places the image behind the glyph so its pixels map to font units;
// trace adds its outlines as paths; compare scores the outline against it and returns a diff
// image the model reads; brief measures its style. The measuring is src/reference/; every change
// to the font goes through edit as ordinary steps (addImage, setImage, deletePath, addPath).

import { decodeImage, readReference, calibrate, traceReference, compareReference, briefReference, scoreReference, DIFF_LEGEND } from '../reference/index.js';
import { masterById, masterOfTarget, resolveTarget } from '../core/model.js';
import { imageHash } from '../core/backgroundImage.js';
import { toBase64 } from './images.js';

/** Decoded references kept per image and reading, so a fix-and-compare loop decodes once. */
const CACHE_SIZE = 4;

/** shared: the session's state and helpers, built by createSession in session.js. */
export function referenceTools(shared) {
  const { s, inkOf, masterName } = shared;
  /** @type {Map<string, any>} */
  const cache = new Map();

  async function referenceFor(hash, { invert = null, threshold = null } = {}) {
    const key = `${hash}|${invert}|${threshold}`;
    if (cache.has(key)) return cache.get(key);
    const att = s.images?.get(hash);
    if (!att) throw new Error(`reference: no image sha256:${hash} in this chat or this project. Send it in the chat first.`);
    const r = readReference(await decodeImage(att.bytes), { invert, threshold });
    cache.set(key, r);
    if (cache.size > CACHE_SIZE) cache.delete(cache.keys().next().value);
    return r;
  }

  /** The glyph, the master and its layer a call works on. */
  function target(input) {
    const glyph = input.glyph ?? s.glyph;
    const mid = input.master ? resolveTarget(s.font, input.master) : masterOfTarget(s.master);
    const master = masterById(s.font, mid ?? input.master);
    if (!master) throw new Error(`reference: no master ${input.master}. Masters: ${s.font.masters.map((m) => m.name).join(', ')}`);
    const g = s.font.glyphs[glyph];
    return { glyph, g, master, layer: g?.layers[master.id] ?? null };
  }

  /** The image a call reads: the one named, else the one behind the layer. */
  function imageOf(input, layer) {
    const named = input.image != null ? imageHash(input.image) : null;
    if (input.image != null && !named) throw new Error(`reference: image must be sha256: and 64 hex digits, as the chat names an image, not ${input.image}`);
    const hash = named ?? imageHash(layer?.backgroundImage?.image);
    if (!hash) throw new Error('reference: name the image (sha256:…), or calibrate first so the glyph has one behind it.');
    return hash;
  }

  function placementOf(layer, hash, action) {
    const p = layer?.backgroundImage;
    if (!p || imageHash(p.image) !== hash) throw new Error(`reference ${action}: the image is not placed behind this layer yet; run calibrate first, which places it in font units.`);
    return p;
  }

  async function reference(input) {
    const { action } = input;
    const { glyph, g, master, layer } = target(input);
    const hash = imageOf(input, layer);
    const r = await referenceFor(hash, { invert: input.invert ?? null, threshold: input.threshold ?? null });
    const where = { glyph, master: master.name };

    if (action === 'calibrate') {
      const topUnits = input.height ?? master.metrics?.capHeight ?? 700;
      const cal = calibrate(r, { region: input.region ?? null, baseline: input.baseline ?? null, top: input.top ?? null, topUnits, left: input.left ?? 50 });
      const steps = [];
      if (!g) steps.push({ op: 'createGlyph', args: { glyph } });
      const placed = layer?.backgroundImage && imageHash(layer.backgroundImage.image) === hash;
      steps.push(placed
        ? { op: 'setImage', glyph, master: master.name, args: { ...cal.placement } }
        : { op: 'addImage', glyph, master: master.name, args: { image: `sha256:${hash}`, ...cal.placement, opacity: 0.5 } });
      const applied = summary(shared.tools.edit(steps, { why: input.why ?? `Calibrate the reference behind ${glyph}`, glyph }));
      // An edit can come back as a proposal (the person's review settings); then nothing is placed yet,
      // and trace would only say to calibrate again.
      const waiting = applied?.proposal ? { next: `the placement is proposal ${applied.proposal}, waiting for the person to accept it; trace once it is accepted, and do not calibrate again` } : {};
      return { ...where, action, ...cal, topUnits, applied, ...waiting };
    }

    if (action === 'trace') {
      const place = placementOf(layer, hash, 'trace');
      const t = traceReference(r, place, { region: input.region ?? null, mode: input.mode ?? 'curves', tolerance: input.tolerance, maxPoints: input.points ?? Infinity, minArea: input.minArea });
      const result = { ...where, action, mode: t.mode, tolerance: t.tolerance, window: t.window, outlines: t.landmarks };
      if (input.apply === false) return { ...result, points: t.paths.map((p) => p.points), applied: null };
      const steps = [];
      // addPath and deletePath run in every master, so every master's paths count, not only this one's.
      const layers = s.font.masters.map((m) => ({ name: m.name, l: g?.layers[m.id] })).filter((x) => x.l);
      const drawn = layers.filter((x) => x.l.paths?.length);
      if (drawn.length) {
        if (!input.replace) throw new Error(`reference trace: ${glyph} already has paths (in ${drawn.map((x) => x.name).join(', ')}); pass replace: true to trace over them (undo brings them back), or apply: false to read the points only.`);
        const ids = (/** @type {any} */ l) => (l.paths ?? []).map((/** @type {any} */ p) => p.id).sort().join(' ');
        if (new Set(layers.map((x) => ids(x.l))).size > 1) throw new Error(`reference trace: ${glyph}'s masters hold different paths (${layers.map((x) => `${x.name}: ${ids(x.l) || 'none'}`).join('; ')}), so replace cannot clear them in one step; delete them in each master first, or make the masters compatible.`);
        for (const p of drawn[0].l.paths) steps.push({ op: 'deletePath', glyph, args: { path: p.id } });
      }
      for (const p of t.paths) steps.push({ op: 'addPath', glyph, args: { points: p.points, closed: true } });
      const applied = shared.tools.edit(steps, { why: input.why ?? `Trace the reference into ${glyph}`, glyph });
      return { ...result, applied: summary(applied), next: 'compare it now; the paths are in every master, so derive the others (offsetPaths in that master) once it passes' };
    }

    if (action === 'compare') {
      if (!layer) throw new Error(`reference compare: no glyph ${glyph}`);
      const place = placementOf(layer, hash, 'compare');
      const ink = inkOf(layer, master.id).layer;
      const c = await compareReference(r, place, ink.paths, { region: input.region ?? null });
      const { diff, ...numbers } = c;
      const text = { ...where, action, ...numbers, verdict: c.pass ? `passes: IoU ${c.iou} ≥ ${c.passAt}` : `does not pass yet: IoU ${c.iou} < ${c.passAt}; fix the differences and compare again`, image: diff ? `diff image ${diff.width}×${diff.height} px follows: ${DIFF_LEGEND}` : null };
      return diff ? { toolContent: text, toolImages: [{ media_type: 'image/png', data: toBase64(diff.png) }] } : text;
    }

    if (action === 'brief') {
      const place = placementOf(layer, hash, 'brief');
      const b = briefReference(r, place, { region: input.region ?? null, capHeight: master.metrics?.capHeight });
      return { ...where, action, ...b };
    }

    if (action === 'score') {
      const place = placementOf(layer, hash, 'score');
      if (!layer) throw new Error(`reference score: no glyph ${glyph}`);
      const ink = inkOf(layer, master.id).layer;
      const m = scoreReference(r, place, ink.paths, { region: input.region ?? null, capHeight: master.metrics?.capHeight });
      return { ...where, action, ...m, verdict: m.off.length ? `${m.matched} of ${m.scored} facets match; off: ${m.off.join(', ')}` : `all ${m.scored} measured facets match` };
    }

    throw new Error(`reference: action is calibrate, trace, compare, brief or score, not ${action}`);
  }

  /** What an edit did, in a line the model can use. */
  function summary(res) {
    if (!res || typeof res !== 'object') return res;
    const { label, proposal, applied, changed, glyphs } = /** @type {any} */ (res);
    return { label, proposal: proposal ?? null, applied: applied ?? true, glyphs: glyphs ?? changed ?? null };
  }

  return { reference };
}
