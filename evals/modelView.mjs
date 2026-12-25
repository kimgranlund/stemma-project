// What the model sees, as hashes: the system prompt (the file gateway/config.json names), the gateway config (without the other models the page may pick), the tool list (names,
// descriptions and input schemas, as the chat sends them) and the built-in skills. A recorded run
// stores these (evals/agent-run.mjs), and evals/grade-runs.mjs fails a change that alters any of
// them without a clean run recorded with the new ones (rule X10, docs/design/agent-evals.md).
//
//   node evals/modelView.mjs [root]      print the hashes for the tree at root (default: this one)
//
// grade-runs runs this file against a checkout of the base branch, so it reads every path from
// root and imports the app from there, not from beside this file.

import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const hash = (/** @type {string | Buffer} */ text) => createHash('sha256').update(text).digest('hex').slice(0, 12);

/**
 * The gateway config as a run meets it: all of it but the models the page may pick that are neither the default nor the one the run picks. The runs that
 * grade-runs.mjs reads (evals/agent-run.mjs) send no pick, so they are on the default model and say nothing of the others.
 * @param {any} config @param {string} [picked] the model of a run that picks one, as the render study does
 */
export function configSeen(config, picked) {
  const models = config.choices?.models;
  return models ? { ...config, choices: { ...config.choices, models: models.filter((/** @type {any} */ m) => m?.id === config.model || (picked && m?.id === picked)) } } : config;
}

/** The keys a run must match to count as fresh. */
export const VIEW_KEYS = ['system', 'config', 'tools', 'skills'];

/**
 * The hashes of what the model sees in the tree at root.
 * @param {string} root @param {string} [picked] the model of a run that picks one
 * @returns {Promise<{ system: string, config: string, tools: string, skills: string }>}
 */
export async function modelView(root, picked) {
  const read = (p) => readFileSync(join(root, p));
  const { registry } = await import(pathToFileURL(join(root, 'src/kernel/index.js')).href);
  const { createModelTools } = await import(pathToFileURL(join(root, 'src/tools/modelTools.js')).href);
  const dir = join(root, 'src/skills/builtin');
  const skills = existsSync(dir) ? readdirSync(dir).filter((n) => n.endsWith('.md')).sort().map((n) => `${n}\n${readFileSync(join(dir, n), 'utf8')}`).join('\n\0\n') : '';
  const config = JSON.parse(read('gateway/config.json').toString('utf8'));
  return {
    system: hash(read(join('gateway', config.systemFile ?? 'system.md'))),
    config: hash(JSON.stringify(configSeen(config, picked))),
    tools: hash(JSON.stringify(createModelTools(registry).definitions())),
    skills: hash(skills),
  };
}

/**
 * Whether a change that moves the model view from base to head lacks a fresh run: true when the
 * view changed and no run is clean (dirty false), holds at least one record, and has every key equal
 * to head's.
 * @param {Record<string, string> | null} base null when the base view could not be read
 * @param {Record<string, string>} head
 * @param {any[]} runs the run files the change adds or edits
 */
export function needsFreshRun(base, head, runs) {
  const changed = !base || VIEW_KEYS.some((k) => base[k] !== head[k]);
  if (!changed) return { changed, missing: false, keys: [] };
  const keys = base ? VIEW_KEYS.filter((k) => base[k] !== head[k]) : VIEW_KEYS;
  const fresh = runs.some((r) => r?.dirty === false && VIEW_KEYS.every((k) => r[k] === head[k]) && (r.repeats ?? []).some((rep) => rep.records?.length));
  return { changed, missing: !fresh, keys };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = resolve(process.argv[2] ?? fileURLToPath(new URL('..', import.meta.url)));
  console.log(JSON.stringify(await modelView(root)));
}
