// Rule X9's changed-paths report (scripts/shared-paths.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sharedReport } from '../scripts/shared-paths.mjs';

test('a contract change with tests and docs is fine; with other code it is reported', () => {
  assert.deepEqual(sharedReport(['src/core/model.js', 'test/model.test.js', 'docs/design/x.md', 'src/core/INDEX.md']), { shared: ['src/core/model.js'], other: [] });
  assert.deepEqual(sharedReport(['src/vocab/schemes/anatomy.json', 'src/ui/panels/layers.js']), { shared: ['src/vocab/schemes/anatomy.json'], other: ['src/ui/panels/layers.js'] });
  assert.deepEqual(sharedReport(['src/ui/panels/layers.js']).shared, []);
  assert.deepEqual(sharedReport(['src/ops/module.json', 'src/ops/path.js']).other, ['src/ops/path.js']);
});

test('the root entry files and a folder CONTEXT.md go alongside a contract change, as INDEX.md does', () => {
  assert.deepEqual(sharedReport(['src/core/model.js', 'AGENTS.md', 'CLAUDE.md', 'src/core/CONTEXT.md']), { shared: ['src/core/model.js'], other: [] });
  assert.deepEqual(sharedReport(['src/core/CONTEXT.md']).shared, []);
});
