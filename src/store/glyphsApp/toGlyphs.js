// A Stemma font, opened from its saved UFOs, -> a Glyphs 3 .glyphs file.
// The reverse of toUFO.js, on the same glyphsLib mapping:
//   masters      -> fontMaster with axesValues and metricValues (ascender, cap height, x-height, baseline, descender)
//   glyphs       -> glyphname, unicode (decimal), category, subCategory, export = 0 from public.skipExportGlyphs
//                   or the com.schriftgestaltung.Glyphs.Export glyph lib key, kernLeft / kernRight from groups.plist
//   layers       -> the live outline (treatments drawn, as on the canvas), components and anchors
//   kerning.plist -> kerningLTR per master; public.kern1. -> @MMK_L_, public.kern2. -> @MMK_R_
//   features.fea -> one feature prefix, written as it is
//   default master -> the Variable Font Origin custom parameter (its id)
// What does not go: Stemma's own lib data (glyph ids, anatomy, node types,
// the treatment stack), background layers, guidelines, images, and UFO lib
// and fontinfo keys with no Glyphs field. The summary lists them.

import { write } from './openstep.js';
import { parsePlist } from '../../formats/plist.js';
import { parseXML, elements } from '../../formats/xml.js';
import { toText, join } from '../../formats/filePaths.js';
import { defaultMasterOf } from '../../core/model.js';
import { liveLayer, treatmentEnv } from '../../treatments/index.js';
import { skippedTreatments } from '../../export/sources.js';

const r5 = (v) => Math.round(v * 1e5) / 1e5;

/**
 * font: from loadProject. tree: Map(path -> bytes) of the project. sourcesDir:
 * the folder the designspace is in. Returns { text, doc, notes }: doc is the data, for a package.
 */
export function fontToGlyphs(font, tree, sourcesDir, { now = Date.now(), omitSkipped = false, label = 'export glyphs' } = {}) {
  const notes = new Set();
  // Live treatments that cannot be drawn (target gone or ambiguous): refused, or named with omitSkipped (#59).
  const skipped = [];
  const plistAt = (p) => { const t = toText(tree.get(p)); return t == null ? null : parsePlist(t); };
  const def = defaultMasterOf(font);
  const ufoDir = (m) => join(sourcesDir, m.ufo?.dir ?? '');
  const axes = font.designspace?.axes ?? [];
  const defLib = def.ufo?.lib ?? {};
  const groups = plistAt(join(ufoDir(def), 'groups.plist')) ?? {};
  const fea = toText(tree.get(join(ufoDir(def), 'features.fea')));
  const skipExport = new Set(defLib['public.skipExportGlyphs'] ?? []);

  const kernSide = {};
  const classes = [];
  for (const [g, members] of Object.entries(groups)) {
    const m = /^public\.kern([12])\.(.+)$/.exec(g);
    if (!m) { classes.push({ code: members.join(' '), name: g }); continue; }
    for (const name of members) (kernSide[name] ??= {})[m[1] === '1' ? 'kernRight' : 'kernLeft'] = m[2];
  }

  const fontMaster = font.masters.map((m) => {
    const mm = m.metrics ?? {};
    return {
      axesValues: axes.length ? axes.map((a) => r5(m.location?.[a.tag] ?? 0)) : undefined,
      id: m.id,
      metricValues: [{ pos: mm.ascender ?? 800 }, { pos: mm.capHeight ?? 700 }, { pos: mm.xHeight ?? 500 }, {}, { pos: mm.descender ?? -200 }],
      name: m.name,
    };
  });

  const glyphs = [];
  let treated = 0;
  for (const g of Object.values(font.glyphs)) {
    const layers = [];
    let anyTreated = false;
    for (const m of font.masters) {
      const base = g.layers[m.id];
      if (!base) continue;
      if (base.treatments?.length) anyTreated = true;
      let layer = base;
      if (base.treatments?.length) {
        const r = liveLayer(base, treatmentEnv(font, m.id));
        layer = r.layer;
        for (const k of r.skipped) skipped.push({ glyph: g.name, master: m.name, id: k.id, target: k.target, reason: k.reason, ...(k.ambiguous ? { ambiguous: true } : {}) });
      }
      const gl = glyphsLayer(m.id, layer, base, notes);
      if (g.axes?.length) Object.assign(gl, { partSelection: poles(g, base, notes) });
      layers.push(gl);
      // Smart layers: layers of the master, at their poles (src/core/smart.js).
      (g.smartLayers?.[m.id] ?? []).forEach((sl) => {
        layers.push({ ...glyphsLayer(m.id, sl, sl, notes), associatedMasterId: m.id, layerId: `${m.id}.${sl.smartId}`, name: smartLayerName(g, sl), partSelection: poles(g, sl, notes) });
      });
    }
    if (anyTreated) treated++;
    const exportFlag = skipExport.has(g.name) || g.layers[def.id]?.lib?.['com.schriftgestaltung.Glyphs.Export'] === false ? 0 : undefined;
    const u = g.unicodes ?? [];
    glyphs.push({
      category: g.category || undefined,
      export: exportFlag,
      glyphname: g.name,
      kernLeft: kernSide[g.name]?.kernLeft,
      kernRight: kernSide[g.name]?.kernRight,
      layers,
      partsSettings: g.axes?.length ? g.axes.map((a) => ({ name: a.name, bottomValue: a.min, topValue: a.max })) : undefined,
      subCategory: g.subCategory || undefined,
      unicode: u.length === 0 ? undefined : u.length === 1 ? u[0] : u,
    });
  }
  for (const n of skippedTreatments(label, skipped, { omitSkipped })) notes.add(n);
  if (treated) notes.add(`${treated} glyph${treated === 1 ? ' is' : 's are'} written with live treatments drawn in, as the canvas shows them; the treatments themselves stay in Stemma.`);

  const kerningLTR = {};
  for (const m of font.masters) {
    const k = plistAt(join(ufoDir(m), 'kerning.plist'));
    if (!k) continue;
    const side = (key, first) => String(key).replace(first ? /^public\.kern1\./ : /^public\.kern2\./, first ? '@MMK_L_' : '@MMK_R_');
    kerningLTR[m.id] = Object.fromEntries(Object.entries(k).map(([a, row]) => [side(a, true), Object.fromEntries(Object.entries(row).map(([b, v]) => [side(b, false), v]))]));
  }

  const info = def.ufo?.fontinfo ?? {};
  const properties = [];
  const prop = (key, v) => { if (v != null && v !== '') properties.push({ key, values: [{ language: 'dflt', value: String(v) }] }); };
  prop('copyrights', info.copyright);
  prop('designers', info.openTypeNameDesigner);
  prop('manufacturers', info.openTypeNameManufacturer);
  const single = (key, v) => { if (v) properties.push({ key, value: String(v) }); };
  single('designerURL', info.openTypeNameDesignerURL);
  single('manufacturerURL', info.openTypeNameManufacturerURL);

  const d = new Date(now);
  const date = `${d.toISOString().slice(0, 10)} ${d.toISOString().slice(11, 19)} +0000`;
  const doc = {
    '.appVersion': '3260',
    '.formatVersion': 3,
    axes: axes.length ? axes.map((a) => ({ name: a.name, tag: a.tag })) : undefined,
    classes: classes.length ? classes : undefined,
    // The default master by id, so a reader need not guess it from the names (glyphsLib's get_regular_master reads this first).
    customParameters: [{ name: 'Variable Font Origin', value: def.id }],
    date,
    familyName: font.familyName,
    featurePrefixes: fea && fea.trim() ? [{ code: fea, name: 'features.fea' }] : undefined,
    fontMaster,
    glyphs,
    kerningLTR: Object.keys(kerningLTR).length ? kerningLTR : undefined,
    metrics: [{ type: 'ascender' }, { type: 'cap height' }, { type: 'x-height' }, { type: 'baseline' }, { type: 'descender' }],
    properties: properties.length ? properties : undefined,
    unitsPerEm: font.unitsPerEm,
    versionMajor: info.versionMajor ?? 1,
    versionMinor: info.versionMinor ?? 0,
  };
  if (fea && fea.trim()) notes.add('Features go in as one prefix (features.fea, as written); Glyphs shows them as code, not as separate classes and features.');
  if (font.masters.some((m) => m.ufo?.layers?.length)) notes.add('Background and other UFO layers are not exported.');
  const linked = Object.values(font.glyphs).filter((g) => g.metricsKeys || Object.values(g.layers).some((l) => l.metricsKeys)).length;
  if (linked) notes.add(`${linked} glyph${linked === 1 ? ' has' : 's have'} spacing links; they are written as their current sidebearings, not as Glyphs metrics keys.`);
  return { text: write(doc), doc, notes: [...notes] };
}

/** A layer's place on a part's axes as Glyphs poles: 1 at the bottom value, 2 at the top; an axis in between has no pole. */
function poles(g, layer, notes) {
  const out = {};
  for (const a of g.axes) {
    const v = layer.location?.[a.name];
    if (v === undefined) continue;
    if (v === a.min) out[a.name] = 1;
    else if (v === a.max) out[a.name] = 2;
    else notes.add(`${g.name}: a smart layer sits between the ends of ${a.name}; Glyphs 3 files can only say bottom or top, so it is written with no pole on that axis.`);
  }
  return Object.keys(out).length ? out : undefined;
}

const smartLayerName = (g, sl) => g.axes.filter((a) => sl.location?.[a.name] !== undefined).map((a) => `${a.name} ${sl.location[a.name] === a.min ? 'bottom' : sl.location[a.name] === a.max ? 'top' : sl.location[a.name]}`).join(', ') || sl.smartId;

function glyphsLayer(masterId, layer, base, notes) {
  const shapes = layer.paths.map((p) => pathShape(p));
  // Components are in the model (glif.js reads them into layer.components); treatments do not touch them.
  for (const c of base.components ?? []) {
    const [xScale, xyScale, yxScale, yScale, xOffset, yOffset] = c.transform;
    const shape = componentShape({ base: c.base, xScale, xyScale, yxScale, yScale, xOffset, yOffset }, notes);
    if (c.values && Object.keys(c.values).length) shape.piece = c.values;
    if (c.bind) notes.add('Components that follow anchors live are exported at their current positions; the live link stays in Stemma.');
    shapes.push(shape);
  }
  const anchors = (base.anchors ?? []).map((a) => ({ name: a.name, pos: [r5(a.x), r5(a.y)] }));
  for (const raw of [...(base.ufoExtra?.top ?? []), ...(base.ufoExtra?.outline ?? [])]) {
    let el;
    try { el = parseXML(raw); } catch { continue; }
    if (el.name === 'anchor') anchors.push({ name: el.attrs.name ?? '', pos: [r5(+el.attrs.x || 0), r5(+el.attrs.y || 0)] });
    else if (el.name === 'component') shapes.push(componentShape(el.attrs, notes));
    else if (el.name === 'guideline') notes.add('Guidelines are not exported.');
    else if (el.name === 'image') notes.add('Background images are not exported.');
  }
  return { anchors: anchors.length ? anchors : undefined, layerId: masterId, shapes: shapes.length ? shapes : undefined, width: r5(layer.width ?? 0) };
}

/** A Stemma path -> Glyphs nodes. The UFO start node goes last, as Glyphs stores closed paths. */
function pathShape(path) {
  const pts = path.points;
  let handlesBefore = 0;
  const firstNode = pts.findIndex((p) => p.kind === 'node');
  // Handles before the first node (none after rotateToNode) and at the end belong to the first node's segment.
  if (path.closed) for (let i = pts.length - 1; i >= 0 && pts[i].kind === 'handle'; i--) handlesBefore++;
  const nodes = pts.map((p, i) => {
    if (p.kind === 'handle') { handlesBefore++; return [r5(p.x), r5(p.y), 'o']; }
    let t;
    if (!path.closed && i === firstNode) t = 'l';
    else if (p.ufoType === 'qcurve' || handlesBefore === 1) t = 'q';
    else t = handlesBefore === 0 ? 'l' : 'c';
    handlesBefore = 0;
    if (p.nodeType && p.nodeType !== 'corner') t += 's';
    // Glyphs has no super-smooth node: the smooth flag, and Stemma's type in the node's user data.
    return p.nodeType === 'g2' ? [r5(p.x), r5(p.y), t, { 'com.stemma.nodeType': 'g2' }] : [r5(p.x), r5(p.y), t];
  });
  if (path.closed && nodes.length) nodes.push(nodes.shift());
  return { closed: path.closed ? 1 : 0, nodes };
}

function componentShape(a, notes) {
  const xx = +(a.xScale ?? 1), xy = +(a.xyScale ?? 0), yx = +(a.yxScale ?? 0), yy = +(a.yScale ?? 1);
  const out = { ref: a.base };
  const sx = Math.hypot(xx, xy);
  const angle = Math.atan2(xy, xx);
  const sy = (xx * yy - xy * yx) / (sx || 1);
  if (Math.abs(xx * yx + xy * yy) > 1e-6 * Math.max(1, sx * sy)) notes.add('A slanted component is written without its slant.');
  if (Math.abs(angle) > 1e-9) out.angle = r5((angle * 180) / Math.PI);
  const dx = +(a.xOffset ?? 0), dy = +(a.yOffset ?? 0);
  if (dx || dy) out.pos = [r5(dx), r5(dy)];
  if (Math.abs(sx - 1) > 1e-9 || Math.abs(sy - 1) > 1e-9) out.scale = [r5(sx), r5(sy)];
  return out;
}
