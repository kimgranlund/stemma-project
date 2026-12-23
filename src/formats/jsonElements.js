// A JSON file as the elements parseXML gives for a plist (xml.js), so one comparison reads both: dict with key and
// value children, array, string, real, true, false and null. Unlike JSON.parse it keeps a key that is written twice,
// and a number as its text.

/** An element of xml.js's shape. @typedef {{ name: string, attrs: Record<string, string>, children: any[] }} Element */

/** @param {string} name @param {any[]} [children] @returns {Element} */
const element = (name, children = []) => ({ name, attrs: {}, children });

/** The value a JSON text holds. It throws, as JSON.parse does, when the text is not JSON. @param {string} text @returns {Element} */
export function jsonElements(text) {
  JSON.parse(text); // refuses what is not JSON, so what follows need not
  const tokens = text.match(/"[^"\\]*(?:\\.[^"\\]*)*"|[[\]{}]|[^\s[\]{}",:]+/g) ?? [];
  let i = 0;
  /** @returns {Element} */
  const value = () => {
    const t = tokens[i++];
    if (t === '{' || t === '[') {
      const el = element(t === '{' ? 'dict' : 'array'), end = t === '{' ? '}' : ']';
      while (tokens[i] !== end) {
        if (t === '{') el.children.push(element('key', [JSON.parse(tokens[i++])]));
        el.children.push(value());
      }
      i++;
      return el;
    }
    if (t[0] === '"') return element('string', [JSON.parse(t)]);
    return /^[tfn]/.test(t) ? element(t) : element('real', [t]);
  };
  return value();
}
