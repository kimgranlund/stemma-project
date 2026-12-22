// A link that opens a project and a line of glyphs, as Glyphs' URL scheme does: glyphsapp://show/ opens files by
// path and adds a tab of glyphs chosen by name, with layer ids, without reopening a file already open (Glyphs 4
// Handbook, Appendix > URL Scheme, read 10 December 2026). The page has no URL scheme of its own, so the link is
// its address with a hash: #show?project=ID&glyphs=n,o,v&master=Bold. Read when the page loads and when the hash
// changes; the project is one saved in this browser, opened as the File menu opens it, and the glyphs go to the
// Line scene through the view tool, as ⌘K's "line" does.

import { openedMessage } from '../store/openingReport.js';

/**
 * What a show link asks for, or null when the hash is not one. Names are kept as written; the route refuses the link
 * unless the font has every one. Pure.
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
 * (rubric S4), so unsaved changes are kept: the open is refused, and the refusal is the status line. A link must never
 * pass discard: an address anyone can send would then drop the person's unsaved work. Follows run one at a time, and
 * one that a newer hash change has overtaken stops before it changes the view; what its open found is then said by
 * the newer one.
 * @param {{ session: any, onStatus: (message: string) => void, onOpened?: () => void, onFailed?: (failure: { action: 'open', file: string, error: any }) => void, win?: Window }} options
 * @returns {{ dispose: () => void, follow: () => Promise<void> }} dispose stops following; follow reads the hash now
 */
export function mountLinkRoute({ session, onStatus, onOpened = () => {}, onFailed = () => {}, win = window }) {
  const ac = new AbortController();
  let latest = 0;
  /** What a link's open found, in the File menu's words, until a status line has said it. */
  let report = '';
  /** @type {Promise<void>} */
  let chain = Promise.resolve();

  /**
   * The saved project a link names, by id or else by name, as the store's open resolves it; null when none or
   * several match, and open then says so.
   * @param {string} named
   * @returns {Promise<{ id: string, current: boolean } | null>}
   */
  async function resolve(named) {
    /** @type {{ id: string, name: string, current: boolean }[]} */
    const all = await session.tools.project({ action: 'list' }, { by: 'person' });
    let hits = all.filter((p) => p.id === named);
    if (!hits.length) hits = all.filter((p) => p.name.toLowerCase() === named.toLowerCase());
    return hits.length === 1 ? hits[0] : null;
  }

  /** The status line: what the link did, then what its open found, so neither replaces the other. @param {string} line */
  function say(line) {
    onStatus([line, report].filter(Boolean).join(' · '));
    report = '';
  }

  /** @param {number} n this follow's place; a newer one overtakes it */
  async function run(n) {
    const link = parseShowLink(win.location.hash);
    if (!link) { if (report) say(''); return; }
    let opened = false;
    if (link.project) {
      try {
        const hit = await resolve(link.project);
        if (!hit?.current) {
          // Never { discard: true } here; see above.
          const r = await session.tools.project({ action: 'open', project: hit ? hit.id : link.project }, { by: 'person' });
          opened = true;
          report = r?.opened ? openedMessage(r) : '';
          onOpened();
        }
      } catch (err) {
        if (n === latest) {
          say(`The link did not open its project ${link.project}: ${messageOf(err)}`);
          onFailed({ action: 'open', file: link.project, error: err });
        }
        return;
      }
    }
    if (n !== latest) return;
    try {
      const glyphs = session.font.glyphs;
      const missing = link.glyphs.filter((name) => !Object.hasOwn(glyphs, name));
      if (missing.length) throw new Error(`the font has no glyph ${missing.join(', ')}`);
      if (link.glyphs.length || link.master) {
        session.tools.view({
          ...(link.glyphs.length ? { scene: 'line', line: link.glyphs.map((name) => `/${name}`).join(''), glyph: link.glyphs[0] } : {}),
          ...(link.master ? { master: link.master } : {}),
          why: 'a show link',
        });
      }
      say(`Opened the link${link.project ? ` to ${link.project}` : ''}${link.glyphs.length ? `: ${link.glyphs.join(' ')}` : ''}`);
    } catch (err) {
      say(`${opened ? `Opened ${link.project}, but the` : 'The'} link did not show its ${link.master && !link.glyphs.length ? 'master' : 'glyphs'}: ${messageOf(err)}`);
    }
  }

  function follow() {
    const n = ++latest;
    chain = chain.then(() => (n === latest ? run(n) : undefined));
    return chain;
  }
  win.addEventListener('hashchange', () => { follow(); }, { signal: ac.signal });
  follow();
  return { dispose() { ac.abort(); }, follow };
}

/** @param {unknown} err */
function messageOf(err) { return err instanceof Error ? err.message : String(err); }
