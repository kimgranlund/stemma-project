// The prototype snapshot warning (scripts/kb-coverage.mjs, issue #420): a sibling stemma-prototype
// checkout that has moved past the snapshot's commit is reported, and one that cannot tell says so.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { snapshotState, snapshotWarning } from '../scripts/kb-coverage.mjs';

const git = (dir, ...args) => spawnSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' });
const commit = (dir, msg) => { writeFileSync(join(dir, 'f.txt'), msg); git(dir, 'add', '.'); git(dir, 'commit', '-qm', msg); return git(dir, 'rev-parse', 'HEAD').stdout.trim(); };

test('a checkout at, past, beside or without the snapshot commit', () => {
  const dir = mkdtempSync(join(tmpdir(), 'stemma-proto-'));
  try {
    assert.equal(snapshotState(dir, 'abc').state, 'absent');
    git(dir, 'init', '-q');
    const first = commit(dir, 'one');
    assert.equal(snapshotState(dir, first).state, 'current');
    assert.equal(snapshotWarning(snapshotState(dir, first), first), null);
    commit(dir, 'two');
    const newer = snapshotState(dir, first);
    assert.equal(newer.state, 'newer');
    assert.match(snapshotWarning(newer, first) ?? '', /newer than the snapshot's/);
    git(dir, 'checkout', '-q', '--orphan', 'other');
    commit(dir, 'three');
    assert.equal(snapshotState(dir, first).state, 'diverged');
    const missing = snapshotState(dir, '0123456789abcdef0123456789abcdef01234567');
    assert.equal(missing.state, 'unknown');
    assert.match(snapshotWarning(missing, '0123456789abcdef0123456789abcdef01234567') ?? '', /cannot tell/);
  } finally { rmSync(dir, { recursive: true }); }
});
