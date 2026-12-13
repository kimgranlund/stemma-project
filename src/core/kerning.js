// Kerning in the font model: each master's groups and pairs, as UFO 3 holds them.
//
//   master.groups  = { 'public.kern1.T': ['T', 'Tcaron'], 'public.kern2.o': ['o', 'odieresis'], ... }   (groups.plist)
//   master.kerning = { 'public.kern1.T': { 'public.kern2.o': -60, odieresis: -35 }, ... }               (kerning.plist)
//
// Glyphs' terms: a glyph's right group is the public.kern1 group it belongs to, used
// when the glyph is first in a pair; its left group is its public.kern2 group, used
// when it is second (glyphsLib maps kernRight to public.kern1 and kernLeft to public.kern2).
//
// One precedence, used by the resolver, the export and the preview: an exact glyph
// pair beats glyph-group, which beats group-glyph, which beats group-group
// (UFO 3 kerning.plist, "Kerning Pair Types", unified-font-object.org/versions/ufo3/kerning.plist,
// checked 11 December 2026). An explicit 0 is a value: it suppresses what the
// pair would inherit, and deleting it brings the inherited value back.

/** Groups by key: public.kern1.* and public.kern2.* list glyph names. @typedef {Record<string, string[]>} KernGroups */
/** Pairs by first side, then second side, by glyph name or group key. @typedef {Record<string, Record<string, number>>} KernPairs */
/** @typedef {'exact' | 'glyphGroup' | 'groupGlyph' | 'groupGroup'} PairScope */
/** @typedef {{ glyph: string, side: 'right' | 'left', groups: string[] }} GroupProblem */

export const KERN1 = 'public.kern1.';
export const KERN2 = 'public.kern2.';

/** The four kinds of record, strongest first: [first side is a group, second side is a group]. */
/** @type {{ scope: PairScope, first: boolean, second: boolean }[]} */
const PAIR_SCOPES = [
  { scope: 'exact', first: false, second: false },
  { scope: 'glyphGroup', first: false, second: true },
  { scope: 'groupGlyph', first: true, second: false },
  { scope: 'groupGroup', first: true, second: true },
];
/** @type {Record<PairScope, number>} */
const RANK = { exact: 3, glyphGroup: 2, groupGlyph: 1, groupGroup: 0 };
/** @param {boolean} firstIsGroup @param {boolean} secondIsGroup @returns {PairScope} */
const scopeOf = (firstIsGroup, secondIsGroup) => PAIR_SCOPES.find((p) => p.first === firstIsGroup && p.second === secondIsGroup)?.scope ?? 'groupGroup';

/** @param {unknown} key @returns {key is string} */
export const isGroupKey = (key) => typeof key === 'string' && key.startsWith('public.kern');
/** The group key for a group name on one side: side 'right' (the glyph is first) is public.kern1. */
/** @param {string} name @param {'right' | 'left'} side */
export const groupKey = (name, side) => (side === 'right' ? KERN1 : KERN2) + name;
/** @param {string} key */
export const groupName = (key) => (isGroupKey(key) ? key.slice(KERN1.length) : key);

/**
 * Where each glyph sits: { first: Map(glyph -> [kern1 keys]), second: Map(glyph -> [kern2 keys]) }.
 * A glyph in more than one group on a side is ambiguous (groupProblems lists it).
 * @param {KernGroups | null | undefined} [groups]
 */
export function kerningMembership(groups = {}) {
  /** @type {Map<string, string[]>} */
  const first = new Map();
  /** @type {Map<string, string[]>} */
  const second = new Map();
  for (const [key, members] of Object.entries(groups ?? {})) {
    const map = key.startsWith(KERN1) ? first : key.startsWith(KERN2) ? second : null;
    if (!map) continue;
    for (const g of members ?? []) map.set(g, [...(map.get(g) ?? []), key]);
  }
  return { first, second };
}

/** Glyphs in more than one kerning group on the same side: [{ glyph, side, groups }].
 * @param {KernGroups | null | undefined} groups
 */
export function groupProblems(groups) {
  const { first, second } = kerningMembership(groups);
  /** @type {GroupProblem[]} */
  const out = [];
  for (const [glyph, keys] of first) if (keys.length > 1) out.push({ glyph, side: 'right', groups: keys });
  for (const [glyph, keys] of second) if (keys.length > 1) out.push({ glyph, side: 'left', groups: keys });
  return out;
}

/**
 * Why a pair has the value it has, in one master: the first glyph's right group
 * (public.kern1), the second glyph's left group (public.kern2), the four candidate
 * records strongest first with the value each holds (undefined when absent), and
 * the winner. value is 0 when no record applies.
 * @param {KernPairs | null | undefined} kerning
 * @param {KernGroups | null | undefined} groups
 * @param {string} first
 * @param {string} second
 */
export function explainPair(kerning = {}, groups = {}, first, second) {
  const { first: m1, second: m2 } = kerningMembership(groups);
  const g1 = m1.get(first)?.[0] ?? null, g2 = m2.get(second)?.[0] ?? null;
  /** @type {{ scope: PairScope, first: string | null, second: string | null, value: number | undefined, missing?: string }[]} */
  const candidates = PAIR_SCOPES.map(({ scope, first: a, second: b }) => {
    const l = a ? g1 : first, r = b ? g2 : second;
    if (l == null || r == null) return { scope, first: l, second: r, value: undefined, missing: [a && !g1 ? `${first} has no right group` : null, b && !g2 ? `${second} has no left group` : null].filter(Boolean).join('; ') };
    const v = kerning?.[l]?.[r];
    return { scope, first: l, second: r, value: v === undefined ? undefined : Number(v) };
  });
  const winner = candidates.find((c) => c.value !== undefined) ?? null;
  return {
    pair: [first, second], rightGroup: g1, leftGroup: g2, candidates, winner,
    value: winner ? winner.value : 0,
    ambiguous: /** @type {GroupProblem[]} */ ([...((m1.get(first)?.length ?? 0) > 1 ? [{ glyph: first, side: 'right', groups: m1.get(first) ?? [] }] : []), ...((m2.get(second)?.length ?? 0) > 1 ? [{ glyph: second, side: 'left', groups: m2.get(second) ?? [] }] : [])]),
  };
}

/**
 * One master's kerning flattened to glyph pairs: Map('L R' -> value), explicit zeros
 * included. A group key on the wrong side matches nothing.
 * @param {KernPairs | null | undefined} kerning
 * @param {KernGroups | null | undefined} groups
 * @returns {Map<string, number>}
 */
export function flattenKerning(kerning, groups) {
  /** @param {string} key @param {boolean} first @returns {{ glyphs: string[], group: boolean }} */
  const side = (key, first) => {
    const prefix = first ? KERN1 : KERN2;
    if (key.startsWith(prefix)) return { glyphs: groups?.[key] ?? [], group: true };
    if (isGroupKey(key)) return { glyphs: [], group: true };
    return { glyphs: [key], group: false };
  };
  /** @type {Map<string, number>} */
  const out = new Map();
  /** @type {Map<string, number>} */
  const rank = new Map();
  for (const [l, row] of Object.entries(kerning ?? {})) {
    const L = side(l, true);
    for (const [r, v] of Object.entries(row ?? {})) {
      const R = side(r, false);
      const pr = RANK[scopeOf(L.group, R.group)];
      for (const a of L.glyphs) for (const b of R.glyphs) {
        const k = `${a} ${b}`;
        if ((rank.get(k) ?? -1) >= pr) continue;
        rank.set(k, pr);
        out.set(k, Number(v));
      }
    }
  }
  return out;
}

/**
 * The glyph pairs whose effective value differs between two kerning states of one
 * master: [{ pair: [L, R], before, after }] with 0 for no value, sorted by pair.
 * @param {{ kerning?: KernPairs, groups?: KernGroups } | null | undefined} before
 * @param {{ kerning?: KernPairs, groups?: KernGroups } | null | undefined} after
 */
export function kerningChanges(before, after) {
  const a = flattenKerning(before?.kerning, before?.groups), b = flattenKerning(after?.kerning, after?.groups);
  /** @type {{ pair: string[], before: number, after: number }[]} */
  const out = [];
  for (const k of new Set([...a.keys(), ...b.keys()])) {
    const x = a.get(k) ?? 0, y = b.get(k) ?? 0;
    if (x !== y) out.push({ pair: k.split(' '), before: x, after: y });
  }
  return out.sort((p, q) => (p.pair[0] + ' ' + p.pair[1]).localeCompare(q.pair[0] + ' ' + q.pair[1]));
}

/** A glyph renamed in one master's groups and pairs; returns { groups, kerning } (new objects only when something changed).
 * @param {{ groups?: KernGroups, kerning?: KernPairs }} m
 * @param {string} from
 * @param {string} to
 */
export function renameInKerning(m, from, to) {
  let groups = m.groups, kerning = m.kerning;
  if (groups && Object.values(groups).some((l) => l?.includes(from))) {
    groups = Object.fromEntries(Object.entries(groups).map(([k, l]) => [k, l?.includes(from) ? l.map((g) => (g === from ? to : g)) : l]));
  }
  if (kerning && (from in kerning || Object.values(kerning).some((row) => row && from in row))) {
    kerning = Object.fromEntries(Object.entries(kerning).map(([l, row]) => [l === from ? to : l,
      row && from in row ? Object.fromEntries(Object.entries(row).map(([r, v]) => [r === from ? to : r, v])) : row]));
  }
  return { groups, kerning };
}

/** A deleted glyph taken out of one master's groups and exact pairs; returns { groups, kerning }.
 * @param {{ groups?: KernGroups, kerning?: KernPairs }} m
 * @param {string} name
 */
export function deleteFromKerning(m, name) {
  let groups = m.groups, kerning = m.kerning;
  if (groups && Object.values(groups).some((l) => l?.includes(name))) {
    groups = Object.fromEntries(Object.entries(groups).map(([k, l]) => [k, l?.includes(name) ? l.filter((g) => g !== name) : l]));
  }
  if (kerning && (name in kerning || Object.values(kerning).some((row) => row && name in row))) {
    /** @type {KernPairs} */
    const kept = {};
    for (const [l, row] of Object.entries(kerning)) {
      if (l === name) continue;
      const r = Object.fromEntries(Object.entries(row ?? {}).filter(([k]) => k !== name));
      if (Object.keys(r).length) kept[l] = r;
    }
    kerning = kept;
  }
  return { groups, kerning };
}

/**
 * The kerning between neighbouring runs of a text, in one master: adj[i] is the value between
 * runs[i] and runs[i + 1] (0 when either is not a glyph, or the pair has no record). A proof adds
 * adj[i] to run i's advance once, and only when run i + 1 follows it on the same line.
 * @param {{ kerning?: KernPairs, groups?: KernGroups } | null | undefined} master
 * @param {{ glyph?: string }[]} runs
 * @returns {number[]}
 */
export function runKerning(master, runs) {
  const adj = new Array(runs.length).fill(0);
  if (!master?.kerning) return adj;
  const flat = flattenKerning(master.kerning, master.groups);
  for (let i = 0; i + 1 < runs.length; i++) {
    if (runs[i].glyph && runs[i + 1].glyph) adj[i] = flat.get(`${runs[i].glyph} ${runs[i + 1].glyph}`) ?? 0;
  }
  return adj;
}

/** The gaps of a text a person can pick: indexes i where runs[i] and runs[i + 1] are both glyphs.
 * @param {{ glyph?: string }[]} runs
 * @returns {number[]}
 */
export function kerningGaps(runs) {
  /** @type {number[]} */
  const out = [];
  for (let i = 0; i + 1 < runs.length; i++) if (runs[i].glyph && runs[i + 1].glyph) out.push(i);
  return out;
}
