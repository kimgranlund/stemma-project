// The Masters pane: the font's masters, axes and named instances, and which
// glyphs are out of step with the default master. Written as a Solid
// component (docs/design/code-rubric.md, section P). Every change goes
// through session.tools.edit as a master or designspace op, so it is one undo
// step with a CLI spelling (docs/design/masters-and-axes.md). A structural
// repair in one master (scope "this", docs/design/agent-tool-api.md, 2026-12-12) leaves glyphs
// out of step until the other masters follow; this pane lists them, and a
// click opens the glyph in that master. Its Scrub section previews the glyph
// in view at any axis location or named instance (GitHub issue #68), through
// the read-only interpolate tool, which runs in the worker pool. Its Intermediate layers section
// (Glyphs brace layers, issue #234) lists them with the glyphs that have one, adds one to the
// glyph in view, moves and deletes them, through addIntermediate, setIntermediate and deleteIntermediate.

import { render } from '../../vendor/solid/web/web.js';
import { For, Show, createMemo, createSignal, createEffect } from '../../vendor/solid/solid-js/solid.js';
import { axesOf, axisMap, designToUser, userToDesign, instanceLocation, designspaceProblems, tagAdvice, rangeAdvice } from '../../core/designspace.js';
import { defaultMasterOf, masterOfTarget } from '../../core/model.js';
import { checkCompatibility } from '../../core/checks.js';
import { inspectionInView } from '../../core/inspection.js';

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
    const location = axes.map((a) => ({ tag: a.tag, user: designToUser(a, loc[a.tag]) }));
    // An instance past an axis end is drawn at that end; say so rather than draw it silently (#68).
    // Tested on the coordinate as written: a user value before the axis map, which would clamp it.
    const outside = linked ? [] : axes.flatMap((a) => {
      const c = inst.location?.[a.tag];
      if (c == null) return [];
      const u = c.design != null ? designToUser(a, c.design) : c.user;
      const off = c.design != null ? c.design < userToDesign(a, a.minimum) - 1e-9 || c.design > userToDesign(a, a.maximum) + 1e-9 : u < a.minimum - 1e-9 || u > a.maximum + 1e-9;
      return off ? [`${a.tag} ${fmt(u)} is outside the axis (${fmt(a.minimum)} to ${fmt(a.maximum)})`] : [];
    });
    return {
      id: inst.id, styleName: inst.styleName, familyName: inst.familyName ?? null, unsupported: false,
      linkedMaster: linked ? { id: linked.id, name: linked.name } : null,
      location, ...(outside.length ? { outside: `${outside.join('; ')}; drawn at the axis end` } : {}),
    };
  });
  const holders = new Map();
  for (const [name, glyph] of Object.entries(font.glyphs)) for (const iid of Object.keys(glyph.intermediates ?? {})) {
    if (!holders.has(iid)) holders.set(iid, []);
    holders.get(iid).push(name);
  }
  const intermediates = (font.designspace?.intermediates ?? []).map((im) => {
    const m = font.masters.find((x) => x.id === im.master);
    return {
      id: im.id, name: im.name, master: { id: im.master, name: m?.name ?? im.master },
      location: axes.map((a) => {
        const design = im.location?.[a.tag] ?? m?.location?.[a.tag] ?? null;
        const user = design == null ? null : designToUser(a, design);
        return { tag: a.tag, design, user, mapped: user != null && Math.abs(user - design) > 1e-9 };
      }),
      glyphs: holders.get(im.id) ?? [],
    };
  });
  return { masters, axes: axisRows, instances, intermediates, problems: designspaceProblems(font), defaultMaster: def.id };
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

/**
 * An axis map typed in the pane, as [user, design] pairs: one pair per comma, the two numbers apart by
 * a space, ":", "=" or an arrow ("100 20, 400 80" or "100→20, 400→80"). Empty text is no map. Order and
 * steadiness are left to addAxis and setAxis, which refuse a map that does not rise and say why.
 * @param {string} text
 * @returns {{ map: [number, number][] } | { error: string }}
 */
export function parseAxisMap(text) {
  const parts = String(text ?? '').split(',').map((p) => p.trim()).filter(Boolean);
  /** @type {[number, number][]} */
  const map = [];
  for (const part of parts) {
    const nums = part.split(/\s*(?:->|→|:|=|\s)\s*/).filter(Boolean);
    const [u, d] = nums.map(Number);
    if (nums.length !== 2 || !Number.isFinite(u) || !Number.isFinite(d)) return { error: `"${part}" is not a pair: write user and design values, such as 400 80` };
    map.push([u, d]);
  }
  return { map };
}

/**
 * The addAxis or setAxis arguments from the axis form's values: with no axis, a new one (tag, name, the
 * three user values, hidden, map); with an axis, only what differs from it (its id, and name, minimum,
 * maximum or map). A missing or bad value comes back as { error } with what to fix.
 * @param {{ tag?: string, name?: string, minimum?: string, default?: string, maximum?: string, hidden?: boolean, map?: string }} values
 * @param {{ id: string, name: string, minimum: number, maximum: number, map: [number, number][] }} [axis]
 * @returns {{ op: 'addAxis' | 'setAxis', args: Record<string, any> } | { error: string } | null} null when an edit changes nothing
 */
export function axisFormArgs(values, axis) {
  const num = (/** @type {string | undefined} */ v) => (v == null || String(v).trim() === '' ? null : Number(v));
  // A field nobody typed in changes nothing, also where the file's map has a value that is not a number (#917).
  const parsed = axis && values.map === axisMapText(axis.map) ? { map: axis.map } : parseAxisMap(values.map ?? '');
  if ('error' in parsed) return parsed;
  const name = (values.name ?? '').trim();
  if (axis) {
    /** @type {Record<string, any>} */
    const args = { axis: axis.id };
    if (name && name !== axis.name) args.name = name;
    const min = num(values.minimum), max = num(values.maximum);
    if ([min, max].some((v) => v != null && !Number.isFinite(v))) return { error: 'The minimum and maximum are numbers, in user values.' };
    if (min != null && min !== axis.minimum) args.minimum = min;
    if (max != null && max !== axis.maximum) args.maximum = max;
    // The pane shows an identity map as no map, so typing one on an unmapped axis changes nothing.
    const identity = (/** @type {[number, number][]} */ m) => m.every(([u, d]) => u === d);
    const same = JSON.stringify(parsed.map) === JSON.stringify(axis.map) || (!axis.map.length && identity(parsed.map));
    if (values.map != null && !same) args.map = parsed.map;
    return Object.keys(args).length > 1 ? { op: 'setAxis', args } : null;
  }
  const tag = (values.tag ?? '').trim();
  if (!/^[A-Za-z][A-Za-z0-9]{0,3}$/.test(tag)) return { error: 'Give the axis a tag of one to four letters or digits, starting with a letter, such as wdth or HGHT.' };
  const min = num(values.minimum), def = num(values.default), max = num(values.maximum);
  if (![min, def, max].every((v) => v != null && Number.isFinite(v))) return { error: 'Give the axis a minimum, a default and a maximum, in user values.' };
  return { op: 'addAxis', args: {
    tag, ...(name ? { name } : {}), minimum: min, default: def, maximum: max,
    ...(values.hidden ? { hidden: true } : {}), ...(parsed.map.length ? { map: parsed.map } : {}),
  } };
}

/** The map of an axis as the form shows it, unrounded: "100 20, 400 80". @param {[number, number][]} map */
export const axisMapText = (map) => map.map(([u, d]) => `${u} ${d}`).join(', '); // full precision: an untouched field must parse back to the same map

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

/** The interpolate tool's spelling of a place: "wght=550,wdth=90" from { tag: user value }. */
export function scrubPlace(values) {
  return Object.entries(values).map(([tag, v]) => `${tag}=${v}`).join(',');
}

/**
 * Where each axis slider stands, in user coordinates: the value set for it, clamped to the
 * axis, or its default. Built from the current axes, so a deleted or narrowed axis never
 * leaves a stale value behind.
 */
export function scrubStart(axes, values = /** @type {Record<string, number> | null} */ (null)) {
  return Object.fromEntries(axes.map((a) => [a.tag, Math.min(a.maximum, Math.max(a.minimum, values?.[a.tag] ?? a.default))]));
}

/**
 * A preview's viewBox (y up, so the path is drawn under scale(1 -1)): the advance width
 * and the font's descender to ascender, widened to the outline where it reaches further.
 */
export function previewBox(font, place) {
  const m = defaultMasterOf(font).metrics ?? {};
  const top = Math.max(m.ascender ?? 800, place.bounds?.yMax ?? -Infinity);
  const bottom = Math.min(m.descender ?? -200, place.bounds?.yMin ?? Infinity);
  const left = Math.min(0, place.bounds?.xMin ?? 0), right = Math.max(place.width ?? 0, place.bounds?.xMax ?? 0);
  const pad = 20;
  return `${fmt(left - pad)} ${fmt(-top - pad)} ${fmt(right - left + 2 * pad)} ${fmt(top - bottom + 2 * pad)}`;
}

/** One line under a preview: its masters' weights, the advance width, and paths that collapse there. */
export function scrubText(place, collapsed = []) {
  if (place.problem) return place.problem;
  if (place.glyphs) return lineText(place);
  const w = Object.entries(place.weights ?? {}).map(([n, v]) => `${n} ${fmt(v)}`).join(' + ');
  const gone = (collapsed ?? []).filter((c) => c.endsWith(` at ${place.place}`)).map((c) => c.split(' at ')[0]);
  return `${w}; width ${fmt(place.width)}${gone.length ? `; ${gone.join(', ')} collapse${gone.length === 1 ? 's' : ''} here` : ''}${place.outside ? `; ${place.outside}` : ''}`;
}

/** One line under a line preview: its advance, kerned advance, and the glyphs that fail or sit outside. */
export function lineText(place) {
  const kern = place.kerned !== place.advance ? `; kerned ${fmt(place.kerned)}` : '';
  const failed = place.failed?.length ? `; ${place.failed.join(', ')} cannot be drawn here` : '';
  return `${place.glyphs.length} glyphs; advance ${fmt(place.advance)}${kern}${failed}${place.outside ? `; ${place.outside}` : ''}`;
}

/** A slot of the instance row: hidden by the person, failed (cannot be drawn), outside its axis, or drawn. */
export function slotState(place, hidden) {
  if (hidden) return 'hidden';
  if (place.problem) return 'failed';
  return place.outside ? 'outside' : 'drawn';
}

/** "stem/Bold/p1/n3 (50, 0)": a point the inspector names, by address and coordinates. */
export const pointText = (pt) => (pt ? `${pt.address} (${fmt(pt.x)}, ${fmt(pt.y)})` : 'nothing');

/** One line per midpoint path: its area beside both sources', or why it is left out. */
export function midpointLines(report) {
  const [a, b] = [report.reference.name, report.compare?.name];
  return [
    ...report.midpoint.paths.map((p) => ({
      warn: p.collapsed,
      text: p.closed ? `${p.path}: ${fmt(p.area)} units² at the midpoint; ${fmt(p.areas[0])} in ${a}, ${fmt(p.areas[1])} in ${b}${p.collapsed ? '. It collapses.' : ''}` : `${p.path}: open, no area`,
    })),
    ...report.midpoint.omitted.map((o) => ({ warn: true, text: `${o.path} left out: ${o.reason}` })),
  ];
}

/** @type {import('./index.js').Panel} */
export default {
  id: 'masters',
  label: 'Masters',
  icon: 'sliders-horizontal',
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
  /** A section header of the pane anatomy (docs/design/ui-components.md): its name and a muted count. @param {any} name @param {any} [count] */
  const Head = (name, count = '') => tpl`<div class="section-head"><h3><span class="section-title">${name}</span></h3><span class="section-count">${count}</span></div>`;
  const empty = (/** @type {any} */ text) => tpl`<div class="empty-state"><p>${text}</p></div>`;
  function Panel() {
    const model = createMemo(() => mastersModel(ui.font()));
    const [note, setNote] = createSignal(null);
    /** Run steps as one edit and say what happened in the note line. True when it applied or waits in Decisions. */
    const run = (steps, why) => {
      try {
        const r = session.act('edit', { steps, why });
        if (r.proposal) setNote(() => ({ text: `Waiting in Decisions: ${r.reason}.`, warn: false }));
        else setNote(() => ({ text: r.warnings?.length ? r.warnings.join(' · ') : `${why}.`, warn: !!r.warnings?.length }));
        return true;
      } catch (err) { setNote(() => ({ text: shortError(err.message), warn: true })); return false; }
    };
    const unchanged = () => setNote(() => ({ text: 'Nothing changed.', warn: false }));
    const open = (glyph, master) => { session.canvas.setMaster(master); session.canvas.setGlyph(glyph); };
    const one = () => model().masters.length < 2;
    const inView = () => model().masters.find((m) => m.id === masterOfTarget(ui.master())) ?? model().masters[0];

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
        <div class="pane-row" aria-current=${() => (get().id === masterOfTarget(ui.master()) ? 'true' : undefined)}>
          <button type="button" class="row-pick" data-master=${() => get().id} aria-pressed=${() => String(get().id === masterOfTarget(ui.master()))} title=${() => `Show the ${get().name} master`} onClick=${() => session.canvas.setMaster(get().id)}><span class="row-name">${() => get().name}</span></button>
          <Show when=${() => get().isDefault}><span class="badge" data-default-master>Default</span></Show>
          <span class="row-value" title=${() => `${locationText(get().location)} (design)`}>${() => locationText(get().location)}</span>
        </div>
        <Show when=${() => outOfStepText(get())}>
          <div class="warn small">${() => outOfStepText(get())}</div>
          <div class="small">
            <For each=${() => names().slice(0, LIST_LIMIT)}>${(g) => tpl`<button type="button" class="link-btn" data-open-glyph=${g} aria-label=${() => `Open ${g} in ${get().name}`} onClick=${() => open(g, get().id)}>${g}</button> `}</For>
            ${() => (names().length > LIST_LIMIT ? `and ${names().length - LIST_LIMIT} more` : '')}
          </div>
        </Show>
        <details>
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
        const field = (/** @type {string} */ n) => f.elements.namedItem(n)?.value;
        const r = axisFormArgs({ name: field('name'), minimum: field('ax-minimum'), maximum: field('ax-maximum'), map: field('map') }, a);
        if (!r) return unchanged();
        if ('error' in r) return setNote(() => ({ text: r.error, warn: true }));
        run([r], `Change axis ${a.tag}`);
      };
      const range = () => {
        const a = get();
        return `${fmt(a.minimum)} to ${fmt(a.maximum)}, default ${fmt(a.default)} (user)${a.map.length ? `; map ${a.map.map(([u, d]) => `${fmt(u)}→${fmt(d)}`).join(', ')} (user→design)` : ''}`;
      };
      return tpl`<li data-axis-row=${() => get().id}>
        <div class="pane-row"><code>${() => get().tag}</code><span class="row-name">${() => `${get().name}${get().hidden ? ' (hidden)' : ''}`}</span><span class="row-value">${() => `${fmt(get().minimum)}–${fmt(get().maximum)}`}</span></div>
        <div class="muted small">${range}</div>
        <For each=${() => get().advice}>${(t) => tpl`<div class="warn small">${t}</div>`}</For>
        <details>
          <summary aria-label=${() => `Edit axis ${get().name}`}>Edit</summary>
          <form class="stack" onSubmit=${submit}>
            <label>Name <input name="name" value=${() => get().name} /></label>
            <label>Minimum (user) <input name="ax-minimum" type="number" step="any" value=${() => get().minimum} /></label>
            <label>Maximum (user) <input name="ax-maximum" type="number" step="any" value=${() => get().maximum} /></label>
            <label>Map (user design, per comma) <input name="map" value=${() => axisMapText(get().map)} placeholder="100 20, 400 80, 900 200" /></label>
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
        <div class="pane-row"><span class="row-name">${() => get().styleName}</span><span class="row-value" title=${where}>${where}</span></div>
        <Show when=${() => get().outside}><div class="warn small" data-instance-outside>${() => get().outside}</div></Show>
        <div class="actions">
          <Show when=${() => get().linkedMaster}>
            <button type="button" aria-label=${() => `Unlink instance ${get().styleName}`} onClick=${() => run([{ op: 'setInstance', args: { instance: get().id, linkedMaster: null } }], `Unlink instance ${get().styleName}`)}>Unlink</button>
          </Show>
          <button type="button" aria-label=${() => `Delete instance ${get().styleName}`} onClick=${() => run([{ op: 'deleteInstance', args: { instance: get().id } }], `Delete instance ${get().styleName}`)}>Delete</button>
        </div>
      </li>`;
    }

    function IntermediateRow(get) {
      const has = () => get().glyphs.includes(ui.glyph());
      const target = () => `${get().master.id}~${get().id}`;
      // A glyph's button opens that glyph with this intermediate layer in view, on the canvas (#251).
      const openAt = (g) => { session.canvas.setGlyph(g); session.canvas.setMaster(target()); };
      const submit = (e) => {
        e.preventDefault();
        const im = get();
        const location = numbersFrom(e.currentTarget, 'iloc-');
        const changed = Object.fromEntries(Object.entries(location).filter(([tag, v]) => im.location.find((c) => c.tag === tag)?.design !== v));
        if (!Object.keys(changed).length) return unchanged();
        run([{ op: 'setIntermediate', args: { id: im.id, location: changed } }], `Move intermediate layer ${im.name}`);
      };
      return tpl`<li data-intermediate-row=${() => get().id} data-in-view=${() => String(ui.master() === target())}>
        <div class="pane-row" aria-current=${() => (ui.master() === target() ? 'true' : undefined)}><span class="row-name">${() => `${get().name} in ${get().master.name}`}</span><span class="row-value" title=${() => `${locationText(get().location)} (design)`}>${() => locationText(get().location)}</span></div>
        <div class="small">
          <For each=${() => get().glyphs.slice(0, LIST_LIMIT)}>${(g) => tpl`<button type="button" class="link-btn" data-open-glyph=${g} aria-pressed=${() => String(g === ui.glyph() && ui.master() === target())} aria-label=${() => `Open ${g} at ${get().master.name} ${get().name}`} onClick=${() => openAt(g)}>${g}</button> `}</For>
          ${() => (get().glyphs.length > LIST_LIMIT ? `and ${get().glyphs.length - LIST_LIMIT} more` : '')}
        </div>
        <details>
          <summary aria-label=${() => `Edit intermediate layer ${get().name}`}>Edit</summary>
          <form class="stack" onSubmit=${submit}>
            <For each=${() => get().location} keyed=${byTag}>${(c) => tpl`<label>${() => `${c().tag} (design)`} <input name=${() => `iloc-${c().tag}`} type="number" step="any" value=${() => c().design ?? ''} /></label>`}</For>
            <div class="actions">
              <button type="submit" aria-label=${() => `Move intermediate layer ${get().name}`}>Move</button>
              <Show when=${has}>
                <button type="button" aria-label=${() => `Delete ${ui.glyph()}'s intermediate layer ${get().name}`} onClick=${() => run([{ op: 'deleteIntermediate', args: { id: get().id, glyph: ui.glyph() } }], `Delete ${ui.glyph()}'s intermediate layer ${get().name}`)}>${() => `Delete from ${ui.glyph()}`}</button>
              </Show>
              <button type="button" aria-label=${() => `Delete intermediate layer ${get().name} from every glyph`} onClick=${() => run([{ op: 'deleteIntermediate', args: { id: get().id } }], `Delete intermediate layer ${get().name}`)}>Delete everywhere</button>
            </div>
          </form>
        </details>
      </li>`;
    }
    const addIntermediate = (e) => {
      e.preventDefault();
      const f = e.currentTarget;
      const location = numbersFrom(f, 'iloc-');
      const m = inView();
      if (!Object.keys(location).length) return setNote(() => ({ text: `Give the intermediate layer a location between the masters, or use the scrub position.`, warn: true }));
      const copy = f.elements.namedItem('copy').checked ? 'master' : 'interpolate';
      if (run([{ op: 'addIntermediate', args: { glyph: ui.glyph(), master: m.id, location, copy } }], `Add an intermediate layer to ${ui.glyph()}`)) f.reset();
    };
    /** The scrub sliders' place in design coordinates, into the add form's fields. */
    const fillFromScrub = (e) => {
      const f = e.currentTarget.form;
      for (const a of axesOf(ui.font())) {
        const field = f.elements.namedItem(`iloc-${a.tag}`);
        if (field) field.value = fmt(userToDesign(a, at()[a.tag] ?? a.default));
      }
    };

    const addAxis = (e) => {
      e.preventDefault();
      const f = e.currentTarget;
      const field = (/** @type {string} */ n) => f.elements.namedItem(n)?.value;
      const r = axisFormArgs({ tag: field('tag'), name: field('name'), minimum: field('minimum'), default: field('default'), maximum: field('maximum'), hidden: f.elements.namedItem('hidden')?.checked, map: field('map') });
      if (!r) return;
      if ('error' in r) return setNote(() => ({ text: r.error, warn: true }));
      if (run([r], `Add axis ${r.args.tag}`)) f.reset();
    };
    const addMaster = (e) => {
      e.preventDefault();
      const f = e.currentTarget;
      const from = inView();
      const name = f.elements.namedItem('name').value.trim() || freeMasterName(ui.font(), `${from.name} copy`);
      const location = numbersFrom(f, 'loc-');
      const copy = f.elements.namedItem('copy').checked ? 'outlines' : 'empty';
      if (!model().axes.length) return setNote(() => ({ text: 'Add an axis first (Add an axis, under Axes), so the new master has somewhere to sit.', warn: true }));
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

    // Scrub: the glyph in view at any place in the designspace, read-only. A reply that a newer
    // slider position overtook is dropped, so the preview never jumps back.
    const [values, setValues] = createSignal(/** @type {Record<string, number> | null} */ (null));
    const [preview, setPreview] = createSignal(/** @type {any} */ (null));
    const [compare, setCompare] = createSignal(/** @type {any} */ (null));
    // Two views (#68): the line of text at one place, or the glyph in view at every named instance.
    // Switching keeps the slider and the glyph; the row stays open and is redrawn after every edit,
    // so a glyph broken by an edit fails in its slot and recovers on undo. Hidden slots are the
    // person's own choice: kept across edits and undo, never part of the history.
    const [line, setLine] = createSignal('');
    const [comparing, setComparing] = createSignal(false);
    const [hidden, setHidden] = createSignal(/** @type {Set<string>} */ (new Set()));
    const toggleHidden = (id) => setHidden((h) => { const n = new Set(h); if (n.has(id)) n.delete(id); else n.add(id); return n; });
    const at = () => scrubStart(model().axes, values());
    // One reply counter per target, so a Compare and a slider move never drop each other.
    const asker = (set) => {
      let asked = 0;
      const ask = (glyph, place, text = '') => {
        const n = ++asked;
        Promise.resolve().then(() => session.tools.interpolate(glyph, { at: place, outline: true, ...(text ? { text } : {}) }))
          .then((r) => { if (n === asked) set({ glyph, r }); })
          .catch((err) => { if (n === asked) set({ glyph, error: shortError(err.message) }); });
      };
      ask.drop = () => { asked++; set(null); };
      return ask;
    };
    const askPreview = asker(setPreview);
    const askCompare = asker(setCompare);
    createEffect(() => ({ glyph: ui.glyph(), font: ui.font(), text: line().trim(), place: model().axes.length ? scrubPlace(at()) : null }),
      ({ glyph, text, place }) => { if (place) askPreview(glyph, place, text); else askPreview.drop(); });
    createEffect(() => ({ glyph: ui.glyph(), font: ui.font(), on: comparing() && model().axes.length > 0 }),
      ({ glyph, on }) => { if (compare()?.glyph !== glyph) askCompare.drop(); if (on) askCompare(glyph, 'instances'); });
    const slide = (tag, v) => setValues({ ...at(), [tag]: Number(v) });
    const goTo = (i) => setValues(Object.fromEntries(i.location.map((c) => [c.tag, c.user])));
    const compareInstances = () => setComparing((on) => !on);
    const shape = (p) => {
      if (!p.glyphs) return tpl`<svg class="scrub-shape" viewBox=${previewBox(ui.font(), p)} role="img" aria-label=${`${p.place}: ${scrubText(p)}`}><path transform="scale(1 -1)" d=${p.d ?? ''} /></svg>`;
      return tpl`<svg class="scrub-shape scrub-line" viewBox=${previewBox(ui.font(), { width: p.kerned, bounds: p.bounds })} role="img" aria-label=${`${p.place}: ${scrubText(p)}`}><path transform="scale(1 -1)" d=${p.d ?? ''} /></svg>`;
    };

    function Scrub() {
      const shown = () => preview()?.r?.places?.[0];
      return tpl`<section class="scrub" aria-label="Scrub the designspace">
        ${Head('Preview')}
        <p class="muted small">${() => `Draws ${ui.glyph()} anywhere between the masters, as an instance or the variable font would. Nothing changes.`}</p>
        <For each=${() => model().axes} keyed=${byId}>${(a) => tpl`<label class="scrub-axis">
          <code>${() => a().tag}</code>
          <input type="range" name=${() => `scrub-${a().tag}`} min=${() => a().minimum} max=${() => a().maximum} step="any" value=${() => at()[a().tag] ?? a().default}
            aria-label=${() => `${a().name} (user)`} onInput=${(e) => slide(a().tag, e.currentTarget.value)} />
          <output>${() => fmt(at()[a().tag] ?? a().default)}</output>
        </label>`}</For>
        <Show when=${() => model().instances.some((i) => !i.unsupported)}>
          <div class="actions">
            <For each=${() => model().instances.filter((i) => !i.unsupported)} keyed=${byId}>${(i) => tpl`<button type="button" data-scrub-instance=${() => i().id} aria-label=${() => `Scrub to instance ${i().styleName}`} onClick=${() => goTo(i())}>${() => i().styleName}</button>`}</For>
          </div>
        </Show>
        <label class="scrub-axis"><span>Line</span>
          <input type="text" name="scrub-line" placeholder=${() => `${ui.glyph()} alone, or text such as nnoo`} value=${line} aria-label="Text to set at this place" onInput=${(e) => setLine(e.currentTarget.value)} />
        </label>
        <Show when=${shown} fallback=${tpl`<p class="muted small">${() => preview()?.error ?? ''}</p>`}>
          <figure class="scrub-preview" data-scrub-preview>
            ${() => shape(shown())}
            <figcaption aria-live="polite" class=${() => (preview().r.collapsed?.length || shown().problem || shown().failed?.length || shown().outside ? 'warn small' : 'muted small')}>${() => scrubText(shown(), preview().r.collapsed)}</figcaption>
          </figure>
        </Show>
        <Show when=${() => model().instances.some((i) => !i.unsupported)}>
          <div class="actions"><button type="button" aria-pressed=${() => String(comparing())} onClick=${compareInstances}>${() => (comparing() ? 'Stop comparing' : 'Compare the instances')}</button></div>
        </Show>
        <Show when=${() => comparing() && compare()?.error}><p class="warn small" role="status">${() => compare()?.error}</p></Show>
        <Show when=${() => comparing() && compare()?.r?.places?.length}>
          <div class="scrub-compare" data-scrub-compare>
            <For each=${() => compare().r.places.map((p) => ({ p, id: p.id ?? p.place }))}>${({ p, id }) => {
              const state = () => slotState(p, hidden().has(id));
              const where = `${p.place} (${Object.entries(p.location ?? {}).map(([t, v]) => `${t} ${fmt(v)}`).join(', ')})`;
              return tpl`<figure data-slot=${state}>
                <Show when=${() => state() !== 'hidden' && state() !== 'failed'} fallback=${tpl`<div class="scrub-shape scrub-empty" aria-hidden="true"></div>`}>${shape(p)}</Show>
                <figcaption class=${() => (state() === 'failed' || state() === 'outside' ? 'warn small' : 'small')}>${() => ({ hidden: `${where}: hidden`, failed: `${where}: ${p.problem}`, outside: `${where}: ${p.outside}`, drawn: `${where}; width ${fmt(p.width)}` })[state()]}</figcaption>
                <button type="button" class="small" aria-label=${() => `${state() === 'hidden' ? 'Show' : 'Hide'} ${p.place}`} onClick=${() => toggleHidden(id)}>${() => (state() === 'hidden' ? 'Show' : 'Hide')}</button>
              </figure>`;
            }}</For>
          </div>
        </Show>
      </section>`;
    }

    // Inspector (#65): the glyph in view, two sources as interpolation pairs them. Read-only but for a repair.
    const report = createMemo(() => {
      const inspect = ui.inspect();
      if (!inspect) return null;
      try {
        return { r: inspectionInView(ui.font(), { glyph: ui.glyph(), master: ui.master(), selection: ui.selection(), inspect }) };
      } catch (err) { return { error: shortError(err.message) }; }
    });
    const setInspect = (next) => { try { session.canvas.setInspect(next); } catch (err) { setNote(() => ({ text: shortError(err.message), warn: true })); } };
    const startInspect = () => setInspect({});

    function Inspector() {
      const r = () => report()?.r;
      return tpl`<section class="inspector" aria-label="Inspect master compatibility" data-inspector>
        ${Head('Compare masters')}
        <Show when=${() => ui.inspect()} fallback=${tpl`<div class="pane-actions"><button type="button" data-inspect-start onClick=${startInspect}>${() => `Inspect ${ui.glyph()} in Masters`}</button></div>
          <p class="muted small">Shows path order, first nodes and direction in two masters, and the shape halfway between them. Nothing changes.</p>`}>
          <Show when=${r} fallback=${tpl`<p class="warn small">${() => report()?.error ?? ''}</p>`}>
            <label>${() => `${r().reference.name} (reference) with `}
              <select data-inspect-compare aria-label="Compare with" onChange=${(e) => setInspect({ compare: e.currentTarget.value || null })}>
                <option value="" selected=${() => !ui.inspect()?.compare}>the master in view</option>
                <For each=${() => r().others} keyed=${byId}>${(o) => tpl`<option value=${() => o().id} selected=${() => ui.inspect()?.compare === o().id}>${() => `${o().name}${o().findings ? ` (${o().findings})` : ''}`}</option>`}</For>
              </select>
            </label>
            <div class="small">
              <label><input type="checkbox" data-inspect-segments checked=${() => !!ui.inspect()?.segments} onChange=${(e) => setInspect({ segments: e.currentTarget.checked })} /> Segment types</label>
              <label><input type="checkbox" data-inspect-landmarks checked=${() => !!ui.inspect()?.landmarks} onChange=${(e) => setInspect({ landmarks: e.currentTarget.checked })} /> Displaced landmarks</label>
            </div>
            <Show when=${() => r().compare} fallback=${tpl`<p class="muted small">No other master draws this glyph.</p>`}>
              <Show when=${() => r().findings.length} fallback=${tpl`<p class="muted small" data-inspect-ok>${() => `Every path of ${r()?.compare?.name} starts, runs and sits in order as in ${r()?.reference.name}.`}</p>`}>
                <ul class="plain" data-inspect-findings>
                  <For each=${() => r().findings}>${(f) => tpl`<li>
                    <div class="warn">${f.problem}</div>
                    <Show when=${() => f.why}><div class="muted">${() => `No repair: ${f.why}`}</div></Show>
                    <Show when=${() => f.repair?.length}>
                      <button type="button" data-inspect-repair onClick=${() => run(f.repair, `Repair ${f.path ?? 'the path order'} in ${f.masters[0]}: ${f.problem}`)}>${() => `Propose the repair in ${f.masters[0]}`}</button>
                    </Show>
                  </li>`}</For>
                </ul>
              </Show>
              <h4 class="small">Midpoint</h4>
              <ul class="plain" data-inspect-midpoint>
                <For each=${() => midpointLines(r())}>${(l) => tpl`<li class=${l.warn ? 'warn' : 'muted'}>${l.text}</li>`}</For>
              </ul>
              <div class="small" data-inspect-node aria-live="polite">
                <Show when=${() => r().node?.point} fallback=${tpl`<p class="muted">${() => r()?.node?.note ?? 'Select a node to see the point it pairs with.'}</p>`}>
                  <div>${() => pointText(r().node.point)}</div>
                  <div>${() => `pairs with ${pointText(r().node.pairsWith)}`}</div>
                  <Show when=${() => r().node.fits}><div class="warn">${() => `its shape fits ${pointText(r().node.fits)}`}</div></Show>
                </Show>
              </div>
            </Show>
            <p><button type="button" data-inspect-stop onClick=${() => setInspect(null)}>Stop inspecting</button></p>
          </Show>
        </Show>
      </section>`;
    }

    return tpl`
      <p class=${() => (note()?.warn ? 'warn small' : 'muted small')} role="status" aria-live="polite">${() => note()?.text ?? ''}</p>
      ${Head('Axes', () => String(model().axes.length || ''))}
      <Show when=${() => model().axes.length} fallback=${empty('No axes yet. Add one below.')}>
        <ul class="plain"><For each=${() => model().axes} keyed=${byId}>${AxisRow}</For></ul>
      </Show>
      <details data-add-axis>
        <summary>Add an axis</summary>
        <form class="stack" onSubmit=${addAxis}>
          <p class="muted small">Every master and instance sits at the axis default until you move it.</p>
          <label>Tag <input name="tag" placeholder="wdth" /></label>
          <label>Name <input name="name" placeholder="Width, or the tag" /></label>
          <label>Minimum (user) <input name="minimum" type="number" step="any" /></label>
          <label>Default (user) <input name="default" type="number" step="any" /></label>
          <label>Maximum (user) <input name="maximum" type="number" step="any" /></label>
          <label>Map (user design, per comma) <input name="map" placeholder="50 25, 100 100" /></label>
          <label><input name="hidden" type="checkbox" /> Hidden in interfaces</label>
          <div class="actions"><button type="submit">Add axis</button></div>
        </form>
      </details>
      ${Head('Masters', () => String(model().masters.length))}
      <ul class="plain">
        <For each=${() => model().masters} keyed=${byId}>${MasterRow}</For>
      </ul>
      <details>
        <summary>Add a master</summary>
        <form class="stack" onSubmit=${addMaster}>
          <p class="muted small">${() => `Starts from ${inView().name}, the master in view. Give it a location where no master sits.`}</p>
          <label>Name <input name="name" placeholder=${() => freeMasterName(ui.font(), `${inView().name} copy`)} /></label>
          <For each=${() => model().axes} keyed=${byId}>${(a) => tpl`<label>${() => `${a().tag} (design)`} <input name=${() => `loc-${a().tag}`} type="number" step="any" /></label>`}</For>
          <label><input name="copy" type="checkbox" checked /> Copy the outlines</label>
          <div class="actions"><button type="submit">Add master</button></div>
        </form>
      </details>
      ${Head('Instances', () => String(model().instances.length || ''))}
      <Show when=${() => model().instances.length} fallback=${empty('No named instances.')}>
        <ul class="plain"><For each=${() => model().instances} keyed=${byId}>${InstanceRow}</For></ul>
      </Show>
      <details>
        <summary>Add an instance</summary>
        <form class="stack" onSubmit=${addInstance}>
          <label>Style name <input name="styleName" /></label>
          <label><input name="follow" type="checkbox" /> Follow the master in view</label>
          <p class="muted small">${() => `At ${inView().name}'s location: ${locationText(inView().location)} (design).`}</p>
          <div class="actions"><button type="submit">Add instance</button></div>
        </form>
      </details>
      ${Head('Intermediate layers', () => String(model().intermediates.length || ''))}
      <Show when=${() => model().intermediates.length} fallback=${empty('No intermediate layers. One gives a glyph its own drawing between the masters (a brace layer in Glyphs).')}>
        <ul class="plain"><For each=${() => model().intermediates} keyed=${byId}>${IntermediateRow}</For></ul>
      </Show>
      <Show when=${() => model().axes.length && !one()}>
        <details>
          <summary>${() => `Add an intermediate layer to ${ui.glyph()}`}</summary>
          <form class="stack" onSubmit=${addIntermediate} data-add-intermediate>
            <p class="muted small">${() => `Belongs to ${inView().name}, the master in view, and starts as ${ui.glyph()} blends there. An axis left empty sits where ${inView().name} sits.`}</p>
            <For each=${() => model().axes} keyed=${byId}>${(a) => tpl`<label>${() => `${a().tag} (design)`} <input name=${() => `iloc-${a().tag}`} type="number" step="any" /></label>`}</For>
            <label><input name="copy" type="checkbox" /> Start from the master's drawing instead</label>
            <div class="actions"><button type="button" onClick=${fillFromScrub}>Use the scrub position</button><button type="submit">Add intermediate layer</button></div>
          </form>
        </details>
      </Show>
      <Show when=${() => model().axes.length}>${Scrub}</Show>
      ${Inspector}
      <Show when=${() => model().problems.length}>
        ${Head('Problems', () => String(model().problems.length))}
        <ul class="plain"><For each=${() => model().problems}>${(p) => tpl`<li class="warn">${p}</li>`}</For></ul>
      </Show>`;
  }
  el.textContent = '';
  return render(Panel, el);
}
