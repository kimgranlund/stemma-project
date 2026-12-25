// The problems buffer (docs/design/problems-and-diagnostics.md): every error
// the page, the workers, the chat, the gateway and the canvas report, in one
// ring buffer the Problems tab, the report form and Export all all read; and
// fileFailureEntry, the entry a failed File menu action records (#486, #491).
//
// record() is O(1): repeats of the same source, level and message within the
// merge window add to one entry's count. Redaction runs on the message every
// time (its key decides the merge) and on stacks only when a new entry starts.
// Pure: no DOM, an injectable clock, so it runs in Node tests.

import { redactOutline, redactResult, redactText } from './redact.js';

export const DEFAULTS = { max: 200, mergeMs: 60_000, turns: 20 };
export const SOURCES = ['page', 'worker', 'tool', 'gateway', 'render'];

export function createDiagnostics({ max = DEFAULTS.max, mergeMs = DEFAULTS.mergeMs, maxTurns = DEFAULTS.turns, now = () => Date.now() } = {}) {
  let entries = [];
  const byKey = new Map(); // merge key -> newest entry with that key
  let nextId = 1, unseen = 0, clearedAt = -Infinity, notifyQueued = false;
  const listeners = new Set();
  const turns = []; // the chat, as the person saw it: { at, user, images?, calls: [{ cli, ok, error }], reply, error }

  function notify(change) {
    if (notifyQueued) return;
    notifyQueued = true;
    queueMicrotask(() => { notifyQueued = false; for (const fn of listeners) fn(change); });
  }

  /**
   * Record one problem. Returns the entry it went into.
   * @param {{ source?: string, level?: string, message?: unknown, stack?: string, detail?: string, turn?: number, call?: string, cli?: string }} [problem]
   */
  function record({ source = 'page', level = 'error', message, stack, detail, turn, call, cli } = {}) {
    const t = now();
    const msg = redactResult(String(message ?? 'Unknown error')).slice(0, 2000);
    const key = `${source}\u0000${level}\u0000${msg}`;
    const last = byKey.get(key);
    if (last && t - last.last <= mergeMs && entries.includes(last)) {
      last.count++;
      last.last = t;
      if (level === 'error') unseen++;
      notify('record');
      return last;
    }
    const entry = {
      id: `d${nextId++}`, source: SOURCES.includes(source) ? source : 'page', level: level === 'warn' ? 'warn' : 'error',
      message: msg, first: t, last: t, count: 1,
      ...(stack ? { stack: redactOutline(String(stack)).split('\n').map((l) => l.trim()).filter(Boolean).slice(0, 12) } : {}),
      ...(detail ? { detail: redactResult(String(detail)).slice(0, 2000) } : {}),
      ...(turn != null ? { turn } : {}), ...(call != null ? { call } : {}), ...(cli ? { cli: redactText(cli) } : {}),
    };
    entries.push(entry);
    byKey.set(key, entry);
    if (entries.length > max) {
      const dropped = entries.shift();
      if (byKey.get(`${dropped.source}\u0000${dropped.level}\u0000${dropped.message}`) === dropped) byKey.delete(`${dropped.source}\u0000${dropped.level}\u0000${dropped.message}`);
    }
    if (entry.level === 'error') unseen++;
    notify('record');
    return entry;
  }

  // ------------------------------------------------------------ the chat as seen
  const chat = {
    /** images: what src/agent/images.js imageInfo says of each image sent with the message ({ ref, type, width, height, bytes }). */
    user(text, images = []) {
      turns.push({ at: now(), user: redactText(String(text)), calls: [], ...(images.length ? { images: images.map(({ ref, type, width, height, bytes }) => ({ ref, type, width, height, bytes })) } : {}) });
      if (turns.length > maxTurns) turns.shift();
    },
    tool({ cli, name, isError, result }) {
      const turn = turns[turns.length - 1] ?? (chat.user(''), turns[turns.length - 1]);
      const line = redactText(cli ?? name ?? '?');
      turn.calls.push(isError ? { cli: line, ok: false, error: redactResult(String(result ?? '')).slice(0, 2000) } : { cli: line, ok: true });
      return { turn: turns.length, call: turn.calls.length };
    },
    reply(text) { const turn = turns[turns.length - 1]; if (turn) turn.reply = redactText(String(text)).slice(0, 4000); },
    error(message) { const turn = turns[turns.length - 1]; if (turn) turn.error = redactText(String(message)); },
    get turns() { return turns; },
  };

  return {
    record,
    chat,
    /** Every entry still in the buffer, oldest first. */
    all: () => entries.slice(),
    /** The entries the list shows: those not hidden by Clear list (one that repeats after a clear shows again). */
    view: () => entries.filter((e) => e.last > clearedAt),
    hidden: () => entries.filter((e) => e.last <= clearedAt).length,
    clearView() { clearedAt = now(); unseen = 0; notify('clear'); },
    /** Errors (counting repeats) since the list was last looked at. Warnings never count. */
    unseen: () => unseen,
    markSeen() { if (unseen) { unseen = 0; notify('seen'); } },
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    get size() { return entries.length; },
  };
}

/**
 * The Problems entry for a File menu action that failed (issues #486, #491): an open names the file it could not
 * read, a save the font that was not saved, Save as the copy, a link the folder, an export what was asked for
 * (or, where error.exported names the file handed over, that the save after it failed). A save or link whose browser copy
 * was written but whose folder was not (error.stage 'sync') says both. The side that refused is the store
 * worker when the error came from it, else the page.
 * @param {{ action: 'open' | 'save' | 'save as' | 'link' | 'export', file: string, error: any }} failure
 * @returns {{ source: 'page' | 'worker', level: 'error', message: string, detail: string, stack?: string }}
 */
export function fileFailureEntry({ action, file, error }) {
  const side = error?.side === 'worker' ? 'worker' : 'page';
  const reason = String(error?.message ?? error);
  const message = action === 'open'
    // A font's own refusal already starts "<file> could not be opened:" (fontFile.js).
    ? (reason.startsWith(`${file} could not be opened`) ? reason : `${file} could not be opened: ${reason}`)
    : action === 'export' ? (error?.exported ? `${error.exported} was exported, but the save after it failed: ${reason}` : `${file} was not exported: ${reason}`)
    : action === 'save as' ? `A copy named ${file} was not saved: ${reason}`
    : action === 'link' ? `${file} was not linked for saving${error?.stage === 'sync' ? ' (the font was saved in this browser)' : ''}: ${reason}`
    : error?.stage === 'sync' ? `${file} was saved in this browser but not synced to ${error.folder ?? 'the linked folder'}: ${reason}`
    : `${file} was not saved: ${reason}`;
  return {
    source: side, level: 'error', message,
    detail: `${action}; refused by ${side === 'worker' ? 'the store worker' : 'the page'}${error?.name && error.name !== 'Error' ? `; ${error.name}` : ''}`,
    ...(error?.stack ? { stack: error.stack } : {}),
  };
}
