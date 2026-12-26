// master namespace: addMaster, deleteMaster, setMaster, setDefaultMaster, setLocations.
//
// Font operations (scope 'font') on the font's masters. A master's id never
// changes; its name is a label. addMaster makes either an independent duplicate
// of another master (every layer, smart layer, component, anchor and live
// treatment deep-copied, so point ids still match across masters), empty
// layers in every glyph slot, or the blend of the masters at its location
// (the blend interpolate and export draw; issue #196). A metric or zone edit moves reference lines only,
// never artwork. Every operation compares the designspace after it with the one
// before (src/core/designspace.js) and fails with no change when it makes a new
// fault; a fault the font already had does not stop it, so each can be mended apart.

import { clone, makeLayer, defaultMasterOf } from '../core/model.js';
import { recordWithCopy, recordWithout } from '../core/skeleton.js';
import { axesOf, newDesignspaceFaults, designToUser, freeId, designAxesOf, nameSources } from '../core/designspace.js';
import { mastersAt, blendLayers, meetings, sourcesAt } from '../core/interpolate.js';
import { kerningMembership, isGroupKey } from '../core/kerning.js';
import { applyFields } from '../core/projectFields.js';
/** @import { Registry } from '../core/registry.js' */

const METRICS = ['ascender', 'capHeight', 'xHeight', 'baseline', 'descender'];
const masterRef = { type: 'string', description: 'A master, by id or name' };
const location = { type: 'object', additionalProperties: { type: 'number' }, description: 'Design coordinates by axis tag, such as { "wdth": 25 }' };
const metrics = {
  type: 'object',
  properties: Object.fromEntries(METRICS.map((k) => [k, { type: 'number' }])),
  additionalProperties: false,
  description: 'Vertical metrics in font units: ascender, capHeight, xHeight, baseline, descender',
};
const zones = {
  type: 'object',
  properties: Object.fromEntries(METRICS.map((k) => [k, { type: ['number', 'null'] }])),
  additionalProperties: false,
  description: 'Signed overshoot zone at each metric, in font units: 12 reaches 12 above the line, -12 below; null removes the zone',
};

/** A master by id or name, or a failure that lists the masters. */
export function mustMaster(font, ref, ctx) {
  const m = font.masters.find((x) => x.id === ref) ?? font.masters.find((x) => x.name === ref);
  if (!m) return ctx.fail(`no master ${ref}. Masters: ${font.masters.map((x) => `${x.name} (${x.id})`).join(', ')}`);
  return m;
}

/**
 * Fail with the faults of the designspace that an operation made (#930).
 * @param {any} font the font after it @param {any} ctx
 * @param {any} was the font before it: `{ ...font }`, taken before any field is assigned
 */
export function mustBeValid(font, ctx, was) {
  const made = new Set(newDesignspaceFaults(was, font).map((f) => f.text));
  if (made.size) return ctx.fail(`the designspace would be invalid: ${[...made].join('; ')}`);
}

/** The designspace record with every axis described (new objects; the input is not changed). */
export function withAxes(font) {
  return { ...(font.designspace ?? {}), axes: axesOf(font).map((a) => ({ ...a })) };
}

function checkTags(font, loc, ctx, who) {
  const tags = new Set(axesOf(font).map((a) => a.tag));
  for (const [tag, v] of Object.entries(loc ?? {})) {
    if (!tags.has(tag)) return ctx.fail(`${who}: ${tag} is not an axis of this font (axes: ${[...tags].join(', ') || 'none'}). Add it first with addAxis`);
    if (!Number.isFinite(v)) return ctx.fail(`${who}: ${tag} must be a number`);
  }
}

const slug = (s) => String(s).replace(/[^A-Za-z0-9]+/g, '') || 'Master';

/** A UFO folder name no other master uses. */
function freshDir(font, name) {
  const family = String(font.familyName ?? 'Font').replace(/[^A-Za-z0-9 _-]+/g, '').replace(/\s+/g, '') || 'Font';
  const taken = new Set(font.masters.map((m) => (m.ufo?.dir ?? '').toLowerCase()));
  let d = `${family}-${slug(name)}.ufo`, k = 2;
  while (taken.has(d.toLowerCase())) d = `${family}-${slug(name)}-${k++}.ufo`;
  return d;
}

/** Set the axis defaults to the default master's location (user coordinates), so the origin stays valid. */
function followOrigin(font) {
  const def = defaultMasterOf(font);
  font.designspace = withAxes(font);
  font.designspace.axes = font.designspace.axes.map((a) => {
    const at = def.location?.[a.tag];
    if (at == null) return a;
    const user = designToUser(a, at);
    return { ...a, default: user, minimum: Math.min(a.minimum, user), maximum: Math.max(a.maximum, user) };
  });
}


// designAxesOf moved to core/designspace.js so core can blend a layer's components (#251 follow-up).
export { designAxesOf };

const round3 = (/** @type {number} */ x) => Math.round(x * 1000) / 1000;
/** Round half away from zero, so -2.5 and 2.5 both move out to -3 and 3. */
const roundOut = (/** @type {number} */ x) => Math.sign(x) * Math.round(Math.abs(x));
/** JSON with sorted keys, so two records that differ only in key order compare equal. */
const canon = (/** @type {any} */ v) => JSON.stringify(v, (_, x) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) : x));

/** Whether two layers carry the same live treatments, their ids aside. @param {any} a @param {any} b @returns {boolean} */
export function sameTreatments(a, b) {
  const plain = (/** @type {any} */ l) => canon((l?.treatments ?? []).map((/** @type {any} */ t) => { const { id: _i, ...rest } = t; return rest; }));
  return plain(a) === plain(b);
}

/** A kerning record's value in force in one master: the record itself, else the weaker records it falls back to (groups being the same in every master). */
function effectiveKern(/** @type {any} */ m, /** @type {string} */ l, /** @type {string} */ r) {
  const { first: m1, second: m2 } = kerningMembership(m.groups ?? {});
  const g1 = isGroupKey(l) ? null : m1.get(l)?.[0] ?? null, g2 = isGroupKey(r) ? null : m2.get(r)?.[0] ?? null;
  const k = m.kerning ?? {};
  for (const [a, b] of [[l, r], [l, g2], [g1, r], [g1, g2]]) if (a != null && b != null && k[a]?.[b] !== undefined) return Number(k[a][b]);
  return 0;
}

/**
 * The blend of the existing masters at a design location, for addMaster copy "interpolate" (#196): the masters
 * it draws from, and per glyph a layer and smart layers blended as export blends an instance there, marked
 * blended, donor (not compatible: the donor's drawing) or empty (not compatible and no donor layer).
 * Vertical metrics, zones and kerning blend too. Live treatments, layer libs and other fields come from the donor.
 * @param {any} font @param {Record<string, number>} location @param {string | undefined} from @param {string} id @param {any} ctx
 * @returns {any}
 */
function blendAt(font, location, from, id, ctx) {
  const axes = designAxesOf(font);
  for (const a of axes) {
    const v = location[a.tag];
    if (v != null && (v < a.min - 1e-9 || v > a.max + 1e-9)) return ctx.fail(`${a.tag} ${v} is outside the axis (${a.min} to ${a.max}, design coordinates); interpolate blends inside it only. Use copy "outlines" to start from one master`);
  }
  const at = Object.fromEntries(axes.map((a) => [a.tag, location[a.tag] ?? a.default]));
  /** @type {{ m: any, w: number }[]} */
  const used = mastersAt(font, at, axes);
  // The donor of everything that does not blend: the named master, else the one with the most weight.
  const donor = from != null ? mustMaster(font, from, ctx) : used.reduce((b, u) => (u.w > b.w ? u : b)).m;
  const ws = used.map((u) => u.w);
  /** @param {(m: any) => number} get */
  const mix = (get) => used.reduce((s, { m, w }) => s + w * get(m), 0);
  /** @type {Record<string, any>} */
  const glyphs = /** @type {Record<string, any>} */ ({});
  /** @type {string[]} */
  const notBlended = [], treatmentsDiffer = [], anchorsDropped = [];
  for (const [name, g] of Object.entries(font.glyphs)) {
    // A glyph with intermediate layers blends through them, as export draws it here (src/core/interpolate.js).
    const { src: here = [], problem } = sourcesAt(font, g, at, axes, used);
    // Layers of the glyph at one place leave it nothing to blend, so it starts as the donor's drawing and is named; for any other cause nothing is made (#934).
    if (problem && !meetings(font, name, axes).length) return ctx.fail(problem);
    const src = here.map((x) => x.layer);
    const gws = here.map((x) => x.w);
    const base = g.layers[donor.id];
    const r = problem ? { reason: problem } : src.some((l) => !l) ? { reason: 'missing in a master the location needs' } : blendLayers(src, gws, name);
    if (r.reason || !r.layer) {
      notBlended.push(`${name} (${r.reason}${base ? `; it has ${donor.name}'s drawing` : '; it is empty'})`);
      glyphs[name] = { status: base ? 'donor' : 'empty' };
      continue;
    }
    const b = /** @type {any} */ (r.layer);
    // Ids come from the first contributing layer; seq must stay past every id any of them issued.
    const idSource = src[0];
    const seq = Math.max(...src.map((l) => l.seq ?? 0), base?.seq ?? 0);
    const firstAnchors = new Map((idSource.anchors ?? []).map((/** @type {any} */ a) => [a.name, a]));
    const anchors = (b.anchors ?? []).map((/** @type {any} */ a) => ({ ...firstAnchors.get(a.name), id: a.id, name: a.name, x: round3(a.x), y: round3(a.y) }));
    const names = new Set(src.flatMap((l) => (l.anchors ?? []).map((/** @type {any} */ a) => a.name)));
    if (names.size > anchors.length) anchorsDropped.push(`${name} (${[...names].filter((n) => !anchors.some((/** @type {any} */ a) => a.name === n)).join(', ')})`);
    const heights = src.map((l) => l.height);
    if (!src.every((l) => sameTreatments(l, base))) treatmentsDiffer.push(name);
    const { idEpoch: _e, seq: _s, ...rest } = clone(base ?? makeLayer(name, id, b.width));
    const layer = {
      ...rest, masterId: id, width: round3(b.width), seq, ...(idSource.idEpoch ? { idEpoch: idSource.idEpoch } : {}),
      ...(heights.every((h) => Number.isFinite(h)) ? { height: round3(src.reduce((sum, l, n) => sum + gws[n] * (l.height ?? 0), 0)) } : {}),
      paths: b.paths.map((/** @type {any} */ p) => ({ ...p, points: p.points.map((/** @type {any} */ q) => ({ ...q, x: round3(q.x), y: round3(q.y) })) })),
      anchors,
      components: (b.components ?? []).map((/** @type {any} */ c, /** @type {number} */ k) => {
        // Smart values blend key by key where every master sets them; otherwise the first master's.
        const vals = src.map((l) => l.components?.[k]?.values ?? {});
        const keys = Object.keys(vals[0]).filter((key) => vals.every((v) => Number.isFinite(v[key])));
        return { ...c, transform: c.transform.map(round3), ...(keys.length ? { values: { ...vals[0], ...Object.fromEntries(keys.map((key) => [key, round3(vals.reduce((s, v, n) => s + gws[n] * v[key], 0))])) } } : {}) };
      }),
    };
    if (!layer.anchors.length && !base?.anchors) delete layer.anchors;
    if (!layer.components.length && !base?.components) delete layer.components;
    // Smart layers blend by id, as export draws a part at this location.
    let smart = null;
    const sls = used.map(({ m }) => g.smartLayers?.[m.id] ?? []);
    if (sls.some((x) => x.length)) {
      const ok = sls.every((x) => x.length === sls[0].length && x.every((/** @type {any} */ l, /** @type {number} */ n) => l.id === sls[0][n].id));
      const mixed = ok ? sls[0].map((/** @type {any} */ l0, /** @type {number} */ n) => {
        const rr = blendLayers(sls.map((x) => x[n]), ws, name);
        if (rr.reason || !rr.layer) return null;
        const bl = /** @type {any} */ (rr.layer);
        return { ...clone(l0), masterId: id, width: round3(bl.width), paths: bl.paths.map((/** @type {any} */ p) => ({ ...p, points: p.points.map((/** @type {any} */ q) => ({ ...q, x: round3(q.x), y: round3(q.y) })) })), ...(bl.anchors ? { anchors: bl.anchors.map((/** @type {any} */ a) => ({ ...a, x: round3(a.x), y: round3(a.y) })) } : {}) };
      }) : [];
      if (ok && mixed.every(Boolean)) smart = mixed;
      else notBlended.push(`${name} (its smart layers differ between masters; they are ${donor.name}'s)`);
    }
    glyphs[name] = { status: 'blended', layer, smart };
  }
  const metricKeys = METRICS.filter((k) => used.every(({ m }) => Number.isFinite(m.metrics?.[k])));
  const metricsAt = Object.fromEntries(metricKeys.map((k) => [k, Math.round(mix((m) => m.metrics[k]))]));
  const zoneKeys = METRICS.filter((k) => used.every(({ m }) => Number.isFinite(m.zones?.[k])));
  const zonesAt = zoneKeys.length ? Object.fromEntries(zoneKeys.map((k) => [k, roundOut(mix((m) => m.zones[k]))])) : null;
  // Kerning blends record by record when every master holds it in the model with the same groups. A record
  // one master lacks counts there at the value that master falls back to (its group kerning), as export reads it.
  /** @type {Record<string, Record<string, number>> | null} */
  let kerning = null;
  const sameGroups = used.every(({ m }) => canon(m.groups ?? {}) === canon(used[0].m.groups ?? {}));
  if (used.every(({ m }) => m.kerning) && sameGroups) {
    /** @type {Record<string, Record<string, number>>} */
    const k = /** @type {Record<string, any>} */ ({});
    for (const { m } of used) for (const [l, row] of Object.entries(m.kerning)) for (const r of Object.keys(row)) {
      k[l] ??= {};
      k[l][r] ??= roundOut(mix((x) => effectiveKern(x, l, r)));
    }
    kerning = k;
  }
  const kerningOnDisk = !kerning && used.some(({ m }) => m.kerning || m.groups);
  return { used, donor, glyphs, notBlended, treatmentsDiffer, anchorsDropped, metrics: metricsAt, zones: zonesAt, kerning, kerningOnDisk, groups: kerning ? clone(used[0].m.groups ?? {}) : null };
}

/** @param {Registry} registry */
export function register(registry) {
  registry.define({
    name: 'addMaster',
    namespace: 'master',
    scope: 'font',
    inverse: 'deleteMaster',
    summary: 'Add a master at a location on the existing axes, with its own id and UFO folder. copy "outlines" (default) duplicates the master from (default: the default master) with the same point ids; "empty" gives every glyph an empty layer; "interpolate" draws every glyph as the masters blend there, so it starts compatible.',
    args: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'The new master\'s name, such as Condensed' },
        location,
        from: masterRef,
        copy: { enum: ['outlines', 'empty', 'interpolate'], description: 'outlines (default): an independent duplicate; empty: empty layers in every glyph; interpolate: the blend of the masters at the location' },
        metrics,
        id: { type: 'string', description: 'The new master id; default from the name' },
      },
      required: ['name', 'location'],
      additionalProperties: false,
    },
    effects: { structural: true },
    masters: 'all',
    example: { name: 'Condensed', location: { wdth: 25 }, from: 'Regular', copy: 'outlines' },
    run(font, args, ctx) {
      const was = { ...font };
      const copy = args.copy ?? 'outlines';
      if (font.masters.some((m) => m.name === args.name)) return ctx.fail(`a master is already called ${args.name}; give the new one another name`);
      const id = args.id ?? (font.masters.some((m) => m.id === slug(args.name)) ? freeId(font.masters.map((m) => m.id), `${slug(args.name)}-`) : slug(args.name));
      if (font.masters.some((m) => m.id === id)) return ctx.fail(`a master already has the id ${id}`);
      checkTags(font, args.location, ctx, 'addMaster');
      const fill = args.from != null ? mustMaster(font, args.from, ctx) : defaultMasterOf(font);
      const location = { ...(fill.location ?? {}), ...args.location };
      const blend = copy === 'interpolate' ? blendAt(font, location, args.from, id, ctx) : null;
      const donor = blend?.donor ?? fill;
      const duplicate = copy !== 'empty';
      const master = {
        id, name: args.name, location,
        metrics: { ...clone(donor.metrics ?? {}), ...(blend?.metrics ?? {}), ...(args.metrics ?? {}) },
        ...(donor.zones ? { zones: { ...clone(donor.zones), ...(blend?.zones ?? {}) } } : {}),
        // Kerning lives on the master: a duplicate starts with the donor's groups and pairs.
        ...(blend?.kerning ? { groups: blend.groups, kerning: blend.kerning } : {}),
        ...(!blend?.kerning && duplicate && donor.groups ? { groups: clone(donor.groups) } : {}),
        ...(!blend?.kerning && duplicate && donor.kerning ? { kerning: clone(donor.kerning) } : {}),
        ufo: {
          dir: freshDir(font, args.name),
          fontinfo: duplicate ? clone(donor.ufo?.fontinfo ?? {}) : {},
          lib: duplicate ? clone(donor.ufo?.lib ?? {}) : {},
          layers: duplicate ? clone(donor.ufo?.layers ?? []) : [],
          contents: {},
          // Files Stemma does not model (features, backgrounds) are copied from the donor's folder on save.
          ...(duplicate && donor.ufo?.dir ? { copyFrom: donor.ufo.dir } : {}),
        },
      };
      const missing = [], smart = [];
      const glyphs = /** @type {Record<string, any>} */ ({});
      for (const [name, g] of Object.entries(font.glyphs)) {
        const from = g.layers[donor.id];
        const b = blend?.glyphs[name];
        if (!from && b?.status !== 'blended' && b?.status !== 'empty') missing.push(name);
        const width = from?.width ?? Object.values(g.layers)[0]?.width ?? 0;
        const layer = b?.status === 'blended' ? b.layer : duplicate && from ? { ...clone(from), masterId: id } : makeLayer(name, id, width);
        const next = { ...g, layers: { ...g.layers, [id]: layer } };
        // What draw kept of the donor's letter is true of its copy; a blend or an empty layer is no drawing (src/core/skeleton.js).
        if (g.skeleton) next.skeleton = copy === 'outlines' && from ? recordWithCopy(g.skeleton, donor.id, id) : recordWithout(g.skeleton, id);
        const sl = g.smartLayers?.[donor.id];
        if (b?.smart) {
          next.smartLayers = { ...g.smartLayers, [id]: b.smart };
          smart.push(name);
        } else if (sl?.length && duplicate) {
          next.smartLayers = { ...g.smartLayers, [id]: sl.map((l) => ({ ...clone(l), masterId: id })) };
          smart.push(name);
        } else if (sl?.length) smart.push(name);
        glyphs[name] = next;
      }
      font.glyphs = glyphs;
      font.masters = [...font.masters, nameSources({ ...font, masters: [...font.masters, master] }).at(-1)];
      // The new master draws from its donor's system spec until it is given its own.
      const sys = /** @type {any} */ (font.settings?.font?.system);
      if (sys?.masters?.[donor.id]) Object.assign(font, applyFields(font, { system: { ...sys, masters: { ...sys.masters, [id]: structuredClone(sys.masters[donor.id]) } } }));
      font.designspace = withAxes(font);
      mustBeValid(font, ctx, was);
      const list = (/** @type {string[]} */ xs) => `${xs.slice(0, 20).join(', ')}${xs.length > 20 ? `, and ${xs.length - 20} more` : ''}`;
      if (missing.length) ctx.warn('incompleteCoverage', `${missing.length} glyph${missing.length === 1 ? ' has' : 's have'} no ${donor.name} layer, so ${missing.length === 1 ? 'it gets' : 'they get'} an empty one in ${args.name}: ${list(missing)}`);
      if (blend?.notBlended.length) ctx.warn('notBlended', `not blended in ${args.name}: ${list(blend.notBlended)}`);
      if (blend?.treatmentsDiffer.length) ctx.warn('treatmentsFromDonor', `live treatments differ between the masters ${args.name} blends; it has ${donor.name}'s in ${list(blend.treatmentsDiffer)}`);
      if (blend?.anchorsDropped.length) ctx.warn('anchorsDropped', `anchors not in every master ${args.name} blends were left out: ${list(blend.anchorsDropped)}`);
      if (blend?.kerningOnDisk) ctx.warn('kerningCopied', `kerning was ${donor.kerning ? `copied from ${donor.name}` : `left out, as ${donor.name} has none`}, not blended: the masters' kerning groups differ, or one has no kerning`);
      if (blend?.used.some((/** @type {{ w: number }} */ { w }) => w < -1e-9)) ctx.warn('extrapolated', `${args.name} sits outside the region its masters span, so its blend extrapolates (weights ${blend.used.map((/** @type {{ m: any, w: number }} */ { m, w }) => `${m.name} ${+w.toFixed(3)}`).join(', ')})`);
      if (copy === 'empty' && smart.length) ctx.warn('smartLayersEmpty', `${smart.join(', ')} ${smart.length === 1 ? 'is a smart part' : 'are smart parts'}; ${args.name} has no smart layers for ${smart.length === 1 ? 'it' : 'them'} until you draw them`);
      return {
        created: [], master: { id, name: args.name, location: master.location, from: donor.id, copy, dir: master.ufo.dir },
        ...(blend ? { blendedFrom: Object.fromEntries(blend.used.map((/** @type {{ m: any, w: number }} */ { m, w }) => [m.name, Math.round(w * 1e6) / 1e6])), notBlended: blend.notBlended } : {}),
        glyphs: Object.keys(glyphs).length, missing, smartLayers: duplicate ? smart : [],
      };
    },
  });

  registry.define({
    name: 'deleteMaster',
    namespace: 'master',
    scope: 'font',
    summary: 'Delete a master and its layer in every glyph. The default master cannot be deleted (make another the default first), nor the last one. Its UFO folder is left on disk.',
    args: { type: 'object', properties: { master: masterRef }, required: ['master'], additionalProperties: false },
    effects: { structural: true, destructive: true },
    masters: 'all',
    example: { master: 'Condensed' },
    run(font, { master }, ctx) {
      const was = { ...font };
      const m = mustMaster(font, master, ctx);
      if (font.masters.length === 1) return ctx.fail('a font keeps at least one master');
      if (defaultMasterOf(font).id === m.id) return ctx.fail(`${m.name} is the default master; make another master the default first (setDefaultMaster)`);
      const followers = (font.designspace?.instances ?? []).filter((i) => i.linkedMaster === m.id);
      if (followers.length) return ctx.fail(`instance${followers.length === 1 ? '' : 's'} ${followers.map((i) => i.styleName).join(', ')} follow${followers.length === 1 ? 's' : ''} ${m.name}; unlink ${followers.length === 1 ? 'it' : 'them'} first (setInstance linkedMaster null)`);
      const goneIntermediates = new Set((font.designspace?.intermediates ?? []).filter((/** @type {any} */ im) => im.master === m.id).map((/** @type {any} */ im) => im.id));
      const glyphs = /** @type {Record<string, any>} */ ({});
      for (const [name, g] of Object.entries(font.glyphs)) {
        const { [m.id]: _gone, ...layers } = g.layers;
        const next = { ...g, layers };
        if (g.smartLayers?.[m.id]) { const { [m.id]: _s, ...sl } = g.smartLayers; next.smartLayers = sl; }
        // A stored skeleton's values and outline hash for the master go with it, so a master added later
        // under the same id does not inherit them (src/core/skeleton.js).
        if (g.skeleton) next.skeleton = recordWithout(g.skeleton, m.id);
        if (g.intermediates && goneIntermediates.size) {
          const kept = Object.fromEntries(Object.entries(g.intermediates).filter(([id]) => !goneIntermediates.has(id)));
          if (Object.keys(kept).length) next.intermediates = kept; else delete next.intermediates;
        }
        glyphs[name] = next;
      }
      font.glyphs = glyphs;
      // Its intermediate layers live in its UFO, so they go with it.
      if (goneIntermediates.size) font.designspace = { ...font.designspace, intermediates: (font.designspace?.intermediates ?? []).filter((/** @type {any} */ im) => im.master !== m.id) };
      font.masters = font.masters.filter((x) => x.id !== m.id);
      const sys = /** @type {any} */ (font.settings?.font?.system);
      if (sys?.masters?.[m.id]) {
        const { [m.id]: _sys, ...kept } = sys.masters;
        const next = { ...sys, masters: kept };
        if (!Object.keys(kept).length) delete next.masters;
        Object.assign(font, applyFields(font, { system: Object.keys(next).length ? next : undefined }));
      }
      mustBeValid(font, ctx, was);
      return { deleted: [], master: { id: m.id, name: m.name } };
    },
  });

  registry.define({
    name: 'setMaster',
    namespace: 'master',
    scope: 'font',
    summary: 'Change a master\'s name, location (design coordinates), vertical metrics or overshoot zones. Metrics and zones move reference lines only: no outline moves. Values not given stay as they are.',
    args: {
      type: 'object',
      properties: { master: masterRef, name: { type: 'string' }, location, metrics, zones },
      required: ['master'],
      additionalProperties: false,
    },
    effects: { idempotent: true },
    masters: 'all',
    example: { master: 'Condensed', metrics: { xHeight: 520 }, zones: { xHeight: 12 } },
    run(font, args, ctx) {
      const was = { ...font };
      const m = mustMaster(font, args.master, ctx);
      if (args.name != null && args.name !== m.name && font.masters.some((x) => x.name === args.name)) return ctx.fail(`a master is already called ${args.name}`);
      if (args.location) checkTags(font, args.location, ctx, 'setMaster');
      const next = { ...m };
      if (args.name != null) next.name = args.name;
      if (args.location) next.location = { ...(m.location ?? {}), ...args.location };
      if (args.metrics) next.metrics = { ...(m.metrics ?? {}), ...args.metrics };
      if (args.zones) {
        const z = { ...(m.zones ?? {}) };
        for (const [k, v] of Object.entries(args.zones)) { if (v === null) delete z[k]; else z[k] = v; }
        next.zones = z;
      }
      font.masters = font.masters.map((x) => (x.id === m.id ? next : x));
      if (args.location && defaultMasterOf(font).id === m.id) followOrigin(font);
      mustBeValid(font, ctx, was);
      const changed = ['name', 'location', 'metrics', 'zones'].filter((k) => args[k] !== undefined);
      return { master: { id: m.id, name: next.name, location: next.location, metrics: next.metrics, zones: next.zones ?? null }, changed };
    },
  });

  registry.define({
    name: 'setDefaultMaster',
    namespace: 'master',
    scope: 'font',
    summary: 'Make a master the default (the origin of the designspace). Each axis\' default becomes that master\'s location, in user coordinates through the axis map.',
    args: { type: 'object', properties: { master: masterRef }, required: ['master'], additionalProperties: false },
    effects: { idempotent: true },
    masters: 'all',
    example: { master: 'Condensed' },
    run(font, { master }, ctx) {
      const was = { ...font };
      const m = mustMaster(font, master, ctx);
      font.defaultMaster = m.id;
      followOrigin(font);
      mustBeValid(font, ctx, was);
      return { defaultMaster: m.id, axes: Object.fromEntries((font.designspace?.axes ?? []).map((/** @type {any} */ a) => [a.tag, a.default])) };
    },
  });

  registry.define({
    name: 'setLocations',
    namespace: 'master',
    scope: 'font',
    summary: 'Move several masters at once, and optionally change the default master, as one change: swapping two masters\' locations passes through no conflict. masters maps a master to its new design location. Instances that follow a master move with it; other instances keep their place.',
    args: {
      type: 'object',
      properties: {
        masters: { type: 'object', additionalProperties: location, description: 'Master id or name -> { tag: design coordinate }' },
        defaultMaster: masterRef,
      },
      required: ['masters'],
      additionalProperties: false,
    },
    effects: { idempotent: true },
    masters: 'all',
    example: { masters: { Regular: { wdth: 25 }, Condensed: { wdth: 100 } }, defaultMaster: 'Condensed' },
    run(font, args, ctx) {
      const was = { ...font };
      const byId = new Map();
      for (const [ref, loc] of Object.entries(args.masters)) {
        const m = mustMaster(font, ref, ctx);
        checkTags(font, loc, ctx, 'setLocations');
        byId.set(m.id, loc);
      }
      font.masters = font.masters.map((m) => (byId.has(m.id) ? { ...m, location: { ...(m.location ?? {}), ...byId.get(m.id) } } : m));
      if (args.defaultMaster != null) font.defaultMaster = mustMaster(font, args.defaultMaster, ctx).id;
      if (args.defaultMaster != null || byId.has(defaultMasterOf(font).id)) followOrigin(font);
      mustBeValid(font, ctx, was);
      return { moved: Object.fromEntries(font.masters.filter((m) => byId.has(m.id)).map((m) => [m.id, m.location])), defaultMaster: defaultMasterOf(font).id };
    },
  });
}
