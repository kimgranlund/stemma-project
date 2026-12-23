// Saved proof samples and the receipts of built fonts, in the files service: the sample book
// (samples.js) of the open project, the bytes of the last build kept in memory, the sample tool and
// compare. Split from files.js; the book is saved by each save and read back on open.

import { createSampleBook, occurrenceIndex, SAMPLES_FILE, BUILDS_FILE } from './samples.js';
import { textCharacters } from '../core/text.js';
import { digestOf } from '../core/digest.js';
import { settingsOf } from '../core/model.js';
import { callerLabel, decide } from '../core/policy.js';

/**
 * sample and compare over a file service's session and store. register(hooks) adds the save and
 * open hooks; clear() drops the book when another font loads, and addBuilds keeps an export's
 * receipts and bytes.
 * @param {{ session: any, store: any, projectId: () => string | null, dirty: () => boolean }} parts
 */
export function proofSamples({ session, store, projectId, dirty }) {
  let samples = createSampleBook(); // saved proof samples and build receipts (src/store/samples.js)
  let lastBuilt = new Map(); // digest -> bytes of the last export's fonts, kept in memory only
  let knownSampleFiles = false;

  /**
   * Saved proof samples: view state, so nothing here is an undo step.
   *   save    { name, text, size, direction, language, features, from, occurrence, group }
   *   list | recall { name, occurrence } | step { by } | cancel | delete { name }
   * A caller whose edits are held as proposals (an MCP client, a web page) may save a new sample, but not save
   * over one or delete one: there is no proposal to hold that as, and no undo. CI may, as its samples never leave its session.
   * Recall shows the sample's text in the Proof scene; cancel puts back what showed before.
   * @param {{ action?: string, name?: string, by?: number, occurrence?: string | number | null, [field: string]: any }} [input]
   */
  function sample(input = {}) {
    const r = sampleAction(input);
    // The Proof scene marks the active occurrence of the sample showing (view state, like the text).
    const v = samples.view;
    let s = null;
    try { s = v ? samples.get(v.sample) : null; } catch { s = null; } // the sample showing was deleted
    session.canvas.setProofOccurrence?.(s ? { sample: s.name, index: v.occurrence, text: s.text } : null);
    return r;
  }
  /** Refuse a caller whose edits the policy holds as proposals. @param {string} what @param {string} instead */
  function notHeld(what, instead) {
    const who = session.callerNow?.() ?? 'person';
    if (decide(who, { glyphs: 1 }, settingsOf(session.font).agent).verdict === 'propose') throw new Error(`sample: ${callerLabel(who)} may not ${what}; ${instead}`);
  }
  /** @param {{ action?: string, name?: string, by?: number, occurrence?: string | number | null, [field: string]: any }} [input] */
  function sampleAction({ action = 'list', name, by = 1, occurrence, ...rest } = {}) {
    if (action === 'list') return { samples: samples.list(), groups: samples.groups(), showing: samples.view };
    if (action === 'save') {
      const there = samples.under(name);
      if (there) notHeld(`save over the sample "${there.name}"`, 'give the new one another name');
      const r = samples.save({ name, occurrence, ...rest }, { font: session.font });
      return { saved: r.sample.name, replaced: r.replaced, sample: r.sample, note: 'Samples are saved with the project on the next save; they are view state, not an undo step.' };
    }
    if (action === 'recall') {
      const before = session.state.proofText;
      const r = samples.recall(name, { occurrence, font: session.font });
      r.replaced = r.replaced ? { ...r.replaced, proofText: before } : { sample: null, proofText: before };
      recallStack = r.replaced;
      session.canvas.setProofText(r.sample.text);
      return { showing: r.sample.name, text: r.sample.text, occurrence: r.occurrence, char: textOf(r.sample, r.occurrence), size: r.sample.size, from: r.sample.from };
    }
    if (action === 'step') {
      const v = samples.step(Number(by) || 1);
      return { showing: v.sample, occurrence: v.occurrence, char: textOf(samples.get(v.sample), v.occurrence) };
    }
    if (action === 'cancel') {
      samples.cancel();
      const back = recallStack;
      recallStack = null;
      if (back) session.canvas.setProofText(back.proofText ?? null);
      return { showing: back?.sample ?? null, occurrence: back?.occurrence ?? null, text: session.state.proofText };
    }
    if (action === 'delete') session.refuseDesignersStep?.('sample', 'delete a saved sample', 'Ask them to do it in Stemma.');
    if (action === 'delete') return { deleted: samples.delete(name).name };
    throw new Error(`sample: the actions are save, list, recall, step, cancel and delete, not ${action}`);
  }
  let recallStack = null;
  const textOf = (s, i) => (i == null ? null : textCharacters(s.text)[i] ?? null);

  /**
   * A sample (or a text) in the source against the exact bytes of a build. The
   * bytes are the ones given (a file the person picked), else the build named by
   * digest, else the last build. They are named by digest, never by file name, so
   * an earlier build saved under the same name is told apart.
   */
  async function compare({ sample: name = null, text = null, bytes = null, fileName = null, digest = null, targetId = null, occurrence = null } = {}) {
    const s = name ? samples.get(name) : null;
    const t = text ?? s?.text;
    if (!t) throw new Error('compare: give a sample name or some text');
    const view = samples.view;
    const active = occurrence != null ? occurrenceIndex(t, occurrence, session.font) : view && s && view.sample === s.name ? view.occurrence : s?.occurrence ?? null;
    let b = bytes;
    let d = digest ?? (s?.from.kind === 'build' ? s.from.digest : null);
    if (b) d = await digestOf(b);
    else if (d) b = lastBuilt.get(d) ?? null;
    else if (lastBuilt.size) [[d, b]] = [...lastBuilt].slice(-1);
    if (!b) throw new Error(d ? `compare: the bytes of ${d} are no longer held; give the file itself.` : 'compare: no build yet in this session. Export otf, ttf or variable first, or give the file.');
    const identity = samples.identify({ digest: d, fileName, rev: session.font.rev });
    if (!projectId()) throw new Error('compare: save the project first; the source side is read from the saved project.');
    const r = await store.compareSample({ projectId: projectId(), text: t, bytes: b, targetId: targetId ?? ('build' in identity ? identity.build.targetId : null), active });
    return {
      ...(s ? { sample: s.name } : {}), text: t, digest: d, identity,
      ...(dirty() ? { sourceUnsaved: true, sourceNote: 'The source side is the last save; there are unsaved changes since.' } : {}),
      ...r,
    };
  }

  /** @param {{ beforeSave: Array<(extra: any) => Promise<void>>, afterOpen: Array<(out: any, opened: any) => Promise<void>> }} hooks */
  function register(hooks) {
    hooks.beforeSave.push(async (extra) => {
      const { samples: list, builds } = samples.toJSON();
      if (list.length || knownSampleFiles) extra.extraFiles[SAMPLES_FILE] = JSON.stringify({ samples: list }, null, 2) + '\n';
      if (builds.length) extra.extraFiles[BUILDS_FILE] = JSON.stringify({ builds }, null, 2) + '\n';
      if (list.length) knownSampleFiles = true;
    });

    hooks.afterOpen.push(async (out, { projectId: id }) => {
      samples = createSampleBook();
      lastBuilt = new Map();
      knownSampleFiles = false;
      if (!id || !store.readFiles) return;
      const read = new Map(await store.readFiles({ projectId: id, paths: [SAMPLES_FILE, BUILDS_FILE] }));
      // Every save writes the samples again, so ones that cannot be read are lost with it; the receipts wait for a build.
      const parse = (path, key) => {
        const text = read.get(path);
        if (text == null) return [];
        try { return JSON.parse(text)[key] ?? []; } catch { out.problems.push({ file: path, problem: 'not valid JSON', fix: 'Fix or delete the file.', places: [{ kind: 'not-json', file: path, at: [] }], ...(path === SAMPLES_FILE ? { altered: true } : {}) }); return []; }
      };
      samples = createSampleBook({ samples: parse(SAMPLES_FILE, 'samples'), builds: parse(BUILDS_FILE, 'builds') });
      knownSampleFiles = read.has(SAMPLES_FILE);
    });
  }

  return {
    sample, compare, register,
    /** Another font is loading: its samples are read by the open hook, not these. */
    clear() { samples = createSampleBook(); lastBuilt = new Map(); recallStack = null; },
    /**
     * An export's fonts: their receipts go in the book, their bytes stay until the next build.
     * @param {Array<{ digest: string, bytes: Uint8Array }>} builds
     * @param {{ rev: number, at: string }} when
     */
    addBuilds(builds, when) {
      const receipts = samples.addBuilds(builds, when);
      lastBuilt = new Map(builds.map((b) => [b.digest, b.bytes]));
      return receipts;
    },
    get book() { return samples; },
  };
}
