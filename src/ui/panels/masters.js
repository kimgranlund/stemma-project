// The Masters pane: the font's masters, axes and named instances, and which
// glyphs are out of step with the default master. Written as a Solid
// component (docs/design/code-rubric.md, section P). Every change goes
// through session.tools.edit as a master or designspace op, so it is one undo
// step with a CLI spelling (docs/design/masters-and-axes.md). A structural
// repair in one master (scope "this", docs/design/agent-tool-api.md, 2026-12-12) leaves glyphs
// out of step until the other masters follow; this pane lists them, and a
// click opens the glyph in that master.

import { render } from '../../vendor/solid/web/web.js';
import { For, Show, createMemo, createSignal } from '../../vendor/solid/solid-js/solid.js';
import { axesOf, axisMap, designToUser, instanceLocation, designspaceProblems, tagAdvice, rangeAdvice } from '../../core/designspace.js';
import { defaultMasterOf } from '../../core/model.js';
import { checkCompatibility } from '../../core/checks.js';

/** Shown glyph names per master before "and N more". */
const LIST_LIMIT = 12;

const fmt = (v) => (Number.isFinite(v) ? String(Math.round(v * 100) / 100) : String(v));

// Glyph records are copy on write, so a glyph object that has not changed keeps its answer.
const compatCache = new WeakMap();

/** The masters whose layer of this glyph is out of step with the default master's (or missing). */
function glyphOutOfStep(glyph, refId, masterIds, key) {
  const hit = compatCache.get(glyph);
  if (hit?.key === key) return hit.out;
  const out = { incompatible: [], missing: [] };
  const ref = glyph.layers[refId];
  for (const mid of masterIds) {
    if (mid === refId) continue;
    const layer = glyph.layers[mid];
    if (!layer) { if (ref) out.missing.push(mid); continue; }
    // A glyph with no default-master layer has nothing to compare against; the Problems tab reports it.
    if (!ref) continue;
    if (checkCompatibility({ [refId]: ref, [mid]: layer }).length) out.incompatible.push(mid);
  }
  compatCache.set(glyph, { key, out });
  return out;
}

/**
 * The pane's content as plain data. Pure, so tests can read it without a DOM.
 * Master locations are design coordinates, with the user value beside them where
 * an axis map makes the two differ; instance locations are user coordinates.
 * The master in view is not part of it, so switching masters does not rescan the glyphs.
 * @param {any} font
 */
export function mastersModel(font) {
  const axes = axesOf(font);
  const def = defaultMasterOf(font);
  const ids = font.masters.map((m) => m.id);
  const key = `${def.id}|${ids.join(',')}`;
  const outOfStep = new Map(ids.map((id) => [id, { incompatible: [], missing: [] }]));
  for (const [name, glyph] of Object.entries(font.glyphs)) {
    const r = glyphOutOfStep(glyph, def.id, ids, key);
    for (const mid of r.incompatible) outOfStep.get(mid).incompatible.push(name);
    for (const mid of r.missing) outOfStep.get(mid).missing.push(name);
  }
  const masters = font.masters.map((m) => ({
    id: m.id,
    name: m.name,
    isDefault: m.id === def.id,
    location: axes.map((a) => {
      const design = m.location?.[a.tag];
      const user = design == null ? null : designToUser(a, design);
      return { tag: a.tag, design: design ?? null, user, mapped: user != null && Math.abs(user - design) > 1e-9 };
    }),
    ...outOfStep.get(m.id),
  }));
  const axisRows = axes.map((a) => ({
    id: a.id, tag: a.tag, name: a.name, minimum: a.minimum, default: a.default, maximum: a.maximum,
    hidden: !!a.hidden,
    map: axisMap(a).length > 2 || axisMap(a).some(([u, d]) => u !== d) ? axisMap(a) : [],
    advice: [tagAdvice(a.tag), rangeAdvice(a)].filter(Boolean),
  }));
  const instances = (font.designspace?.instances ?? []).map((inst) => {
    const linked = inst.linkedMaster ? font.masters.find((m) => m.id === inst.linkedMaster) : null;
    if (inst.unsupported) return { id: inst.id, styleName: inst.styleName, unsupported: true, linkedMaster: null, location: [] };
    const loc = instanceLocation(font, inst, axes);
    return {
      id: inst.id, styleName: inst.styleName, familyName: inst.familyName ?? null, unsupported: false,
      linkedMaster: linked ? { id: linked.id, name: linked.name } : null,
      location: axes.map((a) => ({ tag: a.tag, user: designToUser(a, loc[a.tag]) })),
    };
  });
  return { masters, axes: axisRows, instances, problems: designspaceProblems(font), defaultMaster: def.id };
}

/** "wght 400 · wdth 100" in the given space; for design, the user value follows in brackets where a map makes them differ. */
export const locationText = (loc, key = 'design') => loc
  .filter((c) => c[key] != null)
  .map((c) => (key === 'design' && c.mapped ? `${c.tag} ${fmt(c.design)} (user ${fmt(c.user)})` : `${c.tag} ${fmt(c[key])}`))
  .join(' · ') || 'no axes';

/** An op's error for the pane: its first line, without the example the agent gets. */
export const shortError = (message) => String(message).split('\n')[0];

/** A short line on the glyphs a master holds out of step, or null. */
export function outOfStepText(m) {
  const parts = [];
  if (m.incompatible.length) parts.push(`${m.incompatible.length} glyph${m.incompatible.length === 1 ? '' : 's'} out of step with the default master`);
  if (m.missing.length) parts.push(`${m.missing.length} with no layer`);
  return parts.length ? parts.join(', ') : null;
}

/** A name not yet taken by a master, from a base such as "Bold copy". */
export function freeMasterName(font, base) {
  const taken = new Set(font.masters.map((m) => m.name));
  if (!taken.has(base)) return base;
  for (let n = 2; ; n++) if (!taken.has(`${base} ${n}`)) return `${base} ${n}`;
}

/** Numbers from a form's fields named `${prefix}${tag}`, leaving out the empty ones. */
function numbersFrom(form, prefix) {
  const out = {};
  for (const el of form.querySelectorAll(`input[name^="${prefix}"]`)) {
    if (el.value.trim() === '') continue;
    const v = Number(el.value);
    if (Number.isFinite(v)) out[el.name.slice(prefix.length)] = v;
  }
  return out;
}

/** @type {import('./index.js').Panel} */
export default {
  id: 'masters',
  label: 'Masters',
  icon: '◫',
  title: 'Masters: masters, axes, instances and compatibility',
  mount(el, ctx) {
    // The html template tag builds DOM when it loads, so it loads with the pane, not with
    // the module: tests and workers import this file for mastersModel without a document.
    let stop = null, stopped = false;
    import('../../vendor/solid/html/html.js')
      .then(({ default: html }) => { if (!stopped) stop = mountPanel(html, el, ctx); })
      .catch((err) => { if (!stopped) el.textContent = `The Masters pane could not be drawn: ${err.message}`; });
    return () => { stopped = true; stop?.(); };
  },
};

const byId = (x) => x.id;
const byTag = (x) => x.tag;

/**
 * Draw the pane into el with Solid; returns dispose. Rows are keyed by id and read their
 * record through an accessor, so an edit updates a row in place: an open Edit form, focus
 * and typed values survive it.
 * @param {any} html  the Solid html tag
 * @param {HTMLElement} el
 * @param {import('./index.js').PanelContext} ctx
 */
function mountPanel(html, el, { session, ui }) {
  const tpl = html.define({ For, Show });
  function Panel() {
    const model = createMemo(() => mastersModel(ui.font()));
    const [note, setNote] = createSignal(null);
    /** Run steps as one edit and say what happened in the note line. True when it applied or waits in Decisions. */
    const run = (steps, why) => {
      try {
        const r = session.tools.edit(steps, { why });
        if (r.proposal) setNote(() => ({ text: `Waiting in Decisions: ${r.reason}.`, warn: false }));
        else setNote(() => ({ text: r.warnings?.length ? r.warnings.join(' · ') : `${why}.`, warn: !!r.warnings?.length }));
        return true;
      } catch (err) { setNote(() => ({ text: shortError(err.message), warn: true })); return false; }
    };
    const unchanged = () => setNote(() => ({ text: 'Nothing changed.', warn: false }));
    const open = (glyph, master) => { session.canvas.setMaster(master); session.canvas.setGlyph(glyph); };
    const one = () => model().masters.length < 2;
    const inView = () => model().masters.find((m) => m.id === ui.master()) ?? model().masters[0];

    function MasterRow(get) {
      const names = () => [...get().incompatible, ...get().missing];
      const submit = (e) => {
        e.preventDefault();
        const m = get();
        const f = e.currentTarget;
        const name = f.elements.namedItem('name').value.trim();
        const location = numbersFrom(f, 'loc-');
        const changed = Object.fromEntries(Object.entries(location).filter(([tag, v]) => m.location.find((c) => c.tag === tag)?.design !== v));
        const args = { master: m.id };
        if (name && name !== m.name) args.name = name;
        if (Object.keys(changed).length) args.location = changed;
        if (Object.keys(args).length === 1) return unchanged();
        run([{ op: 'setMaster', args }], `Change master ${m.name}`);
      };
      const deleteTitle = () => (one() ? 'The only master cannot be deleted'
        : get().isDefault ? 'Make another master the default first' : 'Delete this master and its layers (undo brings them back)');
      return tpl`<li class="master-row" data-master-row=${() => get().id}>
        <div>
          <button type="button" class="link-btn" data-master=${() => get().id} aria-pressed=${() => String(get().id === ui.master())} onClick=${() => session.canvas.setMaster(get().id)}>${() => get().name}</button>
          <Show when=${() => get().isDefault}><span class="muted small"> default</span></Show>
        </div>
        <div class="muted small">${() => locationText(get().location)} (design)</div>
        <Show when=${() => outOfStepText(get())}>
          <div class="warn small">${() => outOfStepText(get())}</div>
          <div class="small">
            <For each=${() => names().slice(0, LIST_LIMIT)}>${(g) => tpl`<button type="button" class="link-btn" data-open-glyph=${g} aria-label=${() => `Open ${g} in ${get().name}`} onClick=${() => open(g, get().id)}>${g}</button> `}</For>
            ${() => (names().length > LIST_LIMIT ? `and ${names().length - LIST_LIMIT} more` : '')}
          </div>
        </Show>
        <details class="small">
          <summary aria-label=${() => `Edit master ${get().name}`}>Edit</summary>
          <form class="stack" onSubmit=${submit}>
            <label>Name <input name="name" value=${() => get().name} /></label>
            <For each=${() => get().location} keyed=${byTag}>${(c) => tpl`<label>${() => `${c().tag} (design)`} <input name=${() => `loc-${c().tag}`} type="number" step="any" value=${() => c().design ?? ''} /></label>`}</For>
            <div class="actions">
              <button type="submit" aria-label=${() => `Apply changes to master ${get().name}`}>Apply</button>
              <Show when=${() => !get().isDefault}>
                <button type="button" aria-label=${() => `Make ${get().name} the default master`} onClick=${() => run([{ op: 'setDefaultMaster', args: { master: get().id } }], `Make ${get().name} the default master`)}>Make default</button>
              </Show>
              <button type="button" disabled=${() => one() || get().isDefault} title=${deleteTitle} aria-label=${() => `Delete master ${get().name}`} onClick=${() => run([{ op: 'deleteMaster', args: { master: get().id } }], `Delete master ${get().name}`)}>Delete</button>
            </div>
          </form>
        </details>
      </li>`;
    }

    function AxisRow(get) {
      const submit = (e) => {
        e.preventDefault();
        const a = get();
        const f = e.currentTarget;
        const n = numbersFrom(f, 'ax-');
        const name = f.elements.namedItem('name').value.trim();
        const args = { axis: a.id };
        if (name && name !== a.name) args.name = name;
        if (n.minimum != null && n.minimum !== a.minimum) args.minimum = n.minimum;
        if (n.maximum != null && n.maximum !== a.maximum) args.maximum = n.maximum;
        if (Object.keys(args).length === 1) return unchanged();
        run([{ op: 'setAxis', args }], `Change axis ${a.tag}`);
      };
      const range = () => {
        const a = get();
        return `${fmt(a.minimum)} to ${fmt(a.maximum)}, default ${fmt(a.default)} (user)${a.map.length ? `; map ${a.map.map(([u, d]) => `${fmt(u)}→${fmt(d)}`).join(', ')} (user→design)` : ''}`;
      };
      return tpl`<li data-axis-row=${() => get().id}>
        <div><code>${() => get().tag}</code>${() => ` ${get().name}${get().hidden ? ' (hidden)' : ''}`}</div>
        <div class="muted small">${range}</div>
        <For each=${() => get().advice}>${(t) => tpl`<div class="warn small">${t}</div>`}</For>
        <details class="small">
          <summary aria-label=${() => `Edit axis ${get().name}`}>Edit</summary>
          <form class="stack" onSubmit=${submit}>
            <label>Name <input name="name" value=${() => get().name} /></label>
            <label>Minimum (user) <input name="ax-minimum" type="number" step="any" value=${() => get().minimum} /></label>
            <label>Maximum (user) <input name="ax-maximum" type="number" step="any" value=${() => get().maximum} /></label>
            <p class="muted small">The default follows the default master.</p>
            <div class="actions">
              <button type="submit" aria-label=${() => `Apply changes to axis ${get().name}`}>Apply</button>
              <button type="button" aria-label=${() => `Delete axis ${get().name}`} onClick=${() => run([{ op: 'deleteAxis', args: { axis: get().id } }], `Delete axis ${get().tag}`)}>Delete</button>
            </div>
          </form>
        </details>
      </li>`;
    }

    function InstanceRow(get) {
      const where = () => {
        const i = get();
        if (i.unsupported) return 'kept as written; not editable here';
        return i.linkedMaster ? `follows ${i.linkedMaster.name}` : `${locationText(i.location, 'user')} (user)`;
      };
      return tpl`<li data-instance-row=${() => get().id}>
        <div>${() => get().styleName}</div>
        <div class="muted small">${where}</div>
        <div class="actions small">
          <Show when=${() => get().linkedMaster}>
            <button type="button" aria-label=${() => `Unlink instance ${get().styleName}`} onClick=${() => run([{ op: 'setInstance', args: { instance: get().id, linkedMaster: null } }], `Unlink instance ${get().styleName}`)}>Unlink</button>
          </Show>
          <button type="button" aria-label=${() => `Delete instance ${get().styleName}`} onClick=${() => run([{ op: 'deleteInstance', args: { instance: get().id } }], `Delete instance ${get().styleName}`)}>Delete</button>
        </div>
      </li>`;
    }

    const addMaster = (e) => {
      e.preventDefault();
      const f = e.currentTarget;
      const from = inView();
      const name = f.elements.namedItem('name').value.trim() || freeMasterName(ui.font(), `${from.name} copy`);
      const location = numbersFrom(f, 'loc-');
      const copy = f.elements.namedItem('copy').checked ? 'outlines' : 'empty';
      if (!model().axes.length) return setNote(() => ({ text: 'Add an axis first (the agent or the CLI: addAxis), so the new master has somewhere to sit.', warn: true }));
      if (!Object.keys(location).length) return setNote(() => ({ text: `Give ${name} a location on at least one axis, where no master sits yet.`, warn: true }));
      if (run([{ op: 'addMaster', args: { name, from: from.id, copy, location } }], `Add master ${name}`)) f.reset();
    };
    const addInstance = (e) => {
      e.preventDefault();
      const f = e.currentTarget;
      const styleName = f.elements.namedItem('styleName').value.trim();
      const m = inView();
      if (!styleName) return setNote(() => ({ text: 'Give the instance a style name.', warn: true }));
      const follow = f.elements.namedItem('follow').checked;
      const location = Object.fromEntries(m.location.filter((c) => c.design != null).map((c) => [c.tag, c.design]));
      if (run([{ op: 'addInstance', args: follow ? { styleName, linkedMaster: m.id } : { styleName, location, space: 'design' } }], `Add instance ${styleName}`)) f.reset();
    };

    return tpl`
      <p class=${() => (note()?.warn ? 'warn small' : 'muted small')} role="status" aria-live="polite">${() => note()?.text ?? ''}</p>
      <h3>Masters</h3>
      <ul class="plain">
        <For each=${() => model().masters} keyed=${byId}>${MasterRow}</For>
      </ul>
      <details class="small">
        <summary>Add a master</summary>
        <form class="stack" onSubmit=${addMaster}>
          <p class="muted small">${() => `Starts from ${inView().name}, the master in view. Give it a location where no master sits.`}</p>
          <label>Name <input name="name" placeholder=${() => freeMasterName(ui.font(), `${inView().name} copy`)} /></label>
          <For each=${() => model().axes} keyed=${byId}>${(a) => tpl`<label>${() => `${a().tag} (design)`} <input name=${() => `loc-${a().tag}`} type="number" step="any" /></label>`}</For>
          <label><input name="copy" type="checkbox" checked /> Copy the outlines</label>
          <div class="actions"><button type="submit">Add master</button></div>
        </form>
      </details>
      <h3>Axes</h3>
      <Show when=${() => model().axes.length} fallback=${tpl`<p class="muted small">No axes yet. The agent or the CLI adds one (addAxis).</p>`}>
        <ul class="plain"><For each=${() => model().axes} keyed=${byId}>${AxisRow}</For></ul>
      </Show>
      <h3>Instances</h3>
      <Show when=${() => model().instances.length} fallback=${tpl`<p class="muted small">No named instances.</p>`}>
        <ul class="plain"><For each=${() => model().instances} keyed=${byId}>${InstanceRow}</For></ul>
      </Show>
      <details class="small">
        <summary>Add an instance</summary>
        <form class="stack" onSubmit=${addInstance}>
          <label>Style name <input name="styleName" /></label>
          <label><input name="follow" type="checkbox" /> Follow the master in view</label>
          <p class="muted small">${() => `At ${inView().name}'s location: ${locationText(inView().location)} (design).`}</p>
          <div class="actions"><button type="submit">Add instance</button></div>
        </form>
      </details>
      <Show when=${() => model().problems.length}>
        <h3>Problems</h3>
        <ul class="plain small"><For each=${() => model().problems}>${(p) => tpl`<li class="warn">${p}</li>`}</For></ul>
      </Show>`;
  }
  el.textContent = '';
  return render(Panel, el);
}
