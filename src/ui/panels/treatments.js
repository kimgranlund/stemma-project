// The Cuts pane: the live cuts of the glyph in view (ink traps, serifs,
// corner components) and the free inside corners where one can go. Pick a
// placement here or on the canvas (J), see each param as explicit or inherited
// from the font default and what it resolves to in every master, and change
// one: the change is previewed as a proposal (its ghost on the canvas) and
// accepted or rejected as one undo step. Everything goes through the same
// tools the agent and the CLI use: cuts, tune, apply and edit.

import { render } from '../../vendor/solid/web/web.js';
import { For, Show, createEffect, createMemo, createSignal, onCleanup } from '../../vendor/solid/solid-js/solid.js';
import { fieldValue } from './solid.js';

/** A treatment type as a designer names it: inkTrap reads "Ink trap". */
export const typeName = (/** @type {string | null} */ type) => (type ? type[0].toUpperCase() + type.slice(1).replace(/[A-Z]/g, (c) => ` ${c.toLowerCase()}`) : '');

const show = (v) => (v == null ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v));

/** A typed value back from a field: numbers, true and false, JSON objects (per master), else the text ('0.5stem'). */
export function parseParam(text) {
  const t = String(text).trim();
  if (t !== '' && Number.isFinite(Number(t))) return Number(t);
  if (t === 'true' || t === 'false') return t === 'true';
  if (t.startsWith('{')) {
    try { return JSON.parse(t); } catch { throw new Error(`"${t}" is not valid JSON; write a value per master as {"Light": 20, "Bold": 40}`); }
  }
  return t;
}

/**
 * What the pane shows, from the tools' own answers. Pure, so tests read it without a DOM.
 *   cuts:     tools.cuts() for the glyph and master in view
 *   report:   tools.tune(ids) with nothing set (inspect), or null when nothing is picked
 *   schemas:  { [type]: params.properties } from describe(type)
 * Returns { rows, params, masters, picked, bakedHatch }, the last the masters with a baked hatch's marked lines.
 */
export function treatmentsModel(cuts, report, schemas = {}) {
  const picked = new Set((report?.placements ?? []).map((p) => p.id));
  const rows = [];
  for (const t of cuts?.targets ?? []) {
    const where = Object.values(t.target)[0];
    const at = { target: t.target, x: t.x, y: t.y };
    for (const p of t.placed) rows.push({ key: p.id, id: p.id, type: p.type, where, at, drawn: p.drawn, reason: p.reason ?? null, stale: !!t.stale, ambiguous: !!t.ambiguous, picked: picked.has(p.id) });
    if (!t.placed.length && t.eligible) rows.push({ key: where, id: null, type: null, where, at, drawn: null, reason: null, stale: false, picked: false });
  }
  const placements = report?.placements ?? [];
  const types = [...new Set(placements.map((p) => p.type))];
  // Params of the picked placements' type; several types at once show only what they share, and
  // a param no placement reads (a hatch's angle on flow strands) is left out.
  const names = types.length ? Object.keys(schemas[types[0]] ?? {}).filter((k) => types.every((ty) => k in (schemas[ty] ?? {})) && placements.some((p) => !p.effective || k in p.effective)) : [];
  const params = names.map((name) => {
    const explicit = placements.filter((p) => name in p.explicit);
    const value = report.values?.[name];
    const schema = schemas[types[0]]?.[name] ?? {};
    return {
      name,
      value: value === 'mixed' ? '' : show(value),
      mixed: value === 'mixed',
      explicit: explicit.length === placements.length ? 'all' : explicit.length ? 'some' : 'none',
      inherited: show(placements.find((p) => name in p.inherited)?.inherited[name]),
      choices: schema.enum ?? null,
      description: schema.description ?? '',
    };
  }).filter((p) => p.name !== 'source' || p.value);
  const masterNames = [...new Set(placements.flatMap((p) => Object.keys(p.perMaster)))];
  const masters = masterNames.map((m) => {
    const per = placements.map((p) => p.perMaster[m]).filter(Boolean);
    const missing = placements.filter((p) => !p.perMaster[m]).map((p) => p.id);
    const failed = per.find((x) => !x.drawn);
    const facts = per.length === 1 && !failed ? Object.entries(per[0]).filter(([k]) => k !== 'drawn').map(([k, v]) => `${k} ${v}`).join(', ') : '';
    return { name: m, drawn: !failed, reason: failed?.reason ?? null, facts: [facts, missing.length ? `${missing.join(', ')} not placed here` : ''].filter(Boolean).join('; ') };
  });
  return { rows, params, masters, picked: [...picked], bakedHatch: cuts?.bakedHatch ?? [] };
}

/** @type {import('./index.js').Panel} */
export default {
  id: 'treatments',
  label: 'Cuts',
  icon: 'scissors',
  title: 'Treatments: pick a live cut, see where its values come from, and change one',
  mount(el, { session, ui, head }) {
    // The html template compiler needs a document when it loads, and tests import this file
    // without one (the panel list, the pure model), so it is loaded when the pane first opens.
    let dispose = null, stopped = false;
    import('../../vendor/solid/html/html.js').then(({ default: html }) => {
      if (stopped) return;
      el.textContent = '';
      dispose = render(() => Panel(html.define({ For, Show })), el);
    }, (err) => { if (!stopped) el.textContent = `The Cuts pane could not load: ${err.message}`; });
    return () => { stopped = true; dispose?.(); };

    /** @param {any} tpl */
    function Panel(tpl) {
      const t = session.tools;
      // A shift-click in the pane makes a selection of its own, which holds until the next pick on
      // the canvas (each pick is a new object) or another glyph. A plain click picks on the canvas.
      const [chosen, setChosen] = createSignal(/** @type {{ ids: string[], under: any, glyph: string } | null} */ (null));
      // The pane's last message, and the proposal it opened (with that proposal's tune report).
      const [note, setNote] = createSignal(/** @type {{ text: string, glyph: string, warn?: boolean, proposal?: string, report?: any, pending?: { set: Record<string, any>, clear: string[] } } | null} */ (null));
      const schemas = {};
      const schemaOf = (type) => (schemas[type] ??= t.describe(type)?.params?.properties ?? {});
      const openProposals = createMemo(() => new Set((ui.decisions().split('|')[1] ?? '').split(',').filter(Boolean)));

      const cuts = createMemo(() => {
        ui.font();
        try { return t.cuts(ui.glyph(), { master: ui.master() }); } catch (err) { return { targets: [], error: err.message }; }
      });
      const ids = createMemo(() => {
        const placed = new Set(cuts().targets.flatMap((x) => x.placed.map((p) => p.id)));
        const mine = chosen(), pick = ui.cutPick();
        const owned = mine && mine.under === pick && mine.glyph === ui.glyph();
        const c = pick?.hit?.treatment;
        return (owned ? mine.ids : c ? [c] : []).filter((id) => placed.has(id));
      });
      // The open preview of this pane, if it is still open and for the glyph in view.
      const preview = createMemo(() => {
        const n = note();
        return n?.proposal && n.glyph === ui.glyph() && openProposals().has(n.proposal) ? n : null;
      });
      const model = createMemo(() => {
        const list = ids();
        let report = null, error = cuts().error ?? null;
        if (list.length) {
          // While a preview is open the pane shows what it would do, master by master.
          const p = preview();
          if (p?.report) report = p.report;
          else try { report = t.tune(list, { glyph: ui.glyph() }); } catch (err) { error = err.message; }
        }
        for (const p of report?.placements ?? []) schemaOf(p.type);
        return { ...treatmentsModel(cuts(), report, schemas), error };
      });
      // A note belongs to the glyph it was written in; a preview's note goes when its proposal does.
      const shown = createMemo(() => {
        const n = note();
        if (!n || n.glyph !== ui.glyph()) return null;
        return n.proposal && !preview() ? null : n;
      });
      const tell = (n) => { if (!stopped) setNote(n && { glyph: ui.glyph(), ...n }); };
      const dropPreview = () => {
        const p = preview();
        if (p) session.act('commit', { proposal: p.proposal, reject: true });
      };
      const pick = (row, add) => {
        dropPreview();
        tell(null);
        if (add) {
          const now = ids().includes(row.id) ? ids().filter((x) => x !== row.id) : [...ids(), row.id];
          setChosen({ ids: now, under: ui.cutPick(), glyph: ui.glyph() });
        } else {
          setChosen(null);
          session.canvas.pickCut({ hit: { ...row.at, distance: 0, treatment: row.id, type: row.type } });
        }
      };
      /** Run fn; on a throw or a refusal put the field back to the value that holds. */
      const run = (fn, field, value) => {
        let ok = false;
        try { ok = fn() !== false; } catch (err) { tell({ ...(preview() ?? {}), text: err.message, warn: true }); }
        if (!ok && field) field.value = value;
      };
      // Edits while a preview is open add to it: one proposal, one undo step, for all of them.
      const change = (name, raw, field, value) => run(() => {
        const open = preview();
        const pending = { set: { ...(open?.pending.set ?? {}) }, clear: (open?.pending.clear ?? []).filter((k) => k !== name) };
        delete pending.set[name];
        if (raw === null || String(raw).trim() === '') pending.clear.push(name);
        else pending.set[name] = parseParam(raw);
        const r = session.act('tune', { targets: ids(), glyph: ui.glyph(), set: pending.set, clear: pending.clear, preview: true });
        if (r.rejected) {
          // The open preview, if any, stays as it was.
          tell({ ...(open ?? {}), text: `Not changed: ${r.skippedMasters.map((k) => `${k.id} in ${k.master}: ${k.reason}${k.invalidated ? ' (already not drawn)' : ''}`).join('; ')}`, warn: true });
          return false;
        }
        if (open) session.act('commit', { proposal: open.proposal, reject: true });
        tell({ text: `Preview: ${r.why}. Changes ${r.affected.length ? r.affected.join(', ') : 'nothing drawn'}.`, proposal: r.proposal, report: r, pending });
        return true;
      }, field, value);
      // A value typed for one cut is not for the next one picked: like a preview, it goes when the pick, the glyph or the
      // font does (#951). Its field may be taken down by then, and the change that fires comes after the pick. Nor is a value
      // an edit put over it: Chromium fires a change for that one too.
      /** @type {{ history: any[], cuts: string, text: string } | null} */
      let typedFor = null;
      const picks = () => ({ history: session.state.undoStack, cuts: [ui.glyph(), ...ids()].join(' ') });
      const changeTyped = (/** @type {string} */ name, /** @type {HTMLInputElement} */ field, /** @type {() => string} */ shown) => {
        const at = typedFor, now = picks();
        typedFor = null;
        if (!at || (at.text === field.value && at.history === now.history && at.cuts === now.cuts)) change(name, field.value);
        field.value = shown(); // what holds, after a refused value or one that was not written too
      };
      const settle = (reject) => run(() => {
        const p = preview();
        if (p) session.act('commit', { proposal: p.proposal, ...(reject ? { reject: true } : {}) });
        tell(reject ? { text: 'Rejected; nothing changed.' } : null);
      });
      /** After an edit whose button goes with what it changed: say so, and move focus to the section header's button, not to the page. */
      const settled = (done) => {
        tell({ text: done });
        /** @type {HTMLElement | null | undefined} */ (head?.actions.querySelector('[data-cut-mode]'))?.focus();
      };
      // Bake keeps the shape as ordinary nodes; Remove drops the treatment and the outline goes back.
      const finish = (op, done) => run(() => {
        dropPreview();
        const list = ids();
        session.act('edit', { steps: [{ op, glyph: ui.glyph(), args: { ids: list }, scope: 'all' }], why: `${op === 'bakeTreatments' ? 'Bake' : 'Remove'} ${list.join(', ')} in ${ui.glyph()}` });
        setChosen(null);
        settled(done);
      });
      // Every master at once: one marked line anywhere still stops the glyph from blending.
      const letBlend = () => run(() => {
        dropPreview();
        session.act('edit', { steps: [{ op: 'deleteHatchMark', glyph: ui.glyph(), args: {}, scope: 'all' }], why: `Let the hatch of ${ui.glyph()} blend` });
        settled('The lines blend between masters now.');
      });
      const addTrap = (where) => {
        dropPreview();
        // act throws a surface refusal at once, so the promise wraps the call to catch it with the rest.
        new Promise((ok) => ok(session.act('apply', { treatment: 'inkTrap', ids: [where] }))).then(
          (r) => tell(r.proposal ? { text: `Proposed an ink trap at ${where}; accept it in Decisions.` } : r.traps ? { text: `Ink trap added at ${where}.` } : { text: r.skipped?.[0]?.reason ?? 'Not added.', warn: true }),
          (err) => tell({ text: err.message, warn: true }));
      };

      // Pick on canvas is the section header's action, pressed while the cuts are marked there (J toggles it too). The
      // header is outside this component's root, where Solid's delegated onClick does not reach, so it listens itself.
      const listening = new AbortController();
      onCleanup(() => listening.abort());
      head?.actions.append(tpl`<button type="button" data-cut-mode aria-pressed=${() => String(ui.cutMode())} aria-label="Pick cuts on the canvas" aria-keyshortcuts="J" title="Mark the cuts on the canvas; a click there picks one (J)" ref=${(el) => el.addEventListener('click', () => session.canvas.setCutMode(!session.state.cutMode), { signal: listening.signal })}><kbd>J</kbd></button>`);
      // The section header counts the placed cuts; the free corners are places to add one.
      createEffect(() => String(model().rows.filter((r) => r.id).length || ''), (n) => head?.setCount(n));
      /** @param {any} name @param {any} [count] */
      const Head = (name, count = '') => tpl`<div class="section-head"><h3><span class="section-title">${name}</span></h3><span class="section-count">${count}</span></div>`;
      return tpl`
        <div class="cuts-pane">
          <Show when=${() => model().rows.length} fallback=${tpl`<div class="empty-state"><p>No inside corners or placed treatments in this master.</p></div>`}>
            <ul class="plain cut-list">
              <For each=${() => model().rows} keyed=${(r) => r.key}>${(row) => tpl`
                <li class=${() => `cut-row${row().drawn === false ? ' failed' : ''}`}>
                  <Show when=${() => row().id} fallback=${tpl`<div class="pane-row"><span class="row-name muted">Free corner</span><code class="row-value">${() => row().where}</code><button type="button" data-add-trap=${() => row().where} onClick=${() => addTrap(row().where)}>Add ink trap</button></div>`}>
                    <div class="pane-row">
                      <button type="button" class="row-pick" data-cut=${() => row().id} aria-pressed=${() => String(row().picked)} title="Shift-click (or Shift-Enter) adds it to the selection" onClick=${(e) => pick(row(), e.shiftKey)}><span class=${() => `icon ${row().drawn === false || row().stale || row().ambiguous ? 'icon-warning' : 'icon-scissors'}`} aria-hidden="true"></span><span class="row-name">${() => typeName(row().type)}</span><code class="row-value">${() => row().where}</code><code class="row-value">${() => row().id}</code></button>
                    </div>
                    <Show when=${() => row().stale}><p class="warn small">Its node is gone.</p></Show>
                    <Show when=${() => row().ambiguous}><p class="warn small">Its crossing is ambiguous: attach it again or detach it.</p></Show>
                    <Show when=${() => row().drawn === false && !row().ambiguous}><p class="warn small">${() => `Not drawn: ${row().reason ?? ''}`}</p></Show>
                  </Show>
                </li>`}</For>
            </ul>
          </Show>
          <Show when=${() => model().bakedHatch.length}>
            <p class="small">${() => `${ui.glyph()} does not blend between masters: its lines in ${model().bakedHatch.join(' and ')} are a baked hatch.`}</p>
            <div class="pane-row"><span class="row-name">Baked hatch</span><button type="button" data-hatch-blend aria-label=${() => `Let it blend: ${ui.glyph()}`} title="Let the lines blend between masters, once they correspond, as after copying one master's lines to the others" onClick=${letBlend}>Let it blend</button></div>
          </Show>
          <Show when=${() => ui.cutPick()?.ambiguous}>
            <p class="warn small">${() => `More than one cut is under the pointer (${ui.cutPick().ambiguous.map((a) => a.treatment ?? 'a free corner').join(', ')}); pick one in the list.`}</p>
          </Show>
          <Show when=${() => model().picked.length}>
            ${Head(() => `${preview() ? 'Preview of' : 'Values of'} ${model().picked.join(', ')}`)}
            <table class="cut-params small">
              <tbody>
                <For each=${() => model().params} keyed=${(p) => p.name}>${(p) => {
                  const shown = fieldValue(() => p().value, () => Object.values(picks()));
                  // Memos too: a template sets every live attribute of an element again when one of them changes.
                  const name = createMemo(() => p().name), about = createMemo(() => p().description), hint = createMemo(() => (p().mixed ? 'mixed' : p().inherited || 'auto'));
                  return tpl`
                  <tr>
                    <th scope="row">${() => p().name}<span class="visually-hidden">${() => (p().description ? `: ${p().description}` : '')}</span></th>
                    <td>
                      <Show when=${() => p().choices} fallback=${tpl`<input type="text" aria-label=${name} title=${about} value=${shown} placeholder=${hint} onInput=${(e) => { typedFor = { ...picks(), text: e.currentTarget.value }; }} onChange=${(e) => changeTyped(p().name, e.currentTarget, shown)} />`}>
                        <select aria-label=${() => p().name} title=${() => p().description} onChange=${(e) => change(p().name, e.currentTarget.value, e.currentTarget, p().value)}>
                          <Show when=${() => p().mixed}><option value="" selected disabled>mixed</option></Show>
                          <For each=${() => p().choices}>${(c) => tpl`<option value=${c} selected=${() => c === p().value}>${c}</option>`}</For>
                        </select>
                      </Show>
                    </td>
                    <td class="muted" title=${() => (p().explicit === 'all' ? 'Set on this cut' : p().explicit === 'some' ? 'Set on some of the picked cuts' : 'From the font default')}>${() => (p().explicit === 'all' ? 'set' : p().explicit === 'some' ? 'some' : 'default')}</td>
                    <td><Show when=${() => p().explicit !== 'none'}><button type="button" class="link-btn" title="Stop overriding; use the font default" onClick=${() => change(p().name, null)}>Reset</button></Show></td>
                  </tr>`;
                }}</For>
              </tbody>
            </table>
            ${Head('In each master')}
            <ul class="plain">
              <For each=${() => model().masters} keyed=${(m) => m.name}>${(m) => tpl`<li class="pane-row" title=${() => (m().drawn ? (m().facts || 'drawn') : `not drawn: ${m().reason}`)}><span class="row-name">${() => m().name}</span><span class=${() => (m().drawn ? 'row-value' : 'row-value warn')}>${() => (m().drawn ? (m().facts || 'drawn') : `not drawn: ${m().reason}`)}</span></li>`}</For>
            </ul>
            <div class="pane-actions">
              <button type="button" title="Keep the shape as ordinary nodes; the cut stops being live" onClick=${() => finish('bakeTreatments', 'Baked: the shape is now ordinary nodes.')}>Bake</button>
              <button type="button" title="Drop the cut; the outline goes back to its shape without it" onClick=${() => finish('detachTreatment', 'Removed; the outline is back to its shape without the cut.')}>Remove</button>
            </div>
          </Show>
          <Show when=${() => model().error}><p class="warn small">${() => model().error}</p></Show>
          <div role="status" aria-live="polite">
            <Show when=${shown}>
              <div class=${() => `proposal small${shown()?.warn ? ' warn' : ''}`}>
                <div>${() => shown()?.text}</div>
                <Show when=${() => shown()?.report}>
                  <div class="actions"><button type="button" class="primary" onClick=${() => settle(false)}>Accept</button><button type="button" onClick=${() => settle(true)}>Reject</button></div>
                </Show>
              </div>
            </Show>
          </div>
        </div>`;
    }
  },
};
