// Arithmetic for skeletons: numbers, named measurements, + - * / and
// parentheses, and the functions max(a, b, …) and min(a, b, …). Parsed by hand
// and never run as code, so a skeleton the agent writes cannot do anything but
// compute a number.
//
//   evaluate('W - stem/2', { W: 448, stem: 40 })          -> 428
//   evaluate('max(x, right - r)', { x: 50, right: 90, r: 60 })  -> 50
//
// tokens, FUNCTIONS and COMPARATORS are the grammar's one home: the checks that read an
// expression without values (src/core/parts.js) split and name it from here.

/** The functions an expression may call, each on one or more values. A value or an argument may not take one of these names. */
export const FUNCTIONS = ['max', 'min'];

/**
 * An expression's tokens: numbers (1e3 is a number, not the name e3), names, + - * / ( ) and the
 * comma between a function's values; anything else is a token of its own, for the parser to refuse.
 * @param {string} src @returns {string[]}
 */
export function tokens(src) {
  return src.match(/\d*\.?\d+(?:e[-+]?\d+)?|[A-Za-z_][A-Za-z0-9_]*|[-+*/(),]|\S/g) ?? [];
}

/** The comparisons a part's limit may make (src/core/parts.js), longest first so >= is not read as >. */
const COMPARATORS = ['>=', '<=', '>', '<'];

/**
 * A limit split at its one comparison, `lhs OP rhs`, or why it cannot be split. The sides are expressions
 * of this grammar; this only finds the comparator, so a side is checked or evaluated as any expression.
 *   comparison('right - left > 2*roundStem') -> { left: 'right - left', op: '>', right: '2*roundStem' }
 * @param {string} src @returns {{ left: string, op: string, right: string } | string}
 */
export function comparison(src) {
  const ops = src.match(/[<>=!]+/g) ?? [];
  const write = 'write one comparison, such as "right - left > 2*roundStem", with >, >=, < or <=';
  if (!ops.length) return `"${src}" compares nothing; ${write}`;
  const bad = ops.find((o) => !COMPARATORS.includes(o));
  if (bad) return `"${src}" uses ${bad}, which is not a comparison here; ${write}`;
  if (ops.length > 1) return `"${src}" makes ${ops.length} comparisons; ${write}`;
  const op = /** @type {string} */ (ops[0]), at = src.indexOf(op);
  const left = src.slice(0, at).trim(), right = src.slice(at + op.length).trim();
  if (!left || !right) return `"${src}" needs a value on each side of ${op}; ${write}`;
  return { left, op, right };
}

/** Whether a comparison holds. @param {number} a @param {string} op @param {number} b */
export function holds(a, op, b) {
  return op === '>' ? a > b : op === '>=' ? a >= b : op === '<' ? a < b : a <= b;
}

/**
 * The value of an expression in the given names.
 * @param {number | string} src @param {Record<string, number>} vars @returns {number}
 */
export function evaluate(src, vars) {
  if (typeof src === 'number') return src;
  if (typeof src !== 'string') throw new Error(`expected a number or an expression, got ${JSON.stringify(src)}`);
  const toks = tokens(src);
  let i = 0;
  const peek = () => toks[i];
  /** @type {(msg: string) => never} */
  const fail = (msg) => { throw new Error(`${msg} in "${src}"`); };
  /** @returns {number} */
  function expr() {
    let v = term();
    while (peek() === '+' || peek() === '-') { const op = toks[i++]; const r = term(); v = op === '+' ? v + r : v - r; }
    return v;
  }
  /** @returns {number} */
  function term() {
    let v = unary();
    while (peek() === '*' || peek() === '/') {
      const op = toks[i++]; const r = unary();
      if (op === '/' && r === 0) fail('division by zero');
      v = op === '*' ? v * r : v / r;
    }
    return v;
  }
  /** @returns {number} */
  function unary() {
    if (peek() === '-') { i++; return -unary(); }
    if (peek() === '+') { i++; return unary(); }
    return atom();
  }
  /** The values of a call, after its name: ( value, value, … ), at least one. @param {string} name @returns {number[]} */
  function values(name) {
    i++;
    if (peek() === ')') fail(`${name}() needs at least one value, such as ${name}(a, b),`);
    if (peek() === ',') fail(`${name}( has a comma with no value before it; write ${name}(a, b), with a value on each side of every comma,`);
    const out = [expr()];
    while (peek() === ',') {
      i++;
      if (peek() === ')' || peek() === ',' || peek() === undefined) fail(`${name}( has a comma with no value after it; write ${name}(a, b), with a value on each side of every comma,`);
      out.push(expr());
    }
    if (toks[i++] !== ')') fail(`missing ) after ${name}(`);
    return out;
  }
  /** @returns {number} */
  function atom() {
    const t = toks[i++];
    if (t === undefined) fail('unexpected end');
    if (t === '(') { const v = expr(); if (toks[i++] !== ')') fail('missing )'); return v; }
    if (/^\d*\.?\d+/.test(t)) return Number(t);
    if (/^[A-Za-z_]/.test(t)) {
      if (FUNCTIONS.includes(t)) {
        // A font saved before max and min were functions may still have a value or an argument of that name.
        if (peek() !== '(') fail(`${t} is a function and takes its values in parentheses, such as ${t}(a, b)${Object.hasOwn(vars, t) ? `; the value or argument called ${t} was named before ${t} was a function and needs another name, such as ${t}Width` : ''},`);
        const vs = values(t);
        // A loop, not Math.max(...vs): spreading a very long list overflows the call stack.
        let best = vs[0];
        for (const v of vs) best = t === 'max' ? Math.max(best, v) : Math.min(best, v);
        return best;
      }
      if (peek() === '(') fail(`${t} is not a function (the functions are ${FUNCTIONS.join(' and ')})`);
      if (!Object.hasOwn(vars, t)) fail(`unknown name ${t} (known: ${Object.keys(vars).join(', ')})`);
      return vars[t];
    }
    return fail(`unexpected ${t}`);
  }
  const v = expr();
  if (i < toks.length) fail(`unexpected ${toks[i]}`);
  if (!Number.isFinite(v)) fail('the result is not a finite number');
  return v;
}
