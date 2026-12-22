// Closed records for the mapper's wire values. Fail at the offending field without
// echoing its value. Both the language outcomes and the evidence envelope use these.

/** @param {string} field @param {string} next @param {string} [code] @returns {never} */
export function rejectField(field, next, code = 'invalid-field') {
  throw Object.assign(new Error(field + ': ' + next), { code, field, next });
}

/** @param {unknown} value @param {string} path @returns {Record<string, any>} */
export function refObject(value, path) {
  if (!value || typeof value !== 'object' || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) {
    rejectField(path, 'Supply a JSON object.');
  }
  return value;
}

/** @param {unknown} value @param {string} path @param {string} required @param {string} [optional] */
export function refFields(value, path, required, optional = '') {
  const row = refObject(value, path);
  const keys = required.split(' ');
  for (const key of keys) if (!Object.hasOwn(row, key)) rejectField(path + '.' + key, 'Supply this required field.');
  const allowed = [...keys, ...(optional ? optional.split(' ') : [])];
  for (const key of Object.keys(row)) {
    if (!allowed.includes(key)) {
      const field = /^[a-zA-Z0-9_-]{1,64}$/.test(key) ? path + '.' + key : path;
      rejectField(field, 'Remove this unknown field.', 'unknown-field');
    }
    if (row[key] === undefined) rejectField(path + '.' + key, 'Use a JSON value.');
  }
  return row;
}

/** @param {unknown} value @param {string} path @param {number} min @param {number} max @returns {any[]} */
export function refList(value, path, min, max) {
  if (!Array.isArray(value) || value.length < min || value.length > max
    || Object.keys(value).length !== value.length || !Array.from(value).every(v => v !== undefined)) {
    rejectField(path, 'Supply a list of ' + min + ' to ' + max + ' items.');
  }
  return value;
}

/** @param {unknown} value @param {string} path @returns {string} */
export function refText(value, path) {
  if (typeof value !== 'string' || !value.trim() || !value.isWellFormed()) rejectField(path, 'Supply a nonempty string.');
  return value;
}

/** @param {unknown} value @param {string} path */
export function refDigest(value, path) {
  if (!/^sha256:[a-f0-9]{64}$/.test(refText(value, path))) rejectField(path, 'Supply a SHA-256 digest.');
}

/** @param {unknown} value @param {string} path @param {string[]} values */
export function refChoice(value, path, values) {
  if (!values.includes(refText(value, path))) rejectField(path, 'Choose ' + values.join(' or ') + '.');
}
