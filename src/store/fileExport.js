// Export in the files service: what an export would write (exportSummary), the export tool, which
// holds a proposal when the caller policy says so (src/core/policy.js) or the caller asks, and accept, which writes an accepted export or
// saves an accepted skill. Split from files.js.

import { settingsOf, defaultMasterOf, brokenComponents, componentClosure, targetLabel } from '../core/model.js';
import { isSmart } from '../core/smart.js';
import { exportTargets, selectTargets, leftOutOf, fileNameClashes, skipExportGlyphs } from '../export/sources.js';
import { plannedFiles, clashMessage } from '../export/compile.js';
import { derivedTargets } from '../export/derive.js';
import { EXPORT_FORMATS } from '../export/formats.js';
import { variableFontPlan, plannedVariableFiles, wholeFont } from '../export/variableFonts.js';
import { textHash } from '../core/digest.js';
import { decide } from '../core/policy.js';

/** Files of a project folder that are not the font: a change in one leaves an export as it was reviewed. */
const NOT_THE_FONT = /^(proposals|history|vocab|proof|references|cache)\//;

/** @param {any} font @param {{ only?: string | null, masters?: boolean }} options */
function fontNames(font, { only = null, masters = false }) {
  return chosenTargets(font, { only, masters }).map((t) => t.styleName);
}

/** @param {any} font @param {{ only?: string | null, masters?: boolean }} options */
function chosenTargets(font, { only = null, masters = false }) {
  const { targets: own, leftOut } = exportTargets(font);
  return selectTargets([...own, ...derivedTargets(font, own).targets], { only, masters, leftOut });
}

/**
 * The files an otf or ttf export would write, and the fonts that would share one or whose filename is
 * refused, so the proposal names them before it is accepted (#237).
 * @param {any} font @param {string} format @param {{ only?: string | null, masters?: boolean }} options
 */
export function plannedExportFiles(font, format, options = {}) {
  const planned = plannedFiles(font, chosenTargets(font, options), format);
  const clashes = fileNameClashes(planned.filter((p) => p.fileName));
  const refused = planned.filter((p) => p.problem).map((p) => `${p.target.styleName}: ${p.problem}`);
  return { files: planned.filter((p) => p.fileName).map((p) => p.fileName), clashes, refused };
}

/** Why each instance with no place is not in the fonts an export builds; --only picks a whole font of a variable export. @param {any} font @param {string} format @param {{ only?: string | null, masters?: boolean }} options */
const leftOutBy = (font, format, options) => (EXPORT_FORMATS[format]?.variable ? exportTargets(font).leftOut : EXPORT_FORMATS[format]?.fonts ? leftOutOf(exportTargets(font).leftOut, options) : []).map((t) => t.problem);

/** Why each instance Stemma keeps only as written is not in what an export builds, a Glyphs file too. @param {any} font @param {string} format @param {{ only?: string | null, masters?: boolean }} options */
function unreadBy(font, format, options) {
  if (format === 'zip' || format === 'ufo') return []; // copies of the files, which have it
  const { unread } = exportTargets(font);
  return (EXPORT_FORMATS[format]?.fonts ? leftOutOf(unread, options) : unread).map((t) => t.problem);
}

/** How many broken placements one export note names before it only counts the rest. */
const NAMED = 5;

/**
 * What a font build gets wrong without saying which component did it: one whose glyph is missing is left
 * out. One that leads back to its own glyph repeats the outlines in the loop; with none there, a TTF or
 * variable build stops and an OTF glyph is empty. Read in the glyphs the fonts hold and the
 * ones their masters place, on every layer of each, whichever fonts were asked for.
 * @param {any} font @returns {string[]}
 */
export function brokenPlacementNotes(font) {
  const skip = skipExportGlyphs(font);
  const drawn = new Set(Object.keys(font.glyphs).filter((n) => !skip.has(n)));
  for (const name of [...drawn]) componentClosure(font, name, drawn);
  const lines = { missing: /** @type {Map<string, Set<string>>} */ (new Map()), cycle: /** @type {Map<string, Set<string>>} */ (new Map()) };
  for (const b of brokenComponents(font, drawn)) {
    const key = `${b.host} places ${b.base}`, at = lines[b.reason];
    at.set(key, (at.get(key) ?? new Set()).add(targetLabel(font, b.target)));
  }
  const say = (/** @type {Map<string, Set<string>>} */ at, /** @type {string} */ what) => (at.size
    ? [`${what}: ${[...at].slice(0, NAMED).map(([key, masters]) => `${key} (${[...masters].join(', ')})`).join('; ')}${at.size > NAMED ? `; and ${at.size - NAMED} more, which check all lists` : ''}.`]
    : []);
  return [
    ...say(lines.missing, 'Components left out, because the glyph they place is not in the font or not in that master'),
    ...say(lines.cycle, 'Components that lead back to their own glyph, so it comes out empty or with its shapes repeated, or the build stops'),
  ];
}

/**
 * export and accept over a file service's store and session. download(bytes, fileName) hands a file
 * to the person.
 * @param {{ store: any, session: any, tell: (message: string) => void, download: (bytes: Uint8Array, fileName: string) => unknown, now: () => number, saved: ReturnType<typeof import('./fileSave.js').saveState>, proof: ReturnType<typeof import('./proofSamples.js').proofSamples>, projectId: () => string | null }} parts
 */
export function exportTools({ store, session, download, now, saved, proof, projectId, tell }) {
  const { unstored: dirty, save } = saved; // an export builds from the browser's copy, so a linked folder that is behind does not stop it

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
    if (f.fonts || f.variable) notes.push(...brokenPlacementNotes(font));
    if (f.notes) notes.push(...f.notes(font));
    const out = { format, label: f.label, contents: f.summary, glyphs: Object.keys(font.glyphs).length, masters: font.masters.map((m) => m.name), notes };
    if (f.fonts) {
      out.fonts = fontNames(font, options);
      const plan = plannedExportFiles(font, format, options);
      out.files = plan.files;
      if (plan.clashes.length) {
        out.clashes = plan.clashes;
        out.notes.push(`${clashMessage(plan.clashes).replace(/^export: /, '')} Accepting as it is builds nothing.`);
      }
      out.notes.push(...plan.refused);
      if (options.keepOverlaps) out.keepOverlaps = true;
      if (options.autohint) { out.autohint = true; out.notes.push('Each font gets CFF stem hints from Stemma\'s autohinter (no hint replacement yet); a font that cannot be hinted is not built, and the reason says why.'); }
    }
    out.notes.push(...leftOutBy(font, format, options));
    if (f.variable) {
      if (font.masters.length < 2) throw new Error('export variable: a variable font needs at least two masters; this font has one. Export otf or ttf instead.');
      const plan = variableFontPlan(font);
      out.notes.push(...plan.problems);
      if (!plan.single) {
        // Several variable fonts (issue #236): each file with the axes it varies along and where the rest are pinned.
        const p = plannedVariableFiles(plan, options.only ?? null);
        out.files = p.files;
        out.variableFonts = p.lines;
        out.notes.push(`The designspace describes ${plan.fonts.length} variable font${plan.fonts.length === 1 ? '' : 's'}${options.only ? `; ${p.lines.length} is built` : ''}: ${p.lines.join('; ')}.${p.files.length > 1 ? ' They come in one zip.' : ''}`);
        if (p.clashes.length) {
          out.clashes = p.clashes;
          out.notes.push(`${p.clashes.map((c) => `${c.targets.join(' and ')} would both be written as ${c.fileName}`).join('; ')}. Accepting as it is builds nothing.`);
        }
        out.notes.push(...p.refused.map((r) => `Not built: ${r}`));
        const recipe = font.settings?.font?.derivedStyles?.[defaultMasterOf(font).id];
        if (recipe && recipe.enabled !== false) {
          out.notes.push(plan.italic && !plan.fonts[0].problem
            ? `The default master has a derived italic, so a variable italic is built beside ${plan.fonts[0].fileName}, every master slanted by ${recipe.angle}°; the two fonts come in one zip.`
            : 'The default master has a derived italic, but no variable italic is built: the designspace names its variable fonts itself, and only one font over every axis in full gets an italic beside it.');
        }
        return out;
      }
      const { axes, targets } = exportTargets(font);
      out.axes = axes.map((a) => a.tag);
      out.namedInstances = targets.filter((t) => t.kind === 'instance').map((t) => t.styleName);
      const italic = font.settings?.font?.derivedStyles?.[defaultMasterOf(font).id];
      if (italic && italic.enabled !== false) out.notes.push(`The default master has a derived italic, so a variable italic is built too, every master slanted by ${italic.angle}°; the two fonts come in one zip.`);
    }
    return out;
  }

  /**
   * Save if needed, build the file, hand it to the person. onSave gets each save's result, and whether it
   * ran before the build: accept follows its proposal through a save that read a changed folder again.
   * keep: false for a caller that may not write the project (a CI run): nothing is saved before or
   * after, so no build receipt goes into proof/, and the result carries each font's digest straight
   * from the build. For that caller an export that built only some of its fonts is a failure, and
   * nothing is handed over: a CI run has nobody to read "Not built" in a result, and half the fonts in
   * its artifact would pass for all of them. So is one that leaves out an instance, or is built from
   * damaged files (refuseDamage in unreadable.js). Any other caller gets the fonts that were built, with the
   * ones that were not in `failed`, as before.
   * @param {string} format @param {Record<string, any>} [options]
   * @param {{ keep?: boolean, onSave?: (r: any, before: boolean) => void }} [opts]
   */
  async function writeExport(format, options = {}, { keep = true, onSave = () => {} } = {}) {
    if (keep && (!projectId() || dirty())) onSave(await save({ quiet: true }), true);
    else if (!keep && (!projectId() || dirty())) throw new Error('export: CI builds from the project as it is saved, and this session has none saved to build from. Run it on a .stemma folder: stemma Font.stemma --ci -e "export otf".');
    const leftOut = keep ? [] : leftOutBy(session.font, format, options);
    const unread = keep ? [] : unreadBy(session.font, format, options);
    if (leftOut.length || unread.length) {
      const why = [...(leftOut.length ? [...leftOut, 'Set the place in Stemma, or with the stemma binary without --ci, and commit the result.'] : []), ...(unread.length ? [...unread, 'Give it a place Stemma reads, an xvalue or a uservalue for each axis, in the designspace file, and commit the result.'] : [])];
      throw new Error(`export ${format}: CI fails an export that is not whole, so nothing was written. ${why.join(' ')}`);
    }
    const { bytes, fileName, files, notes, fonts, failed, builds } = await store.exportFile({ projectId: projectId(), format, options, ...(keep ? {} : { strict: true }) });
    if (!keep && failed?.length) {
      const built = fonts?.length ?? 0;
      throw new Error(`export ${format}: ${failed.length} of ${built + failed.length} fonts ${failed.length === 1 ? 'was' : 'were'} not built, and CI fails an export that is not whole, so nothing was written. ${failed.map((/** @type {{ font: string, reason: string }} */ f) => `${f.font}: ${f.reason}`).join(' ')} Fix ${failed.length === 1 ? 'it' : 'them'} in Stemma, or with the stemma binary without --ci, and commit the result.`);
    }
    await download(bytes, fileName);
    if (format === 'zip' && notes?.length) tell(notes.join(' ')); // it holds originals (zipProject)
    session.record({ tool: 'export', format, fileName });
    let receipts = null;
    if (builds?.length && !keep) receipts = builds;
    else if (builds?.length) {
      // The digest of each font handed over, and its bytes until the next build replaces them.
      receipts = proof.addBuilds(builds, { rev: session.font.rev, at: new Date(now()).toISOString() });
      // The person has the file by now: a failure from here on is the save's, and says so (fileFailureEntry in src/diag/capture.js).
      try { onSave(await save({ quiet: true }), false); } catch (err) { throw Object.assign(/** @type {any} */ (err), { exported: fileName }); }
    }
    return {
      exported: fileName, format, bytes: bytes.length, ...(files != null ? { files } : {}), ...(fonts ? { fonts } : {}),
      ...(receipts ? { builds: receipts.map((r) => ({ fileName: r.fileName, digest: r.digest })) } : {}),
      ...(failed?.length ? { failed } : {}), ...(notes?.length ? { written: notes } : {}),
    };
  }

  /**
   * Export the font. When the caller policy holds an export for this caller (src/core/policy.js:
   * the agent's export is held while the font's alwaysPropose lists export, the default; the person's
   * never is), or propose is set, nothing is written: an export proposal is held for the person to
   * accept. caller is the surface's to set and defaults to the agent, so a caller that names none is
   * held, never let through. direct: true is the person's own click in the header; it counts only
   * for the person, and a refusal stands whatever the flags.
   * omitSkipped builds a font binary or a .glyphs file without live treatments whose target is gone or ambiguous, naming each.
   * @param {{ format?: string, propose?: boolean, direct?: boolean, caller?: import('../core/policy.js').CallerKind, only?: string | null, masters?: boolean, keepOverlaps?: boolean, omitSkipped?: boolean, autohint?: boolean }} [req]
   */
  async function exportFont({ format = 'zip', propose = false, direct = false, caller = 'agent', only = null, masters = false, keepOverlaps = false, omitSkipped = false, autohint = false } = {}) {
    if (autohint && format !== 'otf') throw new Error(`export ${format}: --autohint adds CFF hints, so it is for export otf only; TrueType hinting is not built yet (issue #44).`);
    if (formats[format]?.variable && (masters || keepOverlaps)) throw new Error('export variable builds its fonts from every master, with overlaps kept; --masters and --keep-overlaps are for otf and ttf.');
    if (formats[format]?.variable && only && variableFontPlan(session.font).single) throw new Error('export variable --only picks one of the variable fonts a designspace describes (<variable-fonts>, or one per discrete axis value); this one describes a single variable font, so export variable without --only.');
    const binary = formats[format]?.fonts || formats[format]?.variable;
    const drawsTreatments = binary || format === 'glyphs' || format === 'glyphspackage';
    const options = binary ? { ...(only ? { only } : {}), ...(masters ? { masters: true } : {}), ...(keepOverlaps ? { keepOverlaps: true } : {}), ...(omitSkipped ? { omitSkipped: true } : {}), ...(autohint ? { autohint: true } : {}) } : drawsTreatments && omitSkipped ? { omitSkipped: true } : {};
    const summary = exportSummary(format, options);
    const policy = decide(caller, { export: true }, settingsOf(session.font).agent);
    if (policy.verdict === 'refuse') throw new Error(`export: ${policy.reason}`);
    const click = direct && caller === 'person';
    const held = !click && policy.verdict === 'propose';
    if (!click && (propose || held)) {
      // The options travel with the proposal, so accepting it builds what was proposed.
      const id = session.holdExport({ caller, format, options, summary, basis: exportBasis(), why: `Export ${summary.label}${summary.fonts ? `: ${summary.fonts.join(', ')}` : ''}` });
      return { proposal: id, reason: held ? policy.reason : 'asked to propose', ...summary, accept: `The person accepts it: accept ${id}` };
    }
    // A caller refused every edit (a CI run) builds from the folder as it is and leaves no receipt in it.
    const keep = decide(caller, { glyphs: 0 }, settingsOf(session.font).agent).verdict !== 'refuse';
    return { ...summary, ...(await writeExport(format, options, { keep })) };
  }

  /**
   * The person accepts a skill proposal: the skill file is written to the project's
   * skills/ folder (or removed) in the same journaled save as the font, and the
   * session's skill set is rebuilt. Refused when the file changed since the proposal.
   * The proposal stays open if the save fails. It is marked as being settled while the save runs, so a
   * save that goes ahead and reads a changed folder again (the Node host) does not report it dropped; the
   * folder's skills, this one among them, are then the session's.
   */
  async function acceptSkill(p) {
    const files = session.state.projectSkills;
    const current = files.find((f) => f.path.replace(/^.*\//, '') === `${p.name}.md`) ?? null;
    if (textHash(current?.text ?? null) !== p.baseHash) {
      throw new Error(`${p.id} is stale: the skill ${p.name} ${current ? 'changed' : 'was removed'} since it was proposed. Reject it and ask for it again.`);
    }
    if (session.font.project?.readOnly) throw new Error('This project is open read-only, so its skills cannot be saved.');
    let r;
    p.settling = true;
    try {
      r = await save({ quiet: true, ...(p.text == null ? { removeFiles: [p.path] } : { extraFiles: { [p.path]: p.text } }) });
    } finally {
      delete p.settling;
    }
    if (!r.reloaded) {
      const next = files.filter((f) => f !== current);
      if (p.text != null) next.push({ path: current?.path ?? p.path, text: p.text });
      session.setProjectSkills(next.sort((a, b) => a.path.localeCompare(b.path)));
    }
    session.settleExport(p.id, { tool: 'commit', proposal: p.id, accepted: [p.path] });
    const conflicts = (r.conflicts ?? []).filter((c) => c === p.path || c.endsWith(`/${p.path}`));
    return {
      accepted: p.id, skill: p.name, action: p.action, file: p.path, saved: r.saved,
      ...(r.linked ? { linked: r.linked } : {}),
      ...(r.reloaded ? { reloaded: r.reloaded } : {}),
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
   * A save on the way may read a changed folder again (the Node host), which rebuilds the proposal under a
   * new handle: the accept follows it there. It is refused when the proposal was closed in the folder, or
   * when font files changed on disk, since the build would not be of the font that was reviewed.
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
    /** @type {string | null} */
    let handle = id;
    let reloaded = null;
    const r = await writeExport(p.format, p.options ?? {}, { onSave: (saved, before) => {
      if (!saved?.reloaded) return;
      reloaded = saved.reloaded;
      const was = handle;
      handle = was && (reloaded.proposals.find((/** @type {any} */ x) => x.was === was)?.proposal ?? null);
      if (!before) return; // the files are written; there is only the proposal to close, if it is still open
      if (!handle) {
        const dropped = reloaded.dropped.find((/** @type {any} */ x) => x.was === was);
        throw new Error(`${id} is no longer open: the folder changed on disk and was read again, and ${dropped ? dropped.problem : 'it was accepted or rejected there'}. Nothing was exported.`);
      }
      const fontFiles = reloaded.changed.filter((/** @type {string} */ f) => !NOT_THE_FONT.test(f));
      if (fontFiles.length) throw new Error(`${id} is stale: ${fontFiles.slice(0, 4).join(', ')}${fontFiles.length > 4 ? ` and ${fontFiles.length - 4} more` : ''} changed on disk since it was proposed, so it would not build what was reviewed. The session now holds the font as it is on disk, and the proposal is ${handle} there: review it and accept ${handle}. Nothing was exported.`);
    } });
    if (handle) session.settleExport(handle, { tool: 'commit', proposal: handle, accepted: [r.exported] });
    return { accepted: id, ...r, ...(reloaded ? { reloaded } : {}) };
  }

  return { formats, exportFont, accept };
}
