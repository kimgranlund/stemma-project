// The Log and Changes tabs as Solid components (docs/design/code-rubric.md,
// section P), drawing logLines and undoItems from logModel.js. Log shows the session's last tool calls; Changes shows the undo steps,
// newest first, and the chat's tool calls as a script.

import html from '../vendor/solid/html/html.js';
import { render } from '../vendor/solid/web/web.js';
import { For, createMemo, createSignal, createRoot } from '../vendor/solid/solid-js/solid.js';

import { logLines, undoItems } from './logModel.js';

const tpl = html.define({ For });

/**
 * Mount the Log into logRoot, and the Changes list and script into undoRoot and scriptRoot.
 * Changes draws only while its tab is open: call show(true) when it opens and show(false) when it closes.
 * @param {{ ui: any, session: any, logRoot: HTMLElement, undoRoot: Element, scriptRoot: Element, script: () => string }} opts
 * @returns {{ dispose: () => void, show: (open: boolean) => void }}
 */
export function mountLog(opts) {
  return createRoot((disposeRoot) => {
    const { dispose, show } = mountIn(opts);
    return { dispose: () => { dispose(); disposeRoot(); }, show };
  });
}

/** @param {{ ui: any, session: any, logRoot: HTMLElement, undoRoot: Element, scriptRoot: Element, script: () => string }} opts */
function mountIn({ ui, session, logRoot, undoRoot, scriptRoot, script }) {
  const [open, setOpen] = createSignal(false);
  const lines = createMemo(() => { ui.log(); ui.font(); return logLines(session.state.log).join('\n'); });
  logRoot.textContent = '';
  const stopLog = render(() => tpl`${lines}`, logRoot);
  // Keep the newest line in view.
  const stopScroll = ui.effect(() => lines(), () => { logRoot.scrollTop = logRoot.scrollHeight; });

  const items = createMemo(() => { ui.log(); ui.font(); return open() ? undoItems(session.tools.history()) : []; });
  undoRoot.textContent = '';
  const stopUndo = render(() => tpl`<${For} each=${items} fallback=${tpl`<li class="muted">No changes yet</li>`}>${(get) => {
    const it = typeof get === 'function' ? get() : get;
    return it.undone
      ? tpl`<li class="muted" title="Undone; Redo brings it back">${`${it.label} (undone)`}</li>`
      : tpl`<li aria-current=${it.current ? 'step' : undefined}>${it.label}</li>`;
  }}</${For}>`, undoRoot);
  const stopScript = ui.effect(() => [open(), ui.log()], ([on]) => { if (on) scriptRoot.textContent = script(); });

  return {
    dispose: () => { stopScript(); stopUndo(); stopScroll(); stopLog(); },
    show: (on) => setOpen(on),
  };
}
