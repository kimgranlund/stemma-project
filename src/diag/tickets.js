// Ticket kinds (docs/design/problems-and-diagnostics.md, "Ticket kinds"): bug, feature and
// question, each with its fields and labels, read from ticketKinds.json, their one home. The
// agent's ticket tool checks a draft against its kind here; the Report form and the GitHub issue
// get its body from ticketBody; scripts/build-issue-forms.mjs writes each kind's GitHub issue form
// with issueForm. Pure: no DOM.

import file from './ticketKinds.json' with { type: 'json' };

/**
 * @typedef {{ id: string, label: string, description?: string, required?: boolean, render?: string, person?: boolean }} TicketField
 * @typedef {{ id: string, label: string, description: string, labels: string[], fields: TicketField[] }} TicketKind
 * @typedef {{ kind: string, title: string, fields: Record<string, string>, labels: string[], images: string[] }} TicketDraft
 * @typedef {TicketDraft & { id: string, kindLabel: string, body: string, by: 'agent' | 'person', at: number }} TicketCard
 *   a draft as the session keeps it and the chat card and the Report form show it: its handle ($d1), its kind's label and its body
 */

/** @type {readonly TicketKind[]} */
export const TICKET_KINDS = Object.freeze(file.kinds.map((k) => Object.freeze(k)));
/** The repository's labels a ticket may carry besides its kind's own. */
const EXTRA_LABELS = new Set(file.labels);

const MAX_TITLE = 200;
const MAX_FIELD = 10000;
const MAX_LABELS = 10;
const IMAGE = /^sha256:[0-9a-f]{64}$/;

/**
 * A kind by id, or undefined.
 * @param {string} id @returns {TicketKind | undefined}
 */
export function ticketKind(id) {
  return TICKET_KINDS.find((k) => k.id === id);
}

/** One line per field, for an error that teaches the fields: "problem (required): What you are trying to do…". */
function fieldList(/** @type {TicketKind} */ k) {
  return k.fields.map((f) => `${f.id}${f.required ? ' (required)' : ''}`).join(', ');
}

/**
 * A draft checked against its kind and normalized, or an error that says what to fix.
 * The kind's labels always come along; others must be the repository's (ticketKinds.json labels).
 * A field marked person (the bug's stemma.report JSON) is refused from the agent.
 * @param {{ kind?: string, title?: string, fields?: Record<string, unknown>, labels?: string[] | string, images?: string[] | string }} input
 * @param {{ by?: 'agent' | 'person' }} [opts]
 * @returns {TicketDraft}
 */
export function checkTicket({ kind, title, fields, labels, images } = {}, { by = 'agent' } = {}) {
  const k = ticketKind(String(kind));
  if (!k) throw new Error(`ticket: kind is ${TICKET_KINDS.map((x) => x.id).join(', ')}, not ${JSON.stringify(kind ?? null)}.`);
  if (typeof title !== 'string' || !title.trim()) throw new Error('ticket: give title, one line.');
  const t = title.trim().replace(/\s*\n\s*/g, ' ');
  if (t.length > MAX_TITLE) throw new Error(`ticket: the title is ${t.length} characters; keep it to ${MAX_TITLE} at most.`);
  const given = fields && typeof fields === 'object' && !Array.isArray(fields) ? fields : {};
  const unknown = Object.keys(given).filter((id) => !k.fields.some((f) => f.id === id));
  if (unknown.length) throw new Error(`ticket: a ${k.id} has no field ${unknown.join(', ')}. Its fields: ${fieldList(k)}.`);
  /** @type {Record<string, string>} */
  const out = {};
  for (const f of k.fields) {
    const v = given[f.id];
    if (v != null && typeof v !== 'string') throw new Error(`ticket: ${f.id} is Markdown text, not ${typeof v}.`);
    const text = typeof v === 'string' ? v.trim() : '';
    if (text && f.person && by === 'agent') throw new Error(`ticket: ${f.id} (${f.label}) is the person's to fill in the Report form; leave it out.`);
    if (f.required && !text) throw new Error(`ticket: a ${k.id} needs ${f.id} (${f.label}). Its fields: ${fieldList(k)}.`);
    if (text.length > MAX_FIELD) throw new Error(`ticket: ${f.id} is ${text.length} characters; keep it to ${MAX_FIELD} at most.`);
    if (text) out[f.id] = text;
  }
  const ls = [...new Set((labels == null ? [] : Array.isArray(labels) ? labels : String(labels).split(',')).map((l) => String(l).trim()).filter(Boolean))];
  const extra = ls.filter((l) => !k.labels.includes(l));
  if (extra.length > MAX_LABELS) throw new Error(`ticket: ${extra.length} labels; give ${MAX_LABELS} at most.`);
  const unknownLabels = extra.filter((l) => !EXTRA_LABELS.has(l));
  if (unknownLabels.length) throw new Error(`ticket: the repository has no label ${unknownLabels.join(', ')}. A ${k.id} always gets ${k.labels.join(', ')}; add only these: ${[...EXTRA_LABELS].join(', ')}.`);
  const is = [...new Set((images == null ? [] : Array.isArray(images) ? images : [images]).map(String))];
  for (const i of is) if (!IMAGE.test(i)) throw new Error(`ticket: "${i}" is not an image ref; give the full sha256:… of an image the chat sent (64 hex digits, not shortened).`);
  return { kind: k.id, title: t, fields: out, labels: [...k.labels, ...extra], images: is };
}

/**
 * A ticket's fields as the issue body: "### Label", a blank line and the text, in the kind's
 * order, as a GitHub issue form writes a filled form. A field left empty is left out.
 * @param {string} kind @param {Record<string, string>} fields @returns {string}
 */
export function ticketBody(kind, fields) {
  const k = ticketKind(kind);
  if (!k) return '';
  // A field the form renders as code (render: shell) is fenced here too, as GitHub does on submit.
  // The fence is longer than any run of backticks inside, so a ``` in the text cannot close it.
  const fence = (/** @type {string} */ s) => '`'.repeat(Math.max(3, ...(s.match(/`+/g) ?? []).map((m) => m.length + 1)));
  const text = (/** @type {TicketField} */ f) => {
    const v = fields[f.id];
    if (!f.render || v.startsWith('```')) return v;
    const F = fence(v);
    return `${F}${f.render}\n${v}\n${F}`;
  };
  return k.fields.filter((f) => fields[f.id]).map((f) => `### ${f.label}\n\n${text(f)}`).join('\n\n');
}

/** A YAML scalar: plain when safe, else double-quoted with JSON's escapes, which YAML reads the same. */
// No comma (it splits a flow list) and no word YAML reads as a boolean or null (No, on, null, ~).
const RESERVED = /^(true|false|yes|no|on|off|y|n|null|~)$/i;
const yamlString = (/** @type {string} */ s) => (/^[A-Za-z][\w .()/-]*$/.test(s) && !/: |\s$/.test(s) && !RESERVED.test(s) ? s : JSON.stringify(s));

/**
 * The GitHub issue form of a kind, as YAML text for .github/ISSUE_TEMPLATE/<kind>.yml: its name,
 * description and labels, and one textarea per field (GitHub Docs, "Syntax for issue forms",
 * checked 14 December 2026).
 * @param {TicketKind} k @param {string} head the first line, saying the file is generated
 * @returns {string}
 */
export function issueForm(k, head) {
  const L = [head, `name: ${yamlString(k.label)}`, `description: ${yamlString(k.description)}`, `labels: [${k.labels.map(yamlString).join(', ')}]`, 'body:'];
  for (const f of k.fields) {
    L.push('  - type: textarea', `    id: ${f.id}`, '    attributes:', `      label: ${yamlString(f.label)}`);
    if (f.description) L.push(`      description: ${yamlString(f.description)}`);
    if (f.render) L.push(`      render: ${f.render}`);
    L.push('    validations:', `      required: ${f.required ? 'true' : 'false'}`);
  }
  return `${L.join('\n')}\n`;
}
