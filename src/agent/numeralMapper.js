// One pending English clarification per project session (#820). The host
// supplies provenance and revisions. Neither belongs in a model argument.
import { ulid } from '../core/ids.js';
import { mapNumeralPhrase } from './numeralPhrase.js';

/** @typedef {ReturnType<typeof import('../vocab/queue.js').createWordQueue>} Queue */
/** @typedef {{project:string, projectRevision:string, vocabulary:string, grammar:string}} Revisions */

export function numeralQuestion(request) {
  switch (request.reason) {
    case 'scope': return request.choices.includes('samePart')
      ? 'Must both traits occur on the same part, anywhere on the digit, or on different parts?'
      : 'May the traits occur anywhere on the digit, or must they be on different parts?';
    case 'modifier': return 'What does this modifier mean?';
    case 'terminal': return 'Which terminal shape do you mean?';
    case 'attachment': return 'Which terminal turns?';
    case 'sense': return request.choices.includes('specimen:observed-inline')
      ? 'Do you mean a visible inset channel or the drawing operation?' : 'Which meaning do you intend?';
    default: return 'What term should I use for this detail?';
  }
}

const stop = constraint => ({ schema: 'numeral-request/1', intent: 'unsupported', constraint });

/**
 * Create with the active project's local queue. Replace on project switch.
 * @param {{words:Queue, revisions:()=>Revisions}} host
 */
export function createNumeralMapper({ words, revisions }) {
  let pending = null;

  function snapshot() {
    const { project, projectRevision, vocabulary, grammar } = revisions();
    const keys = [project, projectRevision, vocabulary, grammar];
    if (keys.some(k => typeof k !== 'string' || !k.trim())) throw new Error('Supply all four numeral mapper revision identifiers.');
    return JSON.stringify(keys);
  }

  /** @param {string} text @param {string} origin */
  function start(text, origin) {
    if (origin !== 'designer') return { request: stop('origin') };
    pending = null;
    const request = mapNumeralPhrase(text);
    if (request.intent !== 'clarify') return { request };
    const token = ulid();
    pending = { token, text, revision: snapshot(), original: JSON.stringify(request) };
    return { request, token, question: numeralQuestion(request) };
  }

  // Consume once, even if the answer is stale. A returned request is mutable,
  // so recompute the span and choices from the original designer text.
  function resume(text, token) {
    const saved = pending;
    pending = null;
    if (!saved || token !== saved.token || text !== saved.text || snapshot() !== saved.revision) return null;
    const parsed = mapNumeralPhrase(text);
    return 'span' in parsed && saved.original === JSON.stringify(parsed) ? parsed : null;
  }

  /** @param {string} text @param {string} token @param {string} choice */
  function answer(text, token, choice) {
    const request = resume(text, token);
    if (!request) return stop('stale-clarification');
    if (!request.choices.includes(choice)) return stop('choice');
    return mapNumeralPhrase(text, choice);
  }

  /** Explicit designer action only. @param {string} text @param {string} token */
  function recordUnknown(text, token) {
    const request = resume(text, token);
    if (request?.reason !== 'unknown') return false;
    const term = text.slice(request.span[0], request.span[1]);
    if (/\s/.test(term)) return false;
    return !!words.add(term, { source: 'numeral-mapper', request: text });
  }
  return { start, answer, recordUnknown };
}
