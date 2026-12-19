// Snapshots: how layers travel to workers. Coordinates go as typed arrays
// (transferable, no copy), with ids and kinds alongside. Workers rebuild
// plain layers from them, measure and select, and send back ids, numbers
// and L0 steps, never a model.

const KIND = { node: 0, handle: 1 };
const KINDS = ['node', 'handle'];
const TYPE = { corner: 0, smooth: 1, tangent: 2, g2: 3 };
const TYPES = ['corner', 'smooth', 'tangent', 'g2'];

/** entries: [{ glyph, master, layer }] -> { data, transfer } */
export function encodeLayers(entries) {
  const data = [];
  const transfer = [];
  for (const { glyph, master, layer } of entries) {
    const n = layer.paths.reduce((s, p) => s + p.points.length, 0);
    const coords = new Float64Array(n * 2);
    const kinds = new Uint8Array(n);
    const types = new Uint8Array(n);
    const ids = new Array(n);
    const paths = [];
    const tags = /** @type {Record<string, any>} */ ({});
    let k = 0;
    for (const path of layer.paths) {
      paths.push({ id: path.id, closed: path.closed, count: path.points.length, ...(path.perMaster ? { perMaster: path.perMaster } : {}) });
      for (const p of path.points) {
        coords[2 * k] = p.x;
        coords[2 * k + 1] = p.y;
        kinds[k] = KIND[p.kind];
        types[k] = TYPE[p.nodeType] ?? 0;
        ids[k] = p.id;
        if (p.tags?.length) tags[p.id] = p.tags;
        k++;
      }
    }
    // Components travel as plain records: the compatibility check compares their bases.
    const components = (layer.components ?? []).map((c) => ({ id: c.id, base: c.base }));
    data.push({ glyph, master, width: layer.width, seq: layer.seq ?? 0, paths, ids, coords, kinds, types, tags, components });
    transfer.push(coords.buffer, kinds.buffer, types.buffer);
  }
  return { data, transfer };
}

/** Rebuild a plain layer from one snapshot record. */
export function decodeLayer(rec) {
  // seq is the highest id number used, so ids a worker makes (a treatment's new nodes) don't collide.
  const layer = { glyph: rec.glyph, masterId: rec.master, width: rec.width, paths: [], seq: rec.seq ?? 0 };
  if (rec.components?.length) layer.components = rec.components;
  let k = 0;
  for (const p of rec.paths) {
    const path = { id: p.id, closed: p.closed, points: [], ...(p.perMaster ? { perMaster: p.perMaster } : {}) };
    for (let i = 0; i < p.count; i++, k++) {
      const point = { id: rec.ids[k], x: rec.coords[2 * k], y: rec.coords[2 * k + 1], kind: KINDS[rec.kinds[k]] };
      if (point.kind === 'node') point.nodeType = TYPES[rec.types[k]];
      if (rec.tags?.[point.id]) point.tags = rec.tags[point.id];
      path.points.push(point);
    }
    layer.paths.push(path);
  }
  return layer;
}
