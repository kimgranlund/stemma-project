// A small JSON Schema subset validator, enough for operation arguments.
// Supports: type, enum, const, required, properties, additionalProperties:false,
// items, minimum, maximum, minItems, anyOf, description, examples.
// Errors teach: they name the argument, the valid values and show an example.

/**
 * The subset of JSON Schema this validator reads.
 * @typedef {{ type?: string | string[], enum?: unknown[], const?: unknown, required?: string[], properties?: Record<string, Schema>, additionalProperties?: boolean | Schema, items?: Schema, minimum?: number, maximum?: number, minItems?: number, anyOf?: Schema[], description?: string, examples?: unknown[], [key: string]: any }} Schema
 */

/** @param {unknown} v @returns {string} */
function typeOf(v) {
  if (Array.isArray(v)) return 'array';
  if (v === null) return 'null';
  if (Number.isInteger(v)) return 'integer';
  return typeof v;
}

/** @param {string | string[]} type @param {unknown} v @returns {boolean} */
function typeMatches(type, v) {
  const t = typeOf(v);
  if (Array.isArray(type)) return type.some((x) => typeMatches(x, v));
  if (type === 'number') return t === 'number' || t === 'integer';
  return t === type;
}

/**
 * The problems with a value against a schema, as sentences that name the argument; empty when it fits.
 * @param {Schema | null | undefined} schema
 * @param {unknown} value
 * @param {string} [path]
 * @returns {string[]}
 */
export function validate(schema, value, path = 'args') {
  /** @type {string[]} */
  const errors = [];
  walk(schema, value, path, errors);
  return errors;
}

/** @param {Schema | null | undefined} s @param {any} v @param {string} path @param {string[]} errors */
function walk(s, v, path, errors) {
  if (!s) return;
  if (s.anyOf) {
    const results = s.anyOf.map((alt) => validate(alt, v, path));
    if (results.some((r) => r.length === 0)) return;
    // Report the alternative the caller evidently meant (its required keys are present), else list the shapes.
    const meant = s.anyOf.findIndex((alt) => typeOf(v) === 'object' && (alt.required ?? []).every((k) => v[k] !== undefined));
    if (meant >= 0) errors.push(...results[meant]);
    else errors.push(`${path} must match one of: ${s.anyOf.map(describeShape).join(' | ')}`);
    return;
  }
  if (s.type && !typeMatches(s.type, v)) {
    errors.push(`${path} must be ${Array.isArray(s.type) ? s.type.join(' or ') : s.type}, got ${typeOf(v)}`);
    return;
  }
  if (s.const !== undefined && v !== s.const) errors.push(`${path} must be ${JSON.stringify(s.const)}`);
  if (s.enum && !s.enum.includes(v)) errors.push(`${path} must be one of ${s.enum.map((x) => JSON.stringify(x)).join(', ')}; got ${JSON.stringify(v)}`);
  if (typeof v === 'number') {
    if (s.minimum !== undefined && v < s.minimum) errors.push(`${path}=${v} is below the minimum ${s.minimum}`);
    if (s.maximum !== undefined && v > s.maximum) errors.push(`${path}=${v} is above the maximum ${s.maximum}`);
  }
  if (Array.isArray(v)) {
    if (s.minItems !== undefined && v.length < s.minItems) errors.push(`${path} needs at least ${s.minItems} item(s)`);
    if (s.items) v.forEach((item, i) => walk(s.items, item, `${path}[${i}]`, errors));
  }
  if (typeOf(v) === 'object') {
    for (const key of s.required ?? []) if (v[key] === undefined) errors.push(`${path}.${key} is required`);
    for (const [key, sub] of Object.entries(s.properties ?? {})) if (v[key] !== undefined) walk(sub, v[key], `${path}.${key}`, errors);
    if (s.additionalProperties === false) {
      for (const key of Object.keys(v)) if (!(key in (s.properties ?? {}))) errors.push(`${path}.${key} is not a known argument (known: ${Object.keys(s.properties ?? {}).join(', ')})`);
    }
  }
}

/** @param {Schema} s */
function describeShape(s) {
  if (s.type === 'object' && s.properties) return `{ ${Object.keys(s.properties).join(', ')} }`;
  return s.type ?? 'value';
}

// Reusable argument schemas.
/** @satisfies {Record<string, Schema>} */
export const S = {
  id: { type: 'string', description: 'A local point id such as n14 or h15, or a full address such as a/Bold/p2/n14' },
  ids: { type: 'array', items: { type: 'string' }, minItems: 1, description: 'Point ids' },
  segment: { type: 'string', description: 'A segment id such as s14 (the segment ending at node n14)' },
  segments: { type: 'array', items: { type: 'string' }, minItems: 1, description: 'Segment ids' },
  pathId: { type: 'string', description: 'A path id such as p2' },
  number: { type: 'number' },
  bool: { type: 'boolean' },
  at: {
    description: 'A position on a segment',
    anyOf: [
      { type: 'object', properties: { t: { type: 'number', minimum: 0, maximum: 1 } }, required: ['t'] },
      { type: 'object', properties: { arc: { type: 'number', minimum: 0, maximum: 1 } }, required: ['arc'] },
      { type: 'object', properties: { extremum: { enum: ['x', 'y'] } }, required: ['extremum'] },
      { type: 'object', properties: { nearest: { type: 'array', items: { type: 'number' } } }, required: ['nearest'] },
    ],
  },
};
