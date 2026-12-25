// The default of a treatment param in the vocabulary, checked on its own so a test can show it refuse
// (issue #520). validate-vocab.mjs runs it on every param.

/**
 * What is wrong with a param's default, or null. An enum's is one of its values. A length's is a number or
 * a stem- or em-relative length, and may be left out where the treatment derives it (an inline's end wall
 * matches its side walls). Any other unit's is a number and must be there; a boolean's is true or false.
 * @param {{ unit?: string, enum?: any[], default?: any }} param
 * @returns {string | null}
 */
export function defaultProblem(param) {
  const { unit, default: d } = param, given = 'default' in param;
  if (param.enum) return param.enum.includes(d) ? null : `.default ${d} is not one of ${param.enum.join(', ')}`;
  if (unit === 'fontUnit') return !given || typeof d === 'number' || /^\d*\.?\d+(stem|thinstem|%em)$/.test(String(d)) ? null : `.default ${d} is neither a number nor a stem- or em-relative length`;
  if (!given) return ` needs a default; only a length (unit fontUnit) may leave it out`;
  if (unit === 'boolean') return typeof d === 'boolean' ? null : `.default ${d} is neither true nor false`;
  return typeof d === 'number' ? null : `.default ${d} is not a number`;
}
