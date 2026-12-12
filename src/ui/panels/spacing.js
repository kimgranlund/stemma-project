// The Spacing pane (issue #63): the occurrence of the glyph in view that the line edits, its
// neighbours and the kerning of each adjacent pair, and its left and right sidebearings and
// width in the master in view, with nudges of 1 and 10 units. In a field, ArrowUp and ArrowDown
// nudge by 1 (Shift: 10) and Enter sets the typed value. Every change is one setSidebearings or
// setWidth step through session.canvas, so it is one undo step and moves every occurrence of the glyph;
// with "All masters" on, each master changes by the same nudge from its own value. The model is pure in spacingModel.js.

import { render } from '../../vendor/solid/web/web.js';
import { For, Show, createMemo, createSignal } from '../../vendor/solid/solid-js/solid.js';
import { spacingModel, spacingSteps, keyNudge } from './spacingModel.js';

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
    const font = ui.font(), master = ui.master();
    ui.glyph(); ui.line(); ui.occurrence();
    return spacingModel(font, session.occurrence(), master, session.glyphsInView());
  });
  const [status, setStatus] = createSignal('');
  // Handlers read the session, not the memo, so two keys before a redraw both count.
  const change = (side, how) => {
    const s = session.state;
    const masters = s.allMasters ? s.font.masters.map((m) => m.id) : [s.master];
    const steps = spacingSteps(s.font, s.glyph, masters, side, how);
    if (!steps.length) { setStatus(''); return; }
    const words = side === 'width' ? 'Width' : `${side === 'left' ? 'Left' : 'Right'} sidebearing`;
    const to = how.value !== undefined ? `to ${Object.values(steps[0].args)[0]}` : `${how.delta > 0 ? '+' : ''}${how.delta}`;
    try {
      const r = session.canvas.commitSteps(steps, `${words} of ${s.glyph} ${to}${steps.length > 1 ? ' (all masters)' : ''}`, { allMasters: false });
      setStatus((r.warnings ?? []).map((w) => w.message ?? String(w)).join(' '));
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
            if (e.key === 'Enter') {
              const text = e.currentTarget.value.trim();
              const v = Number(text);
              if (text && Number.isFinite(v)) change(r.side, { value: v });
              e.currentTarget.value = value();
            }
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
        <p class="small" data-spacing-neighbours>${() => `${model()?.left ?? '(line start)'} · ${model()?.glyph} · ${model()?.right ?? '(line end)'}`}</p>
        <p class="muted small" data-spacing-pair="left">${() => pairLine(model()?.pairs.left)}</p>
        <p class="muted small" data-spacing-pair="right">${() => pairLine(model()?.pairs.right)}</p>
        <h3>${() => `Spacing of ${model()?.glyph}`}</h3>
        ${SIDES.map(Row)}
        <p class="warn small" data-spacing-status>${status}</p>
        <Show when=${() => model()?.empty}>
          <p class="muted small">${() => `${model()?.glyph} draws nothing in this master, so it has no sidebearings; its width can still change.`}</p>
        </Show>
      </Show>`;
  }
  el.textContent = '';
  return render(Pane, el);
}
