// The WebMCP door: the open page offers Stemma's model tools to an agent in the browser, through the
// draft WebMCP API (docs/design/agent-tool-api.md, "Doors"). The browser's agent brings its own model, so
// this needs no gateway and no key; the designer watches the canvas change in the same tab.
//
//   registerWebMcp({ manager, session, tools, signal })   -> the tool names registered
//
// manager is what the page found, passed in so this folder never touches the page itself: the draft's
// ToolManager (the page's toolManager), or the model context Chrome documents (the document's modelContext),
// which takes the tool's fields flat. Every call runs through tools.dispatch as the web caller, so the caller
// policy (src/core/policy.js) holds a web page's edits as proposals and refuses its exports and the ops in
// alwaysPropose; this file decides nothing. Calls run one at a time, in arrival order.
//
// Sources, checked 15 December 2026. The draft: WebMCP, Draft Community Group Report, 14 December 2026,
// https://webmachinelearning.github.io/webmcp/ (Web Machine Learning Community Group; not a W3C Standard).
// What Chrome ships: Chromium at Canary 161.0.8218.0, commit 7de1db4c,
// https://chromium.googlesource.com/chromium/src/+/7de1db4cc0c29329893e79f93f95b509107e0a6d/ :
// - The document's modelContext (third_party/blink/renderer/core/script_tools/model_context_supplement.idl), behind
//   the runtime feature WebMCP (chrome://flags/#enable-webmcp-testing, or --enable-blink-features=WebMCP), takes
//   the fields flat (model_context_tool.idl): name, title, description (required), inputSchema, outputSchema,
//   annotations { readOnlyHint, consequentialHint, untrustedContentHint, debugging }, execute(input, { signal }).
// - The window's toolManager, behind WebMCPv2 ("will replace" the document's one; runtime_enabled_features.json5),
//   takes them under naturalLanguageProperties (tool_manager_tool.idl), where inputSchema needs a root
//   "type": "object" and outputSchema is required; it registers into the same ModelContext.
// - registerTool returns a promise; the only way to unregister is the signal option. A name is ASCII letters,
//   digits, _ - and ., at most 128 characters. execute's result reaches the agent as JSON.stringify of it, and
//   a throw reaches it only as "Tool execution failed", so a refusal is returned as { isError, content }.
// Each tool carries both forms, since a WebIDL dictionary ignores members it does not define. Run, not just
// read: Playwright 1.63's Chromium (Chrome for Testing 158.0.8127.88) with --enable-blink-features=WebMCP registers
// every tool on the document's modelContext and executeTool runs them (scripts/webmcp-smoke.cjs); that build has no
// WebMCPv2, so the toolManager path is checked against the IDL only.

/** What execute resolves to, as a JSON Schema: the draft requires one. */
export const WEBMCP_OUTPUT = Object.freeze({
  type: 'object',
  properties: {
    isError: { type: 'boolean', description: 'True when the call failed or the surface refused it; content says why and what to do.' },
    content: { description: 'The tool result: text (often JSON), or text and image blocks.' },
    cli: { type: ['string', 'null'], description: 'The call as a Stemma command line, as the session script writes it.' },
  },
  required: ['isError', 'content'],
});

/**
 * WebMCP annotations from a tool's effect, as Stemma states it.
 * @param {string | undefined} effect
 * @param {boolean} [writes] the tool keeps something though its effect is read-only (tools.writes)
 */
export function webAnnotationsOf(effect, writes = false) {
  return { readOnlyHint: effect === 'read-only' && !writes, consequentialHint: effect === 'changes the font' || effect === 'proposes a project change' };
}

/**
 * Register every model tool on the page's manager but the chat's own. Returns the names registered; throws when the manager
 * has no registerTool, so the page can say WebMCP is not available.
 * @param {{ manager: any, session: any, tools: { names: () => string[], definitions: (o?: { eagerInputStreaming?: boolean }) => { name: string, description: string, input_schema: object }[], effect: (n: string) => string | undefined, writes: (n: string) => boolean, chatOnly: (n: string) => boolean, dispatch: (session: any, name: string, input: any, o?: { by?: string }) => Promise<{ isError: boolean, content: unknown, cli: string | null }> }, signal?: AbortSignal }} options
 * @returns {Promise<string[]>}
 */
export async function registerWebMcp({ manager, session, tools, signal }) {
  if (typeof manager?.registerTool !== 'function') throw new Error('registerWebMcp: give the page\'s WebMCP ToolManager (toolManager) or model context (modelContext on the document); it has no registerTool');
  let queue = Promise.resolve();
  /** Run one call after the one before it settles. @param {string} name @param {any} input */
  const run = (name, input) => {
    const next = queue.then(() => tools.dispatch(session, name, input ?? {}, { by: 'web' }));
    queue = next.then(() => {}, () => {});
    return next.then(({ isError, content, cli }) => ({ isError: !!isError, content, cli: cli ?? null }));
  };
  // The 14 December 2026 draft nests the words under naturalLanguageProperties; Chrome's model context takes them flat.
  const names = [];
  for (const d of tools.definitions({ eagerInputStreaming: false })) {
    if (tools.chatOnly(d.name)) continue;
    const annotations = webAnnotationsOf(tools.effect(d.name), tools.writes(d.name));
    const words = { title: d.name, description: d.description, inputSchema: d.input_schema, outputSchema: WEBMCP_OUTPUT, annotations };
    const execute = (/** @type {any} */ input) => run(d.name, input);
    const tool = { name: d.name, ...words, naturalLanguageProperties: words, execute };
    await manager.registerTool(tool, signal ? { signal } : {});
    names.push(d.name);
  }
  return names;
}
