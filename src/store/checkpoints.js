// Checkpoints and saved proposals in the .stemma folder.
//
//   history/checkpoints/<ulid>.json   { id, name, t, why, masters, defaultMaster, order,
//                                       glyphs: { <glyphId>: { name, masters: { <masterId>: <sha256> } } } }
//   objects/<2 hex>/<62 hex>.glif     one layer of one glyph, exactly as the UFO's .glif
//                                     (the default master's carries the glyph-level lib keys)
//   proposals/<ulid>.json             an open proposal: its steps, not its result
//
// Objects are content-addressed, so a glyph that did not change between
// checkpoints is stored once. They are only ever added.
//
// A proposal is saved as data, { steps, master, allMasters, defaultGlyph, why },
// and rebuilt on open by running its steps again. base records the hash of
// each touched glyph when it was proposed, so a reopened proposal can say
// that its glyph changed since (accept then rebases by stable id).

import { writeGlif, readGlif } from './glif.js';
import { defaultMasterOf } from '../core/model.js';
import { sha256Hex, ulid } from '../formats/filePaths.js';
import { guessCategory } from '../core/unicode.js';

export const objectPath = (hash) => `objects/${hash.slice(0, 2)}/${hash.slice(2)}.glif`;
export const checkpointPath = (id) => `history/checkpoints/${id}.json`;
export const proposalPath = (id) => `proposals/${id}.json`;

/** Each master's layer of a glyph as .glif text and its hash: { [masterId]: { text, hash } }. */
export async function snapshotGlyph(font, glyph) {
  const def = defaultMasterOf(font).id;
  const out = {};
  for (const [mid, layer] of Object.entries(glyph.layers)) {
    const text = writeGlif(glyph, layer, { isDefault: mid === def });
    out[mid] = { text, hash: await sha256Hex(text) };
  }
  return out;
}

/** A checkpoint of every glyph. Returns { checkpoint, files: { path: text } } for saveProject's extraFiles. */
export async function makeCheckpoint(font, { name, why = '', now = Date.now(), id = ulid(now) } = {}) {
  const files = {};
  const glyphs = {};
  for (const g of Object.values(font.glyphs)) {
    if (!g.id) throw new Error(`checkpoint: glyph ${g.name} has no glyph id; save first`);
    const snap = await snapshotGlyph(font, g);
    glyphs[g.id] = { name: g.name, masters: Object.fromEntries(Object.entries(snap).map(([m, s]) => [m, s.hash])) };
    for (const s of Object.values(snap)) files[objectPath(s.hash)] = s.text;
  }
  const t = new Date(now).toISOString().replace(/\.\d+Z$/, 'Z');
  const checkpoint = {
    id, name: name || `Checkpoint ${t.slice(0, 16).replace('T', ' ')}`, t, why,
    masters: font.masters.map((m) => m.id), defaultMaster: defaultMasterOf(font).id,
    order: Object.keys(font.glyphs), glyphs,
  };
  files[checkpointPath(id)] = JSON.stringify(checkpoint, null, 2) + '\n';
  return { checkpoint, files };
}

/** Rebuild a glyph from its objects: texts = { [masterId]: glif text }. */
export function glyphFromObjects(texts, defaultMasterId) {
  let glyph = null;
  const layers = {};
  const order = [defaultMasterId, ...Object.keys(texts).filter((m) => m !== defaultMasterId)];
  for (const mid of order) {
    if (texts[mid] == null) continue;
    const r = readGlif(texts[mid], mid);
    glyph ??= { name: r.name, unicodes: r.unicodes, ...r.glyphFields };
    layers[mid] = { ...r.layer, masterId: mid };
  }
  if (!glyph) return null;
  if (!glyph.category || !glyph.case) Object.assign(glyph, { ...guessCategory(glyph.unicodes), ...(glyph.category ? { category: glyph.category } : {}), ...(glyph.case ? { case: glyph.case } : {}) });
  return { ...glyph, layers };
}

/**
 * What restoring a checkpoint changes, as restoreGlyphs args.
 * readObjects(paths) -> Promise<Map(path -> text)>. Glyphs are matched by glyph id,
 * so a glyph renamed since takes back its old name; glyphs made since are deleted.
 * Returns { args: { glyphs, order }, changed, deleted, created, renamed, notes }.
 */
export async function planRestore(font, checkpoint, readObjects) {
  const byId = new Map(Object.values(font.glyphs).filter((g) => g.id).map((g) => [g.id, g]));
  const glyphs = {};
  const notes = [];
  const changed = [], created = [], deleted = [], renamed = {};
  const need = [];
  for (const [gid, rec] of Object.entries(checkpoint.glyphs)) {
    const now = byId.get(gid);
    if (now && now.name === rec.name) {
      const snap = await snapshotGlyph(font, now);
      const same = Object.keys(rec.masters).every((m) => snap[m]?.hash === rec.masters[m]);
      if (same) continue;
    }
    need.push([gid, rec]);
  }
  const objects = await readObjects([...new Set(need.flatMap(([, rec]) => Object.values(rec.masters).map(objectPath)))]);
  for (const [gid, rec] of need) {
    const texts = {};
    for (const [m, h] of Object.entries(rec.masters)) {
      const t = objects.get(objectPath(h));
      if (t == null) throw new Error(`restore: the checkpoint's copy of ${rec.name} (${m}) is missing from objects/`);
      texts[m] = t;
    }
    const g = glyphFromObjects(texts, checkpoint.defaultMaster);
    g.id = gid;
    const now = byId.get(gid);
    if (now && now.name !== rec.name) { glyphs[now.name] = null; renamed[now.name] = rec.name; }
    glyphs[rec.name] = g;
    (now ? changed : created).push(rec.name);
  }
  for (const g of Object.values(font.glyphs)) {
    if (g.id && checkpoint.glyphs[g.id]) continue;
    if (g.name in glyphs && glyphs[g.name] !== null) continue; // its name is taken back by the checkpoint's glyph
    glyphs[g.name] = null;
    deleted.push(g.name);
  }
  const added = font.masters.filter((m) => !checkpoint.masters.includes(m.id));
  if (added.length) notes.push(`${added.map((m) => m.name).join(', ')} came after this checkpoint; those layers are kept as they are.`);
  return { args: { glyphs, order: checkpoint.order }, changed, created, deleted, renamed, notes };
}

/** An open proposal as saved data. */
export async function proposalRecord(font, p, { now = Date.now() } = {}) {
  const glyphs = [], base = {};
  for (const name of Object.keys(p.after)) {
    const before = p.before[name];
    glyphs.push({ name, glyphId: before?.id ?? null });
    if (before?.id) base[before.id] = Object.fromEntries(Object.entries(await snapshotGlyph(font, before)).map(([m, s]) => [m, s.hash]));
  }
  return {
    id: p.fileId, why: p.why, created: p.createdAt ?? new Date(now).toISOString().replace(/\.\d+Z$/, 'Z'),
    steps: p.steps, master: p.master, ...(p.allMasters !== undefined ? { allMasters: p.allMasters } : {}), defaultGlyph: p.defaultGlyph,
    glyphs, base, warnings: p.warnings,
  };
}
