// Saved proof samples and the receipts of built fonts (issue #86).
//
//   const book = createSampleBook({ samples, builds });
//   book.save({ name: 'EVE', text: 'EVE', occurrence: 'last E' })    named sample; view state, never an undo step
//   book.recall('EVE', { font })   -> the sample, its active occurrence and the view it replaced
//   book.cancel()                  -> the view before the last recall
//   book.addBuilds([...], { rev, at })                                 a receipt per built font binary
//   book.identify({ digest, fileName, rev })                           which build some bytes are, and whether it is current
//
// A sample is what the Proof scene shows and how: literal text, size, direction,
// language, feature switches, what it is drawn from (the source, or a built
// file by digest) and the active occurrence, an index into the text's
// characters. The occurrence is kept as an index, so a change of size or
// wrapping leaves it on the same letter.
//
// A receipt is { fileName, digest, rev, targetId, styleName, format, at }: the
// SHA-256 of the exact bytes handed over, and the font revision they were built
// from. Two builds can share a file name; the digest tells them apart.
//
// Saved in the project folder under proof/ (docs/design/stemma-project-folder.md).

import { textToGlyphs, textCharacters as characterList } from '../core/text.js';

export const SAMPLES_FILE = 'proof/samples.json';
export const BUILDS_FILE = 'proof/builds.json';
const MAX_BUILDS = 200;

/**
 * An occurrence as an index: a number is taken as it is; "last E", "first E",
 * "2 E" (the second E) or "E" (the first) find it by character or glyph name.
 */
export function occurrenceIndex(text, ref, font = null) {
  const chars = characterList(text);
  if (ref == null || ref === '') return null;
  if (typeof ref === 'number' || /^\d+$/.test(String(ref))) {
    const i = Number(ref);
    if (i < 0 || i >= chars.length) throw new Error(`sample: occurrence ${i} is outside the text, which has ${chars.length} character${chars.length === 1 ? '' : 's'} (0 to ${chars.length - 1})`);
    return i;
  }
  const m = String(ref).trim().match(/^(?:(first|last|\d+)\s+)?(\S+)$/);
  if (!m) throw new Error(`sample: read the occurrence "${ref}" as an index, or as "last E", "2 E" or "E"`);
  const [, which = 'first', what] = m;
  const glyphOf = (c) => (font ? textToGlyphs(font, c)[0]?.glyph : null);
  const hits = chars.map((c, i) => (c === what || c === `/${what}` || (font && glyphOf(c) === what) ? i : -1)).filter((i) => i >= 0);
  if (!hits.length) throw new Error(`sample: "${what}" is not in the text "${text}"`);
  if (which === 'last') return hits[hits.length - 1];
  if (which === 'first') return hits[0];
  const n = Number(which);
  if (n < 1 || n > hits.length) throw new Error(`sample: the text has ${hits.length} ${what}; there is no number ${n}`);
  return hits[n - 1];
}

const DIRECTIONS = ['ltr', 'rtl'];

/** A sample as stored, checked. */
export function normalizeSample(input, { font = null } = {}) {
  const name = String(input.name ?? '').trim();
  if (!name) throw new Error('sample: give it a name');
  const text = String(input.text ?? '');
  if (!text) throw new Error(`sample ${name}: give it some text`);
  const size = input.size == null ? 72 : Number(input.size);
  if (!(size > 0 && size <= 2000)) throw new Error(`sample ${name}: the size is a number of points from 1 to 2000, not ${input.size}`);
  const direction = input.direction ?? 'ltr';
  if (!DIRECTIONS.includes(direction)) throw new Error(`sample ${name}: the direction is ltr or rtl, not ${direction}`);
  const features = {};
  for (const [tag, on] of Object.entries(input.features ?? {})) {
    if (!/^[\x20-\x7e]{4}$/.test(tag)) throw new Error(`sample ${name}: "${tag}" is not a four-letter feature tag`);
    features[tag] = !!on;
  }
  const from = input.from ?? { kind: 'source' };
  if (from.kind !== 'source' && from.kind !== 'build') throw new Error(`sample ${name}: it is drawn from the source or a build, not ${from.kind}`);
  if (from.kind === 'build' && !/^sha256:[0-9a-f]{64}$/.test(from.digest ?? '')) throw new Error(`sample ${name}: a build is named by its digest (sha256:...)`);
  return {
    name, group: input.group ? String(input.group) : null, text, size, direction,
    language: input.language ? String(input.language) : null, features,
    from: from.kind === 'build' ? { kind: 'build', digest: from.digest } : { kind: 'source', ...(from.targetId ? { targetId: String(from.targetId) } : {}) },
    occurrence: occurrenceIndex(text, input.occurrence, font),
  };
}

export function createSampleBook({ samples = [], builds = [] } = {}) {
  const book = new Map(samples.map((s) => [s.name.toLowerCase(), s]));
  let receipts = [...builds];
  let view = null; // { sample, occurrence } now showing
  let previous = null; // the view a recall replaced, for cancel

  const find = (name) => {
    const s = book.get(String(name ?? '').toLowerCase());
    if (!s) throw new Error(`sample: no sample "${name}". Samples: ${[...book.values()].map((x) => x.name).join(', ') || 'none yet'}`);
    return s;
  };

  return {
    save(input, opts) {
      const s = normalizeSample(input, opts);
      const replaced = book.has(s.name.toLowerCase());
      book.set(s.name.toLowerCase(), s);
      // Saving over the sample showing keeps the view on it, at the same letter while the new text has one.
      if (view && view.sample.toLowerCase() === s.name.toLowerCase()) {
        const n = characterList(s.text).length;
        view = { sample: s.name, occurrence: view.occurrence != null && view.occurrence < n ? view.occurrence : s.occurrence };
      }
      return { sample: s, replaced };
    },
    list: () => [...book.values()],
    groups() {
      const out = {};
      for (const s of book.values()) (out[s.group ?? ''] ??= []).push(s.name);
      return out;
    },
    get: find,
    /** The sample a save under this name would replace, or undefined. @param {unknown} name */
    under: (name) => book.get(String(name ?? '').trim().toLowerCase()),
    delete(name) { const s = find(name); book.delete(s.name.toLowerCase()); if (view?.sample === s.name) view = null; return s; },
    /** Show a sample; the view it replaces is kept for cancel. */
    recall(name, { occurrence = null, font = null } = {}) {
      const s = find(name);
      const at = occurrence == null ? s.occurrence : occurrenceIndex(s.text, occurrence, font);
      previous = view;
      view = { sample: s.name, occurrence: at };
      return { sample: s, occurrence: view.occurrence, replaced: previous };
    },
    /** Step to another occurrence in the sample showing. */
    step(delta) {
      if (!view) throw new Error('sample: no sample is showing; recall one first');
      const s = find(view.sample);
      const n = characterList(s.text).length;
      // With no active letter yet, the first step forward lands on the first letter, back on the last.
      const from = view.occurrence ?? (delta > 0 ? -1 : 0);
      view = { ...view, occurrence: ((from + delta) % n + n) % n };
      return view;
    },
    /** Put back the view from before the last recall. */
    cancel() { view = previous; previous = null; return view; },
    get view() { return view; },

    addBuilds(list, { rev, at }) {
      const added = list.map((b) => ({ fileName: b.fileName, digest: b.digest, rev, targetId: b.targetId ?? null, styleName: b.styleName ?? null, format: b.format, at }));
      receipts = [...receipts, ...added].slice(-MAX_BUILDS);
      return added;
    },
    get builds() { return receipts; },
    /**
     * Which build some bytes are, by digest. A file name alone never decides:
     * when the name was used again by a later build, the older bytes are reported
     * as superseded, with both digests.
     */
    identify({ digest, fileName = null, rev = null }) {
      const hit = [...receipts].reverse().find((r) => r.digest === digest) ?? null;
      const name = fileName ?? hit?.fileName ?? null;
      const latest = name ? [...receipts].reverse().find((r) => r.fileName === name) ?? null : null;
      if (!hit) {
        return { known: false, digest, ...(latest ? { latestDigest: latest.digest, note: `These bytes are not a build Stemma made. The last ${name} Stemma built is ${latest.digest}.` } : { note: 'These bytes are not a build Stemma made in this project.' }) };
      }
      const superseded = latest && latest.digest !== hit.digest;
      const stale = rev != null && hit.rev !== rev;
      return {
        known: true, build: hit, superseded: !!superseded, stale,
        ...(superseded ? { latestDigest: latest.digest } : {}),
        note: [
          superseded ? `A later build of ${name} has other bytes (${latest.digest}); these are the earlier ${hit.digest}.` : null,
          stale ? `The font has changed since this build (revision ${hit.rev}, now ${rev}).` : null,
        ].filter(Boolean).join(' ') || 'The latest build of this file, from the current revision.',
      };
    },
    toJSON() { return { samples: [...book.values()], builds: receipts }; },
  };
}
