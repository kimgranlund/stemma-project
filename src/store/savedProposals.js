// Open edit and export proposals kept in the project's proposals/ folder: written by each save and rebuilt
// on open (an edit from its steps, on the font it was made on, an export by asking for it again), so a proposal survives a reload. Split from files.js, whose save and
// open hooks it extends.

import { asOpened, proposalRecord, proposalText, proposalPath, snapshotGlyph, sameHash, subLayerHashes } from './checkpoints.js';
import { checkProposedOn, fontProposedOn } from '../core/proposedOn.js';
import { localizeNested } from '../core/compose.js';
import { glyphNamed } from '../core/model.js';
import { restoreOverChanged } from '../core/intermediateList.js';
import { ulid } from '../core/ids.js';
import { FIELD_HASH, fieldHash } from '../core/projectFields.js';
import { CALLER_KINDS } from '../core/policy.js';

/** The callers a saved proposal reopens as: the doors, which propose only and may reject their own. */
const DOOR_CALLERS = CALLER_KINDS.filter((k) => k === 'mcp' || k === 'web');

/** The options an export request may carry (fileExport.js, exportFont); a saved record asks for these and nothing else. */
const EXPORT_OPTIONS = /** @type {const} */ (['only', 'masters', 'keepOverlaps', 'omitSkipped', 'autohint']);

/**
 * Register the save and open hooks that keep open proposals on disk, over the file service's session,
 * store, clock and hooks. exportFont is the file service's export (fileExport.js): a saved export
 * proposal is rebuilt by asking for the same export again. Returns { reopen }.
 * @param {{ session: any, store: any, now: () => number, hooks: any, exportFont: (req: any) => Promise<any> }} parts
 */
export function keepProposals({ session, store, now, hooks, exportFont }) {
  const knownProposalFiles = new Set(); // proposal files this session wrote or opened

  hooks.beforeSave.push(async (extra) => {
    const open = new Set();
    const stamp = (/** @type {any} */ p) => {
      p.fileId ??= ulid(now());
      p.createdAt ??= new Date(now()).toISOString().replace(/\.\d+Z$/, 'Z');
      open.add(p.fileId);
    };
    for (const p of session.state.proposals.values()) {
      stamp(p);
      extra.extraFiles[proposalPath(p.fileId)] = proposalText(await proposalRecord(session.font, p, { now: now() }));
    }
    // A held export (issue #365): the request and who asked, not the files. It is built when it is
    // accepted, from the font as it is then; a skill proposal is not kept.
    for (const p of session.state.exports.values()) {
      if (p.kind !== 'export') continue;
      stamp(p);
      extra.extraFiles[proposalPath(p.fileId)] = JSON.stringify({ id: p.fileId, kind: 'export', why: p.why, created: p.createdAt, by: p.caller, format: p.format, options: p.options ?? {} }, null, 2) + '\n';
    }
    // Only files of proposals this session closed are removed; one that failed to open stays on disk.
    for (const id of knownProposalFiles) if (!open.has(id)) extra.removeFiles.push(proposalPath(id));
    for (const id of open) knownProposalFiles.add(id);
  });

  /**
   * A door's proposal (an MCP client's or a web page's) is rebuilt as that caller's, so the client may
   * still reject its own after a restart. Every other one reopens as the person's, as before: an agent's
   * proposal reopened as the agent's would tell the chat when it is accepted and start a model turn in
   * a conversation that is gone.
   * @param {any} rec
   */
  const callerOf = (rec) => (DOOR_CALLERS.includes(rec.by) ? rec.by : 'person');

  /**
   * The id of a proposal file is its name: the id its record gives is not trusted, so a record with none,
   * or with one that names another path (../stemma), is still the file it was read from, and closes.
   * @param {string} path
   */
  const fileIdOf = (path) => path.replace(/^proposals\//, '').replace(/\.json$/, '');

  /** Ask for a saved export again, as its caller; the proposal is of the font as it is now. @param {any} rec @param {string} id the file's id */
  async function reopenExport(rec, id) {
    const options = Object.fromEntries(EXPORT_OPTIONS.filter((k) => rec.options?.[k] != null).map((k) => [k, rec.options[k]]));
    const r = await exportFont({ ...options, format: rec.format, propose: true, caller: callerOf(rec) });
    const p = session.state.exports.get(r.proposal);
    p.fileId = id; p.createdAt = rec.created;
    return { proposal: r.proposal, why: p.why, export: rec.format };
  }

  /**
   * Run a saved edit proposal's steps again, held, on the font it was made on (#975): an accept then finds what the designer
   * changed since, as in one session. A record an earlier Stemma saved does not hold that font, so its steps run on the font as it is.
   * @param {any} rec @param {string} id the file's id
   */
  async function reopenEdit(rec, id) {
    if (rec.on !== undefined) checkProposedOn(rec.on);
    const other = Array.isArray(rec.steps) && restoreOverChanged(session.font, rec.steps);
    if (other) throw Object.assign(new Error(`${other}, so it was closed. Restore the checkpoint again`), { closed: true });
    const font = rec.on && fontProposedOn(rec.on, session.font, asOpened, rec.fields);
    // The glyph that was in view may be gone; its steps then name their own.
    const glyph = font && !glyphNamed(font, rec.defaultGlyph) ? Object.keys(font.glyphs)[0] : rec.defaultGlyph;
    // One saved before #1057 can have an address in a step, with the name its master had then.
    const steps = Array.isArray(rec.steps) ? rec.steps.map((/** @type {any} */ st) => (st?.args ? { ...st, args: localizeNested(st.args) } : st)) : rec.steps;
    const r = session.tools.edit(steps, { toolSteps: true, why: rec.why, propose: true, proposeReason: 'saved proposal', caller: callerOf(rec), master: rec.master, allMasters: rec.allMasters, glyph, ...(font ? { on: { font, viewDefault: rec.on.viewDefault } } : {}) });
    const p = session.state.proposals.get(r.proposal);
    p.record = rec;
    p.fileId = id; p.createdAt = rec.created;
    // Its undo step names who made it, whichever caller it reopens as (docs/design/undo-authors.md).
    p.author = CALLER_KINDS.includes(rec.by) ? rec.by : 'person';
    // The leaves as they were when it was proposed, not as the re-run read them: a field changed
    // since is then stale, and commit refuses it rather than overwrite the change (issue #60).
    if (!rec.on && rec.reads && rec.fieldHash === FIELD_HASH) p.reads = { ...p.reads, ...rec.reads };
    // One it did not show, and changes now, was changed since: what it sets it to is what it was (#1036). A record without its font cannot tell.
    const showed = new Set((rec.fields ?? []).map((/** @type {any} */ f) => f.key ?? f));
    if (rec.on) for (const key of session.ownValuesChanged(p, p.fields, (/** @type {string} */ k) => showed.has(k), p.styleResults)) p.reads[key] = fieldHash(p.fields.find((/** @type {any} */ f) => f.key === key).after);
    // A glyph that changed since the proposal was made: accept rebases it by stable id.
    const changedSince = [];
    for (const { name, glyphId } of rec.glyphs ?? []) {
      const g = glyphId && Object.values(session.font.glyphs).find((x) => x.id === glyphId);
      if (glyphId && !g) changedSince.push(name); // deleted
      if (!g || !rec.base?.[glyphId]) continue;
      const snap = await snapshotGlyph(session.font, g);
      if (Object.entries(rec.base[glyphId]).some(([m, h]) => snap[m] && !sameHash(snap[m], h))) { changedSince.push(name); continue; }
      // Its other layers are in the font it was made on, which one that an earlier Stemma saved does not hold.
      const was = font && Object.values(p.before).find((/** @type {any} */ b) => b?.id === glyphId);
      // As above, in the masters there were then and still are.
      const inBoth = (/** @type {string} */ m) => !!was.layers[m] && !!g.layers[m];
      if (was && was !== g && fieldHash(await subLayerHashes(was, inBoth)) !== fieldHash(await subLayerHashes(g, inBoth))) changedSince.push(name);
    }
    for (const f of session.staleReads(p)) changedSince.push(`(${f.key})`);
    return { proposal: r.proposal, why: rec.why, glyphs: r.glyphs, ...(changedSince.length ? { changedSince } : {}), ...(rec.on ? {} : { note: 'saved by an earlier Stemma: what changed between the proposal and this open cannot be told, so look at it before you accept it' }) };
  }

  /**
   * Rebuild saved proposals from their files, [path, text] pairs, in path order: the ones rebuilt, and a
   * problem for each that no longer applies. Open calls it with the files of proposals/; the Node host
   * calls it with the session's unsaved ones after it read a changed folder again (bin/host.mjs).
   * @param {Array<[string, string]>} entries
   */
  async function reopen(entries) {
    const proposals = [];
    /** @type {import('./openingReport.js').OpeningProblem[]} */
    const problems = [];
    for (const [path, text] of entries.filter(([p]) => p.endsWith('.json')).sort()) {
      let rec;
      try { rec = JSON.parse(text); } catch { problems.push({ file: path, problem: 'not valid JSON', fix: 'Fix or delete the file.', places: [{ kind: 'not-json', file: path, at: [] }] }); continue; }
      try {
        const id = fileIdOf(path);
        proposals.push(rec.kind === 'export' ? await reopenExport(rec, id) : await reopenEdit(rec, id));
        knownProposalFiles.add(id);
      } catch (err) {
        // A restore can be made again from its checkpoint, so the next save takes its file away.
        if (err.closed) knownProposalFiles.add(fileIdOf(path));
        problems.push({ file: path, problem: `the saved proposal "${rec?.why ?? path}" no longer applies: ${err.message}`, fix: err.closed ? 'Its file goes with the next save.' : 'It is left on disk; delete the file to drop it.', places: [{ kind: 'refused', file: path, at: [] }] });
      }
    }
    return { proposals, problems };
  }

  hooks.afterOpen.push(async (out, { projectId: id, closedProposals = [] }) => {
    knownProposalFiles.clear();
    if (!id || !store.readFiles) return;
    // A file of a proposal this session closed (the Node host read the folder again after a refused save):
    // not rebuilt, and known, so the next save removes it.
    const closed = new Set(closedProposals);
    for (const path of closed) knownProposalFiles.add(fileIdOf(path));
    const r = await reopen((await store.readFiles({ projectId: id, prefix: 'proposals/' })).filter(([p]) => !closed.has(p)));
    for (const p of r.problems) out.problems.push(p);
    if (r.proposals.length) out.proposals = r.proposals;
  });

  return { reopen };
}
