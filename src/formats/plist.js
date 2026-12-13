// XML property lists, as UFO uses them (metainfo, fontinfo, lib, contents,
// layercontents and the <lib> of a .glif).
//
// Values map to plain data: dict -> object (key order kept), array -> array,
// string -> string, integer and real -> number, true/false -> boolean.
// <date> and <data> become { $date: '...' } and { $data: 'base64' }, and a
// whole number read from <real> becomes { $real: 3 }, so all three survive a
// round trip and a structured clone to a worker.

import { parseXML, elements, textOf, escapeText } from './xml.js';

const HEADER = '<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n';

export function parsePlist(text) {
  const root = typeof text === 'string' ? parseXML(text) : text;
  if (root.name !== 'plist') throw new Error(`plist: root is <${root.name}>, expected <plist>`);
  const [v] = elements(root);
  return v ? fromElement(v) : null;
}

/** Read a plist value element (dict, array, string ...) that sits inside another document, such as a .glif <lib>. */
export function fromElement(el) {
  switch (el.name) {
    case 'dict': {
      const out = /** @type {Record<string, any>} */ ({});
      const kids = elements(el);
      for (let k = 0; k < kids.length; k += 2) {
        if (kids[k].name !== 'key') throw new Error(`plist: expected <key> in <dict>, found <${kids[k].name}>`);
        if (!kids[k + 1]) throw new Error(`plist: key ${textOf(kids[k])} has no value`);
        out[textOf(kids[k])] = fromElement(kids[k + 1]);
      }
      return out;
    }
    case 'array': return elements(el).map(fromElement);
    case 'string': return textOf(el);
    case 'integer': return parseInt(textOf(el).trim(), 10);
    case 'real': { const v = parseFloat(textOf(el).trim()); return Number.isInteger(v) ? { $real: v } : v; }
    case 'true': return true;
    case 'false': return false;
    case 'date': return { $date: textOf(el).trim() };
    case 'data': return { $data: textOf(el).replace(/\s+/g, '') };
    default: throw new Error(`plist: unknown element <${el.name}>`);
  }
}

/** Serialise a value to plist XML lines at an indent level (tabs, as ufoLib writes). */
export function toPlistLines(v, depth = 0) {
  const t = '\t'.repeat(depth);
  if (typeof v === 'string') return [`${t}<string>${escapeText(v)}</string>`];
  if (typeof v === 'boolean') return [`${t}<${v}/>`];
  if (typeof v === 'number') {
    if (!Number.isFinite(v)) throw new Error(`plist: cannot write ${v}`);
    return Number.isInteger(v) ? [`${t}<integer>${v}</integer>`] : [`${t}<real>${formatReal(v)}</real>`];
  }
  if (Array.isArray(v)) {
    if (!v.length) return [`${t}<array/>`];
    return [`${t}<array>`, ...v.filter((x) => x != null).flatMap((x) => toPlistLines(x, depth + 1)), `${t}</array>`];
  }
  if (v && typeof v === 'object') {
    if ('$real' in v) return [`${t}<real>${formatReal(v.$real)}</real>`];
    if ('$date' in v) return [`${t}<date>${escapeText(v.$date)}</date>`];
    if ('$data' in v) return [`${t}<data>${v.$data}</data>`];
    const entries = Object.entries(v).filter(([, x]) => x !== undefined && x !== null); // plist has no null
    if (!entries.length) return [`${t}<dict/>`];
    return [`${t}<dict>`, ...entries.flatMap(([k, x]) => [`${t}\t<key>${escapeText(k)}</key>`, ...toPlistLines(x, depth + 1)]), `${t}</dict>`];
  }
  throw new Error(`plist: cannot write ${v === null ? 'null' : typeof v}`);
}

export function writePlist(v) {
  return HEADER + '<plist version="1.0">\n' + toPlistLines(v, 0).join('\n') + '\n</plist>\n';
}

function formatReal(v) {
  const r = Math.round(v * 1e10) / 1e10;
  return Number.isInteger(r) ? r.toFixed(1) : String(r);
}

/** The number in a plist value that may be { $real }. */
export const num = (v) => (v && typeof v === 'object' && '$real' in v ? v.$real : v);
