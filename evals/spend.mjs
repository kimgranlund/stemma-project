// A cap in dollars on live eval runs (evals/agent-run.mjs --max-cost USD --spend-log FILE).
//
// The log begins with its cap, written by the one run that has --start-log. Then it is one JSON line when a
// model call starts, with the most it can cost, and one when it ends, with what it did cost. Every run that is
// given the same log shares its cap: another set, a repeat, or a run of another checkout. A log that is missing
// or has no cap is refused, and so is a cap above the one it began with. A call starts only if all that is spent, the most the calls under way can
// cost and the most it can cost itself fit under the cap. Else it waits for a call to end, and when none
// is under way it is refused, and so is every later call.
//
// A call that ends without its usage (a broken stream, a killed run) counts as the most it could cost, and so
// does an attempt with no price or no number for its cost. One the API refused before it answered costs nothing.
// When another model takes a call over, each attempt is priced as the model that ran it. Three things it cannot
// see ahead: an attempt that timed out and that the gateway tried again itself, two runs at once that read the
// log at the same instant, and a first attempt that is billed on top of a second one that costs the most.

import { readFileSync, appendFileSync, existsSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { randomUUID } from 'node:crypto';

export class SpendStop extends Error {
  constructor(/** @type {string} */ message) { super(message); this.name = 'SpendStop'; }
}

/** How a refused call's message starts, so the runner can tell it from a fault: the chat passes only the message on. */
export const SPEND_STOP = 'Stopped by the spend cap:';

const isCost = (/** @type {unknown} */ n) => typeof n === 'number' && Number.isFinite(n) && n >= 0;

/**
 * What a log says, in dollars: the cap it began with, what is spent, and what is held for calls with no end line.
 * Throws for a log it cannot read whole.
 * @param {string} text
 */
export function readSpend(text) {
  const [first, ...rest] = text.split('\n').filter(Boolean).map((line) => JSON.parse(line));
  if (!isCost(first?.cap)) throw new Error('it does not begin with its cap');
  const open = new Map();
  let spent = 0;
  for (const e of rest) {
    if (isCost(e.most)) open.set(e.call, e.most);
    else if (isCost(e.cost)) { spent += e.cost; open.delete(e.call); }
    else throw new Error(`a line has no cost: ${JSON.stringify(e)}`);
  }
  return { cap: first.cap, spent, held: [...open.values()].reduce((a, b) => a + b, 0) };
}

/** @param {any} err the API answered with an error, or the gateway refused the request, so no model ran */
const neverRan = (err) => !!err?.status && (err.status !== 502 || /^The API answered \d/.test(err.message));

/**
 * @param {{ cap: number, log: string, start?: boolean, price: (usage: any, model: string | null) => number | null, most: { output: number, input: number, fixedBytes: number } }} opts
 *   start: begin the log, which must not exist yet. Without it the log must exist.
 *   price: an attempt's cost by its usage and the model that ran it, or null when that model has no price.
 *   most: the dearest a call can be: dollars for all the output it may write, dollars for one token of input, and the
 *   bytes sent with every call beside the messages. A token is at least one byte, so bytes are the most tokens.
 */
export function createSpend({ cap, log, start = false, price, most }) {
  if (!(cap > 0 && Number.isFinite(cap))) throw new Error('--max-cost takes a number of dollars more than 0');
  const total = () => {
    try { return readSpend(readFileSync(log, 'utf8')); } catch (err) { throw new SpendStop(`${SPEND_STOP} the spend log ${log} cannot be read: ${/** @type {Error} */ (err).message}`); }
  };
  // On a line of its own, also after one added by hand with no line end.
  const write = (/** @type {object} */ e) => {
    const text = existsSync(log) ? readFileSync(log, 'utf8') : '';
    appendFileSync(log, `${text && !text.endsWith('\n') ? '\n' : ''}${JSON.stringify(e)}\n`);
  };
  if (start) {
    if (existsSync(log)) throw new Error(`--start-log: ${log} exists already. Leave the flag out to go on with it.`);
    mkdirSync(dirname(log), { recursive: true });
    write({ cap });
  } else if (!existsSync(log)) throw new Error(`no spend log at ${log}. Only the first run under a cap begins one, with --start-log.`);
  const begun = total().cap;
  if (cap > begun) throw new Error(`--max-cost ${cap} is above the $${begun} that ${log} began with`);
  /** @type {Set<Promise<void>>} */
  const running = new Set();
  let stopped = false;

  /** Hold the most a call can cost, or throw. @param {number} worst @param {string} id */
  async function begin(worst, id) {
    for (;;) {
      let sums;
      try { sums = total(); } catch (err) { stopped = true; throw err; }
      const { spent, held } = sums;
      if (!stopped && spent + held + worst <= cap) break;
      if (stopped || !running.size) {
        stopped = true;
        throw new SpendStop(`${SPEND_STOP} $${(spent + held).toFixed(2)} of $${cap} is spent or held, and the next call can cost up to $${worst.toFixed(2)}.`);
      }
      await Promise.race(running);
    }
    const call = randomUUID();
    write({ call, id, most: worst });
    let settle = () => {};
    const done = new Promise((/** @type {(v?: any) => void} */ r) => { settle = r; });
    running.add(done);
    return (/** @type {object} */ end) => {
      // The answer is paid for and stays usable. Without its end line the call goes on being held at its most.
      try { write({ call, id, ...end }); } catch { stopped = true; }
      running.delete(done);
      settle();
    };
  }

  return {
    total,
    /** Whether a call was refused, so that no more cases start. */
    get stopped() { return stopped; },
    /**
     * The transport (src/agent/chat.js) with the cap in front of each call.
     * @param {(messages: unknown[], options?: any) => AsyncIterable<any>} transport @param {string} id the case, for the log
     */
    guard(transport, id) {
      return async function* (/** @type {unknown[]} */ messages, /** @type {any} */ options) {
        const worst = most.output + (Buffer.byteLength(JSON.stringify(messages)) + most.fixedBytes) * most.input;
        const end = await begin(worst, id);
        /** @type {any} */
        let usage = {};
        let model = null, complete = false, cost = worst;
        try {
          for await (const ev of transport(messages, options)) {
            if (ev.type === 'message_start') { model = ev.message?.model ?? null; usage = { ...ev.message?.usage }; }
            if (ev.type === 'message_delta') { Object.assign(usage, ev.usage); complete ||= !!ev.delta?.stop_reason; }
            yield ev;
          }
        } catch (err) {
          if (neverRan(err)) cost = 0;
          throw err;
        } finally {
          // `iterations` lists each attempt under its own model, and the totals beside it leave a declined one out
          // (platform.claude.com/docs/en/build-with-claude/refusals-and-fallback/server-side-fallback/responses, checked
          // 22 December 2026). Where only one model ran, the entry's model is null in the streams recorded here.
          const priced = (/** @type {any} */ u, /** @type {string | null} */ by) => { const c = isCost(u.output_tokens) ? price(u, by) : null; return isCost(c) ? /** @type {number} */ (c) : null; };
          if (complete && usage.iterations?.length) {
            cost = 0;
            for (const u of usage.iterations) cost += priced(u, u.model ?? (u.type === 'fallback_message' ? null : model)) ?? worst;
          } else if (complete) cost = priced(usage, model) ?? worst;
          end({ cost, model, ...(complete ? {} : { usage: 'none' }) });
        }
      };
    },
  };
}
