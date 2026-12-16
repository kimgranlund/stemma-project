// A link that opens a project and a line of glyphs, as Glyphs' URL scheme does: glyphsapp://show/ opens files by
// path and adds a tab of glyphs chosen by name, with layer ids, without reopening a file already open (Glyphs 4
// Handbook, Appendix > URL Scheme, read 10 December 2026). The page has no URL scheme of its own, so the link is
// its address with a hash: #show?project=ID&glyphs=n,o,v&master=Bold. Read when the page loads and when the hash
// changes; the project is one saved in this browser, opened as the File menu opens it, and the glyphs go to the
// Line scene through the view tool, as ⌘K's "line" does.

/**
 * What a show link asks for, or null when the hash is not one. Names are kept as written; the view tool refuses a
 * glyph the font lacks. Pure.
 * @param {string} hash location.hash, with or without its #
 * @returns {{ project: string | null, glyphs: string[], master: string | null } | null}
 */
function parseShowLink(hash) {
  const h = hash.replace(/^#/, '');
  if (!/^show(\?|$)/.test(h)) return null;
  const q = new URLSearchParams(h.slice(5));
  const glyphs = (q.get('glyphs') ?? '').split(',').map((n) => n.trim()).filter(Boolean);
  return { project: q.get('project') || null, glyphs, master: q.get('master') || null };
}

/**
 * Follow show links now and on each hash change. Opening a project goes through session.tools.project as the person
 * (rubric S4), so unsaved changes are kept: the open is refused, and the refusal is the status line.
 * @param {{ session: any, onStatus: (message: string) => void, onOpened?: () => void, win?: Window }} options
 * @returns {{ dispose: () => void, follow: () => Promise<void> }} dispose stops following; follow reads the hash now
 */
export function mountLinkRoute({ session, onStatus, onOpened = () => {}, win = window }) {
  const ac = new AbortController();
  async function follow() {
    const link = parseShowLink(win.location.hash);
    if (!link) return;
    try {
      if (link.project && link.project !== session.font.project?.manifest?.id) {
        await session.tools.project({ action: 'open', project: link.project }, { by: 'person' });
        onOpened();
      }
      if (link.glyphs.length || link.master) {
        session.tools.view({
          ...(link.glyphs.length ? { scene: 'line', line: link.glyphs.map((n) => `/${n}`).join(''), glyph: link.glyphs[0] } : {}),
          ...(link.master ? { master: link.master } : {}),
          why: 'a show link',
        });
      }
      onStatus(`Opened the link${link.project ? ` to ${link.project}` : ''}${link.glyphs.length ? `: ${link.glyphs.join(' ')}` : ''}`);
    } catch (err) {
      onStatus(`The link did not open: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  win.addEventListener('hashchange', () => { follow(); }, { signal: ac.signal });
  follow();
  return { dispose() { ac.abort(); }, follow };
}
