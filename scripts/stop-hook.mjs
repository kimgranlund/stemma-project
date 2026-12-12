#!/usr/bin/env node
// Claude Code's Stop hook (.claude/settings.json): before an agent ends its turn
// with code changed, npm run validate must pass. A failure blocks the stop
// (exit 2) and its output goes back to the agent, so the rules that the checks
// can enforce hold every time rather than when remembered (Claude Code hooks
// docs, https://code.claude.com/docs/en/hooks, checked 12 December 2026).
// A second stop in a row is let through, so a check the agent cannot fix never
// loops; the failure is still printed.

import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

let input = {};
try { input = JSON.parse(readFileSync(0, 'utf8') || '{}'); } catch { /* no input */ }

let changed = '';
try { changed = execFileSync('git', ['status', '--porcelain', '--', 'src', 'scripts', 'evals', 'test', 'gateway', 'package.json'], { encoding: 'utf8' }); } catch { process.exit(0); }
if (!changed.trim()) process.exit(0);

const r = spawnSync('npm', ['run', 'validate', '--silent'], { encoding: 'utf8' });
if (r.status === 0) process.exit(0);
process.stderr.write(`npm run validate failed. Fix this before ending the turn:\n${(r.stdout ?? '') + (r.stderr ?? '')}`.slice(0, 8000));
process.exit(input.stop_hook_active ? 0 : 2);
