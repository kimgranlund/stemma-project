// Reference records kept in the project's references/ folder (docs/design/specimen-ingestion.md):
// a specimen page read by the reference tool, its measured values and the model's judgement, one
// specimen-record/1 per file. Written by a save when a record changed, read back on open. Split
// from files.js, whose save and open hooks it extends. A record holds no pixels; the page itself
// is an attachment. The session owns the records (P1): this file reads them and tells the session
// when they are saved or loaded.

const DIR = 'references/';
const PINS = 'settings/collections.json';
const ID = /^[a-z0-9]+(-[a-z0-9]+)*$/;

/** @typedef {{ beforeSave: Array<(extra: any) => Promise<void>>, afterSave: Array<(extra: any) => void>, afterOpen: Array<(out: any, opened: any) => Promise<void>>, dirty: Array<() => boolean> }} SaveHooks */

/**
 * Register the save and open hooks that keep reference records on disk, over the file service's
 * session, store and hooks. Unsaved records make the project dirty; they count as saved only once
 * the store has written them.
 * @param {{ session: any, store: any, hooks: SaveHooks }} parts
 */
export function keepReferences({ session, store, hooks }) {
  // Which pins (by the registry's project) and which records (by the session's map of them) are as the files say. A change
  // made while a project opens comes before its files are read, and then they are not: the save that writes over one is told (extra.unread).
  /** @type {number | null} */
  let pinsRead = null;
  /** @type {object | null} */
  let recordsRead = null;
  /** The records a save has written, which are then as their files say. @type {WeakMap<object, Set<string>>} */
  const written = new WeakMap();
  const unsaved = () => (session.state.referencesRev ?? 0) !== (session.state.referencesSavedRev ?? 0);
  const registry = session.numerals;
  hooks.dirty.push(unsaved);
  if (registry) {
    hooks.dirty.push(() => registry.dirty);
    hooks.beforeSave.push(async extra => {
      if (!registry.dirty) return;
      if (pinsRead !== registry.project) (extra.unread ??= []).push(PINS);
      extra.extraFiles[PINS] = JSON.stringify(registry.pins, null, 1) + '\n';
      extra.collectionsRev = registry.revision;
    });
    hooks.afterSave.push(extra => {
      if (extra.collectionsRev == null) return;
      registry.saved(extra.collectionsRev);
      pinsRead = registry.project;
    });
    hooks.afterOpen.push(async (out, { projectId, generation }) => {
      if (!projectId || !store.readFiles || generation !== registry.project) return;
      const before = registry.revision;
      let parsed = false;
      try {
        const [entry] = await store.readFiles({ projectId, paths: [PINS] });
        if (entry && (before !== registry.revision || registry.dirty)) return;
        pinsRead = generation; // one that is refused below is named by its problem
        if (!entry) return;
        let pins;
        try { pins = JSON.parse(entry[1]); }
        catch { throw new Error('Invalid collection pins. Supply a JSON array of exact releases.'); }
        parsed = true;
        await registry.restore(pins);
      } catch (err) {
        if (generation === registry.project) out.problems.push({ file: PINS, problem: String(err),
          fix: 'Check the collection pins and install the exact approved releases.', places: [{ kind: parsed ? 'refused' : 'not-json', file: PINS, at: [] }] });
      }
    });
  }
  hooks.beforeSave.push(async (extra) => {
    const records = session.state.references;
    if (!unsaved() || !records) return;
    for (const [id, rec] of records) {
      // An id becomes a file name: only a kebab-case one is written, so no record reaches outside references/.
      if (!ID.test(id) || rec?.id !== id) continue;
      if (recordsRead !== records && !written.get(records)?.has(id)) (extra.unread ??= []).push(`${DIR}${id}.json`);
      extra.extraFiles[`${DIR}${id}.json`] = `${JSON.stringify(rec, null, 1)}\n`;
    }
    // The revision rides on this save's own extra, so overlapping saves each mark only what they wrote.
    extra.referencesRev = session.state.referencesRev;
    extra.referencesProject = session.font.project?.manifest?.id ?? null;
  });
  hooks.afterSave.push((extra) => {
    // A save that lands after another project opened marks nothing in the new one.
    if (extra.referencesRev != null && extra.referencesProject === (session.font.project?.manifest?.id ?? null)) {
      session.referencesSaved(extra.referencesRev);
      written.set(session.state.references, new Set([...session.state.references.keys()].filter((id) => `${DIR}${id}.json` in extra.extraFiles)));
    }
  });

  hooks.afterOpen.push(async (out, { projectId: id, generation, references }) => {
    const current = () => generation === registry?.project && references === session.state.references && !session.state.referencesRev;
    if (!current()) return;
    /** @type {Array<[string, any]>} */
    const entries = [];
    const problem = (/** @type {string} */ name, /** @type {string} */ why, /** @type {import('../core/problemIds.js').ProblemKind} */ kind = 'refused') => out.problems.push({ file: `${DIR}${name}.json`, problem: why, fix: 'Fix or delete the file; the reference record is not loaded.', places: [{ kind, file: `${DIR}${name}.json`, at: [] }] });
    if (id && store.readFiles) {
      const saved = await store.readFiles({ projectId: id, prefix: DIR });
      if (!current() || (session.font.project?.manifest?.id ?? null) !== id) return; // another project opened meanwhile
      for (const [path, text] of saved.filter(([p]) => p.endsWith('.json')).sort()) {
        const name = path.slice(DIR.length, -'.json'.length);
        try { entries.push([name, JSON.parse(text)]); } catch { problem(name, 'not valid JSON', 'not-json'); }
      }
    }
    // The session checks each record and keeps the sound ones (P1).
    for (const r of session.loadReferences(entries)) problem(r.name, r.problem);
    const records = recordsRead = session.state.references;
    if (records.size) out.notes.push(`${records.size} reference record${records.size === 1 ? '' : 's'}: ${[...records.keys()].join(', ')}`);
  });
}
