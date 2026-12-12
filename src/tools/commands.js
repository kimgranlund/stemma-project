// The CLI's command names, generated from cli.js's command table (scripts/build-registries.mjs) and spelled as the model tools are (the CLI reads them in any case). cli.js answers these; the skills
// registry refuses a skill named like one, so "/name" in the chat box is never
// ambiguous: a command always wins.

import { COMMANDS } from './commands.generated.js';

export { COMMANDS };

const LOWER = new Set(COMMANDS.map((c) => c.toLowerCase()));

/** True when name is a command, in any case: the CLI reads writeSkill and writeskill alike. */
export function isCommand(name) {
  return LOWER.has(String(name).toLowerCase());
}
