// The model gateway: the only part of Stemma that holds the API key. It runs
// inside the local dev server (scripts/serve.mjs) and answers two routes:
//
//   GET  /api/status     { mode: 'live' | 'replay' | 'no-key', model }
//   POST /api/messages   { messages } -> the upstream event stream (text/event-stream)
//
// The page sends only the conversation. The gateway adds everything else from
// gateway/config.json and gateway/system.md: the model, the API version, betas,
// thinking, effort, fallbacks, max_tokens, the system prompt, and the tool list
// built from the operation registry (src/agent/modelTools.js). So the page can't
// choose the model, the endpoint or the tools, and the key never reaches it.
//
// Modes: live (a key from ANTHROPIC_API_KEY or the repo's .env), replay
// (--replay DIR serves recorded upstream streams in order, no key and no
// network) and record (--record DIR also saves each upstream stream).
// Design: docs/design/model-gateway.md. Ported from the stemma-prototype gateway (editor/server.py).

import { readFileSync, readdirSync, createWriteStream, mkdirSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { registry } from '../src/ops/index.js';
import { createModelTools } from '../src/agent/modelTools.js';
import * as upstream from './upstream.mjs';

export const HERE = dirname(fileURLToPath(import.meta.url));
export const REPO = dirname(HERE);

const BLOCK_TYPES = {
  user: new Set(['text', 'tool_result']),
  assistant: new Set(['text', 'thinking', 'redacted_thinking', 'tool_use', 'fallback']),
};
const LIMIT_KEYS = ['maxRequestBytes', 'maxMessages', 'maxMessageChars', 'connectTimeoutMs', 'idleTimeoutMs', 'totalTimeoutMs', 'retries'];

/** Effort levels the Messages API takes in output_config.effort. */
export const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];

export class Refused extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

/** Read and check gateway/config.json. Throws one error that lists every problem. */
export function loadConfig(path = join(HERE, 'config.json')) {
  const cfg = JSON.parse(readFileSync(path, 'utf8'));
  const errs = [];
  const need = (ok, msg) => { if (!ok) errs.push(msg); };
  need(cfg.schemaVersion === 1, 'schemaVersion must be 1');
  need(typeof cfg.model === 'string' && cfg.model, 'model must be a non-empty string');
  need(typeof cfg.anthropicVersion === 'string' && cfg.anthropicVersion, 'anthropicVersion must be a string');
  need(Array.isArray(cfg.betas) && cfg.betas.every((b) => typeof b === 'string'), 'betas must be a list of strings');
  const req = cfg.request ?? {};
  need(typeof req === 'object' && Number.isInteger(req.max_tokens), 'request.max_tokens must be an integer');
  for (const k of ['model', 'messages', 'system', 'tools', 'stream', 'temperature', 'top_p', 'top_k']) need(!(k in req), `request may not set ${k}`);
  for (const k of LIMIT_KEYS) need(Number.isInteger(cfg.limits?.[k]) && cfg.limits[k] >= 0, `limits.${k} must be a non-negative integer`);
  need(typeof cfg.systemFile === 'string' && existsSync(join(dirname(path), cfg.systemFile ?? '')), 'systemFile must name an existing file');
  for (const k of ['endpoint', 'baseUrl', 'url']) need(!(k in cfg), `${k} is not configurable: the endpoint is pinned in gateway/upstream.mjs`);
  if (errs.length) throw new Error(`gateway/config.json: ${errs.join('; ')}`);
  return { ...cfg, system: readFileSync(join(dirname(path), cfg.systemFile), 'utf8') };
}

/** null if the page's conversation is acceptable, else what is wrong with it. */
export function checkMessages(messages, limits) {
  if (!Array.isArray(messages) || messages.length === 0) return 'messages must be a non-empty list';
  if (messages.length > limits.maxMessages) return `This chat has reached ${limits.maxMessages} messages. Start a new one.`;
  if (messages[0]?.role !== 'user') return 'The first message must be from the user.';
  if (messages.at(-1)?.role !== 'user') return 'The last message must be from the user.';
  for (const [i, m] of messages.entries()) {
    if (!m || typeof m !== 'object' || !BLOCK_TYPES[m.role]) return `messages[${i}].role must be user or assistant`;
    const extra = Object.keys(m).filter((k) => k !== 'role' && k !== 'content');
    if (extra.length) return `messages[${i}] may only have role and content`;
    if (typeof m.content === 'string') {
      if (m.role === 'user' && m.content.length > limits.maxMessageChars) return `A message is ${m.content.length} characters; the limit is ${limits.maxMessageChars}.`;
      continue;
    }
    if (!Array.isArray(m.content) || m.content.length === 0) return `messages[${i}].content must be text or a list of blocks`;
    for (const b of m.content) {
      if (!b || !BLOCK_TYPES[m.role].has(b.type)) return `messages[${i}] may not hold a ${b?.type} block`;
      if (b.type === 'text' && m.role === 'user' && String(b.text ?? '').length > limits.maxMessageChars) return `A message is longer than ${limits.maxMessageChars} characters.`;
    }
  }
  return null;
}

export function createGateway(cfg, {
  key = null, workspace = null, replay = null, record = null, effort = null,
  endpoint = upstream.ENDPOINT, fetchImpl = globalThis.fetch, sleep, log = (m) => console.error(m),
} = {}) {
  const tools = createModelTools(registry).definitions();
  const replayFiles = replay ? readdirSync(replay).filter((f) => f.endsWith('.sse')).sort().map((f) => join(replay, f)) : null;
  if (record) mkdirSync(record, { recursive: true });
  let replayed = 0, calls = 0;
  const mode = replayFiles ? 'replay' : key ? 'live' : 'no-key';

  // An in-process override of output_config.effort (the eval runner compares efforts); the page can't set it.
  if (effort != null && !EFFORTS.includes(effort)) throw new Error(`effort is one of ${EFFORTS.join(', ')}, not ${JSON.stringify(effort)}`);
  const request = effort == null ? cfg.request : { ...cfg.request, output_config: { ...(cfg.request.output_config ?? {}), effort } };

  function body(messages) {
    return { model: cfg.model, stream: true, system: cfg.system, tools, tool_choice: { type: 'auto' }, messages, ...request };
  }

  function status() {
    return { mode, model: cfg.model, effort: request.output_config?.effort ?? null, tools: tools.map((t) => t.name), ...(replayFiles ? { turnsLeft: replayFiles.length - replayed } : {}) };
  }

  /**
   * Answer one POST /api/messages. reqBody is the parsed JSON; res is a Node
   * ServerResponse. Errors before the stream starts are JSON with a status;
   * an error after it starts ends the stream with an SSE error event.
   */
  async function messages(reqBody, res, { signal } = {}) {
    const lim = cfg.limits;
    if (!reqBody || typeof reqBody !== 'object' || Array.isArray(reqBody)) throw new Refused(400, 'The body must be a JSON object.');
    const extra = Object.keys(reqBody).filter((k) => k !== 'messages');
    if (extra.length) throw new Refused(400, `The page sends only messages; the gateway sets ${extra.join(', ')}.`);
    const problem = checkMessages(reqBody.messages, lim);
    if (problem) throw new Refused(problem.startsWith('This chat') ? 409 : 400, problem);

    if (replayFiles) {
      if (replayed >= replayFiles.length) throw new Refused(409, 'The recording has no more turns. Restart the gateway to replay it again.');
      const data = readFileSync(replayFiles[replayed++]);
      res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store' });
      res.end(data);
      return;
    }
    if (!key) throw new Refused(503, 'No API key. Put ANTHROPIC_API_KEY in the environment or in the repo\'s .env (git-ignored), or start the gateway with --replay DIR.');

    let upstreamRes;
    try {
      upstreamRes = await upstream.open(body(reqBody.messages), key, {
        version: cfg.anthropicVersion, betas: cfg.betas, workspace, endpoint, retries: lim.retries,
        connectTimeoutMs: lim.connectTimeoutMs, signal, fetchImpl, ...(sleep ? { sleep } : {}),
      });
    } catch (err) {
      if (signal?.aborted) return;
      throw new Refused(502, err.message);
    }
    calls++;
    const file = record ? createWriteStream(join(record, `upstream-${String(calls).padStart(3, '0')}.sse`)) : null;
    res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store' });
    const started = Date.now();
    const reader = upstreamRes.body.getReader();
    try {
      for (;;) {
        let timer;
        const idle = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`No data from the API for ${lim.idleTimeoutMs / 1000} s.`)), lim.idleTimeoutMs); });
        let chunk;
        try { chunk = await Promise.race([reader.read(), idle]); } finally { clearTimeout(timer); }
        if (chunk.done) break;
        if (Date.now() - started > lim.totalTimeoutMs) throw new Error(`The answer took longer than ${lim.totalTimeoutMs / 1000} s.`);
        file?.write(chunk.value);
        if (!res.write(chunk.value)) await new Promise((r) => res.once('drain', r));
      }
    } catch (err) {
      if (!signal?.aborted) {
        const message = upstream.redact(err?.message ?? err, [key, workspace]);
        log(`stream stopped: ${message}`);
        res.write(`event: error\ndata: ${JSON.stringify({ type: 'error', error: { type: 'gateway_error', message } })}\n\n`);
      }
      reader.cancel().catch(() => {});
    } finally {
      file?.end();
      res.end();
    }
  }

  return { status, messages, body, mode };
}

/**
 * The /api/* routes for the dev server. allowedHosts are the Host values the
 * server answers to (127.0.0.1:PORT, localhost:PORT); a POST must also come
 * from one of those origins, so another site in the browser can't spend the key.
 */
export function apiHandler(gw, { allowedHosts, maxRequestBytes }) {
  const json = (res, status, obj) => {
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
    res.end(JSON.stringify(obj) + '\n');
  };
  return async function handle(req, res) {
    const path = new URL(req.url, 'http://x').pathname;
    if (req.method === 'GET' && path === '/api/status') return json(res, 200, gw.status());
    if (path !== '/api/messages') return json(res, 404, { error: 'Not found.' });
    if (req.method !== 'POST') return json(res, 405, { error: 'Use POST.' });
    const origin = req.headers.origin;
    if (origin !== undefined && !allowedHosts().some((h) => origin === `http://${h}`)) return json(res, 403, { error: 'Wrong Origin.' });
    if ((req.headers['content-type'] ?? '').split(';')[0].trim() !== 'application/json') return json(res, 415, { error: 'Send Content-Type: application/json.' });
    const declared = Number(req.headers['content-length']);
    if (declared > maxRequestBytes) return json(res, 413, { error: `The request is ${declared} bytes; the limit is ${maxRequestBytes}.` });
    const chunks = [];
    let size = 0;
    for await (const c of req) {
      size += c.length;
      if (size > maxRequestBytes) return json(res, 413, { error: `The request is over ${maxRequestBytes} bytes.` });
      chunks.push(c);
    }
    let body;
    try { body = JSON.parse(Buffer.concat(chunks).toString('utf8') || 'null'); } catch { return json(res, 400, { error: 'The body is not JSON.' }); }
    const ac = new AbortController();
    res.on('close', () => { if (!res.writableFinished) ac.abort(); });
    try {
      await gw.messages(body, res, { signal: ac.signal });
    } catch (err) {
      if (res.headersSent) { res.end(); return; }
      json(res, err instanceof Refused ? err.status : 500, { error: err instanceof Refused ? err.message : 'The gateway failed.' });
      if (!(err instanceof Refused)) console.error(err);
    }
  };
}
