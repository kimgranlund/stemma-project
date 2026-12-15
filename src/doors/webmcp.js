// The WebMCP door: the open page offers Stemma's model tools to an agent in the browser, through the
// draft WebMCP API (docs/design/agent-tool-api.md, "Doors"). The browser's agent brings its own model, so
// this needs no gateway and no key; the designer watches the canvas change in the same tab.
//
//   registerWebMcp({ manager, session, tools, signal })   -> the tool names registered
//
// manager is what the page found, passed in so this folder never touches the page itself: the draft's
// ToolManager (the page's toolManager), or the model context Chrome documents (the document's modelContext,
// or the navigator's in older builds), which takes the tool's fields flat. Every call runs through tools.dispatch as the web caller, so the caller
// policy (src/core/policy.js) holds a web page's edits as proposals and refuses its exports and the ops in
// alwaysPropose; this file decides nothing. Calls run one at a time, in arrival order.
//
// Source, checked 15 December 2026: WebMCP, Draft Community Group Report, 14 December 2026,
// https://webmachinelearning.github.io/webmcp/ (Web Machine Learning Community Group; not a W3C
// Standard): ToolManager.registerTool({ name, naturalLanguageProperties: { title, description,
// inputSchema, outputSchema, annotations: { readOnlyHint, consequentialHint, … } }, execute }, { signal }),
// secure contexts only; aborting the signal unregisters the tool. Which browsers ship it is unverified.
// Source for the flat form, checked 15 December 2026: Chrome for Developers, "WebMCP: Imperative API",
// https://developer.chrome.com/docs/ai/webmcp/imperative-api (published 18 May 2026, last updated
// 26 November 2026; origin trial): the document's modelContext: registerTool({ name, description, inputSchema,
// execute, annotations: { readOnlyHint, consequentialHint, … }, outputSchema (Chrome 159) }, { signal }).
// The navigator's modelContext is from earlier Chrome builds and is unverified against a dated source.
// Each tool carries both forms: a WebIDL dictionary ignores members it does not define, so one object
// registers with either manager (inferred from WebIDL; not yet checked in a browser, issue #363).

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
 */
export function webAnnotationsOf(effect) {
  return { readOnlyHint: effect === 'read-only', consequentialHint: effect === 'changes the font' || effect === 'proposes a project change' };
}

/**
 * Register every model tool on the page's manager. Returns the names registered; throws when the manager
 * has no registerTool, so the page can say WebMCP is not available.
 * @param {{ manager: any, session: any, tools: { names: () => string[], definitions: (o?: { eagerInputStreaming?: boolean }) => { name: string, description: string, input_schema: object }[], effect: (n: string) => string | undefined, dispatch: (session: any, name: string, input: any, o?: { by?: string }) => Promise<{ isError: boolean, content: unknown, cli: string | null }> }, signal?: AbortSignal }} options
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
    const annotations = webAnnotationsOf(tools.effect(d.name));
    const words = { title: d.name, description: d.description, inputSchema: d.input_schema, outputSchema: WEBMCP_OUTPUT, annotations };
    const execute = (/** @type {any} */ input) => run(d.name, input);
    const tool = { name: d.name, ...words, naturalLanguageProperties: words, execute };
    await manager.registerTool(tool, signal ? { signal } : {});
    names.push(d.name);
  }
  return names;
}
