// Checkpoints: a named snapshot of every glyph, saved with the project in history/checkpoints/,
// and restore, which puts the glyphs back as one edit. Split from files.js.

import { CALLER_KINDS } from '../core/policy.js';
import { ensureGlyphIds } from './project.js';
import { makeCheckpoint, planRestore, parseCheckpoint, checkpointPath, checkpointScope, safetyName } from './checkpoints.js';
import { ulid } from '../core/ids.js';
import { restoreOverChanged } from '../core/intermediateList.js';

/** checkpoint, checkpoints and restore over a file service's store, session and save. */
export function checkpointTools({ session, store, now, save, projectId, forceFull = () => {} }) {
  /** The last checkpoint a restore took, and the font it holds: every change makes a new font object. @type {{ font: any, name: string, taken: { checkpoint: string } } | null} */
  let safety = null;
  /**
   * The checkpoints whose save failed, by what was asked for and what they hold: the id each was given. One can be there
   * all the same, or come with the next recovery, so the same one asked for again goes by its id (#889). @type {Map<string, string>}
   */
  const failed = new Map();
  const requireStore = (what) => { if (!store.readFiles) throw new Error(`${what}: this store cannot read project files.`); };

  /** The checkpoints, oldest first, and the files in their folder that hold no whole one. @returns {Promise<{ all: any[], broken: string[] }>} */
  async function readCheckpoints() {
    requireStore('checkpoints');
    if (!projectId()) return { all: [], broken: [] };
    const files = await store.readFiles({ projectId: projectId(), prefix: 'history/checkpoints/' });
    const read = files.filter(([p]) => p.endsWith('.json')).map(([path, t]) => ({ path, c: parseCheckpoint(t) }));
    const broken = read.filter((r) => !r.c).map((r) => r.path);
    return { broken, all: read.flatMap((r) => r.c ?? []).sort((a, b) => (a.t < b.t ? -1 : a.t > b.t ? 1 : a.id < b.id ? -1 : 1)) };
  }

  /**
   * Save, and snapshot every glyph under a name, in the same journaled write.
   * @param {{ name?: string, why?: string }} [opts]
   */
  async function checkpoint({ name, why = '' } = {}) {
    requireStore('checkpoint');
    ensureGlyphIds(session.font);
    const { font } = session, asked = { name, why, now: now(), id: ulid(now()) };
    session.keepNumbers(font); // before the save, during which an undo can turn a counter back
    let { checkpoint: c, files } = await makeCheckpoint(font, asked);
    const key = JSON.stringify([projectId(), name, { ...c, id: null, name: null, t: null }]);
    const before = failed.get(key);
    if (before) ({ checkpoint: c, files } = await makeCheckpoint(font, { ...asked, id: before }));
    const r = await save({ extraFiles: files, quiet: true }).catch((/** @type {any} */ err) => { failed.set(key, c.id); throw err; });
    failed.delete(key);
    // The save leaves a checkpoint file that is there as it is (project.js), so the answer is the one on disk. It is saved
    // by now: when it cannot be read back, that is no reason to say it failed, and what was sent is the answer.
    if (before) c = parseCheckpoint((await store.readFiles({ projectId: projectId(), paths: [checkpointPath(before)] }).catch(() => []))[0]?.[1]) ?? c;
    session.record({ tool: 'checkpoint', name: c.name });
    return { checkpoint: c.name, id: c.id, glyphs: Object.keys(c.glyphs).length, saved: r.saved };
  }

  /** The project's checkpoints, oldest first, then each file that should be one and is not whole: { file, problem }. */
  async function checkpoints() {
    const { all, broken } = await readCheckpoints();
    return [...all.map((c) => ({ id: c.id, name: c.name, t: c.t, why: c.why, glyphs: Object.keys(c.glyphs).length, scope: checkpointScope(c) })), ...broken.map((file) => ({ file, problem: 'This checkpoint is not whole, so it cannot be restored. Put the file back from a copy of the project, or open it with the Stemma that made it.' }))];
  }

  /**
   * Put the glyphs back as they were at a checkpoint (by name, the newest with
   * that name, or by id), as one edit: restoreGlyphs. A "Before restore"
   * checkpoint is taken first, so the restore can be undone after a reload too.
   * Over the agent's review threshold the agent's restore is a proposal, like any of its edits (src/core/policy.js).
   * @param {{ checkpoint?: string, caller?: import('../core/policy.js').CallerKind, turn?: number | null, hold?: boolean, replay?: boolean }} [opts] caller: who asks, turn: the chat request it answers, and hold: a replayed restore that was held for that request, all taken before the store's reads.
   */
  async function restore({ checkpoint: ref, caller, turn = null, hold = false, replay = false } = {}) {
    // Who asks is taken by the caller before the store's reads, so the edit after them is judged right.
    if (!CALLER_KINDS.includes(/** @type {any} */ (caller))) throw new Error(`restore: say who asks (caller ${CALLER_KINDS.join(', ')}), not ${JSON.stringify(caller)}`);
    const { all, broken } = await readCheckpoints();
    const names = `Checkpoints: ${all.map((x) => x.name).join(', ') || 'none yet'}${broken.length ? `. Not whole, so not restorable: ${broken.join(', ')}` : ''}`;
    if (!ref) throw new Error(`restore: name a checkpoint. ${names}`);
    const c = all.find((x) => x.id === ref) ?? all.filter((x) => x.name.toLowerCase() === String(ref).toLowerCase()).pop();
    if (!c) throw new Error(`restore: no checkpoint "${ref}". ${names}`);
    const plan = await planRestore(session.font, c, async (paths) => new Map(await store.readFiles({ projectId: projectId(), paths })));
    if (!plan.project && !Object.keys(plan.args.glyphs).length && Object.keys(session.font.glyphs).join('\n') === c.order.filter((n) => session.font.glyphs[n]).join('\n')) {
      return { restored: c.name, unchanged: true, scope: plan.scope, note: `Every glyph${plan.scope === 'glyphs only' ? '' : ' and project field'} is already as it was at this checkpoint${plan.layerNotes.length ? ', as far as it can tell' : ''}.`, notes: [...plan.notes, ...plan.layerNotes] };
    }
    const name = safetyName(c);
    const held = safety?.font === session.font && safety.name === name ? safety : null;
    const { glyphs } = session.font;
    const before = held ? held.taken : await checkpoint({ name, why: `Taken automatically before restoring ${c.name}` });
    // An agent's restore that is stopped (src/agent/unseen.js) and sent again finds the font as it was, and this checkpoint of it.
    // Not when an edit landed during the save, which is not in the checkpoint: every edit copies the glyph map, and the save does not.
    safety = held ?? (session.font.glyphs === glyphs ? { font: session.font, name, taken: before } : null);
    // The font can have changed while the checkpoint before it was saved.
    const other = restoreOverChanged(session.font, plan.steps);
    if (other) throw new Error(`restore: ${other}, so nothing was put back. Restore ${c.name} again.`);
    const r = session.tools.edit(plan.steps, { why: `Restore ${c.name}`, caller, turn, hold, replay });
    // A restore can bring back many glyphs at once: the next save sends the whole font and compares every file.
    forceFull();
    return {
      restored: c.name, scope: plan.scope, ...(r.fields ? { fields: r.fields } : {}), ...(r.proposal ? { proposal: r.proposal, reason: r.reason } : { applied: true, undoLabel: r.undoLabel }),
      changed: plan.changed, created: plan.created, deleted: plan.deleted, ...(Object.keys(plan.renamed).length ? { renamed: plan.renamed } : {}),
      safety: before.checkpoint, notes: plan.notes, warnings: r.warnings,
    };
  }
  return { checkpoint, checkpoints, restore };
}
