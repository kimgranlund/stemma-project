// The CLI's command names, in one list. cli.js answers these; the skills
// registry refuses a skill named like one, so "/name" in the chat box is never
// ambiguous: a command always wins.

export const COMMANDS = [
  'status', 'context', 'metrics', 'find', 'select', 'inspect', 'measure', 'anatomy', 'edit', 'propose', 'masters',
  'accept', 'commit', 'reject', 'undo', 'redo', 'history', 'check', 'render', 'help', 'describe', 'define',
  'apply', 'draw', 'save', 'projects', 'open', 'checkpoint', 'checkpoints', 'restore', 'export', 'words',
  'skill', 'skills', 'writeskill', 'scene', 'ask', 'answer',
];
