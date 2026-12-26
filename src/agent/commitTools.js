// The session's tools that settle changes: commit (accept or reject a proposal, whole or by
// glyph) and history (undo, redo, list). Split from editTools.js, which makes the changes.

import { registry } from '../kernel/index.js';
import { runStepsOnGlyph, runStepsOnFont } from '../core/compose.js';
import { glyphIdOf, glyphNameOf } from '../core/ids.js';
import { readField, fieldChanges, fieldLabel, labelledFields } from '../core/projectFields.js';
import { designspacePreview, designspaceLines } from './designspacePreview.js';
import { layerInView, masterOfTarget, glyphNamed, settingsOf, everyLayer } from '../core/model.js';
import { POLICY, callerLabel, decide } from '../core/policy.js';
import { UnseenChange, nameList } from './unseen.js';
import { turnStepCount } from './turnSteps.js';
import { restoreOverChanged } from '../core/intermediateList.js';
import { newDesignspaceFaults } from '../core/designspace.js';
import { caltRule } from '../core/alternates.js';
import { keepLater, nameLeft, setsKerning } from './commitLater.js';
import { fieldsBack } from './fieldsBack.js';
import { takenBack, takenBackText, withUnshown } from './takenBack.js';
import { acceptWarnings } from './acceptWarnings.js';
import { hatchWarnings } from './hatchWarnings.js';
import { seqFloorOf, belowFloor, refusedForIds } from './seqFloor.js';


/**
 * True when any master's kerning or groups differ: a commit that changed only master font info is not a kerning change.
 * @param {any[]} before @param {any[]} after
 */
function kerningDiffers(before, after) {
  const by = new Map(before.map((m) => [m.id, m]));
  if (before.length !== after.length) return true;
  return after.some((m) => {
    const o = by.get(m.id);
    return !o || JSON.stringify(o.kerning ?? null) !== JSON.stringify(m.kerning ?? null) || JSON.stringify(o.groups ?? null) !== JSON.stringify(m.groups ?? null);
  });
}

/** The arguments that name glyphs with no 'glyph-name' format to say so: a sort's order, a kerning group's glyphs, a rule's, and the names inside a spacing link, a derived style's swaps and the parameters of a corner or head component (#731). */
const NAMING_ARGS = /** @type {Record<string, string[]>} */ ({ restoreGlyphs: ['order'], setKerningGroup: ['glyphs'], setAlternates: ['defaults', 'alternates'], setMetricsKey: ['key'], setDerivedStyle: ['recipe'], attachTreatment: ['params'], setTreatmentParams: ['set'] });

/** The arguments whose name is a new one, so it means no glyph there is. @type {Record<string, string>} */
const NEW_NAMES = { createGlyph: 'glyph', renameGlyph: 'to' };

/**
 * An argument that names glyphs, with each name passed through to: a name, a list of them, a spacing link, a treatment's source or a recipe's swaps.
 * @param {any} v @param {(name: string) => string} to @returns {any}
 */
function mapNames(v, to) {
  if (typeof v === 'string') return to(v);
  if (Array.isArray(v)) return v.map((x) => mapNames(x, to));
  for (const key of ['glyph', 'source']) if (typeof v?.[key] === 'string') return { ...v, [key]: to(v[key]) };
  return v?.swaps ? { ...v, swaps: mapNames(v.swaps, to) } : v;
}

/**
 * The glyph names in a step's arguments: each argument whose schema has format 'glyph-name' (a component's base,
 * setUnicodes' glyph, a kerning side) or that NAMING_ARGS lists, as [key, names]. A name the step gives is not among them.
 * @param {any} st
 * @returns {[string, string[]][]}
 */
function glyphArgs(st) {
  const props = (registry.has(st.op) ? registry.get(st.op).args?.properties : null) ?? {};
  /** @type {[string, string[]][]} */
  const out = [];
  for (const [key, schema] of Object.entries(props)) {
    const named = [schema?.format, schema?.items?.format].includes('glyph-name') || NAMING_ARGS[st.op]?.includes(key);
    if (!named || NEW_NAMES[st.op] === key) continue;
    /** @type {string[]} */
    const names = [];
    mapNames(st.args?.[key], (name) => { names.push(name); return name; });
    if (names.length) out.push([key, names]);
  }
  return out;
}

/** The glyph names a restoreProject puts back in the kerning, the groups and the derived styles' swaps. @param {any} st @returns {string[]} */
const projectNames = (st) => (st.op === 'restoreProject' ? [...kernedNames(st.args.masters), ...Object.values(st.args.derivedStyles ?? {}).flatMap((r) => (r?.swaps ?? []).flat())] : []);

/**
 * A restoreProject with each glyph name it puts back passed through to. A pair, a place in a group or a swap with a glyph that has none is left out.
 * @param {any} st @param {(name: string) => string | null} to
 */
function mapProjectNames(st, to) {
  const row = (/** @type {Record<string, any>} */ o, /** @type {(v: any) => any} */ value) => Object.fromEntries(Object.entries(o).flatMap(([n, v]) => { const now = to(n); return now === null ? [] : [[now, value(v)]]; }));
  const list = (/** @type {string[]} */ names) => names.map(to).filter((n) => n !== null);
  const masters = st.args.masters.map((/** @type {any} */ m) => ({
    ...m,
    ...(m.kerning ? { kerning: Object.fromEntries(Object.entries(row(m.kerning, (seconds) => row(seconds, (v) => v))).filter(([, seconds]) => Object.keys(seconds).length)) } : {}),
    ...(m.groups ? { groups: Object.fromEntries(Object.entries(m.groups).map(([k, names]) => [k, list(names)])) } : {}),
  }));
  const styles = st.args.derivedStyles && Object.fromEntries(Object.entries(st.args.derivedStyles).map(([id, r]) => [id, r?.swaps ? { ...r, swaps: r.swaps.map(list).filter((/** @type {string[]} */ pair) => pair.length === 2) } : r]));
  return { ...st, args: { ...st.args, masters, ...(styles ? { derivedStyles: styles } : {}) } };
}

/**
 * Whether a name stood for no glyph when the edit was proposed, and is one's now that had another then: what is saved under it is not that one's.
 * @param {{ argGlyphIds?: Record<string, string> }} p @param {ReadonlyMap<string, { now: string }>} renamedSince @param {string} name
 */
const nobodys = (p, renamedSince, name) => !p.argGlyphIds?.[name] && [...renamedSince.values()].some(({ now }) => now === name);

/**
 * The ids of the glyphs that steps name in their arguments, by name, for glyphs that exist: a
 * proposal keeps them so commit can follow a rename made while it was open (I2).
 * @param {any} font
 * @param {any[]} steps
 */
export function argGlyphIdsOf(font, steps) {
  /** @type {Record<string, string>} */
  const ids = {};
  // A step that sets kerning is also held to what there was, so that is followed too.
  const kerned = steps.some(setsKerning) ? [...kernedNames(font.masters)] : [];
  for (const st of steps) for (const n of [...glyphArgs(st).flatMap(([, names]) => names), ...projectNames(st), ...kerned]) if (glyphNamed(font, n)?.id) ids[n] = font.glyphs[n].id;
  return ids;
}

/**
 * A step with the glyphs it names followed to their current names: its routing glyph and every
 * glyph-name argument. A kerning group (@name) never equals a glyph name, so it is left alone.
 * @param {any} st
 * @param {(name: string) => string} follow
 */
function followStep(st, follow) {
  /** @type {Record<string, any> | undefined} */
  let args;
  for (const [key] of glyphArgs(st)) {
    const v = st.args[key], named = mapNames(v, follow);
    if (JSON.stringify(named) !== JSON.stringify(v)) (args ??= { ...st.args })[key] = named;
  }
  return { ...st, ...(st.glyph ? { glyph: follow(st.glyph) } : {}), ...(args ? { args } : {}) };
}

/**
 * The name a glyph has now: the one it was known by while that glyph still has its id, else where its id is. Two
 * glyphs can share an id (#731), and one that kept its name was not renamed. @param {any} font @param {string} id @param {string} name
 */
const nameNow = (font, id, name) => (glyphIdOf(font, name) === id ? name : glyphNameOf(font, id));

/**
 * What each font step of an edit made of the glyph names, in order: a proposal keeps it, so commit knows which step
 * gives which name, whatever the operation, and ids: which glyph each name meant as the step left it (none for a new one).
 * @param {{ results: readonly Record<string, any>[], gave: Record<string, string | undefined>[] }} run as runStepsOnFont returns it
 * @returns {{ created: string[], renamed: Record<string, string>, ids: Record<string, string | undefined> }[]}
 */
export function namingOf({ results, gave }) {
  return results.map(({ created = [], renamed = {} }, i) => ({ created, renamed, ids: gave[i] }));
}

/**
 * The steps with the glyphs they name followed to the names they have now, step by step. A name is followed until a step
 * of the proposal gives it to another glyph: from there on it means that glyph (#731). Throws where two glyphs the
 * proposal showed apart would land under one name, and where a step names a glyph that is gone and another has its name
 * now. A step on a gone glyph that the accept leaves out is left out too, and so is a glyph it leaves out whose name is
 * another's now. Throws with needs where a step that lands names that one, which a refusal then asks for.
 * @param {{ steps: readonly any[], naming: ReturnType<typeof namingOf>, defaultGlyph: string, before: Record<string, any>, after: Record<string, any>, masters?: { before: any[], after: any[] } | null, argGlyphIds?: Record<string, string> }} p
 * @param {any} font the font now
 * @param {ReadonlyMap<string, { now: string, id: string }>} renamedSince the glyphs renamed since the proposal was made, by the name it knows them by
 * @param {ReadonlySet<string>} gone the names of the glyphs gone since @param {(name: string) => boolean} wanted whether the accept takes the glyph the proposal knows by that name
 * @param {Set<string>} [failed] takes the glyph of a step that names another's now, which throws without it
 * @returns {{ steps: any[], relied: Map<string, boolean>, left: Set<string> }} relied: names of glyphs a step makes and a later one uses, true where that one lands; left: names of glyphs left out that are other glyphs' now
 */
function followSteps(p, font, renamedSince, gone, wanted, failed) {
  /** @type {Map<string, { now: string, id: string, early?: boolean }>} */
  const names = new Map(renamedSince);
  const lost = new Set(gone), given = new Map(); // given: each name a step so far gave a glyph, and the name the proposal knows that glyph by
  const made = new Set(), relied = new Map(), left = new Set(); // left: the names of glyphs left out, whose names are other glyphs' now
  const follow = (/** @type {string} */ name) => names.get(name)?.now ?? name;
  const gives = (/** @type {string} */ name) => { names.delete(name); lost.delete(name); given.set(name, name); };
  /** A record made under its later name is known by the first one only until the step that renames it. @param {string} name */
  const leaves = (name) => { if (names.get(name)?.early) names.delete(name); };
  /** Whether a glyph the proposal did not show there has the name now. @param {string} name */
  const held = (name) => { const id = glyphIdOf(font, name); return !!id && id !== p.before[name]?.id; };
  /** The name the later steps leave a glyph under. @param {string} name @returns {string} */
  const last = (name) => p.naming.slice(fontStep).reduce((n, { renamed }) => renamed[n] ?? n, name);
  let fontStep = 0, onto = p.defaultGlyph; // the glyph a step that names none runs on, as runStepsOnFont has it
  const steps = p.steps.flatMap((st) => {
    const fontOp = registry.get(st.op).scope === 'font', { created, renamed } = fontOp ? p.naming[fontStep++] : { created: [], renamed: {} };
    const moves = Object.entries(renamed), gets = [...created, ...moves.map(([, to]) => to)];
    // Find and replace would run on a name the designer gave since: each glyph takes the name it was shown with, and one shown with none keeps its own.
    if (st.op === 'renameGlyphs' && st.args.glyphs.some((/** @type {string} */ n) => names.has(n) || lost.has(n))) return batch(st, moves);
    const on = fontOp ? st.args.glyph ?? created[0] : st.glyph ?? onto; // the glyph it works on or makes, if there is one
    const uses = [...(fontOp ? [] : [on]), ...glyphArgs(st).flatMap(([key, list]) => (key === 'order' ? [] : list))];
    const out = on && ![on, ...gets].some(wanted);
    if (out && created.some(held) && !created.some((n) => wanted(last(n)))) { onto = /** @type {string} */ (created.at(-1)); return leave(created); }
    if ([...uses, ...(out ? gets : [])].some((n) => lost.has(n))) {
      if (out) return drop(gets);
      const absent = uses.filter((n) => left.has(n)), by = on ?? st.args.defaults?.find(wanted), kerning = registry.get(st.op).namespace === 'kerning';
      if (absent.length) {
        // One the edit takes away again is asked for only where what it shows still names it.
        // Without a kerning step on a record that takes a glyph's name, what an earlier one did to that glyph would stay.
        const at = absent.find((n) => (kerning ? kernedNames(p.masters?.after ?? []).has(last(n)) : by && p.after[last(by)] && (p.after[last(n)] || st.op === 'addComponent')));
        if (at) throw Object.assign(taken(at), { needs: { name: last(at), at, by: kerning ? null : by } });
        const others = st.args.glyphs?.filter((/** @type {string} */ n) => !absent.includes(n)); // a kerning group's
        if (!others?.length) return drop(gets);
        st = { ...st, args: { ...st.args, glyphs: others } };
      }
      const other = uses.find((n) => lost.has(n) && !left.has(n) && glyphNamed(font, n));
      if (other && !failed) throw taken(other);
      if (other) { failed?.add(/** @type {string} */ (on)); return []; }
    }
    for (const n of uses) if (made.has(n)) relied.set(n, !out || !!relied.get(n));
    let next = fontOp ? st : { ...st, glyph: on };
    if (st.op === 'restoreGlyphs') next = restore(st);
    if (st.op === 'restoreProject') { apart(st); next = mapProjectNames(st, putBack); }
    next = followStep(next, follow);
    for (const [from] of moves) leaves(from);
    for (const name of gets) gives(name);
    for (const name of created) { made.add(name); onto = name; }
    for (const [from, to] of moves) if (onto === from) onto = to;
    return [next];
  });
  return { steps, relied, left };

  /**
   * The name a glyph a checkpoint names has now, or null where it is gone. A name the edit gives to another glyph, or puts back, stays that one's.
   * @param {string} name
   */
  function putBack(name) {
    const shown = p.after[name];
    if (shown && (shown.id !== p.before[name]?.id || lost.has(name))) return name;
    return lost.has(name) || nobodys(p, renamedSince, name) ? null : follow(name);
  }

  /** Throws where two glyphs a checkpoint kerns come to one name now: one it puts back, and one that has taken its name since. @param {any} st */
  function apart(st) {
    const from = new Set();
    for (const name of kernedNames(st.args.masters)) {
      const now = putBack(name);
      if (now !== null && from.has(now)) throw Object.assign(taken(now), { needs: { name: now, at: now } });
      from.add(now);
    }
  }

  /** The steps left out, with the names they would have given. @param {string[]} gets @returns {any[]} */
  function drop(gets) {
    for (const name of gets) lost.add(name);
    return [];
  }

  /** Glyphs left out, whose names are other glyphs' now. @param {string[]} made @returns {any[]} */
  function leave(made) {
    for (const name of made) left.add(name);
    return drop(made);
  }

  /** A batch rename as one rename for each glyph it showed renamed. A glyph that has a name another of them takes steps aside first, so their order does not matter. @param {any} st @param {[string, string][]} moves */
  function batch(st, moves) {
    const rename = (/** @type {string} */ glyph, /** @type {string} */ to) => ({ ...st, op: 'renameGlyph', args: { glyph, to } });
    const kept = moves.filter(([from, to]) => {
      if (!lost.has(from)) return true;
      if (wanted(from) || wanted(to)) throw taken(from);
      return drop([to]).length > 0;
    });
    const aside = new Map(kept.map(([from]) => follow(from)).filter((now) => kept.some(([, to]) => to === now)).map((now) => {
      let free = now;
      do free += '.x'; while (glyphNamed(font, free) || Object.hasOwn(p.after, free));
      return [now, free];
    }));
    const next = kept.map(([from, to]) => rename(aside.get(follow(from)) ?? follow(from), to));
    for (const [from] of kept) leaves(from);
    for (const [from, to] of kept) { gives(to); if (onto === from) onto = to; }
    return [...[...aside].map(([now, free]) => rename(now, free)), ...next];
  }

  /** A record of the renamed glyph, or null to delete it, goes to its new name; another glyph's record takes the name as it is. @param {any} st */
  function restore(st) {
    const put = new Map();
    for (const [name, g] of Object.entries(st.args.glyphs ?? {})) {
      const at = names.get(name), same = at && (g === null || !g.id || g.id === at.id);
      if (!same) names.delete(name);
      let target = same ? at.now : name;
      // Left out, under the name a later step gives it too: the glyph that has the name now is not the record's to replace or delete.
      if (!same && held(name) && !wanted(name)) {
        if (!wanted(last(name))) { leave([name]); continue; }
        // It lands under the later name, so it is made there if nothing has that. The kerning it was shown to take there is another glyph's now.
        if (p.masters && kernedNames([...p.masters.before, ...p.masters.after]).has(name)) throw Object.assign(taken(name), { needs: { name, at: name } });
        if (g && !glyphNamed(font, last(name))) names.set(name, { now: target = last(name), id: g.id, early: true });
      }
      if (put.get(target) ? g : (given.get(target) ?? name) !== name) throw taken(target);
      if (g) { given.set(target, name); lost.delete(name); }
      // A copy of a glyph that is gone is a new one, as it was shown beside it.
      const copy = g?.id && [...gone].some((n) => n !== last(name) && p.before[n]?.id === g.id && p.after[n]?.id === g.id);
      put.set(target, put.get(target) ?? (copy ? { ...g, id: undefined } : g)); // a record and a delete that come to one name: the record takes it
    }
    // A sort passes over a glyph that is gone: the one that has its name now keeps its own place.
    const order = st.args.order?.filter((/** @type {string} */ n) => !lost.has(n));
    return { ...st, args: { ...st.args, glyphs: Object.fromEntries(put), ...(order ? { order } : {}) } };
  }
}

/** Why an edit that waited no longer lands: the name means another glyph now. @param {string} name */
const taken = (name) => new Error(`${name} is another glyph now`);

/** What stale calls a glyph that is gone, where another the proposal shows has its name now. @param {string} name */
const deleted = (name) => `${name} (deleted)`;

/** How often an accept runs an edit to leave out what fails: once to find it, once without it, and once more for what used that. Each run is the whole edit on the main thread (P-005). */
const MOST_RUNS = 3;

/**
 * An edit with no step on the font, run without the glyphs that are gone and those with a step that fails. The steps run together, since
 * one can use what another did to its own glyph. ran is null where something still fails in the last run.
 * @param {any} p @param {any} font @param {Map<string, { now: string, id: string }>} renamedSince @param {ReadonlySet<string>} gone @param {(name: string) => boolean} wanted @param {object} fl the floor of its counters (seqFloor.js)
 * @returns {{ cannot: Set<string>, ran: (ReturnType<typeof followSteps> & { r: ReturnType<typeof runStepsOnFont> }) | null }} cannot: by the names the proposal knows them by
 */
function runWithout(p, font, renamedSince, gone, wanted, fl) {
  const on = (/** @type {any} */ st) => st.glyph ?? p.defaultGlyph, cannot = new Set(p.steps.map(on).filter((/** @type {string} */ n) => gone.has(n)));
  for (let run = 0; run < MOST_RUNS; run++) {
    const failed = new Set(), steps = p.steps.filter((/** @type {any} */ st) => !cannot.has(on(st)));
    const known = new Map(steps.map((/** @type {any} */ st) => [renamedSince.get(on(st))?.now ?? on(st), on(st)]));
    /** @type {any} */
    let followed, r;
    try {
      followed = followSteps({ ...p, steps }, font, renamedSince, gone, wanted, failed);
      r = runStepsOnFont(registry, font, p.master, followed.steps, { allMasters: p.allMasters, viewDefault: p.viewDefault, onFail: (st) => { failed.add(known.get(st.glyph)); }, ...fl });
    } catch { break; } // what follows the steps failed: the accept runs it again, and says so
    if (!failed.size) return { cannot, ran: { ...followed, r } };
    for (const name of failed) cannot.add(name);
  }
  return { cannot: new Set(), ran: null };
}

/**
 * A name among those to land where the edit, run again, would do to the glyph there what the proposal never showed: take
 * it from the font or move it, or draw one of its own over a glyph it left alone. The designer has given that glyph the
 * name since (#731). The same where the proposal showed that glyph going and the accept leaves it out.
 * @param {{ before: Record<string, any>, after: Record<string, any> }} p @param {any} now the font @param {any} next the font after the edit @param {string[]} names as the font has them
 * @param {(name: string) => boolean} wanted whether the accept takes the glyph the proposal knows by that name
 */
function unshownLoss(p, now, next, names, wanted) {
  const at = (/** @type {Record<string, any>} */ glyphs) => new Map(Object.entries(glyphs).filter(([, g]) => g?.id).map(([n, g]) => [g.id, n]));
  const was = at(p.before), shown = at(p.after);
  return names.find((n) => {
    const id = glyphIdOf(now, n);
    if (!id) return false;
    if (was.has(id) && !shown.has(id)) return !wanted(/** @type {string} */ (was.get(id))) && !glyphNameOf(next, id); // one it showed going
    // It kept its place: drawn over where it changed and the glyph the proposal showed there lands and is nowhere else, as one renamed since
    // would be. One that is left out draws on nothing here (followSteps).
    if (glyphIdOf(next, n) === id) return wanted(n) && p.after[n] && !glyphNameOf(now, p.after[n].id) && next.glyphs[n] !== now.glyphs[n];
    return !was.has(id) || glyphIdOf(next, /** @type {string} */ (shown.get(id))) !== id;
  });
}

/**
 * The placements an accept of a part would land on another glyph: their base is left out, and its name is another
 * glyph's in the font than in the whole edit. One the glyph has already keeps its base. As newlyBrokenComponents lists them.
 * @param {any} font @param {Record<string, any>} whole @param {Record<string, any>} changes
 */
function otherBases(font, whole, changes) {
  const other = (/** @type {string} */ n) => !Object.hasOwn(changes, n) && Object.hasOwn(whole, n) && whole[n] && glyphNamed(font, n) && whole[n].id !== glyphIdOf(font, n);
  const placed = (/** @type {any} */ g) => new Set(everyLayer(glyphNamed(font, glyphNameOf(font, g.id)) ?? { layers: {} }).flatMap(([target, l]) => (l.components ?? []).map((c) => `${target}|${c.id}|${c.base}`)));
  return Object.entries(changes).flatMap(([host, g]) => (g ? everyLayer(g) : []).flatMap(([target, l]) => (l.components ?? [])
    .filter((c) => other(c.base) && !placed(g).has(`${target}|${c.id}|${c.base}`)).map((c) => ({ host, target, placement: c.id, base: c.base, reason: 'missing' }))));
}

/** The glyphs a glyph names by id outside its components: [where, id or name]. @param {any} g @returns {[string, string][]} */
function glyphLinks(g) {
  const layers = everyLayer(g).map(([, l]) => l);
  return /** @type {[string, string][]} */ ([
    ...Object.values(g.alternates ?? {}).map((a) => ['the alternates rule', a?.glyph]),
    ...[g, ...layers].flatMap((x) => Object.values(x.metricsKeys ?? {})).map((rule) => ['a spacing link', rule?.glyph]),
    ...layers.flatMap((l) => (l.treatments ?? []).map((/** @type {any} */ t) => ['a corner or head component', t.params?.source])),
  ].filter(([, to]) => to));
}

/**
 * The links that point at no glyph, by the glyph that holds each and what it names.
 * @param {Record<string, any>} glyphs @param {Record<string, any>} [changes] laid over them
 * @returns {Map<string, { host: string, where: string, to: string }>}
 */
function deadLinks(glyphs, changes = {}) {
  const all = Object.entries({ ...glyphs, ...changes }).filter(([, g]) => g);
  const there = new Set(all.flatMap(([n, g]) => [n, g.id]));
  return new Map(all.flatMap(([host, g]) => glyphLinks(g).filter(([, to]) => !there.has(to)).map(([where, to]) => [`${g.id ?? host}|${where}|${to}`, { host, where, to }])));
}

/** Per glyph, the id epoch of every layer, intermediate and smart ones too (renamePoints and setLayerFrom set it), for glyphs that exist. */
export function idEpochsOf(font, names) {
  return Object.fromEntries(names.filter((n) => glyphNamed(font, n)).map((n) => [n, Object.fromEntries(everyLayer(font.glyphs[n]).map(([target, l]) => [target, l.idEpoch ?? 0]))]));
}

/** Whether the paths a proposal's union names differ, in any master, between its preview and the glyph now. name: the glyph's name when proposed. */
function namedPathsChanged(p, name, now) {
  const was = p.before[name];
  if (!was || !now) return false;
  const ids = new Set(p.steps.filter((st) => st.op === 'removeOverlap' && (st.glyph ?? p.defaultGlyph) === name && st.args?.paths).flatMap((st) => st.args.paths));
  if (!ids.size) return false;
  const pick = (layer) => JSON.stringify((layer?.paths ?? []).filter((q) => ids.has(q.id)));
  return Object.keys({ ...was.layers, ...now.layers }).some((mid) => pick(was.layers[mid]) !== pick(now.layers[mid]));
}

/**
 * Whether a caller may land changes itself: accept a proposal or undo and redo. A caller whose row of
 * the caller policy proposes even a small edit (an MCP client, a web page) only proposes; the designer
 * accepts, undoes and redoes (docs/design/agent-tool-api.md, "Doors"). Read from the table, so no list
 * of callers can fall out of step with it.
 * @param {import('../core/policy.js').CallerKind} caller
 */
export function landsChanges(caller) {
  return POLICY[caller]?.edit === 'direct';
}

/**
 * Whether a caller is refused every change to the font: its row refuses even a small edit (a CI run).
 * Such a caller has no proposals either, so it may not accept or reject one, undo, redo, save, or open,
 * start, copy, delete, checkpoint or restore a project, whoever's spelling the line uses. Read from the
 * table, as landsChanges is.
 * @param {import('../core/policy.js').CallerKind} caller
 */
export function changesNothing(caller) {
  return POLICY[caller]?.edit === 'refuse';
}

/**
 * Whether the designer's own steps are refused to a caller (docs/design/agent-tool-api.md, "What only the person
 * does"): its row does not make every act direct. Read from the table, so a caller added later is refused them until
 * its row says otherwise. One that changes nothing (a CI run) has refusals of its own (changesNothing).
 * @param {import('../core/policy.js').CallerKind} caller
 */
export function asksDesigner(caller) {
  if (!Object.hasOwn(POLICY, caller)) return true; // no such caller, whatever an object answers to that name
  return !changesNothing(caller) && !Object.values(POLICY[caller]).every((verdict) => verdict === 'direct');
}

/** Refuse one of the designer's own steps to a caller that asks the designer. @param {import('../core/policy.js').CallerKind} caller @param {string} tool @param {string} what the step @param {string} instead what the caller does */
export function refuseDesignersStep(caller, tool, what, instead) {
  if (asksDesigner(caller)) throw new Error(`${tool}: ${callerLabel(caller)} may not ${what}: that is the designer's step. ${instead}`);
}

/** The refusal a caller that changes nothing gets for a step that would: what it tried, and what to do. @param {string} tool @param {import('../core/policy.js').CallerKind} caller @param {string} what */
export function readOnlyRefusal(tool, caller, what) {
  return new Error(`${tool}: ${callerLabel(caller)} may not ${what}: it reads, checks and exports, and never changes the font or its folder. Make the change in Stemma, or with the stemma binary without --ci, and commit the result.`);
}

/**
 * The step of a change's glyph order, matched by glyph and not by name, or nothing where no name moves. order lists the
 * glyphs as the whole change leaves them. One whose rename is left out takes that glyph's place under the name it keeps,
 * and one whose delete is left out stays behind the glyph it follows now.
 * @param {Record<string, any>} glyphs the font's now
 * @param {string[] | null} order @param {Record<string, any>} whole the whole change's glyphs, by name @param {Record<string, any>} changes the accepted ones
 */
function orderStep(glyphs, order, whole, changes) {
  if (!order) return {};
  const now = Object.keys(glyphs);
  const at = (/** @type {Record<string, any>} */ part, /** @type {string} */ n) => (Object.hasOwn(part, n) ? part[n] : glyphs[n]);
  const which = (/** @type {any} */ g, /** @type {string} */ n) => g.id ?? `+${n}`;
  const stay = new Map([...new Set([...now, ...Object.keys(changes)])].filter((n) => at(changes, n)).map((n) => [n, which(at(changes, n), n)]));
  const named = new Map([...stay].map(([n, id]) => [id, n]));
  const placed = new Set();
  for (const n of order) {
    const g = at(whole, n), id = g && which(g, n);
    const name = stay.get(n) === id ? n : named.get(id);
    if (name) placed.add(name);
  }
  // Every glyph is placed unless a delete was left out: those stay behind the placed glyph they follow now ('' for none).
  /** @type {Map<string, string[]>} */
  const behind = new Map([['', []]]);
  let last = '';
  if (placed.size < stay.size) for (const n of now) {
    const name = named.get(which(glyphs[n], n));
    if (name && placed.has(name)) { last = name; if (!behind.has(name)) behind.set(name, []); }
    else if (name) /** @type {string[]} */ (behind.get(last)).push(name);
  }
  const after = [.../** @type {string[]} */ (behind.get('')), ...[...placed].flatMap((n) => [n, ...(behind.get(n) ?? [])])];
  return after.join('\n') === now.join('\n') ? {} : { order: { before: now, after } };
}

/**
 * Renames an accept would split: [from, to] where one name is accepted and the other left out. Both sides of a swap
 * are two renames, so they are accepted together too.
 * @param {Record<string, any>} glyphs the font's now @param {Record<string, any>} whole @param {string[]} names the accepted ones
 * @returns {{ split: [string, string][], out: string[] }} out: the names left out that the whole change would give to another glyph, or to none
 */
function leftOut(glyphs, whole, names) {
  const taken = new Set(names), to = new Map(Object.entries(whole).filter(([, g]) => g?.id).map(([n, g]) => [g.id, n]));
  /** @type {[string, string][]} */
  const split = [];
  const out = [];
  for (const [n, g] of Object.entries(whole)) {
    const was = Object.hasOwn(glyphs, n) ? glyphs[n] : null;
    const now = was?.id ? to.get(was.id) : undefined;
    if (was && g && now === n) continue;
    if (now && taken.has(n) !== taken.has(now)) split.push([n, now]);
    if (!taken.has(n)) out.push(n);
  }
  return { split, out };
}

/** How many names a refusal lists before it counts the rest, as a stop does (unseen.js: ten lines, then a hundred names). */
const NAMES = 110;

/** How many picks a refusal tries one by one: a few, and none in a large edit, since each runs the whole edit again. @param {number} shown the glyphs the proposal shows */
const triesFor = (shown) => Math.min(4, Math.floor(1000 / shown));

/** A list of names, capped in number and in length. @param {string[]} list */
const someNames = (list) => nameList(list, NAMES);

/** The kerning groups one glyph is in by name, each with its master. @param {any[]} masters @param {string} name @returns {string[]} */
const groupsOf = (masters, name) => masters.flatMap((m) => Object.keys(m.groups ?? {}).filter((k) => m.groups[k].includes(name)).map((k) => `${m.id} ${k}`));

/** What the masters' kerning and groups say of one glyph by name: its pairs with their values, and the groups it is in. @param {any[]} masters @param {string} name @param {(glyph: string) => string | undefined} [as] the name to give each glyph of a pair, or none to pass the pair over @returns {string} */
const kerningOf = (masters, name, as = (n) => n) => JSON.stringify(masters.map((m) => [
  Object.entries(m.kerning ?? {}).flatMap(([a, row]) => Object.entries(row).filter(([b]) => (a === name || b === name) && as(a) && as(b)).map(([b, v]) => `${as(a)} ${as(b)} ${v}`)).sort(),
  Object.keys(m.groups ?? {}).filter((k) => m.groups[k].includes(name)).sort(),
]));

/** Every glyph name the masters' kerning and groups hold. @param {any[]} masters @returns {Set<string>} */
function kernedNames(masters) {
  const names = new Set();
  for (const { kerning, groups } of masters) {
    for (const [first, row] of Object.entries(kerning ?? {})) { names.add(first); for (const second of Object.keys(row)) names.add(second); }
    for (const members of Object.values(groups ?? {})) for (const n of members) names.add(n);
  }
  return names;
}

/** shared: the session's state and helpers, built by createSession in session.js. */
export function commitTools(shared) {
  const { s, emit, finish, diffGlyphs, applyGlyphChanges, newlyBrokenComponents, componentRefusal, metaDiff, metaStale, staleReads, ownValuesChanged, keepMasterInView, ensureView, pruneSelection, viewIdEpoch, summarizeWarnings } = shared;

  /**
   * The links a part would cut: dead in the font it leaves, and neither dead now nor in the whole edit, which one to a glyph
   * gone since is too. With nothing left out there is none, and nothing to look through the font for.
   * @param {any} p @param {string[]} out the names left out @param {Record<string, any>} whole @param {Record<string, any>} changes @param {(name: string) => boolean} missing
   */
  function cutLinks(p, out, whole, changes, missing) {
    if (!out.length) return [];
    const now = deadLinks(s.font.glyphs), all = deadLinks(s.font.glyphs, { ...whole, ...Object.fromEntries(Object.keys(whole).filter(missing).map((n) => [n, null])) });
    const shown = new Set(out.flatMap((n) => (p.after[n] && !missing(n) ? [n, p.after[n].id] : [])));
    return [...deadLinks(s.font.glyphs, changes)].filter(([key, { to }]) => !now.has(key) && (!all.has(key) || shown.has(to))).map(([, link]) => link);
  }

  /**
   * The glyphs of a proposal that can still be picked, by its names, as tried: one that lands, by itself or with those it
   * is refused for the want of, which are listed after it. Those left out are tried together first, which most often settles it. Each try runs the whole
   * edit again on the main thread (P-005), so only a few are tried one by one (triesFor), those left out and still in the font first.
   * @param {any} p @param {string[]} out the names left out @param {(name: string) => string[]} landsOn the font's names for one
   * @param {(name: string) => boolean} gone
   * @param {{ byPerson: boolean, caller: import('../core/policy.js').CallerKind, replay: boolean }} as @returns {{ can: string[][], untried: number, refused: boolean, undoes: any }} refused: whether a try was refused, and not stale; undoes: the refusal of a pick that would undo what the designer did since
   */
  function landable(p, out, landsOn, gone, as) {
    /** @type {any} */
    let undoes = null;
    let refused = false, more = triesFor(Object.keys(p.after).length); // more: tries of a pick with those it was refused for the want of
    /** @type {(glyphs: string[]) => string[]} */
    const tried = (glyphs) => {
      try {
        const { undoLabel, stale } = shared.tools.commit(p.id, { ...as, glyphs, trial: true });
        return undoLabel ? glyphs.filter((n) => ![deleted(n), ...landsOn(n)].some((said) => stale.includes(said))) : [];
      } catch (/** @type {any} */ err) {
        if (err.code === 'stale-glyphs' || err.forIds) undoes = err;
        if (/^stale/.test(err.code)) return [];
        refused = true;
        if (err.dead) return [];
        const asked = (err.required ?? []).filter((/** @type {string} */ n) => !glyphs.includes(n));
        if (!asked.length || more <= 0) return glyphs;
        more -= 1;
        return tried([...glyphs, ...asked]);
      }
    };
    const together = out.length ? tried(out) : [];
    if (together.length) return { can: together.some((n) => !out.includes(n)) ? [together] : together.map((n) => [n]), untried: 0, refused, undoes: null };
    const last = (/** @type {string} */ n) => (gone(n) ? 2 : 0) + (out.includes(n) ? 0 : 1);
    const each = Object.keys(p.after), few = new Set([...each].sort((a, b) => last(a) - last(b)).slice(0, triesFor(each.length)));
    /** @type {string[][]} */
    const can = [];
    for (const n of each) {
      const found = few.has(n) ? tried([n]) : [];
      if (found.length && !can.some((c) => c.length === found.length && c.every((o) => found.includes(o)))) can.push(found);
    }
    return { can, untried: each.length - few.size, refused, undoes };
  }

  return {
    /**
     * Accept a proposal (whole or by glyph), or reject it. Changes the font.
     * byPerson: the person's own accept (a button or the CLI's accept), which anatomy tags need. It counts only for a
     * caller that has the designer's steps (asksDesigner), so the word "accept" gives no other caller anything.
     * caller: who asks, as edit takes it (a tool that waited passes the caller it took first); else the
     * running caller; turn goes with it. A caller that may not land changes (landsChanges) may not accept, and may reject
     * only the proposals it made.
     * trial: for commit itself, which asks what another pick would do: everything but the change.
     * @param {string} id
     * @param {{ reject?: boolean, glyphs?: string[], exceptGlyphs?: string[], byPerson?: boolean, caller?: import('../core/policy.js').CallerKind, turn?: number | null, replay?: boolean, trial?: boolean }} [opts] replay: a replayed line, as edit takes it
     */
    commit(id, { reject = false, glyphs, exceptGlyphs, byPerson = false, caller, turn: givenTurn = null, replay: givenReplay = false, trial = false } = {}) {
      const { caller: who, turn, replay } = caller ? { caller, turn: givenTurn, replay: givenReplay } : shared.whoNow();
      // A caller that changes nothing is refused whatever the spelling: the person's "accept" typed in a CI run is still CI's.
      if (changesNothing(who)) throw readOnlyRefusal('commit', who, `${reject ? 'reject' : 'accept'} a proposal`);
      if (asksDesigner(who)) byPerson = false;
      const guest = !byPerson && !landsChanges(who);
      if (guest && !reject) {
        throw new Error(`commit: ${callerLabel(who)} proposes; the designer accepts. Leave ${id ?? 'the proposal'} open (save the project to keep it) and ask them to accept it in Stemma.`);
      }
      if (guest) {
        // Only its own: with no id, the newest proposal this caller made, never the designer's or another's.
        const own = (/** @type {string} */ k) => (s.proposals.get(k)?.by ?? s.exports.get(k)?.caller) === who;
        const target = id ?? [...s.proposals.keys(), ...s.exports.keys()].filter(own).pop();
        if (!target || !own(target)) throw new Error(`commit: ${target ?? id ?? 'nothing'} is not a proposal ${who === 'web' ? 'this web page' : 'this MCP client'} made; it may reject only its own. Open ones it made: ${[...s.proposals.keys(), ...s.exports.keys()].filter(own).join(', ') || 'none'}.`);
        id = target;
      }
      if (id && s.exports.has(id)) {
        const what = s.exports.get(id).kind === 'skill' ? 'a skill file' : 'an export';
        if (!reject) throw new Error(`${id} is ${what}. The person accepts it with the button or the command "accept ${id}"; commit cannot write files.`);
        s.exports.delete(id);
        s.log.push({ tool: 'commit', proposal: id, rejected: true });
        emit('commit');
        return { rejected: id };
      }
      const p = s.proposals.get(id ?? [...s.proposals.keys()].pop());
      if (!p) {
        const open = [...s.proposals.keys()];
        throw new Error(`No open proposal ${id ?? ''}`.trim() + (open.length ? `. Open proposals: ${open.join(', ')}.` : '. Nothing is open: make one with edit or apply and propose: true.'));
      }
      const masterSetChanged = !!p.masters && p.masters.before.map((m) => m.id).join('\n') !== p.masters.after.map((m) => m.id).join('\n');
      const group = (p.groups ?? []).find((x) => x.whole);
      if ((group || masterSetChanged) && !reject && (glyphs || exceptGlyphs)) {
        const why = group?.reason ?? 'a part of it would leave glyphs without a layer in a master';
        throw Object.assign(new Error(`${p.id} changes ${group ? group.fields.map((k) => fieldLabel(s.font, k)).join(', ') : 'the masters'} together with its glyphs; accept or reject it whole, since ${why}`), { code: 'atomic-group', proposal: p.id });
      }
      if (p.personOnly && !reject && !byPerson) {
        throw new Error(`${p.id} tags stroke endings, which the designer confirms. They accept it with the Confirm button or the command "accept ${p.id}"; commit cannot. Ask them to check the tags.`);
      }
      const staleFields = (/** @type {string[]} */ keys, /** @type {import('./fieldsBack.js').FieldBack[]} */ parts = []) => {
        const now = [...keys.map((key) => ({ label: fieldLabel(s.font, key), now: readField(s.font, key) })), ...parts].map((f) => {
          const value = JSON.stringify(f.now) ?? 'absent';
          return parts.length && value.length > 60 ? f.label : `${f.label} (now ${value})`; // a map is a page of text
        });
        return Object.assign(new Error(`${p.id} is stale: ${now.join(', ')} changed since it was proposed. Reject it and make the edit again on the font as it is now. ${p.id} is still open.`), { code: 'stale-metadata', proposal: p.id, fields: [...new Set([...keys, ...parts.map((f) => f.key)])] });
      };
      // A project leaf the proposal writes changed since it was made: a re-run would overwrite that change silently.
      const staleLeaves = reject ? [] : staleReads(p);
      if (staleLeaves.length) {
        throw staleFields(staleLeaves.map((f) => f.key));
      }
      if (reject) { s.proposals.delete(p.id); s.log.push({ tool: 'commit', proposal: p.id, rejected: true }); emit('commit'); return { rejected: p.id }; }
      // A glyph renamed while the proposal was open is found by its id and the edit follows it to its new name.
      /** @type {Map<string, { now: string, id: string }>} */
      const renamedSince = new Map(), gone = new Set(); // gone: the names of those that are not in the font any more
      const named = [...Object.entries(p.before).map(([name, g]) => [name, g?.id]), ...Object.entries(p.argGlyphIds ?? {})];
      for (const [name, gid] of named) {
        const now = gid ? nameNow(s.font, gid, name) : null;
        if (now && now !== name) renamedSince.set(name, { now, id: gid });
        if (gid && !now) gone.add(name);
      }
      const follow = (name) => renamedSince.get(name)?.now ?? name;
      // A name picked is the one the proposal shows, whoever has it now; one the proposal does not show is the name a glyph of it has now.
      const picks = (list, name) => list.includes(name) || (!Object.hasOwn(p.after, follow(name)) && list.includes(follow(name)));
      const wanted = (name) => (!glyphs || picks(glyphs, name)) && !(exceptGlyphs && picks(exceptGlyphs, name));
      // A name the proposal takes from one glyph and gives to another stands for both: the glyph that had it, and the one that gets it.
      const given = (/** @type {string} */ name) => p.before[name] && p.after[name] && p.before[name].id !== p.after[name].id;
      // The names in the font a proposal's name lands on; what the edit is asked about below (names, after) goes by those.
      const landsOn = (/** @type {string} */ name) => (given(name) ? [follow(name), name] : [follow(name)]);
      let names = [...new Set(Object.keys(p.after).filter(wanted).flatMap(landsOn))];
      const refuse = (/** @type {string} */ why, more = {}) => Object.assign(new Error(`${p.id} ${why} Nothing changed; ${p.id} is still open.`), { code: 'atomic-group', proposal: p.id, ...more });
      // For a refusal, which knows the font's names. The proposal's names for a glyph; both names in words; and the one to pick as well, if picking it would help.
      const shownAs = (/** @type {string} */ name) => Object.keys(p.after).filter((n) => landsOn(n).includes(name));
      const both = (/** @type {string} */ n, now = n) => {
        if (now === n && exceptGlyphs?.includes(follow(n))) now = follow(n); // left out by the name its glyph has now
        return now === n ? n : `${n} (now ${now})`;
      };
      const say = (/** @type {string} */ name) => both(shownAs(name)[0] ?? name, name);
      // An accept that takes none of the glyphs shown would land the kerning alone, or close the proposal with nothing landed (Kim, 22 December 2026).
      const shown = Object.keys(p.after), out = shown.filter((n) => !wanted(n));
      if (shown.length && out.length === shown.length) {
        const there = shown.filter((n) => !gone.has(n)), free = there.filter((n) => p.before[n] || !glyphNamed(s.font, n)), left = free.length ? free : there, kerns = p.masters && kerningDiffers(p.masters.before, p.masters.after);
        throw refuse(`${kerns ? 'also changes kerning, and' : 'was not accepted, because'} this selection leaves out every glyph it shows: ${left.length ? `pick at least one (${someNames(left.map((n) => both(n, follow(n))))}), accept the whole proposal, or reject it` : 'they are gone from the font, so accept the whole proposal or reject it'}.`);
      }
      // A mistyped name beside a right one would lose the edit it was meant for, or land one meant to be left out (#731).
      const known = (/** @type {string} */ name) => !!glyphNamed(s.font, name) || shown.includes(name) || renamedSince.has(name);
      const unknown = shown.length ? [...glyphs ?? [], ...exceptGlyphs ?? []].filter((name) => !known(name)) : [];
      const [none, went] = [false, true].map((was) => unknown.filter((name) => gone.has(name) === was)); // went: one its steps name, which it does not show
      const why = [...(none.length ? [`there is no glyph ${someNames(none.map((name) => name.trim() || JSON.stringify(name)))}`] : []), ...(went.length ? [`${someNames(went)} ${went.length > 1 ? 'are' : 'is'} not in the font any more`] : [])].join(' and ');
      if (unknown.length) throw refuse(`was not accepted, because ${why}. It shows ${someNames(shown.map((n) => both(n, follow(n))))}.`, { code: 'no-glyph' });
      // A glyph gone since, with its name free, is back only where the edit, run again, makes it.
      const missing = (/** @type {string} */ name) => gone.has(name) && !glyphNamed(s.font, name) && !(rerun && after[name]);
      const toPick = (/** @type {string} */ name) => (missing(name) ? undefined : shownAs(name).find((n) => !wanted(n)));
      // Kim, 24 December 2026 (#987): what the designer did since to a glyph it shows is not taken back; the proposal stays open.
      const refuseBack = (/** @type {import('./takenBack.js').TakenBack[]} */ back, /** @type {string[]} */ more = []) => {
        const theirs = new Set(back.flatMap((b) => b.shown)), rest = more.length || !triesFor(shown.length) ? [] : shown.filter((n) => wanted(n) && !theirs.has(n));
        let lands = false;
        try { lands = !trial && rest.length > 0 && !!shared.tools.commit(p.id, { byPerson, caller: who, replay, glyphs: rest, trial: true }).undoLabel; } catch { /* the rest cannot land by itself, so it is not offered */ }
        // One it does not show is left out by the name it has now.
        const unshown = back.filter((b) => !b.shown.some((n) => shown.includes(n))).map((b) => b.name);
        if (unshown.some((n) => shown.includes(n))) lands = false; // that name picks the one it shows
        const without = someNames([...shown.filter((n) => !rest.includes(n) && wanted(n)).map((n) => both(n, follow(n))), ...unshown]);
        return refuse(`is stale: ${takenBackText(back, more, someNames)} since it was proposed, and accepting it would undo that. ${lands ? `Accept it without ${without}, undo` : 'Undo'} the later change first${s.redoStack.length ? ' (redo it, where it was an undo itself)' : ''}, or reject the proposal and make the edit again on the font as it is now.`, { code: 'stale-glyphs', glyphs: [...new Set(back.map((b) => b.name))], rest });
      };
      // Whether an accept with name picked too goes on once the glyph that has its name now has another: it lands, asks for one pick more, or says which part lands without what changed since. Tried on such a font, in a session of its own, as a pick is.
      // 'again': the name cannot be picked there, since the edit deletes it again, and the same accept goes on without it.
      const renameHelps = (/** @type {string} */ name, /** @type {string} */ at) => {
        if (trial || !triesFor(shown.length)) return 'too';
        let to = `${at}.old`;
        while (glyphNamed(s.font, to) || p.before[to] || p.after[to]) to += '.old';
        const except = exceptGlyphs?.filter((n) => n !== name && n !== follow(name)), part = /** @type {{ glyphs?: string[], exceptGlyphs?: string[] }} */ (glyphs ? { glyphs: [...glyphs, name] } : except?.length ? { exceptGlyphs: except } : {});
        const { font } = runStepsOnFont(registry, s.font, p.master, [{ op: 'renameGlyph', args: { glyph: at, to } }], {});
        const other = shared.scratch({ font });
        other.state.proposals.set(p.id, p);
        // A pick with a glyph that is gone, by the name it had or gets, lands nothing, and then says which others do. The whole edit would close instead.
        const isGone = (/** @type {string} */ n) => { const id = p.after[n]?.id; return [n, id && shown.find((o) => p.before[o]?.id === id)].some((o) => o && gone.has(o) && !glyphNamed(s.font, o)); };
        const picked = part.glyphs || part.exceptGlyphs ? shown.filter((n) => n !== name && wanted(n)) : [], still = picked.some(isGone) ? picked.filter((n) => !isGone(n)) : [];
        const lands = (/** @type {{ glyphs?: string[], exceptGlyphs?: string[] }} */ pick) => (other.tools.commit(p.id, { byPerson, caller: who, replay, ...pick, trial: true }).undoLabel ? 'too' : null);
        const goes = (/** @type {{ glyphs?: string[], exceptGlyphs?: string[] }} */ pick) => {
          try { return lands(pick) ?? (still.length ? lands({ glyphs: pick === part ? [...still, name] : still }) : null); } catch (/** @type {any} */ err) {
            if (err.rest?.length) try { return lands({ glyphs: err.rest }); } catch { return null; }
            if (err.code === 'no-glyph' && pick === part && glyphs) return goes({ glyphs }) && 'again';
            return !err.dead && ['atomic-group', 'component-broken'].includes(err.code) ? 'too' : null;
          }
        };
        return goes(part);
      };
      const asLands = (/** @type {any} */ was, /** @type {any} */ next) => (p.exact ? next : finish(was, next));
      const stale = [];
      // Only a font op makes, renames, deletes or orders glyphs. Any other edit leaves the order as it is now, whatever it was when it was proposed.
      let after = p.after, order = p.hasFontOps ? p.order : null, mastersAfter = p.masters?.after ?? null, meta = p.meta;
      /** @type {any} */
      let staleDesignspace;
      /** @type {string[]} */
      let changedSince = [];
      /** What the steps warn of when they run again; null while they have not. @type {any[] | null} */
      let said = null;
      const renamed = renamedSince.size > 0;
      const fl = seqFloorOf(s, shared.script, replay, { own: p });
      const moved = renamed ? names : names.filter((name) => s.font.glyphs[name] !== p.before[name] || belowFloor(p, name, fl));
      // Point ids were renamed in a glyph since the proposal was made (or the renaming was undone):
      // its steps would land on other points, so it is not rebased.
      const renumbered = Object.keys(p.after).filter(wanted).filter((name) => {
        const was = Object.hasOwn(p.idEpochs ?? {}, name) ? p.idEpochs[name] : undefined, now = idEpochsOf(s.font, [follow(name)])[follow(name)];
        return was && now && Object.entries(was).some(([mid, e]) => mid in now && now[mid] !== e);
      }).map(follow);
      // A restore puts layers where they were by an id that may be another layer's since (#1032): it is not run over others than it was planned over.
      const otherLayers = restoreOverChanged(s.font, p.steps);
      if (otherLayers) throw refuse(`is stale: ${otherLayers}. Reject it and restore the checkpoint again.`, { code: 'stale-layers' });
      if (renumbered.length) {
        throw Object.assign(new Error(`${p.id} is stale: point ids in ${renumbered.join(', ')} were renamed since it was proposed, so its ids now name other points. Reject it and make the edit again. ${p.id} is still open.`), { code: 'stale-ids', proposal: p.id, glyphs: renumbered });
      }
      // A union shows its inputs before it is accepted: if the person changed those paths since, that preview
      // is no longer what would land, whichever way the edit would be run again (#76).
      const changedInputs = Object.keys(p.after).filter(wanted).filter((name) => namedPathsChanged(p, name, s.font.glyphs[follow(name)])).map(follow);
      if (changedInputs.length) {
        throw Object.assign(new Error(`${p.id} is stale: the paths it joins in ${changedInputs.join(', ')} changed since it was previewed. Reject it and make the union again on the paths as they are now. ${p.id} is still open.`), { code: 'stale-inputs', proposal: p.id, glyphs: changedInputs });
      }
      // Kerning or masters changed since the proposal was made: run the edit again on the masters as they are now.
      const mastersMoved = !!p.masters && s.font.masters !== p.masters.before;
      // A font op reads the whole font (a code point another glyph took meanwhile), so any change since counts.
      const fontMoved = p.hasFontOps && s.font.rev !== p.fontRev;
      const rerun = (moved.length && (p.hasFontOps || renamed)) || fontMoved || mastersMoved || metaStale(p.meta);
      const stepsOn = (/** @type {string} */ name) => p.steps.filter((/** @type {any} */ st) => (st.glyph ?? p.defaultGlyph) === name);
      // Its steps mean the points of its preview only from the counters the preview started from (#1034, seqFloor.js). In a replay only an act with a "# seq" line is checked.
      const checked = !replay || !!shared.script.seqLine();
      const forIds = (/** @type {string} */ name, /** @type {any} */ ran) => {
        const now = glyphNamed(s.font, follow(name));
        const why = checked && wanted(name) && p.before[name] && now && (rerun || moved.includes(name)) ? refusedForIds(p, name, now, fl, shared.script, s, ran) : null;
        if (why) throw Object.assign(new Error(`${p.id} is stale: ${why} ${p.id} is still open.`), { code: 'stale-ids', proposal: p.id, glyphs: [follow(name)], forIds: true });
      };
      for (const name of Object.keys(p.before)) forIds(name, undefined);
      // Without a step on the font, a glyph that is gone, or that has a step that does not run any more, is left out with all its steps, and the rest lands (#1045).
      const { cannot, ran } = rerun && !p.hasFontOps ? runWithout(p, s.font, renamedSince, gone, wanted, fl) : { cannot: new Set(), ran: null };
      const landing = (/** @type {string} */ name) => wanted(name) && !cannot.has(name);
      if (cannot.size) {
        names = [...new Set(Object.keys(p.after).filter(landing).flatMap(landsOn))];
        // The name of one that is gone can be that of another it shows by now.
        const another = (/** @type {string} */ n) => gone.has(n) && Object.keys(p.after).some((o) => !gone.has(o) && follow(o) === n);
        stale.push(...Object.keys(p.after).filter((n) => wanted(n) && cannot.has(n)).map((n) => (another(n) ? deleted(n) : follow(n))));
      }
      if (rerun) {
        // The font changed while the proposal was open: run the whole edit again on it,
        // with the glyphs it names followed to their current names.
        try {
          const { steps, relied, left } = ran ?? followSteps(p, s.font, renamedSince, gone, wanted);
          const r = ran?.r ?? runStepsOnFont(registry, s.font, p.master, steps, { allMasters: p.allMasters, viewDefault: p.viewDefault, ...fl });
          for (const name of Object.keys(p.before)) if (!cannot.has(name)) { const got = p.before[name]?.id && Object.values(r.font.glyphs).find((/** @type {any} */ g) => g.id === p.before[name].id); if (got) forIds(name, got); }
          said = [...r.warnings, ...hatchWarnings(r, steps, r.font.glyphs, p.defaultGlyph)];
          // A pair takes the names the edit gives its glyphs, stays under a name drawn over, and goes with either of its glyphs.
          const moves = namingOf(r), whole = steps.some((st) => st.op === 'restoreProject');
          const landsAs = (/** @type {string} */ n) => { const to = moves.reduce((k, { renamed }) => renamed[k] ?? k, n); return glyphNamed(s.font, n) && !glyphNamed(r.font, to) ? undefined : to; };
          // The kerning and project fields as they were and as they are, under the names the edit leaves: a restore names each glyph itself.
          /** @type {Map<string, string>} */
          const cameFrom = new Map(); // by the name a kerned glyph gets: the name it has
          const back = takenBack(p, s.font, r.font.glyphs, asLands, wanted);
          const keep = () => keepLater(p, s.font, r.font, (when, project) => mapProjectNames({ args: project }, (name) => {
            if (when === 'moved') {
              const has = glyphIdOf(s.font, name), to = (has && nameNow(r.font, has, name)) ?? nameLeft(steps, r.results, name, has);
              if (to === null) return null;
              // Put back over a glyph that has its old name now, it would take that one's kerning into its own: one of two pairs would go.
              if ((cameFrom.get(to) ?? name) !== name) throw Object.assign(taken(to), { needs: { name: to, at: to } });
              cameFrom.set(to, name);
              return to;
            }
            const id = when === 'now' ? glyphIdOf(s.font, name) : p.before[name]?.id ?? p.argGlyphIds?.[name], now = id ? nameNow(s.font, id, name) : name;
            if (!now || (gone.has(name) && !glyphNamed(s.font, name)) || (when === 'was' && nobodys(p, renamedSince, name))) return null;
            return (id && whole ? nameNow(r.font, id, now) : landsAs(now)) ?? null;
          }).args);
          if (back.length) {
            /** @type {string[]} */
            let clashes = [];
            try { ({ clashes } = keep()); } catch { /* the glyphs are what is said first */ }
            // Masters added or taken away since say it better than the layers each glyph has in them.
            if (!clashes.includes('the masters')) throw Object.assign(new Error('it takes back a later change'), { back, clashes });
          }
          const later = keep();
          changedSince = later.clashes;
          if (whole && !changedSince.length && newDesignspaceFaults(s.font, later.font).length) throw Object.assign(new Error('the designspace would be invalid'), { clash: true });
          r.font = later.font;
          // Changed since, and set by a step to what it was: the proposal showed no change there, and would take that one back.
          const own = changedSince.length ? [] : ownValuesChanged(p, fieldChanges(s.font, r.font), (key) => Object.hasOwn(p.reads, key), r.results);
          const parts = whole ? [] : fieldsBack(p, s.font, r.font);
          const takes = () => Object.assign(new Error('it takes back a later change'), { own, parts });
          // Where its places were previewed, the preview's own refusal is said first.
          if (own.length || (parts.length && !p.designspace)) throw takes();
          // A glyph a range did not make this time, since the designer made one of that name, is not the one the proposal showed.
          // A step left out drew on that one too, which matters only where it is a glyph that lands.
          const kept = [...relied].find(([name, landing]) => !r.created.includes(name) && (landing || names.includes(name)));
          if (kept) throw taken(kept[0]);
          after = diffGlyphs(s.font, r.font).after;
          // Whole: what it does to every glyph the font has now lands too, under the name it gives it, such as a composite
          // made meanwhile whose base it renames. Only a glyph it makes now and did not show is left out.
          if (!glyphs && !exceptGlyphs) names = [...new Set([...names, ...Object.keys(after).filter((n) => glyphNamed(s.font, n) || (after[n]?.id && glyphNameOf(s.font, after[n].id)))])];
          const lost = unshownLoss(p, s.font, r.font, names, landing);
          if (lost) throw taken(lost);
          order = Object.keys(r.font.glyphs);
          mastersAfter = r.font.masters !== s.font.masters ? r.font.masters : null;
          // A glyph that has the name of one left out would take its kerning: a restoreProject puts back that of a glyph it draws again under the name it draws, and a kerning step
          // before the record that is left out named the glyph the record replaces.
          const differs = (/** @type {any[]} */ a, /** @type {any[]} */ b, /** @type {string} */ n) => kerningOf(a, n) !== kerningOf(b, n);
          const at = mastersAfter && [...left].find((n) => differs(s.font.masters, mastersAfter, n) && (whole || differs(p.masters.before, p.masters.after, n)));
          // The kerning goes with a glyph renamed since, and with the name of one drawn over another, so it has to be what the proposal showed for
          // that glyph: none where it showed it gone. It is not where a later step that drew over it, or took the kerning off again, does not reach it now.
          const unkerned = (/** @type {string} */ n) => kerningOf(mastersAfter, n) === kerningOf(mastersAfter, '');
          const wrong = (/** @type {string} */ now, /** @type {string} */ was, /** @type {string | undefined} */ to) => {
            if (kerningOf(s.font.masters, now, landsAs) === kerningOf(mastersAfter, now)) return false;
            if (!to) return !unkerned(now);
            if (!p.masters || !differs(p.masters.before, p.masters.after, was) && was === to) return true;
            const showed = groupsOf(p.masters.after, to), had = groupsOf(s.font.masters, now);
            return groupsOf(mastersAfter, now).some((k) => !had.includes(k) && !showed.includes(k));
          };
          const drawnTo = (/** @type {string} */ n, /** @type {string} */ id) => (p.before[n] ? Object.keys(p.after).find((k) => p.after[k]?.id === id) : n);
          // One left out as well, whose name is asked for with it (at), is that refusal's.
          const strayed = mastersAfter && [...renamedSince].find(([n, { now, id }]) => now !== at && glyphNameOf(r.font, id) === now && wrong(now, n, drawnTo(n, id)))?.[0];
          const took = mastersAfter && Object.keys(p.after).find((n) => {
            const was = glyphIdOf(s.font, n);
            return was && glyphNamed(r.font, n) && glyphIdOf(r.font, n) !== was && was !== p.before[n]?.id && !unkerned(n) && wrong(n, n, n);
          });
          const stray = strayed || took;
          if (stray) throw Object.assign(taken(stray), glyphs || exceptGlyphs ? { needs: { name: stray, at: stray, again: true } } : {});
          if (at) throw Object.assign(taken(at), { needs: { name: at, at } });
          meta = metaDiff(s.font, r.font);
          // A designspace preview the person saw no longer says what would land (#88): not accepted silently.
          if (p.designspace) {
            const now = designspacePreview(s.font, r.font, follow(p.defaultGlyph));
            // What the edit itself changes, and what it would hold for review: not the places it leaves alone.
            const shown = (d) => JSON.stringify([designspaceLines(d).filter((l) => !/^Proof of |other places? unchanged$/.test(l)), d?.held ?? []]);
            if (shown(now) !== shown(p.designspace)) staleDesignspace = now;
            else if (parts.length) throw takes();
          }
        } catch (/** @type {any} */ err) {
          if (err.forIds) throw err;
          if (err.back) throw refuseBack(err.back, err.clashes);
          if (err.own) throw staleFields(err.own, err.parts);
          // Where its name is another glyph's now, picking it too would go stale until that one has another name. One of a range can be left out with another's name taken.
          if (err.clash) throw refuse('is stale: with what changed since it was proposed, it would leave masters, instances or axes that clash, such as two with one name or place. Reject it and make the edit again on the font as it is now.', { code: 'stale-designspace' });
          const { name, at, by, again } = err.needs ?? {}, free = `and ${at} is another glyph's name now.`, inUse = at && glyphNamed(s.font, at);
          if (by) throw refuse(`was not accepted: ${both(by, follow(by))} uses ${both(name)}, which this selection leaves out${inUse ? `, ${free} Leave ${by} out, or rename that glyph and pick ${name} too` : `. Include ${both(name)}, or revise your selection`}.`, { code: 'component-broken' });
          const whose = name && `also changes the kerning of ${again ? both(name, follow(name)) : both(name)}${wanted(name) ? '' : ', which you left out'}`;
          if (again) throw refuse(`${whose}${inUse ? `, ${free} Reject` : ': reject'} the proposal and make the edit again.`, { dead: true });
          const helps = name && inUse && renameHelps(name, at);
          if (name && inUse && helps !== 'too') throw refuse(`${whose}, ${free} ${helps ? 'Rename that glyph and accept this again, or reject the proposal' : 'Reject the proposal and make the edit again'}.`);
          if (name) throw refuse(`${whose}${inUse ? `, ${free} Rename that glyph and accept ${name} too, or reject the proposal` : ': accept it too, or reject the proposal'}.`);
          stale.push(...names, ...(p.masters ? [p.meta ? '(masters)' : 'kerning'] : []), ...(p.meta ? p.meta.keys.map((k) => `(${k})`) : []));
          names = []; order = null; mastersAfter = null; meta = null;
        }
      }
      if (changedSince.length) {
        throw refuse(`is stale: ${someNames(changedSince)} changed since it was proposed, and accepting it would undo that. Reject it and make the edit again on the font as it is now.`, { code: 'stale-metadata' });
      }
      if (staleDesignspace !== undefined) {
        const why = staleDesignspace?.held.length ? ` It would now need review: ${staleDesignspace.held[0]}.` : '';
        throw Object.assign(new Error(`${p.id} is stale: the masters, instances or axes changed since its designspace preview was shown, so it would land differently.${why} Reject it and make the edit again. ${p.id} is still open.`), { code: 'stale-designspace', proposal: p.id });
      }
      if (!rerun && gone.size) {
        // The glyph is gone, or one its steps name, and another has the name now.
        stale.push(...names.filter((name) => [name, ...stepsOn(name).flatMap((st) => glyphArgs(st).flatMap(([, list]) => list))].some((n) => gone.has(n) && glyphNamed(s.font, n))));
        names = names.filter((n) => !stale.includes(n));
      }
      if (!rerun && moved.length) {
        // The person edited a glyph while the proposal was open: rebase that glyph by stable id.
        after = { ...p.after };
        for (const name of moved) {
          if (stale.includes(name)) continue;
          const steps = stepsOn(name);
          const g = glyphNamed(s.font, name);
          const m = p.viewDefault && !layerInView(g, p.master) ? masterOfTarget(p.master) : p.master; // as runStepsOnFont's viewDefault
          try {
            const r = runStepsOnGlyph(registry, g, m, steps, { allMasters: p.allMasters, env: { font: s.font }, ...fl });
            forIds(name, r.glyph);
            after[name] = r.glyph;
            const warned = r.warnings.map((w) => ({ ...w, glyph: name }));
            said = [...(said ?? []), ...warned, ...hatchWarnings({ font: s.font, results: [], warnings: warned }, steps, { [name]: r.glyph }, name)];
          } catch (/** @type {any} */ err) { if (err.forIds) throw err; stale.push(name); }
        }
        names = names.filter((n) => !stale.includes(n));
      }
      // Half a rename would leave the glyph under both names or neither, and the kerning, which lands whole, would not fit a glyph whose rename, delete or making is left out.
      if ((glyphs || exceptGlyphs) && p.hasFontOps && !stale.length) {
        const { split, out: left } = leftOut(s.font.glyphs, after, names);
        // The name a glyph leaves is the font's, and the one it gets the proposal's.
        const leaves = (/** @type {string} */ now) => { const n = Object.keys(p.before).find((k) => p.before[k]?.id === glyphIdOf(s.font, now)) ?? now; return n === now ? n : both(n, now); };
        const pairs = split.map(([a, b]) => `${leaves(a)} to ${b}`);
        if (split.length) throw refuse(`renames ${pairs.length === 2 ? pairs.join(' and ') : someNames(pairs)}: ${split.every((pair) => pair.some(toPick)) ? 'accept both names or leave both out' : 'accept the whole proposal, or reject it'}.`, { required: split.flat().map(toPick).filter(Boolean) });
        const held = mastersAfter && kerningDiffers(s.font.masters, mastersAfter) ? kernedNames([...s.font.masters, ...mastersAfter]) : null;
        // One shown whose making was left out too (followSteps) is in neither the font nor the edit as it lands.
        const unmade = out.filter((n) => !after[n] && !glyphNamed(s.font, n));
        const kerned = held ? [...left, ...unmade].filter((n) => held.has(n)) : [];
        if (kerned.length) throw refuse(`also changes the kerning of ${someNames(kerned.map(say))}, which you left out: accept ${kerned.some((n) => !toPick(n)) ? 'the whole proposal' : `${kerned.length > 1 ? 'them' : 'it'} too`}, or reject the proposal.`, { required: kerned.map(toPick).filter(Boolean) });
      }
      // Masters copied with nothing in them changed are no change, and leave no empty undo step (#731).
      if (mastersAfter && JSON.stringify(mastersAfter) === JSON.stringify(s.font.masters)) mastersAfter = null;
      const fontWas = s.font, viewId = glyphIdOf(fontWas, s.glyph);
      // A whole accept takes a name the edit used on the way as well, which is none that lands.
      const takes = (/** @type {string} */ n) => (!glyphs && !exceptGlyphs) || names.includes(n);
      const viewEpoch = viewIdEpoch();
      // A proposal that waited has its maker in by (author, once reopened from a file); a direct edit is its caller's.
      const entry = { label: p.why, ...(p.by ? shared.stepAuthor(p.author ?? p.by, { acceptedBy: who, turn }) : shared.stepAuthor(who, { turn })), ...(p.proposedIn != null ? { proposedIn: p.proposedIn } : {}), glyphs: {} };
      const changes = {};
      // The names glyphs leave, by id: one that lands under a new name had one of them.
      const had = new Map(Object.keys(after).filter((n) => glyphNamed(s.font, n)?.id && after[n]?.id !== s.font.glyphs[n].id).map((n) => [s.font.glyphs[n].id, n]));
      /** @type {Record<string, any>} */
      const unrounded = {};
      for (const name of names) {
        const now = glyphNamed(s.font, name);
        let next = Object.hasOwn(after, name) ? after[name] : now;
        if (next === now) continue;
        unrounded[name] = next;
        // A renamed glyph is rounded against itself before the rename, also where two change names with each other.
        if (next) next = asLands(now?.id === next.id ? now : glyphNamed(s.font, had.get(next.id)) ?? now, next);
        entry.glyphs[name] = { before: now, after: next };
        changes[name] = next;
      }
      const back = takenBack(withUnshown(p, s.font, unrounded), s.font, unrounded, asLands);
      if (back.length) throw refuseBack(back);
      // Accepting part of a proposal must not leave a component pointing at a glyph
      // the person left out: refuse before anything changes, and keep the proposal open.
      const broken = [...newlyBrokenComponents(changes), ...otherBases(s.font, after, changes)];
      if (broken.length) throw componentRefusal(p, broken, new Set(Object.keys(after)), changes, { toPick, say, missing, whole: !glyphs && !exceptGlyphs });
      // Nor may it leave a rule, a link or a corner component pointing at a glyph it leaves out or deletes, where the whole would not.
      const cut = cutLinks(p, out, after, changes, missing);
      if (cut.length) {
        const add = [...new Set(cut.map(({ host, to }) => out.find((n) => p.after[n] && [n, p.after[n].id].includes(to)) ?? toPick(host) ?? host))];
        const uses = [...new Set(cut.map(({ where }) => where))].map((where) => {
          const of = cut.filter((c) => c.where === where);
          return `${someNames([...new Set(of.map(({ host }) => say(host)))])} would keep ${where} to a glyph this selection leaves out or deletes.`;
        });
        // Picked while its name is another glyph's, it would go stale and use up the proposal.
        const used = add.filter((n) => !p.before[n] && glyphNamed(s.font, n));
        throw Object.assign(new Error(`${p.id} was not accepted. ${uses.join(' ')} ${used.length ? `Rename the glyph now called ${someNames(used)} and include` : 'Include'} ${someNames(add.map((n) => both(n, follow(n))))}, or revise your selection. ${p.id} is still open.`), { code: 'component-broken', proposal: p.id, required: add });
      }
      // Nor two glyphs with one alternate, or two modes in one rule, where neither the font nor the whole has that (#973). By id, so a rename makes no fault a new one.
      const faults = (/** @type {Record<string, any>} */ part) => caltRule({ ...s.font, glyphs: Object.fromEntries(Object.entries({ ...s.font.glyphs, ...part }).filter(([, g]) => g).map(([n, g]) => [g.id ?? n, g])) })?.problems ?? [];
      const bad = (glyphs || exceptGlyphs ? faults(changes).filter((f) => ![...faults({}), ...faults(after)].includes(f)) : [])
        .map((f) => Object.entries({ ...s.font.glyphs, ...changes }).reduce((said, [n, g]) => (g?.id ? said.replaceAll(g.id, n) : said), f));
      if (bad.length) {
        const rest = Object.keys(after).filter((n) => !Object.hasOwn(changes, n) && JSON.stringify(after[n]?.alternates) !== JSON.stringify(glyphNamed(s.font, n)?.alternates));
        // One it did not show, whose rule the designer has set since, cannot be picked.
        const how = rest.every(toPick) ? `Include ${someNames(rest.map(say))}, or revise your selection` : 'Accept the whole proposal, or revise your selection';
        throw refuse(`was not accepted, because part of an alternates rule would be left: ${bad.join('; ')}. ${how}.`, { code: 'component-broken', required: rest.map(toPick).filter(Boolean) });
      }
      const accepted = Object.keys(changes);
      if (mastersAfter) entry.masters = { before: s.font.masters, after: mastersAfter };
      // The chat's agent is stopped once before it writes over a change it has not been told of, whether it edits or accepts (unseen.js).
      const sorted = orderStep(s.font.glyphs, order, after, changes);
      const unseen = turn == null ? null : shared.unseen.meets({ ...entry, ...(meta ? { meta } : {}), ...sorted });
      const asked = unseen && decide(who, { glyphs: accepted.length, unseen: true }, settingsOf(s.font).agent);
      if (asked?.verdict === 'refuse') throw new UnseenChange(/** @type {string} */ (asked.reason), unseen);
      const lands = !!(accepted.length || entry.masters || meta || sorted.order);
      if (trial) return { accepted, stale, undoLabel: lands ? p.why : null, kerningChanged: false, changed: [] };
      // A part that has all gone stale lands nothing: it stays open while another pick lands, or is refused for the pick it needs beside it.
      const { can, untried, refused, undoes } = (glyphs || exceptGlyphs) && stale.length && !lands ? landable(p, out, landsOn, (n) => gone.has(n), { byPerson, caller: who, replay }) : { can: [], untried: 0, refused: false, undoes: null };
      if (can.length || untried || (refused && !undoes)) {
        const how = !can.length && !untried ? 'No other pick that was tried can land. Reject it' : `${can.length ? `Pick from those that can (${someNames(can.map((c) => c.map((n) => both(n, follow(n))).join(' with ')))})` : 'No other pick that was tried can land; pick others'}, or reject it`;
        throw refuse(`was not accepted, because nothing of this selection can land: the font has changed since it was proposed (${someNames(stale)}). ${how} and make the edit again.`, { code: 'stale-selection', stale });
      }
      if (undoes) throw undoes; // another pick lands once that change is undone, so the proposal is not used up
      s.proposals.delete(p.id);
      if (lands) {
        const orderBefore = Object.keys(s.font.glyphs);
        const fontBefore = s.font;
        applyGlyphChanges(changes, sorted.order?.after, mastersAfter, meta?.after);
        if (meta) entry.meta = meta;
        const fields = fieldChanges(fontBefore, s.font);
        if (fields.length) entry.fields = fields;
        if (keepMasterInView()) emit('master');
        const orderAfter = Object.keys(s.font.glyphs);
        if (orderBefore.join('\n') !== orderAfter.join('\n')) entry.order = { before: orderBefore, after: orderAfter };
        s.undoStack.push(entry); s.redoStack = [];
        shared.unseen.moved(entry, 'redo', turn != null);
      }
      // Show the glyph the edit created; follow a rename of the glyph in view.
      const made = (p.created ?? []).filter((n) => glyphNamed(s.font, n)).pop();
      // Gone from its name, the glyph in view is under the one this edit gave it, else wherever its id is.
      const landed = viewId && glyphIdOf(s.font, s.glyph) !== viewId ? accepted.find((n) => glyphIdOf(s.font, n) === viewId) : null;
      const viewChanged = ensureView(made ?? landed ?? (viewId ? nameNow(s.font, viewId, s.glyph) : null) ?? undefined, { beforeId: viewId });
      pruneSelection(glyphIdOf(s.font, s.glyph) === viewId ? viewEpoch : undefined);
      s.log.push({ tool: 'commit', proposal: p.id, accepted, ...(entry.fields ? { fields: entry.fields.map((f) => f.key) } : {}) });
      emit('commit');
      if (viewChanged || entry.order || entry.meta || entry.masters) emit('glyph');
      // No step landed, no label: an undo would take back the step before it.
      const warnings = said && lands ? acceptWarnings(summarizeWarnings, p, fontWas, said, changes, takes) : [];
      return { accepted, stale, ...(warnings.length ? { warnings } : {}), undoLabel: lands ? p.why : null, kerningChanged: !!entry.masters && kerningDiffers(entry.masters.before, entry.masters.after), changed: [...(entry.order && !accepted.length ? ['glyph order'] : []), ...(entry.masters && entry.meta ? ['masters'] : []), ...(entry.meta?.keys ?? [])], ...(entry.fields ? { fields: labelledFields(s.font, entry.fields) } : {}) };
    },
    /**
     * Undo, redo, list. Changes the font.
     * turn: every step of one answer, newest first, or none: a request's number, or true for the answer the next
     * step belongs to. The result then lists the labels; a step in the way throws before anything changes.
     * @param {string} [action] @param {{ turn?: number | true | null }} [opts]
     */
    history(action = 'list', { turn = null } = {}) {
      if (action === 'undo' || action === 'redo') {
        const { caller: who, turn: answering } = shared.whoNow();
        if (changesNothing(who)) throw readOnlyRefusal('history', who, action);
        if (!landsChanges(who)) throw new Error(`history: ${callerLabel(who)} may list the history but not ${action}: that changes the font directly, so the designer does it in Stemma. To take back your own open proposal, reject it.`);
        const from = action === 'undo' ? s.undoStack : s.redoStack;
        const to = action === 'undo' ? s.redoStack : s.undoStack;
        // Every step first, then the events: no listener runs while an answer is half undone.
        const count = turn == null ? Math.min(1, from.length) : turnStepCount(s, action, turn);
        if (!count) return { [action]: null };
        const events = new Set(['history']);
        const moved = [];
        for (let n = count; n > 0; n--) moved.push(move());
        for (const why of ['history', 'master', 'glyph']) if (events.has(why)) emit(why);
        // The agent is told when the step was not its own doing: the designer's, or one they accepted.
        const [entry] = moved;
        const others = who === 'agent' && turn == null ? Object.fromEntries(['by', 'acceptedBy'].filter((k) => entry[k] && entry[k] !== who).map((k) => [k, callerLabel(entry[k])])) : {};
        return { [action]: turn == null ? entry.label : moved.map((e) => e.label), ...others };

        /** Takes the next step from one stack to the other, and returns it. */
        function move() {
          const entry = from.pop();
          // What the agent undoes in an answer stays undone when the answer is undone and redone, until it is redone by itself.
          // What it redoes of others' is its change too, until it is undone; back where the answer found it is no change.
          const back = (/** @type {any[]} */ list) => answering != null && list.some((u) => u.entry === entry && u.turn === answering);
          const without = (/** @type {any[]} */ list) => list.filter((u) => u.entry !== entry);
          if (action === 'redo') {
            if (answering != null && entry.turn !== answering && !back(s.turnUndid)) s.turnRedid.push({ turn: answering, entry });
            s.turnUndid = without(s.turnUndid);
          } else {
            if (answering != null && !back(s.turnRedid)) s.turnUndid.push({ turn: answering, entry });
            s.turnRedid = without(s.turnRedid);
          }
          const changes = Object.fromEntries(Object.entries(entry.glyphs).map(([name, { before, after }]) => [name, action === 'undo' ? before : after]));
          const had = new Set(Object.keys(s.font.glyphs));
          const viewId = glyphIdOf(s.font, s.glyph);
          const viewEpoch = viewIdEpoch();
          applyGlyphChanges(changes, entry.order?.[action === 'undo' ? 'before' : 'after'], entry.masters?.[action === 'undo' ? 'before' : 'after'], entry.meta?.[action === 'undo' ? 'before' : 'after']);
          const fell = keepMasterInView();
          to.push(entry);
          shared.unseen.moved(entry, action, answering != null);
          // A glyph that reappears (undoing a rename or a delete, redoing a create) comes into view.
          const appeared = Object.keys(changes).filter((n) => changes[n] && !had.has(n));
          // The glyph in view, renamed by the step (several at once in a batch rename), is followed by its id.
          const sameGlyph = !glyphNamed(s.font, s.glyph) && viewId ? glyphNameOf(s.font, viewId) : null;
          const viewChanged = ensureView(sameGlyph ?? (appeared.length === 1 && (!glyphNamed(s.font, s.glyph) || action === 'redo') ? appeared[0] : undefined), { beforeId: viewId });
          pruneSelection(glyphIdOf(s.font, s.glyph) === viewId ? viewEpoch : undefined);
          if (fell) events.add('master');
          if (viewChanged || entry.order || entry.meta) events.add('glyph');
          return entry;
        }
      }
      return { undo: s.undoStack.map((e) => e.label), redo: s.redoStack.map((e) => e.label) };
    },
  };
}
