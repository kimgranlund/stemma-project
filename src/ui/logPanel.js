// The Log and Changes tabs as Solid components (docs/design/code-rubric.md,
// section P), drawing logLines and undoItems from logModel.js. Log shows the session's last tool calls; Changes shows the undo steps,
// newest first, and the chat's tool calls as a script.

import { render } from '../vendor/solid/web/web.js';
import { For, createMemo, createSignal, createRoot } from '../vendor/solid/solid-js/solid.js';
import { tpl } from './panels/solid.js';

import { logLines, undoItems } from './logModel.js';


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
  // The log is a column-reverse box (src/app.css), so it stays at its newest line with no read: reading scrollHeight
  // here forced a layout of the whole page in the open's task, even with the tab hidden (docs/design/opening-compiled-fonts.md,
  // decision of 16 December 2026). The lines sit in one wrapper, whose auto margin keeps a few lines at the top.
  const stopLog = render(() => tpl`<span class="log-lines">${lines}</span>`, logRoot);

  const items = createMemo(() => { ui.log(); ui.font(); return open() ? undoItems({ undo: session.state.undoStack, redo: session.state.redoStack }) : []; });
  undoRoot.textContent = '';
  const stopUndo = render(() => tpl`<${For} each=${items} fallback=${() => tpl`<li class="muted">No changes yet</li>`}>${(it) => {
    // With For's default keyed mapping, Solid 2.0.5 passes the item itself (checked 12 December 2026).
    return it.undone
      ? tpl`<li class="muted" title="Undone; Redo brings it back">${`${it.label} (undone)`}${it.who ? ` · ${it.who}` : ''}</li>`
      : tpl`<li aria-current=${it.current ? 'step' : undefined}>${it.who ? `${it.label} ` : it.label}${it.who ? tpl`<span class="muted">· ${it.who}</span>` : ''}</li>`;
  }}</${For}>`, undoRoot);
  const stopScript = ui.effect(() => [open(), ui.log()], ([on]) => { if (on) scriptRoot.textContent = script(); });

  return {
    dispose: () => { stopScript(); stopUndo(); stopLog(); },
    show: (on) => setOpen(on),
  };
}
