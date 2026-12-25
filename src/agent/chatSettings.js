// The chat's model and effort pickers. The gateway lists what the page may pick
// (GET /api/status: choices) and checks every pick again; this file only keeps the
// designer's last pick in this browser and builds the two menus.
//
//   const settings = createChatSettings({ storage: localStorage });
//   settings.useStatus(status);          // the gateway's defaults and allow-list
//   settings.pick();                     // { model, effort } for the next request
//   settings.set({ effort: 'high' });    // saved for next time

import { pageStorage } from '../core/pageStorage.js';

export const STORAGE_KEY = 'stemma.chat.pick';


function read(storage) {
  try {
    const v = JSON.parse(storage?.getItem(STORAGE_KEY) ?? 'null');
    return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  } catch { return {}; }
}

/** Which family a model id is of: opus, sonnet or haiku. @param {any} id */
const familyOf = (id) => /^claude-([a-z]+)-\d/.exec(typeof id === 'string' ? id : '')?.[1];

/**
 * A saved pick that is still on the gateway's lists. A model that is gone gives way to the first one listed of its family, as
 * Sonnet 5.5 to Sonnet 5.6, and with none to the gateway's default.
 */
export function reconcile(saved, status) {
  const models = status?.choices?.models ?? [];
  const efforts = status?.choices?.efforts ?? [];
  const family = familyOf(saved?.model);
  const model = (models.find((m) => m.id === saved?.model) ?? models.find((m) => family && familyOf(m.id) === family))?.id ?? status?.model;
  const effort = efforts.includes(saved?.effort) ? saved.effort : status?.effort ?? undefined;
  return { model, effort };
}

/** The model's label from the gateway's list, or its id. */
export function modelLabel(status, id) {
  return status?.choices?.models?.find((m) => m.id === id)?.label ?? id;
}

export const effortLabel = (e) => (e ? e[0].toUpperCase() + e.slice(1) : '');

/** @typedef {{ model?: string, effort?: string }} ChatPick */

/**
 * @param {{ storage?: Storage | null, onChange?: (pick: ChatPick) => void }} [options]
 */
export function createChatSettings({ storage = pageStorage(), onChange = () => {} } = {}) {
  let status = null;
  /** @type {ChatPick} */
  let current = {};
  return {
    /** Take the gateway's status; returns the pick now in force. */
    useStatus(s) {
      status = s;
      current = s?.choices ? reconcile(read(storage), s) : {};
      return { ...current };
    },
    get status() { return status; },
    /** What the next request sends: only values on the gateway's lists, and only to a live gateway. */
    pick() { return status?.choices && status.mode === 'live' ? { ...current } : {}; },
    set(patch) {
      const next = reconcile({ ...current, ...patch }, status);
      current = next;
      try { storage?.setItem(STORAGE_KEY, JSON.stringify(next)); } catch { /* full or blocked: the pick still holds for this page */ }
      onChange({ ...current });
      return { ...current };
    },
  };
}

/**
 * Fill the composer's two menus from the gateway's lists. Each is a native
 * <select>, styled as text, so the keyboard and screen readers work as usual.
 * @param {{ root: ParentNode, settings: any, status: any, signal?: AbortSignal }} opts  signal: the chat mount's
 */
export function mountPickers({ root, settings, status, signal }) {
  const box = /** @type {HTMLElement | null} */ (root.querySelector('[data-chat-pickers]'));
  const modelSel = /** @type {HTMLSelectElement | null} */ (root.querySelector('[data-chat-model]'));
  const effortSel = /** @type {HTMLSelectElement | null} */ (root.querySelector('[data-chat-effort]'));
  if (!box || !modelSel || !effortSel) return;
  const ch = status?.choices;
  // Only a live gateway uses the pick: a replay serves its recording whatever is picked.
  if (!ch || status.mode !== 'live') { box.hidden = true; return; }
  const now = settings.pick();
  modelSel.replaceChildren(...ch.models.map((m) => new Option(m.label, m.id, false, m.id === now.model)));
  effortSel.replaceChildren(...ch.efforts.map((e) => new Option(effortLabel(e), e, false, e === now.effort)));
  modelSel.title = 'Model for the next message';
  effortSel.title = 'Effort: how much the model thinks before it answers. Medium is the default.';
  modelSel.addEventListener('change', () => settings.set({ model: modelSel.value }), { signal });
  effortSel.addEventListener('change', () => settings.set({ effort: effortSel.value }), { signal });
  box.hidden = false;
}
