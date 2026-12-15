// Open edit proposals kept in the project's proposals/ folder: written by each save and rebuilt
// from their steps on open, so a proposal survives a reload. Split from files.js, whose save and
// open hooks it extends.

import { proposalRecord, proposalPath, snapshotGlyph, sameHash } from './checkpoints.js';
import { ulid } from '../core/ids.js';
import { FIELD_HASH } from '../core/projectFields.js';
import { CALLER_KINDS } from '../core/policy.js';

/** The callers a saved proposal reopens as: the doors, which propose only and may reject their own. */
const DOOR_CALLERS = CALLER_KINDS.filter((k) => k === 'mcp' || k === 'web');

/** Register the save and open hooks that keep open proposals on disk, over the file service's session, store, clock and hooks. */
export function keepProposals({ session, store, now, hooks }) {
  const knownProposalFiles = new Set(); // proposal files this session wrote or opened

  hooks.beforeSave.push(async (extra) => {
    const open = new Set();
    for (const p of session.state.proposals.values()) {
      p.fileId ??= ulid(now());
      p.createdAt ??= new Date(now()).toISOString().replace(/\.\d+Z$/, 'Z');
      open.add(p.fileId);
      extra.extraFiles[proposalPath(p.fileId)] = JSON.stringify(await proposalRecord(session.font, p, { now: now() }), null, 2) + '\n';
    }
    // Only files of proposals this session closed are removed; one that failed to open stays on disk.
    for (const id of knownProposalFiles) if (!open.has(id)) extra.removeFiles.push(proposalPath(id));
    for (const id of open) knownProposalFiles.add(id);
  });

  hooks.afterOpen.push(async (out, { projectId: id }) => {
    knownProposalFiles.clear();
    if (!id || !store.readFiles) return;
    const saved = await store.readFiles({ projectId: id, prefix: 'proposals/' });
    const reopened = [];
    for (const [path, text] of saved.filter(([p]) => p.endsWith('.json')).sort()) {
      let rec;
      try { rec = JSON.parse(text); } catch { out.problems.push({ file: path, problem: 'not valid JSON', fix: 'Fix or delete the file.' }); continue; }
      try {
        // A door's proposal (an MCP client's or a web page's) is rebuilt as that caller's, so the client may
        // still reject its own after a restart. Every other one reopens as the person's, as before: an agent's
        // proposal reopened as the agent's would tell the chat when it is accepted and start a model turn in
        // a conversation that is gone.
        const by = DOOR_CALLERS.includes(rec.by) ? rec.by : 'person';
        const r = session.tools.edit(rec.steps, { why: rec.why, propose: true, proposeReason: 'saved proposal', caller: by, master: rec.master, allMasters: rec.allMasters, glyph: rec.defaultGlyph });
        const p = session.state.proposals.get(r.proposal);
        p.fileId = rec.id; p.createdAt = rec.created;
        // The leaves as they were when it was proposed, not as the re-run read them: a field changed
        // since is then stale, and commit refuses it rather than overwrite the change (issue #60).
        if (rec.reads && rec.fieldHash === FIELD_HASH) p.reads = { ...p.reads, ...rec.reads };
        knownProposalFiles.add(rec.id);
        // A glyph that changed since the proposal was made: accept rebases it by stable id.
        const changedSince = [];
        for (const { name, glyphId } of rec.glyphs ?? []) {
          const g = glyphId && Object.values(session.font.glyphs).find((x) => x.id === glyphId);
          if (!g || !rec.base?.[glyphId]) continue;
          const snap = await snapshotGlyph(session.font, g);
          if (Object.entries(rec.base[glyphId]).some(([m, h]) => snap[m] && !sameHash(snap[m], h))) changedSince.push(name);
        }
        for (const f of session.staleReads(p)) changedSince.push(`(${f.key})`);
        reopened.push({ proposal: r.proposal, why: rec.why, glyphs: r.glyphs, ...(changedSince.length ? { changedSince } : {}) });
      } catch (err) {
        out.problems.push({ file: path, problem: `the saved proposal "${rec.why}" no longer applies: ${err.message}`, fix: 'It is left on disk; delete the file to drop it.' });
      }
    }
    if (reopened.length) out.proposals = reopened;
  });
}
