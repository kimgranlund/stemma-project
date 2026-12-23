// The preview an edit to the designspace carries (#88): each axis's tag and name, each master's
// and named instance's place before and after (in user coordinates, as the Masters pane and
// addInstance read them), places added or deleted, the default master, and a proof of a glyph at
// every named place after the edit, with its height and advance. On a height axis, when the
// names of two places rank them by size (Short, Medium, Tall) and the measured heights disagree,
// a warning asks for review. Stemma never renames them by inference. Nothing blends where two masters,
// or two layers of the glyph, sit at one place, or where an axis limit or a master's place is not a number:
// the preview says so instead of a proof (#922, #930).

import { designAxes, readInstances, mapToUser } from '../store/ufo.js';
import { glyphAt, glyphSources } from '../core/interpolate.js';
import { normalizeValue } from '../core/variation.js';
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
  // Past the last map point is that point, so a map would turn a value that is not a number into its end.
  const userOf = (loc) => Object.fromEntries(axes.map((a) => [a.tag, Number.isFinite(loc[a.tag]) ? round2(mapToUser(a, loc[a.tag])) : NaN]));
  const masters = font.masters.map((m) => {
    const location = Object.fromEntries(axes.map((a) => [a.tag, m.location?.[a.tag] ?? a.default]));
    return { kind: 'master', id: m.id, name: m.name, location, user: userOf(location) };
  });
  const written = new Map((font.designspace?.instances ?? []).map((i) => [i.id, i]));
  const instances = readInstances(font, axes).instances.map((i) => {
    const rec = written.get(i.instanceId);
    const bad = rec?.linkedMaster ? [] : Object.entries(rec?.location ?? {}).filter(([, c]) => !Number.isFinite(c?.design ?? c?.user)).map(([tag]) => [tag, NaN]);
    const location = { ...i.location, ...Object.fromEntries(bad) };
    return { kind: 'instance', id: i.instanceId ?? i.id, name: i.styleName, location, user: userOf(location) };
  });
  return { axes, list: [...masters, ...instances] };
}

/** A master's layer with its smart parts and components drawn out, so a composite measures its ink. */
function drawnOut(font, layer, masterId) {
  const d = drawOutSmart(font, { ...layer, masterId });
  if (!d.components?.length) return d;
  return { ...d, paths: [...d.paths, ...componentPaths({ ...d, masterId }, font).map(({ mirrored, ...p }) => p)], components: [] };
}

/** Top of the ink, bottom of the ink and advance of glyph at a design location, or the problem. */
function measure(font, glyph, location, axes) {
  const bad = axes.find((a) => !Number.isFinite(location[a.tag]));
  if (bad) return { problem: `${bad.tag} is not a number` };
  const r = glyphAt(font, glyph, location, { axes, draw: (l, mid) => drawnOut(font, l, mid) });
  if (!r.layer) return { problem: r.problem };
  const box = layerBounds(r.layer, font);
  return box ? { height: round2(box.yMax), baseline: round2(box.yMin), advance: round2(r.layer.width) } : { problem: 'no ink' };
}

/** The glyphs to proof, best first: the one in view when it has ink at the default master, then the usual reference glyphs. @returns {string[]} */
function proofGlyphs(font, preferred) {
  const def = defaultMasterOf(font).id;
  const inked = (name) => {
    const l = font.glyphs[name]?.layers[def];
    return !!(l && (l.paths.length || l.components?.length));
  };
  return [...new Set([preferred, ...PROOF_GLYPHS])].filter((n) => n && inked(n));
}

/** The tags of the height axes: tag HGHT, or a designspace axis named with the word height. */
function heightTags(font) {
  const named = (font.designspace?.axes ?? []).filter((a) => a.tag === 'HGHT' || /\bheight\b/i.test(a.name ?? '')).map((a) => a.tag);
  const used = new Set(font.masters.flatMap((m) => Object.keys(m.location ?? {})));
  return [...new Set([...named, ...(used.has('HGHT') ? ['HGHT'] : [])])];
}

/**
 * What keeps every glyph of a font from being measured: a master's place, or else a limit of the axis, that is not a
 * number, one cause per axis; empty for none.
 * @param {any} font @param {'was' | 'is'} verb
 */
function notNumbers(font, verb) {
  return designAxes(font).flatMap((a) => {
    const masters = font.masters.filter((/** @type {any} */ m) => m.location?.[a.tag] != null && !Number.isFinite(m.location[a.tag]));
    if (masters.length) return masters.map((/** @type {any} */ m) => `the place of ${m.name} on ${a.tag} ${verb} not a number`);
    const written = font.designspace?.axes?.find((/** @type {any} */ x) => x.tag === a.tag);
    const limits = [a.min, a.default, a.max, ...(written ? [written.minimum, written.default, written.maximum] : [])];
    return limits.every(Number.isFinite) ? [] : [`a limit of the axis ${a.tag} ${verb} not a number`];
  }).join('; ');
}

/** @typedef {{ id: string, name: string }} Source a master or an intermediate layer, as a message names it */

/**
 * The masters and intermediate layers a glyph draws from that sit at one place, a list per place, as the variation
 * model finds them (designModel in src/core/variation.js); of a glyph the font lacks, the masters. A glyph blends nowhere while there is one.
 * On an axis the model cannot normalise (notNumbers) the coordinates are compared as written: against a limit at
 * Infinity every value on that side would come out at 0, and so together.
 * @param {any} font @param {string} glyph @returns {Source[][]}
 */
function meetings(font, glyph) {
  const axes = designAxes(font);
  /** @type {Map<string, Source[]>} */
  const places = new Map();
  for (const s of glyphSources(font, font.glyphs[glyph] ?? { layers: {} })) {
    const place = axes.map((a) => {
      const v = s.location[a.tag] ?? a.default;
      const n = [a.min, a.default, a.max].every(Number.isFinite) ? normalizeValue(v, [a.min, a.default, a.max]) : NaN;
      return Number.isFinite(n) ? n : `${v}`;
    }).join();
    const name = s.target ? `the intermediate layer ${s.label} of ${font.masters.find((m) => m.id === s.masterId)?.name ?? s.masterId}` : s.label;
    places.set(place, [...(places.get(place) ?? []), { id: s.target ?? s.masterId, name }]);
  }
  return [...places.values()].filter((at) => at.length > 1);
}

/** "A, B and C sat", or sit: each place where sources meet. @param {Source[][]} at @param {'sat' | 'sit'} verb */
const whoMeet = (at, verb) => at.map((list) => `${list.slice(0, -1).map((x) => x.name).join(', ')} and ${list[list.length - 1].name} ${verb} at the same location`).join('; ');

/** Two sources that meet after the edit and did not before it, or null. @param {Source[][]} was @param {Source[][]} now */
function newMeeting(was, now) {
  const together = (/** @type {Source} */ a, /** @type {Source} */ b) => was.some((at) => at.some((x) => x.id === a.id) && at.some((x) => x.id === b.id));
  for (const at of now) for (const [k, a] of at.entries()) for (const b of at.slice(k + 1)) if (!together(a, b)) return [a, b];
  return null;
}

/** "a", "a and b", or the first five and how many more. @param {string[]} names */
function someOf(names) {
  const more = names.length - 5;
  if (more > 0) return `${names.slice(0, 5).join(', ')} and ${more} more glyph${more === 1 ? '' : 's'}`;
  return names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}` : `${names[0]}`;
}

/**
 * Refuse an edit that puts two sources of a glyph together, in view or not: afterwards no instance or variable font
 * exports, and the error names neither the glyph nor the layers. A new master may take the place of a layer that is not
 * in view, since the layer it was drawn from goes next: these come back as sentences. The glyph measured first is named first.
 * @param {any} before @param {any} after @param {string | undefined} first @returns {string[]}
 */
function refuseMeetings(before, after, first) {
  const had = new Set(before.masters.map((/** @type {any} */ m) => m.id)), masters = new Set(after.masters.map((/** @type {any} */ m) => m.id));
  /** @type {Map<string, string[]>} */
  const refused = new Map(), added = new Map();
  /** What to do instead, for who meets. @type {Map<string, string>} */
  const instead = new Map();
  const axisGone = designAxes(before).length > designAxes(after).length;
  for (const g of new Set([...(first ? [first] : []), ...Object.keys(after.glyphs).filter((n) => after.glyphs[n].intermediates)])) {
    const met = newMeeting(meetings(before, g), meetings(after, g));
    if (!met) continue;
    const isNew = met.some((x) => masters.has(x.id) && !had.has(x.id)), layer = met.find((x) => !masters.has(x.id));
    const to = g !== first && isNew ? added : refused;
    const who = `${met[0].name} and ${met[1].name}`;
    instead.set(who, axisGone ? 'Move or delete one of them first'
      : isNew && layer ? `Give one of them another place, or delete the layer in the same edit (deleteIntermediate id=${layer.id.split('~')[1]})` : 'Give one of them another place');
    to.set(who, [...(to.get(who) ?? []), g]);
  }
  for (const [who, names] of refused) throw new Error(`This edit would put ${who} at the same location, so ${someOf(names)} could not be drawn between the masters. ${instead.get(who)}.`);
  return [...added].map(([who, names]) => `${who} sit at the same location after this edit, so ${someOf(names)} cannot be drawn between the masters, and no instance or variable font can be exported, until one of the two is moved or deleted`);
}

/** Pairs of places that differ on a height axis only and whose names rank them by height: { a: the taller name, b }. */
function rankedPairs(font, places, axes) {
  const tall = heightTags(font);
  if (!tall.length) return [];
  const others = axes.map((a) => a.tag).filter((t) => !tall.includes(t));
  const ranked = places.filter((p) => heightRank(p.name) != null);
  return ranked.flatMap((a) => ranked.filter((b) => heightRank(a.name) > heightRank(b.name) && others.every((t) => `${a.location[t]}` === `${b.location[t]}`)).map((b) => ({ a, b })));
}

/** The ranked pairs whose proofs measure the other way, each once. */
function sizeOrderPairs(font, proofs, axes) {
  const seen = new Set();
  return rankedPairs(font, proofs.filter((p) => p.height != null), axes).filter(({ a, b }) => {
    const key = `${a.name}@${JSON.stringify(a.user)}|${b.name}@${JSON.stringify(b.user)}`;
    if (a.height >= b.height - 1 || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

const at = (p) => Object.entries(p.user).map(([t, v]) => `${t} ${v}`).join(', ');

/**
 * Proofs of one glyph at every place of a font, and its size-order pairs.
 * @param {any} font
 * @param {string} glyph one no two of whose sources meet
 */
function proofsOf(font, glyph) {
  const { axes, list } = placesOf(font);
  const def = defaultMasterOf(font).id;
  const proofs = list.map((p) => ({ glyph, name: p.name, kind: p.kind, default: p.kind === 'master' && p.id === def, location: p.location, user: p.user, ...measure(font, glyph, p.location, axes) }));
  return { proofs, pairs: sizeOrderPairs(font, proofs, axes) };
}

/**
 * Both sides of an edit measured on one glyph, the one in view where it can be. A glyph blends nowhere while two
 * of its sources meet, so the next reference glyph that blends on both sides stands in; none does in a font with
 * notNumbers. notes say what was not measured
 * and why; unchecked is why nothing could be measured after the edit; pairs before the edit are null when nothing then could be.
 * @param {any} before @param {any} after @param {string | null} preferred
 */
function compared(before, after, preferred) {
  const glyphs = proofGlyphs(after, preferred);
  const now = new Map(glyphs.map((g) => [g, meetings(after, g)])), was = new Map(glyphs.map((g) => [g, meetings(before, g)]));
  const lostNow = notNumbers(after, 'is'), lostWas = notNumbers(before, 'was');
  const whyNow = (/** @type {string} */ g) => lostNow || whoMeet(now.get(g) ?? [], 'sit'), whyWas = (/** @type {string} */ g) => lostWas || whoMeet(was.get(g) ?? [], 'sat');
  const first = glyphs[0];
  const notes = refuseMeetings(before, after, first);
  if (!first) return { glyph: null, proofs: [], pairs: [], prior: [], notes, unchecked: null };
  const glyph = glyphs.find((g) => !whyNow(g) && !whyWas(g)) ?? glyphs.find((g) => !whyNow(g)) ?? null;
  const firstNow = whyNow(first), firstWas = whyWas(first);
  if (!glyph) {
    if (firstWas) notes.push(`${firstWas} before this edit, so what ${first} measured then could not be compared`);
    notes.push(`${firstNow} after this edit, so there is no proof of ${first}`);
    return { glyph, proofs: [], pairs: [], prior: null, notes, unchecked: firstNow };
  }
  if (glyph !== first) notes.push(`${firstNow ? `${firstNow} after this edit` : `${firstWas} before this edit`}, so ${glyph} is measured in place of ${first}`);
  let prior = null;
  if (!whyWas(glyph)) {
    const then = proofGlyphs(before, glyph).find((g) => !meetings(before, g).length);
    prior = then ? proofsOf(before, then).pairs : [];
  } else notes.push(`${whyWas(glyph)} before this edit, so what ${glyph} measured then could not be compared`);
  return { glyph, ...proofsOf(after, glyph), prior, notes, unchecked: null };
}

/**
 * The preview, or null when the edit leaves the axes, places, their names and the default alone and mends no value that is not a number.
 * warnings are every size-order mismatch after the edit; held are those the edit made (the same
 * names measured in the same order before it are only warned about again, not held), or could have made:
 * all of them when nothing could be measured before it, and the ranked names when nothing can be after it.
 * notProofed says what was not measured because masters or layers sat at one place or a value was
 * not a number, so an edit that mends it goes through; one that moves two sources of any glyph together is refused.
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
    || places.some(moved) || defaultMasterOf(before).id !== defaultMasterOf(after).id
    // A limit that is a number now lets the glyphs be measured for the first time.
    || notNumbers(before, 'is') !== notNumbers(after, 'is');
  if (!changed) return null;
  const now2 = compared(before, after, glyph);
  const prior = new Set((now2.prior ?? []).map((x) => `${x.a.name}|${x.b.name}`));
  const unranked = now2.unchecked ? rankedPairs(after, now.list, now.axes)[0] : null;
  const message = ({ a, b }) => `${a.name} (${at(a)}) measures ${a.height} on ${now2.glyph}, shorter than ${b.name} (${at(b)}) at ${b.height}, though its name ranks it taller: review the names or the places; Stemma does not rename them`;
  return {
    axes,
    places,
    defaultMaster: { before: defaultMasterOf(before).name, after: defaultMasterOf(after).name },
    proofs: now2.proofs,
    warnings: now2.pairs.map(message),
    ...(now2.notes.length ? { notProofed: now2.notes } : {}),
    held: unranked ? [`the names ${unranked.a.name} and ${unranked.b.name} rank those places by height, and no glyph could be measured to check them: ${now2.unchecked}`]
      : now2.pairs.filter((x) => !prior.has(`${x.a.name}|${x.b.name}`)).map(message),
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
