// Recipes: accented letters built from components bound to anchors (issue #81).
//
// A recipe takes Glyphs' form: "U+dieresiscomb+acutecomb=Udieresisacute",
// ingredients left of =, the glyph to build on the right. An ingredient may
// name its anchor (Stemma's own spelling), "a+cedillacomb@bottom=ccedilla"; otherwise a mark attaches
// by the first of its incoming anchors (_top, _bottom ...) that something
// earlier in the recipe has. planRecipes reads the font and classifies every
// recipe before anything is built; only a ready recipe gets steps, so an
// incomplete one never counts as drawn.

import { componentClosure, masterById, glyphNamed } from '../core/model.js';
import { anchorMap } from '../core/bindings.js';
import { codePointForName } from '../core/unicode.js';
import { detachAll } from '../treatments/index.js';

/** The statuses, in the order a recipe is judged; the first that applies is its status. */
const RECIPE_STATUS = ['invalid', 'cycle', 'missing', 'empty', 'dotless', 'missingAnchor', 'ambiguous', 'custom', 'duplicate', 'ready'];

const DOTLESS = { i: 'idotless', j: 'jdotless' };

function parseRecipe(line) {
  const m = String(line).trim().match(/^(.+?)=([^=+@\s]+)$/);
  if (!m) return null;
  const ingredients = m[1].split('+').map((s) => s.trim()).filter(Boolean).map((s) => {
    const [glyph, anchor] = s.split('@');
    return anchor ? { glyph, anchor } : { glyph };
  });
  return ingredients.length >= 2 ? { target: m[2], ingredients } : null;
}

const hasInk = (layer) => !!(layer && (layer.paths.length || layer.components?.length));

/** The anchor a mark attaches by, given what is placed before it in this master; or a problem. */
function attachment(font, mid, earlier, ing) {
  const layer = font.glyphs[ing.glyph].layers[mid];
  const incoming = anchorMap(layer);
  const names = ing.anchor ? [ing.anchor] : [...incoming.keys()].filter((n) => n.startsWith('_')).map((n) => n.slice(1));
  if (!names.length) return { problem: 'missingAnchor', detail: `${ing.glyph} has no incoming anchor (_top, _bottom ...)` };
  for (const name of names) {
    if (incoming.get('_' + name) === null) return { problem: 'ambiguous', detail: `${ing.glyph} has two _${name} anchors` };
    if (!incoming.has('_' + name)) continue;
    for (let k = earlier.length - 1; k >= 0; k--) {
      const out = anchorMap(font.glyphs[earlier[k]].layers[mid]);
      if (!out.has(name)) continue;
      if (out.get(name) === null) return { problem: 'ambiguous', detail: `${earlier[k]} has two ${name} anchors` };
      return { anchor: name };
    }
  }
  return { problem: 'missingAnchor', detail: `nothing before ${ing.glyph} has a ${names.map((n) => n).join(' or ')} anchor` };
}

/** Classify one recipe; returns { recipe, target, status, problems: [{ status, glyph, master, detail }], anchors, steps? }. */
function planRecipe(font, line, { replace = false } = {}) {
  const r = parseRecipe(line);
  if (!r) return { recipe: line, status: 'invalid', problems: [{ status: 'invalid', detail: 'write a recipe as base+mark+mark=target, such as U+dieresiscomb=Udieresis' }] };
  const problems = [];
  const add = (status, glyph, master, detail) => problems.push({ status, glyph, ...(master ? { master } : {}), detail });
  const names = r.ingredients.map((i) => i.glyph);
  if (names.includes(r.target) || names.some((n) => font.glyphs[n] && componentClosure(font, n).has(r.target))) add('cycle', r.target, null, `${r.target} would contain itself`);
  for (const n of names) if (!glyphNamed(font, n)) add('missing', n, null, /comb$/.test(n) ? `no glyph ${n}; it can be a combining slot (category Mark, advance 0) once it is drawn` : `no glyph ${n}`);
  const mids = font.masters.map((m) => m.id);
  const mname = (mid) => masterById(font, mid)?.name ?? mid;
  if (!problems.length) {
    for (const n of names) for (const mid of mids) if (!hasInk(font.glyphs[n].layers[mid])) add('empty', n, mname(mid), `${n} draws nothing in ${mname(mid)}`);
  }
  const base = names[0];
  const anchors = r.ingredients.map(() => null);
  if (!problems.length) {
    for (const mid of mids) {
      for (let i = 1; i < r.ingredients.length; i++) {
        const a = attachment(font, mid, names.slice(0, i), r.ingredients[i]);
        if (a.problem) { add(a.problem, r.ingredients[i].glyph, mname(mid), a.detail); continue; }
        if (anchors[i] && anchors[i] !== a.anchor) add('ambiguous', r.ingredients[i].glyph, mname(mid), `${r.ingredients[i].glyph} attaches by ${anchors[i]} in one master and ${a.anchor} in another`);
        anchors[i] = a.anchor;
      }
    }
    if (DOTLESS[base] && anchors.includes('top')) add('dotless', base, null, `a mark above ${base} replaces its dot; build it on ${DOTLESS[base]}`);
  }
  const existing = glyphNamed(font, r.target);
  if (existing && !replace && !problems.length) {
    const same = Object.values(existing.layers).every((l) => !l.paths.length && JSON.stringify((l.components ?? []).map((c) => c.base)) === JSON.stringify(names));
    const empty = Object.values(existing.layers).every((l) => !hasInk(l));
    if (!same && !empty) add('custom', r.target, null, `${r.target} has its own drawing; pass replace to rebuild it from the recipe`);
  }
  const rank = (s) => RECIPE_STATUS.indexOf(s);
  const status = problems.length ? problems.map((p) => p.status).sort((a, b) => rank(a) - rank(b))[0] : 'ready';
  const out = { recipe: line, target: r.target, ingredients: r.ingredients.map((ing, i) => ({ glyph: ing.glyph, ...(anchors[i] ? { anchor: anchors[i] } : {}) })), status, problems };
  if (status === 'ready') {
    const steps = [];
    if (!existing) {
      const cp = codePointForName(r.target);
      steps.push({ op: 'createGlyph', args: { glyph: r.target, ...(cp != null ? { unicodes: [cp] } : {}) } });
    } else {
      // Paths and components run in every master, so one master's ids name them all.
      const first = Object.values(existing.layers)[0];
      steps.push(...detachAll(existing));
      for (const p of first.paths) steps.push({ op: 'deletePath', glyph: r.target, args: { path: p.id } });
      for (const c of first.components ?? []) steps.push({ op: 'deleteComponent', glyph: r.target, args: { id: c.id } });
    }
    steps.push({ op: 'addComponent', glyph: r.target, args: { base, useWidth: true, live: true } });
    for (let i = 1; i < r.ingredients.length; i++) steps.push({ op: 'addComponent', glyph: r.target, args: { base: names[i], anchor: anchors[i] } });
    out.steps = steps;
  }
  return out;
}

export function planRecipes(font, lines, opts) {
  const plans = (Array.isArray(lines) ? lines : [lines]).map((l) => planRecipe(font, l, opts));
  // Two lines that build the same glyph can't both be built: neither is ready.
  const count = new Map();
  for (const p of plans) if (p.target) count.set(p.target, (count.get(p.target) ?? 0) + 1);
  for (const p of plans) {
    if (p.status !== 'ready' || count.get(p.target) < 2) continue;
    p.status = 'duplicate';
    p.problems = [{ status: 'duplicate', detail: `${p.target} is built by more than one line; keep one` }];
    delete p.steps;
  }
  return plans;
}
