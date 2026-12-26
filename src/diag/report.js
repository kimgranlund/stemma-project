// The problem report, stemma.report/1 (docs/design/problems-and-diagnostics.md):
// what the report form previews and copies, what Export all saves, and what
// the GitHub link carries. Pure: the page passes in what it knows.

import { redactOutline, redactResult, redactText, redactValue } from './redact.js';
import { ticketKind } from './tickets.js';

const SCHEMA_ID = 'stemma.report/1';
const ISSUE_REPO = 'kimgranlund/stemma-project';
export const MAX_URL = 8000; // GitHub answers 414 to an over-long URL; the limit is not documented, so this is a safe guess
const MAX_OPS = 50;
export const GROUPS = ['chat', 'ops', 'errors', 'env'];

const iso = (t) => new Date(t).toISOString();

/** A title from the errors: the newest error's message, with the count of the rest. */
export function defaultTitle(entries) {
  const errs = entries.filter((e) => e.level === 'error');
  if (!errs.length) return entries.length ? 'Warnings in Stemma' : 'A problem in Stemma';
  const top = errs[errs.length - 1];
  const total = errs.reduce((n, e) => n + e.count, 0);
  const msg = top.message.split('\n')[0].slice(0, 90);
  return total > 1 ? `${msg} (and ${total - 1} more)` : msg;
}

/**
 * One session log entry (session.state.log) as a command line. Gestures and
 * edits replay through "edit [steps] -- why"; the others keep what the log has.
 * clean runs before a long line is cut, so that no half of what it takes out is left.
 * @param {any} e @param {(s: string) => string} [clean]
 */
export function logLine(e, clean = (s) => s) {
  const cut = (/** @type {string} */ line) => { const s = clean(line); return s.length > 2000 ? `${s.slice(0, 2000)}…[cut]` : s; };
  switch (e.tool) {
    case 'gesture': return cut(`edit ${JSON.stringify(e.steps)} -- ${e.label ?? 'gesture'}`);
    case 'edit': return cut(`${e.direct ? 'edit' : 'propose'} ${JSON.stringify(e.steps)}${e.why ? ` -- ${e.why}` : ''}`);
    case 'find': return `find ${e.selector}`;
    case 'draw': return `draw ${e.glyph}${e.skeleton === 'given' ? " --skeleton '…'" : ''}`;
    case 'apply': return `apply ${e.treatment}`;
    case 'export': return `export ${e.format}`;
    default: return `# ${e.tool}${e.proposal ? ` ${e.proposal}` : ''}${e.rejected ? ' rejected' : e.accepted ? ' accepted' : ''}`;
  }
}

/**
 * Build a report. Every group is redacted here as well as at capture: the chat and the ops never
 * pass through record().
 * @param {{ entries?: any[], turns?: any[], script?: string, log?: any[], env?: any, context?: any, app?: any,
 *   include?: Partial<Record<string, boolean>>, only?: string[] | null, title?: string, expected?: string, now?: number,
 *   kind?: 'report' | 'export', outlines?: boolean, images?: any[], type?: string, details?: string, labels?: string[] }} [opts]
 *   include: which groups ({ chat, ops, errors, env }, all on by default); only: entry ids to keep (Report just this).
 *   outlines: keep point data in edit inputs (the chat's calls, the script, the ops, a draft's details) so the
 *   script replays exactly; off by default, and never in the issue text.
 *   images: pictures for the JSON, each { ref, type, width, height, data } with data in base64: the chat's images
 *   when "Include images" is ticked or a draft names them, and screenshots pasted into the form. They go in Copy
 *   JSON and Export all only, never in the issue text or link.
 *   type: a ticket kind of src/diag/ticketKinds.json: 'bug' (a problem report, the default), 'feature' or
 *   'question'. details: the ticket's fields as Markdown, as the agent drafted it (tools.ticket) and the person
 *   edited it. labels: the GitHub labels the issue link asks for; none means the kind's own (issueLabels).
 * @returns {Record<string, any>}
 */
export function buildReport({ entries = [], turns = [], script = '', log = [], env = null, context = null, app = null,
  include = {}, only = null, title = '', expected = '', now = Date.now(), kind = 'report', outlines = false, images = [],
  type = 'bug', details = '', labels = /** @type {string[]} */ ([]) } = {}) {
  const inc = Object.fromEntries(GROUPS.map((g) => [g, include[g] !== false]));
  const cmd = outlines ? redactText : redactOutline;
  const picked = only ? entries.filter((e) => only.includes(e.id)) : entries;
  /** @type {Record<string, any>} */
  const r = { schema: SCHEMA_ID, kind, createdAt: iso(now), title: cmd(title || defaultTitle(picked)) };
  if (kind === 'report' && type !== 'bug' && ticketKind(type)) r.type = type; // a problem report keeps its shape: no type means bug
  if (labels.length) r.labels = labels.map((l) => redactText(String(l)));
  if (expected) r.expected = cmd(expected);
  if (details) r.details = cmd(details); // a bug's steps are edit inputs: their points go as the script's do
  if (inc.env) {
    if (app) r.app = redactValue(app);
    if (env) r.env = redactValue(env);
    if (context) r.context = redactValue(context);
  }
  if (inc.chat) {
    r.chat = { turns: turns.map((t) => ({
      at: iso(t.at), user: cmd(t.user ?? ''), ...(t.images?.length ? { images: t.images.map(({ ref, type, width, height, bytes }) => ({ ref, type, width, height, bytes })) } : {}),
      calls: (t.calls ?? []).map((c) => (c.ok ? { cli: cmd(c.cli), ok: true } : { cli: cmd(c.cli), ok: false, error: redactResult(c.error ?? '') })),
      ...(t.reply ? { reply: cmd(t.reply) } : {}), ...(t.error ? { error: cmd(t.error) } : {}),
    })) };
    r.script = cmd(script);
  }
  if (inc.ops) r.ops = log.slice(-MAX_OPS).map((e) => cmd(logLine(e, cmd)));
  if (inc.errors) r.errors = picked.map((e) => ({
    id: e.id, at: iso(e.first), ...(e.count > 1 ? { last: iso(e.last), repeats: e.count } : {}),
    source: e.source, level: e.level, message: redactResult(e.message),
    ...(e.cli ? { cli: cmd(e.cli) } : {}), ...(e.turn != null ? { turn: e.turn, call: e.call } : {}),
    ...(e.stack ? { stack: e.stack.map(redactOutline) } : {}), ...(e.detail ? { detail: redactResult(e.detail) } : {}),
  }));
  if (images.length) r.images = images.map(({ ref, type, width, height, data, source }) => ({ ref, type, width, height, ...(source ? { source } : {}), data }));
  r.redacted = ['API key', 'outline coordinates in tool results and errors', 'file paths on disk'];
  if (!outlines) r.redacted.push('outline coordinates in edit inputs (the script does not replay exactly)');
  return r;
}

/** The report as the body of a GitHub issue, in Markdown. Outline points are always reduced here: an issue can be public. */
export function issueText(r, { maxErrors = Infinity, withScript = true, maxExpected = Infinity, maxDetails = Infinity } = {}) {
  const L = [];
  const cut = (/** @type {string} */ s, /** @type {number} */ n) => (s.length > n ? `${s.slice(0, n)}…` : s);
  // A cut that stops inside a code fence would swallow what follows: close it.
  // Fences are matched by their own run of backticks, so a longer fence (ticketBody's, around a ``` in the text) closes as it opened.
  const cutDetails = (/** @type {string} */ s) => {
    const c = cut(s, maxDetails);
    let open = '';
    for (const [, run] of c.matchAll(/^(`{3,})/gm)) { if (!open) open = run; else if (run.length >= open.length) open = ''; }
    return open ? `${c}\n${open}` : c;
  };
  // A ticket drafted from its kind's fields ("### Label" sections) is the issue body as it stands, as a
  // GitHub issue form writes it; so is any feature request or question. A plain problem report keeps its headings.
  const drafted = !!r.details && /^### /.test(r.details);
  if (drafted || (r.type && r.type !== 'bug')) {
    L.push(redactOutline(r.details ? cutDetails(r.details) : r.title), '');
  } else {
    L.push('### What happened', redactOutline(r.title), '');
    if (r.details) L.push('### Details', redactOutline(cutDetails(r.details)), '');
  }
  // A drafted ticket's Expected is one of its fields; what was typed in the form's box goes once, under its own name.
  if (r.expected) L.push(drafted ? '### Also expected' : '### Expected', redactOutline(cut(r.expected, maxExpected)), '');
  if (withScript && r.script && !drafted) L.push('### Steps (the chat\'s tool calls; points reduced to counts)', '```', redactOutline(r.script), '```', '');
  if (r.errors?.length) {
    const shown = maxErrors > 0 ? r.errors.slice(-maxErrors) : []; // slice(-0) would keep them all
    L.push('### Errors', ...shown.map((e) => `- ${e.at.slice(11, 19)} \`${e.source}\` ${redactOutline(e.message.split('\n')[0])}${e.repeats ? ` (×${e.repeats})` : ''}`));
    if (shown.length < r.errors.length) L.push(`- …and ${r.errors.length - shown.length} earlier`);
    L.push('');
  }
  if (r.images?.length) L.push('### Images', `${r.images.length} image${r.images.length === 1 ? '' : 's'} in the report JSON (${r.images.map((i) => `${i.width}×${i.height}`).join(', ')}); attach the files to this issue to show them.`, '');
  if (r.env) L.push('### Environment', [r.app?.version && `Stemma ${r.app.version}`, r.env.browser, r.env.theme, r.env.window, r.context && `${r.context.glyph}/${r.context.master}`].filter(Boolean).join(' · '), '');
  L.push('<details><summary>stemma.report JSON</summary>', '', 'Paste the JSON copied from Stemma here.', '', '</details>');
  return L.join('\n');
}

/**
 * A prefilled github.com new-issue link, no token needed. The body shrinks
 * (older errors, then the script, then what was expected) until the whole URL
 * fits under max; the full JSON is pasted by hand.
 */
export function issueUrl(r, { repo = ISSUE_REPO, max = MAX_URL, labels = issueLabels(r).join(',') } = {}) {
  const make = (body) => `https://github.com/${repo}/issues/new?${new URLSearchParams({ title: redactOutline(r.title).slice(0, 200), labels, body })}`;
  const tries = [{}];
  for (const n of [20, 10, 5, 2, 0]) tries.push({ maxErrors: n });
  tries.push({ maxErrors: 0, withScript: false });
  for (const n of [2000, 500, 100, 0]) tries.push({ maxErrors: 0, withScript: false, maxExpected: n });
  // The details go last: they are the ticket itself.
  for (const n of [4000, 2000, 500]) tries.push({ maxErrors: 0, withScript: false, maxExpected: 0, maxDetails: n });
  for (const opts of tries) {
    const url = make(issueText(r, opts));
    if (url.length <= max) return url;
  }
  return make('The report is too long for a link. Paste the JSON copied from Stemma here.');
}

/**
 * The labels a report's issue link asks for: its own, else its kind's (src/diag/ticketKinds.json),
 * the same labels the kind's GitHub issue form gives a ticket filed by hand.
 * @param {{ type?: string, labels?: string[] }} r @returns {string[]}
 */
function issueLabels(r) {
  return r.labels?.length ? r.labels : [...(ticketKind(r.type ?? 'bug') ?? ticketKind('bug'))?.labels ?? []];
}

/** stemma-diagnostics-YYYY-MM-DD-HHMM.json, in local time. */
export function exportFileName(date = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `stemma-diagnostics-${date.getFullYear()}-${p(date.getMonth() + 1)}-${p(date.getDate())}-${p(date.getHours())}${p(date.getMinutes())}.json`;
}

/**
 * The notice's one line for a run of new errors.
 * @param {number} newErrors
 * @param {{ latest?: string, seconds?: number }} [options]
 */
export function noticeText(newErrors, { latest, seconds } = {}) {
  if (newErrors <= 1) return latest ? latest.split('\n')[0].slice(0, 120) : 'Something failed';
  return seconds ? `${newErrors} errors in ${seconds} s` : `${newErrors} errors`;
}
