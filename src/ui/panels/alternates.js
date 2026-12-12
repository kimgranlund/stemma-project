// The Alternates pane: author the font's contextual alternates (calt) rule and trace
// what it does to a text. A Solid panel (html templates) on the panel host.
//
// Authoring: two ordered lists of glyph names (defaults and their alternates) and a mode.
// The draft is checked as it is typed (checkPairs), pairs whose names differ in base are
// flagged for review, and Set sends one setAlternates edit, which is undone as one step; a
// flagged pairing arrives as a proposal in Decisions instead. Cancel goes back to the rule
// as it stands, and Delete sends deleteAlternates. Nothing changes the font but those edits.
//
// Trace: the text (the Proof's own text unless one is typed here) as the rule reads it in the
// master in view: span, input, context, rule, output and origin before kerning. The calt
// switch is the Proof's (scene features calt on|off), so both show the same thing. It is the
// editor's simulation; export writes the same rule as GSUB, held to HarfBuzz by the tests.

import { render } from '../../vendor/solid/web/web.js';
import { For, Show, createSignal, createMemo } from '../../vendor/solid/solid-js/solid.js';
import { caltRule, checkPairs, proofTrace, MODES } from '../../core/alternates.js';

// Solid's html templates build a <template> when they load, so they load only where there is a
// document; Node tests import this file for its pure functions.
/** A <For> item: Solid 2.0 hands an accessor or a value depending on the list; read either. */
const val = (x) => (typeof x === 'function' ? x() : x);

const tpl = globalThis.document ? (await import('../../vendor/solid/html/html.js')).default.define({ For, Show }) : null;

/** Glyph names typed as a list: spaces, commas or new lines between them; "/name" works too. */
export function parseNames(text) {
  return String(text ?? '').split(/[\s,]+/).map((n) => n.replace(/^\//, '')).filter(Boolean);
}

/** The draft as the pane shows it: what Set would send, what stops it, and what needs review. Pure. */
export function draftModel(font, { defaults, alternates, mode }) {
  const d = parseNames(defaults), a = parseNames(alternates);
  const rule = caltRule(font);
  const { problems, review } = d.length || a.length ? checkPairs(font, d, a) : { problems: [], review: [] };
  const same = !!rule && rule.mode === mode && rule.pairs.length === d.length && rule.pairs.every((p, i) => p.default === d[i] && p.alternate === a[i]);
  const pairs = d.map((x, i) => ({ default: x, alternate: a[i] ?? null, review: review.some((r) => r.default === x) }));
  return {
    pairs, problems, review, same,
    canSet: d.length > 0 && !problems.length && !same,
    step: { op: 'setAlternates', args: { defaults: d, alternates: a, mode } },
  };
}

/** The draft the pane starts from: the rule as it stands, or empty lists. */
export function draftFromRule(font) {
  const rule = caltRule(font);
  return {
    defaults: (rule?.pairs ?? []).map((p) => p.default).join(' '),
    alternates: (rule?.pairs ?? []).map((p) => p.alternate).join(' '),
    mode: rule?.mode ?? 'class',
  };
}

/** @type {import('./index.js').Panel} */
export default {
  id: 'alternates',
  label: 'Alternates',
  icon: '⇄',
  title: 'Alternates: the contextual alternates (calt) rule and its trace',
  mount(el, { session, ui }) {
    function Pane() {
      const start = draftFromRule(session.state.font);
      const [defaults, setDefaults] = createSignal(start.defaults);
      const [alternates, setAlternates] = createSignal(start.alternates);
      const [mode, setMode] = createSignal(start.mode);
      const [typed, setTyped] = createSignal('');
      const [note, setNote] = createSignal('');
      const rule = createMemo(() => caltRule(ui.font()));
      const draft = createMemo(() => draftModel(ui.font(), { defaults: defaults(), alternates: alternates(), mode: mode() }));
      const traceText = createMemo(() => typed() || ui.proofText() || 'BOOKKEEPER');
      const trace = createMemo(() => proofTrace(ui.font(), traceText(), { master: ui.master(), enabled: ui.proofFeatures()?.calt !== false }));

      const reset = () => { const d = draftFromRule(session.state.font); setDefaults(d.defaults); setAlternates(d.alternates); setMode(d.mode); setNote(''); };
      const run = (steps, why) => {
        try {
          const r = session.tools.edit(steps, { why });
          setNote(r.proposal ? `Waiting in Decisions as ${r.proposal}: ${r.reason}` : `Done: ${why}. Undo takes it back.`);
        } catch (err) { setNote(err.message); }
      };
      const set = () => run([draft().step], `Contextual alternates: ${parseNames(defaults()).join(' ')} take ${parseNames(alternates()).join(' ')} (${mode()})`);
      const del = () => { run([{ op: 'deleteAlternates', args: {} }], 'Delete the contextual alternates rule'); reset(); };

      return tpl`
        <h3>Rule</h3>
        <Show when=${() => rule()} fallback=${tpl`<p class="muted small">No calt rule. Type the defaults and their alternates below, in the same order.</p>`}>
          <p class="small">${() => `${rule().pairs.length} pair${rule().pairs.length === 1 ? '' : 's'}, ${rule().mode} mode`}</p>
          <For each=${() => rule().problems}>${(p) => tpl`<p class="warn small">${p}</p>`}</For>
        </Show>
        <form class="alternates-form" data-alternates-form onSubmit=${(e) => { e.preventDefault(); if (draft().canSet) set(); }}>
          <label class="small">Defaults, in order
            <input data-alt-defaults spellcheck="false" autocomplete="off" placeholder="B C Ccedilla" value=${defaults} onInput=${(e) => setDefaults(e.target.value)} />
          </label>
          <label class="small">Alternates, in the same order
            <input data-alt-alternates spellcheck="false" autocomplete="off" placeholder="B.ss01 C.ss01 Ccedilla.ss01" value=${alternates} onInput=${(e) => setAlternates(e.target.value)} />
          </label>
          <label class="small">Mode
            <select data-alt-mode onChange=${(e) => setMode(e.target.value)}>
              ${MODES.map((m) => tpl`<option value=${m} selected=${() => mode() === m}>${m === 'class' ? 'class: after any default' : 'repeat: after the same default'}</option>`)}
            </select>
          </label>
          <ol class="plain small alternates-pairs">
            <For each=${() => draft().pairs}>${(p) => tpl`<li data-review=${() => (val(p).review ? 'yes' : null)}><code>${() => val(p).default}</code> → <code>${() => val(p).alternate ?? '?'}</code>${() => (val(p).review ? ' (check: the names differ)' : '')}</li>`}</For>
          </ol>
          <For each=${() => draft().problems}>${(p) => tpl`<p class="warn small">${p}</p>`}</For>
          <Show when=${() => draft().review.length}><p class="small">${() => 'A pairing whose names differ goes to Decisions for review before it applies.'}</p></Show>
          <div class="actions">
            <button type="submit" class="primary" data-alt-set disabled=${() => !draft().canSet}>Set rule</button>
            <button type="button" data-alt-cancel onClick=${reset}>Cancel</button>
            <button type="button" data-alt-delete disabled=${() => !rule()} onClick=${del}>Delete rule</button>
          </div>
          <Show when=${note}><p class="small" data-alt-note>${note}</p></Show>
        </form>
        <h3>Trace</h3>
        <label class="small"><input type="checkbox" data-alt-calt checked=${() => ui.proofFeatures()?.calt !== false} onChange=${(e) => session.canvas.setProofFeature('calt', e.target.checked)} /> calt in the proof (simulated)</label>
        <input data-alt-trace-text aria-label="Text to trace" spellcheck="false" autocomplete="off" placeholder=${() => ui.proofText() || 'BOOKKEEPER'} value=${typed} onInput=${(e) => setTyped(e.target.value)} />
        <p class="muted small">${() => `${trace().changed} glyph${trace().changed === 1 ? '' : 's'} replaced · origins in font units, before kerning`}</p>
        <div class="alternates-trace-wrap"><table class="small alternates-trace">
          <thead><tr><th>Text</th><th>Glyph</th><th>After</th><th>Rule</th><th>Drawn</th><th>x</th></tr></thead>
          <tbody>
            <For each=${() => trace().rows}>${(t) => tpl`<tr data-rule=${() => val(t).rule}>
              <td>${() => traceText().slice(val(t).span[0], val(t).span[1])}</td><td><code>${() => val(t).input}</code></td><td>${() => val(t).context ?? '—'}</td>
              <td>${() => val(t).rule ?? ''}</td><td><code>${() => val(t).output}</code></td><td>${() => Math.round(val(t).x)}</td></tr>`}</For>
          </tbody>
        </table></div>`;
    }
    el.textContent = '';
    return render(Pane, el);
  },
};
