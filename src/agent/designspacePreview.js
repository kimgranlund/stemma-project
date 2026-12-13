// The preview an edit to the designspace carries (#88): each axis's tag and name, each master's
// and named instance's place before and after (in user coordinates, as the Masters pane and
// addInstance read them), places added or deleted, the default master, and a proof of a glyph at
// every named place after the edit, with its height and advance. On a height axis, when the
// names of two places rank them by size (Short, Medium, Tall) and the measured heights disagree,
// a warning asks for review. Stemma never renames them by inference.

import { designAxes, readInstances, mapToUser } from '../store/ufo.js';
import { glyphAt } from '../core/interpolate.js';
import { layerBounds, defaultMasterOf, componentPaths } from '../core/model.js';
import { drawOutSmart } from '../core/smart.js';
import { round2 } from '../core/geometry.js';

/**
 * Words that rank a style by height, smallest first, compared only between places that differ on
 * a height axis alone. English only for now; the vocabulary holds labels for other languages later.
 */
export const HEIGHT_SCALE = [['short', 'low'], ['medium', 'regular', 'normal'], ['tall', 'high']];

/** The rank of a style name on HEIGHT_SCALE, from its whole words (the highest wins), or null. */
export function heightRank(name) {
  const words = String(name ?? '').toLowerCase().split(/[^a-z]+/).filter(Boolean);
  for (let r = HEIGHT_SCALE.length - 1; r >= 0; r--) if (words.some((w) => HEIGHT_SCALE[r].includes(w))) return r;
  return null;
}

/** Glyphs tried for the proof after the one in view, when that one is missing or has no ink. */
const PROOF_GLYPHS = ['n', 'x', 'H', 'o', 'i'];


/**
 * Every master and named instance: { kind, id, name, location (design), user (user) }.
 * @param {any} font
 */
function placesOf(font) {
  const axes = designAxes(font);
  const userOf = (loc) => Object.fromEntries(axes.map((a) => [a.tag, round2(mapToUser(a, loc[a.tag]))]));
  const masters = font.masters.map((m) => {
    const location = Object.fromEntries(axes.map((a) => [a.tag, m.location?.[a.tag] ?? a.default]));
    return { kind: 'master', id: m.id, name: m.name, location, user: userOf(location) };
  });
  const { instances } = readInstances(font, axes);
  return { axes, list: [...masters, ...instances.map((i) => ({ kind: 'instance', id: i.instanceId ?? i.id, name: i.styleName, location: i.location, user: userOf(i.location) }))] };
}

/** A master's layer with its smart parts and components drawn out, so a composite measures its ink. */
function drawnOut(font, layer, masterId) {
  const d = drawOutSmart(font, { ...layer, masterId });
  if (!d.components?.length) return d;
  return { ...d, paths: [...d.paths, ...componentPaths({ ...d, masterId }, font).map(({ mirrored, ...p }) => p)], components: [] };
}

/** Top of the ink, bottom of the ink and advance of glyph at a design location, or the problem. */
function measure(font, glyph, location, axes) {
  const r = glyphAt(font, glyph, location, { axes, draw: (l, mid) => drawnOut(font, l, mid) });
  if (!r.layer) return { problem: r.problem };
  const box = layerBounds(r.layer, font);
  return box ? { height: round2(box.yMax), baseline: round2(box.yMin), advance: round2(r.layer.width) } : { problem: 'no ink' };
}

/** The glyph to proof: the one in view when it has ink at the default master, else a usual reference glyph. */
function proofGlyph(font, preferred) {
  const def = defaultMasterOf(font).id;
  const inked = (name) => {
    const l = font.glyphs[name]?.layers[def];
    return !!(l && (l.paths.length || l.components?.length));
  };
  return [preferred, ...PROOF_GLYPHS].find((n) => n && inked(n)) ?? null;
}

/** The tags of the height axes: tag HGHT, or a designspace axis named with the word height. */
function heightTags(font) {
  const named = (font.designspace?.axes ?? []).filter((a) => a.tag === 'HGHT' || /\bheight\b/i.test(a.name ?? '')).map((a) => a.tag);
  const used = new Set(font.masters.flatMap((m) => Object.keys(m.location ?? {})));
  return [...new Set([...named, ...(used.has('HGHT') ? ['HGHT'] : [])])];
}

/**
 * Pairs of places whose names rank them one way by height and whose proofs measure the other,
 * among places that differ on a height axis only. Each pair once: { a: taller-named, b }.
 */
function sizeOrderPairs(font, proofs, axes) {
  const tall = heightTags(font);
  if (!tall.length) return [];
  const others = axes.map((a) => a.tag).filter((t) => !tall.includes(t));
  const ranked = proofs.filter((p) => p.height != null && heightRank(p.name) != null);
  const seen = new Set(), out = [];
  for (const a of ranked) {
    for (const b of ranked) {
      if (!(heightRank(a.name) > heightRank(b.name) && a.height < b.height - 1)) continue;
      if (others.some((t) => a.location[t] !== b.location[t])) continue;
      const key = `${a.name}@${JSON.stringify(a.user)}|${b.name}@${JSON.stringify(b.user)}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ a, b });
    }
  }
  return out;
}

const at = (p) => Object.entries(p.user).map(([t, v]) => `${t} ${v}`).join(', ');

/**
 * Proofs and size-order pairs of a font as it is.
 * @param {any} font
 * @param {string | null} preferred the glyph in view
 */
function proofsOf(font, preferred) {
  const { axes, list } = placesOf(font);
  const glyph = proofGlyph(font, preferred);
  if (!glyph) return { glyph: null, proofs: [], pairs: [] };
  const def = defaultMasterOf(font).id;
  const proofs = list.map((p) => ({ glyph, name: p.name, kind: p.kind, default: p.kind === 'master' && p.id === def, location: p.location, user: p.user, ...measure(font, glyph, p.location, axes) }));
  return { glyph, proofs, pairs: sizeOrderPairs(font, proofs, axes) };
}

/**
 * The preview, or null when the edit leaves the axes, places, their names and the default alone.
 * warnings are every size-order mismatch after the edit; held are those the edit made (the same
 * names measured in the same order before it are only warned about again, not held).
 * @param {any} before the font before the edit
 * @param {any} after the font after it
 * @param {string | null} glyph the glyph in view
 */
export function designspacePreview(before, after, glyph) {
  if (before.designspace === after.designspace && before.masters === after.masters && before.defaultMaster === after.defaultMaster) return null;
  const was = placesOf(before), now = placesOf(after);
  const axisBefore = new Map((before.designspace?.axes ?? []).map((a) => [a.id, a]));
  const axisAfter = new Map((after.designspace?.axes ?? []).map((a) => [a.id, a]));
  const axes = [
    ...[...axisAfter.values()].map((a) => ({ id: a.id, before: axisBefore.has(a.id) ? { tag: axisBefore.get(a.id).tag, name: axisBefore.get(a.id).name } : null, after: { tag: a.tag, name: a.name } })),
    ...[...axisBefore.values()].filter((a) => !axisAfter.has(a.id)).map((a) => ({ id: a.id, before: { tag: a.tag, name: a.name }, after: null })),
  ];
  const key = (p) => `${p.kind}:${p.id}`;
  const prev = new Map(was.list.map((p) => [key(p), p]));
  /** @type {{ kind: string, name: string, nameBefore?: string, before: Record<string, number> | null, after: Record<string, number> | null }[]} */
  const places = [
    ...now.list.map((p) => {
      const b = prev.get(key(p));
      return { kind: p.kind, name: p.name, ...(b && b.name !== p.name ? { nameBefore: b.name } : {}), before: b?.user ?? null, after: p.user };
    }),
    ...was.list.filter((p) => !now.list.some((q) => key(q) === key(p))).map((p) => ({ kind: p.kind, name: p.name, before: p.user, after: null })),
  ];
  const moved = (p) => p.nameBefore || !p.before || !p.after || JSON.stringify(p.before) !== JSON.stringify(p.after);
  const changed = axes.some((a) => !a.before || !a.after || a.before.tag !== a.after.tag || a.before.name !== a.after.name)
    || places.some(moved) || defaultMasterOf(before).id !== defaultMasterOf(after).id;
  if (!changed) return null;
  const now2 = proofsOf(after, glyph);
  const prior = new Set(proofsOf(before, glyph).pairs.map((x) => `${x.a.name}|${x.b.name}`));
  const message = ({ a, b }) => `${a.name} (${at(a)}) measures ${a.height} on ${now2.glyph}, shorter than ${b.name} (${at(b)}) at ${b.height}, though its name ranks it taller: review the names or the places; Stemma does not rename them`;
  return {
    axes,
    places,
    defaultMaster: { before: defaultMasterOf(before).name, after: defaultMasterOf(after).name },
    proofs: now2.proofs,
    warnings: now2.pairs.map(message),
    held: now2.pairs.filter((x) => !prior.has(`${x.a.name}|${x.b.name}`)).map(message),
  };
}

/**
 * The preview as short lines for a decision card: each axis that changes, each place that moves,
 * is renamed, added or deleted (and how many stay), the default, and the proofs. Empty for none.
 * @param {ReturnType<typeof designspacePreview>} ds
 * @returns {string[]}
 */
export function designspaceLines(ds) {
  if (!ds) return [];
  const loc = (l) => Object.entries(l).map(([t, v]) => `${t} ${v}`).join(', ');
  const out = [];
  for (const a of ds.axes) {
    if (!a.before) out.push(`Axis added: ${a.after.name} (${a.after.tag})`);
    else if (!a.after) out.push(`Axis deleted: ${a.before.name} (${a.before.tag})`);
    else if (a.before.tag !== a.after.tag || a.before.name !== a.after.name) out.push(`Axis ${a.before.name} (${a.before.tag}) → ${a.after.name} (${a.after.tag})`);
  }
  let still = 0;
  for (const p of ds.places) {
    const what = p.kind === 'master' ? 'Master' : 'Instance';
    if (!p.after) out.push(`${what} deleted: ${p.name} (${loc(p.before)})`);
    else if (!p.before) out.push(`${what} added: ${p.name} at ${loc(p.after)}`);
    else if (p.nameBefore || loc(p.before) !== loc(p.after)) out.push(`${what} ${p.nameBefore ? `${p.nameBefore} → ${p.name}` : p.name}: ${loc(p.before) === loc(p.after) ? loc(p.after) : `${loc(p.before)} → ${loc(p.after)}`}`);
    else still++;
  }
  if (still) out.push(`${still} other place${still === 1 ? '' : 's'} unchanged`);
  if (ds.defaultMaster.before !== ds.defaultMaster.after) out.push(`Default master: ${ds.defaultMaster.before} → ${ds.defaultMaster.after}`);
  if (ds.proofs.length) out.push(`Proof of ${ds.proofs[0].glyph} (top of the ink, advance): ${ds.proofs.map((p) => `${p.name}${p.default ? ' (default)' : ''} ${p.height ?? p.problem}${p.advance != null ? `, ${p.advance}` : ''}`).join('; ')}`);
  return out;
}
