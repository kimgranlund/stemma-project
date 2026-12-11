// The built-in skills (src/skills/registry.json, generated from
// src/skills/builtin/*.md by scripts/build-skills.mjs) and the skill set helpers.

import registryFile from './registry.json' with { type: 'json' };
import { createSkillSet } from './skill.js';

export * from './skill.js';
export const BUILTIN_SKILLS = registryFile.skills;

/** The built-ins with the project's skills (.stemma/skills/*.md) laid over them. */
export function skillsFor({ project = [], words = null } = {}) {
  return createSkillSet({ builtins: BUILTIN_SKILLS, project, words });
}
