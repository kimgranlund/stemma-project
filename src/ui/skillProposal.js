// The body of a skill proposal, shared by the chat's decision card and the
// Decisions tab: what the person approves, shown before they click. The
// description and the tools are what every later request sees, so they are
// never collapsed; the full text is one click away, and an update opens on its diff.

const ACTION = { create: 'New skill', update: 'Change skill', delete: 'Delete skill' };

export function skillProposalHtml(p, esc) {
  const r = p.record;
  const facts = r ? [
    `<div class="small"><b>${esc(r.description)}</b></div>`,
    `<div class="muted small">Tools: ${esc(r.tools.join(', '))}${r.ops.length ? ` · edit may use: ${esc(r.ops.join(', '))}` : ''} · ${esc(r.effect)}</div>`,
    `<div class="muted small">Tags: ${esc(r.tags.join(', '))}${r.triggers?.length ? ` · use when: ${esc(r.triggers.join(', '))}` : ''}${r.scope ? ` · for ${esc(r.scope)}` : ''}</div>`,
  ] : [];
  const replaces = p.replaces === 'built-in' && p.action === 'update' ? ' (a project copy over the built-in)' : '';
  const text = p.action === 'update'
    ? `<details class="skill-text" open><summary class="small">Changes (+${p.lines.added} −${p.lines.removed} lines)</summary><pre>${esc(p.diff)}</pre></details>`
    : p.action === 'create'
      ? `<details class="skill-text"><summary class="small">The file, ${p.lines.added} lines</summary><pre>${esc(p.text)}</pre></details>`
      : `<details class="skill-text"><summary class="small">The file being deleted</summary><pre>${esc(p.before ?? '')}</pre></details>`;
  return [
    `<div class="muted small">${p.id} · ${ACTION[p.action]} <code>${esc(p.name)}</code>${replaces} · ${esc(p.path)}</div>`,
    ...facts,
    ...(p.notes ?? []).map((n) => `<div class="warn small">${esc(n)}</div>`),
    text,
    '<div class="muted small">Saving also saves the font.</div>',
  ].join('\n');
}

export const skillButtonLabel = (p) => (p.action === 'delete' ? 'Delete skill' : 'Save skill');
