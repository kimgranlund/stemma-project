// Typed project fields: the font-level data an edit can change besides glyphs (issue #60).
//
// Two kinds of record go with a proposal and an undo entry:
//   meta    whole-value fields, before and after, applied as they are:
//           familyName, defaultMaster, designspace, system (font.settings.font.system, the system
//           spec that draw reads) and derivedStyles (font.settings.font.derivedStyles).
//           font.masters travels in the entry's own masters record (with kerning and metrics).
//   fields  the exact leaves an edit changes, for review and for stale checks:
//           familyName, defaultMaster, designspace, system, derivedStyles/<targetId>,
//           designspace/settings (only what it keeps as text changed: its rules, its lib, its variable fonts),
//           masters/<id> (a master added or deleted), masters/<id>/name,
//           masters/<id>/metrics/<key>, masters/<id>/zones/<key>, masters/<id>/location/<tag>,
//           masters/<id>/fontinfo/<UFO key>, masters/<id>/lib/<com.stemma.* key> and
//           masters/<id>/lib/public.skipExportGlyphs, which a rename changes. designspace,
//           designspace/settings and the skip-export list say that they changed, not from what to what.
//           A missing before or after means absent, so absent, null, [] and 0 stay apart in JSON.
//
// Keys are made here from the font, never taken from a caller: there are no raw property paths.

/** @import { Font, Master } from './types.js' */
/** A whole-value field: how to read it from a font and write it into a copy. @typedef {{ get: (f: Font) => any, set: (f: Font, v: any) => Font }} ProjectField */
/** One changed leaf; before or after is left out when absent. @typedef {{ key: string, before?: any, after?: any }} FieldChange */

/** The change record's version, written into saved proposals and checkpoints. */
export const CHANGE_VERSION = 1;

/** Whole-value fields: how to read one from a font and write it into a copy. */
/** @type {Record<string, ProjectField>} */
export const PROJECT_FIELDS = {
  familyName: { get: (f) => f.familyName, set: (f, v) => setKey(f, 'familyName', v) },
  defaultMaster: { get: (f) => f.defaultMaster, set: (f, v) => setKey(f, 'defaultMaster', v) },
  designspace: { get: (f) => f.designspace, set: (f, v) => setKey(f, 'designspace', v) },
  system: {
    get: (f) => f.settings?.font?.system,
    set: (f, v) => {
      const font = { ...(f.settings?.font ?? {}) };
      if (v === undefined) delete font.system; else font.system = v;
      return { ...f, settings: { ...(f.settings ?? {}), font } };
    },
  },
  derivedStyles: {
    get: (f) => f.settings?.font?.derivedStyles,
    set: (f, v) => {
      const font = { ...(f.settings?.font ?? {}) };
      if (v === undefined) delete font.derivedStyles; else font.derivedStyles = v;
      return { ...f, settings: { ...(f.settings ?? {}), font } };
    },
  },
};

/** @param {Font} f @param {'familyName' | 'defaultMaster' | 'designspace'} k @param {any} v @returns {Font} */
function setKey(f, k, v) {
  const out = /** @type {Record<string, any>} */ ({ ...f });
  if (v === undefined) delete out[k]; else out[k] = v;
  return /** @type {Font} */ (out);
}

/** The whole-value fields that differ between two fonts: { version, keys, before, after }, or null.
 * @param {Font} a
 * @param {Font} b
 */
export function fieldsDiff(a, b) {
  const keys = Object.keys(PROJECT_FIELDS).filter((k) => PROJECT_FIELDS[k].get(a) !== PROJECT_FIELDS[k].get(b));
  if (!keys.length) return null;
  /** @param {Font} f */
  const pick = (f) => Object.fromEntries(keys.map((k) => [k, PROJECT_FIELDS[k].get(f)]));
  return { version: CHANGE_VERSION, keys, before: pick(a), after: pick(b) };
}

/** A copy of font with whole-value fields set; an undefined value removes the field.
 * @param {Font} font
 * @param {Record<string, any>} values
 * @returns {Font}
 */
export function applyFields(font, values) {
  let out = font;
  for (const [k, v] of Object.entries(values)) {
    if (!PROJECT_FIELDS[k]) throw new Error(`not a project field: ${k}. Fields: ${Object.keys(PROJECT_FIELDS).join(', ')}`);
    out = PROJECT_FIELDS[k].set(out, v);
  }
  return out;
}

/** Labels for the UFO font info keys an operation sets (setLineMetrics), and for Stemma's lib keys. */
/** @type {Record<string, string>} */
const FONTINFO_WORDS = {
  openTypeOS2TypoAscender: 'typo ascender', openTypeOS2TypoDescender: 'typo descender', openTypeOS2TypoLineGap: 'typo line gap',
  openTypeHheaAscender: 'hhea ascender', openTypeHheaDescender: 'hhea descender', openTypeHheaLineGap: 'hhea line gap',
  openTypeOS2WinAscent: 'win ascent', openTypeOS2WinDescent: 'win descent', openTypeOS2Selection: 'OS/2 selection flags (bit 7: Use Typo Metrics)',
};
const SKIP_KEY = 'public.skipExportGlyphs';
/** @type {Record<string, string>} */
const LIB_WORDS = { 'com.stemma.featuresFromNames': 'features from glyph names', [SKIP_KEY]: 'glyphs left out of the export' };

/** @type {('metrics' | 'zones' | 'location')[]} */
const MASTER_PARTS = ['metrics', 'zones', 'location'];
/** Glyphs' words for the master metrics, for labels. */
/** @type {Record<string, string>} */
const METRIC_WORDS = { ascender: 'ascender', capHeight: 'cap height', xHeight: 'x-height', baseline: 'baseline', descender: 'descender', italicAngle: 'italic angle' };

/**
 * The leaves that differ between two fonts, in a fixed order: [{ key, before?, after? }], with
 * before or after left out when absent. Kerning and groups are not listed here: the kerning
 * preview counts them by pair. Labels are made when shown (fieldLabel), from the font as it is then.
 * @param {Font} a
 * @param {Font} b
 * @returns {FieldChange[]}
 */
export function fieldChanges(a, b) {
  /** @type {FieldChange[]} */
  const out = [];
  /** @param {string} key @param {any} before @param {any} after */
  const push = (key, before, after) => {
    if (same(before, after)) return;
    out.push({ key, ...(before !== undefined ? { before } : {}), ...(after !== undefined ? { after } : {}) });
  };
  push('familyName', a.familyName, b.familyName);
  if (a.masters !== b.masters) {
    const was = new Map(a.masters.map((m) => [m.id, m]));
    const now = new Map(b.masters.map((m) => [m.id, m]));
    for (const id of new Set([...was.keys(), ...now.keys()])) {
      const x = was.get(id), y = now.get(id);
      if (!x || !y) { push(`masters/${id}`, x?.name, y?.name); continue; }
      if (x === y) continue;
      push(`masters/${id}/name`, x.name, y.name);
      for (const part of MASTER_PARTS) {
        /** @type {Record<string, number>} */
        const p = x[part] ?? {}, q = y[part] ?? {};
        if (p === q) continue;
        for (const k of new Set([...Object.keys(p), ...Object.keys(q)])) push(`masters/${id}/${part}/${k}`, p[k], q[k]);
      }
      // UFO font info (line metrics and the rest), and Stemma's own keys in the master lib.
      /** @type {Record<string, any>} */
      const fi = x.ufo?.fontinfo ?? {}, fj = y.ufo?.fontinfo ?? {};
      if (fi !== fj) for (const k of new Set([...Object.keys(fi), ...Object.keys(fj)])) push(`masters/${id}/fontinfo/${k}`, fi[k], fj[k]);
      /** @type {Record<string, any>} */
      const li = x.ufo?.lib ?? {}, lj = y.ufo?.lib ?? {};
      if (li !== lj) for (const k of new Set([...Object.keys(li), ...Object.keys(lj)])) if (k.startsWith('com.stemma.')) push(`masters/${id}/lib/${k}`, li[k], lj[k]);
      // Listed, so a proposal that renames a glyph in it is accepted whole; the list itself can be long.
      if (li !== lj && !same(li[SKIP_KEY], lj[SKIP_KEY])) out.push({ key: `masters/${id}/lib/${SKIP_KEY}` });
    }
  }
  push('defaultMaster', a.defaultMaster, b.defaultMaster);
  if (a.designspace !== b.designspace && !same(a.designspace, b.designspace)) {
    const bare = (/** @type {any} */ d) => ({ ...d, extra: null });
    out.push({ key: a.designspace && b.designspace && same(bare(a.designspace), bare(b.designspace)) ? 'designspace/settings' : 'designspace' });
  }
  const sys = PROJECT_FIELDS.system;
  if (sys.get(a) !== sys.get(b)) push('system', sys.get(a), sys.get(b));
  const ds = PROJECT_FIELDS.derivedStyles;
  if (ds.get(a) !== ds.get(b)) {
    const p = ds.get(a) ?? {}, q = ds.get(b) ?? {};
    for (const id of new Set([...Object.keys(p), ...Object.keys(q)])) push(`derivedStyles/${id}`, p[id], q[id]);
  }
  return out;
}

/** A leaf key in Glyphs' words, with master and instance names from the font as it is now.
 * @param {Font} font
 * @param {string} key
 * @returns {string}
 */
export function fieldLabel(font, key) {
  const [head, id, part, k] = key.split('/');
  /** @param {string} mid */
  const masterName = (mid) => font.masters.find((m) => m.id === mid)?.name ?? mid;
  if (head === 'familyName') return 'family name';
  if (head === 'defaultMaster') return 'default master';
  if (head === 'designspace') return id === 'settings' ? 'designspace settings' : 'axes and instances';
  if (head === 'system') return 'system spec';
  if (head === 'derivedStyles') return `${font.masters.find((m) => m.id === id)?.name ?? (font.designspace?.instances ?? []).find((/** @type {{ id?: string, styleName?: string }} */ i) => i.id === id)?.styleName ?? id} italic`;
  if (head === 'masters' && !part) return `master ${masterName(id)}`;
  if (head === 'masters' && part === 'name') return `${masterName(id)} master name`;
  if (head === 'masters' && part === 'metrics') return `${masterName(id)} ${METRIC_WORDS[k] ?? k}`;
  if (head === 'masters' && part === 'zones') return `${masterName(id)} ${METRIC_WORDS[k] ?? k} zone`;
  if (head === 'masters' && part === 'location') return `${masterName(id)} position on ${k}`;
  if (head === 'masters' && part === 'fontinfo') return `${masterName(id)} ${FONTINFO_WORDS[k] ?? k}`;
  if (head === 'masters' && part === 'lib') return `${masterName(id)} ${LIB_WORDS[k] ?? k}`;
  return key;
}

/**
 * The leaves with their labels, for output: [{ key, label, before?, after? }].
 * @param {Font} font
 * @param {FieldChange[] | undefined} fields
 */
export const labelledFields = (font, fields) => (fields ?? []).map(({ key, ...rest }) => ({ key, label: fieldLabel(font, key), ...rest }));

/**
 * Read one leaf key (as fieldChanges makes them) from a font; undefined when absent.
 * Unknown key shapes throw: a key is never a free path.
 * @param {Font} font
 * @param {string} key
 * @returns {any}
 */
export function readField(font, key) {
  const parts = key.split('/');
  if (parts.length === 1 && PROJECT_FIELDS[key]) return PROJECT_FIELDS[key].get(font);
  if (parts[0] === 'derivedStyles' && parts.length === 2) return PROJECT_FIELDS.derivedStyles.get(font)?.[parts[1]];
  if (parts[0] === 'masters') {
    const m = font.masters.find((x) => x.id === parts[1]);
    if (parts.length === 2 || (parts.length === 3 && parts[2] === 'name')) return m?.name;
    const part = MASTER_PARTS.find((x) => x === parts[2]);
    if (parts.length === 4 && part) return m?.[part]?.[parts[3]];
    if (parts.length === 4 && parts[2] === 'fontinfo') return m?.ufo?.fontinfo?.[parts[3]];
    if (parts.length === 4 && parts[2] === 'lib' && parts[3].startsWith('com.stemma.')) return m?.ufo?.lib?.[parts[3]];
  }
  throw new Error(`not a project field key: ${key}. Keys look like familyName, defaultMaster, designspace, system, derivedStyles/<id> or masters/<id>/metrics/xHeight`);
}

/**
 * Leaves whose stale value is refused at commit rather than re-run: a re-run of a set there
 * always succeeds and would overwrite the other change. Master sets and the designspace re-run.
 * @param {string} key
 */
export function isScalarLeaf(key) {
  return key === 'familyName' || key === 'defaultMaster' || /^derivedStyles\/[^/]+$/.test(key) || /^masters\/[^/]+\/(name|metrics\/[^/]+|zones\/[^/]+|location\/[^/]+|fontinfo\/[^/]+|lib\/com\.stemma\.[^/]+)$/.test(key);
}

/** The algorithm fieldHash uses, recorded next to the hashes. */
export const FIELD_HASH = 'cyrb53-canonical-json';

/** A stable hash of a value: canonical JSON (sorted keys) with absent kept apart from null.
 * @param {any} value
 */
export function fieldHash(value) {
  return cyrb53(value === undefined ? '\u0000absent' : canonical(value));
}

/** @param {any} v @returns {string} */
function canonical(v) {
  if (v === null || typeof v !== 'object') return JSON.stringify(v) ?? 'null';
  if (Array.isArray(v)) return `[${v.map((x) => (x === undefined ? 'null' : canonical(x))).join(',')}]`;
  return `{${Object.keys(v).filter((k) => v[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(',')}}`;
}

/** @param {any} a @param {any} b */
const same = (a, b) => a === b || (a !== undefined && b !== undefined && typeof a === 'object' && typeof b === 'object' && canonical(a) === canonical(b));

// cyrb53 (public domain, bryc): a fast 53-bit string hash, as 14 hex digits.
/** @param {string} str */
function cyrb53(str) {
  let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
  for (let i = 0; i < str.length; i++) {
    const ch = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16).padStart(14, '0');
}

/** One line per changed leaf, for cards and lists: 'family name: "Old" → "New"'.
 * @param {Font} font
 * @param {FieldChange[] | undefined} fields
 */
export function fieldLines(font, fields) {
  /** @param {any} v */
  const show = (v) => (v === undefined ? 'none' : JSON.stringify(v));
  return labelledFields(font, fields).map((f) => (f.key.startsWith('designspace') || f.key.endsWith(`/${SKIP_KEY}`) ? `${f.label} changed` : `${f.label}: ${show(f.before)} → ${show(f.after)}`));
}
