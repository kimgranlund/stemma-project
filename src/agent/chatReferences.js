// Read-only reference requests in Chat. The editor's own examples never become project pins.
import { digestOf } from '../core/digest.js';
import { interpretPhrase } from './interpretLookup.js';
import { lookupTools } from './lookupTools.js';
import { createNumeralRegistry } from './numeralRegistry.js';
import { collectionProvider } from './collectionApprovals.js';

/** Keep ordinary selection, drawing and editing requests on the normal chat path.
 * @param {string} text */
export function referencePhrase(text) {
  text = text.trim().replace(/\s+/g,' ').replace(/,? please[.!?]?$/i,'');
  const explicit = /^\/references\b/i.test(text);
  let phrase = text.replace(/^\/references\b\s*/i, '').trim();
  if (!phrase) return explicit ? 'help' : null;
  const simple = phrase.match(/^(?:(?:show|find)(?: me)? )?(?:examples?|references?) (?:of|for) (?:a )?([0-9])s?[.?]?$/i);
  if (simple) return simple[1];
  if (explicit && /^[0-9]$/.test(phrase)) return phrase;
  if (!explicit && !/^(?:find|show|compare|look up)\b/i.test(phrase)) return null;
  phrase = phrase.replace(/^(?:find|show|look up)(?: me)? (?:(?:three|3) (?:different )?)?(?:examples? of |references? (?:for|of) |ways to draw )?(?=(?:an? )?\d(?:s)? with )/i, 'Find ')
    .replace(/^find (\d)s with /i, 'Find a $1 with ')
    .replace(/\bball terminal that curls inward\b/i, 'ball terminal curling inward')
    .replace(/\b(?:an )?inward[- ]curling ball terminal\b/i, 'ball terminal curling inward');
  if (!explicit && !/^(?:find (?:an? )?\d with |compare \d with \d .*in the same instance[.?]?$)/i.test(phrase)) return null;
  if (explicit && /^(?:an? )?\d with /i.test(phrase)) phrase = 'Find ' + phrase;
  try {
    const { request } = interpretPhrase(phrase);
    if (['find','compare'].includes(request.intent) || explicit) return phrase;
    if (request.intent === 'clarify' && request.reason !== 'unknown') return phrase;
  } catch { /* An ordinary long message still belongs to the agent. */ }
  return explicit ? 'help' : null;
}

/** @param {any} session */
async function builtIn(session) {
  const { default: data } = await import('./numeralSamples.json', { with: { type: 'json' } });
  const { default: artwork } = await import('../vendor/numerals/specimens.json', { with: { type: 'json' } });
  const grant = data.vectorGrant;
  if (!grant.display || !grant.redistribute || grant.collection !== data.pin.digest ||
      grant.digest !== await digestOf(new TextEncoder().encode(JSON.stringify(artwork)))) {
    throw new Error('Unapproved numeral specimens');
  }
  const numerals = createNumeralRegistry({}, () => {});
  const files = new Map();
  for (const [name, text] of data.slots) {
    if (!name.endsWith('.rgba')) { files.set(name, new TextEncoder().encode(text)); continue; }
    // Only the alpha channel varies. Restore the exact pinned RGBA before registry validation.
    const alpha = atob(text);
    const rgba = new Uint8Array(alpha.length * 4);
    for (let i = 0; i < alpha.length; i++) rgba[4*i+3] = alpha.charCodeAt(i);
    files.set(name, rgba);
  }
  numerals.connect({ readCollection: () => files }, collectionProvider(() => data.approval));
  await numerals.restore([data.pin]);
  const tools = lookupTools({ s: session.state, api: { numerals } });
  return { tools, numerals, artwork };
}

/** @param {any} session */
export function createReferenceReader(session) {
  let samples;
  /** @param {string} phrase @param {string|null} [cursor] */
  return async function read(phrase, cursor = null) {
    const local = !session.numerals.pins.length;
    const source = local ? await (samples ??= builtIn(session)) : session;
    const lookup = source.tools.lookupReference;
    const simple = /^[0-9]$/.test(phrase);
    const query = simple ? { action: 'search', characters: [phrase] } : { action: 'interpret', phrase };
    const answer = await lookup({ ...query, ...(cursor ? { cursor } : {}) });
    const groups = simple ? answer.matches : answer.confirmed;
    const hits = groups?.flatMap((/** @type {any} */ group) => group.hits) ?? [];
    const items = [];
    for (const hit of hits) {
      const snapshot = answer.snapshot;
      const pin = snapshot?.collection ?? answer.pin;
      const row = await lookup({ action: 'inspect', pin, ...(snapshot ? { snapshot } : {}), occurrenceId: hit.occurrenceId });
      const credit = local ? source.artwork.credits[row.sourceId] : null;
      const image = source.numerals.preview(pin, row.occurrenceId);
      const graphic = local && image ? source.artwork.graphics[row.occurrenceId] : null;
      if (local && graphic?.sourceId !== row.sourceId) throw new Error('Missing approved specimen');
      const part = row.parts.find((/** @type {any} */ p) => hit.witnesses.some((/** @type {any} */ w) => w.partId === p.id));
      items.push({ digit: hit.digit ?? hit.subject.value, family: row.instance.familyId, id: row.sourceId, release: row.release,
        occurrence: row.occurrenceId, style: credit?.style ?? row.instance.styleId, box: row.locator.box,
        credit, path: graphic?.path, image, part, witnesses: hit.witnesses });
    }
    return { items, local, cursor: answer.cursor, omitted: answer.omitted, question: answer.question, definition: answer.definition,
      unsupported: !groups, unresolved: answer.unresolved, missing: answer.missing };
  };
}
