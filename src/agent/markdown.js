// A small, safe reader for the Markdown the model writes in chat replies:
// **bold**, __bold__, `code` and *italic*. Everything else stays plain text,
// line breaks included (the chat log keeps white space). Nothing is ever parsed
// as HTML: tokens become DOM nodes through createElement and textContent.
//
// Replies stream in pieces, so an opening ** or ` with no closing one yet is
// shown as plain text until its partner arrives.

/** Split text into tokens: { type: 'text' | 'strong' | 'em' | 'code', text }. */
export function tokenize(text) {
  const out = [];
  const push = (type, t) => {
    if (!t) return;
    const last = out.at(-1);
    if (type === 'text' && last?.type === 'text') last.text += t;
    else out.push({ type, text: t });
  };
  let i = 0;
  while (i < text.length) {
    const rest = text.slice(i);
    let m;
    if ((m = /^`([^`\n]+)`/.exec(rest))) { push('code', m[1]); i += m[0].length; continue; }
    if ((m = /^\*\*(?=\S)([\s\S]*?\S)\*\*/.exec(rest)) || (m = /^__(?=\S)([\s\S]*?\S)__/.exec(rest))) { push('strong', m[1]); i += m[0].length; continue; }
    // *italic* needs a non-space after the opening star and no star inside, so
    // "2 * 3 * 4" and list bullets ("* item") stay text.
    if ((m = /^\*(?=[^\s*])([^*\n]*?[^\s*])\*(?!\*)/.exec(rest))) { push('em', m[1]); i += m[0].length; continue; }
    // Plain text up to the next character that could open a token.
    m = /^[\s\S][^*_`]*/.exec(rest);
    push('text', m[0]);
    i += m[0].length;
  }
  return out;
}

const TAGS = { strong: 'strong', em: 'em', code: 'code' };

/** Replace an element's content with the rendered text. `doc` is the document to build nodes in. */
export function renderInto(el, text, doc = el.ownerDocument) {
  const nodes = tokenize(text).map((t) => {
    if (t.type === 'text') return doc.createTextNode(t.text);
    const n = doc.createElement(TAGS[t.type]);
    n.textContent = t.text;
    return n;
  });
  el.replaceChildren(...nodes);
}
