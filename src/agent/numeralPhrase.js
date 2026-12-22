// Bounded English for numeral-request/1 (#820). Consume complete label slots
// before interpreting modifiers. Only the session host may act on a question.
import { normalizeLabel, vocab } from '../vocab/index.js';
import { checkReferencePhrase, checkReferenceRequest, observable } from '../reference/index.js';

/** @typedef {{word: string, start: number, end: number}} Token */
/** @typedef {{concept: string, state: string, position?: string}} Predicate */
/** @typedef {{intent: 'clarify', reason: string, span: number[], choices: string[]} | {intent: 'unsupported', constraint: string}} Stop */

export const NUMERAL_GRAMMAR = 'numeral-english/1';
const schema = 'numeral-request/1';
const scopes = new Map([
  ['on the same part', 'samePart'], ['somewhere', 'sameOccurrence'], ['on a different part', 'differentParts'],
]);
const article = word => word === 'a' || word === 'an';
const digit = word => /^[0-9]$/.test(word);
const terminal = id => vocab.isA(id, 'specimen:terminal-shape');
const label = tokens => tokens.map(t => t.word).join(' ');

/** @param {string} constraint @returns {Stop} */
const reject = constraint => ({ intent: 'unsupported', constraint });
/** @param {Token[]} tokens @param {string} reason @param {string[]} [choices] @returns {Stop} */
function ask(tokens, reason, choices = []) {
  return { intent: 'clarify', reason, span: [tokens[0].start, tokens.at(-1).end], choices };
}

// Code names alone are not designer labels. An id like "inline" can also
// name a real label, in which case senses() keeps only the higher id rank.
function senses(text) {
  const matches = vocab.senses(text);
  return matches.filter(s => {
    if (s.via !== 'id' || matches.some(m => m.via !== 'id')) return true;
    const c = vocab.get(s.id);
    return [c.prefLabel, ...c.altLabel, ...c.hiddenLabel].some(l => normalizeLabel(l) === normalizeLabel(s.id));
  }).map(s => vocab.uid(s.id));
}

/** @param {Token[]} tokens @param {(id:string)=>boolean} accept @returns {string | Stop} */
function resolve(tokens, accept) {
  if (!tokens.length) return reject('grammar');
  const text = label(tokens);
  if (text === 'curl') return ask(tokens, 'attachment');
  if (text === 'ball') return ask(tokens, 'terminal');
  const ids = senses(text);
  const choices = ids.filter(accept).sort();
  if (choices.length) return choices.length === 1 ? choices[0] : ask(tokens, 'sense', choices);
  if (ids.length) return reject('intent');
  // Never turn a dangling instruction, extra qualifier or code into a queued word.
  if (/\b(then|apply|define|find|compare|delete|ignore|draw)\b/.test(text)) return reject('trailing-instruction');
  if (/\bwithin\b/.test(text)) return reject('tolerance');
  if (/\bat the\b/.test(text)) return reject('part-role');
  const reserved = /^(a|an|the|upper|lower|and|or|without|somewhere|to|inward|outward|curl|curling|curled|ball|with|for|on|at|in)$/;
  const unfamiliar = ({ word }) => !reserved.test(word) && !vocab.senses(word).length
    && /^\p{Script=Latin}[\p{Script=Latin}\p{M}]*$/u.test(word);
  if (tokens.length > 1 && unfamiliar(tokens[0]) && senses(label(tokens.slice(1))).some(accept)) {
    return ask([tokens[0]], 'modifier');
  }
  return tokens.every(unfamiliar) ? ask(tokens, 'unknown') : reject('grammar');
}

/** @param {Token[]} tokens @param {boolean} paired @returns {Predicate[] | Stop} */
function feature(tokens, paired) {
  if (article(tokens[0]?.word)) tokens = tokens.slice(1);
  const position = ['upper', 'lower'].includes(tokens[0]?.word) ? tokens[0].word : null;
  if (position) tokens = tokens.slice(1);
  const observed = id => observable(vocab, id);
  const whole = resolve(tokens, observed);
  let concept = whole;
  let curl = '';
  if (typeof whole !== 'string' && whole.intent === 'unsupported') {
    if (tokens[0]?.word === 'curled') {
      curl = 'specimen:terminal-curl';
      tokens = tokens.slice(1);
    } else if (tokens.at(-2)?.word === 'curling' && ['inward', 'outward'].includes(tokens.at(-1).word)) {
      curl = 'specimen:' + tokens.at(-1).word + '-curl';
      tokens = tokens.slice(0, -2);
    }
    if (curl) {
      if (paired) return reject('predicate-limit');
      if (label(tokens) === 'curl') return reject('grammar');
      concept = label(tokens) === 'ball' ? 'specimen:ball-terminal' : resolve(tokens, terminal);
    }
  }
  if (typeof concept !== 'string') return concept;
  const first = { concept, state: 'present', ...(position && { position }) };
  return curl ? [first, { concept: curl, state: 'present' }] : [first];
}

/** @param {Token[]} tokens @param {string} intent @param {string[]} digits @param {string} choice */
function details(tokens, intent, digits, choice) {
  let scope = '';
  for (const [suffix, value] of scopes) {
    const count = suffix.split(' ').length;
    if (label(tokens.slice(-count)) === suffix) {
      scope = value;
      tokens = tokens.slice(0, -count);
      break;
    }
  }
  const joins = tokens.filter(t => t.word === 'and' || t.word === 'without');
  if (joins.length > 1) return reject('predicate-limit');
  const join = joins[0];
  if (!join && scope) return reject('grammar');
  const absent = join?.word === 'without';
  if (absent && scope) return reject('negation-scope');
  const i = tokens.indexOf(join);
  const groups = join ? [tokens.slice(0, i), tokens.slice(i + 1)] : [tokens];
  const parts = groups.map(group => feature(group, !!join));
  for (const part of parts) if (!Array.isArray(part) && part.intent === 'unsupported') return part;

  const predicates = [];
  for (const [index, part] of parts.entries()) {
    if (Array.isArray(part)) predicates.push(...part);
    else {
      const other = parts[1 - index];
      // Only a shared part binds a bare curl to the named terminal.
      const attached = absent ? index === 1 : scope === 'samePart';
      if (part.intent !== 'clarify' || part.reason !== 'attachment' || !attached
          || !Array.isArray(other) || !terminal(other[0].concept)) return part;
      const position = groups[index].find(t => ['upper', 'lower'].includes(t.word))?.word;
      predicates.push({ concept: 'specimen:terminal-curl', state: 'present', ...(position && { position }) });
    }
  }
  if (absent) predicates[1].state = 'absent';
  if (join && !absent && !scope) {
    if (!choice) {
      const options = [...scopes.values()].filter(scope => consistent({ schema, intent, digits, predicates, scope }));
      return options.length ? ask([join], 'scope', options) : reject('contradiction');
    }
    scope = choice;
  }
  scope ||= predicates.length === 2 || predicates[0].position ? 'samePart' : 'sameOccurrence';
  return { intent, digits, predicates, scope };
}

/** @param {Token[]} tokens @param {string} choice */
function parse(tokens, choice) {
  const words = tokens.map(t => t.word);
  // A complete label like “apply treatments” is a bare definition.
  const verb = senses(label(tokens)).length ? '' : words[0];
  if (verb === 'find') {
    const i = article(words[1]) ? 2 : 1;
    if (!digit(words[i])) return reject('digit');
    if (words[i + 1] !== 'with') return reject('grammar');
    return details(tokens.slice(i + 2), verb, [words[i]], choice);
  }
  if (verb === 'compare') {
    const three = words[4] === 'and';
    const digits = three ? [words[1], words[3], words[5]] : [words[1], words[3]];
    if (!digits.every(digit)) return reject('digit');
    if (new Set(digits).size !== digits.length) return reject('repeated-digit');
    const end = three ? 6 : 4;
    if (words[2] !== 'with' || words[end] !== 'for' || label(tokens.slice(-4)) !== 'in the same instance') return reject('grammar');
    return details(tokens.slice(end + 1, -4), verb, digits, choice);
  }
  const edit = verb === 'apply';
  if (edit && words.at(-2) !== 'to') return reject('grammar');
  if (edit && !digit(words.at(-1))) return reject('digit');
  const term = edit ? tokens.slice(1, -2) : verb === 'define' ? tokens.slice(1) : tokens;
  let id = resolve(term, id => !edit || id.startsWith('treatment:'));
  if (typeof id !== 'string' && id.intent === 'clarify' && id.choices.includes(choice)) id = choice;
  if (typeof id !== 'string') return id;
  if (edit) return { intent: 'edit', treatment: id, digit: words.at(-1), executed: false };
  return { intent: 'define', concept: id };
}

/**
 * Map a designer phrase without side effects. A choice must be an offered
 * alternative on this exact phrase. The host also checks freshness.
 * @param {string} text @param {string} [choice]
 */
export function mapNumeralPhrase(text, choice = '') {
  checkReferencePhrase(text);
  const tokens = [...text.trimEnd().replace(/[?!.]$/, '').matchAll(/\S+/gu)].map(m =>
    ({ word: m[0].toLowerCase(), start: m.index, end: m.index + m[0].length }));
  // Vocab normalization discards punctuation. Block paths and stray syntax first.
  const valid = tokens.length && tokens.every(t => t.word === '°' || /^[\p{L}\p{N}][\p{L}\p{M}\p{N}]*(?:[‐-―_-][\p{L}\p{N}][\p{L}\p{M}\p{N}]*)*$/u.test(t.word));
  const first = valid ? parse(tokens, '') : reject('grammar');
  const answered = choice && first.intent === 'clarify' && 'choices' in first && first.choices.includes(choice);
  const result = choice ? (answered ? parse(tokens, choice) : reject('choice')) : first;
  const request = { schema, ...result };
  return consistent(request) ? request : { schema, ...reject('contradiction') };
}

// The same contract rules apply when offering a scope and after choosing one.
function consistent(request) {
  try {
    return checkReferenceRequest(request, vocab);
  } catch (error) {
    if (error.code === 'invalid-field' && error.field.startsWith('request.predicates')) {
      return false;
    }
    throw error;
  }
}
