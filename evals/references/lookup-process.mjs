// Reopen the same approved pilot in fresh processes for each CLI input form and stdio MCP.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MODERN_VERSIONS } from '../../src/doors/mcp.js';
import { projectWith, snapshot } from '../../test/fixtures/hostCollection.js';

const bin = fileURLToPath(new URL('../../bin/stemma.mjs', import.meta.url));
const blockNetwork = 'import {Socket} from "node:net";Socket.prototype.connect=globalThis.fetch=()=>{throw Error("offline")};';
const marker = 'DO_NOT_RECORD_796';
const command = input => 'lookupReference ' + JSON.stringify(input);

async function install(root, { pin, files }, approval) {
  const slot = pin.digest.slice(7);
  const record = join(root, 'approvals', slot + '.json');
  for (const [path, data] of [...files].map(([name, data]) => [join(root, 'packages', slot, name), data]).concat([[record, approval]])) {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, data);
  }
  return record;
}

function client(root) {
  return (args, input = '', status = 0) => {
    const reply = spawnSync(process.execPath, ['--import', 'data:text/javascript,' + encodeURIComponent(blockNetwork), bin, ...args],
      { input, encoding: 'utf8', env: { STEMMA_COLLECTIONS: root }, timeout: 60000 });
    assert.equal(reply.status, status, reply.error?.message ?? reply.stderr);
    assert.ok(!reply.stderr.includes(marker) && !reply.stdout.includes(marker));
    assert.equal(reply.stdout.at(-1), '\n');
    return reply.stdout.trimEnd().split('\n').map(line => JSON.parse(line));
  };
}

function mcp(client, folder, inputs) {
  const _meta = { 'io.modelcontextprotocol/protocolVersion': MODERN_VERSIONS[0], 'io.modelcontextprotocol/clientCapabilities': {} };
  const calls = [{ method: 'tools/list', params: { _meta } }, ...inputs.map(args => ({
    method: 'tools/call', params: { _meta, name: 'lookupReference', arguments: args },
  }))];
  const stdin = calls.map((call, id) => JSON.stringify({ jsonrpc: '2.0', id, ...call })).join('\n') + '\n';
  const [list, ...answers] = client(['mcp', folder], stdin).map((out, id) => {
    assert.equal(out.id, id);
    assert.equal(out.error, undefined);
    return out.result;
  });
  assert.equal(list.tools.find(t => t.name === 'lookupReference').annotations.readOnlyHint, true);
  return answers.map(answer => {
    assert.equal(answer.isError, false, answer.content[0].text);
    assert.equal(answer.content.length, 1);
    return JSON.parse(answer.content[0].text);
  });
}

export async function processes(base, pilot, approval, inputs, verify) {
  const root = join(base, 'collection');
  const record = await install(root, pilot, approval);
  const { folder } = await projectWith(base, pilot.pin);
  const files = await snapshot(folder);
  const run = client(root), shell = [folder, '--json'];
  const lines = inputs.map(command);
  const stdin = lines.join('\n') + '\n', script = join(base, 'read.stemma-script');
  await writeFile(script, stdin);
  const first = run([...shell, ...lines.flatMap(line => ['-e', line])]);
  for (const [door, replies] of [['-e', first], ['stdin', run(shell, stdin)], ['--script', run([...shell, '--script', script])],
    ['--ci', run([...shell, '--ci'], stdin)]]) {
    verify(door, replies.map(({ line, error, result }) => {
      assert.equal(error, undefined);
      assert.ok(!line.includes('{'));
      return result;
    }));
  }
  verify('MCP', mcp(run, folder, inputs));
  const { pin, matches } = first[0].result;
  const citation = { action: 'inspect', pin, occurrenceId: matches[0].hits[0].occurrenceId };
  const inspect = command(citation);
  const [answer] = run([...shell, '-e', inspect]);
  assert.deepEqual(answer.result, first.at(-2).result);
  assert.equal(answer.result.occurrenceId, citation.occurrenceId);
  assert.deepEqual(answer.result.pin, pin);
  assert.equal(answer.result.sourceId, matches[0].hits[0].sourceId);
  const query = { ...inputs[0], limit: 1 };
  const [{ result: { cursor } }] = run([...shell, '-e', command(query)]);
  assert.ok(cursor);
  const invalid = [command({ ...query, cursor }), command({ ...citation, occurrenceId: marker }),
    command({ ...query, [marker]: true }), 'lookupReference {' + marker];
  const failed = run([...shell, '--save'], invalid.join('\n') + '\n', 1);
  assert.equal(failed.length, invalid.length);
  assert.match(failed[0].error, /cursor/i);
  assert.ok(failed.every(line => line.error && !line.result));
  await rm(record);
  assert.ok(run([...shell, '-e', inspect], '', 1)[0].error);
  assert.deepEqual(await snapshot(folder), files);
}
