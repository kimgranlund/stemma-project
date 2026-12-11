// The project store: every project's working copy, in one file system.
//
//   <root>/projects/<project id>/Atlas.stemma/...   byte-identical to the folder on disk
//   <root>/trash/<project id>-<time>/...             deleted projects
//
// In the app the root is OPFS and this runs in the store worker, the only
// writer. Tests run it on a memory fs. Every method takes and returns plain
// data, so the worker can pass it through postMessage unchanged.

import { subFS, createMemoryFS } from './fs.js';
import { loadProject, saveProject, exportTree, findProjectRoot, findSources, ensureGlyphIds } from './project.js';
import { zipTree, unzipTree } from './zip.js';
import { join, dirname, hashBytes, toText, ulid, safeName } from './paths.js';
import { glyphsToUFO } from './glyphs/toUFO.js';
import { fontToGlyphs } from './glyphs/toGlyphs.js';
import { compileFonts } from '../export/compile.js';

export function createProjectStore(rootFS) {
  const projectFS = (id) => subFS(rootFS, `projects/${id}`);

  async function exists(id) { return (await rootFS.list(`projects/${id}`)).length > 0; }

  /** Write a tree (Map of path -> bytes) as a new project, or as a copy when it was a plain UFO folder. */
  async function importTree(tree) {
    let paths = [...tree.keys()];
    let root = findProjectRoot(paths);
    if (root != null) {
      let manifest = null;
      try { manifest = JSON.parse(toText(tree.get(join(root, 'stemma.json')))); } catch { /* checked on load */ }
      if (root === '') {
        // The person picked the .stemma folder itself: keep it as a folder inside the project, as on disk.
        const dir = `${safeName(manifest?.name, 'Untitled')}.stemma`;
        tree = new Map([...tree].map(([p, d]) => [join(dir, p), d]));
        root = dir;
      }
      let id = manifest?.id && /^[0-9A-Z]{26}$/.test(manifest.id) ? manifest.id : ulid();
      if (await exists(id)) await trash(id);
      const fs = projectFS(id);
      for (const [p, d] of tree) await fs.write(p, d);
      const { font, report, unknownWords } = await loadProject(fs);
      return { projectId: id, font, report, unknownWords };
    }
    if (!findSources(paths)) {
      if (paths.some((p) => /\.glyphspackage(\/|$)/i.test(p) || /(^|\/)order\.plist$/.test(p))) throw new Error('This is a .glyphspackage folder. Stemma imports single .glyphs files for now: in Glyphs 3, use File > Save As and pick the .glyphs format, then import that file.');
      throw new Error('No stemma.json, designspace or UFO found.');
    }
    // Plain UFO sources: copy the sources folder into Name.stemma/sources/ as it is (so
    // background layers and other files come along), then save the project around it.
    const { font, report } = await loadProject(createMemoryFS(tree));
    const id = ulid();
    const fs = projectFS(id);
    const found = findSources(paths);
    const srcDir = dirname(found.designspace ?? found.ufos[0]);
    const dir = `${safeName(font.familyName, 'Untitled')}.stemma`;
    for (const [p, d] of tree) if (!srcDir || p.startsWith(srcDir + '/')) await fs.write(join(dir, 'sources', srcDir ? p.slice(srcDir.length + 1) : p), d);
    font.project = { dir: null, manifest: { id } };
    await saveProject(fs, font);
    const loaded = await loadProject(projectFS(id));
    loaded.report.problems.unshift(...report.problems);
    loaded.report.imported = true;
    loaded.report.assignedIds = report.assignedIds;
    return { projectId: id, ...loaded };
  }

  async function trash(id) {
    const files = await rootFS.list(`projects/${id}`);
    const dest = `trash/${id}-${Date.now()}`;
    for (const p of files) await rootFS.rename(p, dest + p.slice(`projects/${id}`.length));
    await rootFS.removeTree(`projects/${id}`);
  }

  return {
    /** Projects in the store: [{ id, name, root }]. */
    async list() {
      const ids = [...new Set((await rootFS.list('projects')).map((p) => p.split('/')[1]))];
      const out = [];
      for (const id of ids) {
        const fs = projectFS(id);
        const root = findProjectRoot(await fs.list());
        let name = id;
        try { name = JSON.parse(toText(await fs.read(join(root, 'stemma.json')))).name ?? id; } catch { /* unreadable manifest */ }
        out.push({ id, name, root });
      }
      return out;
    },

    /** Save a font. A font with no project id becomes a new project. */
    async save({ font, history = [], sessionId = null, now = Date.now(), extraFiles, removeFiles, unknownWords = null, unknownWordsBase = null }) {
      let id = font.project?.manifest?.id;
      if (!id) {
        id = ulid();
        font = { ...font, project: { ...(font.project ?? {}), dir: null, manifest: { ...(font.project?.manifest ?? {}), id } } };
      }
      const r = await saveProject(projectFS(id), font, { history, sessionId, now, extraFiles, removeFiles, unknownWords, unknownWordsBase });
      return { projectId: id, root: r.root, written: r.written, removed: r.removed, unchanged: r.unchanged, manifest: r.manifest, glyphIds: r.glyphIds, unknownWords: r.unknownWords };
    },

    async load({ projectId }) {
      if (!(await exists(projectId))) throw new Error(`No project ${projectId} in this browser.`);
      return { projectId, ...(await loadProject(projectFS(projectId))) };
    },

    /**
     * Text files of a saved project, by folder or by path, relative to the project
     * folder: readFiles({ projectId, prefix: 'history/checkpoints/' }) or
     * readFiles({ projectId, paths: ['objects/ab/cd….glif'] }). Returns [[path, text]].
     */
    async readFiles({ projectId, prefix = null, paths = null }) {
      const fs = projectFS(projectId);
      const all = await fs.list();
      const root = findProjectRoot(all);
      const strip = (p) => (root ? p.slice(root.length + 1) : p);
      const wanted = paths ? paths.map((p) => join(root, p)) : all.filter((p) => strip(p).startsWith(prefix ?? ''));
      const out = [];
      for (const p of wanted) { const t = toText(await fs.read(p)); if (t != null) out.push([strip(p), t]); }
      return out;
    },

    async remove({ projectId }) { await trash(projectId); return { trashed: projectId }; },

    /** The project as a .stemma.zip (cache/ left out). */
    async exportZip({ projectId }) {
      const tree = await exportTree(projectFS(projectId));
      const root = findProjectRoot([...tree.keys()]);
      return { bytes: await zipTree(tree), fileName: `${root ?? projectId}.zip` };
    },

    async importZip({ bytes }) { return importTree(await unzipTree(bytes)); },

    /** A Glyphs 3 .glyphs file becomes a new project: converted to UFOs, then opened like a UFO folder. */
    async importGlyphs({ bytes, fileName = 'Font.glyphs' }) {
      const { tree, report } = glyphsToUFO(toText(bytes), { fileName });
      const r = await importTree(new Map([...tree].map(([p, t]) => [join('sources', p), t])));
      const skipped = Object.entries(report.notImported);
      if (skipped.length) r.report.problems.push({ file: fileName, problem: `not imported from Glyphs: ${skipped.map(([k, n]) => `${k}${n > 1 ? ` (${n})` : ''}`).join(', ')}`, fix: 'Keep the .glyphs file for these; Stemma does not read them yet.' });
      r.report.notImported = report.notImported;
      return r;
    },

    /**
     * A file to hand to the person, built from the saved project:
     *   zip     the .stemma folder as a .stemma.zip (cache/ left out)
     *   ufo     the designspace and its UFOs only, as Family-ufo.zip, for fontmake and other UFO tools
     *   glyphs  a Glyphs 3 .glyphs file (src/store/glyphs/toGlyphs.js)
     * Returns { bytes, fileName, files }.
     */
    async exportFile({ projectId, format = 'zip', options = {} }) {
      if (format === 'zip') { const r = await this.exportZip({ projectId }); return { ...r, files: null }; }
      const fs = projectFS(projectId);
      const tree = await exportTree(fs);
      const root = findProjectRoot([...tree.keys()]);
      const manifest = JSON.parse(toText(tree.get(join(root, 'stemma.json'))));
      const dsPath = join(root, manifest.sources.designspace);
      const srcDir = dirname(dsPath);
      const name = (root ?? projectId).replace(/\.stemma$/, '');
      if (format === 'ufo') {
        const out = new Map();
        for (const [p, d] of tree) if (p.startsWith(srcDir + '/')) out.set(join(`${name}-ufo`, p.slice(srcDir.length + 1)), d);
        return { bytes: await zipTree(out), fileName: `${name}-ufo.zip`, files: out.size };
      }
      if (format === 'glyphs') {
        const { font } = await loadProject(fs);
        const { text, notes } = fontToGlyphs(font, tree, srcDir);
        return { bytes: new TextEncoder().encode(text), fileName: `${name}.glyphs`, files: null, notes };
      }
      if (format === 'otf' || format === 'ttf') {
        const { font } = await loadProject(fs);
        const r = await compileFonts(font, { format, tree, srcDir, only: options.only ?? null, masters: !!options.masters, keepOverlaps: !!options.keepOverlaps });
        if (!r.fonts.length) throw new Error(`export: no font was built. ${r.failed.map((f) => `${f.font}: ${f.reason}`).join(' ')}`);
        const notes = [...r.failed.map((f) => `Not built: ${f.font}: ${f.reason}`), ...r.notes];
        const fonts = r.fonts.map((f) => f.fileName);
        if (r.fonts.length === 1) return { bytes: r.fonts[0].bytes, fileName: r.fonts[0].fileName, files: null, fonts, failed: r.failed, notes };
        const out = new Map(r.fonts.map((f) => [join(`${name}-${format}`, f.fileName), f.bytes]));
        return { bytes: await zipTree(out), fileName: `${name}-${format}.zip`, files: out.size, fonts, failed: r.failed, notes };
      }
      throw new Error(`export: unknown format ${format}. Formats: zip, ufo, glyphs, otf, ttf`);
    },

    /**
     * Files from a folder the person picked (webkitdirectory or a directory handle read on the main thread).
     * With linked: true the folder stays linked, so the files as read become the sync baseline:
     * the next syncLinked writes what Stemma changed and only reports files changed on disk since.
     */
    async importFiles({ files, linked = false }) {
      const r = await importTree(new Map(files));
      if (linked) {
        const pickedRoot = findProjectRoot(files.map(([p]) => p)) ?? '';
        const baseline = {};
        for (const [p, d] of files) {
          if (pickedRoot && !p.startsWith(pickedRoot + '/')) continue;
          if (/(^|\/)cache\//.test(p)) continue;
          baseline[pickedRoot ? p.slice(pickedRoot.length + 1) : p] = hashBytes(d);
        }
        await projectFS(r.projectId).write(join(r.font.project.dir, 'cache/linked.json'), JSON.stringify(baseline));
      }
      return r;
    },

    /**
     * Sync the project to a linked folder: the .stemma folder on disk, as an fs
     * over the FileSystemDirectoryHandle the person picked. Writes only changed
     * files. A file changed on disk since the last sync is not overwritten: it
     * comes back in `conflicts`. Sources linked from outside the folder are
     * left out, in `skipped`.
     */
    async syncLinked({ projectId, linkedFS }) {
      const fs = projectFS(projectId);
      const tree = await exportTree(fs);
      const root = findProjectRoot([...tree.keys()]);
      const stateFile = join(root, 'cache/linked.json');
      const last = JSON.parse(toText(await fs.read(stateFile)) ?? '{}');
      const next = {}, written = [], conflicts = [], skipped = [];
      for (const [full, bytes] of tree) {
        if (root && !full.startsWith(root + '/')) { skipped.push(full); continue; }
        const p = root ? full.slice(root.length + 1) : full;
        const h = hashBytes(bytes);
        const disk = await linkedFS.read(p);
        const dh = disk ? hashBytes(disk) : null;
        if (dh === h) { next[p] = h; continue; }
        if (dh === null || dh === last[p]) { await linkedFS.write(p, bytes); next[p] = h; written.push(p); continue; }
        conflicts.push(p);
        if (last[p]) next[p] = last[p];
      }
      // Files Stemma removed since the last sync (a closed proposal, a deleted glyph) go from disk too,
      // unless they changed there since.
      const removed = [];
      for (const [p, h] of Object.entries(last)) {
        if (p in next || tree.has(root ? join(root, p) : p)) continue;
        const disk = await linkedFS.read(p);
        if (disk == null) continue;
        if (hashBytes(disk) === h) { await linkedFS.remove(p); removed.push(p); } else { conflicts.push(p); next[p] = h; }
      }
      await fs.write(stateFile, JSON.stringify(next));
      return { written, conflicts, skipped, removed };
    },

    ensureGlyphIds,
  };
}
