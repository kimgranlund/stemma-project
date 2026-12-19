// The Alternates pane: author the font's contextual alternates (calt) rule and trace
// what it does to a text. A Solid panel (html templates) on the panel host.
//
// Authoring: two ordered lists of glyph names (defaults and their alternates) and a mode.
// Defaults can be added from the glyph in view or the last find; alternates can be named from
// the defaults by a suffix (.ss01). Set is disabled while the project's features.fea defines
// calt itself, since export would refuse the pair.
// The draft is checked as it is typed (checkPairs), pairs whose names differ in base are
// flagged for review, and Set sends one setAlternates edit, which is undone as one step; a
// flagged pairing arrives as a proposal in Decisions instead. Until the person types, the
// fields show the rule as it stands, so an undo or an agent's edit shows at once; Cancel
// drops what was typed. Delete sends deleteAlternates. Nothing changes the font but those edits.
//
// Trace: the text (the Proof's own text unless one is typed here) as the rule reads it in the
// master in view: span, input, the glyph before it, rule, output, origin and advance before kerning. The calt
// switch is the Proof's (scene features calt on|off), so both show the same thing. It is the
// editor's simulation; export writes the same rule as GSUB, held to HarfBuzz by the tests.

import { render } from '../../vendor/solid/web/web.js';
import { For, Show, createSignal, createMemo } from '../../vendor/solid/solid-js/solid.js';
import { caltRule, checkPairs, proofTrace, MODES } from '../../core/alternates.js';
import { defaultProofText } from '../../core/text.js';
import { defaultMasterOf, masterOfTarget } from '../../core/model.js';
import { keyText } from '../keyLabels.js';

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
export function draftModel(font, { defaults, alternates, mode }, { featureCode = null } = {}) {
  const d = parseNames(defaults), a = parseNames(alternates);
  const rule = caltRule(font);
  const { problems, review } = d.length || a.length ? checkPairs(font, d, a) : { problems: [], review: [] };
  // The rule keeps a mapping, not the typed order: a draft is the same when every default maps to the same alternate.
  const map = new Map((rule?.pairs ?? []).map((p) => [p.default, p.alternate]));
  const same = !!rule && rule.mode === mode && map.size === d.length && d.every((x, i) => map.get(x) === a[i]);
  const pairs = d.map((x, i) => ({ default: x, alternate: a[i] ?? null, review: review.some((r) => r.default === x) }));
  return {
    pairs, problems, review, same,
    // calt in the default master's features.fea and a Stemma rule cannot both build the font: export
    // refuses. The pane warns; Set stays open, since the CLI and the agent can set the rule anyway.
    feaCalt: feaCaltPath(font, featureCode),
    canSet: d.length > 0 && !problems.length && !same,
    step: { op: 'setAlternates', args: { defaults: d, alternates: a, mode } },
  };
}

/** The features.fea export reads (the default master's) when it defines calt, or null. Pure. */
export function feaCaltPath(font, featureCode) {
  const dir = defaultMasterOf(font)?.ufo?.dir;
  const hit = (featureCode ?? []).find((f) => f.definesCalt && (!f.ufo || f.ufo === dir));
  return hit ? hit.path : null;
}

/** Defaults typed so far plus more names, each once, keeping the order. Pure. */
export function addNames(defaults, names) {
  const have = parseNames(defaults);
  return [...have, ...names.filter((n, i) => n && !have.includes(n) && names.indexOf(n) === i)].join(' ');
}

/** Glyph names from addresses (a find's result, n/Bold/p1/n4 or n), each once, in the order found. */
export function namesFromAddresses(addresses) {
  const out = [];
  for (const a of addresses ?? []) { const name = String(a).split('/')[0]; if (name && !out.includes(name)) out.push(name); }
  return out;
}

/** Alternates named from the defaults by a suffix: B C and .ss01 give B.ss01 C.ss01. */
export function alternatesBySuffix(defaults, suffix) {
  const sfx = String(suffix ?? '').trim();
  if (!sfx) return '';
  return parseNames(defaults).map((n) => `${n}${sfx.startsWith('.') ? sfx : `.${sfx}`}`).join(' ');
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
  icon: 'arrows-left-right',
  title: 'Alternates: the contextual alternates (calt) rule and its trace',
  mount(el, { session, ui }) {
    function Pane() {
      // The draft follows the font's rule until the person types; edits() holds what they typed.
      const [edits, setEdits] = createSignal(null);
      const [typed, setTyped] = createSignal('');
      const [note, setNote] = createSignal(null); // { text, font }: shown while the font is the one it was written for
      const rule = createMemo(() => caltRule(ui.font()));
      const fields = createMemo(() => edits() ?? draftFromRule(ui.font()));
      const edit = (k, v) => { setEdits({ ...fields(), [k]: v }); setNote(null); };
      const draft = createMemo(() => draftModel(ui.font(), fields(), { featureCode: ui.featureCode() }));
      const [suffix, setSuffix] = createSignal('.ss01');
      const found = createMemo(() => namesFromAddresses(ui.highlight() ?? []));
      const add = (names) => edit('defaults', addNames(fields().defaults, names));
      // A setAlternates proposal already waiting: Set would file a second one.
      const waiting = createMemo(() => { ui.decisions(); return [...session.state.proposals.values()].some((p) => p.steps.some((st) => st.op === 'setAlternates')); });
      const shownNote = createMemo(() => { const n = note(); return n && n.font === ui.font() ? n.text : ''; });
      const traceText = createMemo(() => { ui.glyph(); return typed() || ui.proofText() || defaultProofText(ui.font(), session.glyphsInView()); });
      const trace = createMemo(() => proofTrace(ui.font(), traceText(), { master: masterOfTarget(ui.master()), enabled: ui.proofFeatures()?.calt !== false }));

      const cancel = () => { setEdits(null); setNote(null); };
      /** Send steps as one edit; the note says what happened. Returns true when it applied. */
      const run = (steps, why) => {
        try {
          const r = session.act('edit', { steps, why });
          setNote({ text: r.proposal ? `Waiting in Decisions as ${r.proposal}: ${r.reason}` : `Done: ${why}. Undo takes it back.`, font: session.state.font });
          return !r.proposal;
        } catch (err) { setNote({ text: err.message, font: session.state.font }); return false; }
      };
      const set = () => { const f = fields(); if (run([draft().step], `Contextual alternates: ${parseNames(f.defaults).join(' ')} take ${parseNames(f.alternates).join(' ')} (${f.mode})`)) setEdits(null); };
      const del = () => { if (run([{ op: 'deleteAlternates', args: {} }], 'Delete the contextual alternates rule')) setEdits(null); };

      /** @param {any} name @param {any} [count] @param {any} [actions] */
      const Head = (name, count = '', actions = '') => tpl`<div class="section-head"><h3><span class="section-title">${name}</span></h3><span class="section-count">${count}</span><span class="section-actions">${actions}</span></div>`;
      const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;

      return tpl`
        ${Head('Rule', () => (rule() ? `${plural(rule().pairs.length, 'pair')}, ${rule().mode}` : ''),
          tpl`<button type="button" class="icon-btn" data-alt-delete title="Delete the rule (undo brings it back)" aria-label="Delete rule" disabled=${() => !rule()} onClick=${del}><span class="icon icon-x" aria-hidden="true"></span></button>`)}
        <Show when=${() => rule()} fallback=${tpl`<div class="empty-state"><p>No calt rule yet. Type the defaults and their alternates, in the same order.</p></div>`}>
          <For each=${() => rule().problems}>${(p) => tpl`<p class="warn small">${p}</p>`}</For>
        </Show>
        <form class="alternates-form" data-alternates-form onSubmit=${(e) => { e.preventDefault(); if (draft().canSet && !waiting()) set(); }}>
          <label class="field-in"><span class="field-label">Defaults</span>
            <input data-alt-defaults spellcheck="false" autocomplete="off" placeholder="B C Ccedilla" aria-label="Defaults, in order" value=${() => fields().defaults} onInput=${(e) => edit('defaults', e.target.value)} />
          </label>
          <div class="alt-tools">
            <button type="button" data-alt-add-view title="Add the glyph in view to the defaults" onClick=${() => add([ui.glyph()])}>${() => `Add ${ui.glyph()}`}</button>
            <button type="button" data-alt-add-found disabled=${() => !found().length} title=${() => (found().length ? `The glyphs of the last find: ${found().join(' ')}` : null)} aria-describedby=${() => (found().length ? null : 'alt-found-hint')} onClick=${() => add(found())}>${() => (found().length ? `Add found glyphs (${found().length})` : 'Add found glyphs')}</button>
          </div>
          <Show when=${() => !found().length}><p class="muted small" id="alt-found-hint">${keyText('Find glyphs (⌘K, or find in the chat) to add them all at once.')}</p></Show>
          <label class="field-in"><span class="field-label">Alternates</span>
            <input data-alt-alternates spellcheck="false" autocomplete="off" placeholder="B.ss01 C.ss01" aria-label="Alternates, in the same order" value=${() => fields().alternates} onInput=${(e) => edit('alternates', e.target.value)} />
          </label>
          <div class="alt-tools">
            <label class="field-in alt-suffix"><span class="field-label">Suffix</span><input data-alt-suffix spellcheck="false" autocomplete="off" size="6" value=${suffix} onInput=${(e) => setSuffix(e.target.value)} /></label>
            <button type="button" data-alt-by-suffix title="Replace the alternates with the defaults plus the suffix" disabled=${() => !parseNames(fields().defaults).length || !suffix().trim()} onClick=${() => edit('alternates', alternatesBySuffix(fields().defaults, suffix()))}>Fill from suffix</button>
          </div>
          <label class="pane-row alt-mode"><span class="row-name">Applies</span>
            <select data-alt-mode onChange=${(e) => edit('mode', e.target.value)}>
              ${MODES.map((m) => tpl`<option value=${m} title=${m === 'class' ? 'class mode: after any default in the list' : 'repeat mode: only after the same default'} selected=${() => fields().mode === m}>${m === 'class' ? 'After any default' : 'After the same one'}</option>`)}
            </select>
          </label>
          <Show when=${() => draft().pairs.length}>
            ${Head('Pairs', () => draft().pairs.length)}
            <ol class="plain alternates-pairs">
              <For each=${() => draft().pairs}>${(p) => tpl`<li class="pane-row" data-review=${() => (val(p).review ? 'yes' : null)} title=${() => (val(p).review ? 'Check: the names differ, so this pairing goes to Decisions' : null)}>
                <code>${() => val(p).default}</code><span class="muted" aria-hidden="true">→</span><span class="visually-hidden"> becomes </span><code class="row-name">${() => val(p).alternate ?? '?'}</code>
                <Show when=${() => val(p).review}><span class="icon icon-warning" aria-hidden="true"></span></Show></li>`}</For>
            </ol>
          </Show>
          <For each=${() => draft().problems}>${(p) => tpl`<p class="warn small">${p}</p>`}</For>
          <Show when=${() => draft().review.length}><p class="small">${() => 'A pairing whose names differ goes to Decisions for review before it applies.'}</p></Show>
          <Show when=${() => draft().feaCalt}><p class="warn small" id="alt-fea" role="status" data-alt-fea>${() => `${draft().feaCalt} defines calt too, and export refuses a font with both. Delete the calt block in that file outside Stemma and reopen the project, or delete this rule.`}</p></Show>
          <div class="pane-actions">
            <button type="button" data-alt-cancel disabled=${() => !edits()} onClick=${cancel}>Cancel</button>
            <button type="submit" class="primary" data-alt-set aria-describedby=${() => (draft().feaCalt ? 'alt-fea' : null)} disabled=${() => !draft().canSet || waiting()}>Set rule</button>
          </div>
          <Show when=${() => edits() && draft().same}><p class="muted small">${'This is the rule as it stands (the rule keeps pairs, not the order typed).'}</p></Show>
          <Show when=${waiting}><p class="small">${'A rule change is waiting in Decisions: accept or reject it first.'}</p></Show>
          <Show when=${shownNote}><p class="small" data-alt-note>${shownNote}</p></Show>
        </form>
        ${Head('Trace', () => `${trace().changed} replaced`)}
        <label class="pane-row alt-calt" title="Contextual alternates (calt), simulated in the Proof; the font is not changed"><input type="checkbox" data-alt-calt checked=${() => ui.proofFeatures()?.calt !== false} onChange=${(e) => session.canvas.setProofFeature('calt', e.target.checked)} /><span class="row-name">calt in the proof (simulated)</span></label>
        <label class="field-in"><span class="field-label">Text</span>
          <input data-alt-trace-text aria-label="Text to trace" spellcheck="false" autocomplete="off" placeholder=${() => (ui.proofText() ? 'The Proof\'s text' : 'The glyphs in view')} value=${typed} onInput=${(e) => setTyped(e.target.value)} />
        </label>
        <Show when=${() => trace().missing.length}><p class="warn small">${() => `Not in this font: ${trace().missing.join(' ')}`}</p></Show>
        <ol class="plain alternates-trace">
          <For each=${() => trace().rows}>${(t) => tpl`<li class="pane-row" data-rule=${() => val(t).rule} title=${() => `${val(t).input} after ${val(t).context ?? 'nothing'}${val(t).rule ? `, replaced by ${val(t).rule}` : ''}; origin ${Math.round(val(t).x)}, advance ${Math.round(val(t).advance)} before kerning`}>
            <code>${() => val(t).input}</code><span class="muted" aria-hidden="true">→</span><span class="visually-hidden"> becomes </span><code class="row-name">${() => val(t).output}</code><Show when=${() => val(t).rule}><span class="visually-hidden"> by </span><span class="muted small" data-alt-rule>${() => val(t).rule}</span></Show><span class="visually-hidden"> advance </span><span class="row-value">${() => Math.round(val(t).advance)}</span></li>`}</For>
        </ol>`;
    }
    el.textContent = '';
    return render(Pane, el);
  },
};
