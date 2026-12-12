// What each exported font is built from: one target per master and one per
// designspace instance, each resolved to plain layers (treatments drawn in),
// vertical metrics, font info and kerning.
//
//   exportTargets(font)                 -> [{ kind, id, familyName, styleName, location, userLocation, ... }]
//   resolveExportTarget(font, target, tree, srcDir) -> { layers: { [glyph]: layer }, metrics, info, kerning: Map('L R' -> value), problems }
//
// Instances follow the designspace format 5 spec (fontTools designspaceLib,
// https://fonttools.readthedocs.io/en/latest/designspaceLib/xml.html, read 11
// December 2026): a <dimension> xvalue is a design coordinate, a uservalue is a
// user coordinate mapped to design through the axis <map> elements, and an axis'
// minimum, default and maximum are user coordinates. Master locations in the
// model are design coordinates (src/store/ufo.js).

import { parseXML, elements, firstElement } from '../formats/xml.js';
import { parsePlist, num } from '../formats/plist.js';
import { join, toText } from '../formats/filePaths.js';
import { defaultMasterOf } from '../core/model.js';
import { mapToDesign } from '../formats/designspace.js';
import { liveLayer, treatmentEnv } from '../treatments/index.js';
import { drawOutSmart } from '../core/smart.js';
import { designModel } from '../core/variation.js';
import { pathArea } from '../core/model.js';

/** Design-space value -> user-space value, inverting the axis map (piecewise linear). */
export function mapToUser(axis, value) {
  const maps = [...(axis.inner ?? '').matchAll(/<map\s+input="([^"]+)"\s+output="([^"]+)"/g)].map((m) => [Number(m[2]), Number(m[1])]).sort((p, q) => p[0] - q[0]);
  if (!maps.length) return value;
  if (value <= maps[0][0]) return maps[0][1];
  for (let i = 1; i < maps.length; i++) {
    const [x0, y0] = maps[i - 1], [x1, y1] = maps[i];
    if (value <= x1) return x1 === x0 ? y1 : y0 + ((value - x0) / (x1 - x0)) * (y1 - y0);
  }
  return maps[maps.length - 1][1];
}

/** Axes in design coordinates: [{ tag, name, min, default, max, inner }]. */
export function exportAxes(font) {
  const def = defaultMasterOf(font);
  const ds = font.designspace?.axes ?? [];
  const tags = [...new Set([...ds.map((a) => a.tag), ...font.masters.flatMap((m) => Object.keys(m.location ?? {}))])];
  return tags.map((tag) => {
    const a = ds.find((x) => x.tag === tag);
    const vals = font.masters.map((m) => m.location?.[tag]).filter((v) => v != null);
    if (a) {
      const lo = mapToDesign(a, a.minimum), hi = mapToDesign(a, a.maximum);
      return { tag, name: a.name, inner: a.inner, min: Math.min(lo, ...vals), max: Math.max(hi, ...vals), default: def.location?.[tag] ?? mapToDesign(a, a.default) };
    }
    return { tag, name: tag, inner: '', min: Math.min(...vals), max: Math.max(...vals), default: def.location?.[tag] ?? vals[0] };
  });
}

/** The designspace's <instances>, read from the elements the model keeps as written. */
export function readInstances(font, axes = exportAxes(font)) {
  const out = [];
  const problems = [];
  for (const xml of font.designspace?.extra ?? []) {
    if (!/^\s*<instances[\s>]/.test(xml)) continue;
    const root = parseXML(xml);
    for (const el of elements(root, 'instance')) {
      const styleName = el.attrs.stylename ?? el.attrs.name ?? 'Instance';
      const loc = {};
      const locEl = firstElement(el, 'location');
      if (!locEl && el.attrs.location) { problems.push(`Instance ${styleName} uses a location label (${el.attrs.location}); labels are not read yet, so it is not exported.`); continue; }
      for (const d of locEl ? elements(locEl, 'dimension') : []) {
        const axis = axes.find((a) => a.name === d.attrs.name || a.tag === d.attrs.name);
        if (!axis) continue;
        if (d.attrs.xvalue != null) loc[axis.tag] = Number(d.attrs.xvalue);
        else if (d.attrs.uservalue != null) loc[axis.tag] = mapToDesign(axis, Number(d.attrs.uservalue));
      }
      for (const a of axes) loc[a.tag] ??= a.default;
      // Two instances with one style name still get ids of their own, so either can be chosen.
      let id = `instance:${styleName}`;
      for (let k = 2; out.some((t) => t.id === id); k++) id = `instance:${styleName}:${k}`;
      out.push({
        kind: 'instance', id, name: el.attrs.name ?? null,
        familyName: el.attrs.familyname ?? font.familyName, styleName,
        styleMapFamilyName: el.attrs.stylemapfamilyname, styleMapStyleName: el.attrs.stylemapstylename,
        postscriptFontName: el.attrs.postscriptfontname,
        location: loc, userLocation: Object.fromEntries(axes.map((a) => [a.tag, mapToUser(a, loc[a.tag])])),
      });
    }
  }
  return { instances: out, problems };
}

/** Every font an export can build: the masters, then the instances. */
export function exportTargets(font) {
  const axes = exportAxes(font);
  const masters = font.masters.map((m) => ({
    kind: 'master', id: m.id, familyName: font.familyName, styleName: m.name,
    styleMapFamilyName: m.ufo?.fontinfo?.styleMapFamilyName, styleMapStyleName: m.ufo?.fontinfo?.styleMapStyleName,
    postscriptFontName: m.ufo?.fontinfo?.postscriptFontName,
    location: { ...Object.fromEntries(axes.map((a) => [a.tag, a.default])), ...(m.location ?? {}) },
    userLocation: Object.fromEntries(axes.map((a) => [a.tag, mapToUser(a, m.location?.[a.tag] ?? a.default)])),
  }));
  const { instances, problems } = readInstances(font, axes);
  return { axes, targets: [...masters, ...instances], problems };
}

// ---------------------------------------------------------------- kerning

/** One master's kerning, flattened to glyph pairs by the UFO 3 lookup rules. */
export function flattenKerning(kerning, groups) {
  const side = (key, first) => {
    const prefix = first ? 'public.kern1.' : 'public.kern2.';
    if (key.startsWith(prefix)) return { glyphs: groups[key] ?? [], group: true };
    if (key.startsWith('public.kern')) return { glyphs: [], group: true }; // a group on the wrong side
    return { glyphs: [key], group: false };
  };
  // glyph-glyph beats glyph-group beats group-glyph beats group-group (UFO 3 kerning.plist, "Kerning Pair Types").
  const out = new Map(), rank = new Map();
  for (const [l, row] of Object.entries(kerning ?? {})) {
    const L = side(l, true);
    for (const [r, v] of Object.entries(row ?? {})) {
      const R = side(r, false);
      const pr = (L.group ? 0 : 2) + (R.group ? 0 : 1);
      for (const a of L.glyphs) for (const b of R.glyphs) {
        const k = `${a} ${b}`;
        if ((rank.get(k) ?? -1) >= pr) continue;
        rank.set(k, pr);
        out.set(k, num(v));
      }
    }
  }
  return out;
}

function masterKerning(m, tree, srcDir) {
  if (!tree || !m.ufo?.dir) return new Map();
  const read = (f) => { const t = toText(tree.get(join(srcDir, m.ufo.dir, f))); return t ? parsePlist(t) : null; };
  return flattenKerning(read('kerning.plist') ?? {}, read('groups.plist') ?? {});
}

/** The default master's features.fea as text, or null when there is none (or no tree to read it from). */
export function featuresText(font, tree, srcDir = '') {
  const def = defaultMasterOf(font);
  if (!tree || !def?.ufo?.dir) return null;
  return toText(tree.get(join(srcDir, def.ufo.dir, 'features.fea'))) ?? null;
}

/**
 * Glyphs left out of binaries: public.skipExportGlyphs from the designspace
 * <lib>, as fontmake reads it when it builds from a designspace, else from the
 * default master's UFO lib. Profile glyphs of corner components are always left out.
 */
export function skipExportGlyphs(font) {
  // A corner component's profile glyph is a drawing tool, not a letter: it is never exported.
  const profiles = new Set(Object.values(font.glyphs ?? {}).flatMap((g) => Object.values(g.layers).flatMap((l) => (l.treatments ?? []).filter((t) => t.type === 'cornerComponent').map((t) => t.params?.source))));
  const names = Object.values(font.glyphs ?? {}).filter((g) => profiles.has(g.id) || profiles.has(g.name)).map((g) => g.name);
  return new Set([...listedSkips(font), ...names]);
}

function listedSkips(font) {
  for (const xml of font.designspace?.extra ?? []) {
    if (!/^\s*<lib[\s>]/.test(xml)) continue;
    const dict = firstElement(parseXML(xml), 'dict');
    if (!dict) continue;
    const lib = parsePlist(`<plist version="1.0">${xml.slice(xml.indexOf('<dict'), xml.lastIndexOf('</lib>'))}</plist>`);
    if (Array.isArray(lib?.['public.skipExportGlyphs'])) return new Set(lib['public.skipExportGlyphs']);
  }
  return new Set(defaultMasterOf(font).ufo?.lib?.['public.skipExportGlyphs'] ?? []);
}

// ---------------------------------------------------------------- layers

const INFO_NUMBERS = ['italicAngle', 'postscriptUnderlinePosition', 'postscriptUnderlineThickness', 'openTypeOS2TypoAscender', 'openTypeOS2TypoDescender', 'openTypeOS2TypoLineGap', 'openTypeOS2WinAscent', 'openTypeOS2WinDescent', 'openTypeHheaAscender', 'openTypeHheaDescender', 'openTypeHheaLineGap', 'openTypeOS2StrikeoutPosition', 'openTypeOS2StrikeoutSize'];
const METRICS = ['ascender', 'descender', 'xHeight', 'capHeight'];

/**
 * A layer as the font binary draws it: live treatments drawn in, then smart placements drawn out at their values.
 * A treatment that could not be drawn (its target is gone) is added to `skipped`, so export can name it.
 */
function drawn(font, layer, masterId, skipped = null, glyph = layer.glyph) {
  let treated = layer;
  if (layer.treatments?.length) {
    const r = liveLayer(layer, treatmentEnv(font, masterId));
    treated = r.layer;
    const master = font.masters.find((m) => m.id === masterId)?.name ?? masterId;
    for (const s of r.skipped) skipped?.push({ glyph, master, id: s.id, target: s.target, reason: s.reason });
  }
  return drawOutSmart(font, { ...treated, masterId });
}

/**
 * The error, or the notes, for live treatments a target could not draw. By default
 * the target is not built; omitSkipped builds it without them and names each one.
 */
export function skippedTreatments(label, skipped, { omitSkipped = false } = {}) {
  if (!skipped?.length) return [];
  const list = skipped.map((s) => `${s.glyph} ${s.id} at ${s.target} in ${s.master}`);
  if (omitSkipped) return list.map((x) => `Omitted live treatment (its target is gone): ${x}. The project keeps it.`);
  throw new Error(`${label}: ${skipped.length} live treatment${skipped.length === 1 ? '' : 's'} cannot be drawn because the target is gone: ${list.slice(0, 5).join(', ')}${list.length > 5 ? ' ...' : ''}. Undo the edit that removed it, move or remove the treatment, or export with --omit-skipped to build without it. The project can still be saved.`);
}

/** Below this many square units a blended contour has collapsed (a point or a line). */
const COLLAPSED = 1;

/**
 * Closed contours whose every source has area but whose blend has none, as when
 * the masters start a contour at different corners and opposite corners meet: a
 * reason for each (blocks the target). `hints` gets contours that kept less than three
 * quarters of the area their sources predict (a review hint only, never a block).
 */
function collapsedContours(sources, blended, weights, hints, glyph) {
  const reasons = [];
  blended.paths.forEach((p, i) => {
    if (!p.closed || p.points.filter((q) => q.kind === 'node').length < 3) return;
    const areas = sources.map((l) => Math.abs(pathArea(l.paths[i])));
    if (areas.some((a) => a < COLLAPSED)) return;
    const area = Math.abs(pathArea(p));
    const expected = Math.abs(areas.reduce((s, a, k) => s + weights[k] * a, 0));
    if (area < COLLAPSED) {
      reasons.push(`contour ${p.id} collapses to no area here although every source has area (${areas.map((a) => Math.round(a)).join(', ')}); the masters probably start it at different points`);
    } else if (hints && area < 0.75 * expected) {
      hints.push(`${glyph}: contour ${p.id} keeps ${Math.round(area)} of the ${Math.round(expected)} square units its sources predict; check that the masters start it at the same point.`);
    }
  });
  return reasons;
}

/** Interpolate layers that share their structure; null and a reason when they do not. */
function blendLayers(layers, weights, glyph, hints = null) {
  const [first] = layers;
  for (const l of layers.slice(1)) {
    if (l.paths.length !== first.paths.length) return { reason: 'path counts differ between masters' };
    for (let i = 0; i < l.paths.length; i++) {
      const a = first.paths[i], b = l.paths[i];
      if (a.closed !== b.closed || a.points.length !== b.points.length) return { reason: `path ${i + 1} differs between masters` };
      for (let j = 0; j < a.points.length; j++) if (a.points[j].kind !== b.points[j].kind) return { reason: `path ${i + 1} has a node in one master where another has a handle` };
    }
    const ca = first.components ?? [], cb = l.components ?? [];
    if (ca.length !== cb.length || ca.some((c, i) => c.base !== cb[i].base)) return { reason: 'components differ between masters' };
  }
  const mix = (get) => layers.reduce((s, l, k) => s + weights[k] * get(l), 0);
  const layer = {
    glyph, masterId: 'export', width: mix((l) => l.width),
    paths: first.paths.map((p, i) => ({
      id: p.id, closed: p.closed,
      points: p.points.map((pt, j) => ({ ...pt, x: mix((l) => l.paths[i].points[j].x), y: mix((l) => l.paths[i].points[j].y) })),
    })),
    ...(first.components?.length ? {
      components: first.components.map((c, i) => ({ ...c, transform: c.transform.map((_, t) => mix((l) => l.components[i].transform[t])) })),
    } : {}),
  };
  const collapsed = collapsedContours(layers, layer, weights, hints, glyph);
  if (collapsed.length) return { reason: collapsed.join('; '), collapse: true };
  return { layer };
}

/**
 * The layers, metrics, info and kerning of one target. Layers carry no
 * treatments (they are drawn in) and masterId 'export'.
 */
export function resolveExportTarget(font, target, { tree = null, srcDir = '', axes = exportAxes(font) } = {}) {
  const problems = [];
  const def = defaultMasterOf(font);
  if (target.kind === 'master') {
    const m = font.masters.find((x) => x.id === target.id);
    const layers = {}, skipped = [];
    for (const [name, g] of Object.entries(font.glyphs)) {
      const l = g.layers[m.id];
      if (l) layers[name] = { ...drawn(font, l, m.id, skipped, name), masterId: 'export' };
    }
    const info = { ...(def.ufo?.fontinfo ?? {}), ...(m.ufo?.fontinfo ?? {}) };
    return { layers, metrics: { ...m.metrics }, info, kerning: masterKerning(m, tree, srcDir), problems, skipped };
  }

  const model = designModel(font.masters.map((m) => m.location ?? {}), axes);
  const all = model.weights(target.location);
  const used = font.masters.map((m, i) => ({ m, w: all[i] })).filter(({ w }) => Math.abs(w) > 1e-12);
  const weights = used.map((u) => u.w);
  const layers = {}, skipped = [], hints = [];
  for (const [name, g] of Object.entries(font.glyphs)) {
    const src = used.map(({ m }) => g.layers[m.id]);
    if (src.some((l) => !l)) { problems.push({ glyph: name, problem: 'missing in a master this instance needs' }); continue; }
    const r = blendLayers(used.map(({ m }, k) => drawn(font, src[k], m.id, skipped, name)), weights, name, hints);
    if (r.reason) problems.push({ glyph: name, problem: r.reason, ...(r.collapse ? { collapse: true } : {}) });
    else layers[name] = r.layer;
  }
  const metrics = {};
  for (const k of METRICS) {
    const vals = used.map(({ m }) => m.metrics?.[k]);
    if (vals.every((v) => v != null)) metrics[k] = vals.reduce((s, v, i) => s + weights[i] * v, 0);
  }
  const info = { ...(def.ufo?.fontinfo ?? {}) };
  for (const k of INFO_NUMBERS) {
    const vals = used.map(({ m }) => num(m.ufo?.fontinfo?.[k] ?? def.ufo?.fontinfo?.[k]));
    if (vals.every((v) => typeof v === 'number')) info[k] = vals.reduce((s, v, i) => s + weights[i] * v, 0);
  }
  for (const k of ['styleMapFamilyName', 'styleMapStyleName', 'postscriptFontName']) delete info[k];
  const kerning = new Map();
  used.forEach(({ m }, i) => {
    for (const [k, v] of masterKerning(m, tree, srcDir)) kerning.set(k, (kerning.get(k) ?? 0) + weights[i] * v);
  });
  return { layers, metrics, info, kerning, problems, skipped, hints, weights: Object.fromEntries(used.map(({ m }, i) => [m.name, weights[i]])) };
}

/** One line naming a target, for choosing between targets: "m-bold (master Bold, wght 700)". */
function describeTarget(t) {
  const where = Object.entries(t.userLocation ?? {}).map(([tag, v]) => `${tag} ${v}`).join(', ');
  return `${t.id} (${t.kind} ${t.styleName}${where ? `, ${where}` : ''})`;
}

/**
 * The targets an otf or ttf export builds. `only` picks one by id, or by style
 * name (any case) when exactly one target has it; a style name that two targets
 * share is refused with their ids, so the wrong font is never built. `masters`
 * keeps the masters only.
 */
export function selectTargets(targets, { only = null, masters = false } = {}) {
  if (!only) return masters ? targets.filter((t) => t.kind === 'master') : targets;
  const byId = targets.filter((t) => t.id === String(only));
  if (byId.length) return byId;
  const byName = targets.filter((t) => t.styleName.toLowerCase() === String(only).toLowerCase());
  if (byName.length > 1) {
    throw new Error(`export: "${only}" names ${byName.length} fonts: ${byName.map(describeTarget).join('; ')}. Choose one by id, as in --only ${byName[0].id}.`);
  }
  if (!byName.length) throw new Error(`export: no master or instance named "${only}". Fonts: ${targets.map(describeTarget).join('; ')}`);
  return byName;
}

/**
 * File names that clash once case is folded (as on macOS and Windows disks and in
 * most zip tools): [{ fileName, targets: [styleName...] }]. Empty when every name is distinct.
 */
export function fileNameClashes(built) {
  const by = new Map();
  for (const f of built) {
    const k = f.fileName.toLowerCase();
    if (!by.has(k)) by.set(k, []);
    by.get(k).push(f);
  }
  return [...by.values()].filter((fs) => fs.length > 1).map((fs) => ({ fileName: fs[0].fileName, targets: fs.map((f) => f.target.id ?? f.target.styleName) }));
}
