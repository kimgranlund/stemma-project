// The row at the foot of the chat's feed while a turn runs (docs/design/screen-layout.md, issue #1092): it says at
// once that the message was sent, then that the agent is at work, and after a few seconds for how long. It stands
// under the feed and not in it, so it stays in sight when the person has scrolled up, the feed's traces still end
// at the feed's last child, and nothing of it is kept. It reads the chat's own events and asks nothing of the model.
//
//   const working = createWorkingRow({ row, log, signal });
//   working.start(); working.event({ type: 'delta' }); working.stop();

/** Seconds before the row says how long the turn has run: a short wait needs no clock. */
const CLOCK_AFTER_S = 5;
/** Milliseconds without another word before "Replying" is "Working" again: the model is then thinking or writing a tool call. */
const QUIET_MS = 1500;

const WORDS = Object.freeze({ sent: 'Sent, waiting for the agent', working: 'Working', replying: 'Replying', again: 'Trying again' });

/** How long a turn has run, as the row says it. @param {number} ms */
export function workingTime(ms) {
  const s = Math.floor(ms / 1000);
  if (s < CLOCK_AFTER_S) return '';
  return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${s % 60} s`;
}

/** What a chat event says the agent is doing; null leaves the words as they are, as for a skill the message itself opened, which is read before anything is sent. @param {{ type: string, status?: string, skill?: string }} ev @returns {keyof typeof WORDS | null} */
export function workingPhase(ev) {
  if (ev.type === 'delta') return 'replying';
  if (ev.type === 'step' && ev.skill) return null;
  if (ev.type === 'step') return ev.status === 'failed' ? 'again' : 'working';
  return ev.type === 'tool' || ev.type === 'usage' ? 'working' : null;
}

/**
 * @param {{ row: HTMLElement | null, log: HTMLElement, signal?: AbortSignal, now?: () => number,
 *   every?: (run: () => void, ms: number) => ReturnType<typeof setInterval>, clear?: (id: ReturnType<typeof setInterval>) => void }} o
 */
export function createWorkingRow({ row, log, signal, now = () => performance.now(), every = (run, ms) => setInterval(run, ms), clear = (id) => clearInterval(id) }) {
  const words = /** @type {HTMLElement | null} */ (row?.querySelector('[data-working-words]') ?? null), time = /** @type {HTMLElement | null} */ (row?.querySelector('[data-working-time]') ?? null);
  let began = 0, lastWord = 0, /** @type {keyof typeof WORDS} */ phase = 'sent', /** @type {ReturnType<typeof setInterval> | null} */ timer = null;
  function draw() {
    if (!words || !time) return;
    if (phase === 'replying' && now() - lastWord >= QUIET_MS) phase = 'working';
    if (words.textContent !== WORDS[phase]) words.textContent = WORDS[phase];
    const t = workingTime(now() - began);
    if (time.textContent !== t) time.textContent = t;
  }
  /** The row takes its height from the feed, so a feed read at its end stays at its end. @param {boolean} on */
  function show(on) {
    if (!row || row.hidden === !on) return;
    const atEnd = log.scrollHeight - log.scrollTop - log.clientHeight < 2;
    row.hidden = !on;
    if (atEnd) log.scrollTop = log.scrollHeight;
  }
  function stop() {
    if (timer !== null) clear(timer);
    timer = null;
    show(false);
  }
  signal?.addEventListener('abort', stop, { once: true });
  return {
    start() {
      if (signal?.aborted) return;
      stop();
      began = now(); phase = 'sent';
      draw(); show(true);
      timer = every(draw, 500);
    },
    /** @param {{ type: string, status?: string, skill?: string }} ev */
    event(ev) {
      const next = workingPhase(ev);
      if (!next) return;
      if (next === 'replying') lastWord = now();
      phase = next;
      draw();
    },
    stop,
  };
}
