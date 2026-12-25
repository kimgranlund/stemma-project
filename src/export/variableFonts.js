// Every variable font a designspace describes (issue #236), as fontTools 4.69.1 finds and splits
// them (designspaceLib/__init__.py getVariableFonts, designspaceLib/types.py getVFUserRegion,
// designspaceLib/split.py _extractSubSpace and _subsetRulesBasedOnConditions; read 13 December 2026),
// and as fontmake 3.12.2 names them (font_project.py _build_variable_fonts: the stem of the
// <variable-font> filename, else its name, plus .ttf; read 13 December 2026).
//
// A designspace with a <variable-fonts> element describes those fonts, each over a subset of the
// axes: a range on some, a single user value on others, and axes it does not list pinned at their
// default. With none, there is one variable font per combination of discrete-axis values, named
// <designspace basename>-VF plus -<tag><value> per discrete axis. With neither, there is the one
// variable font Stemma always built (Family-VF.ttf), and the plan says `single`.
//
// Each font is built from a sub-font (subsetFont): range axes clipped, pinned axes dropped, and
// only the masters, intermediate layers and named instances whose user location falls inside the
// region kept. Its default master is the one at the region's default.
//
//   variableFontPlan(font)            -> { single, fontInfo, fonts: [{ name, fileName, ranges, pinned, implicit, fontInfo, problem? }], problems }
//
// Each font's own font info (fontInfo, public.fontInfo) is the designspace root <lib>'s with the
// <variable-font>'s <lib> over it (split.py splitVariableFonts); compileVariable applies it over the
// default master's info. The single font takes the root's.
//   chooseVariableFonts(plan, only)   -> the fonts to build (one by name or file name, or all)
//   plannedVariableFiles(plan, only)  -> { files, clashes, refused, lines } for the export summary, the planned
//                                        derived italic (plan.italic, beside the one whole font) among the files
//   subsetFont(font, vf)              -> { font, dropped } or { problem }
//   compileVariableFonts(font, opts)  -> { fonts: [{ ...compileVariable font, vf }], failed, notes }

import { designAxes, mapToDesign, mapToUser, readInstances } from '../formats/designspace.js';
import { parseXML, elements, firstElement, sourceOf } from '../formats/xml.js';
import { strayLayers } from '../core/interpolate.js';
import { fileNameClashes } from './sources.js';
import { cannotVary, compileVariable, libFontInfo, variableFontInfo, endlessAxis } from './variable.js';
import { normalizeDerived, italicSuffix } from './derive.js';
import { postscriptName } from './compile.js';

/** @typedef {{ tag: string, name: string, min: number, max: number, default: number }} RangeAxis */
/** @typedef {{ tag: string, name: string, value: number }} PinnedAxis */
/** @typedef {{ name: string, fileName: string | null, problem?: string, ranges: RangeAxis[], pinned: PinnedAxis[], implicit: boolean, fontInfo: Record<string, any> | null, whole?: boolean }} VariableFontPlan */

/** A number as Python prints a float (fontTools names discrete values that way: ital0.0, wdth87.5). */
function pyFloat(v) {
  return Number.isInteger(v) ? v.toFixed(1) : String(v);
}

/** The designspace file's name without its extension, as fontTools takes the implicit fonts' base name. */
function designspaceBase(font) {
  const file = font.designspace?.file;
  if (!file) return `${String(font.familyName ?? 'Font').replace(/\s+/g, '')}`;
  const base = String(file).split(/[\\/]/).pop() ?? '';
  const dot = base.lastIndexOf('.');
  return dot > 0 ? base.slice(0, dot) : base;
}

/** A file stem that macOS and Windows can both store, or the reason it cannot be one. */
function safeStem(stem, what) {
  // eslint-disable-next-line no-control-regex
  if (!stem.trim() || /[\x00-\x1f:*?"<>|/\\]/.test(stem) || /[. ]$/.test(stem) || /^(con|prn|aux|nul|com\d|lpt\d)$/i.test(stem)) {
    return { problem: `${what} gives the file name "${stem}", which macOS or Windows cannot store` };
  }
  return { fileName: `${stem}.ttf` };
}

/**
 * The variable fonts the designspace describes.
 * @param {any} font
 * @returns {{ single: boolean, fontInfo: Record<string, any> | null, fonts: VariableFontPlan[], problems: string[], italic?: { fileName: string } }}
 */
export function variableFontPlan(font) {
  const userAxes = font.designspace?.axes ?? [];
  const problems = [];
  const root = variableFontInfo(font);
  if (root.problem) problems.push(`The designspace's root <lib> is not used for the variable fonts: ${root.problem}.`);
  const rootInfo = root.info;
  const fonts = [];
  const xml = (font.designspace?.extra ?? []).find((x) => /^\s*<variable-fonts[\s>]/.test(x));
  if (xml) {
    for (const vf of elements(parseXML(xml), 'variable-font')) {
      const name = vf.attrs.name ?? `VF${fonts.length + 1}`;
      const subsets = firstElement(vf, 'axis-subsets');
      const ranges = [], pinned = [];
      let problem = null;
      const listed = new Map(elements(subsets ?? { children: [] }, 'axis-subset').map((s) => [s.attrs.name, s.attrs]));
      for (const [axisName] of listed) {
        if (!userAxes.some((a) => a.name === axisName)) problem = `it names an axis ${axisName}, which the designspace does not have`;
      }
      for (const a of userAxes) {
        const s = listed.get(a.name);
        if (!s) { pinned.push({ tag: a.tag, name: a.name, value: a.default }); continue; }
        if (s.uservalue != null) { pinned.push({ tag: a.tag, name: a.name, value: Number(s.uservalue) }); continue; }
        if (a.values) { problem = `it gives the discrete axis ${a.name} a range; a discrete axis takes a uservalue`; continue; }
        const min = Math.max(s.userminimum != null ? Number(s.userminimum) : -Infinity, a.minimum);
        const max = Math.min(s.usermaximum != null ? Number(s.usermaximum) : Infinity, a.maximum);
        const def = Math.min(max, Math.max(min, s.userdefault != null ? Number(s.userdefault) : a.default));
        ranges.push({ tag: a.tag, name: a.name, min, max, default: def });
      }
      const fileAttr = vf.attrs.filename;
      let stem = name;
      if (fileAttr != null) {
        // Only a font file extension comes off: glyphsLib writes the name with none (St.MarieVF), where
        // fontmake's Path.stem would cut it at the dot and write St.ttf (issue #252).
        const base = String(fileAttr).split(/[\\/]/).pop() ?? '';
        stem = base.replace(/\.(ttf|otf|woff2?|ttc|otc)$/i, '');
      }
      const named = safeStem(stem, fileAttr != null ? `its filename "${fileAttr}"` : `its name "${name}"`);
      const lib = firstElement(vf, 'lib');
      const own = libFontInfo(lib ? sourceOf(xml, lib) : null);
      if (own.problem) problem ??= own.problem;
      const fontInfo = rootInfo || own.info ? { ...rootInfo, ...own.info } : null;
      const whole = !pinned.length && ranges.every((r) => { const a = userAxes.find((x) => x.tag === r.tag); return a && r.min === a.minimum && r.max === a.maximum && r.default === a.default; });
      fonts.push({ name, fileName: named.fileName ?? null, ...(problem || named.problem ? { problem: problem ?? named.problem } : {}), ranges, pinned, implicit: false, fontInfo, ...(whole ? { whole: true } : {}) });
    }
    if (!fonts.length) problems.push('The designspace has a <variable-fonts> element with no <variable-font> in it, so the one variable font of every axis is built.');
    else {
      const italic = fonts.length === 1 && fonts[0].whole && fonts[0].fileName ? italicPlan(font, fonts[0].fileName) : null;
      return { single: false, fontInfo: rootInfo, fonts, problems, ...(italic ? { italic } : {}) };
    }
  }
  const discrete = userAxes.filter((a) => a.values);
  if (!discrete.length) return { single: true, fontInfo: rootInfo, fonts: [], problems };
  const continuous = userAxes.filter((a) => !a.values).map((a) => ({ tag: a.tag, name: a.name, min: a.minimum, max: a.maximum, default: a.default }));
  /** @type {number[][]} */
  let combos = [[]];
  for (const a of discrete) combos = combos.flatMap((c) => a.values.map((/** @type {number} */ v) => [...c, v]));
  const base = `${designspaceBase(font)}-VF`;
  for (const values of combos) {
    const name = base + discrete.map((a, i) => `-${a.tag}${pyFloat(values[i])}`).join('');
    const named = safeStem(name, `the designspace's file name`);
    fonts.push({ name, fileName: named.fileName ?? null, ...(named.problem ? { problem: named.problem } : {}), ranges: continuous, pinned: discrete.map((a, i) => ({ tag: a.tag, name: a.name, value: values[i] })), implicit: true, fontInfo: rootInfo });
  }
  return { single: false, fontInfo: rootInfo, fonts, problems };
}

/** One line per planned font: its file, the axes it varies along and where the others are pinned. */
function describeVariableFont(vf) {
  const r = vf.ranges.map((a) => `${a.tag} ${a.min}-${a.max} (default ${a.default})`).join(', ');
  const p = vf.pinned.map((a) => `${a.tag}=${a.value}`).join(', ');
  return `${vf.fileName ?? vf.name}: ${r || 'no axes'}${p ? `; pinned at ${p}` : ''}`;
}

const near = (a, b) => Math.abs(a - b) < 1e-6;

/**
 * Rules subset to a design region, as fontTools _subsetRulesBasedOnConditions does: a condition on a
 * pinned axis is dropped when the value meets it and drops its set when it does not; on a range axis
 * it is dropped when it covers the range, narrowed to the overlap, or drops its set when there is none.
 */
function subsetRulesXML(raw, region) {
  const root = parseXML(raw);
  const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
  const out = [];
  for (const r of elements(root, 'rule')) {
    const bare = elements(r, 'condition');
    const sets = [...elements(r, 'conditionset').map((cs) => elements(cs, 'condition')), ...(bare.length ? [bare] : [])];
    const kept = [];
    for (const set of sets) {
      const next = [];
      let drop = false;
      for (const c of set) {
        const sel = region.get(c.attrs.name);
        if (sel === undefined) { next.push(c.attrs); continue; }
        const lo = c.attrs.minimum != null ? Number(c.attrs.minimum) : -Infinity;
        const hi = c.attrs.maximum != null ? Number(c.attrs.maximum) : Infinity;
        if (typeof sel === 'number') { if (!(sel >= lo && sel <= hi)) drop = true; continue; }
        if (sel.min >= lo && sel.max <= hi) continue;
        const a = Math.max(lo, sel.min), b = Math.min(hi, sel.max);
        if (a > b) { drop = true; continue; }
        next.push({ name: c.attrs.name, minimum: String(a), maximum: String(b) });
      }
      if (!drop) kept.push(next);
    }
    if (!kept.length) continue;
    const cs = kept.map((set) => `      <conditionset>\n${set.map((c) => `        <condition name="${esc(c.name)}"${c.minimum != null ? ` minimum="${esc(c.minimum)}"` : ''}${c.maximum != null ? ` maximum="${esc(c.maximum)}"` : ''}/>\n`).join('')}      </conditionset>\n`).join('');
    const subs = elements(r, 'sub').map((s) => `      <sub name="${esc(s.attrs.name)}" with="${esc(s.attrs.with)}"/>\n`).join('');
    out.push(`    <rule${r.attrs.name != null ? ` name="${esc(r.attrs.name)}"` : ''}>\n${cs}${subs}    </rule>\n`);
  }
  return `<rules${root.attrs.processing ? ` processing="${esc(root.attrs.processing)}"` : ''}>\n${out.join('')}  </rules>`;
}

/**
 * The font one planned variable font is built from, or the reason it can't be built.
 * @param {any} font
 * @param {VariableFontPlan} vf
 * @returns {{ font?: any, problem?: string, dropped: { masters: string[], instances: string[] } }}
 */
function subsetFont(font, vf) {
  const axes = designAxes(font);
  const userAxes = font.designspace?.axes ?? [];
  const range = new Map(vf.ranges.map((r) => [r.tag, r]));
  const pin = new Map(vf.pinned.map((p) => [p.tag, p.value]));
  const userOf = (tag, design) => { const a = axes.find((x) => x.tag === tag); return a ? mapToUser(a, design) : design; };
  const inside = (loc) => axes.every((a) => {
    const u = userOf(a.tag, loc?.[a.tag] ?? a.default);
    if (pin.has(a.tag)) return near(u, pin.get(a.tag));
    const r = range.get(a.tag);
    return !r || (u >= r.min - 1e-6 && u <= r.max + 1e-6);
  });
  const trim = (loc) => Object.fromEntries(Object.entries(loc ?? {}).filter(([t]) => !pin.has(t)));
  const endless = endlessAxis(font, axes.filter((a) => range.has(a.tag)));
  if (endless) return { problem: endless, dropped: { masters: [], instances: [] } };
  const masters = font.masters.filter((m) => inside(m.location));
  const droppedMasters = font.masters.filter((m) => !masters.includes(m)).map((m) => m.name);
  // The default master sits at the region's default on every range axis (pinned axes are inside already).
  const defLoc = Object.fromEntries(vf.ranges.map((r) => { const a = userAxes.find((x) => x.tag === r.tag); return [r.tag, a ? mapToDesign(a, r.default) : r.default]; }));
  const def = masters.find((m) => vf.ranges.every((r) => near(m.location?.[r.tag] ?? axes.find((a) => a.tag === r.tag)?.default ?? 0, defLoc[r.tag])));
  const where = [...vf.ranges.map((r) => `${r.tag}=${r.default}`), ...vf.pinned.map((p) => `${p.tag}=${p.value}`)].join(', ');
  if (!def) return { problem: `no master is at its default location (${where}), so there is nothing to vary from`, dropped: { masters: droppedMasters, instances: [] } };
  if (masters.length < 2) return { problem: `only one master (${def.name}) is inside its axes, and a variable font needs two`, dropped: { masters: droppedMasters, instances: [] } };
  // Named instances: kept where their resolved location is inside, their pinned coordinates dropped.
  const resolved = readInstances(font, axes).instances;
  const records = font.designspace?.instances ?? [];
  const keptIds = new Set(resolved.filter((t) => t.noPlace || inside(t.location)).map((t) => t.instanceId));
  // One with no place stays: the build leaves it out and says so.
  const instances = records.filter((r) => keptIds.has(r.id)).map((r) => ({ ...r, location: trim(r.location) }));
  const droppedInstances = records.filter((r) => !keptIds.has(r.id)).map((r) => r.styleName ?? r.name);
  const ofMasters = (font.designspace?.intermediates ?? []).filter((im) => masters.some((m) => m.id === im.master));
  // One at a place that is not a number is inside nothing: it would be left out unsaid (#983).
  const held = { ...font, designspace: { ...font.designspace, intermediates: ofMasters } };
  const stray = Object.values(font.glyphs).flatMap((g) => strayLayers(held, g, axes) ?? []);
  if (stray.length) return { problem: cannotVary(stray), dropped: { masters: droppedMasters, instances: droppedInstances } };
  const intermediates = ofMasters.filter((im) => inside(im.location)).map((im) => ({ ...im, location: trim(im.location) }));
  const newAxes = userAxes.filter((a) => range.has(a.tag)).map((a) => {
    const r = range.get(a.tag);
    // The axis maps inside the range stay (split.py keeps the <map>s whose input is in it).
    const inner = String(a.inner ?? '').replace(/\s*<map\s+input="([^"]+)"\s+output="[^"]+"\s*\/>/g, (m, input) => (Number(input) >= r.min && Number(input) <= r.max ? m : ''));
    const { values, ...rest } = a;
    return { ...rest, minimum: r.min, maximum: r.max, default: r.default, inner };
  });
  const designRegion = new Map(axes.map((a) => {
    if (pin.has(a.tag)) { const ua = userAxes.find((x) => x.tag === a.tag); return [a.name, ua ? mapToDesign(ua, pin.get(a.tag)) : pin.get(a.tag)]; }
    const r = range.get(a.tag), ua = userAxes.find((x) => x.tag === a.tag);
    return [a.name, r && ua ? { min: mapToDesign(ua, r.min), max: mapToDesign(ua, r.max) } : { min: a.min, max: a.max }];
  }));
  const extra = (font.designspace?.extra ?? [])
    .filter((x) => !/^\s*<variable-fonts[\s>]/.test(x))
    .map((x) => (/^\s*<rules[\s>]/.test(x) ? subsetRulesXML(x, designRegion) : x));
  const sub = {
    ...font,
    masters: masters.map((m) => ({ ...m, location: trim(m.location) })),
    defaultMaster: def.id,
    designspace: { ...font.designspace, axes: newAxes, instances, extra, ...(font.designspace?.intermediates ? { intermediates } : {}) },
  };
  return { font: sub, dropped: { masters: droppedMasters, instances: droppedInstances } };
}

/**
 * Is this the designspace's only variable font, over every axis in full? Then it is the font Stemma would
 * build anyway, under the designspace's name, and the derived variable italic is built beside it.
 * @param {{ fonts: VariableFontPlan[] }} plan @param {VariableFontPlan} vf
 */
export function wholeFont(plan, vf) {
  return plan.fonts.length === 1 && !!vf.whole;
}

/**
 * The derived variable italic planned beside the designspace's one whole font, when the default master has an
 * enabled recipe: { fileName }, named from that font's file the Glyphs way (italicFileName). A recipe that
 * can't be read plans none; the build then says why.
 * @param {any} font @param {string} upright
 * @returns {{ fileName: string } | null}
 */
function italicPlan(font, upright) {
  const def = font.masters.find((/** @type {any} */ m) => m.id === font.defaultMaster) ?? font.masters[0];
  const raw = def && font.settings?.font?.derivedStyles?.[def.id];
  if (!raw) return null;
  try {
    const recipe = normalizeDerived(raw, { styleName: def.name });
    if (!recipe.enabled) return null;
    return { fileName: italicFileName(upright, `x-${postscriptName(italicSuffix(def.name, recipe.styleName))}-VF.ttf`) };
  } catch {
    return null;
  }
}

/**
 * The derived italic's file name beside a variable font's: Glyphs' pattern where the name has it
 * (RubikVF.ttf -> Rubik-ItalicVF.ttf, as Glyphs names an Italic setting), else the italic's suffix added.
 * @param {string} upright the variable font's file name @param {string} built the italic's own (Family-Italic-VF.ttf)
 */
function italicFileName(upright, built) {
  const suffix = /-([^-]+)-VF\.ttf$/.exec(built)?.[1] ?? 'Italic';
  const stem = upright.replace(/\.ttf$/i, '');
  return /VF$/.test(stem) && stem.length > 2 ? `${stem.slice(0, -2).replace(/-$/, '')}-${suffix}VF.ttf` : `${stem}-${suffix}.ttf`;
}

/**
 * The planned fonts to build: every one, or the one `only` names (by name or file name).
 * @param {{ fonts: VariableFontPlan[] }} plan
 * @param {string | null} [only]
 */
function chooseVariableFonts(plan, only = null) {
  if (!only) return plan.fonts;
  const key = String(only).toLowerCase();
  const hit = plan.fonts.filter((vf) => vf.name.toLowerCase() === key || vf.fileName?.toLowerCase() === key || vf.fileName?.toLowerCase() === `${key}.ttf`);
  if (!hit.length) throw new Error(`export variable --only ${only}: the designspace describes no variable font by that name. Its variable fonts: ${plan.fonts.map((vf) => vf.name).join(', ')}.`);
  return hit;
}

/**
 * What an export of the planned fonts would write, for the summary and proposal: file names, the
 * clashes that refuse the export (two fonts with one file name), fonts that can't be named, and a line per font.
 * @param {{ fonts: VariableFontPlan[], italic?: { fileName: string } }} plan
 * @param {string | null} [only]
 */
export function plannedVariableFiles(plan, only = null) {
  const chosen = chooseVariableFonts(plan, only);
  const named = chosen.filter((vf) => vf.fileName).map((vf) => ({ fileName: /** @type {string} */ (vf.fileName), target: { id: vf.name } }));
  // The derived italic beside the one whole font is a file of the export too, so the proposal lists it and the clash check sees it.
  if (plan.italic && chosen.length === 1) named.unshift({ fileName: plan.italic.fileName, target: { id: `${chosen[0].name} (variable italic)` } });
  return {
    files: named.map((n) => n.fileName),
    clashes: fileNameClashes(named),
    refused: chosen.filter((vf) => vf.problem).map((vf) => `${vf.name}: ${vf.problem}`),
    lines: chosen.map(describeVariableFont),
  };
}

/**
 * Build the planned variable fonts (all, or `only` one). A font that can't be built is reported in
 * `failed` and the others are still built, as a static export does with an instance it can't build.
 * @param {any} font
 * @param {{ tree?: any, srcDir?: string, omitSkipped?: boolean, only?: string | null, plan?: ReturnType<typeof variableFontPlan> }} [opts]
 */
export async function compileVariableFonts(font, { tree = null, srcDir = '', omitSkipped = false, only = null, plan = variableFontPlan(font) } = {}) {
  const chosen = chooseVariableFonts(plan, only);
  const planned = plannedVariableFiles(plan, only);
  if (planned.clashes.length) throw new Error(`export variable: ${planned.clashes.map((c) => `${c.targets.join(' and ')} would both be written as ${c.fileName}`).join('; ')}. Give one a different filename in the designspace's <variable-fonts>, or export one with --only <name>.`);
  const fonts = [], failed = [], notes = new Set(plan.problems);
  for (const vf of chosen) {
    if (vf.problem) { failed.push({ font: vf.name, reason: vf.problem }); continue; }
    const sub = subsetFont(font, vf);
    if (!sub.font) { failed.push({ font: vf.name, reason: sub.problem }); continue; }
    // The one font of every axis (a Glyphs variable font setting, say) gets the derived variable italic beside it,
    // as the single font does (issue #85); it is built first, so the upright's STAT links to it only when it was built.
    let it = null;
    if (plan.italic && wholeFont(plan, vf)) {
      try {
        const ri = await compileVariable(sub.font, { tree, srcDir, omitSkipped, fontInfo: vf.fontInfo, italic: true });
        if (ri) {
          it = { ...ri.font, fileName: plan.italic.fileName, vf, defaultMaster: sub.font.defaultMaster, derived: true };
          for (const n of ri.notes) notes.add(`${it.fileName}: ${n}`);
        }
      } catch (err) {
        failed.push({ font: 'the variable italic', reason: String(/** @type {any} */ (err)?.message ?? err).replace(/^export variable: /, '') });
      }
    }
    try {
      const r = await compileVariable(sub.font, { tree, srcDir, omitSkipped, fontInfo: vf.fontInfo, linkItalic: !!it });
      if (!r) throw new Error('nothing was built');
      if (it) fonts.push(it);
      fonts.push({ ...r.font, fileName: /** @type {string} */ (vf.fileName), vf, defaultMaster: sub.font.defaultMaster });
      for (const n of r.notes) notes.add(chosen.length > 1 ? `${vf.fileName}: ${n}` : n);
    } catch (err) {
      failed.push({ font: vf.name, reason: String(/** @type {any} */ (err)?.message ?? err).replace(/^export variable: /, '') });
    }
  }
  return { fonts, failed, notes: [...notes] };
}
