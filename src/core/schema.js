// A small JSON Schema subset validator, enough for operation arguments.
// Supports: type, enum, const, required, properties, additionalProperties:false,
// items, minimum, maximum, minItems, anyOf, description, examples.
// Errors teach: they name the argument, the valid values and show an example.
// validate also refuses NaN and Infinity anywhere in the value, described by the schema or not:
// JSON.parse('1e999') is Infinity, and one in the font leaves a glyph that cannot be measured or drawn.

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
  /** @type {Problem[]} */
  const errors = [];
  walk(schema, value, path, errors);
  // Almost every value is sound, so a path's text is built only once a bad number is known to be there.
  if (!allFinite(value)) nameNotFinite(value, path, new Set(errors.map((e) => e.path)), errors);
  return errors.map((e) => e.message);
}

/** What is wrong, and the path of the value it is wrong with. @typedef {{ path: string, message: string }} Problem */

/** @param {any} v @returns {boolean} */
function allFinite(v) {
  if (typeof v === 'number') return Number.isFinite(v);
  if (v === null || typeof v !== 'object') return true;
  if (Array.isArray(v)) return v.every(allFinite);
  for (const key of Object.keys(v)) if (!allFinite(v[key])) return false;
  return true;
}

/**
 * An error for each number that is not finite, except in a value that already has one.
 * @param {any} v @param {string} path @param {Set<string>} reported @param {Problem[]} errors
 */
function nameNotFinite(v, path, reported, errors) {
  if (reported.has(path)) return;
  if (typeof v === 'number') { if (!Number.isFinite(v)) errors.push({ path, message: `${path} must be a finite number, got ${v}` }); }
  else if (Array.isArray(v)) v.forEach((item, i) => nameNotFinite(item, `${path}[${i}]`, reported, errors));
  else if (v && typeof v === 'object') for (const [key, item] of Object.entries(v)) nameNotFinite(item, `${path}.${key}`, reported, errors);
}

/** @param {Schema | null | undefined} s @param {any} v @param {string} path @param {Problem[]} errors */
function walk(s, v, path, errors) {
  if (!s) return;
  /** @param {string} message @param {string} [at] */
  const fail = (message, at = path) => { errors.push({ path: at, message }); };
  if (s.anyOf) {
    const results = s.anyOf.map((alt) => {
      /** @type {Problem[]} */
      const found = [];
      walk(alt, v, path, found);
      return found;
    });
    if (results.some((r) => r.length === 0)) return;
    // Report the alternative the caller evidently meant (its required keys are present), else list the shapes.
    const meant = s.anyOf.findIndex((alt) => typeOf(v) === 'object' && (alt.required ?? []).every((k) => v[k] !== undefined));
    if (meant >= 0) errors.push(...results[meant]);
    else fail(`${path} must match one of: ${s.anyOf.map(describeShape).join(' | ')}`);
    return;
  }
  if (s.type && !typeMatches(s.type, v)) {
    fail(`${path} must be ${Array.isArray(s.type) ? s.type.join(' or ') : s.type}, got ${typeOf(v)}`);
    return;
  }
  if (s.const !== undefined && v !== s.const) fail(`${path} must be ${JSON.stringify(s.const)}`);
  if (s.enum && !s.enum.includes(v)) fail(`${path} must be one of ${s.enum.map((x) => JSON.stringify(x)).join(', ')}; got ${JSON.stringify(v)}`);
  if (typeof v === 'number') {
    if (s.minimum !== undefined && v < s.minimum) fail(`${path}=${v} is below the minimum ${s.minimum}`);
    if (s.maximum !== undefined && v > s.maximum) fail(`${path}=${v} is above the maximum ${s.maximum}`);
  }
  if (Array.isArray(v)) {
    if (s.minItems !== undefined && v.length < s.minItems) fail(`${path} needs at least ${s.minItems} item(s)`);
    if (s.items) v.forEach((item, i) => walk(s.items, item, `${path}[${i}]`, errors));
  }
  if (typeOf(v) === 'object') {
    for (const key of s.required ?? []) if (v[key] === undefined) fail(`${path}.${key} is required`, `${path}.${key}`);
    for (const [key, sub] of Object.entries(s.properties ?? {})) if (v[key] !== undefined) walk(sub, v[key], `${path}.${key}`, errors);
    if (s.additionalProperties === false) {
      for (const key of Object.keys(v)) if (!(key in (s.properties ?? {}))) fail(`${path}.${key} is not a known argument (known: ${Object.keys(s.properties ?? {}).join(', ')})`, `${path}.${key}`);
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
