// kerning namespace: setKerningPair, deleteKerningPair, transformKerning, setKerningGroup, tidyKerning.
//
// Font operations on each master's groups and pairs (master.groups, master.kerning;
// src/core/kerning.js). A pair side is a glyph name, @name for a kerning group (the
// side says which: the first side's @T is public.kern1.T, the second side's @o is
// public.kern2.o) or a full public.kern1. / public.kern2. key.
//
// A pair edit runs in the master being edited unless masters names others or 'all':
// kerning values differ by master. A group edit runs in every master, because a
// glyph's groups describe the glyph; when the masters' memberships of the groups it
// touches differ, it stops and lists them instead of changing some masters only.
// The session reports every glyph pair whose value an edit changes, per master.

import { KERN1, KERN2, groupKey, groupName, isGroupKey, kerningMembership, explainPair, groupProblems } from '../core/kerning.js';
import { masterById, glyphNamed } from '../core/model.js';
/** @import { Registry } from '../core/registry.js' */

const side = { type: 'string', format: 'glyph-name', description: 'A glyph name, @name for a kerning group, or a public.kern1./public.kern2. key' };
const mastersArg = {
  description: 'Masters to change: "all", or names. Default: the master being edited.',
  anyOf: [{ type: 'string', enum: ['all'] }, { type: 'array', items: { type: 'string' } }],
};

function pairKey(raw, first, font, groupsByMaster, ctx) {
  const prefix = first ? KERN1 : KERN2;
  let key = raw;
  if (raw.startsWith('@')) key = prefix + raw.slice(1);
  else if (isGroupKey(raw) && !raw.startsWith(prefix)) ctx.fail(`${raw} is a ${first ? 'second' : 'first'}-side group; the ${first ? 'first' : 'second'} side takes ${prefix}<name> or @name`);
  if (isGroupKey(key)) {
    const missing = groupsByMaster.filter(([, g]) => !g?.[key]).map(([m]) => m.name);
    if (missing.length) return ctx.fail(`no ${first ? 'right' : 'left'} kerning group ${groupName(key)} (${key}) in ${missing.join(', ')}; make it with setKerningGroup`);
  } else if (!glyphNamed(font, key)) ctx.fail(`no glyph ${key}`);
  return key;
}

function targetMasters(font, masters, ctx) {
  if (masters === 'all') return font.masters;
  if (masters === undefined) {
    const m = masterById(font, ctx.env?.masterId) ?? font.masters[0];
    return [m];
  }
  return masters.map((n) => masterById(font, n) ?? ctx.fail(`no master ${n}; masters: ${font.masters.map((m) => m.name).join(', ')}`));
}

function replaceMasters(font, changed) {
  font.masters = font.masters.map((m) => changed.get(m.id) ?? m);
}

/** @param {Registry} registry */
export function register(registry) {
  registry.define({
    name: 'setKerningPair',
    namespace: 'kerning',
    scope: 'font',
    summary: 'Set a kerning value for a pair of glyphs or groups (@T for a group). An exact glyph pair is an exception: it beats glyph-group, group-glyph and group-group values, and an explicit 0 suppresses what the pair would inherit.',
    args: {
      type: 'object',
      properties: { first: side, second: side, value: { type: 'number', description: 'Font units; negative brings the glyphs closer' }, masters: mastersArg },
      required: ['first', 'second', 'value'],
      additionalProperties: false,
    },
    effects: { idempotent: true },
    masters: 'local',
    example: { first: '@T', second: 'odieresis', value: -35 },
    run(font, { first, second, value, masters }, ctx) {
      const ms = targetMasters(font, masters, ctx);
      const l = pairKey(first, true, font, ms.map((m) => [m, m.groups]), ctx);
      const r = pairKey(second, false, font, ms.map((m) => [m, m.groups]), ctx);
      const changed = new Map();
      const before = /** @type {Record<string, any>} */ ({});
      for (const m of ms) {
        before[m.name] = m.kerning?.[l]?.[r] ?? null;
        changed.set(m.id, { ...m, kerning: { ...(m.kerning ?? {}), [l]: { ...(m.kerning?.[l] ?? {}), [r]: value } } });
        const { first: m1, second: m2 } = kerningMembership(m.groups);
        for (const [g, map, s] of [[l, m1, 'right'], [r, m2, 'left']]) {
          if (!isGroupKey(g) && map.get(g)?.length > 1) ctx.warn('ambiguousGroup', `${g} is in more than one ${s} kerning group in ${m.name} (${map.get(g).map(groupName).join(', ')}); give it one with setKerningGroup`);
        }
      }
      replaceMasters(font, changed);
      return { pair: [l, r], value, before, masters: ms.map((m) => m.name) };
    },
  });

  registry.define({
    name: 'deleteKerningPair',
    namespace: 'kerning',
    scope: 'font',
    summary: 'Delete a kerning record (a pair of glyphs or groups, @T for a group). The pair falls back to what it inherits from its groups.',
    args: {
      type: 'object',
      properties: { first: side, second: side, masters: mastersArg },
      required: ['first', 'second'],
      additionalProperties: false,
    },
    effects: { idempotent: true, destructive: true },
    masters: 'local',
    example: { first: 'T', second: 'odieresis' },
    run(font, { first, second, masters }, ctx) {
      const ms = targetMasters(font, masters, ctx);
      const prefixed = (raw, p) => (raw.startsWith('@') ? p + raw.slice(1) : raw);
      const l = prefixed(first, KERN1), r = prefixed(second, KERN2);
      const changed = new Map();
      const deleted = [];
      for (const m of ms) {
        if (m.kerning?.[l]?.[r] === undefined) continue;
        const { [r]: _gone, ...row } = m.kerning[l];
        const kerning = { ...m.kerning };
        if (Object.keys(row).length) kerning[l] = row; else delete kerning[l];
        changed.set(m.id, { ...m, kerning });
        deleted.push(m.name);
      }
      if (!deleted.length) return ctx.fail(`no kerning record ${l} ${r} in ${ms.map((m) => m.name).join(', ')}`);
      replaceMasters(font, changed);
      return { pair: [l, r], deleted };
    },
  });

  registry.define({
    name: 'transformKerning',
    namespace: 'kerning',
    scope: 'font',
    summary: "Multiply every kerning value in a master by a factor, rounded to whole units half away from zero, as a condensed or extended master needs. Groups do not change. from copies another master's pairs in, scaled; keep true leaves pairs already there.",
    args: {
      type: 'object',
      properties: { factor: { type: 'number', exclusiveMinimum: 0 }, masters: mastersArg, from: { type: 'string', description: 'A master to copy pairs from' }, keep: { type: 'boolean', description: 'With from: keep a pair the master has already' } },
      required: ['factor'],
      additionalProperties: false,
    },
    effects: {},
    masters: 'local',
    example: { factor: 0.8, masters: ['Condensed'] },
    run(font, { factor, masters, from, keep = false }, ctx) {
      const ms = targetMasters(font, masters, ctx);
      const changed = new Map();
      const pairs = /** @type {Record<string, number>} */ ({});
      // + 0 turns -0 (a small negative value rounded to nothing) into 0, so -0 is never written.
      const scale = (/** @type {number} */ v) => Math.sign(v) * Math.round(Math.abs(v * factor)) + 0;
      if (from !== undefined) {
        // Glyphs' Copy and Paste between masters (Kerning Window): every pair, Overwrite or Keep Existing.
        const src = masterById(font, from) ?? ctx.fail(`no master ${from}; masters: ${font.masters.map((m) => m.name).join(', ')}`);
        if (!src.kerning) return ctx.fail(`${src.name} has no kerning loaded to copy`);
        const skipped = /** @type {Record<string, string[]>} */ ({});
        for (const m of ms) {
          if (m.id === src.id) continue;
          // As for scaling: kerning still in the UFO folder would be replaced on save, so pasting into it would be lost.
          if (!m.kerning && m.ufo?.copyFrom) return ctx.fail(`${m.name}'s kerning is not loaded: it is copied from ${m.ufo.copyFrom} when the project is saved. Save and reopen the project, then copy into it`);
          const kerning = /** @type {Record<string, Record<string, number>>} */ (Object.fromEntries(Object.entries(m.kerning ?? {}).map(([l, row]) => [l, { ...row }])));
          let n = 0;
          for (const [l, row] of Object.entries(src.kerning)) for (const [r, v] of Object.entries(/** @type {Record<string, number>} */ (row))) {
            // A pair on a group this master does not have would never apply here.
            if ([l, r].some((k) => isGroupKey(k) && !m.groups?.[k])) { (skipped[m.name] ??= []).push(`${l} ${r}`); continue; }
            if (keep && kerning[l]?.[r] !== undefined) continue;
            (kerning[l] ??= {})[r] = scale(v);
            n++;
          }
          changed.set(m.id, { ...m, kerning });
          pairs[m.name] = n;
        }
        if (!changed.size) return ctx.fail(`give masters other than ${src.name} to copy its kerning into`);
        for (const [name, list] of Object.entries(skipped)) ctx.warn('missingGroup', `${list.length} pair${list.length === 1 ? '' : 's'} not copied to ${name}, which lacks their kerning groups: ${list.slice(0, 5).join(', ')}${list.length > 5 ? ', ...' : ''}`);
        replaceMasters(font, changed);
        return { factor, from: src.name, pairs };
      }
      for (const m of ms) {
        if (!m.kerning) {
          // A duplicate whose donor kept its kerning only in its UFO folder copies that file on save,
          // unscaled: refuse rather than report a scale that never happens.
          if (m.ufo?.copyFrom) return ctx.fail(`${m.name}'s kerning is not loaded: it is copied from ${m.ufo.copyFrom} when the project is saved. Save and reopen the project, then scale it`);
          ctx.warn('noKerning', `${m.name} has no kerning to scale`);
          continue;
        }
        const kerning = /** @type {Record<string, Record<string, number>>} */ ({});
        let n = 0;
        for (const [l, row] of Object.entries(m.kerning)) {
          kerning[l] = Object.fromEntries(Object.entries(/** @type {Record<string, number>} */ (row)).map(([r, v]) => { n++; return [r, scale(v)]; }));
        }
        changed.set(m.id, { ...m, kerning });
        pairs[m.name] = n;
      }
      replaceMasters(font, changed);
      return { factor, pairs };
    },
  });

  registry.define({
    name: 'tidyKerning',
    namespace: 'kerning',
    scope: 'font',
    summary: "Glyphs' kerning Clean Up. Deletes records whose glyph or group is gone or empty; compress true also moves glyph records to their groups, one side per run, and drops records equal to what they would inherit (Glyphs' Compress).",
    args: {
      type: 'object',
      properties: { compress: { type: 'boolean', description: 'Also make one Compress pass (default false)' }, masters: mastersArg },
      additionalProperties: false,
    },
    effects: { destructive: true },
    masters: 'local',
    example: { compress: true, masters: 'all' },
    run(font, { compress = false, masters }, ctx) {
      const ms = targetMasters(font, masters, ctx);
      const changed = new Map();
      const report = /** @type {Record<string, { removed: number, moved: number, redundant: number, problems?: import('../core/kerning.js').GroupProblem[] }>} */ ({});
      for (const m of ms) {
        const groups = m.groups ?? {};
        /** @type {Record<string, Record<string, number>>} */
        const kerning = Object.fromEntries(Object.entries(m.kerning ?? {}).map(([l, row]) => [l, { ...row }]));
        const live = (/** @type {string} */ k) => (isGroupKey(k) ? (groups[k]?.length ?? 0) > 0 : !!glyphNamed(font, k));
        const drop = (/** @type {string} */ l, /** @type {string} */ r) => { delete kerning[l][r]; if (!Object.keys(kerning[l]).length) delete kerning[l]; };
        const records = () => Object.entries(kerning).flatMap(([l, row]) => Object.keys(row).map((r) => [l, r])).sort((a, b) => (a[0] + ' ' + a[1]).localeCompare(b[0] + ' ' + b[1]));
        let removed = 0, moved = 0, redundant = 0;
        // A glyph in two groups on one side has no single group to move to: Compress skips the master.
        const problems = compress ? groupProblems(groups) : [];
        if (problems.length) ctx.warn('groupProblems', `${m.name} not compressed: ${problems.map((p) => `${p.glyph} is in ${p.groups.map(groupName).join(' and ')}`).join('; ')}. Put each glyph in one group per side first`);
        // Clean Up: a record on a deleted glyph or an empty or missing group can never apply.
        for (const [l, r] of records()) if (!live(l) || !live(r)) { drop(l, r); removed++; }
        if (compress && !problems.length) {
          const { first: m1, second: m2 } = kerningMembership(groups);
          // Every glyph pair a record covers (a group side by its members), and their values now: null where
          // no record applies, so an explicit 0 (an exception) differs from no kerning; -0 compares as 0.
          const covered = (/** @type {string} */ l, /** @type {string} */ r) => (isGroupKey(l) ? groups[l] : [l]).flatMap((/** @type {string} */ a) => (isGroupKey(r) ? groups[r] : [r]).map((/** @type {string} */ b) => [a, b]));
          const values = (/** @type {string[][]} */ pairs) => pairs.map(([a, b]) => { const w = explainPair(kerning, groups, a, b).winner; return w ? Number(w.value) + 0 : null; });
          const same = (/** @type {(number | null)[]} */ x, /** @type {(number | null)[]} */ y) => x.every((v, i) => v === y[i]);
          for (const [l, r] of records()) {
            if (isGroupKey(l) && isGroupKey(r)) continue;
            const raw = kerning[l]?.[r];
            if (raw === undefined) continue;
            const v = raw + 0;
            const pairs = covered(l, r), before = values(pairs);
            // Widen one glyph side to its group, the first side first (T m, then @T m, then @T @n).
            const g1 = !isGroupKey(l) ? m1.get(l)?.[0] : undefined, g2 = !isGroupKey(r) ? m2.get(r)?.[0] : undefined;
            const [nl, nr] = g1 ? [g1, r] : g2 ? [l, g2] : [l, r];
            // The other pairs the wider record would cover: one may take the value only if no record gave it one.
            const others = nl !== l || nr !== r ? covered(nl, nr).filter((/** @type {string[]} */ [a, b]) => !pairs.some((/** @type {string[]} */ [x, y]) => x === a && y === b)) : [];
            const othersBefore = values(others), othersFree = others.map((/** @type {string[]} */ [a, b]) => !explainPair(kerning, groups, a, b).winner);
            // Not a real exception: without it every pair it covers already gets the same value.
            drop(l, r);
            if (same(values(pairs), before)) { redundant++; continue; }
            // Move it there when the pairs it covered keep their values and no other pair loses a value a record
            // gave it; pairs with no record take the value, which is what Compress is for.
            if ((nl !== l || nr !== r) && kerning[nl]?.[nr] === undefined) {
              (kerning[nl] ??= {})[nr] = v;
              const after = values(others);
              if (same(values(pairs), before) && after.every((/** @type {number | null} */ x, /** @type {number} */ i) => othersFree[i] || x === othersBefore[i])) { moved++; continue; }
              drop(nl, nr);
            }
            (kerning[l] ??= {})[r] = v;
          }
        }
        if (removed || moved || redundant) changed.set(m.id, { ...m, kerning });
        report[m.name] = { removed, moved, redundant, ...(problems.length ? { problems } : {}) };
      }
      replaceMasters(font, changed);
      return { masters: report };
    },
  });

  registry.define({
    name: 'setKerningGroup',
    namespace: 'kerning',
    scope: 'font',
    summary: 'Put glyphs in a kerning group on one side, in every master: side "right" is the group used when the glyph comes first in a pair (public.kern1), "left" when it comes second (public.kern2). The glyphs leave any other group on that side; group null takes them out. Stops when the masters\' memberships of the groups it touches differ.',
    args: {
      type: 'object',
      properties: {
        glyphs: { type: 'array', items: { type: 'string' }, minItems: 1, description: 'Glyph names' },
        side: { type: 'string', enum: ['left', 'right'], description: 'right: the group for pairs where the glyph is first; left: where it is second' },
        group: { type: ['string', 'null'], description: 'The group name, such as V; null takes the glyphs out of their group on that side' },
      },
      required: ['glyphs', 'side', 'group'],
      additionalProperties: false,
    },
    effects: { idempotent: true },
    masters: 'all',
    example: { glyphs: ['W'], side: 'right', group: 'W' },
    run(font, { glyphs, side: s, group }, ctx) {
      for (const g of glyphs) if (!glyphNamed(font, g)) ctx.fail(`no glyph ${g}`);
      const prefix = s === 'right' ? KERN1 : KERN2;
      const target = group == null ? null : groupKey(group, s);
      // The groups this edit touches: the target and every group a glyph leaves.
      const touched = new Set(target ? [target] : []);
      for (const m of font.masters) for (const [k, list] of Object.entries(m.groups ?? {})) if (k.startsWith(prefix) && glyphs.some((g) => list?.includes(g))) touched.add(k);
      const sig = (m) => [...touched].sort().map((k) => `${k}=${[...(m.groups?.[k] ?? [])].sort().join(',')}`).join(' ');
      const sigs = font.masters.map((m) => [m.name, sig(m)]);
      if (new Set(sigs.map(([, x]) => x)).size > 1) {
        ctx.fail(`the masters' kerning groups differ, so changing them in every master would not keep them in step: ${sigs.map(([n, x]) => `${n}: ${x || 'none'}`).join('; ')}. Make the groups the same first`);
      }
      const changed = new Map();
      const left = [];
      for (const m of font.masters) {
        const groups = { ...(m.groups ?? {}) };
        for (const [k, list] of Object.entries(groups)) {
          if (!k.startsWith(prefix) || k === target || !glyphs.some((g) => list?.includes(g))) continue;
          const rest = list.filter((g) => !glyphs.includes(g));
          const referenced = font.masters.some((mm) => k in (mm.kerning ?? {}) || Object.values(mm.kerning ?? {}).some((row) => k in (row ?? {})));
          if (rest.length || referenced) groups[k] = rest; else delete groups[k];
          if (m === font.masters[0]) left.push(groupName(k));
          if (!rest.length && referenced && m === font.masters[0]) ctx.warn('emptyGroup', `kerning group ${groupName(k)} (${k}) is now empty; its kerning values stay until you delete them`);
        }
        if (target) groups[target] = [...(groups[target] ?? []).filter((g) => !glyphs.includes(g)), ...glyphs];
        changed.set(m.id, { ...m, groups });
      }
      replaceMasters(font, changed);
      return { glyphs, side: s, group, left };
    },
  });
}
