// The files service: save, open and export, shared by the header, the CLI and
// the agent. It owns the save state (which undo steps are already in
// history/index.jsonl, the session id, the revision last saved, the linked
// folder), so a CLI "save" and a header Save never write the same history twice.
//
//   const files = createFileService({ store, session, download });
//   await files.save();                          save to this browser (and the linked folder)
//   await files.list();                          projects saved in this browser
//   await files.open({ project: 'Atlas' });      by name or id; refuses unsaved changes unless discard: true
//   await files.export({ format: 'glyphs' });    a proposal when alwaysPropose lists export, else the file
//   await files.export({ format: 'variable' });  one variable TrueType font from every master
//   await files.accept('$p3');                   the person accepts an export (the file is written) or a skill (saved to skills/)
//   await files.checkpoint({ name: 'before serifs' });   save, and snapshot every glyph
//   await files.checkpoints();  await files.restore({ checkpoint: 'before serifs' });
//   files.sample({ action: 'save', name: 'EVE', text: 'EVE', occurrence: 'last E' });   saved proof samples (view state)
//   await files.compare({ sample: 'EVE' });      the sample in the source against the exact bytes of the last build
//
// Open edit proposals are saved in proposals/ and rebuilt from their steps on open.
//
// `store` is a project store (createProjectStore) or the page's store client;
// both take and return plain data. `download(bytes, fileName)` hands a file to
// the person: a browser download in the page, a callback in tests.

import { settingsOf, defaultMasterOf } from '../core/model.js';
import { feaDefinesCalt } from '../core/alternates.js';
import { ensureGlyphIds } from './project.js';
import { writeSources } from './ufo.js';
import { runStepsOnFont } from '../core/compose.js';
import { makeCheckpoint, planRestore, proposalRecord, proposalPath, snapshotGlyph, sameHash, checkpointScope } from './checkpoints.js';
import { ulid, join, dirname } from '../formats/filePaths.js';
import { isSmart } from '../core/smart.js';
import { exportTargets, selectTargets, resolveExportTarget, skipExportGlyphs } from '../export/sources.js';
import { derivedTargets, normalizeDerived, shearLayers, swapLayers, derivedSummary } from '../export/derive.js';
import { EXPORT_FORMATS } from '../export/formats.js';
import { textHash } from '../skills/hash.js';
import { createSampleBook, occurrenceIndex, SAMPLES_FILE, BUILDS_FILE } from './samples.js';
import { textCharacters } from '../core/text.js';
import { digestOf } from '../core/digest.js';
import { layerToSVG } from '../core/svgpath.js';
import { FIELD_HASH } from '../core/projectFields.js';
import { backgroundImageHashes, attachmentCandidates } from '../core/backgroundImage.js';

/** The font binaries an otf or ttf export builds, by style name. Refuses a style name two targets share. */
function fontNames(font, { only, masters }) {
  const { targets: own } = exportTargets(font);
  return selectTargets([...own, ...derivedTargets(font, own).targets], { only, masters }).map((t) => t.styleName);
}

/**
 * attachments: files the chat holds for the project, written by each save until they are on disk:
 * pending(hashes) maps a path in the project folder (attachments/<sha256>.<ext>) to its bytes, for
 * the images sent while this project was open and those its layers trace over (hashes); saved(paths)
 * is told which were written, opened() that another project was opened, and loaded([[path, bytes]])
 * gets the images the opened project's layers trace over and returns the hashes it took. The chat's
 * images use it (src/agent/images.js, createImageShelf).
 */
export function createFileService({ store, session, download = () => {}, now = () => Date.now(), newSessionId = () => globalThis.crypto.randomUUID().slice(0, 8), attachments = null }) {
  const savedEntries = new WeakSet(); // undo entries already written to history
  let sessionId = null;
  let savedRev = null;
  let linked = null; // { handle, name }
  const hooks = { beforeSave: [], afterOpen: [] }; // parts B and C extend save and open

  const projectId = () => session.font.project?.manifest?.id ?? null;
  let samples = createSampleBook(); // saved proof samples and build receipts (src/store/samples.js)
  let lastBuilt = new Map(); // digest -> bytes of the last export's fonts, kept in memory only
  let freshFamily = false; // the open family was started with newFamily and has not been saved

  /** Changes since the last save or open. */
  function dirty() {
    // A new family has nothing on disk yet: it counts as unsaved until its first save.
    if (freshFamily && !projectId()) return true;
    return savedRev === null ? session.state.undoStack.length > 0 : session.font.rev !== savedRev;
  }

  /** Undo entries not yet in history/index.jsonl, as history lines. */
  function pendingHistory() {
    const out = [];
    for (const e of session.state.undoStack) {
      if (savedEntries.has(e)) continue;
      const masters = new Set();
      for (const { before, after } of Object.values(e.glyphs)) {
        for (const m of Object.keys(after?.layers ?? before?.layers ?? {})) if (before?.layers[m] !== after?.layers[m]) masters.add(m);
      }
      // A change to project fields lists the leaf keys, so the history says what changed when no glyph did.
      out.push({ entry: e, line: { why: e.label, glyphs: Object.keys(e.glyphs), masters: [...masters], ...(e.fields ? { fields: e.fields.map((f) => f.key) } : {}), outcome: 'applied' } });
    }
    return out;
  }

  /** Save to the browser store, then sync the linked folder. extra: { extraFiles, removeFiles } from parts B and C. */
  async function save({ extraFiles = {}, removeFiles = [] } = {}) {
    ensureGlyphIds(session.font);
    // The revision being written: an edit that lands while the save awaits stays unsaved.
    const rev = session.font.rev;
    const pending = pendingHistory();
    sessionId ??= newSessionId();
    const extra = { extraFiles: { ...extraFiles }, removeFiles: [...removeFiles] };
    for (const fn of hooks.beforeSave) await fn(extra);
    const attached = attachments?.pending(backgroundImageHashes(session.font)) ?? {};
    Object.assign(extra.extraFiles, attached);
    const words = session.words;
    const r = await store.save({ font: session.font, history: pending.map((p) => p.line), sessionId, now: now(), ...extra, ...(words ? { unknownWords: words.toJSON(), unknownWordsBase: words.base() } : {}) });
    words?.markSaved(r.unknownWords);
    attachments?.saved(Object.keys(attached));
    for (const p of pending) savedEntries.add(p.entry);
    session.setProject({ ...(session.font.project ?? {}), dir: r.root, manifest: r.manifest });
    savedRev = rev;
    const out = { saved: r.root, projectId: r.projectId, filesChanged: r.written.length, history: pending.length };
    if (linked) {
      const s = await store.syncLinked({ projectId: r.projectId, handle: linked.handle });
      out.linked = linked.name;
      out.synced = s.written.length;
      if (s.conflicts.length) out.conflicts = s.conflicts;
    }
    if (store.persisted && !(await store.persisted())) out.notice = 'The browser has not agreed to keep this data; download a zip to be safe.';
    return out;
  }

  /**
   * Save as a new project (#88: a Height experiment made from a Width family). The open font, with
   * any unsaved changes, is written as a copy with its own id, family name and folder, and the copy
   * is then opened as if from the project list (a fresh undo history, no linked folder). The
   * original stays exactly as it was last saved, with its link. Nothing in the session changes
   * until the copy is saved; if anything fails, the half-made copy is removed and the session is
   * left on the original as it was.
   * @param {{ familyName?: string }} [req]
   */
  async function saveAs({ familyName } = {}) {
    const name = String(familyName ?? '').trim();
    if (!name) throw new Error('save --as: give the copy a family name, such as save --as "Brisa Height"');
    if (name === session.font.familyName) throw new Error(`save --as: the copy needs a name other than ${name}, so its folder and exports are its own`);
    if (session.font.project?.readOnly) throw new Error('save --as: this project is open read-only.');
    const taken = (await store.list()).find((p) => p.name === name);
    if (taken) throw new Error(`save --as: a project called ${name} is already saved here (${taken.id}); pick another name, or open that one`);
    const from = projectId();
    ensureGlyphIds(session.font);
    // The copy keeps the source file names the original uses, so its sources folder holds one set:
    // a font never reloaded from disk has no file names yet and would get new ones from the new family.
    const { designspace, ufoDirs } = writeSources(session.font, '');
    const pinned = {
      ...session.font,
      masters: session.font.masters.map((m) => ({ ...m, ufo: { ...(m.ufo ?? {}), dir: ufoDirs.get(m.id) } })),
      designspace: { ...(session.font.designspace ?? {}), file: designspace },
    };
    // The rename runs on the copy only, outside the undo history and never as a proposal.
    const renamed = runStepsOnFont(session.registry, pinned, defaultMasterOf(pinned).id, [{ op: 'setFamilyName', args: { familyName: name } }]).font;
    const pending = pendingHistory();
    let copy = null;
    try {
      if (from) copy = await store.copy({ projectId: from, familyName: name, now: now() });
      const font = { ...renamed, project: copy ? { dir: copy.root, manifest: copy.manifest } : null };
      const extra = { extraFiles: {}, removeFiles: [] };
      for (const fn of hooks.beforeSave) await fn(extra);
      // Images not yet on disk go with the copy: those sent while this project was open, and those its layers trace over.
      Object.assign(extra.extraFiles, attachments?.pending(backgroundImageHashes(font)) ?? {});
      const words = session.words;
      const r = await store.save({ font, history: [...pending.map((x) => x.line), { why: `Save as ${name}`, glyphs: [], masters: [], fields: ['familyName'], outcome: 'applied' }], sessionId: newSessionId(), now: now(), ...extra, ...(words ? { unknownWords: words.toJSON(), unknownWordsBase: words.base() } : {}) });
      const loaded = await store.load({ projectId: r.projectId });
      const out = await opened(loaded, from ? `a copy of ${session.font.familyName}` : 'a new project');
      return { ...out, saved: r.root, copiedFrom: from, familyName: name, note: from ? 'The copy is open now; the original is unchanged.' : 'Saved as a new project.' };
    } catch (err) {
      const id = copy?.projectId;
      if (id) {
        try { await store.remove({ projectId: id }); } catch (e) { err.message += ` (the half-made copy ${id} could not be removed: ${e.message}; delete it from the project list)`; }
      }
      throw err;
    }
  }

  /** Projects saved in this browser: [{ id, name, current }]. */
  async function list() {
    return (await store.list()).map((p) => ({ id: p.id, name: p.name, current: p.id === projectId() }));
  }

  function refuseUnsaved(discard, what) {
    if (dirty() && !discard) throw new Error(`There are unsaved changes. Save first (save), or ${what} with --discard to drop them.`);
  }

  /** Load an opened project into the session. Returns a summary with the open report. */
  async function opened({ font, report, unknownWords = null, skills = [], projectId: id }, how, { linkedTo = null, fresh = false } = {}) {
    ensureGlyphIds(font);
    // The old project's samples go before the new font shows: a pane that redraws on the new font
    // must not read them back (the hook below reads the new project's samples).
    samples = createSampleBook();
    lastBuilt = new Map();
    recallStack = null;
    // Set before the font loads, so what redraws on the load (the save state) reads it.
    freshFamily = fresh;
    // Images the chat sent before this open belong to the project that was open then.
    attachments?.opened?.();
    session.loadFont(font, { unknownWords, skills });
    savedRev = session.font.rev;
    linked = linkedTo;
    sessionId = null;
    const notes = [];
    if (report.recovered) notes.push(`an interrupted save was ${report.recovered}`);
    if (report.assignedIds) notes.push(`${report.assignedIds} point ids assigned`);
    if (report.readOnly) notes.push('read-only');
    if (report.migratedFrom) notes.push(`saved in format ${report.migratedFrom}; the next save upgrades it, and an older Stemma then opens it read-only`);
    const set = session.skills;
    const own = set?.list().filter((k) => k.source === 'project').map((k) => k.name) ?? [];
    if (own.length) notes.push(`${own.length} project skill${own.length === 1 ? '' : 's'}: ${own.join(', ')}`);
    const problems = [...report.problems, ...(set ? [...set.problems, ...set.warnings].map((p) => ({ file: p.split(':')[0], problem: p })) : [])];
    const out = { opened: font.familyName, projectId: id, from: how, glyphs: Object.keys(font.glyphs).length, masters: font.masters.map((m) => m.name), notes, problems };
    for (const fn of hooks.afterOpen) await fn(out, { font, report, projectId: id });
    return out;
  }

  /** Open a project saved in this browser, by id or name. */
  async function open({ project, discard = false } = {}) {
    const all = await store.list();
    if (!project) throw new Error(`open: name a project. Saved here: ${all.map((p) => `${p.name} (${p.id})`).join(', ') || 'none'}`);
    let hits = all.filter((p) => p.id === project);
    if (!hits.length) hits = all.filter((p) => p.name.toLowerCase() === String(project).toLowerCase());
    if (!hits.length) throw new Error(`open: no project "${project}" in this browser. Saved here: ${all.map((p) => `${p.name} (${p.id})`).join(', ') || 'none'}`);
    if (hits.length > 1) throw new Error(`open: ${hits.length} projects are called "${project}"; give the id: ${hits.map((p) => p.id).join(', ')}`);
    refuseUnsaved(discard, `open ${project}`);
    return opened(await store.load({ projectId: hits[0].id }), 'this browser');
  }

  /** Files from a picked folder. A picked .stemma folder with a handle stays linked. */
  async function openFiles({ files, handle = null, name = null, discard = false }) {
    refuseUnsaved(discard, 'open');
    const isProject = !!handle && files.some(([p]) => p === 'stemma.json');
    const r = await store.importFiles({ files, linked: isProject });
    const linkedTo = isProject ? { handle, name: name ?? handle.name } : null;
    return opened(r, `${name ?? 'a folder'}${linkedTo ? ' (linked)' : ' (copied into a new project)'}`, { linkedTo });
  }

  /** A Glyphs 2 or 3 .glyphs file, converted into a new project. A .glyphspackage comes in as a folder (openFiles) or a zip (openZip). */
  async function openGlyphs({ bytes, name = 'Font.glyphs', discard = false }) {
    refuseUnsaved(discard, 'open');
    const r = await opened(await store.importGlyphs({ bytes, fileName: name }), name);
    return r;
  }

  async function openZip({ bytes, name = 'a zip', discard = false }) {
    refuseUnsaved(discard, 'open');
    return opened(await store.importZip({ bytes }), name);
  }

  /**
   * Start a new family (#78): one master, a units-per-em, and the glyphs of a character set such as
   * "A-Z", empty and encoded. Refused over unsaved work unless discard; a refusal or an error leaves
   * the session as it was. The new family is not saved until it is (save), like any opened one.
   * @param {{ familyName?: string, master?: string, unitsPerEm?: number | string, chars?: string, discard?: boolean }} [opts]
   */
  async function newFamily({ familyName, master = 'Regular', unitsPerEm = 1000, chars = 'A-Z', discard = false } = {}) {
    const name = String(familyName ?? '').trim();
    if (!name) throw new Error('new: give the family a name, such as new "Brisa"');
    const mName = String(master).trim() || 'Regular';
    if (mName.includes('/')) throw new Error(`new: a master name can't hold "/", since addresses use it (${mName})`);
    const upm = Number(unitsPerEm);
    if (!Number.isInteger(upm) || upm < 16 || upm > 16384) throw new Error(`new: units per em must be a whole number from 16 to 16384, not ${unitsPerEm}`);
    if (!String(chars).trim()) throw new Error('new: give the characters to start with, such as A-Z (a font keeps at least one glyph)');
    refuseUnsaved(discard, 'start a new family');
    const id = mName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'm1';
    // Vertical metrics in proportion to the em, so 2048 units per em gets the same proportions as 1000.
    const at = (f) => Math.round(upm * f);
    const blank = {
      familyName: name, unitsPerEm: upm, rev: 0, glyphs: {},
      masters: [{ id, name: mName, location: {}, metrics: { ascender: at(0.75), capHeight: at(0.7), xHeight: at(0.5), baseline: 0, descender: -at(0.25) } }],
    };
    // The same op that prepares a set in an open family, so the names, code points and refusals match.
    const r = runStepsOnFont(session.registry, blank, id, [{ op: 'createGlyphs', args: { chars: String(chars) } }]);
    const font = { ...r.font, rev: 0 };
    const out = await opened({ font, report: { problems: [] }, projectId: null }, 'a new family', { fresh: true });
    return { ...out, created: r.created.length, note: 'Not saved yet: save keeps it in this browser.' };
  }

  /** Keep a folder on disk in sync on every save (Chromium). */
  async function link(handle, name = handle.name) {
    linked = { handle, name };
    return save();
  }

  // ---------------------------------------------------------------- export

  const formats = { ...EXPORT_FORMATS };

  function exportSummary(format, options = {}) {
    const f = formats[format];
    if (!f) throw new Error(`export: unknown format "${format}". Formats: ${Object.keys(formats).join(', ')}.`);
    const font = session.font;
    const notes = [];
    const live = Object.values(font.glyphs).filter((g) => Object.values(g.layers).some((l) => l.treatments?.length)).length;
    if (live && format === 'ufo') notes.push(`${live} glyph${live === 1 ? ' has' : 's have'} live treatments; the UFOs keep the base outline and the treatment stack in com.stemma.treatments, so other tools do not draw them. Bake them first to export the treated outline.`);
    const smart = Object.values(font.glyphs).filter((g) => Object.values(g.layers).some((l) => l.components?.some((c) => isSmart(font.glyphs[c.base])))).length;
    if (smart && format === 'ufo') notes.push(`${smart} glyph${smart === 1 ? ' uses' : 's use'} smart components; the UFOs get them drawn out into outlines, while the project keeps them live.`);
    const traced = Object.values(font.glyphs).filter((g) => Object.values(g.layers).some((l) => l.backgroundImage)).length;
    if (traced && format === 'ufo') notes.push(`${traced} glyph${traced === 1 ? ' traces' : 's trace'} over an image; the UFOs keep its placement in com.stemma.backgroundImage, but not the image, which stays in the project's attachments folder.`);
    if (traced && (format === 'glyphs' || format === 'glyphspackage')) notes.push(`${traced} glyph${traced === 1 ? ' traces' : 's trace'} over an image; the Glyphs export leaves the images behind.`);
    if (f.notes) notes.push(...f.notes(font));
    const out = { format, label: f.label, contents: f.summary, glyphs: Object.keys(font.glyphs).length, masters: font.masters.map((m) => m.name), notes };
    if (f.fonts) {
      out.fonts = fontNames(font, options);
      if (options.keepOverlaps) out.keepOverlaps = true;
    }
    if (f.variable) {
      if (font.masters.length < 2) throw new Error('export variable: a variable font needs at least two masters; this font has one. Export otf or ttf instead.');
      const { axes, targets } = exportTargets(font);
      out.axes = axes.map((a) => a.tag);
      out.namedInstances = targets.filter((t) => t.kind === 'instance').map((t) => t.styleName);
      const italic = font.settings?.font?.derivedStyles?.[defaultMasterOf(font).id];
      if (italic && italic.enabled !== false) out.notes.push(`The default master has a derived italic, so a variable italic is built too, every master slanted by ${italic.angle}°; the two fonts come in one zip.`);
    }
    return out;
  }

  /** Save if needed, build the file, hand it to the person. */
  async function writeExport(format, options = {}) {
    if (!projectId() || dirty()) await save();
    const { bytes, fileName, files, notes, fonts, failed, builds } = await store.exportFile({ projectId: projectId(), format, options });
    await download(bytes, fileName);
    session.state.log.push({ tool: 'export', format, fileName });
    let receipts = null;
    if (builds?.length) {
      // The digest of each font handed over, and its bytes until the next build replaces them.
      receipts = samples.addBuilds(builds, { rev: session.font.rev, at: new Date(now()).toISOString() });
      lastBuilt = new Map(builds.map((b) => [b.digest, b.bytes]));
      await save();
    }
    return {
      exported: fileName, format, bytes: bytes.length, ...(files != null ? { files } : {}), ...(fonts ? { fonts } : {}),
      ...(receipts ? { builds: receipts.map((r) => ({ fileName: r.fileName, digest: r.digest })) } : {}),
      ...(failed?.length ? { failed } : {}), ...(notes?.length ? { written: notes } : {}),
    };
  }

  /**
   * Export the font. When the font's alwaysPropose lists export (the default),
   * or propose is set, nothing is written: an export proposal is held for the
   * person to accept. direct: true is the person's own click in the header.
   * omitSkipped builds a font binary or a .glyphs file without live treatments whose target is gone or ambiguous, naming each.
   * @param {{ format?: string, propose?: boolean, direct?: boolean, only?: string | null, masters?: boolean, keepOverlaps?: boolean, omitSkipped?: boolean }} [req]
   */
  async function exportFont({ format = 'zip', propose = false, direct = false, only = null, masters = false, keepOverlaps = false, omitSkipped = false } = {}) {
    if (formats[format]?.variable && (only || masters || keepOverlaps)) throw new Error('export variable builds one font from every master, with overlaps kept; --only, --masters and --keep-overlaps are for otf and ttf.');
    const binary = formats[format]?.fonts || formats[format]?.variable;
    const drawsTreatments = binary || format === 'glyphs' || format === 'glyphspackage';
    const options = binary ? { ...(only ? { only } : {}), ...(masters ? { masters: true } : {}), ...(keepOverlaps ? { keepOverlaps: true } : {}), ...(omitSkipped ? { omitSkipped: true } : {}) } : drawsTreatments && omitSkipped ? { omitSkipped: true } : {};
    const summary = exportSummary(format, options);
    const always = settingsOf(session.font).agent.alwaysPropose.includes('export');
    if (!direct && (propose || always)) {
      // The options travel with the proposal, so accepting it builds what was proposed.
      const id = session.holdExport({ format, options, summary, basis: exportBasis(), why: `Export ${summary.label}${summary.fonts ? `: ${summary.fonts.join(', ')}` : ''}` });
      return { proposal: id, reason: always ? 'export always asks for review' : 'asked to propose', ...summary, accept: `The person accepts it: accept ${id}` };
    }
    return { ...summary, ...(await writeExport(format, options)) };
  }

  /**
   * The person accepts a skill proposal: the skill file is written to the project's
   * skills/ folder (or removed) in the same journaled save as the font, and the
   * session's skill set is rebuilt. Refused when the file changed since the proposal.
   * The proposal stays open if the save fails.
   */
  async function acceptSkill(p) {
    const files = session.state.projectSkills;
    const current = files.find((f) => f.path.replace(/^.*\//, '') === `${p.name}.md`) ?? null;
    if (textHash(current?.text ?? null) !== p.baseHash) {
      throw new Error(`${p.id} is stale: the skill ${p.name} ${current ? 'changed' : 'was removed'} since it was proposed. Reject it and ask for it again.`);
    }
    if (session.font.project?.readOnly) throw new Error('This project is open read-only, so its skills cannot be saved.');
    const r = await save(p.text == null ? { removeFiles: [p.path] } : { extraFiles: { [p.path]: p.text } });
    session.state.exports.delete(p.id);
    const next = files.filter((f) => f !== current);
    if (p.text != null) next.push({ path: current?.path ?? p.path, text: p.text });
    session.setProjectSkills(next.sort((a, b) => a.path.localeCompare(b.path)));
    session.state.log.push({ tool: 'commit', proposal: p.id, accepted: [p.path] });
    session.notify('commit');
    const conflicts = (r.conflicts ?? []).filter((c) => c === p.path || c.endsWith(`/${p.path}`));
    return {
      accepted: p.id, skill: p.name, action: p.action, file: p.path, saved: r.saved,
      ...(r.linked ? { linked: r.linked } : {}),
      ...(conflicts.length ? { conflicts, note: `${p.path} changed in the linked folder since the last sync, so it was not written there. The browser copy has the new text.` } : {}),
      ...(p.action === 'delete' && session.skills.get(p.name)?.source === 'built-in' ? { note: `The built-in ${p.name} is back.` } : {}),
    };
  }

  /**
   * What an export proposal was reviewed against: the font's revision and a hash of
   * the font-wide data that names and places the fonts (masters, designspace, info).
   */
  function exportBasis() {
    const f = session.font;
    return { rev: f.rev ?? 0, hash: textHash(JSON.stringify([f.familyName, f.unitsPerEm, f.masters, f.designspace, f.info ?? null])) };
  }

  /**
   * The person accepts an export proposal (the file is written) or a skill proposal (the skill is saved).
   * An export is refused when the font changed since it was proposed, and stays open when writing fails.
   */
  async function accept(id) {
    const p = session.state.exports.get(id);
    if (!p) throw new Error(`No open export or skill proposal ${id}`);
    if (p.kind === 'skill') return acceptSkill(p);
    if (p.basis) {
      const now = exportBasis();
      const what = [now.rev !== p.basis.rev ? 'the outlines' : null, now.hash !== p.basis.hash ? 'the masters, instances or font info' : null].filter(Boolean);
      if (what.length) throw new Error(`${id} is stale: ${what.join(' and ')} changed since it was proposed, so it would not build what was reviewed. Reject it and export again to review the new fonts.`);
    }
    const r = await writeExport(p.format, p.options ?? {});
    session.state.exports.delete(id);
    session.state.log.push({ tool: 'commit', proposal: id, accepted: [r.exported] });
    session.notify('commit');
    return { accepted: id, ...r };
  }

  // ---------------------------------------------------------------- saved proposals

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
        const r = session.tools.edit(rec.steps, { why: rec.why, propose: true, proposeReason: 'saved proposal', master: rec.master, allMasters: rec.allMasters, glyph: rec.defaultGlyph });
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

  // ---------------------------------------------------------------- derived italics

  /**
   * Derived italic siblings (issue #85), one recipe per export target, saved in
   * settings/font.json under derivedStyles:
   *   list                                            the recipes, resolved names and what each derives from
   *   set { target, angle, styleName, overlap, styleMapStyleName, postscriptFontName, enabled }
   *   clear { target }
   *   preview { target, angle, glyph }                a glyph sheared on a private copy; nothing is kept
   * target is a master or instance, by style name or id.
   * @param {{ action?: string, target?: string, angle?: number | string, glyph?: string, [field: string]: any }} [input]
   */
  function derive({ action = 'list', target: ref, angle, glyph = session.state.glyph, ...rest } = {}) {
    const font = session.font;
    const { targets } = exportTargets(font);
    const find = () => {
      if (!ref) throw new Error(`derive ${action}: name the upright, a master or instance: ${targets.map((t) => t.styleName).join(', ')}`);
      const t = targets.find((x) => x.id === ref) ?? targets.find((x) => x.styleName.toLowerCase() === String(ref).toLowerCase());
      if (!t) throw new Error(`derive: no master or instance "${ref}". Fonts: ${targets.map((x) => x.styleName).join(', ')}`);
      return t;
    };
    const recipes = font.settings?.font?.derivedStyles ?? {};
    if (action === 'list') {
      const d = derivedTargets(font, targets);
      return {
        derived: d.targets.map((x) => ({ ...derivedSummary(x), sourceId: x.source.id })),
        uprights: targets.map((t) => ({ id: t.id, styleName: t.styleName, kind: t.kind, ...(recipes[t.id] ? { recipe: recipes[t.id] } : {}) })),
        disabled: Object.entries(recipes).filter(([, r]) => r.enabled === false).map(([id]) => id), problems: d.problems,
      };
    }
    if (action === 'set') {
      const t = find();
      const recipe = normalizeDerived({ ...(recipes[t.id] ?? {}), ...rest, ...(angle != null ? { angle: Number(angle) } : {}) }, t);
      // Swaps are checked against the glyphs now, so a bad name is refused here and not only at export.
      if (recipe.swaps) swapLayers(font, resolveExportTarget(font, t, {}).layers, recipe.swaps, { skip: skipExportGlyphs(font), styleName: recipe.styleName });
      // One edit through the registry: one undo step, reviewed and saved like any edit (issue #60).
      const e = session.tools.edit([{ op: 'setDerivedStyle', args: { target: t.id, recipe } }], { why: `Derive ${recipe.styleName} from ${t.styleName} at ${recipe.angle}°` });
      const d = derivedTargets(session.font, targets).targets.find((x) => x.source.id === t.id);
      return { set: t.styleName, recipe, ...(e.proposal ? { proposal: e.proposal, reason: e.reason } : { undoLabel: e.undoLabel }), ...(d ? { builds: derivedSummary(d) } : { builds: null, note: e.proposal ? 'Waiting for review.' : 'Disabled: the recipe is kept and nothing is built.' }) };
    }
    if (action === 'clear') {
      const t = find();
      if (!recipes[t.id]) return { cleared: null, note: `${t.styleName} has no derived italic.` };
      const gone = recipes[t.id];
      const e = session.tools.edit([{ op: 'setDerivedStyle', args: { target: t.id, recipe: null } }], { why: `Clear the derived ${gone.styleName ?? 'italic'} of ${t.styleName}` });
      return { cleared: t.styleName, recipe: gone, ...(e.proposal ? { proposal: e.proposal, reason: e.reason } : { undoLabel: e.undoLabel }) };
    }
    if (action === 'preview') {
      // A trial on a private copy: the master and the saved recipe stay as they are.
      const t = find();
      const recipe = normalizeDerived({ ...(recipes[t.id] ?? {}), ...rest, ...(angle != null ? { angle: Number(angle) } : {}) }, t);
      const resolved = resolveExportTarget(font, t, {});
      if (!resolved.layers[glyph]) throw new Error(`derive preview: ${t.styleName} has no glyph ${glyph}`);
      const swapped = swapLayers(font, resolved.layers, recipe.swaps, { skip: skipExportGlyphs(font), styleName: recipe.styleName });
      const sheared = shearLayers(swapped, recipe, { only: [glyph] })[glyph];
      const ys = (l) => l.paths.flatMap((p) => p.points).filter((p) => p.kind === 'node');
      // Both drawings as standalone SVGs (filled with currentColor), so a panel can show them side by side.
      const metrics = (font.masters.find((m) => m.id === t.id) ?? font.masters[0])?.metrics;
      const svg = (layer) => layerToSVG(layer, { metrics, fill: 'currentColor' });
      return {
        glyph, from: t.styleName, angle: recipe.angle, width: sheared.width, nodes: ys(sheared).map((p) => ({ x: Math.round(p.x * 100) / 100, y: Math.round(p.y * 100) / 100 })),
        svg: { upright: svg(resolved.layers[glyph]), derived: svg(sheared) }, note: 'A preview: nothing was saved or changed.',
      };
    }
    throw new Error(`derive: the actions are list, set, clear and preview, not ${action}`);
  }

  // ---------------------------------------------------------------- feature code

  // Each master's features.fea is kept as written and never compiled. Export reads the default
  // master's, and refuses a calt block there beside a Stemma rule, so the Alternates pane needs to
  // know which files define calt. All masters are read, so a later change of default master shows.
  hooks.afterOpen.push(async (out, { font, projectId: id }) => {
    const ds = font.project?.manifest?.sources?.designspace;
    let files = null;
    if (id && store.readFiles && ds) {
      const wanted = [...new Set(Object.values(font.masters ?? {}).map((m) => m.ufo?.dir).filter(Boolean))].map((ufo) => ({ ufo, path: join(dirname(ds), ufo, 'features.fea') }));
      const hits = new Map(await store.readFiles({ projectId: id, paths: wanted.map((w) => w.path) }));
      if (projectId() !== id) return; // another project opened meanwhile
      files = wanted.filter((w) => hits.has(w.path)).map((w) => ({ ...w, definesCalt: feaDefinesCalt(hits.get(w.path)) }));
    }
    session.canvas.setFeatureCode(files);
  });

  // ---------------------------------------------------------------- proof samples

  hooks.beforeSave.push(async (extra) => {
    const { samples: list, builds } = samples.toJSON();
    if (list.length || knownSampleFiles) extra.extraFiles[SAMPLES_FILE] = JSON.stringify({ samples: list }, null, 2) + '\n';
    if (builds.length) extra.extraFiles[BUILDS_FILE] = JSON.stringify({ builds }, null, 2) + '\n';
    if (list.length) knownSampleFiles = true;
  });
  let knownSampleFiles = false;

  // The images the opened project's layers trace over, from its attachments/ folder.
  hooks.afterOpen.push(async (out, { font, projectId: id }) => {
    const hashes = backgroundImageHashes(font);
    if (!hashes.length || !attachments?.loaded) return;
    const files = id && store.readFiles ? await store.readFiles({ projectId: id, paths: hashes.flatMap(attachmentCandidates), bytes: true }) : [];
    const found = await attachments.loaded(files);
    const missing = hashes.filter((h) => !found.includes(h));
    if (missing.length) out.notes.push(`${missing.length} background image${missing.length === 1 ? ' is not in the project\'s attachments folder, or does not match its name' : 's are not in the project\'s attachments folder, or do not match their names'}: ${missing.map((h) => `sha256:${h.slice(0, 12)}…`).join(', ')}`);
  });

  hooks.afterOpen.push(async (out, { projectId: id }) => {
    samples = createSampleBook();
    lastBuilt = new Map();
    knownSampleFiles = false;
    if (!id || !store.readFiles) return;
    const read = new Map(await store.readFiles({ projectId: id, paths: [SAMPLES_FILE, BUILDS_FILE] }));
    const parse = (path, key) => {
      const text = read.get(path);
      if (text == null) return [];
      try { return JSON.parse(text)[key] ?? []; } catch { out.problems.push({ file: path, problem: 'not valid JSON', fix: 'Fix or delete the file.' }); return []; }
    };
    samples = createSampleBook({ samples: parse(SAMPLES_FILE, 'samples'), builds: parse(BUILDS_FILE, 'builds') });
    knownSampleFiles = read.has(SAMPLES_FILE);
  });

  /**
   * Saved proof samples: view state, so nothing here is an undo step.
   *   save    { name, text, size, direction, language, features, from, occurrence, group }
   *   list | recall { name, occurrence } | step { by } | cancel | delete { name }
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
  /** @param {{ action?: string, name?: string, by?: number, occurrence?: string | number | null, [field: string]: any }} [input] */
  function sampleAction({ action = 'list', name, by = 1, occurrence, ...rest } = {}) {
    if (action === 'list') return { samples: samples.list(), groups: samples.groups(), showing: samples.view };
    if (action === 'save') {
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

  // ---------------------------------------------------------------- checkpoints

  const requireStore = (what) => { if (!store.readFiles) throw new Error(`${what}: this store cannot read project files.`); };

  async function readCheckpoints() {
    requireStore('checkpoints');
    if (!projectId()) return [];
    const files = await store.readFiles({ projectId: projectId(), prefix: 'history/checkpoints/' });
    return files.filter(([p]) => p.endsWith('.json')).map(([, t]) => JSON.parse(t)).sort((a, b) => (a.t < b.t ? -1 : a.t > b.t ? 1 : a.id < b.id ? -1 : 1));
  }

  /** Save, and snapshot every glyph under a name, in the same journaled write. */
  async function checkpoint({ name, why = '' } = {}) {
    requireStore('checkpoint');
    ensureGlyphIds(session.font);
    const { checkpoint: c, files } = await makeCheckpoint(session.font, { name, why, now: now(), id: ulid(now()) });
    const r = await save({ extraFiles: files });
    session.state.log.push({ tool: 'checkpoint', name: c.name });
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
   * Over the review threshold the edit is a proposal, like any edit.
   */
  async function restore({ checkpoint: ref } = {}) {
    const all = await readCheckpoints();
    if (!ref) throw new Error(`restore: name a checkpoint. Checkpoints: ${all.map((c) => c.name).join(', ') || 'none yet'}`);
    const c = all.find((x) => x.id === ref) ?? all.filter((x) => x.name.toLowerCase() === String(ref).toLowerCase()).pop();
    if (!c) throw new Error(`restore: no checkpoint "${ref}". Checkpoints: ${all.map((x) => x.name).join(', ') || 'none yet'}`);
    const plan = await planRestore(session.font, c, async (paths) => new Map(await store.readFiles({ projectId: projectId(), paths })));
    if (!plan.project && !Object.keys(plan.args.glyphs).length && Object.keys(session.font.glyphs).join('\n') === c.order.filter((n) => session.font.glyphs[n]).join('\n')) {
      return { restored: c.name, unchanged: true, scope: plan.scope, note: `Every glyph${plan.scope === 'glyphs only' ? '' : ' and project field'} is already as it was at this checkpoint.`, notes: plan.notes };
    }
    const before = await checkpoint({ name: `Before restore ${c.name}`, why: `Taken automatically before restoring ${c.name}` });
    // The masters go back first, so restoreGlyphs finds a layer slot for every master it restores.
    const steps = [...(plan.project ? [{ op: 'restoreProject', args: plan.project }] : []), { op: 'restoreGlyphs', args: plan.args }];
    const r = session.tools.edit(steps, { why: `Restore ${c.name}` });
    return {
      restored: c.name, scope: plan.scope, ...(r.fields ? { fields: r.fields } : {}), ...(r.proposal ? { proposal: r.proposal, reason: r.reason } : { applied: true, undoLabel: r.undoLabel }),
      changed: plan.changed, created: plan.created, deleted: plan.deleted, ...(Object.keys(plan.renamed).length ? { renamed: plan.renamed } : {}),
      safety: before.checkpoint, notes: plan.notes, warnings: r.warnings,
    };
  }

  const api = {
    save, saveAs, list, open, newFamily, checkpoint, checkpoints, restore, openFiles, openZip, openGlyphs, link, export: exportFont, accept, dirty, pendingHistory, formats, hooks, sample, compare, derive,
    get samples() { return samples; },
    get linked() { return linked; },
    get projectId() { return projectId(); },
    /** Mark the current revision as saved (a font loaded from elsewhere). */
    markSaved() { savedRev = session.font.rev; },
  };
  session.files = api;
  return api;
}
