// A pane group: one rail pane that holds several subpanes, each an ordinary Panel kept in its own
// file (docs/design/screen-layout.md, "Panels"). A stack shows every subpane under its own header,
// for panes used together (Layers: shapes, components and treatments); tabs show one subpane at a
// time, for panes that are visited apart (Masters: masters, zones, italic). The host (layout.js)
// mounts a group as one panel; the group mounts its subpanes, so each subpane's code is unchanged.
//
// A subpane id stays a pane id the agent and the saved layout know: openPane('zones') opens
// Masters on its Zones tab, and the open tab is what the page reports to the agent.

import { nextIndex, modified } from '../controls.js';

const TABS_KEY = 'stemma.panelTabs.v1';

/**
 * The subpane a tab group last showed, or its first. storage: localStorage or a stand-in.
 * @param {Storage | undefined} storage
 * @param {{ id: string, subpanes: ReadonlyArray<{ id: string }> }} group
 */
export function readTab(storage, group) {
  let saved = null;
  try { saved = JSON.parse(storage?.getItem(TABS_KEY) ?? 'null'); } catch { saved = null; }
  const id = saved && typeof saved === 'object' ? saved[group.id] : null;
  return group.subpanes.some((s) => s.id === id) ? id : group.subpanes[0].id;
}

/** Remember the tab a group shows; storage that is full or blocked just keeps nothing. */
export function writeTab(storage, groupId, subpaneId) {
  try {
    let saved = JSON.parse(storage?.getItem(TABS_KEY) ?? 'null');
    if (!saved || typeof saved !== 'object') saved = {};
    storage?.setItem(TABS_KEY, JSON.stringify({ ...saved, [groupId]: subpaneId }));
  } catch { /* nothing kept */ }
}

/**
 * A Panel made of subpanes.
 * @param {{ id: string, label: string, icon: string, title: string, layout: 'stack' | 'tabs',
 *   subpanes: import('./index.js').Panel[], headings?: Record<string, string> }} spec
 *   headings: a stack section's header where the subpane's own label would repeat the group's
 * @returns {import('./index.js').Panel}
 */
export function groupPanel({ id, label, icon, title, layout, subpanes, headings = {} }) {
  /** @type {null | ((subpane: string) => void)} */
  let showLive = null;
  return {
    id, label, icon, title, layout, subpanes,
    show(subpane) { showLive?.(subpane); },
    mount(el, ctx) {
      const ac = new AbortController(); // P7: the tab listeners go with the group
      const { signal } = ac;
      const doc = el.ownerDocument;
      /** @type {Map<string, (() => void) | null>} */
      const stops = new Map();
      const report = (/** @type {string} */ sub) => ctx.onSubpane?.(sub);
      /** Mount one subpane; one that throws shows a line in its own place and the others still open. */
      const mountSub = (/** @type {any} */ sub, /** @type {HTMLElement} */ body) => {
        try {
          stops.set(sub.id, sub.mount(body, ctx) ?? null);
        } catch (err) {
          console.error(`panel ${sub.id}: mount failed`, err);
          body.textContent = `${sub.label} failed to open. The error is in the console.`;
        }
      };
      /** Stop one subpane; a stop that throws is reported, and the rest still stop. */
      const stopSub = (/** @type {string} */ sid) => {
        try { stops.get(sid)?.(); } catch (err) { console.error(`panel ${sid}: stop failed`, err); }
        stops.delete(sid);
      };
      const stopAll = () => { ac.abort(); for (const sid of [...stops.keys()]) stopSub(sid); showLive = null; };

      if (layout === 'stack') {
        /** @type {Record<string, HTMLElement>} */
        const sections = {};
        for (const sub of subpanes) {
          const sec = doc.createElement('section');
          sec.className = 'subpane'; sec.dataset.subpane = sub.id; sec.setAttribute('aria-label', sub.label);
          const h = doc.createElement('h3'); h.className = 'subpane-head';
          const ic = doc.createElement('span'); ic.setAttribute('aria-hidden', 'true'); ic.className = `icon icon-${sub.icon}`;
          h.append(ic, doc.createTextNode(headings[sub.id] ?? sub.label));
          const body = doc.createElement('div'); body.className = 'panel-body';
          sec.append(h, body);
          el.append(sec);
          sections[sub.id] = sec;
          mountSub(sub, body);
        }
        showLive = (sub) => { sections[sub]?.scrollIntoView?.({ block: 'nearest' }); report(sub); };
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
          open = sid;
          for (const t of tabs) {
            const on = t.dataset.subtab === sid;
            t.setAttribute('aria-selected', String(on));
            t.tabIndex = on ? 0 : -1;
          }
          panel.dataset.subpane = sid;
          panel.setAttribute('aria-labelledby', `${id}-tab-${sid}`);
          writeTab(ctx.storage, id, sid);
          mountSub(sub, body);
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
