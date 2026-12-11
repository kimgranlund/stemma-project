#!/usr/bin/env node
// Builds the built-in skills registry: reads src/skills/builtin/*.md, checks each
// strictly (tags are vocabulary concept ids, tools and ops exist, names don't
// clash with commands or tools, sizes fit) and writes src/skills/registry.json.
//
//   node scripts/build-skills.mjs          write the registry
//   node scripts/build-skills.mjs --check  fail if any skill has a problem or the registry is stale (npm run validate)
//
// The registry is generated and committed, so the page imports one JSON module and
// never parses Markdown for built-ins. It is not a build step: the app runs from the
// committed file, and --check keeps it in step with the sources.

import { readFileSync, writeFileSync, readdirSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { readSkill } from '../src/skills/skill.js';

const dir = fileURLToPath(new URL('../src/skills/builtin/', import.meta.url));
const out = fileURLToPath(new URL('../src/skills/registry.json', import.meta.url));
const check = process.argv.includes('--check');

const problems = [];
const skills = [];
for (const f of readdirSync(dir).filter((x) => x.endsWith('.md')).sort()) {
  const r = readSkill(readFileSync(dir + f, 'utf8'), `src/skills/builtin/${f}`, { strict: true });
  problems.push(...r.problems, ...r.warnings);
  if (r.record && !r.problems.length) skills.push(r.record);
}
const text = JSON.stringify({ generated: 'by scripts/build-skills.mjs from src/skills/builtin/*.md; do not edit by hand', skills }, null, 2) + '\n';

if (problems.length) {
  for (const p of problems) console.error(`skills: ${p}`);
  process.exit(1);
}
if (check) {
  if (!existsSync(out) || readFileSync(out, 'utf8') !== text) {
    console.error('skills: src/skills/registry.json is stale; run node scripts/build-skills.mjs');
    process.exit(1);
  }
  console.log(`skills: ${skills.length} built-in skills, registry up to date`);
} else {
  writeFileSync(out, text);
  console.log(`skills: wrote ${skills.length} built-in skills to src/skills/registry.json`);
}
