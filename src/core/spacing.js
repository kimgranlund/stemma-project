// Spacing links: a sidebearing that follows another glyph's (Glyphs calls these metrics keys).
//
//   glyph.metricsKeys = { left: rule, right: rule }   shared by every master (glif lib com.stemma.metricsKeys)
//   layer.metricsKeys = { left: rule }                 one master's own, over the shared rule (com.stemma.masterMetricsKeys)
//
//   rule = { glyph: <glyph id>, side: 'left' | 'right', factor = 1, offset = 0 }   target = factor * source + offset
//        | { value: 60 }                                                           a fixed target
//
// The source side defaults to the field's own side; the opposite side of the glyph
// itself is allowed (O right = O left mirrors it). References are read in the same
// master. A rule is stored apart from the number it produces: the sidebearing only
// changes when a refresh applies it (setSidebearings steps, src/agent/session.js),
// so the resolver here is read-only.

import { layerMetrics, settingsOf, glyphNamed } from './model.js';
/** @import { Glyph, Font, SpacingRule } from './types.js' */

/** @typedef {'left' | 'right'} Side */
/** A field's value once refreshed, and why it has none. @typedef {{ value: number | null, reason: string | null, chain: string[], cycle?: boolean }} Target */

/** @type {Side[]} */
export const SPACING_SIDES = ['left', 'right'];
const EPS = 1e-6;

/** The rule in force for one field: { rule, scope: 'master' | 'shared' | null, overridden }.
 * @param {Glyph} glyph
 * @param {string} masterId
 * @param {Side} side
 * @returns {{ rule: SpacingRule | null, scope: 'master' | 'shared' | null, overridden: boolean }}
 */
function fieldRule(glyph, masterId, side) {
  const local = glyph.layers?.[masterId]?.metricsKeys?.[side];
  const shared = glyph.metricsKeys?.[side];
  if (local) return { rule: local, scope: 'master', overridden: !!shared };
  if (shared) return { rule: shared, scope: 'shared', overridden: false };
  return { rule: null, scope: null, overridden: false };
}

/**
 * A rule's arithmetic checked: a problem string, or null.
 * @param {any} rule
 * @returns {string | null}
 */
export function ruleProblem(rule) {
  if (!rule || typeof rule !== 'object') return 'a rule is { glyph, side, factor, offset } or { value }';
  if ('value' in rule) return Number.isFinite(Number(rule.value)) ? null : `value ${rule.value} is not a finite number`;
  if (typeof rule.glyph !== 'string') return 'a linked rule names its source glyph';
  if (rule.side !== undefined && !SPACING_SIDES.includes(rule.side)) return `side is left or right, not ${rule.side}`;
  for (const k of ['factor', 'offset']) if (rule[k] !== undefined && !Number.isFinite(Number(rule[k]))) return `${k} ${rule[k]} is not a finite number`;
  if (rule.factor !== undefined && Number(rule.factor) === 0) return 'a factor of 0 ignores the source; use a fixed value instead';
  return null;
}

/**
 * Resolve every spacing link of one master. Returns
 *   { fields: [{ glyph, side, rule, scope, overridden, actual, target, status, reason, chain }], order }
 * status: 'ok' (the sidebearing matches), 'stale' (a refresh would change it) or 'unresolved'
 * (missing source, a cycle, bad arithmetic, nothing drawn). target is rounded to the font's
 * rounding grid when rounding is on; chain is the fields it reads, nearest first
 * (['H/left']); order lists the fields so that each comes after the fields it reads.
 * @param {Font} font
 * @param {string} masterId
 */
export function resolveSpacing(font, masterId) {
  const byId = new Map(Object.values(font.glyphs).map((g) => [g.id, g.name]));
  const { rounding } = settingsOf(font).font;
  /** @param {number} v */
  const snap = (v) => (rounding.enabled ? Math.round(v / rounding.grid) * rounding.grid : v);
  /** @type {Map<string, number | null>} */
  const actualOf = new Map();
  /** @param {string} name @param {Side} side @returns {number | null} */
  const actual = (name, side) => {
    const k = `${name}/${side}`;
    if (!actualOf.has(k)) {
      const layer = glyphNamed(font, name)?.layers[masterId];
      const m = layer ? layerMetrics(layer, font) : null;
      actualOf.set(k, m ? m[side] : null);
    }
    return actualOf.get(k) ?? null;
  };
  /** @type {Map<string, Target>} */
  const memo = new Map();
  const visiting = new Set();
  /** @type {string[]} */
  const order = [];
  /**
   * The value a field will have once refreshed: { value, reason, chain }.
   * @param {string} name
   * @param {Side} side
   * @returns {Target}
   */
  function target(name, side) {
    const k = `${name}/${side}`;
    const known = memo.get(k);
    if (known) return known;
    if (visiting.has(k)) return { value: null, reason: `cycle through ${k}`, chain: [], cycle: true };
    const g = glyphNamed(font, name);
    const { rule } = g ? fieldRule(g, masterId, side) : { rule: null };
    /** @type {Target} */
    let out;
    if (!rule) {
      const a = actual(name, side);
      out = a == null ? { value: null, reason: `${name} draws nothing in this master`, chain: [] } : { value: a, reason: null, chain: [] };
      memo.set(k, out);
      return out;
    }
    visiting.add(k);
    const problem = ruleProblem(rule);
    if (problem) out = { value: null, reason: problem, chain: [] };
    else if ('value' in rule) out = { value: snap(Number(rule.value)), reason: null, chain: [] };
    else if (!('glyph' in rule)) out = { value: null, reason: 'a linked rule names its source glyph', chain: [] };
    else {
      const src = byId.get(rule.glyph);
      const srcSide = rule.side ?? side;
      if (!src) out = { value: null, reason: `its source glyph (${rule.glyph}) no longer exists`, chain: [] };
      else if (src === name && srcSide === side) out = { value: null, reason: 'a side cannot follow itself', chain: [], cycle: true };
      else {
        const t = target(src, srcSide);
        const chain = [`${src}/${srcSide}`, ...t.chain];
        if (t.value == null) out = { value: null, reason: t.cycle ? `cycle: ${[k, ...chain].join(' → ')}` : `${src}/${srcSide}: ${t.reason}`, chain, cycle: t.cycle };
        else {
          const v = Number(rule.factor ?? 1) * t.value + Number(rule.offset ?? 0);
          out = Number.isFinite(v) ? { value: snap(v), reason: null, chain } : { value: null, reason: 'the arithmetic gives no finite number', chain };
        }
      }
    }
    visiting.delete(k);
    memo.set(k, out);
    order.push(k);
    return out;
  }
  /** @type {{ glyph: string, side: Side, rule: SpacingRule | null, scope: 'master' | 'shared' | null, overridden: boolean, actual: number | null, target: number | null, status: 'ok' | 'stale' | 'unresolved', reason: string | null, chain: string[] }[]} */
  const fields = [];
  for (const [name, g] of Object.entries(font.glyphs)) {
    if (!g.layers[masterId]) continue;
    for (const side of SPACING_SIDES) {
      const { rule, scope, overridden } = fieldRule(g, masterId, side);
      if (!rule) continue;
      const t = target(name, side);
      const a = actual(name, side);
      const status = t.value == null || a == null ? 'unresolved' : Math.abs(t.value - a) > EPS ? 'stale' : 'ok';
      fields.push({ glyph: name, side, rule: printRule(rule, byId), scope, overridden, actual: a, target: t.value, status, reason: t.value == null ? t.reason : a == null ? `${name} draws nothing in this master` : null, chain: t.chain });
    }
  }
  return { fields, order: order.filter((k) => fields.some((f) => `${f.glyph}/${f.side}` === k)) };
}

/**
 * A rule with its source glyph by name, for people and the agent.
 * @param {SpacingRule | null} rule
 * @param {Map<string | undefined, string>} byId
 * @returns {SpacingRule | null}
 */
function printRule(rule, byId) {
  if (!rule || 'value' in rule) return rule;
  return { ...rule, glyph: byId.get(rule.glyph) ?? rule.glyph };
}

/**
 * The setSidebearings steps that bring stale fields to their targets, one step per glyph
 * and master, in dependency order: { steps, blocked }. blocked lists the unresolved fields;
 * when there are any, steps is empty, so a refresh changes all or nothing.
 * @param {Font} font
 * @param {string[]} masterIds
 * @param {{ glyphs?: string[] | null }} [options]
 */
export function refreshSteps(font, masterIds, { glyphs = null } = {}) {
  /** @type {{ op: string, glyph: string, master: string, args: Partial<Record<Side, number | null>> }[]} */
  const steps = [];
  /** @type {{ master: string, glyph: string, side: Side, reason: string | null }[]} */
  const blocked = [];
  for (const mid of masterIds) {
    const { fields, order } = resolveSpacing(font, mid);
    const inScope = fields.filter((f) => !glyphs || glyphs.includes(f.glyph));
    for (const f of inScope) if (f.status === 'unresolved') blocked.push({ master: mid, glyph: f.glyph, side: f.side, reason: f.reason });
    const stale = new Map(inScope.filter((f) => f.status === 'stale').map((f) => [`${f.glyph}/${f.side}`, f]));
    /** @type {Map<string, Partial<Record<Side, number | null>>>} */
    const byGlyph = new Map();
    for (const k of order) {
      const f = stale.get(k);
      if (!f) continue;
      const args = byGlyph.get(f.glyph) ?? {};
      byGlyph.set(f.glyph, args);
      args[f.side] = f.target;
    }
    for (const [glyph, args] of byGlyph) steps.push({ op: 'setSidebearings', glyph, master: mid, args });
  }
  return blocked.length ? { steps: [], blocked } : { steps, blocked };
}
