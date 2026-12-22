// Checkpoints: a named snapshot of every glyph, saved with the project in history/checkpoints/,
// and restore, which puts the glyphs back as one edit. Split from files.js.

import { CALLER_KINDS } from '../core/policy.js';
import { ensureGlyphIds } from './project.js';
import { makeCheckpoint, planRestore, checkpointScope } from './checkpoints.js';
import { ulid } from '../core/ids.js';

/** checkpoint, checkpoints and restore over a file service's store, session and save. */
export function checkpointTools({ session, store, now, save, projectId, forceFull = () => {} }) {
  /** The last checkpoint a restore took, and the font it holds: every change makes a new font object. @type {{ font: any, name: string, taken: { checkpoint: string } } | null} */
  let safety = null;
  const requireStore = (what) => { if (!store.readFiles) throw new Error(`${what}: this store cannot read project files.`); };

  async function readCheckpoints() {
    requireStore('checkpoints');
    if (!projectId()) return [];
    const files = await store.readFiles({ projectId: projectId(), prefix: 'history/checkpoints/' });
    return files.filter(([p]) => p.endsWith('.json')).map(([, t]) => JSON.parse(t)).sort((a, b) => (a.t < b.t ? -1 : a.t > b.t ? 1 : a.id < b.id ? -1 : 1));
  }

  /**
   * Save, and snapshot every glyph under a name, in the same journaled write.
   * @param {{ name?: string, why?: string }} [opts]
   */
  async function checkpoint({ name, why = '' } = {}) {
    requireStore('checkpoint');
    ensureGlyphIds(session.font);
    const { checkpoint: c, files } = await makeCheckpoint(session.font, { name, why, now: now(), id: ulid(now()) });
    const r = await save({ extraFiles: files, quiet: true });
    session.record({ tool: 'checkpoint', name: c.name });
    return { checkpoint: c.name, id: c.id, glyphs: Object.keys(c.glyphs).length, saved: r.saved };
  }

  /** The project's checkpoints, oldest first. */
  async function checkpoints() {
    return (await readCheckpoints()).map((c) => ({ id: c.id, name: c.name, t: c.t, why: c.why, glyphs: Object.keys(c.glyphs).length, scope: checkpointScope(c) }));
  }

  /**
   * Put the glyphs back as they were at a checkpoint (by name, the newest with
   * that name, or by id), as one edit: restoreGlyphs. A "Before restore"
   * checkpoint is taken first, so the restore can be undone after a reload too.
   * Over the agent's review threshold the agent's restore is a proposal, like any of its edits (src/core/policy.js).
   * @param {{ checkpoint?: string, caller?: import('../core/policy.js').CallerKind, turn?: number | null }} [opts] caller: who asks, and turn: the chat request it answers, both taken before the store's reads.
   */
  async function restore({ checkpoint: ref, caller, turn = null } = {}) {
    // Who asks is taken by the caller before the store's reads, so the edit after them is judged right.
    if (!CALLER_KINDS.includes(/** @type {any} */ (caller))) throw new Error(`restore: say who asks (caller ${CALLER_KINDS.join(', ')}), not ${JSON.stringify(caller)}`);
    const all = await readCheckpoints();
    if (!ref) throw new Error(`restore: name a checkpoint. Checkpoints: ${all.map((c) => c.name).join(', ') || 'none yet'}`);
    const c = all.find((x) => x.id === ref) ?? all.filter((x) => x.name.toLowerCase() === String(ref).toLowerCase()).pop();
    if (!c) throw new Error(`restore: no checkpoint "${ref}". Checkpoints: ${all.map((x) => x.name).join(', ') || 'none yet'}`);
    const plan = await planRestore(session.font, c, async (paths) => new Map(await store.readFiles({ projectId: projectId(), paths })));
    if (!plan.project && !Object.keys(plan.args.glyphs).length && Object.keys(session.font.glyphs).join('\n') === c.order.filter((n) => session.font.glyphs[n]).join('\n')) {
      return { restored: c.name, unchanged: true, scope: plan.scope, note: `Every glyph${plan.scope === 'glyphs only' ? '' : ' and project field'} is already as it was at this checkpoint.`, notes: plan.notes };
    }
    const name = `Before restore ${c.name}`;
    const held = safety?.font === session.font && safety.name === name ? safety : null;
    const { glyphs } = session.font;
    const before = held ? held.taken : await checkpoint({ name, why: `Taken automatically before restoring ${c.name}` });
    // An agent's restore that is stopped (src/agent/unseen.js) and sent again finds the font as it was, and this checkpoint of it.
    // Not when an edit landed during the save, which is not in the checkpoint: every edit copies the glyph map, and the save does not.
    safety = held ?? (session.font.glyphs === glyphs ? { font: session.font, name, taken: before } : null);
    // The masters go back first, so restoreGlyphs finds a layer slot for every master it restores.
    const steps = [...(plan.project ? [{ op: 'restoreProject', args: plan.project }] : []), { op: 'restoreGlyphs', args: plan.args }];
    const r = session.tools.edit(steps, { why: `Restore ${c.name}`, caller, turn });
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
