// The unknown-word queue: words a designer used that Stemma's vocabulary does
// not know. They are queued for review, never guessed, and the answer becomes
// an alt label or a new concept. The queue is data about the work, so it is
// kept in the .stemma folder (vocab/unknown.json) and outlives a session.
//
//   const q = createWordQueue(saved);   // entries from vocab/unknown.json, or none
//   q.note('Make the spur longer');     // the request the next words come from
//   q.add('spur', { source: 'describe' });
//   q.open();                           // entries still waiting for review
//   q.toJSON();                         // what saveProject writes
//
// Only words that occur in the current request are queued: a tool argument the
// model invented (an operation name it guessed, say) is not the designer's word.

import { normalizeLabel } from './index.js';

const QUEUE_VERSION = 1;
const KEEP_REQUESTS = 5;

const MAX_TERM = 60;

/** One entry: { term, count, firstSeen, lastSeen, requests: [text], sources: [name], status: 'open'|'resolved', concept? } */
export function createWordQueue(saved = null, { vocab = null, now = () => new Date().toISOString() } = {}) {
  const entries = new Map();
  let base = null; // the queue as last read from or written to disk
  const reset = (data) => {
    entries.clear();
    for (const e of normalizeSaved(data)) entries.set(e.term, e);
    base = data ? JSON.parse(JSON.stringify(normalizeSaved(data))) : null;
  };
  reset(saved);
  let request = null;

  // Words the vocabulary has learned since they were queued are marked resolved, not dropped.
  if (vocab) {
    for (const e of entries.values()) {
      if (e.status !== 'open') continue;
      const id = vocab.resolve(e.term, { log: false });
      if (id) { e.status = 'resolved'; e.concept = id; }
    }
  }

  const queue = {
    /** Set the designer's request that words added next come from (null for none). */
    note(text) { request = text == null ? null : String(text); },
    get request() { return request; },

    /**
     * Queue a word. With a current request, the word must occur in it (as typed
     * or normalised), or it is ignored. Returns the entry, or null when ignored.
     */
    add(word, { source = null, request: req = request } = {}) {
      const term = normalizeLabel(String(word ?? ''));
      if (!term || term.length > MAX_TERM) return null;
      if (req != null && !normalizeLabel(req).includes(term)) return null;
      const t = now();
      let e = entries.get(term);
      if (!e) entries.set(term, e = { term, count: 0, firstSeen: t, lastSeen: t, requests: [], sources: [], status: 'open' });
      e.count++;
      e.lastSeen = t;
      if (e.status !== 'open') { e.status = 'open'; delete e.concept; }
      if (req != null && !e.requests.includes(req)) e.requests = [...e.requests, req].slice(-KEEP_REQUESTS);
      if (source && !e.sources.includes(source)) e.sources = [...e.sources, source];
      return e;
    },

    has(word) { return entries.has(normalizeLabel(String(word))); },
    get(word) { return entries.get(normalizeLabel(String(word))) ?? null; },
    open() { return [...entries.values()].filter((e) => e.status === 'open'); },
    all() { return [...entries.values()]; },
    get size() { return entries.size; },

    /** The queue as last read or saved, for saveProject's merge. */
    base() { return base ? { version: QUEUE_VERSION, words: base } : null; },
    /** After a save: the merged queue that was written becomes this queue and its base. */
    markSaved(merged) { if (merged) reset(merged); },

    /** After a save that failed but will be on disk: what it sent becomes the base, and the words since stay. @param {any} sent */
    countedTo(sent) { base = normalizeSaved(sent); },

    /** The saved form: entries sorted by term, so the file diffs cleanly. */
    toJSON() {
      return { version: QUEUE_VERSION, words: [...entries.values()].sort((a, b) => a.term.localeCompare(b.term)).map((e) => ({ ...e })) };
    },
  };
  return queue;
}

/** Accept { version, words: [...] } or a bare array; drop malformed entries. */
function normalizeSaved(saved) {
  const words = Array.isArray(saved) ? saved : Array.isArray(saved?.words) ? saved.words : [];
  return words
    .filter((e) => e && typeof e.term === 'string' && e.term)
    .map((e) => ({
      term: normalizeLabel(e.term),
      count: Number.isFinite(e.count) ? e.count : 1,
      firstSeen: e.firstSeen ?? null,
      lastSeen: e.lastSeen ?? e.firstSeen ?? null,
      requests: Array.isArray(e.requests) ? e.requests.slice(-KEEP_REQUESTS) : [],
      sources: Array.isArray(e.sources) ? e.sources : [],
      status: e.status === 'resolved' ? 'resolved' : 'open',
      ...(e.concept ? { concept: e.concept } : {}),
    }));
}

/**
 * Merge the queue on disk with the one in memory, for a save: counts and
 * requests from another tab or session are kept, not overwritten. `base` is
 * the file as it was when this session opened it, so counts it already held
 * are not added twice.
 */
export function mergeQueues(disk, mine, base = null) {
  const d = new Map(normalizeSaved(disk).map((e) => [e.term, e]));
  const b = new Map(normalizeSaved(base).map((e) => [e.term, e]));
  for (const e of normalizeSaved(mine)) {
    const o = d.get(e.term);
    if (!o) { d.set(e.term, e); continue; }
    const added = e.count - (b.get(e.term)?.count ?? 0);
    const later = (e.lastSeen ?? '') > (o.lastSeen ?? '');
    d.set(e.term, {
      ...o,
      count: o.count + Math.max(0, added),
      firstSeen: [o.firstSeen, e.firstSeen].filter(Boolean).sort()[0] ?? null,
      lastSeen: later ? e.lastSeen : o.lastSeen,
      requests: [...new Set([...o.requests, ...e.requests])].slice(-KEEP_REQUESTS),
      sources: [...new Set([...o.sources, ...e.sources])],
      status: later ? e.status : o.status,
      ...(later ? (e.concept ? { concept: e.concept } : {}) : (o.concept ? { concept: o.concept } : {})),
    });
    if (later && !e.concept) delete d.get(e.term).concept;
  }
  return { version: QUEUE_VERSION, words: [...d.values()].sort((a, b2) => a.term.localeCompare(b2.term)) };
}
