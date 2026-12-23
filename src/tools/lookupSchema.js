// Shared spelling of a structured lookup. Action-specific validation runs in
// the session before a collection is opened. Never put a lookup in a replay.
export const LOOKUP_SUMMARY = '# lookupReference';
/** Whether a text names the lookup, spelt as the command line reads a command: toLowerCase() makes a k of the Kelvin sign, which /k/i does not match. @param {string} text */
export const namesLookup = (text) => text.toLowerCase().includes('lookupreference');

const text = { type: 'string' };
const strings = { type: 'array', items: text, minItems: 1 };
const object = { type: 'object' };
const flag = { type: 'boolean' };

export const lookupSchema = {
  type: 'object', required: ['action'], additionalProperties: false,
  properties: Object.assign(Object.create(null), {
    action: { enum: ['search', 'compare', 'inspect', 'interpret'] }, phrase: text, snapshot: object,
    characters: strings, subjects: { type: 'array', items: object, minItems: 1 },
    all: strings, exclude: strings, facets: strings, samePart: flag, partId: text,
    collection: text, sourceId: text, release: text, instance: object, range: object,
    limit: { type: 'integer', minimum: 1, maximum: 10 }, cursor: text,
    pin: object, occurrenceId: text, preview: flag,
  }),
};
