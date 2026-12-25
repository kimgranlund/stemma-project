// The derive tool, split from files.js; the file service exposes it as derive.

import { exportTargets, resolveExportTarget, refuseUnplaced, skipExportGlyphs, withBases } from '../export/sources.js';
import { derivedTargets, normalizeDerived, shearLayers, swapLayers, derivedSummary } from '../export/derive.js';
import { glyphNamed } from '../core/model.js';
import { layerToSVG } from '../core/svgpath.js';

/** The derive tool over a session. */
export function createDerive(session) {
  /**
   * Derived italic siblings (issue #85), one recipe per export target, saved in
   * settings/font.json under derivedStyles:
   *   list                                            the recipes, resolved names and what each derives from
   *   set { target, angle, styleName, overlap, styleMapStyleName, postscriptFontName, enabled }
   *   clear { target }
   *   preview { target, angle, glyph }                a glyph sheared on a private copy; nothing is kept
   * target is a master or instance, by style name or id.
   * @param {{ action?: string, target?: string, angle?: number | string, glyph?: string, [field: string]: any }} [input]
   */
  function derive({ action = 'list', target: ref, angle, glyph = session.state.glyph, ...rest } = {}) {
    const font = session.font;
    const { targets } = exportTargets(font);
    const find = () => {
      if (!ref) throw new Error(`derive ${action}: name the upright, a master or instance: ${targets.map((t) => t.styleName).join(', ')}`);
      const t = targets.find((x) => x.id === ref) ?? targets.find((x) => x.styleName.toLowerCase() === String(ref).toLowerCase());
      if (!t) throw new Error(`derive: no master or instance "${ref}". Fonts: ${targets.map((x) => x.styleName).join(', ')}`);
      return t;
    };
    const recipes = font.settings?.font?.derivedStyles ?? {};
    if (action === 'list') {
      const d = derivedTargets(font, targets);
      return {
        derived: d.targets.map((x) => ({ ...derivedSummary(x), sourceId: x.source.id })),
        uprights: targets.map((t) => ({ id: t.id, styleName: t.styleName, kind: t.kind, ...(recipes[t.id] ? { recipe: recipes[t.id] } : {}) })),
        disabled: Object.entries(recipes).filter(([, r]) => r.enabled === false).map(([id]) => id), problems: d.problems,
      };
    }
    if (action === 'set') {
      const t = find();
      const recipe = normalizeDerived({ ...(recipes[t.id] ?? {}), ...rest, ...(angle != null ? { angle: Number(angle) } : {}) }, t);
      // Swaps are checked against the glyphs now, so a bad name is refused here and not only at export.
      if (recipe.swaps) {
        const resolved = resolveExportTarget(font, t, {});
        refuseUnplaced(resolved, `derive ${t.styleName}`, recipe.swaps.flat());
        swapLayers(font, resolved.layers, recipe.swaps, { skip: skipExportGlyphs(font), styleName: recipe.styleName });
      }
      // One edit through the registry: one undo step, reviewed and saved like any edit (issue #60).
      const e = session.tools.edit([{ op: 'setDerivedStyle', args: { target: t.id, recipe } }], { why: `Derive ${recipe.styleName} from ${t.styleName} at ${recipe.angle}°` });
      const d = derivedTargets(session.font, targets).targets.find((x) => x.source.id === t.id);
      return { set: t.styleName, recipe, ...(e.proposal ? { proposal: e.proposal, reason: e.reason } : { undoLabel: e.undoLabel }), ...(d ? { builds: derivedSummary(d) } : { builds: null, note: e.proposal ? 'Waiting for review.' : 'Disabled: the recipe is kept and nothing is built.' }) };
    }
    if (action === 'clear') {
      const t = find();
      if (!recipes[t.id]) return { cleared: null, note: `${t.styleName} has no derived italic.` };
      const gone = recipes[t.id];
      const e = session.tools.edit([{ op: 'setDerivedStyle', args: { target: t.id, recipe: null } }], { why: `Clear the derived ${gone.styleName ?? 'italic'} of ${t.styleName}` });
      return { cleared: t.styleName, recipe: gone, ...(e.proposal ? { proposal: e.proposal, reason: e.reason } : { undoLabel: e.undoLabel }) };
    }
    if (action === 'preview') {
      // A trial on a private copy: the master and the saved recipe stay as they are.
      const t = find();
      const recipe = normalizeDerived({ ...(recipes[t.id] ?? {}), ...rest, ...(angle != null ? { angle: Number(angle) } : {}) }, t);
      if (!glyphNamed(font, glyph)) throw new Error(`derive preview: ${t.styleName} has no glyph ${glyph}`);
      const resolved = resolveExportTarget(font, t, {});
      refuseUnplaced(resolved, `derive preview ${t.styleName}`, withBases(resolved.layers, [glyph, ...(recipe.swaps ?? []).flat()]), { any: true }); // a base left out would be missing from the drawing
      if (!resolved.layers[glyph]) throw new Error(`derive preview: ${t.styleName} has no glyph ${glyph}`);
      const swapped = swapLayers(font, resolved.layers, recipe.swaps, { skip: skipExportGlyphs(font), styleName: recipe.styleName });
      const sheared = shearLayers(swapped, recipe, { only: [glyph] })[glyph];
      const upright = shearLayers(resolved.layers, { angle: 0, overlap: 'keep' }, { only: [glyph] })[glyph]; // its components drawn, as in the derived one
      const ys = (l) => l.paths.flatMap((p) => p.points).filter((p) => p.kind === 'node');
      // Both drawings as standalone SVGs (filled with currentColor), so a panel can show them side by side.
      const metrics = (font.masters.find((m) => m.id === t.id) ?? font.masters[0])?.metrics;
      const svg = (layer) => layerToSVG(layer, { metrics, fill: 'currentColor' });
      return {
        glyph, from: t.styleName, angle: recipe.angle, width: sheared.width, nodes: ys(sheared).map((p) => ({ x: Math.round(p.x * 100) / 100, y: Math.round(p.y * 100) / 100 })),
        svg: { upright: svg(upright), derived: svg(sheared) }, note: 'A preview: nothing was saved or changed.',
      };
    }
    throw new Error(`derive: the actions are list, set, clear and preview, not ${action}`);
  }
  return derive;
}
