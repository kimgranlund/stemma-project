// The Zones pane's model, pure and free of Solid so node tests can read it: for the glyph in
// view, in every master, which nodes sit on, inside or just outside that master's overshoot
// zones (issue #78; the classes come from zoneHits in src/core/checks.js).

import { zoneHits } from '../../core/checks.js';
import { masterOfTarget } from '../../core/model.js';

const PLACE_WORDS = { on: 'on the line', inside: 'inside the zone', outside: 'outside the zone' };

/**
 * One section per master, the master in view first.
 * @param {any} font
 * @param {string} glyph
 * @param {string} masterInView
 * @returns {{ master: string, name: string, inView: boolean, zones: string, counts: { on: number, inside: number, outside: number }, rows: { id: string, y: number, metric: string, place: string, words: string }[] }[]}
 */
export function zonesModel(font, glyph, masterInView) {
  const g = font.glyphs[glyph];
  if (!g) return [];
  const inView = masterOfTarget(masterInView); // zones are a master's, also with an intermediate layer in view
  const masters = [...font.masters].sort((a, b) => (b.id === inView ? 1 : 0) - (a.id === inView ? 1 : 0));
  return masters.filter((m) => g.layers[m.id]).map((m) => {
    const hits = zoneHits(g.layers[m.id], m);
    const counts = { on: 0, inside: 0, outside: 0 };
    for (const h of hits) counts[h.place]++;
    const zones = Object.entries(m.zones ?? {}).filter(([, z]) => z)
      .map(([k, z]) => `${k} ${z > 0 ? '+' : ''}${z}${m.metrics?.[k] == null && k !== 'baseline' ? ' (no metric, not checked)' : ''}`).join(', ');
    return {
      master: m.id, name: m.name, inView: m.id === inView, zones, counts,
      // Misses first: they are what the designer came to fix.
      rows: hits.sort((a, b) => (a.place === 'outside' ? 0 : 1) - (b.place === 'outside' ? 0 : 1) || b.y - a.y).map((h) => ({
        id: h.id, y: h.y, metric: h.metric, place: h.place,
        words: `${PLACE_WORDS[h.place]} at ${h.metric}${h.place === 'outside' ? `, ${h.off} off` : ''}`,
      })),
    };
  });
}
