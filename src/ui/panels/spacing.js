// The Spacing pane (issue #63): the occurrence of the glyph in view that the line edits, its
// neighbours and the kerning of each adjacent pair, and its left and right sidebearings and
// width in the master in view, with nudges of 1 and 10 units. In a field, ArrowUp and ArrowDown
// nudge by 1 (Shift: 10) and Enter sets the typed value. Every change is one setSidebearings or
// setWidth step through session.canvas, so it is one undo step, follows "All masters", and moves
// every occurrence of the glyph. The model is pure in spacingModel.js.

import { render } from '../../vendor/solid/web/web.js';
import { For, Show, createMemo } from '../../vendor/solid/solid-js/solid.js';
import { spacingModel, spacingStep, keyNudge } from './spacingModel.js';

/** @type {import('./index.js').Panel} */
export default {
  id: 'spacing',
  label: 'Spacing',
  icon: '↔',
  title: 'Spacing: the occurrence in the line, its neighbours, sidebearings and width',
  mount(el, ctx) {
    // html templates need a document when their module loads, and node tests import the panel
    // list, so the template module is loaded on first mount (cached after that).
    let stop = null, stopped = false;
    import('../../vendor/solid/html/html.js')
      .then(({ default: html }) => { if (!stopped) stop = mountPane(html.define({ For, Show }), el, ctx); })
      .catch((err) => { if (!stopped) el.textContent = `The Spacing pane could not start: ${err.message}`; });
    return () => { stopped = true; stop?.(); };
  },
};

const SIDES = [
  { side: 'left', label: 'Left', key: 'lsb' },
  { side: 'right', label: 'Right', key: 'rsb' },
  { side: 'width', label: 'Width', key: 'width' },
];

/** Draw the pane into el with the template tag tpl. Returns dispose. */
function mountPane(tpl, el, { session, ui }) {
  // The model reads the session's occurrence; the roots it depends on are read first so it reruns.
  const model = createMemo(() => {
    ui.font(); ui.glyph(); ui.master(); ui.line(); ui.occurrence();
    return spacingModel(session.state.font, session.occurrence(), session.state.master, session.glyphsInView());
  });
  const change = (side, how) => {
    const m = model();
    if (!m) return;
    const step = spacingStep(m, side, how);
    if (!step) return;
    const words = side === 'width' ? 'Width' : `${side === 'left' ? 'Left' : 'Right'} sidebearing`;
    session.canvas.commitSteps([step], `${words} of ${m.glyph} to ${Object.values(step.args)[0]}`);
  };
  const go = (i) => { if (Number.isInteger(i)) session.canvas.setOccurrence(i); };
  const occ = createMemo(() => { ui.glyph(); ui.line(); ui.occurrence(); return session.occurrence(); });
  const sameGlyph = (dir) => {
    const m = model(), o = occ();
    if (!m || !o) return null;
    const at = m.others.indexOf(o.index);
    return m.others[at + dir] ?? null;
  };
  const pairLine = (p) => (p ? `${p.pair.join(' ')}: ${p.value} (${p.from})` : '');
  function Row(r) {
    const value = () => { const v = model()?.metrics[r.key]; return v == null ? '' : String(v); };
    const off = () => r.side !== 'width' && !!model()?.empty;
    return tpl`<div class="spacing-row" data-spacing=${r.side}>
      <label class="small">${r.label}
        <input type="text" inputmode="numeric" size="6" value=${value} disabled=${off}
          aria-label=${`${r.label} ${r.side === 'width' ? '' : 'sidebearing '}in font units; arrows nudge 1, Shift 10`}
          onKeyDown=${(e) => {
            const d = keyNudge(e.key, e.shiftKey);
            if (d) { e.preventDefault(); change(r.side, { delta: d }); return; }
            if (e.key === 'Enter') { const v = Number(e.currentTarget.value); if (Number.isFinite(v)) change(r.side, { value: v }); else e.currentTarget.value = value(); }
            if (e.key === 'Escape') e.currentTarget.value = value();
          }}
          onBlur=${(e) => { e.currentTarget.value = value(); }} />
      </label>
      <button type="button" disabled=${off} data-nudge="-10" onClick=${() => change(r.side, { delta: -10 })}>−10</button>
      <button type="button" disabled=${off} data-nudge="-1" onClick=${() => change(r.side, { delta: -1 })}>−1</button>
      <button type="button" disabled=${off} data-nudge="1" onClick=${() => change(r.side, { delta: 1 })}>+1</button>
      <button type="button" disabled=${off} data-nudge="10" onClick=${() => change(r.side, { delta: 10 })}>+10</button>
    </div>`;
  }
  function Pane() {
    return tpl`
      <Show when=${model} fallback=${tpl`<p class="muted small">No glyph in this master.</p>`}>
        <p class="small" data-spacing-where>${() => model()?.where}</p>
        <p class="small">
          <button type="button" class="link-btn" data-occurrence-prev disabled=${() => sameGlyph(-1) === null} onClick=${() => go(sameGlyph(-1))}>${() => `‹ previous ${model()?.glyph}`}</button>${' '}
          <button type="button" class="link-btn" data-occurrence-next disabled=${() => sameGlyph(1) === null} onClick=${() => go(sameGlyph(1))}>${() => `next ${model()?.glyph} ›`}</button>
        </p>
        <h3>Neighbours</h3>
        <p class="small" data-spacing-neighbours>${() => `${model()?.left ?? '(none)'} · ${model()?.glyph} · ${model()?.right ?? '(none)'}`}</p>
        <p class="muted small" data-spacing-pair="left">${() => pairLine(model()?.pairs.left)}</p>
        <p class="muted small" data-spacing-pair="right">${() => pairLine(model()?.pairs.right)}</p>
        <h3>${() => `Spacing of ${model()?.glyph}`}</h3>
        ${SIDES.map(Row)}
        <Show when=${() => model()?.empty}>
          <p class="muted small">${() => `${model()?.glyph} draws nothing in this master, so it has no sidebearings; its width can still change.`}</p>
        </Show>
      </Show>`;
  }
  el.textContent = '';
  return render(Pane, el);
}
