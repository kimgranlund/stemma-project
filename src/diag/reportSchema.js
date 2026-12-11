// The JSON Schema of stemma.report/1, in the subset src/core/schema.js checks
// (type, enum, const, required, properties, additionalProperties, items,
// minimum, minItems). test/diagnostics.test.js refuses any other keyword here,
// so nothing in this schema is silently ignored.

const str = { type: 'string' };
const entry = {
  type: 'object',
  required: ['id', 'at', 'source', 'level', 'message'],
  additionalProperties: false,
  properties: {
    id: str, at: str, last: str, repeats: { type: 'integer', minimum: 2 },
    source: { enum: ['page', 'worker', 'tool', 'gateway', 'render'] },
    level: { enum: ['error', 'warn'] },
    message: str, cli: str, turn: { type: 'integer', minimum: 1 }, call: { type: 'integer', minimum: 1 },
    stack: { type: 'array', items: str }, detail: str,
  },
};
const call = {
  type: 'object', required: ['cli', 'ok'], additionalProperties: false,
  properties: { cli: str, ok: { type: 'boolean' }, error: str },
};

export const reportSchema = {
  type: 'object',
  required: ['schema', 'kind', 'createdAt', 'title', 'redacted'],
  additionalProperties: false,
  properties: {
    schema: { const: 'stemma.report/1' },
    kind: { enum: ['report', 'export'] },
    createdAt: str,
    title: str,
    expected: str,
    app: { type: 'object', properties: { name: str, version: str, page: str } },
    env: { type: 'object', properties: { browser: str, theme: { enum: ['dark', 'light'] }, window: str, workers: { type: 'integer', minimum: 0 }, gateway: str } },
    context: { type: 'object', properties: { project: str, scene: str, glyph: str, master: str } },
    chat: {
      type: 'object', required: ['turns'], additionalProperties: false,
      properties: { turns: { type: 'array', items: { type: 'object', required: ['at', 'user', 'calls'], additionalProperties: false, properties: { at: str, user: str, calls: { type: 'array', items: call }, reply: str, error: str } } } },
    },
    script: str,
    ops: { type: 'array', items: str },
    errors: { type: 'array', items: entry },
    redacted: { type: 'array', items: str, minItems: 1 },
  },
};
