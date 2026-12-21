// A pane group: one rail pane that holds several subpanes, each an ordinary Panel kept in its own
// file (docs/design/screen-layout.md, "Panels"). A stack shows every subpane under its own header,
// for panes used together (Layers: shapes, components and treatments), and a header folds its
// subpane away, unmounted, so a slow one costs nothing until it is wanted; tabs show one subpane at
// a time, for panes that are visited apart (Masters: masters, zones, italic). The host (layout.js)
// mounts a group as one panel; the group mounts its subpanes, so each subpane's code is unchanged.
//
// A subpane id stays a pane id the agent and the saved layout know: openPane('zones') opens
// Masters on its Zones tab, and the open tab is what the page reports to the agent.

import { nextIndex, modified } from '../controls.js';

const TABS_KEY = 'stemma.panelTabs.v1';
const FOLDS_KEY = 'stemma.panelFolds.v1';

/**
 * A saved object, or {} when there is none or it is not an object.
 * @param {Storage | undefined} storage
 * @param {string} key
 * @returns {Record<string, unknown>}
 */
function readSaved(storage, key) {
  try {
    const v = JSON.parse(storage?.getItem(key) ?? 'null');
    return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  } catch { return {}; } // unreadable: start from nothing, as with no saved value
}

/**
 * The subpane a tab group last showed, or its first. storage: localStorage or a stand-in.
 * @param {Storage | undefined} storage
 * @param {{ id: string, subpanes: ReadonlyArray<{ id: string }> }} group
 * @returns {string}
 */
export function readTab(storage, group) {
  const id = readSaved(storage, TABS_KEY)[group.id];
  return typeof id === 'string' && group.subpanes.some((s) => s.id === id) ? id : group.subpanes[0].id;
}

/**
 * Remember the tab a group shows; storage that is full or blocked just keeps nothing.
 * @param {Storage | undefined} storage
 * @param {string} groupId
 * @param {string} subpaneId
 * @returns {void}
 */
export function writeTab(storage, groupId, subpaneId) {
  try { storage?.setItem(TABS_KEY, JSON.stringify({ ...readSaved(storage, TABS_KEY), [groupId]: subpaneId })); } catch { /* nothing kept */ }
}

/**
 * Whether a stacked subpane was folded away (every subpane starts open).
 * @param {Storage | undefined} storage
 * @param {string} subpaneId
 * @returns {boolean}
 */
export function readFolded(storage, subpaneId) {
  return readSaved(storage, FOLDS_KEY)[subpaneId] === true;
}

/**
 * Remember a stacked subpane folded or open.
 * @param {Storage | undefined} storage
 * @param {string} subpaneId
 * @param {boolean} folded
 * @returns {void}
 */
export function writeFolded(storage, subpaneId, folded) {
  try {
    const { [subpaneId]: _was, ...rest } = readSaved(storage, FOLDS_KEY);
    storage?.setItem(FOLDS_KEY, JSON.stringify(folded ? { ...rest, [subpaneId]: true } : rest));
  } catch { /* nothing kept */ }
}

/**
 * A Panel made of subpanes.
 * @param {{ id: string, label: string, icon: string, title: string, railGroup?: 'glyph' | 'font' | 'find',
 *   layout: 'stack' | 'tabs',
 *   subpanes: import('./index.js').Panel[], headings?: Record<string, string> }} spec
 *   headings: a stack section's header where the subpane's own label would repeat the group's
 * @returns {import('./index.js').Panel}
 */
export function groupPanel({ id, label, icon, title, railGroup, layout, subpanes, headings = {} }) {
  /** @type {null | ((subpane: string) => void)} */
  let showLive = null;
  return {
    id, label, icon, title, railGroup, layout, subpanes,
    show(subpane) { showLive?.(subpane); },
    mount(el, ctx) {
      const ac = new AbortController(); // P7: the tab listeners go with the group
      const { signal } = ac;
      const doc = el.ownerDocument;
      /** @type {Map<string, (() => void) | null>} */
      const stops = new Map();
      const report = (/** @type {string} */ sub) => ctx.onSubpane?.(sub);
      /** Mount one subpane; one that throws shows a line in its own place and the others still open. A subpane's
       * ctx.head is its own section header's count and actions in a stack, and the pane's header in tabs (one tab is
       * mounted at a time); either is emptied when the subpane stops, or when its mount throws. */
      const mountSub = (/** @type {any} */ sub, /** @type {HTMLElement} */ body, /** @type {any} */ head) => {
        try {
          stops.set(sub.id, sub.mount(body, { ...ctx, head }) ?? null);
        } catch (err) {
          console.error(`panel ${sub.id}: mount failed`, err);
          body.textContent = `${sub.label} failed to open. The error is in the console.`;
          head?.setCount(''); if (head) head.actions.textContent = '';
        }
      };
      /** Stop one subpane; a stop that throws is reported, and the rest still stop. */
      const stopSub = (/** @type {string} */ sid) => {
        try { stops.get(sid)?.(); } catch (err) { console.error(`panel ${sid}: stop failed`, err); }
        stops.delete(sid);
      };
      const stopAll = () => { ac.abort(); for (const sid of [...stops.keys()]) stopSub(sid); showLive = null; };

      if (layout === 'stack') {
        /** @type {Record<string, { sec: HTMLElement, folded: () => boolean, setFolded: (folded: boolean) => void }>} */
        const sections = {};
        for (const sub of subpanes) {
          const sec = doc.createElement('section');
          sec.className = 'subpane'; sec.dataset.subpane = sub.id; sec.setAttribute('aria-label', sub.label);
          // The header is a disclosure button (WAI-ARIA APG disclosure pattern): Enter or Space folds the subpane away.
          const h = doc.createElement('h3');
          const fold = doc.createElement('button');
          fold.type = 'button'; fold.className = 'subpane-fold'; fold.id = `${id}-fold-${sub.id}`;
          const caret = doc.createElement('span'); caret.setAttribute('aria-hidden', 'true'); caret.className = 'icon icon-caret-down';
          const ic = doc.createElement('span'); ic.setAttribute('aria-hidden', 'true'); ic.className = `icon icon-${sub.icon}`;
          const name = doc.createElement('span'); name.className = 'section-title'; name.textContent = headings[sub.id] ?? sub.label;
          fold.append(caret, ic, name);
          // The section header (docs/design/ui-components.md, "Pane anatomy"): the heading holds only the fold; the
          // subpane's count and actions sit beside it, so the heading reads as its name and holds no other control.
          const count = doc.createElement('span'); count.className = 'section-count';
          const actions = doc.createElement('span'); actions.className = 'section-actions';
          const head = { setCount: (/** @type {string} */ text) => { count.textContent = text; }, actions };
          h.append(fold);
          const bar = doc.createElement('div'); bar.className = 'subpane-head section-head';
          bar.append(h, count, actions);
          const body = doc.createElement('div'); body.className = 'panel-body'; body.id = `${id}-body-${sub.id}`;
          fold.setAttribute('aria-controls', body.id);
          sec.append(bar, body);
          el.append(sec);
          // A folded subpane is stopped and emptied, as a closed pane is.
          const setFolded = (/** @type {boolean} */ folded) => {
            fold.setAttribute('aria-expanded', String(!folded));
            body.hidden = folded;
            if (folded) { stopSub(sub.id); body.textContent = ''; count.textContent = ''; actions.textContent = ''; } else if (!stops.has(sub.id)) mountSub(sub, body, head);
          };
          // The section's own state is the truth; storage only seeds the next opening (it may refuse writes, or
          // another window may change it).
          const isFolded = () => fold.getAttribute('aria-expanded') === 'false';
          fold.addEventListener('click', () => {
            const folded = !isFolded();
            writeFolded(ctx.storage, sub.id, folded);
            setFolded(folded);
          }, { signal });
          sections[sub.id] = { sec, folded: isFolded, setFolded };
          setFolded(readFolded(ctx.storage, sub.id));
        }
        // Brought into view by its id: a folded subpane opens again. A stack always reports its own id, since every
        // open section shows at once and the person can fold any of them; its reads cover all of them.
        showLive = (sub) => {
          const s = sections[sub];
          if (!s) return;
          if (s.folded()) { writeFolded(ctx.storage, sub, false); s.setFolded(false); }
          s.sec.scrollIntoView?.({ block: 'nearest' });
          report(id);
        };
        if (ctx.subpane && sections[ctx.subpane]) showLive(ctx.subpane);
        else report(id);
        return stopAll;
      }

      // Tabs: only the open tab is mounted (a closed tab costs nothing, as a closed pane).
      const list = doc.createElement('div');
      list.className = 'subpane-tabs'; list.setAttribute('role', 'tablist'); list.setAttribute('aria-label', label);
      const panel = doc.createElement('section');
      panel.className = 'subpane'; panel.id = `${id}-tabpanel`; panel.setAttribute('role', 'tabpanel');
      const body = doc.createElement('div'); body.className = 'panel-body';
      panel.append(body);
      const tabs = subpanes.map((sub) => {
        const t = doc.createElement('button');
        t.type = 'button'; t.id = `${id}-tab-${sub.id}`; t.dataset.subtab = sub.id; t.title = sub.title;
        t.setAttribute('role', 'tab'); t.setAttribute('aria-controls', panel.id);
        t.textContent = sub.label;
        return t;
      });
      list.append(...tabs);
      el.append(list, panel);
      /** @type {string | null} */
      let open = null;
      const select = (/** @type {string} */ sid, { focus = false } = {}) => {
        const sub = subpanes.find((s) => s.id === sid);
        if (!sub) return;
        if (sid !== open) {
          if (open) stopSub(open);
          body.textContent = '';
          ctx.head?.setCount('');
          if (ctx.head) ctx.head.actions.textContent = '';
          open = sid;
          for (const t of tabs) {
            const on = t.dataset.subtab === sid;
            t.setAttribute('aria-selected', String(on));
            t.tabIndex = on ? 0 : -1;
          }
          panel.dataset.subpane = sid;
          panel.setAttribute('aria-labelledby', `${id}-tab-${sid}`);
          writeTab(ctx.storage, id, sid);
          mountSub(sub, body, ctx.head);
        }
        if (focus) tabs.find((t) => t.dataset.subtab === sid)?.focus();
        report(sid);
      };
      for (const t of tabs) {
        t.addEventListener('click', () => select(t.dataset.subtab ?? ''), { signal });
        // Arrow keys move between tabs on a tab reached by the keyboard (WAI-ARIA tabs, automatic
        // activation), as the right pane's tabs do in layout.js.
        t.addEventListener('keydown', (/** @type {KeyboardEvent} */ e) => {
          if (t.dataset.focusBy === 'pointer' || modified(e)) return;
          const next = nextIndex(e.key, tabs.indexOf(t), tabs.length);
          if (next === null) return;
          e.preventDefault();
          select(tabs[next].dataset.subtab ?? '', { focus: true });
        }, { signal });
      }
      showLive = (sub) => select(sub);
      select(ctx.subpane && subpanes.some((s) => s.id === ctx.subpane) ? ctx.subpane : readTab(ctx.storage, { id, subpanes }));
      return stopAll;
    },
  };
}
