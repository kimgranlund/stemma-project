// The Samples pane (issue #86): saved proof samples, recalled into the Proof
// scene, and compared against the exact bytes of a build, the last one made in
// this session or a file the designer picks. Samples are view state, so nothing
// here is an undo step; each button is the same call as the CLI's `sample` and
// `compare` lines (src/store/files.js).

import { escapeHtml } from '../../core/html.js';
import { textCharacters } from '../../core/text.js';
import { createBinaryFaceSlot } from '../binaryFace.js';

const one = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

/**
 * The saved samples, the save form and the last comparison. Pure, so tests can read it without a DOM.
 * @param {{ samples: any[], showing: { sample: string, occurrence: number | null } | null, proofText: string | null, compared?: any, family?: string | null, error?: string | null }} state
 */
export function samplesHtml({ samples, showing, proofText, compared = null, family = null, error = null }) {
  const rows = samples.map((s) => {
    const on = showing?.sample === s.name;
    const occ = s.occurrence == null ? '' : ` <span class="muted">at ${escapeHtml(textCharacters(s.text)[s.occurrence] ?? '?')} (${s.occurrence})</span>`;
    const from = s.from.kind === 'build' ? ` <span class="muted" title="${escapeHtml(s.from.digest)}">from build ${escapeHtml(s.from.digest.slice(7, 15))}</span>` : '';
    return `<li data-sample="${escapeHtml(s.name)}">
      <button type="button" class="link-btn" data-act="recall" aria-pressed="${on}">${escapeHtml(s.name)}</button>
      <span class="small">“${escapeHtml(s.text.length > 40 ? `${s.text.slice(0, 40)}…` : s.text)}”</span>${occ}${from}
      <span class="small"><button type="button" class="link-btn" data-act="compare">Compare</button> <button type="button" class="link-btn" data-act="delete">Delete</button></span>
    </li>`;
  }).join('') || '<li class="muted small">No samples yet. Type a text in the Proof scene and save it here.</li>';
  const canSave = Boolean(proofText);
  return `
    <h3>Saved samples</h3><ul class="plain">${rows}</ul>
    ${showing ? '<p class="small"><button type="button" class="link-btn" data-act="cancel">Back to the text before the recall</button></p>' : ''}
    <h3>Save the proof text</h3>
    <form data-form="save" class="small">
      <p class="muted">${canSave ? `“${escapeHtml(proofText.length > 40 ? `${proofText.slice(0, 40)}…` : proofText)}”` : 'Open the Proof scene and type a text first.'}</p>
      <label>Name <input name="name" required size="10" ${canSave ? '' : 'disabled'}></label>
      <label>Occurrence <input name="occurrence" size="6" placeholder="last E" ${canSave ? '' : 'disabled'}></label>
      <button type="submit" ${canSave ? '' : 'disabled'}>Save</button>
    </form>
    <h3>Compare with a downloaded file</h3>
    <p class="small muted">Compare runs on the last build of this session. To check the file you received, pick it here; it is named by its SHA-256, not its file name.</p>
    <label class="small">Font file <input type="file" data-act="pick" accept=".otf,.ttf,font/otf,font/ttf"></label>
    ${error ? `<p class="small" role="alert">${escapeHtml(error)}</p>` : ''}
    ${compared ? compareHtml(compared, family) : ''}`;
}

/** One comparison: which build, what differs and the active occurrence's gaps. Pure. */
export function compareHtml(r, family = null) {
  const id = r.identity ?? {};
  const head = `${r.sample ? `<strong>${escapeHtml(r.sample)}</strong> against ` : ''}<code title="${escapeHtml(r.digest)}">${escapeHtml(String(r.digest).slice(0, 19))}…</code>`;
  const status = !id.known ? 'not a build Stemma made' : id.superseded ? 'an earlier build' : id.stale ? 'built before the last change' : 'the latest build';
  const rendered = family ? `<p class="compare-face" style="font-family: '${escapeHtml(family)}'; font-size: 32px; margin: 4px 0">${escapeHtml(r.text)}</p>` : '';
  const diffs = r.runs.filter((x) => x.differences).map((x) => `<li><code>${escapeHtml(x.char)}</code> ${x.differences.map(escapeHtml).join('; ')}</li>`).join('');
  const gaps = (r.active?.gaps ?? []).map((g) => `<li>${escapeHtml(g.between.join(''))}: ${g.source} in the source, ${g.binary} in the binary${g.source === g.binary ? '' : ' <strong>differs</strong>'}</li>`).join('');
  return `
    <section class="small" data-compared>
      <p>${head}: ${status}.</p>
      <p class="muted">${escapeHtml(id.note ?? '')}${r.sourceUnsaved ? ` ${escapeHtml(r.sourceNote)}` : ''}${r.targetNote ? ` ${escapeHtml(r.targetNote)}` : ''}</p>
      ${rendered}
      <p>${r.differences ? `<strong>${one(r.differences, 'character')} differ</strong>` : 'The source and the binary agree'} on ${escapeHtml(r.measured)}.${r.missingInBinary.length ? ` Missing in the binary: ${r.missingInBinary.map(escapeHtml).join(' ')}.` : ''}</p>
      ${diffs ? `<ul class="plain">${diffs}</ul>` : ''}
      ${r.active ? `<p>Around the active <code>${escapeHtml(r.active.char ?? '')}</code>:</p><ul class="plain">${gaps || '<li class="muted">No gap on either side.</li>'}</ul>` : ''}
      <p class="muted">${escapeHtml(r.note)}</p>
    </section>`;
}

/** @type {import('./index.js').Panel} */
export default {
  id: 'samples',
  label: 'Samples',
  icon: '❝',
  title: 'Samples: saved proof texts, compared with the exact bytes of a build',
  mount(el, { session, ui }) {
    const files = session.files;
    if (!files) { el.innerHTML = '<p class="muted small">No project store is attached.</p>'; return undefined; }
    const face = createBinaryFaceSlot();
    let compared = null;
    let family = null;
    let error = null;
    const ac = new AbortController(); // P7: the listeners go when the pane closes
    const on = { signal: ac.signal };
    const draw = () => {
      if (ac.signal.aborted) return; // an answer that arrives after the pane closed draws nothing
      try {
        const { samples, showing } = files.sample({ action: 'list' });
        el.innerHTML = samplesHtml({ samples, showing, proofText: session.state.proofText, compared, family, error });
      } catch (err) {
        el.innerHTML = `<p class="small" role="alert">${escapeHtml(err.message)}</p>`;
      }
    };
    const act = async (fn) => {
      error = null;
      try { await fn(); } catch (err) { error = err.message; }
      draw(); // samples are view state the session does not emit for, so the pane redraws itself
    };
    let latest = 0; // two quick compares can finish out of order; only the last one asked for is kept
    const compare = async (input) => {
      const mine = ++latest;
      const r = await files.compare(input);
      if (mine !== latest || ac.signal.aborted) return;
      const bytes = input.bytes ?? null;
      if (!bytes) { face.release(); compared = r; family = null; return; }
      const loaded = await face.load(bytes, r.digest);
      // The pane closed (or a newer compare began) while the face loaded: let it go again.
      if (mine !== latest || ac.signal.aborted) { if (face.current?.digest === r.digest) face.release(); return; }
      compared = r;
      family = loaded.family;
      if (loaded.error) error = loaded.error;
    };
    el.addEventListener('click', (e) => {
      const b = /** @type {HTMLElement} */ (e.target).closest('button[data-act]');
      if (!b) return;
      const name = b.closest('[data-sample]')?.getAttribute('data-sample');
      const which = b.getAttribute('data-act');
      if (which === 'recall') act(() => files.sample({ action: 'recall', name }));
      else if (which === 'cancel') act(() => files.sample({ action: 'cancel' }));
      else if (which === 'delete') act(() => files.sample({ action: 'delete', name }));
      else if (which === 'compare') act(() => compare({ sample: name }));
    }, on);
    el.addEventListener('submit', (e) => {
      e.preventDefault();
      const form = /** @type {HTMLFormElement} */ (e.target);
      const data = new FormData(form);
      act(() => files.sample({ action: 'save', name: String(data.get('name') ?? ''), text: session.state.proofText ?? '', occurrence: String(data.get('occurrence') ?? '') || null }));
    }, on);
    el.addEventListener('change', (e) => {
      const input = /** @type {HTMLInputElement} */ (e.target);
      if (input.getAttribute('data-act') !== 'pick' || !input.files?.[0]) return;
      const file = input.files[0];
      act(async () => {
        const bytes = new Uint8Array(await file.arrayBuffer());
        const showing = files.samples.view?.sample ?? null;
        await compare({ ...(showing ? { sample: showing } : { text: session.state.proofText }), bytes, fileName: file.name });
      });
    }, on);
    const stop = ui.effect(() => [ui.font(), ui.proofText(), ui.log(), ui.proofOccurrence()], draw);
    return () => { stop(); ac.abort(); face.release(); };
  },
};
