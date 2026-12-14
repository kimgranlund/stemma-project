// Reference records kept in the project's references/ folder (docs/design/specimen-ingestion.md):
// a specimen page read by the reference tool, its measured values and the model's judgement, one
// specimen-record/1 per file. Written by a save when a record changed, read back on open. Split
// from files.js, whose save and open hooks it extends. A record holds no pixels; the page itself
// is an attachment.

const DIR = 'references/';

/** Register the save and open hooks that keep reference records on disk, over the file service's session, store and hooks. */
export function keepReferences({ session, store, hooks }) {
  hooks.beforeSave.push(async (extra) => {
    const s = session.state;
    if (!s.referencesDirty || !s.references) return;
    for (const [id, rec] of s.references) extra.extraFiles[`${DIR}${id}.json`] = `${JSON.stringify(rec, null, 1)}\n`;
    s.referencesDirty = false;
  });

  hooks.afterOpen.push(async (out, { projectId: id }) => {
    const s = session.state;
    s.references = new Map();
    s.referencesDirty = false;
    if (!id || !store.readFiles) return;
    const saved = await store.readFiles({ projectId: id, prefix: DIR });
    for (const [path, text] of saved.filter(([p]) => p.endsWith('.json')).sort()) {
      try {
        const rec = JSON.parse(text);
        s.references.set(rec.id ?? path.slice(DIR.length, -5), rec);
      } catch {
        out.problems.push({ file: path, problem: 'not valid JSON', fix: 'Fix or delete the file; the reference record is not loaded.' });
      }
    }
    if (s.references.size) out.notes.push(`${s.references.size} reference record${s.references.size === 1 ? '' : 's'}: ${[...s.references.keys()].join(', ')}`);
  });
}
