// What the Info panel shows, as plain data: pure, so tests read it without a
// DOM (src/ui/infoPanel.js draws it). The measures come in as an argument,
// since ui/ may not import measure/ (src/ui/module.json); app.js passes measureLayer.

import { findPoint, masterOfTarget, targetSpelling } from '../core/model.js';
import { isSmart, layerLocation } from '../core/smart.js';
import { round2 } from '../core/geometry.js';


/**
 * What the Info panel shows, as plain data.
 * @param {{ font: any, glyph: string, master: string, layer: any, selection: string[], agentSelection?: boolean, measure: (layer: any) => { nodes: Map<string, any>, handles: Map<string, any> } }} state
 * @returns {{ kind: 'layer', paths: number, nodes: number, smart: any[] } | { kind: 'component', id: string, base: string, address: string, x: number, y: number, rawX: number, rawY: number, bind: string, smart: any[] } | { kind: 'many', count: number, components: number, byAgent: boolean } | { kind: 'one', point: any, address: string, rows: [string, string][], others: [string, string][] } | { kind: 'none' }}
 */
export function infoModel({ font, glyph, master, layer, selection, agentSelection = false, measure }) {
  if (!selection.length) {
    const m = measure(layer);
    return { kind: 'layer', paths: layer.paths.length, nodes: m.nodes.size, smart: smartRows(font, masterOfTarget(master), layer) };
  }
  if (selection.length > 1) {
    const comps = new Set((layer.components ?? []).map((/** @type {any} */ c) => c.id));
    return { kind: 'many', count: selection.length, components: selection.filter((id) => comps.has(id)).length, byAgent: !!agentSelection };
  }
  // One component selected: what it places, its offset and binding, and the sliders of that placement alone, as
  // Glyphs shows the base's Info box for a selected component (Handbook, Components, read 2026-12-16).
  const comp = (layer.components ?? []).find((/** @type {any} */ c) => c.id === selection[0]);
  if (comp) {
    const [x, y] = comp.transform.slice(4, 6);
    return {
      kind: 'component', id: comp.id, base: comp.base, address: `${glyph}/${targetSpelling(font, master)}/${comp.id}`,
      x: round2(x), y: round2(y), rawX: x, rawY: y, bind: comp.bind?.anchor ? `${comp.bind.mode} on ${comp.bind.anchor}` : comp.bind?.mode ?? 'none',
      smart: smartRows(font, masterOfTarget(master), { components: [comp] }),
    };
  }
  const hit = findPoint(layer, selection[0]);
  if (!hit) return { kind: 'none' };
  const p = hit.point;
  const m = measure(layer);
  const rec = p.kind === 'node' ? m.nodes.get(p.id) : m.handles.get(p.id);
  const rows = [];
  if (p.kind === 'node') {
    rows.push(['type', p.nodeType]);
    if (rec?.isCorner) rows.push(['turn', `${round2(rec.turnAngle)}° (${rec.side})`], ['opening', `${round2(rec.cornerAngle)}°`]);
    else rows.push(['continuity', rec?.continuity ?? '']);
  } else if (rec) {
    rows.push(['length', `${round2(rec.length)} u`], ['tension', rec.tension == null ? '—' : String(round2(rec.tension))]);
  }
  // The same point in the other masters (ids are shared across masters); with an intermediate
  // layer in view (#251) every master is another, its own master too.
  const others = font.masters.filter((mm) => mm.id !== master).map((mm) => {
    const other = findPoint(font.glyphs[glyph].layers[mm.id], p.id)?.point;
    return [mm.name, other ? `${round2(other.x)}, ${round2(other.y)}` : '—'];
  });
  return {
    kind: 'one',
    point: { id: p.id, kind: p.kind, x: round2(p.x), y: round2(p.y), rawX: p.x, rawY: p.y },
    address: `${glyph}/${targetSpelling(font, master)}/${hit.path.id}/${p.id}`,
    rows,
    others,
  };
}

/** A slider row per axis of each smart component in the layer (docs/design/smart-components.md). */
function smartRows(font, master, layer) {
  const out = [];
  for (const c of layer.components ?? []) {
    const part = font.glyphs[c.base];
    if (!isSmart(part)) continue;
    const at = layerLocation(part, part.layers[master] ?? {});
    out.push({ id: c.id, base: c.base, axes: part.axes.map((a) => ({ name: a.name, min: a.min, max: a.max, value: c.values?.[a.name] ?? at[a.name], shown: round2(c.values?.[a.name] ?? at[a.name]) })) });
  }
  return out;
}

