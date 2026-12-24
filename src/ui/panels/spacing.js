// The Spacing pane (issue #63): the occurrence of the glyph in view that the line edits, its
// neighbours and the kerning of each adjacent pair, and its left and right sidebearings and
// width in the master in view, as rows and label-inside fields of the pane anatomy
// (docs/design/ui-components.md). In a field, ArrowUp and ArrowDown nudge by 1 (Shift: 10) and
// Enter sets the typed value. Every change is one setSidebearings or
// setWidth step through session.canvas, so it is one undo step and moves every occurrence of the glyph;
// with "All masters" on, each master changes by the same nudge from its own value. The model is pure in spacingModel.js.

import { createEffect, createMemo, createSignal } from '../../vendor/solid/solid-js/solid.js';
import { solidPanel, tpl } from './solid.js';
import { spacingModel, spacingSteps, heldBearing, keyNudge } from './spacingModel.js';
import { sourceTargets, masterOfTarget } from '../../core/model.js';

/** @type {import('./index.js').Panel} */
export default {
  id: 'spacing',
  label: 'Spacing',
  icon: 'arrows-out-line-horizontal',
  title: 'Spacing: the occurrence in the line, its neighbours, sidebearings and width',
  mount: solidPanel(Pane),
};

/** Which kind of record sets a pair, as the Kerning section names them. @type {Record<string, string>} */
const SCOPE_WORDS = { exact: 'exception', glyphGroup: 'glyph, group', groupGlyph: 'group, glyph', groupGroup: 'groups' };

// Left, width, right: the order they sit in on the glyph, as Figma's X, W and Y read left to right.
const SIDES = [
  { side: 'left', label: 'Left', short: 'L', key: 'lsb' },
  { side: 'width', label: 'Width', short: 'W', key: 'width' },
  { side: 'right', label: 'Right', short: 'R', key: 'rsb' },
];

/**
 * The pane, a Solid component.
 * @param {import('./index.js').PanelContext} ctx
 */
function Pane({ session, ui, head }) {
  // The model reads the session's occurrence; the roots it depends on are read first so it reruns.
  const model = createMemo(() => {
    const font = ui.font(), master = ui.master();
    ui.glyph(); ui.line(); ui.occurrence();
    return spacingModel(font, session.occurrence(), master, session.glyphsInView());
  });
  const [status, setStatus] = createSignal('');
  // Handlers read the session, not the memo, so two keys before a redraw both count.
  const change = (side, how) => {
    const s = session.state;
    // All masters means every source of the glyph, its intermediate layers too (#251).
    const masters = s.allMasters ? sourceTargets(s.font.glyphs[s.glyph]) : [s.master];
    const steps = spacingSteps(s.font, s.glyph, masters, side, how);
    const why = heldBearing(s.font, s.glyph, masters, side), held = why && `${steps.length ? 'Some layers keep their sidebearing' : 'The sidebearing did not change'}: ${why}.`;
    if (!steps.length) { setStatus(held); return; }
    const words = side === 'width' ? 'Width' : `${side === 'left' ? 'Left' : 'Right'} sidebearing`;
    const to = how.value !== undefined ? `to ${Object.values(steps[0].args)[0]}` : `${how.delta > 0 ? '+' : ''}${how.delta}`;
    try {
      const r = session.canvas.commitSteps(steps, `${words} of ${s.glyph} ${to}${steps.length > 1 ? ' (all masters)' : ''}`, { allMasters: false });
      setStatus([...(r.warnings ?? []).map((w) => w.message ?? String(w)), ...(held ? [held] : [])].join(' '));
    } catch (err) { setStatus(err.message); }
  };
  const go = (i) => { if (Number.isInteger(i)) session.canvas.setOccurrence(i); };
  const occ = createMemo(() => { ui.glyph(); ui.line(); ui.occurrence(); return session.occurrence(); });
  const sameGlyph = (dir) => {
    const m = model(), o = occ();
    if (!m || !o) return null;
    const at = m.others.indexOf(o.index);
    return m.others[at + dir] ?? null;
  };
  // The section's header carries the scope: the glyph and the master in view.
  createEffect(() => { const m = model(); return m ? `${m.glyph}, ${ui.font().masters.find((x) => x.id === masterOfTarget(ui.master()))?.name ?? ''}` : ''; }, (/** @type {string} */ t) => head?.setCount(t));
  /** @param {any} name @param {any} [count] */
  const Head = (name, count = '') => tpl`<div class="section-head"><h3><span class="section-title">${name}</span></h3><span class="section-count">${count}</span></div>`;
  /** A neighbouring pair as a row: the two glyphs, then its kerning and the record it comes from, muted. @param {'left' | 'right'} at */
  const Pair = (at) => tpl`<li class="pane-row" data-spacing-pair=${at} title=${() => model()?.pairs[at]?.from ?? ''}>
    <code class="row-name">${() => { const p = model()?.pairs[at]; return p ? p.pair.join(' ') : at === 'left' ? `line start ${model()?.glyph}` : `${model()?.glyph} line end`; }}</code>
    <span class="row-value">${() => { const p = model()?.pairs[at]; return !p ? '' : p.from === 'no kerning record' ? 'no record' : SCOPE_WORDS[p.from.split(':')[0]] ?? p.from.split(':')[0]; }}</span>
    <span class="row-value">${() => { const p = model()?.pairs[at]; return p ? (p.value < 0 ? `−${Math.abs(p.value)}` : String(p.value)) : ''; }}</span></li>`;
  /** @param {typeof SIDES[number]} r */
  function Field(r) {
    const value = () => { const v = model()?.metrics[r.key]; return v == null ? '' : String(v); };
    const off = () => r.side !== 'width' && !!model()?.empty;
    return tpl`<label class="field-in" data-spacing=${r.side} title=${`${r.label}${r.side === 'width' ? '' : ' sidebearing'}: arrows nudge 1, Shift 10, Enter sets`}><span class="field-label">${r.short}</span>
        <input type="text" inputmode="numeric" value=${value} disabled=${off}
          aria-label=${`${r.label} ${r.side === 'width' ? '' : 'sidebearing '}in font units; arrows nudge 1, Shift 10`}
          onKeyDown=${(/** @type {KeyboardEvent & { currentTarget: HTMLInputElement }} */ e) => {
            const d = keyNudge(e.key, e.shiftKey);
            if (d) { e.preventDefault(); change(r.side, { delta: d }); return; }
            if (e.key === 'Enter') {
              const text = e.currentTarget.value.trim();
              const v = Number(text);
              if (text && Number.isFinite(v)) change(r.side, { value: v });
              e.currentTarget.value = value();
            }
            // Escape is the field's only while it has a typed value to put back; the next one is the page's (layout.js folds a pane over the field). One that ends a text composition is the input method's.
            if (e.key === 'Escape' && !e.isComposing && e.currentTarget.value !== value()) { e.preventDefault(); e.currentTarget.value = value(); }
          }}
          onBlur=${(/** @type {FocusEvent & { currentTarget: HTMLInputElement }} */ e) => { e.currentTarget.value = value(); }} /></label>`;
  }
  const Step = (/** @type {-1 | 1} */ dir) => tpl`<button type="button" class="icon-btn" data-occurrence-prev=${dir < 0 ? '' : undefined} data-occurrence-next=${dir > 0 ? '' : undefined} disabled=${() => sameGlyph(dir) === null}
    aria-label=${() => `${dir < 0 ? 'Previous' : 'Next'} ${model()?.glyph ?? ''} in the line`} title=${() => `${dir < 0 ? 'Previous' : 'Next'} ${model()?.glyph ?? ''} in the line`} onClick=${() => go(sameGlyph(dir))}><span class=${`icon icon-caret-down ${dir < 0 ? 'icon-turned-left' : 'icon-turned-right'}`} aria-hidden="true"></span></button>`;
  return tpl`
      <Show when=${model} fallback=${tpl`<div class="empty-state"><p>No glyph in this master.</p></div>`}>
        <div class="pane-row spacing-occurrence"><span class="row-name" data-spacing-where>${() => model()?.where}</span>${Step(-1)}${Step(1)}</div>
        ${Head('Sidebearings and width')}
        <div class="field-grid three">${SIDES.map(Field)}</div>
        <Show when=${() => model()?.empty}>
          <p class="muted small">${() => `${model()?.glyph} draws nothing in this master, so it has no sidebearings; its width can still change.`}</p>
        </Show>
        <Show when=${() => model()?.drawnAs}>
          <p class="warn small" data-spacing-drawn-as>${() => `${model()?.drawnAs}.`}</p>
        </Show>
        <p class="warn small" data-spacing-status>${status}</p>
        ${Head('Neighbours')}
        <ul class="plain" data-spacing-neighbours>${Pair('left')}${Pair('right')}</ul>
      </Show>`;
}
