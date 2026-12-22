// The session's reference tool: draw from a reference image (docs/design/reference-images.md,
// issue #270). calibrate places the image behind the glyph so its pixels map to font units;
// trace adds its outlines as paths; strokes reads the strokes a letterer drew and draws them with
// addStroke, nodes at extremes and one width per rule (issue #339); compare scores the outline against it and returns a diff
// image the model reads; brief measures its style. The measuring is src/reference/; every change
// to the font goes through edit as ordinary steps (addImage, setImage, deletePath, addPath).
// specimen and label read a whole specimen page into a reference record (docs/design/specimen-
// ingestion.md): code measures, the model names (characters, genre, terminals), and the record says
// which is which. Records are the project's (s.references), saved as references/<id>.json.

import { decodeImage, readReference, calibrate, traceReference, strokesReference, compareReference, briefReference, scoreReference, DIFF_LEGEND, ingestSpecimen, checkRecord, RUBRIC, PANEL_KINDS, encodePalettePNG, encodeRGBPNG, referenceLetter, outlineLetter, letterFacets, scoreLetter, letterOverlap } from '../reference/index.js';
import { vocab } from '../vocab/index.js';
import { registry } from '../kernel/index.js';
import { runStepsOnFont } from '../core/compose.js';
import { masterById, masterOfTarget, resolveTarget, unitsPerEmOf, glyphNamed } from '../core/model.js';
import { outlineQuality } from '../measure/quality.js';
import { imageHash } from '../core/backgroundImage.js';
import { toBase64 } from './images.js';
import { measureFont } from '../draw/measure.js';
import { liveLayer, treatmentEnv } from '../treatments/index.js';
import { flattenPath } from '../core/model.js';

/** @import { SpecimenRecord } from '../reference/record.js' */

/** Panel kinds the model is shown, in the order crops are taken: character sets first. */
const SHOWN_KINDS = ['characterSetPanel', 'detailPanel', 'styleComparisonPanel'];
const MAX_CROPS = 6;

/** Decoded references kept per image and reading, so a fix-and-compare loop decodes once. */
const CACHE_SIZE = 4;

/** How close a drawn hatch must come to the reference's lines (#499): its angle in degrees, its step as a share of the pitch. */
const HATCH_ANGLE_TOLERANCE = 3, HATCH_STEP_TOLERANCE = 0.1;
/** How close drawn flow lines must come to the weight of the reference's (#549), as a share of it. */
const FLOW_WEIGHT_TOLERANCE = 0.1;

const round3 = (/** @type {number} */ v) => Math.round(v * 1000) / 1000;
const round1 = (/** @type {number} */ v) => Math.round(v * 10) / 10;

/** Why a line-fill's lines are not rebuilt, by the reader's direction for them. @type {Record<string, string>} */
const UNDRAWN_FILL = {
  'follows-form': 'the lines follow the form, but not one number of them across its strokes',
  parallel: 'the lines run parallel, but their pitch or weight could not be read',
  unread: 'the direction of the lines could not be read',
};

/** What to try when a rebuild's inline does not draw. */
const TUNE_INLINE = 'if it is too thin, folds or comes too close, tune it (width, endWall); if its strokes cannot be followed, detach it; then compare';
/** What to tune where rebuilt lines did not draw, by the pattern. */
const TUNE_FILL = { hatch: 'tune them (tune --step, --weight)', flow: 'tune them (tune --count, --weight)' };

/**
 * The step that rebuilds a line-fill's lines live: fill with lines on the whole glyph, with its
 * lengths in stems, so a change to the outline redraws them. Parallel lines are a hatch at their
 * angle in font units (#499); lines that follow the form are flow lines, as many as cross a stroke
 * (#549). Lines that could not be read are not rebuilt: a note says so instead.
 * @param {string} glyph @param {Record<string, any>} fill the reader's lineFill, in font units, with its stem
 * @returns {{ op: string, glyph: string, args: Record<string, any> } | { note: string } | null}
 */
function fillStep(glyph, fill) {
  if (fill.lines != null && fill.stem > 0 && fill.weight > 0) return { op: 'attachTreatment', glyph, args: { type: 'fillLines', target: { shape: '*' }, params: { pattern: 'flow', count: fill.lines, weight: `${round3(fill.weight / fill.stem)}stem` } } };
  if (fill.direction !== 'parallel' || fill.fontAngle == null) return { note: `${UNDRAWN_FILL[fill.direction] ?? UNDRAWN_FILL.unread}, so only the envelope is drawn` };
  if (!(fill.stem > 0) || !(fill.pitch > 0) || !(fill.weight > 0)) return { note: 'the lines could not be measured in stems, so only the envelope is drawn' };
  return { op: 'attachTreatment', glyph, args: { type: 'fillLines', target: { shape: '*' }, params: { pattern: 'hatch', angle: fill.fontAngle, step: `${round3(fill.pitch / fill.stem)}stem`, weight: `${round3(fill.weight / fill.stem)}stem` } } };
}

/** The glyph's fill with lines in a layer, if any. @param {any} layer */
const fillPlacement = (layer) => (layer?.treatments ?? []).find((/** @type {any} */ t) => t.type === 'fillLines') ?? null;
/** The same, where its pattern is hatch. @param {any} layer */
const hatchPlacement = (layer) => { const t = fillPlacement(layer); return t?.params?.pattern === 'hatch' ? t : null; };

/**
 * A layer's live hatch, measured from the lines it draws (#499): their angle (the direction of
 * each piece's longest edge, which lies on a strip edge), their weight (each piece's width
 * between its edges along the lines) and their step (the median gap between neighbouring lines
 * plus the weight), with the treatment's own line count and slivers dropped. drawn is false, with
 * the reason, when the glyph has no hatch or it was not drawn.
 * @param {any} layer @param {any} env the treatment env of the layer's master
 */
function hatchOf(layer, env) {
  const t = hatchPlacement(layer);
  if (!t) return { drawn: false, reason: 'the glyph has no hatch (fill with lines, pattern hatch)' };
  const live = liveLayer(layer, env, { only: [t.id] });
  const done = live.applied.find((a) => a.id === t.id);
  if (!done) return { drawn: false, placed: t.id, reason: live.skipped.find((k) => k.id === t.id)?.reason ?? 'not drawn' };
  const before = new Set((layer.paths ?? []).map((/** @type {any} */ p) => p.id));
  const pieces = live.layer.paths.filter((/** @type {any} */ p) => !before.has(p.id)).map((/** @type {any} */ p) => flattenPath(p, 1));
  // The angle: the doubled directions of each piece's longest edge, averaged, each weighted by its
  // length, so many short pieces at a glyph's ends do not outvote the long ones.
  let cx = 0, cy = 0;
  for (const k of pieces) {
    let best = 0, dir = 0;
    for (let i = 0; i < k.length; i++) {
      const a = k[i], b = k[(i + 1) % k.length], l = Math.hypot(b.x - a.x, b.y - a.y);
      if (l > best) { best = l; dir = Math.atan2(b.y - a.y, b.x - a.x); }
    }
    cx += best * Math.cos(2 * dir); cy += best * Math.sin(2 * dir);
  }
  const theta = Math.atan2(cy, cx) / 2;
  const angle = ((theta * 180) / Math.PI + 180) % 180;
  const n = { x: -Math.sin(theta), y: Math.cos(theta) };
  // Each piece's edges along the lines lie on its strip's two edges: their offsets across give the
  // piece's centre and weight.
  /** @type {number[]} */
  const centres = [];
  /** @type {number[]} */
  const weights = [];
  for (const k of pieces) {
    let lo = Infinity, hi = -Infinity;
    for (let i = 0; i < k.length; i++) {
      const a = k[i], b = k[(i + 1) % k.length], l = Math.hypot(b.x - a.x, b.y - a.y);
      if (l < 1e-6 || Math.abs((b.x - a.x) * n.x + (b.y - a.y) * n.y) / l > 0.01) continue;
      const off = ((a.x + b.x) * n.x + (a.y + b.y) * n.y) / 2;
      if (off < lo) lo = off;
      if (off > hi) hi = off;
    }
    if (hi - lo > 1e-6) { centres.push((lo + hi) / 2); weights.push(hi - lo); }
  }
  const median = (/** @type {number[]} */ v) => { const s = [...v].sort((p, q) => p - q); return s.length ? s[s.length >> 1] : NaN; };
  const weight = median(weights);
  centres.sort((p, q) => p - q);
  // Pieces of one line share its centre; neighbouring lines stand a step apart.
  const lines = centres.filter((c, i) => i === 0 || c - centres[i - 1] > weight / 2);
  const gaps = lines.slice(1).map((c, i) => c - lines[i] - weight);
  const step = gaps.length ? median(gaps) + weight : NaN;
  return { drawn: true, angle: round1(angle), step: round1(step), weight: round1(weight), lineCount: done.lineCount, dropped: done.dropped };
}

/**
 * A drawn hatch beside the reference's lines (#499): within 3° of their angle (modulo 180) and
 * 10% of their pitch, with what to do when it is off or missing.
 * @param {Record<string, any>} hatch hatchOf's reading @param {Record<string, any>} ref the reference's lineFill in font units
 */
function judgeHatch(hatch, ref) {
  const reference = { angle: ref.fontAngle, pitch: ref.pitch, weight: ref.weight };
  if (!hatch.drawn && hatch.placed) return { ...hatch, reference, next: `the hatch is placed but not drawn (${hatch.reason}); the reference's lines may be finer than fill with lines allows: tune ${hatch.placed} to the step it names, or detach it to keep the envelope alone` };
  if (!hatch.drawn) return { ...hatch, reference, next: `the lines are missing (${hatch.reason}); attach fill with lines on the whole glyph with pattern hatch, angle ${ref.fontAngle} and a step of ${ref.pitch} units, or trace again` };
  const turn = Math.abs(hatch.angle - ref.fontAngle) % 180;
  const angleOff = round1(Math.min(turn, 180 - turn));
  const stepOff = round3(Math.abs(hatch.step - ref.pitch) / ref.pitch);
  const angleMatch = angleOff <= HATCH_ANGLE_TOLERANCE, stepMatch = stepOff <= HATCH_STEP_TOLERANCE;
  const fixes = [...(angleMatch ? [] : [`tune --angle ${ref.fontAngle}`]), ...(stepMatch ? [] : [`a step ${hatch.step < ref.pitch ? 'wider' : 'narrower'}, near ${ref.pitch} units`])];
  return { ...hatch, reference, angleOff, stepOff, match: angleMatch && stepMatch, tolerance: { angle: HATCH_ANGLE_TOLERANCE, step: HATCH_STEP_TOLERANCE }, ...(fixes.length ? { next: `the lines differ from the reference's: ${fixes.join(' and ')}` } : {}) };
}

/**
 * A layer's live flow lines beside the reference's (#549): whether they draw, and whether as many cross
 * a stroke as in the reference, with what to do when not.
 * @param {any} layer @param {any} env the treatment env of the layer's master
 * @param {Record<string, any>} ref the reference's lineFill in font units
 */
function judgeFlow(layer, env, ref) {
  const reference = { lines: ref.lines, weight: ref.weight };
  const t = fillPlacement(layer);
  if (!t || (t.params?.pattern ?? 'flow') === 'hatch') return { drawn: false, reason: t ? 'the glyph is filled with a hatch, not with lines that follow the form' : 'the glyph has no fill with lines', reference, next: `attach fill with lines on the whole glyph with pattern flow and count ${ref.lines}, or trace again` };
  const live = liveLayer(layer, env, { only: [t.id] });
  const done = live.applied.find((a) => a.id === t.id);
  if (!done) { const reason = live.skipped.find((k) => k.id === t.id)?.reason ?? 'not drawn'; return { drawn: false, placed: t.id, reason, reference, next: `the lines are placed but not drawn (${reason}): tune ${t.id}, or detach it to keep the envelope alone` }; }
  const countMatch = done.count === ref.lines, weightOff = round3(Math.abs(done.weight - ref.weight) / ref.weight), weightMatch = weightOff <= FLOW_WEIGHT_TOLERANCE;
  const fixes = [...(countMatch ? [] : [`tune --count ${ref.lines}`]), ...(weightMatch ? [] : [`tune --weight ${round3(ref.weight / done.stem)}stem`])];
  return { drawn: true, lines: done.count, weight: done.weight, reference, weightOff, match: !fixes.length, tolerance: { weight: FLOW_WEIGHT_TOLERANCE }, ...(fixes.length ? { next: `the lines differ from the reference's: ${fixes.join(' and ')}` } : {}) };
}

/** shared: the session's state and helpers, built by createSession in session.js. */
export function referenceTools(shared) {
  const { s, inkOf, masterName } = shared;
  // Each loaded set of project records owns its decoded images.
  const caches = new WeakMap();

  async function referenceFor(hash, { invert = null, threshold = null } = {}) {
    const key = `${hash}|${invert}|${threshold}`;
    const att = s.images?.get(hash);
    if (!att) throw new Error(`reference: no image sha256:${hash} in this chat or this project. Send it in the chat first.`);
    const project = records();
    const cache = caches.get(project) ?? new Map();
    caches.set(project, cache);
    const hit = cache.get(key);
    if (hit?.att === att) return hit.value;
    const r = readReference(await decodeImage(att.bytes), { invert, threshold });
    if (records() !== project || s.images?.get(hash) !== att) throw new Error('Stale reference image');
    cache.set(key, { att, value: r });
    if (cache.size > CACHE_SIZE) cache.delete(cache.keys().next().value);
    return r;
  }

  /** The glyph, the master and its layer a call works on. */
  function target(input) {
    const glyph = input.glyph ?? s.glyph;
    const mid = input.master ? resolveTarget(s.font, input.master) : masterOfTarget(s.master);
    const master = masterById(s.font, mid ?? input.master);
    if (!master) throw new Error(`reference: no master ${input.master}. Masters: ${s.font.masters.map((m) => m.name).join(', ')}`);
    const g = glyphNamed(s.font, glyph);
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

  /**
   * The steps that clear a glyph's paths and the treatments on them before trace or strokes draws, refused unless
   * replace is given. addPath and deletePath run in every master, so every master's paths count,
   * and the masters must hold the same path ids for one step to clear them all.
   * @param {any} g @param {string} glyph @param {any} input @param {string} action @param {string} over @param {string} what
   */
  function clearing(g, glyph, input, action, over, what) {
    const layers = s.font.masters.map((m) => ({ name: m.name, l: g?.layers[m.id] })).filter((x) => x.l);
    const drawn = layers.filter((x) => x.l.paths?.length);
    if (!drawn.length) return [];
    if (!input.replace) throw new Error(`reference ${action}: ${glyph} already has paths (in ${drawn.map((x) => x.name).join(', ')}); pass replace: true to ${over} (undo brings them back), or apply: false to read ${what} only.`);
    const ids = (/** @type {any} */ l) => (l.paths ?? []).map((/** @type {any} */ p) => p.id).sort().join(' ');
    if (new Set(layers.map((x) => ids(x.l))).size > 1) throw new Error(`reference ${action}: ${glyph}'s masters hold different paths (${layers.map((x) => `${x.name}: ${ids(x.l) || 'none'}`).join('; ')}), so replace cannot clear them in one step; delete them in each master first, or make the masters compatible.`);
    // Every path goes, so every treatment has lost what it sits on: left, one on the whole glyph or a junction would cut
    // into the new drawing, and one on a node or an ending would stay as a cut check reports as skipped (#537).
    const live = [...new Set(layers.flatMap((x) => (x.l.treatments ?? []).map((/** @type {any} */ t) => t.id)))];
    return [
      ...(live.length ? [{ op: 'detachTreatment', glyph, args: { ids: live } }] : []),
      ...drawn[0].l.paths.map((/** @type {any} */ p) => ({ op: 'deletePath', glyph, args: { path: p.id } })),
    ];
  }

  /**
   * The step that keeps a reference's inline as structure (#461): the live inline at the width read.
   * The inline treatment needs paths that do not overlap; trace's never do, and strokes runs
   * removeOverlap itself, because removeOverlap is a proposal for the agent (SD3).
   * @param {string} glyph @param {Record<string, any>} inline the inline the reader found; its width is in font units
   */
  const keepInline = (glyph, inline) => ({ op: 'attachTreatment', glyph, args: { type: 'inline', target: { shape: '*' }, params: { width: inline.width } } });

  /** What to do next after a drawing edit: the proposal to wait for when it is held, else the given step. */
  const nextAfter = (/** @type {any} */ applied, /** @type {string} */ step) => (applied?.proposal ? `the drawing is proposal ${applied.proposal}, waiting for the person to accept it; once it is accepted: ${step}` : step);

  /**
   * A fill step with its weight in stems set to draw the weight read. Flow lines take a stem at the widest
   * place across the stroke, where the reader takes the usual one, so on a letter with contrast the two
   * differ (#549): the steps are run on a draft, and the stem is the one fill with lines finds there.
   * @param {any[]} steps the steps that draw the letter @param {ReturnType<typeof fillStep>} step
   * @param {any} fill the reader's lineFill @param {string} glyph @param {any} master
   */
  function weighed(steps, step, fill, glyph, master) {
    if (!step || !('op' in step) || step.args.params.pattern !== 'flow') return step;
    const layer = runStepsOnFont(registry, s.font, master.id, steps, { defaultGlyph: glyph }).font.glyphs[glyph]?.layers[master.id];
    const { params } = step.args;
    // Hairlines, so a weight taken from the wrong stem cannot be refused as too wide before the right one is known.
    const t = { id: 't1', type: 'fillLines', target: { shape: '*' }, params: { ...params, weight: 0.1 } };
    const stem = layer ? liveLayer({ ...layer, treatments: [t] }, treatmentEnv(s.font, master.id)).applied[0]?.stem : null;
    return stem > 0 ? { ...step, args: { ...step.args, params: { ...params, weight: `${round3(fill.weight / stem)}stem` } } } : step;
  }

  /**
   * Whether a treatment a rebuild attached draws, in every master: planned on the edit's result, which is
   * the font once applied or the proposal's glyph while it waits, so a proposal reports it too.
   * @param {any} applied the edit's result @param {string} glyph
   * @param {(layer: any) => any} placementOn the treatment's placement on a layer @param {string} none what to say where there is none
   * @returns {{ missing: string[], drawn: Map<string, any> }} the masters where it does not draw, each with its reason, and its plan in the others
   */
  function drewTreatment(applied, glyph, placementOn, none) {
    const g = applied?.proposal ? s.proposals.get(applied.proposal)?.after?.[glyph] : s.font.glyphs[glyph];
    /** @type {string[]} */
    const missing = [];
    /** @type {Map<string, any>} */
    const drawn = new Map();
    if (!g) return { missing: [`no glyph ${glyph} after the edit`], drawn };
    for (const m of s.font.masters) {
      const layer = g.layers[m.id];
      if (!layer) continue;
      const t = placementOn(layer);
      const live = t ? liveLayer(layer, treatmentEnv(s.font, m.id), { only: [t.id] }) : null;
      const done = t && live ? live.applied.find((a) => a.id === t.id) : null;
      if (done) drawn.set(m.id, done);
      else missing.push(`${m.name}: ${(t && live?.skipped.find((k) => k.id === t.id)?.reason) ?? none}`);
    }
    return { missing, drawn };
  }

  /**
   * Whether the inline a rebuild attached draws, in every master (#537). @param {any} applied @param {string} glyph
   * @returns {{ drawn: boolean, reason?: string }}
   */
  function drewInline(applied, glyph) {
    const { missing } = drewTreatment(applied, glyph, (layer) => layer.treatments?.find((/** @type {any} */ t) => t.type === 'inline'), 'no inline');
    return missing.length ? { drawn: false, reason: missing.join('; ') } : { drawn: true };
  }

  /**
   * Whether the lines a rebuild attached draw, in every master (#499, #549). lineCount and dropped are the call's master's.
   * @param {any} applied the edit's result @param {string} glyph @param {any} master the call's master
   */
  function drewFill(applied, glyph, master, pattern) {
    const { missing, drawn } = drewTreatment(applied, glyph, fillPlacement, 'no fill with lines');
    const mine = drawn.get(master.id) ?? drawn.values().next().value;
    return { drawn: !missing.length, ...(missing.length ? { reason: missing.join('; ') } : {}), ...(pattern === 'flow' ? { lines: mine?.count ?? 0 } : { lineCount: mine?.lineCount ?? 0, dropped: mine?.dropped ?? 0 }) };
  }

  /**
   * Compare or score a layer against a reference (#499). When the reference is a line-fill read as
   * its envelope (asDrawn off), the drawing is judged as its live outline without fill with lines,
   * so the score is the letterform's alone, and the lines are measured beside it (hatchOf) against
   * the reference's angle and pitch, or counted against its count (judgeFlow). Elsewhere the live outline is judged as it is drawn.
   * @template {{ lineFill?: Record<string, any> }} T
   * @param {any} layer @param {any} master @param {(paths: any[]) => T | Promise<T>} run @param {boolean} asDrawn
   * @returns {Promise<{ result: T, fill: Record<string, any> | null }>}
   */
  async function judged(layer, master, run, asDrawn) {
    const filled = (layer.treatments ?? []).some((/** @type {any} */ t) => t.type === 'fillLines');
    if (!asDrawn && filled) {
      const bare = inkOf({ ...layer, treatments: layer.treatments.filter((/** @type {any} */ t) => t.type !== 'fillLines') }, master.id).layer;
      const result = await run(bare.paths);
      if (result.lineFill) return { result, fill: judgeFill(layer, master, result.lineFill) };
    }
    const result = await run(inkOf(layer, master.id).layer.paths);
    return { result, fill: !asDrawn && result.lineFill ? judgeFill(layer, master, result.lineFill) : null };
  }

  /** The layer's live lines against the reference's, in the way the reference's were read; null when they were not. @param {any} layer @param {any} master @param {Record<string, any>} ref */
  function judgeFill(layer, master, ref) {
    const env = treatmentEnv(s.font, master.id);
    if (ref.fontAngle != null) return judgeHatch(hatchOf(layer, env), ref);
    return ref.lines != null ? judgeFlow(layer, env, ref) : null;
  }

  /** What to do where the image has an inline and the drawing has none live; null otherwise (#537). @param {any} layer @param {Record<string, any> | undefined} inline */
  const missingInline = (layer, inline) => (!inline || layer.treatments?.some((/** @type {any} */ t) => t.type === 'inline') ? null
    : `the image looks like it has an inline, a channel about ${inline.width} units wide down each stroke, and this drawing has none live: if its strokes are solid, apply inline at that width`);

  async function reference(input) {
    // Taken before the image is decoded: by the time an edit runs, another caller's line may be running.
    const { caller, turn } = shared.whoNow();
    const { action } = input;
    if (action === 'specimen') return specimen(input);
    if (action === 'label') return label(input);
    if (action === 'letter') return letter(input);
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
      const applied = summary(shared.tools.edit(steps, { why: input.why ?? `Calibrate the reference behind ${glyph}`, glyph, caller, turn }));
      // An edit can come back as a proposal (the person's review settings); then nothing is placed yet,
      // and trace would only say to calibrate again.
      const waiting = applied?.proposal ? { next: `the placement is proposal ${applied.proposal}, waiting for the person to accept it; trace once it is accepted, and do not calibrate again` } : {};
      return { ...where, action, ...cal, topUnits, applied, ...waiting };
    }

    if (action === 'trace') {
      const place = placementOf(layer, hash, 'trace');
      const t = traceReference(r, place, { region: input.region ?? null, mode: input.mode ?? 'curves', tolerance: input.tolerance, maxPoints: input.points ?? Infinity, minArea: input.minArea, asDrawn: !!input.asDrawn });
      const result = { ...where, action, mode: t.mode, tolerance: t.tolerance, window: t.window, outlines: t.landmarks, ...(t.lineFill ? { silhouette: true, lineFill: t.lineFill } : {}), ...(t.inline ? { silhouette: true, inline: t.inline } : {}) };
      if (input.apply === false) return { ...result, points: t.paths.map((p) => p.points), applied: null };
      const steps = clearing(g, glyph, input, 'trace', 'trace over them', 'the points');
      for (const p of t.paths) steps.push({ op: 'addPath', glyph, args: { points: p.points, closed: true } });
      if (t.inline) steps.push(keepInline(glyph, t.inline));
      const hatch = t.lineFill ? weighed(steps, fillStep(glyph, t.lineFill), t.lineFill, glyph, master) : null;
      if (hatch && 'op' in hatch) steps.push(hatch);
      const applied = shared.tools.edit(steps, { why: input.why ?? `Trace the reference into ${glyph}${hatch && 'op' in hatch ? ', with its lines live' : ''}`, glyph, caller, turn });
      const fill = hatch && 'op' in hatch ? drewFill(applied, glyph, master, hatch.args.params.pattern) : null;
      const channel = t.inline ? drewInline(applied, glyph) : null;
      const step = channel && !channel.drawn ? `the inline did not draw (${channel.reason}); ${TUNE_INLINE}` : fill && !fill.drawn ? `the lines did not draw (${fill.reason}); ${TUNE_FILL['lines' in fill ? 'flow' : 'hatch']} or detach them, then compare` : `compare it now${t.inline ? ' (compare reads the image with its channel, and the drawing draws the channel live)' : ''}${fill ? ' (compare judges the letterform without the lines, and reports the lines beside it)' : ''}; the paths are in every master, so derive the others (offsetPaths in that master) once it passes`;
      return { ...result, ...(channel ? { channel } : {}), ...(fill ? { fill } : {}), ...(hatch && 'note' in hatch ? { fillNote: hatch.note } : {}), applied: summary(applied), next: nextAfter(applied, t.inline ? `${step}; if the image has no inline (a tight loop can look like one), trace it again with asDrawn and replace` : step) };
    }

    if (action === 'strokes') {
      // CLI and API only for now: the model's schema gains strokes with a keyed run (rule X10).
      const place = placementOf(layer, hash, 'strokes');
      const cap = input.cap ?? 'butt';
      const k = strokesReference(r, place, { region: input.region ?? null, maxHole: input.maxHole, minInk: input.minInk, asDrawn: input.asDrawn ?? true, inline: input.inline !== false, reach: /** @type {[boolean, boolean]} */ ([0, 1].map((e) => !['round', 'square'].includes(Array.isArray(cap) ? cap[e] : cap))) });
      const strokes = k.strokes.map(({ points, width, widths, closed }) => ({ points, ...(width != null ? { width } : { widths }), ...(closed ? { closed } : { cap }) }));
      const result = { ...where, action, window: k.window, rules: k.rules, snapped: k.snapped, varying: k.varying, count: strokes.length, ...(k.lineFill ? { silhouette: true, lineFill: k.lineFill } : {}), ...(k.inline ? { silhouette: true, inline: k.inline } : {}) };
      if (input.apply === false) return { ...result, strokes, applied: null };
      const steps = clearing(g, glyph, input, 'strokes', 'draw over them', 'the strokes');
      for (const st of strokes) steps.push({ op: 'addStroke', glyph, args: st });
      // A stroke whose width changes along a curve can bow past its nodes; a node goes at each such extreme.
      steps.push({ op: 'addExtremes', glyph, args: {} });
      // An inline is kept as structure (#461), so a change to the strokes redraws the channel.
      if (k.inline) steps.push({ op: 'removeOverlap', glyph, args: {} }, keepInline(glyph, k.inline));
      // A hatched letter's lines come back as a live hatch over the strokes (#499). A hatch takes the
      // strokes' ink outline itself, so no removeOverlap: one would make the edit a proposal (PR 536).
      // Flow lines follow one outline at a time, so strokes are joined first, as for an inline (#549).
      const fillOf = k.lineFill ? fillStep(glyph, k.lineFill) : null;
      if (fillOf && 'op' in fillOf && fillOf.args.params.pattern === 'flow' && strokes.length > 1) steps.push({ op: 'removeOverlap', glyph, args: {} });
      const hatch = weighed(steps, fillOf, k.lineFill, glyph, master);
      if (hatch && 'op' in hatch) steps.push(hatch);
      const applied = shared.tools.edit(steps, { why: input.why ?? `Draw ${glyph} from the strokes of the reference${k.inline ? ', with its inline' : ''}${hatch && 'op' in hatch ? ', with its lines live' : ''}`, glyph, caller, turn });
      const fill = hatch && 'op' in hatch ? drewFill(applied, glyph, master, hatch.args.params.pattern) : null;
      const channel = k.inline ? drewInline(applied, glyph) : null;
      const next = channel && !channel.drawn ? `the inline did not draw (${channel.reason}); ${TUNE_INLINE}` : fill && !fill.drawn ? `the lines did not draw (${fill.reason}); ${TUNE_FILL['lines' in fill ? 'flow' : 'hatch']} or detach them, then compare`
        : k.inline
          ? 'check it, then compare it: compare reads the image with its channel, and the drawing draws the channel live; tune the inline (width, endWall) if the channel differs, or read again with inline: false if the image has no inline (a tight loop can look like one)'
          : `check it, then compare it${fill ? ' (compare judges the letterform without the lines, and reports the lines beside it)' : ''}; each stroke is its own path, so remove overlap only when the designer asks`;
      return { ...result, ...(channel ? { channel } : {}), ...(fill ? { fill } : {}), ...(hatch && 'note' in hatch ? { fillNote: hatch.note } : {}), applied: summary(applied), next: nextAfter(applied, next) };
    }

    if (action === 'compare') {
      if (!layer) throw new Error(`reference compare: no glyph ${glyph}`);
      const place = placementOf(layer, hash, 'compare');
      const { result: c, fill } = await judged(layer, master, (paths) => compareReference(r, place, paths, { region: input.region ?? null, asDrawn: !!input.asDrawn }), !!input.asDrawn);
      const { diff, ...numbers } = c;
      const next = fill?.next ?? (c.pass ? null : missingInline(layer, c.inline));
      const text = { ...where, action, ...numbers, verdict: c.pass ? `passes: IoU ${c.iou} ≥ ${c.passAt}` : `does not pass yet: IoU ${c.iou} < ${c.passAt}; fix the differences and compare again`, image: diff ? `diff image ${diff.width}×${diff.height} px follows: ${DIFF_LEGEND}` : null, ...(fill ? { fill } : {}), ...(next ? { next } : {}) };
      return diff ? { toolContent: text, toolImages: [{ media_type: 'image/png', data: toBase64(diff.png) }] } : text;
    }

    if (action === 'brief') {
      const place = placementOf(layer, hash, 'brief');
      const b = briefReference(r, place, { region: input.region ?? null, capHeight: master.metrics?.capHeight, asDrawn: !!input.asDrawn });
      return { ...where, action, ...b };
    }

    if (action === 'score') {
      if (!layer) throw new Error(`reference score: no glyph ${glyph}`);
      const place = placementOf(layer, hash, 'score');
      const { result: m, fill } = await judged(layer, master, (paths) => scoreReference(r, place, paths, { region: input.region ?? null, capHeight: master.metrics?.capHeight, asDrawn: !!input.asDrawn }), !!input.asDrawn);
      // Type quality first, fidelity second (#339): the drawing's own outline is judged as type before
      // it is compared with the image. The quality rows read the glyph's own paths, so their ids are the glyph's.
      const { stem } = systemStem(glyph, master.id);
      const quality = outlineQuality(layer, { upm: unitsPerEmOf(s.font), italicAngle: master.metrics?.italicAngle ?? 0, stem });
      const fidelity = m.off.length ? `${m.matched} of ${m.scored} facets match; off: ${m.off.join(', ')}` : `all ${m.scored} measured facets match`;
      const skipped = quality.rows.filter((q) => q.pass === null).map((q) => `${q.check} not judged: ${q.note}`);
      const inlineLine = m.off.length ? missingInline(layer, m.inline) : null;
      const typeLine = !layer.paths.length ? 'type quality: not judged, the glyph has no outline of its own (only components)'
        : quality.failing.length
          ? `type quality: ${quality.passed} of ${quality.judged} checks pass. Fix these before fidelity: ${quality.rows.filter((q) => q.pass === false).map((q) => `${q.check}${q.at.length ? ` at ${q.at.slice(0, 6).join(', ')}${q.at.length > 6 ? ' …' : ''}` : ''}${q.check === 'stems' ? ` (${q.note})` : ''}`).join('; ')}`
          : `type quality: all ${quality.judged} checks pass`;
      return { ...where, action, quality, ...m, ...(fill ? { fill } : {}), verdict: `${typeLine}${skipped.length ? ` (${skipped.join('; ')})` : ''}. Fidelity: ${fidelity}${fill ? `. Lines: ${fill.drawn ? (fill.match ? 'the hatch matches the reference' : fill.next) : fill.next}` : ''}${inlineLine ? `. Inline: ${inlineLine}` : ''}` };
    }

    throw new Error(`reference: action is calibrate, trace, strokes, compare, brief, score, letter, specimen or label, not ${action}`);
  }

  /**
   * The system's stem for a glyph in a master: the case its skeleton was drawn in, else lowercase for a glyph
   * whose name starts with a lowercase letter, else uppercase.
   * @param {string} glyph @param {string} masterId
   * @returns {{ kase: string, stem: number | null }}
   */
  function systemStem(glyph, masterId) {
    const kase = /** @type {any} */ (s.font.glyphs[glyph])?.skeleton?.skeleton?.case ?? (/^[a-z]/.test(glyph) ? 'lower' : 'upper');
    return { kase, stem: /** @type {any} */ (measureFont(s.font, masterId))[kase]?.stem ?? null };
  }

  /**
   * Measure one letter as a designer reads it, in pens (the median of its stems, or of stems and bars for a letter with one stem; the same rule on both sides unless pen is given): stems, counters,
   * bars and their spurs, round or not. With region, the letter is the reference's ink there (pixels,
   * y down, as the image is seen); with glyph and no region, it is the glyph's outline; with both a
   * glyph and against: { image, region }, the glyph is scored against the reference's letter,
   * facet by facet. pen (pixels) reads the reference in the piece's pooled pen rather than the
   * letter's own, and then the drawing is read in the system's stem. A score also gives both sides'
   * facets and the ink overlap of the drawing set over the piece's letter, as a guide. CLI and API only until a keyed run adds it to the model's tool (rule X10).
   * @param {{ image?: string, region?: number[], glyph?: string, master?: string, against?: { image?: string, region: number[], pen?: number, slant?: number }, pen?: number, slant?: number, invert?: boolean, threshold?: number }} input
   */
  async function letter(input) {
    const piece = async (/** @type {string | undefined} */ image, /** @type {number[]} */ region) => {
      const hash = image != null ? imageHash(image) : null;
      if (!hash) throw new Error('reference letter: name the image as the chat does (image: "sha256:…") with the letter\'s region [x0, y0, x1, y1] in pixels');
      const r = await referenceFor(hash, { invert: input.invert ?? null, threshold: input.threshold ?? null });
      return referenceLetter(r, region, null, input.pen ?? input.against?.pen ?? null, input.slant ?? input.against?.slant ?? 0);
    };
    if (input.region && input.glyph && !input.against) throw new Error('reference letter: give region to measure the reference, glyph to measure the drawing, or glyph with against: {image, region} to score one against the other; region and glyph alone would leave one of them unread');
    if (input.region && !input.against) {
      const m = await piece(input.image, input.region);
      return { action: 'letter', of: 'the reference', ...m, facets: letterFacets(m) };
    }
    const { glyph, master, layer } = target(input);
    if (!layer) throw new Error(`reference letter: no glyph ${glyph}; draw it first, or give a region to measure the reference`);
    const ink = inkOf(layer, master.id).layer;
    // A piece read in its pooled pen is scored against a drawing read in the pen it was built with,
    // the system's stem, so a diagonal or a lone stem cannot shift the drawing's unit (a V or a W has
    // no upright stem to take a pen from).
    const pooled = input.pen ?? input.against?.pen ?? null;
    const { kase, stem: systemsStem } = systemStem(glyph, master.id);
    const stem = pooled != null ? systemsStem : null;
    const m = outlineLetter(ink.paths, master.metrics?.capHeight ?? 700, stem);
    const drawn = { action: 'letter', of: glyph, master: master.name, ...m, ...(stem ? { penFrom: `the system's ${kase}case stem` } : {}), facets: letterFacets(m) };
    if (!input.against) return drawn;
    const ref = await piece(input.against.image, input.against.region);
    const pieceFacets = letterFacets(ref);
    const score = scoreLetter(drawn.facets, pieceFacets);
    // Ink overlap is a guide beside the facets, never the score (lettering-seeds.md, 2026-12-14).
    const hash = /** @type {string} */ (imageHash(/** @type {string} */ (input.against.image)));
    const overlap = letterOverlap(await referenceFor(hash, { invert: input.invert ?? null, threshold: input.threshold ?? null }), input.against.region, ink.paths, input.against.slant ?? 0);
    return { action: 'letter', glyph, master: master.name, ...score, overlap, facets: { piece: pieceFacets, drawn: drawn.facets }, verdict: score.scored ? `${score.matched} of ${score.scored} facets within tolerance; error ${score.error} (under 1 is within)` : 'no facet to compare: the drawing and the reference read as different structures', ...(score.missing.length || score.extra.length ? { structure: { onlyInReference: score.missing, onlyInDrawing: score.extra } } : {}) };
  }

  /** The project's reference records, by id. */
  function records() {
    s.references ??= new Map();
    return /** @type {Map<string, SpecimenRecord>} */ (s.references);
  }

  /** A record changed: the next save writes the records (src/store/savedReferences.js). */
  function changed() { s.referencesRev = (s.referencesRev ?? 0) + 1; shared.emit('references'); }

  /**
   * Read a specimen page into a record: panels, every example glyph, traits and measured scores;
   * then show the model its character-set, detail and style panels, with their glyphs in reading
   * order, so it can label them. An id already in use is refused unless replace is true, so a
   * second read never drops the judgements on the first without being asked to.
   * @param {{ image?: string, id?: string, source?: Record<string, any>, replace?: boolean }} input
   */
  async function specimen(input) {
    const hash = input.image != null ? imageHash(input.image) : null;
    if (!hash) throw new Error('reference specimen: name the page image as the chat does (image: "sha256:…").');
    const att = s.images?.get(hash);
    if (!att) throw new Error(`reference specimen: no image sha256:${hash} in this chat or this project. Send it in the chat first.`);
    const id = input.id ?? `specimen-${hash.slice(0, 8)}`;
    const project = records(), prior = project.get(id);
    if (prior && input.replace !== true) throw new Error(`reference specimen: ${id} is already a record, with its labels and judgements; label it, pick another id, or pass replace: true to read it again from scratch`);
    const today = new Date().toISOString().slice(0, 10);
    const given = input.source ?? {};
    const source = { url: null, title: id, captured: today, how: 'image sent in the chat', licence: 'not stated', ...(given.url ? {} : { note: 'source not given; ask the person for the page address, designer and licence' }), ...given };
    const img = await decodeImage(att.bytes);
    const rec = ingestSpecimen(img, { id, source, hash: `sha256:${hash}` });
    // A lettering composition is a setting, but its shapes are what there is to label: shown too, after detail panels.
    const rank = (/** @type {any} */ p) => (p.tags.includes('lettering') ? 1.5 : SHOWN_KINDS.indexOf(p.kind));
    const eligible = rec.panels.filter((p) => SHOWN_KINDS.includes(p.kind) || p.tags.includes('lettering')).sort((a, b) => rank(a) - rank(b));
    const shown = eligible.slice(0, MAX_CROPS);
    const byId = new Map(rec.glyphs.map((g) => [g.id, g]));
    const panels = rec.panels.map((p) => ({ id: p.id, kind: p.kind, tags: p.tags, glyphs: p.glyphs.length }));
    const crops = [];
    for (const p of shown) crops.push({ panel: p.id, kind: p.kind, lettering: p.tags.includes('lettering'), ...(await cropOf(img, p.box, p.glyphs.map((g) => byId.get(g)), p.tags.includes('lettering'))) });
    const text = {
      action: 'specimen', id, panels, traits: rec.traits.map((t) => t.statement),
      scores: rec.scores.filter((c) => c.position || c.grade != null).map((c) => ({ set: c.set, category: c.category, position: c.position?.label ?? c.position?.value ?? null, grade: c.grade, confidence: c.confidence, basis: c.basis })),
      toJudge: [...new Set(rec.scores.filter((c) => c.basis === 'judged').map((c) => c.category))],
      sets: [...new Set(rec.scores.map((c) => c.set))],
      // A lettering composition's shapes overlap and do not sit on lines: each one's box, in the crop's pixels, finds it.
      images: crops.map((c) => ({ panel: c.panel, kind: c.kind, size: `${c.width}×${c.height} px`, lines: c.lines, ...(c.lettering ? { boxes: c.boxes } : {}) })),
      ...(eligible.length > shown.length ? { notShown: eligible.slice(MAX_CROPS).map((p) => p.id) } : {}),
      // Letters joined by swashes into one shape (issue #313): label each with every character it holds.
      ...(rec.glyphs.some((g) => g.fused) ? { fused: rec.glyphs.filter((g) => g.fused).map((g) => g.id), fusedLabels: 'a fused glyph is one connected shape that may hold several letters (joined by swashes, or a word drawn in one stroke): label it with every character it holds, in reading order (up to 32)' } : {}),
      next: 'label: name each glyph shown (labels, by id; the lines list ids left to right), confirm or correct panel kinds, and give the judged scores (with their set) and any trait code cannot measure',
    };
    // Publish the record and crops together, only while they still belong to this project.
    if (records() !== project || project.get(id) !== prior || s.images?.get(hash) !== att) throw new Error('Stale specimen');
    project.set(id, rec);
    changed();
    return { toolContent: text, toolImages: crops.map((c) => ({ media_type: 'image/png', data: toBase64(c.png) })) };
  }

  /**
   * A panel's crop, at most 768 px wide and 1,568 px tall (the chat's own cap on an image's long edge), and its glyph ids by line, left to right. Grey, except a lettering
   * panel, which keeps its colour: there a colour can be what tells one word from the next.
   */
  async function cropOf(/** @type {any} */ img, /** @type {number[]} */ box, /** @type {any[]} */ glyphs, colour = false) {
    const [x0, y0, x1, y1] = box;
    const k = Math.min(1, 768 / (x1 - x0), 1568 / (y1 - y0));
    const w = Math.max(1, Math.round((x1 - x0) * k)), h = Math.max(1, Math.round((y1 - y0) * k));
    const rgb = new Uint8Array(w * h * 3), idx = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const o = ((y0 + Math.floor(y / k)) * img.width + x0 + Math.floor(x / k)) * 4, i = y * w + x;
      // Composited onto white: a transparent PNG's clear pixels are often stored black.
      const a = img.rgba[o + 3] / 255, r = img.rgba[o] * a + 255 * (1 - a), g = img.rgba[o + 1] * a + 255 * (1 - a), b = img.rgba[o + 2] * a + 255 * (1 - a);
      rgb[3 * i] = Math.round(r); rgb[3 * i + 1] = Math.round(g); rgb[3 * i + 2] = Math.round(b);
      idx[i] = Math.round(0.299 * r + 0.587 * g + 0.114 * b);
    }
    // A lettering crop is sent in full colour: a palette bands soft edges and tinted paper.
    const png = colour ? await encodeRGBPNG(w, h, rgb) : await encodePalettePNG(w, h, idx, Array.from({ length: 256 }, (_, i) => [i, i, i]));
    /** @type {Map<number, string[]>} */
    const lines = new Map();
    for (const g of [...glyphs].sort((a, b) => a.line - b.line || a.box[0] - b.box[0])) lines.set(g.line, [...(lines.get(g.line) ?? []), g.id]);
    /** @type {Record<string, number[]>} */
    const boxes = {};
    for (const g of glyphs) boxes[g.id] = [g.box[0] - x0, g.box[1] - y0, g.box[2] - x0, g.box[3] - y0].map((v) => Math.round(v * k));
    return { png, width: w, height: h, lines: [...lines.values()], boxes };
  }

  /**
   * The model's judgement on a record: glyph labels, corrected panel kinds, judged scores and
   * traits. Each thing it sets is marked judged; a measured position or grade is never
   * overwritten. The whole call applies, or none of it does.
   * @param {{ id?: string, labels?: Record<string, unknown>, kinds?: Record<string, unknown>, judged?: any[], traits?: any[] }} input
   */
  function label(input) {
    const id = String(input.id ?? '');
    const rec = records().get(id);
    if (!rec) throw new Error(`reference label: no record ${id}; records: ${[...records().keys()].join(', ') || 'none (run reference specimen first)'}`);
    if (!['labels', 'kinds', 'judged', 'traits'].some((k) => input[k] && Object.keys(input[k]).length)) throw new Error('reference label: give labels, kinds, judged or traits; the call had none');
    /** @type {SpecimenRecord} */
    const next = structuredClone(rec);
    const fail = (/** @type {string} */ why) => { throw new Error(`reference label: ${why}`); };
    const glyphs = new Map(next.glyphs.map((g) => [g.id, g]));
    for (const [g, ch] of Object.entries(input.labels ?? {})) {
      const glyph = glyphs.get(g);
      if (!glyph) fail(`no glyph ${g} in ${id}; use the ids the specimen action listed`);
      const most = glyph.fused ? 32 : 4;
      if (typeof ch !== 'string' || !ch.trim() || [...ch].length > most) fail(`the label for ${g} is ${JSON.stringify(ch)}; give the character it shows, as text (one to ${most === 4 ? 'four' : `${most}, the letters a fused glyph holds`} characters)`);
      Object.assign(glyph, { character: ch, judged: ['character', 'style'] });
    }
    for (const [p, kind] of Object.entries(input.kinds ?? {})) {
      const panel = next.panels.find((x) => x.id === p);
      if (!panel) fail(`no panel ${p} in ${id}`);
      if (!PANEL_KINDS.includes(/** @type {any} */ (kind))) fail(`${JSON.stringify(kind)} is not a panel kind; one of ${PANEL_KINDS.join(', ')}`);
      const measured = panel.measuredKind ?? panel.kind;
      if (kind === measured) { panel.kind = measured; panel.basis = 'measured'; delete panel.measuredKind; }
      else Object.assign(panel, { measuredKind: measured, kind, basis: 'judged' });
    }
    const sets = [...new Set(next.scores.map((c) => c.set))];
    for (const j of input.judged ?? []) {
      if (!RUBRIC.includes(j.category)) fail(`${j.category} is not a rubric category; one of ${RUBRIC.join(', ')}`);
      const mine = sets.filter((x) => next.scores.some((c) => c.set === x && c.category === j.category));
      const set = j.set ?? (mine.length === 1 ? mine[0] : sets.length === 1 ? sets[0] : null);
      if (set == null) fail(`say which set ${j.category} is judged on (set); the record scores ${sets.join(', ')}`);
      if (!sets.includes(set) && !next.panels.some((x) => x.id === set)) fail(`${set} is not a set or panel of ${id}; the record scores ${sets.join(', ')}`);
      const at = next.scores.findIndex((c) => c.category === j.category && c.set === set);
      const old = at >= 0 ? next.scores[at] : null;
      const measured = old?.basis === 'measured';
      const mine2 = new Set(old?.judged ?? []); // what the model set itself, which it may set again
      if (measured && old.position != null && !mine2.has('position') && j.position != null) fail(`${j.category} in ${set} is measured (${old.position.label ?? old.position.value}); give a note, not a new position`);
      if (measured && old.grade != null && !mine2.has('grade') && j.grade != null) fail(`${j.category} in ${set} is measured with grade ${old.grade}; give a note, not a new grade`);
      /** @type {SpecimenRecord['scores'][number]} */
      const score = old ? { ...old, evidence: [...old.evidence] } : { category: j.category, set, position: null, grade: null, confidence: null, basis: 'judged', evidence: [] };
      const judged = new Set(score.judged ?? []);
      if (j.position != null) { score.position = { value: j.position, scale: 'judged from the crops' }; judged.add('position'); }
      if (j.grade != null) { score.grade = j.grade; judged.add('grade'); }
      if (j.note) { score.note = [old?.note, j.note].filter(Boolean).join('; '); judged.add('note'); }
      if (j.evidence?.length) score.evidence = [...new Set([...score.evidence, ...j.evidence])];
      if (!measured) { score.basis = 'judged'; if (j.confidence != null) score.confidence = j.confidence; }
      if (judged.size) score.judged = [...judged];
      if (at >= 0) next.scores[at] = score; else next.scores.push(score);
    }
    for (const t of input.traits ?? []) {
      const concept = typeof t?.concept === 'string' ? vocab.uid(t.concept) : null;
      if (!concept) fail(`trait concept ${JSON.stringify(t?.concept)} is not in the vocabulary; use one such as specimen:i-dot or specimen:ball-terminal, or specimen:trait with the words in the statement`);
      if (typeof t.statement !== 'string' || !t.statement.trim()) fail(`a trait needs a statement, in words, of what it is (${concept})`);
      next.traits.push({ concept, statement: t.statement, basis: 'judged', evidence: t.evidence ?? [] });
    }
    const bad = checkRecord(next);
    if (bad.length) fail(`the record would not be sound: ${bad.join('; ')}`);
    records().set(id, next);
    changed();
    const labelled = next.glyphs.filter((g) => g.character != null).length;
    const open = [...new Set(next.scores.filter((c) => c.basis === 'judged' && c.position == null && c.grade == null).map((c) => c.category))];
    return { action: 'label', id, labelled: `${labelled} of ${next.glyphs.length} glyphs`, stillToJudge: open, saved: `kept in the session; written to references/${id}.json when the project is saved` };
  }

  /** What an edit did, in a line the model can use. */
  function summary(res) {
    if (!res || typeof res !== 'object') return res;
    const { label, proposal, applied, changed, glyphs } = /** @type {any} */ (res);
    return { label, proposal: proposal ?? null, applied: applied ?? true, glyphs: glyphs ?? changed ?? null };
  }

  // For system fit: the ink overlap of an outline that is not in the font (a fit's candidate drawing)
  // set over a piece's letter, read from the same decoded image as reference letter.
  shared.overlapOnPiece = async (/** @type {string} */ image, /** @type {number[]} */ region, /** @type {any[]} */ paths, /** @type {boolean | null} */ invert = null, slant = 0) => {
    const hash = imageHash(image);
    if (!hash) throw new Error(`reference: image must be sha256: and 64 hex digits, as the chat names an image, not ${image}`);
    return letterOverlap(await referenceFor(hash, { invert }), region, paths, slant);
  };
  return { reference };
}

