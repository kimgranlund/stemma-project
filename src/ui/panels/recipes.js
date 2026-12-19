// The Recipes pane: type recipes such as U+dieresiscomb+acutecomb=Udieresisacute,
// see each one classified (ready, or what blocks it) and a ready one drawn in
// the master in view, its marks on the anchors they attach by, before anything
// is built. Build makes the ready ones as one edit through the recipes tool
// (src/agent/recipes.js), so it has an undo step and a CLI spelling.

import { createMemo, createSignal } from '../../vendor/solid/solid-js/solid.js';
import { componentPaths, masterOfTarget } from '../../core/model.js';
import { pathToD } from '../../core/svgpath.js';
import { resolveLayerBindings } from '../../core/bindings.js';
import { planRecipes } from '../../agent/recipes.js';
import { solidPanel, tpl } from './solid.js';

/** @import { Font } from '../../core/types.js' */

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

/**
 * The pane's list for some recipe lines in one master, as plain data: null when no line is typed.
 * Each item: the recipe, whether it is ready, the status in words, the build's problems, and for a
 * ready one its drawing (path data and a viewBox with the baseline). Pure, so tests read it without a DOM.
 * @param {Font} font
 * @param {string} text
 * @param {string} masterId
 */
export function recipesModel(font, text, masterId) {
  const lines = recipeLines(text);
  if (!lines.length) return null;
  const plans = planRecipes(font, lines);
  const items = plans.map((p) => {
    const view = recipePreview(font, p, masterId);
    const pad = 40;
    const drawing = view && {
      d: view.d,
      viewBox: `${view.box[0] - pad} ${-(view.box[3] + pad)} ${view.box[2] - view.box[0] + 2 * pad} ${view.box[3] - view.box[1] + 2 * pad}`,
      baseline: { x1: view.box[0] - pad, x2: view.box[2] + pad },
      label: `${p.target} preview`,
    };
    return {
      recipe: p.recipe, ready: p.status === 'ready',
      status: STATUS_TEXT[/** @type {keyof typeof STATUS_TEXT} */ (p.status)] ?? p.status,
      problems: p.problems.map((/** @type {{ detail: string }} */ q) => q.detail),
      drawing,
    };
  });
  const ready = items.filter((i) => i.ready).length;
  return { items, ready, total: items.length };
}

/** @param {string} text */
const recipeLines = (text) => String(text).split(/\n|,/).map((l) => l.trim()).filter(Boolean);

let draft = ''; // what was typed survives closing the pane

/**
 * The recipe to draw under the list: the one picked while it is ready and has a drawing, else the first that is and has.
 * A ready recipe has none where its first ingredient has no layer in the master in view. Pure.
 * @template {{ recipe: string, ready: boolean, drawing: any }} T
 * @param {T[]} items @param {string | null} picked @returns {T | null}
 */
export function previewOf(items, picked) {
  const drawn = items.filter((i) => i.ready && i.drawing);
  return drawn.find((i) => i.recipe === picked) ?? drawn[0] ?? null;
}

/** @type {import('./index.js').Panel} */
export default {
  id: 'recipes',
  label: 'Recipes',
  icon: 'flask',
  title: 'Recipes: preview accented letters built from components on anchors',
  mount: solidPanel(Pane),
};

/**
 * The pane, a Solid component.
 * @param {import('./index.js').PanelContext} ctx
 */
function Pane({ session, ui }) {
  const [text, setText] = createSignal(draft);
  // A Build error belongs to the font and master it failed in: an edit or a master switch hides it.
  const [failed, setFailed] = createSignal(/** @type {{ message: string, font: any, master: string } | null} */ (null));
  const setError = (/** @type {string | null} */ message) => setFailed(message == null ? null : { message, font: ui.font(), master: ui.master() });
  const error = () => { const f = failed(); return f && f.font === ui.font() && f.master === ui.master() ? f.message : null; };
  const model = createMemo(() => recipesModel(ui.font(), text(), masterOfTarget(ui.master())) /* recipes build in masters */);
  /** @param {InputEvent} e */
  const typed = (e) => { draft = /** @type {HTMLTextAreaElement} */ (e.currentTarget).value; setText(draft); setError(null); };
  const build = () => {
    setError(null);
    try { session.act('recipes', { recipes: recipeLines(text()), build: true }); } catch (err) { setError(err instanceof Error ? err.message : String(err)); }
  };
  /** @template T @param {T | (() => T)} x @returns {T} */
  const item = (x) => (typeof x === 'function' ? /** @type {() => T} */ (x)() : x);
  // The recipe drawn under the list: previewOf.
  const [pickedRecipe, setPickedRecipe] = createSignal(/** @type {string | null} */ (null));
  const shown = createMemo(() => {
    const items = model()?.items ?? [];
    return previewOf(items, pickedRecipe());
  });
  /** @param {any} name @param {any} [count] */
  const Head = (name, count = '') => tpl`<div class="section-head"><h3><span class="section-title">${name}</span></h3><span class="section-count">${count}</span></div>`;
  return tpl`
    <textarea class="recipe-input" rows="3" spellcheck="false" aria-label="Recipes, one per line" placeholder="U+dieresiscomb=Udieresis" value=${text} onInput=${typed}></textarea>
    <div class="recipe-list">
      <Show when=${model} fallback=${tpl`<div class="empty-state"><p>One recipe per line, ingredients then the glyph to build: <code>U+dieresiscomb=Udieresis</code>. Name an anchor with @, as in <code>c+cedillacomb@bottom=ccedilla</code>.</p></div>`}>
        ${Head('Recipes', () => `${model()?.ready ?? 0} of ${model()?.total ?? 0} ready`)}
        <ul class="plain recipes">
          <For each=${() => model()?.items ?? []}>${(x) => {
            const r = item(x);
            return tpl`<li class=${r.ready ? 'recipe ready' : 'recipe blocked'}>
              <Show when=${r.ready} fallback=${tpl`<div class="pane-row"><span class="icon icon-warning" aria-hidden="true"></span><code class="row-name" title=${r.recipe}>${r.recipe}</code><span class="row-value recipe-status">${r.status}</span></div>
                <ul class="plain recipe-problems small"><For each=${r.problems}>${(q) => tpl`<li>${item(q)}</li>`}</For></ul>`}>
                <div class="pane-row"><button type="button" class="row-pick" data-recipe=${r.recipe} aria-pressed=${() => String(shown()?.recipe === r.recipe)} title=${`Draw ${r.recipe}`} onClick=${() => setPickedRecipe(r.recipe)}><code class="row-name">${r.recipe}</code></button><span class="row-value recipe-status">${r.status}</span></div>
              </Show>
            </li>`;
          }}</For>
        </ul>
        <Show when=${shown}>
          ${Head('Preview', () => shown()?.recipe.split('=').pop() ?? '')}
          <svg class="recipe-preview" viewBox=${() => shown()?.drawing?.viewBox} role="img" aria-label=${() => shown()?.drawing?.label}><g transform="scale(1 -1)">
            <line class="recipe-baseline" x1=${() => shown()?.drawing?.baseline.x1} y1="0" x2=${() => shown()?.drawing?.baseline.x2} y2="0" /><path d=${() => shown()?.drawing?.d} />
          </g></svg>
        </Show>
        <div class="pane-actions"><button type="button" class="primary" data-build disabled=${() => !model()?.ready} onClick=${build}>${() => `Build ${model()?.ready ?? 0} ready`}</button></div>
      </Show>
      <Show when=${error}><p class="small recipe-error">${error}</p></Show>
    </div>`;
}
