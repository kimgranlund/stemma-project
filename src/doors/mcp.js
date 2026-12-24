// The MCP door: Stemma's model tools offered to any MCP host (Claude Code, Claude Desktop, an IDE) as a
// JSON-RPC handler with no transport and no dependency (docs/design/agent-tool-api.md, "Doors"). The
// binary wires it to stdin and stdout (`stemma mcp Font.stemma`); a test calls handle() directly.
//
//   const server = createMcpServer({ session, tools });
//   await server.handle({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: { _meta: { … } } })
//     -> { jsonrpc: '2.0', id: 1, result: { resultType: 'complete', tools: [...] } }
//
// Every call runs through tools.dispatch as the mcp caller, so the caller policy (src/core/policy.js)
// holds an MCP client's edits and exports as proposals the designer accepts; this file decides nothing.
// extraTools are tools only an MCP host gets, beside the model tools and never in the chat's list (picture,
// src/doors/pictureTool.js: a PNG of a glyph). They do not go through dispatch, so each must be
// read-only: one with any other effect is refused when the server is made.
// Calls run one at a time, in the order they arrive: the held mark compares the open proposals before and
// after a call, and the session is one font.
//
// Both eras of the protocol are served. Modern (2026-07-28): every request carries its version in
// _meta["io.modelcontextprotocol/protocolVersion"], there is no handshake, and server/discover says what
// the server is. Legacy (2025-11-25 and earlier): initialize, then notifications/initialized. Sources,
// checked 15 December 2026: https://modelcontextprotocol.io/specification/2026-07-28/basic/versioning,
// …/server/discover, …/server/tools, …/server/utilities/caching (a complete server/discover and tools/list
// result MUST carry ttlMs, >= 0, and cacheScope, "public" or "private"; SEP-2549), …/basic (a request
// id is a string or an integer and MUST NOT be null; servers SHOULD put io.modelcontextprotocol/serverInfo
// in every result's _meta; protocolVersion and clientCapabilities are required in every request's _meta, and a
// request missing one is malformed, refused with -32602), and …/changelog (major change 5: ping is removed;
// SEP-2575). This server relies on no client capability, so it never answers -32021
// (MissingRequiredClientCapability); it checks only that the field is there and is an object.

import { VERSION } from '../core/version.js';

/** The modern revisions served, newest first. */
export const MODERN_VERSIONS = Object.freeze(['2026-07-28']);
/** The legacy (initialize) revisions served, newest first. */
export const LEGACY_VERSIONS = Object.freeze(['2025-11-25', '2025-06-18', '2025-03-26']);

const VERSION_KEY = 'io.modelcontextprotocol/protocolVersion';
const SERVER_INFO_KEY = 'io.modelcontextprotocol/serverInfo';
const CAPABILITIES_KEY = 'io.modelcontextprotocol/clientCapabilities';
/**
 * The per-request protocol fields of 2026-07-28 (basic, "Per-request protocol fields", checked 15 December
 * 2026). Any one of them in _meta says the client speaks that revision, so a request carrying one without a
 * string protocolVersion is malformed (-32602), not legacy. Other io.modelcontextprotocol/* keys are not
 * sniffed: an official extension may define them in either era (#387).
 */
const MODERN_KEYS = Object.freeze([VERSION_KEY, CAPABILITIES_KEY, 'io.modelcontextprotocol/clientInfo', 'io.modelcontextprotocol/logLevel']);

/** Marks a line that is not JSON. */
const PARSE_ERROR = Symbol('parse error');

/**
 * The caching hints on a modern server/discover and tools/list: this process's tool list and identity never
 * change while it runs and are the same for every caller, so an hour, shared.
 */
export const CACHE_HINTS = Object.freeze({ ttlMs: 3_600_000, cacheScope: 'public' });

/** JSON-RPC and MCP error codes this door answers with. */
const ERR = Object.freeze({ parse: -32700, request: -32600, method: -32601, params: -32602, internal: -32603, version: -32022 });

const INSTRUCTIONS = [
  'Stemma is a type design editor. These tools work on one font project, the folder this server opened.',
  'Things are addressed by stable id (n/Light/p1/n4) or by selector (find), never by point index; describe explains any op, tool or word.',
  'Every edit you make comes back as a proposal ($p1, $p2…) that the designer accepts in Stemma; you may reject your own. Exports are proposals too.',
  'project with action save writes the folder, open proposals and exports included, so the designer can review and accept them.',
  'If the folder changed on disk meanwhile (the designer accepted and saved), save reads it again: the answer says what changed and gives your open proposals their new handles.',
].join(' ');

/**
 * MCP tool annotations from a tool's effect, as Stemma states it. Hosts treat them as hints only.
 * @param {string | undefined} effect
 * @param {boolean} [writes] the tool keeps something though its effect is read-only (tools.writes)
 */
export function annotationsOf(effect, writes = false) {
  const readOnly = effect === 'read-only' && !writes;
  return { readOnlyHint: readOnly, destructiveHint: effect === 'changes the font', idempotentHint: readOnly, openWorldHint: false };
}

/**
 * A Messages API result (dispatch's content: text, or text and image blocks) as MCP content.
 * @param {unknown} content
 */
export function mcpContent(content) {
  if (typeof content === 'string') return [{ type: 'text', text: content }];
  if (!Array.isArray(content)) return [{ type: 'text', text: JSON.stringify(content ?? null) }];
  return content.map((/** @type {any} */ b) => (b?.type === 'image' && b.source?.type === 'base64'
    ? { type: 'image', data: b.source.data, mimeType: b.source.media_type }
    : { type: 'text', text: typeof b?.text === 'string' ? b.text : JSON.stringify(b) }));
}

/**
 * A tool offered to MCP hosts only. run answers with Messages API content (a string, or text and image
 * blocks), which mcpContent maps; a throw is a tool execution error.
 * needs: the surface capabilities it cannot run without (src/surfaces/); the tool itself refuses a call
 * on a surface that lacks one, so the refusal holds whoever calls it.
 * @typedef {{ name: string, description: string, inputSchema: object, effect: 'read-only', needs?: readonly string[], run: (session: any, input: any) => Promise<unknown> }} ExtraTool
 */

/**
 * The handler. session: a Stemma session (src/agent/session.js) with a project attached; tools: the
 * model tool table (createModelTools). name and version name the server in discover and initialize.
 * extraTools: read-only tools for MCP hosts only (ExtraTool), listed after the model tools.
 * notices: takes what the client has not been told yet, such as the problems found on opening the font; each goes
 * out as a text block after a tool's own result. A tool result is what a client hands its model
 * (https://modelcontextprotocol.io/specification/2026-07-28/server/tools, "Message Flow", checked 22 December 2026).
 * instructions would not do: a modern client need not ask for server/discover, the answer is cached as the same for
 * every caller, a legacy client MAY leave it out of the prompt, and a font's own text does not belong there.
 * @param {{ session: any, tools: { names: () => string[], definitions: (o?: { eagerInputStreaming?: boolean }) => { name: string, description: string, input_schema: object }[], effect: (n: string) => string | undefined, writes: (n: string) => boolean, chatOnly: (n: string) => boolean, dispatch: (session: any, name: string, input: any, o?: { by?: string }) => Promise<{ isError: boolean, content: unknown, cli: string | null }> }, name?: string, version?: string, log?: (line: string) => void, extraTools?: ExtraTool[], notices?: () => string[] }} options
 */
export function createMcpServer({ session, tools, name = 'stemma', version = VERSION, log = () => {}, extraTools = [], notices = () => [] }) {
  /** The legacy revision an initialize agreed, for this process; null until one does. */
  let legacy = null;
  let queue = Promise.resolve();
  const serverInfo = { name, title: 'Stemma', version };
  // A tool of the chat's alone is left out, so a call of it is a call of an unknown tool.
  const toolList = tools.definitions({ eagerInputStreaming: false }).filter((d) => !tools.chatOnly(d.name)).map((d) => ({
    name: d.name,
    description: d.description,
    inputSchema: d.input_schema,
    annotations: annotationsOf(tools.effect(d.name), tools.writes(d.name)),
  }));
  const known = new Set(toolList.map((t) => t.name));
  /** @type {Map<string, ExtraTool>} */
  const extras = new Map();
  for (const t of extraTools) {
    if (known.has(t.name)) throw new Error(`createMcpServer: an extra tool named ${t.name} would hide a tool of that name`);
    if (t.effect !== 'read-only') throw new Error(`createMcpServer: the extra tool ${t.name} must be read-only; a tool that changes anything is a model tool, so the caller policy judges it`);
    known.add(t.name);
    extras.set(t.name, t);
    toolList.push({ name: t.name, description: t.description, inputSchema: t.inputSchema, annotations: annotationsOf(t.effect) });
  }

  const ok = (/** @type {any} */ id, /** @type {any} */ result) => ({ jsonrpc: '2.0', id, result });
  /** A JSON-RPC error. @param {any} id @param {number} code @param {string} message @param {any} [data] */
  const fail = (id, code, message, data) => ({ jsonrpc: '2.0', id, error: { code, message, ...(data === undefined ? {} : { data }) } });
  /**
   * A modern result says it is complete and names the server in its _meta (a client cannot learn it from a
   * handshake); a legacy one has neither, since initialize named the server.
   */
  const done = (/** @type {any} */ result, /** @type {boolean} */ modern) => (modern
    ? { resultType: 'complete', ...result, _meta: { ...result._meta, [SERVER_INFO_KEY]: serverInfo } }
    : result);

  /** One tool call, as the mcp caller. */
  async function call(/** @type {any} */ params, /** @type {boolean} */ modern) {
    const extra = extras.get(params.name);
    if (extra) {
      try {
        const content = await extra.run(session, params.arguments ?? {});
        log(`→ ${extra.name} ${JSON.stringify(params.arguments ?? {})}`);
        return done({ content: mcpContent(content), isError: false }, modern);
      } catch (err) {
        const message = String(/** @type {any} */ (err)?.message ?? err);
        log(`✗ ${extra.name}: ${message}`);
        return done({ content: mcpContent(message), isError: true }, modern);
      }
    }
    const r = await tools.dispatch(session, params.name, params.arguments ?? {}, { by: 'mcp' });
    if (r.cli) log(`${r.isError ? '✗' : '→'} ${r.cli}`);
    return done({ content: mcpContent(r.content), isError: !!r.isError }, modern);
  }

  /**
   * Answer one JSON-RPC message: a response, or null for a notification. Never throws.
   * @param {any} msg
   * @returns {Promise<object | null>}
   */
  async function answer(msg) {
    // A response from the client (to a request this server never sends) has no method: nothing to answer.
    if (msg && typeof msg === 'object' && msg.jsonrpc === '2.0' && msg.method === undefined && Object.hasOwn(msg, 'id') && ('result' in msg || 'error' in msg)) return null;
    if (!msg || typeof msg !== 'object' || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') {
      return fail(msg?.id ?? null, ERR.request, 'Invalid Request: a JSON-RPC 2.0 object with a method');
    }
    const { id, method } = msg;
    const params = msg.params ?? {};
    const notification = !Object.hasOwn(msg, 'id');
    if (notification) return null; // notifications/initialized, cancelled, progress: nothing to answer
    // The id could not be used, so the error leaves it out (an error response's id is optional, 2026-07-28 basic).
    if (typeof id !== 'string' && !Number.isInteger(id)) return { jsonrpc: '2.0', error: { code: ERR.request, message: 'Invalid Request: a request id is a string or an integer, never null' } };
    const requested = params?._meta?.[VERSION_KEY];
    if (method === 'initialize') {
      // Legacy: agree the client's revision when served, else offer the newest legacy one (2025-11-25 lifecycle).
      const asked = params.protocolVersion;
      legacy = LEGACY_VERSIONS.includes(asked) ? asked : LEGACY_VERSIONS[0];
      return ok(id, { protocolVersion: legacy, capabilities: { tools: { listChanged: false } }, serverInfo, instructions: INSTRUCTIONS });
    }
    const meta = params?._meta;
    const modern = meta !== null && typeof meta === 'object' && MODERN_KEYS.some((k) => Object.hasOwn(meta, k));
    // A modern request must name its version as a string (2026-07-28 basic: protocolVersion is a required
    // string field; a request missing a required field is malformed, -32602). Checked first, so the
    // version error below only ever names an unserved string.
    if (modern && typeof requested !== 'string') {
      return fail(id, ERR.params, `Invalid params: a request with per-request protocol fields in _meta names its protocol version in _meta["${VERSION_KEY}"], a string such as "${MODERN_VERSIONS[0]}" (${requested === undefined ? 'missing' : `got ${requested === null ? 'null' : Array.isArray(requested) ? 'an array' : `a ${typeof requested}`}`})`, { field: VERSION_KEY });
    }
    if (modern && !MODERN_VERSIONS.includes(requested)) {
      // The versions a request may name in _meta; the legacy ones are reached through initialize.
      return fail(id, ERR.version, 'Unsupported protocol version', { supported: [...MODERN_VERSIONS], requested });
    }
    // After the version check: a client naming an unserved version learns which are served, whatever else it sent.
    if (modern) {
      const caps = params._meta[CAPABILITIES_KEY];
      if (caps === null || typeof caps !== 'object' || Array.isArray(caps)) {
        return fail(id, ERR.params, `Invalid params: a ${requested} request names its client capabilities in _meta["${CAPABILITIES_KEY}"], an object (${caps === undefined ? 'missing' : `got ${caps === null ? 'null' : Array.isArray(caps) ? 'an array' : `a ${typeof caps}`}`}); send {} when the client declares none`, { field: CAPABILITIES_KEY });
      }
    }
    if (!modern && !legacy && method !== 'ping') {
      return fail(id, ERR.request, `Send initialize first, or name the protocol version in _meta["${VERSION_KEY}"]; supported: ${[...MODERN_VERSIONS, ...LEGACY_VERSIONS].join(', ')}`);
    }
    switch (method) {
      // ping is a legacy method: the 2026-07-28 revision removed it, so a modern ping is an unknown method.
      case 'ping': if (!modern) return ok(id, {}); break;
      case 'server/discover':
        return ok(id, done({ supportedVersions: [...MODERN_VERSIONS], capabilities: { tools: { listChanged: false } }, instructions: INSTRUCTIONS, ...CACHE_HINTS }, true));
      case 'tools/list': return ok(id, done(modern ? { tools: toolList, ...CACHE_HINTS } : { tools: toolList }, modern));
      case 'tools/call': {
        if (typeof params.name !== 'string' || !known.has(params.name)) return fail(id, ERR.params, `Unknown tool: ${params.name}. Tools: ${[...known].join(', ')}`);
        if (params.arguments !== undefined && (params.arguments === null || typeof params.arguments !== 'object' || Array.isArray(params.arguments))) return fail(id, ERR.params, `${params.name}: arguments must be a JSON object`);
        const r = await call(params, modern);
        r.content.push(...notices().flatMap((text) => mcpContent(text)));
        return ok(id, r);
      }
      default: break;
    }
    return fail(id, ERR.method, `Method not found: ${method}. This server offers tools only: ${modern ? 'server/discover, tools/list, tools/call' : 'server/discover, tools/list, tools/call, ping'}`);
  }

  return {
    tools: toolList,
    /**
     * Answer a message, in arrival order: a call waits for the one before it to settle.
     * @param {any} msg @returns {Promise<object | null>}
     */
    handle(msg) {
      const next = queue.then(() => answer(msg)).catch((/** @type {any} */ err) => fail(msg?.id ?? null, ERR.internal, String(err?.message ?? err)));
      queue = next.then(() => {}, () => {});
      return next;
    },
    /**
     * A line of the stdio transport (newline-delimited JSON-RPC) answered as a line, or null. A batch is
     * not part of the protocol since 2025-06-18, so an array is refused.
     * @param {string} line @returns {Promise<string | null>}
     */
    async handleLine(line) {
      if (!line.trim()) return null;
      /** @type {any} */
      let msg;
      try { msg = JSON.parse(line); } catch { msg = PARSE_ERROR; }
      // A bad line waits its turn like any other, so answers keep the order of the lines.
      const r = msg === PARSE_ERROR ? await this.handle(null).then(() => fail(null, ERR.parse, 'Parse error: each line is one JSON-RPC message'))
        : Array.isArray(msg) ? await this.handle(null).then(() => fail(null, ERR.request, 'Invalid Request: batches are not supported'))
          : await this.handle(msg);
      return r ? JSON.stringify(r) : null;
    },
  };
}
