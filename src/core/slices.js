// Long reads run as generators, so one pass serves a worker, which runs it to the end at once
// (drain), and the page, which runs it in slices of a few milliseconds between which the page
// draws and answers input (inSlices). A generator yields after each unit of work (a glyph, a block
// of code points), never in the middle of one, so a slice ends at most one unit past its time.
//
//   const font = drain(readFontSteps(bytes));                       // a worker, Node, a test
//   const font = await inSlices(readFontSteps(bytes), { signal });  // the page's main thread
//
// The 4 ms slice is the frame budget of .claude/rules/workers.md: work on the main thread stays
// inside it. The time is checked after every unit (Fable's plan review of 16 December 2026, finding
// 3: slices by count are unbounded, since one dense glyph runs as long as hundreds of plain ones).

/** Milliseconds a slice may run before it gives the thread back (the 4 ms frame budget). */
const SLICE_MS = 4;

/**
 * Run a generator to its end at once; its return value.
 * @template T @param {Generator<unknown, T, unknown>} steps @returns {T}
 */
export function drain(steps) {
  for (;;) {
    const r = steps.next();
    if (r.done) return r.value;
  }
}

/**
 * Give the thread back for a moment: a MessageChannel message, a new task, so the page can draw and
 * answer input between slices; else a timer. Not scheduler.yield: its continuation outranks tasks
 * of the same priority (Prioritized Task Scheduling, https://wicg.github.io/scheduling-apis/, read
 * 17 December 2026), and in Chromium the page drew only about every 100 ms while it read the 2M font
 * (Fable's review of PR #480, 17 December 2026). Not a timer first: nested past five levels it waits
 * at least 4 ms (HTML Standard, timer initialization steps, step 6,
 * https://html.spec.whatwg.org/multipage/timers-and-user-prompts.html, read 17 December 2026).
 * @returns {Promise<void>}
 */
function yieldThread() {
  if (typeof globalThis.MessageChannel === 'function') {
    return new Promise((resolve) => {
      const ch = new MessageChannel();
      ch.port1.onmessage = () => { ch.port1.close(); resolve(); };
      ch.port2.postMessage(null);
    });
  }
  return new Promise((resolve) => setTimeout(resolve, 0));
}

/**
 * Run a generator in slices of about `sliceMs` each, giving the thread back between them; its
 * return value. A signal that aborts stops it at the next unit, the generator closed and the
 * signal's reason thrown. onSlice, for tests and the bench: called with each slice's length in ms.
 * @template T
 * @param {Generator<unknown, T, unknown>} steps
 * @param {{ sliceMs?: number, signal?: AbortSignal | null, now?: () => number, pause?: () => Promise<void>, onSlice?: ((ms: number) => void) | null }} [opts]
 * @returns {Promise<T>}
 */
export async function inSlices(steps, { sliceMs = SLICE_MS, signal = null, now = () => performance.now(), pause = yieldThread, onSlice = null } = {}) {
  try {
    for (;;) {
      if (signal?.aborted) throw signal.reason;
      const start = now();
      let r;
      do { r = steps.next(); } while (!r.done && now() - start < sliceMs && !signal?.aborted);
      onSlice?.(now() - start);
      if (r.done) return r.value;
      await pause();
    }
  } finally {
    steps.return(/** @type {any} */ (undefined));
  }
}
