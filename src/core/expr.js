// Arithmetic for skeletons: numbers, named measurements, + - * / and
// parentheses. Parsed by hand and never run as code, so a skeleton the agent
// writes cannot do anything but compute a number.
//
//   evaluate('W - stem/2', { W: 448, stem: 40 })  -> 428

export function evaluate(src, vars) {
  if (typeof src === 'number') return src;
  if (typeof src !== 'string') throw new Error(`expected a number or an expression, got ${JSON.stringify(src)}`);
  const toks = src.match(/\d*\.?\d+(?:e[-+]?\d+)?|[A-Za-z_][A-Za-z0-9_]*|[-+*/()]|\S/g) ?? [];
  let i = 0;
  const peek = () => toks[i];
  const fail = (msg) => { throw new Error(`${msg} in "${src}"`); };
  function expr() {
    let v = term();
    while (peek() === '+' || peek() === '-') { const op = toks[i++]; const r = term(); v = op === '+' ? v + r : v - r; }
    return v;
  }
  function term() {
    let v = unary();
    while (peek() === '*' || peek() === '/') {
      const op = toks[i++]; const r = unary();
      if (op === '/' && r === 0) fail('division by zero');
      v = op === '*' ? v * r : v / r;
    }
    return v;
  }
  function unary() {
    if (peek() === '-') { i++; return -unary(); }
    if (peek() === '+') { i++; return unary(); }
    return atom();
  }
  function atom() {
    const t = toks[i++];
    if (t === undefined) fail('unexpected end');
    if (t === '(') { const v = expr(); if (toks[i++] !== ')') fail('missing )'); return v; }
    if (/^\d*\.?\d+/.test(t)) return Number(t);
    if (/^[A-Za-z_]/.test(t)) {
      if (!Object.hasOwn(vars, t)) fail(`unknown name ${t} (known: ${Object.keys(vars).join(', ')})`);
      return vars[t];
    }
    fail(`unexpected ${t}`);
  }
  const v = expr();
  if (i < toks.length) fail(`unexpected ${toks[i]}`);
  if (!Number.isFinite(v)) fail('the result is not a finite number');
  return v;
}
