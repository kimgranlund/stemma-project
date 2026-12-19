// Browser glue for the problems buffer: uncaught errors and unhandled promise
// rejections on the page become "page" entries. Takes the window as an
// argument so tests pass a fake one.

export function installGlobalCapture(diagnostics, win = globalThis) {
  const onError = (e) => {
    // A resource that failed to load fires error on the element, not the window; only script errors carry a message.
    if (!e?.message && !e?.error) return;
    // A browser's notice, not a failure: a ResizeObserver callback changed a size it watches (the glyph cells set their
    // own height), and the browser reports that size in the next frame instead.
    if (!e.error && /^ResizeObserver loop /.test(e.message)) return;
    const err = e.error;
    diagnostics.record({
      source: 'page', message: err?.message ? `${err.name ?? 'Error'}: ${err.message}` : e.message,
      stack: err?.stack ?? (e.filename ? `at ${e.filename}:${e.lineno}:${e.colno}` : undefined),
    });
  };
  const onRejection = (e) => {
    const r = e?.reason;
    diagnostics.record({ source: 'page', message: `Unhandled rejection: ${r?.message ?? String(r)}`, stack: r?.stack });
  };
  win.addEventListener('error', onError);
  win.addEventListener('unhandledrejection', onRejection);
  return () => { win.removeEventListener('error', onError); win.removeEventListener('unhandledrejection', onRejection); };
}
