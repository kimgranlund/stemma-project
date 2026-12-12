// The Recipes pane: type recipes such as U+dieresiscomb+acutecomb=Udieresisacute,
// see each one classified (ready, or what blocks it) and a ready one drawn in
// the master in view, its marks on the anchors they attach by, before anything
// is built. Build makes the ready ones as one edit through the recipes tool
// (src/agent/recipes.js), so it has an undo step and a CLI spelling.

import { escapeHtml } from '../../core/html.js';
import { componentPaths } from '../../core/model.js';
import { pathToD } from '../../core/svgpath.js';
import { resolveLayerBindings } from '../../core/bindings.js';
import { planRecipes } from '../../agent/recipes.js';

/**
 * A ready plan drawn in one master, without changing the font: the components
 * the build would place, resolved on their anchors exactly as the build
 * resolves them. Returns { width, d, box: [xMin, yMin, xMax, yMax] } or null.
 */
export function recipePreview(font, plan, masterId) {
  if (plan.status !== 'ready' || !font.glyphs[plan.ingredients[0].glyph]?.layers[masterId]) return null;
  const components = plan.ingredients.map((ing, i) => ({
    id: `c${i + 1}`, base: ing.glyph, transform: [1, 0, 0, 1, 0, 0],
    bind: i === 0 ? { mode: 'live', width: true } : { mode: 'live', anchor: ing.anchor },
  }));
  const host = { glyph: plan.target, masterId, width: 0, paths: [], components, anchors: [] };
  const { layer } = resolveLayerBindings(host, font);
  const paths = componentPaths(layer, font);
  const pts = paths.flatMap((p) => p.points);
  const xs = [0, layer.width, ...pts.map((p) => p.x)], ys = [0, ...pts.map((p) => p.y)];
  return { width: layer.width, d: paths.map(pathToD).join(''), box: [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)] };
}

const STATUS_TEXT = {
  ready: 'Ready', invalid: 'Not a recipe', cycle: 'Loop', missing: 'Missing glyph', empty: 'Empty glyph',
  dotless: 'Needs a dotless base', missingAnchor: 'Missing anchor', ambiguous: 'Ambiguous anchor', custom: 'Has its own drawing', duplicate: 'Built twice',
};

/** The pane's list for some recipe lines in one master. Pure, so tests can read it without a DOM. */
export function recipesHtml(font, text, masterId) {
  const lines = String(text).split(/\n|,/).map((l) => l.trim()).filter(Boolean);
  if (!lines.length) return '<p class="muted small">One recipe per line, ingredients then the glyph to build: <code>U+dieresiscomb=Udieresis</code>. Name an anchor with @, as in <code>c+cedillacomb@bottom=ccedilla</code>.</p>';
  const plans = planRecipes(font, lines);
  // Two lines that build the same glyph can't both be built.
  const seen = new Map();
  for (const p of plans) if (p.target) seen.set(p.target, (seen.get(p.target) ?? 0) + 1);
  for (const p of plans) if (p.status === 'ready' && seen.get(p.target) > 1) { p.status = 'duplicate'; p.problems = [{ status: 'duplicate', detail: `${p.target} is built by more than one line; keep one` }]; }
  const items = plans.map((p) => {
    const view = recipePreview(font, p, masterId);
    let svg = '';
    if (view) {
      const [x0, y0, x1, y1] = view.box, pad = 40;
      svg = `<svg class="recipe-preview" viewBox="${x0 - pad} ${-(y1 + pad)} ${x1 - x0 + 2 * pad} ${y1 - y0 + 2 * pad}" role="img" aria-label="${escapeHtml(p.target)} preview"><g transform="scale(1 -1)">` +
        `<line class="recipe-baseline" x1="${x0 - pad}" y1="0" x2="${x1 + pad}" y2="0"/><path d="${view.d}"/></g></svg>`;
    }
    const why = p.problems.map((q) => `<li>${escapeHtml(q.detail)}</li>`).join('');
    return `<li class="recipe ${p.status === 'ready' ? 'ready' : 'blocked'}"><div><code>${escapeHtml(p.recipe)}</code> <span class="recipe-status">${escapeHtml(STATUS_TEXT[p.status] ?? p.status)}</span></div>${svg}${why ? `<ul class="plain small muted">${why}</ul>` : ''}</li>`;
  }).join('');
  const ready = plans.filter((p) => p.status === 'ready').length;
  return `<ul class="plain small recipes">${items}</ul><p class="small muted">${ready} of ${plans.length} ready.</p>` +
    `<button type="button" data-build${ready ? '' : ' disabled'}>Build ${ready} ready</button>`;
}

let draft = ''; // what was typed survives closing the pane

/** @type {import('./index.js').Panel} */
export default {
  id: 'recipes',
  label: 'Recipes',
  icon: '⊕',
  title: 'Recipes: preview accented letters built from components on anchors',
  mount(el, { session, ui }) {
    el.innerHTML = '<textarea class="recipe-input" rows="4" spellcheck="false" aria-label="Recipes, one per line" placeholder="U+dieresiscomb=Udieresis"></textarea><div class="recipe-list"></div>';
    const input = el.querySelector('textarea'), list = /** @type {HTMLElement} */ (el.querySelector('.recipe-list'));
    input.value = draft;
    let current = null;
    const draw = () => {
      list.innerHTML = recipesHtml(current.font, input.value, current.master);
      const b = /** @type {HTMLButtonElement | null} */ (list.querySelector('[data-build]'));
      if (b) b.onclick = () => {
        try { session.tools.recipes(input.value.split(/\n|,/).map((l) => l.trim()).filter(Boolean), { build: true }); } catch (err) {
          list.insertAdjacentHTML('beforeend', `<p class="small recipe-error">${escapeHtml(err?.message ?? String(err))}</p>`);
        }
      };
    };
    input.oninput = () => { draft = input.value; draw(); };
    return ui.effect(() => ({ font: ui.font(), master: ui.master() }), (v) => { current = v; draw(); });
  },
};
