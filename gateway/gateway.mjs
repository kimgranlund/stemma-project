// The model gateway: the only part of Stemma that holds the API key. It runs
// inside the local dev server (scripts/serve.mjs) and answers two routes:
//
//   GET  /api/status     { mode: 'live' | 'replay' | 'no-key', model, effort, choices }
//   POST /api/messages   { messages, model?, effort? } -> the upstream event stream (text/event-stream)
//
// The page sends the conversation and, optionally, a model and an effort picked
// from the allow-list in gateway/config.json (choices); anything else is refused.
// The gateway adds everything else from gateway/config.json and gateway/system.md:
// the API version, betas, thinking, fallbacks, max_tokens, the system prompt, and
// the tool list built from the operation registry (src/tools/modelTools.js). So
// the page can't name a model or effort outside the list, the endpoint or the
// tools, and the key never reaches it.
//
// Modes: live (a key from ANTHROPIC_API_KEY or the repo's .env), replay
// (--replay DIR serves recorded upstream streams in order, no key and no
// network) and record (--record DIR also saves each upstream stream).
// Design: docs/design/model-gateway.md. Ported from the stemma-prototype gateway (editor/server.py).

import { readFileSync, readdirSync, createWriteStream, mkdirSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { registry } from '../src/kernel/index.js';
import { createModelTools } from '../src/tools/modelTools.js';
import * as upstream from './upstream.mjs';

export const HERE = dirname(fileURLToPath(import.meta.url));
export const REPO = dirname(HERE);

const BLOCK_TYPES = {
  user: new Set(['text', 'tool_result', 'image']),
  assistant: new Set(['text', 'thinking', 'redacted_thinking', 'tool_use', 'fallback']),
};
const LIMIT_KEYS = ['maxRequestBytes', 'maxMessages', 'maxMessageChars', 'maxImages', 'maxToolImages', 'maxImageBase64Chars', 'maxTextBytes', 'connectTimeoutMs', 'idleTimeoutMs', 'totalTimeoutMs', 'retries'];

/**
 * The image media types the Messages API reads (platform.claude.com/docs/en/build-with-claude/vision,
 * checked 12 December 2026). Only base64 sources: a url source would have the API fetch a page's choice of address.
 */
export const IMAGE_MEDIA_TYPES = ['image/jpeg', 'image/png', 'image/gif', 'image/webp'];
const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;

/** null if one image block is acceptable, else what is wrong. limits.maxImageBase64Chars counts base64 characters. */
function checkImage(b, limits) {
  const src = b.source;
  if (!src || typeof src !== 'object' || src.type !== 'base64') return 'An image must be sent as base64 data.';
  const extra = Object.keys(b).filter((k) => k !== 'type' && k !== 'source');
  if (extra.length) return `An image block may only have type and source, not ${extra.join(', ')}.`;
  const extraSrc = Object.keys(src).filter((k) => !['type', 'media_type', 'data'].includes(k));
  if (extraSrc.length) return `An image's source may only have type, media_type and data, not ${extraSrc.join(', ')}.`;
  if (!IMAGE_MEDIA_TYPES.includes(src.media_type)) return `An image must be one of ${IMAGE_MEDIA_TYPES.join(', ')}, not ${src.media_type}.`;
  if (typeof src.data !== 'string' || !src.data || src.data.length % 4 !== 0 || !BASE64.test(src.data)) return 'An image\'s data must be base64 with no line breaks.';
  if (src.data.length > limits.maxImageBase64Chars) return `An image is ${src.data.length} characters of base64; the limit is ${limits.maxImageBase64Chars}. Send a smaller image.`;
  return null;
}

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
  const never = upstream.notOnAKey({ model: cfg.model, fallbacks: req.fallbacks });
  need(!never, `${never} never runs on an API key`);
  for (const k of LIMIT_KEYS) need(Number.isInteger(cfg.limits?.[k]) && cfg.limits[k] >= 0, `limits.${k} must be a non-negative integer`);
  need(typeof cfg.systemFile === 'string' && existsSync(join(dirname(path), cfg.systemFile ?? '')), 'systemFile must name an existing file');
  for (const k of ['endpoint', 'baseUrl', 'url']) need(!(k in cfg), `${k} is not configurable: the endpoint is pinned in gateway/upstream.mjs`);
  checkChoices(cfg, need);
  if (errs.length) throw new Error(`gateway/config.json: ${errs.join('; ')}`);
  return { ...cfg, system: readFileSync(join(dirname(path), cfg.systemFile), 'utf8') };
}

/**
 * The page's pickers choose from cfg.choices: models [{ id, label, request? }] and
 * efforts. A model's request holds the settings it needs instead of the shared
 * ones (a null value leaves the key out); it may set only MODEL_REQUEST_KEYS. The defaults, cfg.model and
 * request.output_config.effort, must be on the lists.
 */
/** What one model may set instead of the shared request: how it thinks and whether it falls back. */
export const MODEL_REQUEST_KEYS = ['thinking', 'fallbacks'];

function checkChoices(cfg, need) {
  const ch = cfg.choices;
  if (!ch || typeof ch !== 'object') return need(false, 'choices must list models and efforts');
  const models = Array.isArray(ch.models) ? ch.models : [];
  need(models.length > 0, 'choices.models must be a non-empty list');
  for (const [i, m] of models.entries()) {
    need(m && typeof m.id === 'string' && /^claude-[a-z0-9-]+$/.test(m.id), `choices.models[${i}].id must be a Claude model id`);
    need(typeof m?.label === 'string' && m.label, `choices.models[${i}].label must be a string`);
    need(m?.request === undefined || (typeof m.request === 'object' && m.request && !Array.isArray(m.request)), `choices.models[${i}].request must be an object`);
    const never = upstream.notOnAKey({ model: m?.id, fallbacks: m?.request?.fallbacks });
    need(!never, `choices.models[${i}] names ${never}, which never runs on an API key`);
    for (const k of Object.keys(m?.request ?? {})) need(MODEL_REQUEST_KEYS.includes(k), `choices.models[${i}].request may set only ${MODEL_REQUEST_KEYS.join(' and ')}, not ${k}`);
  }
  need(new Set(models.map((m) => m?.id)).size === models.length, 'choices.models has a model twice');
  need(models.some((m) => m?.id === cfg.model), `the default model ${cfg.model} must be in choices.models`);
  const efforts = Array.isArray(ch.efforts) ? ch.efforts : [];
  need(efforts.length > 0 && efforts.every((e) => EFFORTS.includes(e)), `choices.efforts must list some of ${EFFORTS.join(', ')}`);
  const def = cfg.request?.output_config?.effort;
  need(def === undefined || efforts.includes(def), `the default effort ${def} must be in choices.efforts`);
}

/** The request settings for one model: the shared ones with the model's own on top (null removes a key). */
function requestFor(cfg, model) {
  const own = cfg.choices.models.find((m) => m.id === model)?.request ?? {};
  const out = { ...cfg.request };
  for (const [k, v] of Object.entries(own)) { if (v === null) delete out[k]; else out[k] = v; }
  return out;
}

/** null if the page's conversation is acceptable, else what is wrong with it. */
export function checkMessages(messages, limits) {
  if (!Array.isArray(messages) || messages.length === 0) return 'messages must be a non-empty list';
  if (messages.length > limits.maxMessages) return `This chat has reached ${limits.maxMessages} messages. Start a new one.`;
  if (messages[0]?.role !== 'user') return 'The first message must be from the user.';
  if (messages.at(-1)?.role !== 'user') return 'The last message must be from the user.';
  let images = 0, toolImages = 0, imageChars = 0;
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
      if (b.type === 'image') {
        const bad = checkImage(b, limits);
        if (bad) return `messages[${i}]: ${bad}`;
        // Every image is sent again on every call, and above 20 the API tightens its per-image size limit.
        if (++images > limits.maxImages) return `This chat holds more than ${limits.maxImages} images. Start a new one.`;
      }
      if (b.type === 'image') imageChars += b.source.data.length;
      // The page's tools answer in text, and reference compare adds a diff image (base64 PNG,
      // checked like any other); anything else in a result (a document with a url) is refused.
      if (b.type === 'tool_result' && b.content !== undefined && typeof b.content !== 'string') {
        if (!Array.isArray(b.content) || !b.content.every((c) => (c?.type === 'text' && typeof c.text === 'string') || c?.type === 'image')) return `messages[${i}]: a tool result holds text and images only.`;
        for (const c of b.content) {
          if (c.type !== 'image') continue;
          const bad = checkImage(c, limits);
          if (bad) return `messages[${i}]: ${bad}`;
          // Counted apart from the person's images: the chat drops older diff images between requests and caps them within one
          // (src/agent/images.js trimToolImages and capToolImages), so a chat at the person's 20 still has room for them.
          if (++toolImages > limits.maxToolImages) return `A request holds more than ${limits.maxToolImages} images from tools; the page keeps only the newest.`;
          imageChars += c.source.data.length;
        }
      }
    }
  }
  // Everything but the images' data keeps the 2 MB budget the gateway had before images.
  const words = JSON.stringify(messages).length - imageChars;
  if (words > limits.maxTextBytes) return `This chat has ${words} characters besides its images; the limit is ${limits.maxTextBytes}. Start a new one.`;
  return null;
}

export function createGateway(cfg, {
  key = null, workspace = null, replay = null, record = null, effort = null,
  endpoint = upstream.ENDPOINT, fetchImpl = globalThis.fetch, sleep, log = (m) => console.error(m),
} = {}) {
  const tools = createModelTools(registry).definitions();
  const replayFiles = replay ? readdirSync(replay).filter((f) => f.endsWith('.sse')).sort().map((f) => join(replay, f)) : null;
  // A replay answers with its recording's model, whatever the config names now.
  const statusModel = replayFiles ? (replayFiles.length ? upstream.recordedModel(readFileSync(replayFiles[0], 'utf8')) : null) ?? 'recorded' : cfg.model;
  if (record) mkdirSync(record, { recursive: true });
  let replayed = 0, calls = 0;
  const mode = replayFiles ? 'replay' : key ? 'live' : 'no-key';

  // An in-process override of the default effort (the eval runner compares efforts). It may be any
  // API effort; the page may pick only from choices.efforts, and a pick wins over this default.
  if (effort != null && !EFFORTS.includes(effort)) throw new Error(`effort is one of ${EFFORTS.join(', ')}, not ${JSON.stringify(effort)}`);
  const defaultEffort = effort ?? cfg.request.output_config?.effort ?? null;
  const choices = {
    models: cfg.choices.models.map(({ id, label }) => ({ id, label })),
    efforts: [...cfg.choices.efforts],
  };

  /** The upstream body. pick is the page's { model, effort }, already checked by checkPick. */
  function body(messages, pick = {}) {
    const model = pick.model ?? cfg.model;
    const req = requestFor(cfg, model);
    const eff = pick.effort ?? defaultEffort;
    if (eff != null) req.output_config = { ...(req.output_config ?? {}), effort: eff };
    // The request's own cache_control marks the last message, whose entry only the same conversation finds again. This
    // second mark ends an entry at the tools and the system prompt, the same in every conversation, so all share it
    // (platform.claude.com/docs/en/build-with-claude/prompt-caching, checked 22 December 2026). The text is unchanged.
    const system = [{ type: 'text', text: cfg.system, ...(req.cache_control ? { cache_control: req.cache_control } : {}) }];
    return { model, stream: true, system, tools, tool_choice: { type: 'auto' }, messages, ...req };
  }

  /** null if the page's model and effort are on the allow-list, else what is wrong. */
  function checkPick({ model, effort: eff }) {
    if (model !== undefined && !choices.models.some((m) => m.id === model)) return `The model must be one of ${choices.models.map((m) => m.id).join(', ')}.`;
    if (eff !== undefined && !choices.efforts.includes(eff)) return `The effort must be one of ${choices.efforts.join(', ')}.`;
    return null;
  }

  function status() {
    return { mode, model: statusModel, effort: defaultEffort, choices, tools: tools.map((t) => t.name), ...(replayFiles ? { turnsLeft: replayFiles.length - replayed } : {}) };
  }

  /**
   * Answer one POST /api/messages. reqBody is the parsed JSON; res is a Node
   * ServerResponse. Errors before the stream starts are JSON with a status;
   * an error after it starts ends the stream with an SSE error event.
   */
  async function messages(reqBody, res, { signal } = {}) {
    const lim = cfg.limits;
    if (!reqBody || typeof reqBody !== 'object' || Array.isArray(reqBody)) throw new Refused(400, 'The body must be a JSON object.');
    const extra = Object.keys(reqBody).filter((k) => !['messages', 'model', 'effort'].includes(k));
    if (extra.length) throw new Refused(400, `The page sends only messages, a model and an effort; the gateway sets ${extra.join(', ')}.`);
    const badPick = checkPick(reqBody);
    if (badPick) throw new Refused(400, badPick);
    const problem = checkMessages(reqBody.messages, lim);
    if (problem) throw new Refused(problem.startsWith('This chat') ? 409 : 400, problem);
    const pick = { model: reqBody.model, effort: reqBody.effort };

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
      upstreamRes = await upstream.open(body(reqBody.messages, pick), key, {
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

  return { status, messages, body, checkPick, mode };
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
