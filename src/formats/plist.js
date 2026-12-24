// XML property lists, as UFO uses them (metainfo, fontinfo, lib, contents,
// layercontents and the <lib> of a .glif).
//
// Values map to plain data: dict -> object (key order kept), array -> array,
// string -> string, integer and real -> number, true/false -> boolean.
// <date> and <data> become { $date: '...' } and { $data: 'base64' }, and a
// whole number read from <real> becomes { $real: 3 }, so all three survive a
// round trip and a structured clone to a worker.
//
// A number is read whole or not at all: 1OO is NaN, not the 1 it starts with. With { keepText: true } a number that
// is not finite comes as an UnreadNumber, which has the file's text: for a reader that takes each one out and says so
// (src/store/unreadable.js), or a writer that puts the text back as it was.

import { parseXML, elements, textOf, escapeText } from './xml.js';

const HEADER = '<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n';

/** A number as the file has it, where the text is no number, or one past what a number holds (1e999). */
export class UnreadNumber {
  #tag; #said;
  /** @param {string} text @param {string} [tag] real or integer @param {string} [said] what a report says it was */
  constructor(text, tag = 'real', said = text.trim() || 'empty') { this.text = text; this.#tag = tag; this.#said = said; }
  /** What a report says it was. text is what the file has, which can be nothing at all. */
  toString() { return this.#said; }
  toXML() { return `<${this.#tag}>${escapeText(this.text.trim())}</${this.#tag}>`; }
}

/** The DTD's real (https://www.apple.com/DTDs/PropertyList-1.0.dtd, checked 22 December 2026), and also .5 and an exponent with no sign. */
// \d+(\.\d*)? and not \d+\.?\d*, which tries every split of a long run of digits: 150,000 of them took 10 s.
const NUMBER = /^[+-]?(\d+(\.\d*)?|\.\d+)(e[+-]?\d+)?$/i;
/** @param {string} text with no space around it */
export const isNumberText = (text) => NUMBER.test(text);

/** @param {any} el @param {boolean} keepText @returns {any} a number, or an UnreadNumber */
function numberOf(el, keepText) {
  const raw = textOf(el), text = raw.trim();
  const v = NUMBER.test(text) ? Number(text) : NaN;
  return keepText && !Number.isFinite(v) ? new UnreadNumber(raw, el.name) : v;
}

/** @param {{ start: number }} el @param {string} message */
const errorAt = (el, message) => Object.assign(new Error(message), { offset: el.start });

/** @param {any} text the plist's text, or its root element @param {{ keepText?: boolean }} [opts] @returns {any} */
export function parsePlist(text, { keepText = false } = {}) {
  const root = typeof text === 'string' ? parseXML(text) : text;
  if (root.name !== 'plist') throw errorAt(root, `plist: root is <${root.name}>, expected <plist>`);
  const [v] = elements(root);
  return v ? fromElement(v, { keepText }) : null;
}

/** Read a plist value element (dict, array, string ...) that sits inside another document, such as a .glif <lib>. */
export function fromElement(/** @type {any} */ el, { keepText = false } = {}) {
  switch (el.name) {
    case 'dict': {
      const out = /** @type {Record<string, any>} */ ({});
      const kids = elements(el);
      for (let k = 0; k < kids.length; k += 2) {
        if (kids[k].name !== 'key') throw errorAt(kids[k], `plist: expected <key> in <dict>, found <${kids[k].name}>`);
        if (!kids[k + 1]) throw errorAt(kids[k], `plist: key ${textOf(kids[k])} has no value`);
        out[textOf(kids[k])] = fromElement(kids[k + 1], { keepText });
      }
      return out;
    }
    case 'array': return elements(el).map((x) => fromElement(x, { keepText }));
    case 'string': return textOf(el);
    case 'integer': { const v = numberOf(el, keepText); return typeof v === 'number' ? Math.trunc(v) : v; }
    case 'real': { const v = numberOf(el, keepText); return Number.isInteger(v) ? { $real: v } : v; }
    case 'true': return true;
    case 'false': return false;
    case 'date': return { $date: textOf(el).trim() };
    case 'data': return { $data: textOf(el).replace(/\s+/g, '') };
    default: throw errorAt(el, `plist: unknown element <${el.name}>`);
  }
}

/** Which of the objects above a value is, by its one key; undefined for any other. A font's own dictionary may have such a key beside others. @param {any} v @returns {'$real' | '$date' | '$data' | undefined} */
export function markOf(v) {
  if (!v || typeof v !== 'object') return undefined;
  const key = '$real' in v ? '$real' : '$date' in v ? '$date' : '$data' in v ? '$data' : undefined;
  return key && Object.keys(v).length === 1 ? key : undefined;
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
  if (v instanceof UnreadNumber) return [`${t}${v.toXML()}`];
  if (v && typeof v === 'object') {
    const mark = markOf(v);
    if (mark === '$real') return [`${t}<real>${formatReal(v.$real)}</real>`];
    if (mark === '$date') return [`${t}<date>${escapeText(v.$date)}</date>`];
    if (mark === '$data') return [`${t}<data>${v.$data}</data>`];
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
export const num = (v) => (markOf(v) === '$real' ? v.$real : v);
