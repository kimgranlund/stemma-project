// kerning namespace: setKerningPair, deleteKerningPair, transformKerning, setKerningGroup.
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

import { KERN1, KERN2, groupKey, groupName, isGroupKey, kerningMembership } from '../core/kerning.js';
import { masterById } from '../core/model.js';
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
  } else if (!font.glyphs[key]) ctx.fail(`no glyph ${key}`);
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
    summary: 'Multiply every kerning value in a master by a factor, rounded to whole units half away from zero, as a condensed or extended master needs. Groups do not change.',
    args: {
      type: 'object',
      properties: { factor: { type: 'number', exclusiveMinimum: 0 }, masters: mastersArg },
      required: ['factor'],
      additionalProperties: false,
    },
    effects: {},
    masters: 'local',
    example: { factor: 0.8, masters: ['Condensed'] },
    run(font, { factor, masters }, ctx) {
      const ms = targetMasters(font, masters, ctx);
      const changed = new Map();
      const pairs = /** @type {Record<string, number>} */ ({});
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
          kerning[l] = Object.fromEntries(Object.entries(/** @type {Record<string, number>} */ (row)).map(([r, v]) => { n++; return [r, Math.sign(v) * Math.round(Math.abs(v * factor))]; }));
        }
        changed.set(m.id, { ...m, kerning });
        pairs[m.name] = n;
      }
      replaceMasters(font, changed);
      return { factor, pairs };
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
      for (const g of glyphs) if (!font.glyphs[g]) ctx.fail(`no glyph ${g}`);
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
