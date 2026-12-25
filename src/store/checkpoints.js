// Checkpoints and saved proposals in the .stemma folder.
//
//   history/checkpoints/<ulid>.json   { id, name, t, why, version, scope, masters, defaultMaster, order,
//                                       glyphs: { <glyphId>: { name, masters: { <masterId>: <sha256> } } },
//                                       project: <sha256> }
//   objects/<2 hex>/<62 hex>.glif     one layer of one glyph, exactly as the UFO's .glif
//                                     (the default master's carries the glyph-level lib keys)
//   objects/<2 hex>/<62 hex>.json     the project fields (version 2): masters with their metrics,
//                                     zones, locations, kerning and groups, the family name, the
//                                     default master, the designspace and the derived italics
//   proposals/<ulid>.json             an open proposal: its steps and the font it was made on (on), not its result
//
// A checkpoint with no version holds glyphs only (made before issue #60): restoring it leaves the
// project fields as they are, says so, and is refused when a master it has was deleted since.
//
// Objects are content-addressed, so a glyph that did not change between
// checkpoints is stored once. They are only ever added.
//
// A proposal is saved as data, { steps, master, allMasters, defaultGlyph, why },
// and rebuilt on open by running its steps again on the font it was made on
// (on, src/core/proposedOn.js). base records the hash of
// each touched glyph when it was proposed, so a reopened proposal can say
// that its glyph changed since (accept then rebases by stable id).

import { writeGlif, readGlif, glyphSourceMaster, dropGlyphOwned } from './glif.js';
import { defaultMasterOf } from '../core/model.js';
import { sha256Hex, toText } from '../formats/filePaths.js';
import { ulid } from '../core/ids.js';
import { shortPaths } from '../core/shortPaths.js';
import { unreadableText } from './unreadable.js';
import { guessCategory } from '../core/unicode.js';
import { nameSources } from '../core/designspace.js';
import { proposedOn } from '../core/proposedOn.js';
import { FIELD_HASH, PROJECT_FIELDS } from '../core/projectFields.js';

export const objectPath = (hash) => `objects/${hash.slice(0, 2)}/${hash.slice(2)}.glif`;
export const checkpointPath = (id) => `history/checkpoints/${id}.json`;
/** A checkpoint's file as read, or null when it is not a whole one: cut short, or made something else by hand. @param {string | Uint8Array | null | undefined} data */
export function parseCheckpoint(data) {
  try {
    const c = JSON.parse(toText(data) ?? '');
    return typeof c?.id === 'string' && typeof c.name === 'string' && c.glyphs && Array.isArray(c.order) && Array.isArray(c.masters) ? c : null;
  } catch { return null; }
}
const projectObjectPath = (hash) => `objects/${hash.slice(0, 2)}/${hash.slice(2)}.json`;

/** The checkpoint format this Stemma writes; 1 (no version field) held glyphs only. */
const CHECKPOINT_VERSION = 2;
const PROJECT_KEYS = ['familyName', 'defaultMaster', 'designspace', 'derivedStyles', 'system'];

/** The project fields as stored JSON text and its hash: { text, hash, record }. An absent field is null. */
async function snapshotProject(font) {
  /** @type {Record<string, any>} */
  const record = { masters: font.masters, ...Object.fromEntries(PROJECT_KEYS.map((k) => [k, PROJECT_FIELDS[k].get(font) ?? null])) };
  // The system spec came later: left out when there is none, so older checkpoints keep their hash.
  if (record.system == null) delete record.system;
  const text = JSON.stringify(record, null, 2) + '\n';
  return { text, hash: await sha256Hex(text), record };
}

/**
 * A checkpoint's project fields, with a name for the designspace source of each master that has none there (one made
 * before 22 December 2026): the one the master has now, unless another master of the checkpoint holds it, else a new one.
 * Null when the names are all that differs. @param {any} font @param {any} project @param {string} hash the checkpoint's
 */
async function withSourceNames(font, project, hash) {
  const nameless = new Set(project.masters.filter((/** @type {any} */ m) => !m.ufo?.sourceName).map((/** @type {any} */ m) => m.id));
  if (!nameless.size) return project;
  const bare = (/** @type {any} */ m) => { const { ufo: { sourceName: _, ...ufo } = {}, ...rest } = m; return Object.keys(ufo).length ? { ...m, ufo } : rest; };
  if ((await snapshotProject({ ...font, masters: font.masters.map((/** @type {any} */ m) => (nameless.has(m.id) ? bare(m) : m)) })).hash === hash) return null;
  const now = new Map(font.masters.map((/** @type {any} */ m) => [m.id, m.ufo?.sourceName]));
  const taken = new Set(project.masters.map((/** @type {any} */ m) => m.ufo?.sourceName));
  const masters = project.masters.map((/** @type {any} */ m) => {
    const sourceName = nameless.has(m.id) && now.get(m.id);
    if (!sourceName || taken.has(sourceName)) return m;
    taken.add(sourceName);
    return { ...m, ufo: { ...m.ufo, sourceName } };
  });
  return { ...project, masters: nameSources({ ...font, masters }) };
}
export const proposalPath = (id) => `proposals/${id}.json`;

/**
 * Each master's layer of a glyph as .glif text and its hash: { [masterId]: { text, hash, legacyHash? } }.
 * legacyHash is the hash the same layer had in format 1.x (code names for treatment types and
 * anatomy tags), present only where the two differ, so hashes recorded before 2.0 still match.
 */
export async function snapshotGlyph(font, glyph) {
  // The glyph's fields go in its source glif: the default master's, else the first layer's, which glyphFromObjects reads first.
  const source = glyphSourceMaster(glyph, defaultMasterOf(font).id, Object.keys(glyph.layers));
  const out = {};
  for (const [mid, layer] of Object.entries(glyph.layers)) {
    const text = writeGlif(glyph, layer, { isDefault: mid === source });
    const legacy = writeGlif(glyph, layer, { isDefault: mid === source, codeNames: true });
    out[mid] = { text, hash: await sha256Hex(text), ...(legacy !== text ? { legacyHash: await sha256Hex(legacy) } : {}) };
  }
  return out;
}

/** Does a snapshot entry match a recorded hash, in either format's spelling? */
export const sameHash = (snap, hash) => snap != null && (snap.hash === hash || snap.legacyHash === hash);

/**
 * A checkpoint of every glyph. Returns { checkpoint, files: { path: text } } for saveProject's extraFiles.
 * @param {any} font
 * @param {{ name?: string, why?: string, now?: number, id?: string }} [opts]
 */
export async function makeCheckpoint(font, { name, why = '', now = Date.now(), id = ulid(now) } = {}) {
  const files = {};
  const glyphs = {};
  for (const g of Object.values(font.glyphs)) {
    if (!g.id) throw new Error(`checkpoint: glyph ${g.name} has no glyph id; save first`);
    const snap = await snapshotGlyph(font, g);
    glyphs[g.id] = { name: g.name, masters: Object.fromEntries(Object.entries(snap).map(([m, s]) => [m, s.hash])) };
    for (const s of Object.values(snap)) files[objectPath(s.hash)] = s.text;
  }
  const project = await snapshotProject(font);
  files[projectObjectPath(project.hash)] = project.text;
  const t = new Date(now).toISOString().replace(/\.\d+Z$/, 'Z');
  const checkpoint = {
    id, name: name || `Checkpoint ${t.slice(0, 16).replace('T', ' ')}`, t, why: shortPaths(why),
    version: CHECKPOINT_VERSION, scope: ['glyphs', 'project'],
    masters: font.masters.map((m) => m.id), defaultMaster: defaultMasterOf(font).id,
    order: Object.keys(font.glyphs), glyphs, project: project.hash,
  };
  files[checkpointPath(id)] = JSON.stringify(checkpoint, null, 2) + '\n';
  return { checkpoint, files };
}

/**
 * Rebuild a glyph from its objects: texts = { [masterId]: glif text }.
 * unreadable(masterId, list) is told of each layer with numbers readGlif could not read.
 */
function glyphFromObjects(texts, defaultMasterId, unreadable) {
  let glyph = null;
  const layers = {};
  const order = [defaultMasterId, ...Object.keys(texts).filter((m) => m !== defaultMasterId)];
  for (const mid of order) {
    if (texts[mid] == null) continue;
    const r = readGlif(texts[mid], mid);
    if (r.unreadable) unreadable(mid, r.unreadable);
    const source = !glyph;
    glyph ??= { name: r.name, unicodes: r.unicodes, ...r.glyphFields };
    layers[mid] = source ? dropGlyphOwned({ ...r.layer, masterId: mid }) : { ...r.layer, masterId: mid };
  }
  if (!glyph) return null;
  if (!glyph.category || !glyph.case) Object.assign(glyph, { ...guessCategory(glyph.unicodes), ...(glyph.category ? { category: glyph.category } : {}), ...(glyph.case ? { case: glyph.case } : {}) });
  return { ...glyph, layers };
}

/** What a checkpoint holds: 'glyphs and project' (version 2) or 'glyphs only' (older). */
export const checkpointScope = (c) => ((c.version ?? 1) >= 2 && c.project ? 'glyphs and project' : 'glyphs only');

/**
 * What restoring a checkpoint changes: restoreGlyphs args, and restoreProject args when the
 * checkpoint holds the project fields and they differ (run first, in the same edit).
 * readObjects(paths) -> Promise<Map(path -> text)>. Glyphs are matched by glyph id,
 * so a glyph renamed since takes back its old name; glyphs made since are deleted.
 * A glyph-only checkpoint is refused (code master-set-changed) when a master it has was deleted since, and any
 * checkpoint when a glyph it would put back holds a number that cannot be read (code unreadable-numbers).
 * Returns { args: { glyphs, order }, project, scope, changed, deleted, created, renamed, notes }.
 */
export async function planRestore(font, checkpoint, readObjects) {
  const byId = new Map(Object.values(font.glyphs).filter((g) => g.id).map((g) => [g.id, g]));
  const glyphs = {};
  const notes = [];
  const changed = [], created = [], deleted = [], renamed = {};
  const need = [];
  const scope = checkpointScope(checkpoint);
  const ids = font.masters.map((m) => m.id);
  const gone = checkpoint.masters.filter((m) => !ids.includes(m));
  let project = null;
  if (scope === 'glyphs only') {
    if (gone.length) {
      throw Object.assign(new Error(`restore: ${checkpoint.name} holds glyphs only (it was made before checkpoints kept the masters), and master${gone.length === 1 ? '' : 's'} ${gone.join(', ')} ${gone.length === 1 ? 'was' : 'were'} deleted since, so its layers have no master to go to. Add the master back first, or restore a newer checkpoint.`), { code: 'master-set-changed', masters: gone });
    }
    notes.push(`${checkpoint.name} holds glyphs only: the family name, the masters' metrics, kerning, the axes and instances and the derived italics stay as they are.`);
  } else {
    const path = projectObjectPath(checkpoint.project);
    const text = (await readObjects([path])).get(path);
    if (text == null) throw new Error(`restore: the checkpoint's project fields are missing from objects/ (${path})`);
    if ((await snapshotProject(font)).hash !== checkpoint.project) project = await withSourceNames(font, JSON.parse(text), checkpoint.project);
    // A checkpoint with no system spec had none, so restoring it clears the spec.
    if (project) project.system ??= null;
  }
  // Masters come back with the project: every glyph is restored whole when the master set differs.
  const sameMasters = !project || project.masters.map((m) => m.id).join('\n') === ids.join('\n');
  for (const [gid, rec] of Object.entries(checkpoint.glyphs)) {
    const now = byId.get(gid);
    if (now && now.name === rec.name && sameMasters) {
      const snap = await snapshotGlyph(font, now);
      const same = Object.keys(rec.masters).every((m) => sameHash(snap[m], rec.masters[m]));
      if (same) continue;
    }
    need.push([gid, rec]);
  }
  const objects = await readObjects([...new Set(need.flatMap(([, rec]) => Object.values(rec.masters).map(objectPath)))]);
  /** @type {string[]} */
  const broken = [];
  for (const [gid, rec] of need) {
    const texts = {};
    for (const [m, h] of Object.entries(rec.masters)) {
      const t = objects.get(objectPath(h));
      if (t == null) throw new Error(`restore: the checkpoint's copy of ${rec.name} (${m}) is missing from objects/`);
      texts[m] = t;
    }
    const g = glyphFromObjects(texts, checkpoint.defaultMaster, (/** @type {string} */ m, /** @type {any[]} */ list) => {
      broken.push(`${rec.name} in ${(project?.masters ?? font.masters).find((/** @type {any} */ x) => x.id === m)?.name ?? m}: ${unreadableText(list)}`);
    });
    g.id = gid;
    const now = byId.get(gid);
    if (now && now.name !== rec.name) {
      // Names may have changed places since: the name it leaves can be one another glyph takes back.
      if (!Object.hasOwn(glyphs, now.name)) glyphs[now.name] = null;
      renamed[now.name] = rec.name;
    }
    glyphs[rec.name] = g;
    (now ? changed : created).push(rec.name);
  }
  if (broken.length) {
    throw Object.assign(new Error(`restore: ${checkpoint.name} was saved with numbers that cannot be drawn, so none of it was put back and your font is as it was. ${broken.slice(0, 3).join('; ')}${broken.length > 3 ? `; and ${broken.length - 3} more` : ''}. Restore another checkpoint, one made before ${broken.length > 1 ? 'those glyphs' : 'that glyph'} went wrong.`), { code: 'unreadable-numbers' });
  }
  for (const g of Object.values(font.glyphs)) {
    if (g.id && checkpoint.glyphs[g.id]) continue;
    if (g.name in glyphs && glyphs[g.name] !== null) continue; // its name is taken back by the checkpoint's glyph
    glyphs[g.name] = null;
    deleted.push(g.name);
  }
  const added = font.masters.filter((m) => !checkpoint.masters.includes(m.id));
  if (added.length && !project) notes.push(`${added.map((m) => m.name).join(', ')} came after this checkpoint; those layers are kept as they are.`);
  if (added.length && project) notes.push(`${added.map((m) => m.name).join(', ')} came after this checkpoint and ${added.length === 1 ? 'is' : 'are'} deleted with ${added.length === 1 ? 'its' : 'their'} layers.`);
  return { args: { glyphs, order: checkpoint.order }, project, scope, changed, created, deleted, renamed, notes };
}

/**
 * An open proposal as saved data. One opened from a file is written back as it was read: what it was made on does not change
 * while it waits, and one that an earlier Stemma saved without it (on) stays so, since the font it was made on is not known.
 * @param {any} font @param {any} p @param {{ now?: number }} [opts]
 */
export async function proposalRecord(font, p, { now = Date.now() } = {}) {
  if (p.record) return p.record;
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
    // Who proposed it (the caller kind), so a reopened proposal is still that caller's: an MCP client may
    // reject its own after a restart, and the person's stays the person's. One reopened as another caller's
    // (the agent's, reopened as the person's) keeps its author.
    ...(typeof p.by === 'string' ? { by: p.author ?? p.by } : {}),
    // Version 2 (issue #60): the project leaves the proposal writes, each with a hash of the value it
    // read, so a proposal reopened after an independent change to one of them is found stale.
    ...(p.reads && Object.keys(p.reads).length ? { version: 2, fieldHash: FIELD_HASH, reads: p.reads, fields: p.fields.map((/** @type {any} */ f) => f.key) } : {}),
    // Version 3 (#975): the font it was made on, as far as it shows or leans on it, which is what it is opened on again.
    ...(p.madeOn ? { version: 3, on: proposedOn(p) } : {}),
  };
}

/** A proposal's file: its parts a line each, and all of the font it was made on in one. @param {any} record */
export function proposalText({ on, ...record }) {
  const text = JSON.stringify(record, null, 2);
  return `${on === undefined ? text : `${text.slice(0, -2)},\n  "on": ${JSON.stringify(on)}\n}`}\n`;
}
