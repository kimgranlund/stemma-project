// When the store worker writes the reopen cache (reopenStore.js): in short jobs on its own request queue,
// so none overlaps a request, once no request has come for a while, or at the latest a set time after the
// save or open that made the cache old, so steady work cannot put it off for ever. Between two jobs a
// request that has come runs first.
//
// Exports: createReopenRounds.

/** Requests after which the cache may be old or missing. */
const MAKES_OLD = new Set(['save', 'load', 'importZip', 'importGlyphs', 'importFont', 'importFiles']);

/**
 * step: does one job and says what it did (reopenStore.js). enqueue: puts a job at the end of the worker's
 * queue. idle, latest: milliseconds. now, later, cancel: the clock, for tests.
 * @param {{ step: () => Promise<string>, enqueue: (job: () => Promise<void>) => void, idle?: number, latest?: number, now?: () => number, later?: (fn: () => void, ms: number) => any, cancel?: (timer: any) => void }} parts
 */
export function createReopenRounds({ step, enqueue, idle = 2000, latest = 30000, now = Date.now, later = (fn, ms) => setTimeout(fn, ms), cancel = (t) => clearTimeout(t) }) {
  let waiting = 0, queued = false;
  /** @type {any} */
  let timer = null;
  /** @type {number | null} when a round must have begun; null while there is nothing to write */
  let due = null;

  function plan() {
    cancel(timer);
    timer = null;
    if (due == null || queued) return;
    const left = Math.max(0, due - now());
    timer = later(begin, waiting ? left : Math.min(idle, left));
  }

  function begin() {
    cancel(timer);
    timer = null;
    if (due == null || queued) return;
    queued = true;
    enqueue(async () => {
      queued = false;
      for (;;) {
        // step answers for its own failures; one it does not expect ends the round, and the next save asks again.
        const did = await step().catch(() => 'failed');
        if (did === 'busy') { due = now() + latest; break; }
        if (did !== 'part' && did !== 'index') { due = null; break; }
        if (waiting) break;
      }
      plan();
    });
  }

  return {
    /** A request has come. */
    arrived() { waiting++; plan(); },
    /** It has been answered. @param {string} method */
    answered(method) {
      waiting--;
      if (MAKES_OLD.has(method)) due ??= now() + latest;
      plan();
    },
    /** Write now what there is to write: the page was hidden, which is how most sessions end. */
    begin,
  };
}
