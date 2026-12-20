// The Samples pane (issue #86): saved proof samples, recalled into the Proof
// scene, and compared against the exact bytes of a build, the last one made in
// this session or a file the designer picks. Samples are view state, so nothing
// here is an undo step; each button is the same call as the CLI's `sample` and
// `compare` lines (src/store/files.js).

import { createMemo, createSignal, onCleanup } from '../../vendor/solid/solid-js/solid.js';
import { solidPanel, tpl } from './solid.js';
import { textCharacters } from '../../core/text.js';
import { quoteWord } from '../../core/words.js';
import { createBinaryFaceSlot } from '../binaryFace.js';

/** @param {number} n @param {string} word */
const one = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
/** @param {string} t */
const clip = (t) => (t.length > 40 ? `${t.slice(0, 40)}…` : t);

/**
 * The saved samples and the save form, as plain data. Pure, so tests read it without a DOM.
 * @param {{ samples: any[], showing: { sample: string, occurrence: number | null } | null, proofText: string | null }} state
 */
export function samplesModel({ samples, showing, proofText }) {
  return {
    rows: samples.map((s) => ({
      name: s.name,
      text: `“${clip(s.text)}”`,
      on: showing?.sample === s.name,
      occurrence: s.occurrence == null ? null : `at ${textCharacters(s.text)[s.occurrence] ?? '?'} (${s.occurrence})`,
      build: s.from.kind === 'build' ? { digest: s.from.digest, short: `from build ${s.from.digest.slice(7, 15)}` } : null,
    })),
    showing: Boolean(showing),
    canSave: Boolean(proofText),
    saveText: proofText ? `“${clip(proofText)}”` : 'Open the Proof scene and type a text first.',
  };
}

/**
 * One comparison as plain data: which build, what differs and the active occurrence's gaps. Pure.
 * @param {any} r what compare returns
 */
export function compareModel(r) {
  const id = r.identity ?? {};
  return {
    sample: r.sample ?? null,
    digest: String(r.digest),
    digestShort: `${String(r.digest).slice(0, 19)}…`,
    status: !id.known ? 'not a build Stemma made' : id.superseded ? 'an earlier build' : id.stale ? 'built before the last change' : 'the latest build',
    notes: [id.note ?? '', r.sourceUnsaved ? r.sourceNote : '', r.targetNote ?? ''].filter(Boolean).join(' '),
    text: r.text,
    differs: r.differences ? `${one(r.differences, 'character')} differ` : null,
    measured: `on ${r.measured}.${r.missingInBinary.length ? ` Missing in the binary: ${r.missingInBinary.join(' ')}.` : ''}`,
    diffs: r.runs.filter((/** @type {any} */ x) => x.differences).map((/** @type {any} */ x) => ({ char: x.char, text: x.differences.join('; ') })),
    active: r.active ? {
      char: r.active.char ?? '',
      gaps: (r.active.gaps ?? []).map((/** @type {any} */ g) => ({ text: `${g.between.join('')}: ${g.source} in the source, ${g.binary} in the binary`, differs: g.source !== g.binary })),
    } : null,
    note: r.note,
  };
}

/** @type {import('./index.js').Panel} */
export default {
  id: 'samples',
  label: 'Samples',
  icon: 'quotes',
  title: 'Samples: saved proof texts, compared with the exact bytes of a build',
  mount: solidPanel(Pane),
};

/**
 * The pane, a Solid component.
 * @param {import('./index.js').PanelContext} ctx
 */
function Pane({ session, ui }) {
  const files = session.files;
  if (!files) return tpl`<p class="muted small">No project store is attached.</p>`;
  const face = createBinaryFaceSlot();
  let closed = false; // an answer that arrives after the pane closed draws nothing
  onCleanup(() => { closed = true; face.release(); });
  // Samples are view state the session does not emit for, so a change made here bumps changed().
  const [changed, setChanged] = createSignal(0);
  // What a screen reader is told: a deleted row is gone, so nothing else says it went. A Recall's button says it is pressed.
  const [said, setSaid] = createSignal('');
  const [error, setError] = createSignal(/** @type {string | null} */ (null));
  const [compared, setCompared] = createSignal(/** @type {{ model: ReturnType<typeof compareModel>, family: string | null } | null} */ (null));
  const listed = createMemo(() => {
    ui.font(); ui.proofText(); ui.log(); ui.proofOccurrence(); changed();
    try {
      const { samples, showing } = files.sample({ action: 'list' });
      return { model: samplesModel({ samples, showing, proofText: session.state.proofText }), failed: null };
    } catch (err) { return { model: null, failed: err instanceof Error ? err.message : String(err) }; }
  });
  /** @param {() => any} fn */
  const act = async (fn) => {
    setError(null);
    setSaid(''); // so the same words are said again
    try { await fn(); } catch (err) { if (!closed) setError(err instanceof Error ? err.message : String(err)); }
    if (!closed) setChanged((n) => n + 1);
  };
  /**
   * A button whose click takes the button away: focus, when it was there, goes to next's answer, or to the
   * popover itself (the Name field is disabled while the Proof has no text of its own), not to the page.
   * @param {Event} e @param {() => any} fn @param {(list: HTMLElement) => HTMLElement | null | undefined} next
   */
  const actAndGo = async (e, fn, next) => {
    const from = /** @type {HTMLElement} */ (e.currentTarget), pane = /** @type {HTMLElement} */ (from.closest('.panel-body'));
    const held = from.ownerDocument.activeElement === from;
    await act(fn);
    if (held && !closed && !from.isConnected) (next(pane) ?? /** @type {HTMLElement | null} */ (pane.closest('[popover]')))?.focus();
  };
  let latest = 0; // two quick compares can finish out of order; only the last one asked for is kept
  /** @param {Record<string, any>} input */
  const compare = async (input) => {
    const mine = ++latest;
    const r = await files.compare(input);
    if (mine !== latest || closed) return;
    const bytes = input.bytes ?? null;
    if (!bytes) { face.release(); setCompared({ model: compareModel(r), family: null }); return; }
    const loaded = await face.load(bytes, r.digest);
    // The pane closed (or a newer compare began) while the face loaded: let it go again.
    if (mine !== latest || closed) { if (face.current?.digest === r.digest) face.release(); return; }
    setCompared({ model: compareModel(r), family: loaded.family });
    if (loaded.error) setError(loaded.error);
  };
  /** @param {SubmitEvent} e */
  const save = (e) => {
    e.preventDefault();
    const form = /** @type {HTMLFormElement} */ (e.currentTarget);
    const data = new FormData(form);
    // The form stays mounted, so empty it once the save went through (a failed save keeps the typing).
    const at = String(data.get('occurrence') ?? '');
    act(async () => { const saved = session.act('sample', { action: 'save', name: String(data.get('name') ?? ''), text: session.state.proofText ?? '', ...(at ? { at } : {}) }); await saved; form.reset(); });
  };
  /** @param {Event} e */
  const pick = (e) => {
    const input = /** @type {HTMLInputElement} */ (e.currentTarget);
    const file = input.files?.[0];
    // Cleared so picking the same file again (a rebuilt download) fires change once more.
    input.value = '';
    if (!file) return;
    act(async () => {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const showing = files.samples.view?.sample ?? null;
      await compare({ ...(showing ? { sample: showing } : { text: session.state.proofText }), bytes, fileName: file.name });
    });
  };
  /** @template T @param {T | (() => T)} x @returns {T} */
  const item = (x) => (typeof x === 'function' ? /** @type {() => T} */ (x)() : x);
  const model = () => listed().model;
  // Rows are keyed by name, which is how a sample is addressed, so a Recall updates its row in place and keeps focus on it.
  const byName = (/** @type {{ name: string }} */ s) => s.name;
  /** @param {Event} e @param {string} name */
  const remove = (e, name) => {
    const at = model()?.rows.findIndex((r) => r.name === name) ?? 0;
    actAndGo(e, async () => { await session.recorded(`sample delete ${quoteWord(name)}`, () => files.sample({ action: 'delete', name })); setSaid(`Deleted ${name}`); }, (pane) => {
      const left = /** @type {NodeListOf<HTMLElement>} */ (pane.querySelectorAll('[data-act="delete"]'));
      return left[Math.min(at, left.length - 1)] ?? pane.querySelector('input[name="name"]:not([disabled])');
    });
  };
  /** @param {Event} e */
  const back = (e) => {
    const name = model()?.rows.find((r) => r.on)?.name;
    actAndGo(e, () => session.act('sample', { action: 'cancel' }), (pane) => [...pane.querySelectorAll('li')].find((li) => li.dataset.sample === name)?.querySelector('button'));
  };
  // A held Enter clicks whatever has focus, and Delete passes focus to the next Delete: without this it would empty the list.
  const noRepeat = (/** @type {KeyboardEvent} */ e) => { if (e.repeat && e.key === 'Enter') e.preventDefault(); };

  return tpl`
    <Show when=${model} fallback=${() => tpl`<p class="small" role="alert">${() => listed().failed}</p>`}>
      <h3>Saved samples</h3>
      <p class="visually-hidden" role="status" data-samples-said>${said}</p>
      <ul class="plain" onKeyDown=${noRepeat}>
        <For each=${() => model()?.rows ?? []} keyed=${byName} fallback=${tpl`<li class="muted small">No samples yet. Type a text in the Proof scene and save it here.</li>`}>${(x) => {
          const s = () => item(x);
          return tpl`<li data-sample=${() => s().name}>
            <button type="button" class="link-btn" data-act="recall" aria-pressed=${() => String(s().on)} onClick=${() => act(() => session.act('sample', { action: 'recall', name: s().name }))}>${() => s().name}</button>
            <span class="small">${() => s().text}</span><Show when=${() => !!s().occurrence}> <span class="muted">${() => s().occurrence}</span></Show><Show when=${() => !!s().build}> <span class="muted" title=${() => s().build?.digest}>${() => s().build?.short}</span></Show>
            <span class="small"><button type="button" class="link-btn" data-act="compare" aria-label=${() => `Compare ${s().name}`} onClick=${() => act(() => compare({ sample: s().name }))}>Compare</button> <button type="button" class="link-btn" data-act="delete" aria-label=${() => `Delete ${s().name}`} onClick=${(/** @type {Event} */ e) => remove(e, s().name)}>Delete</button></span>
          </li>`;
        }}</For>
      </ul>
      <Show when=${() => model()?.showing}><p class="small"><button type="button" class="link-btn" data-act="cancel" onClick=${back}>Back to the text before the recall</button></p></Show>
      <h3>Save the proof text</h3>
      <form data-form="save" onSubmit=${save}>
        <p class="muted">${() => model()?.saveText}</p>
        <label>Name <input name="name" required size="10" disabled=${() => !model()?.canSave} /></label>
        <label>Occurrence <input name="occurrence" size="6" placeholder="last E" disabled=${() => !model()?.canSave} /></label>
        <button type="submit" disabled=${() => !model()?.canSave}>Save</button>
      </form>
      <h3>Compare with a downloaded file</h3>
      <p class="small muted">Compare runs on the last build of this session. To check the file you received, pick it here; it is named by its SHA-256, not its file name.</p>
      <label>Font file <input type="file" data-act="pick" accept=".otf,.ttf,font/otf,font/ttf" onChange=${pick} /></label>
      <Show when=${error}><p class="small" role="alert">${error}</p></Show>
      <Show when=${compared}>${() => {
        const c = compared();
        if (!c) return null;
        const m = c.model;
        return tpl`<section class="small" data-compared>
          <p><Show when=${!!m.sample}><strong>${m.sample}</strong> against </Show><code title=${m.digest}>${m.digestShort}</code>: ${m.status}.</p>
          <p class="muted">${m.notes}</p>
          <Show when=${!!c.family}><p class="compare-face" style=${`font-family: '${c.family}'; font-size: 32px; margin: var(--inset) 0 /* raw px: a proof of the built face at a fixed specimen size, not chrome */`}>${m.text}</p></Show>
          <p><Show when=${!!m.differs} fallback="The source and the binary agree"><strong>${m.differs}</strong></Show> ${m.measured}</p>
          <Show when=${m.diffs.length > 0}><ul class="plain"><For each=${m.diffs}>${(y) => { const d = item(y); return tpl`<li><code>${d.char}</code> ${d.text}</li>`; }}</For></ul></Show>
          <Show when=${!!m.active}>
            <p>Around the active <code>${m.active?.char}</code>:</p>
            <ul class="plain"><For each=${m.active?.gaps ?? []} fallback=${tpl`<li class="muted">No gap on either side.</li>`}>${(y) => { const g = item(y); return tpl`<li>${g.text}<Show when=${g.differs}> <strong>differs</strong></Show></li>`; }}</For></ul>
          </Show>
          <p class="muted">${m.note}</p>
        </section>`;
      }}</Show>
    </Show>`;
}
