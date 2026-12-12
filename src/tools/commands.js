// The CLI's command names, in one list, spelled as the model tools are (the CLI reads them in any case). cli.js answers these; the skills
// registry refuses a skill named like one, so "/name" in the chat box is never
// ambiguous: a command always wins.

export const COMMANDS = [
  'status', 'context', 'metrics', 'uses', 'kerning', 'spacing', 'interpolate', 'landmarks', 'find', 'select', 'inspect', 'measure', 'anatomy', 'edit', 'propose', 'masters',
  'accept', 'commit', 'reject', 'undo', 'redo', 'history', 'check', 'render', 'help', 'describe', 'define',
  'apply', 'draw', 'project', 'save', 'projects', 'open', 'new', 'checkpoint', 'checkpoints', 'restore', 'export', 'words',
  'skill', 'skills', 'writeSkill', 'scene', 'gap', 'ask', 'answer', 'cuts', 'tune', 'recipes', 'sample', 'derive',
];

const LOWER = new Set(COMMANDS.map((c) => c.toLowerCase()));

/** True when name is a command, in any case: the CLI reads writeSkill and writeskill alike. */
export function isCommand(name) {
  return LOWER.has(String(name).toLowerCase());
}
