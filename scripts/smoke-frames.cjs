// Shared by the glyph cells smoke and its test (test/smokeFrames.test.js): whether a page kept drawing while it read a
// font, judged over up to two reads. A shared CI runner can stand still for 100 ms on its own (#754, 22 December 2026),
// and from inside the page that looks the same as a page that blocks. A page that blocks does it on every read, so the
// better of two reads tells them apart; allowing one long gap in a read would not.

/** The most ms between two animation frames, and the most a task may take (a long task is one of 50 ms or more:
 * https://www.w3.org/TR/longtasks-1/, checked 22 December 2026). */
const FRAME_GAP = 50;
/** A read long enough to prove that bound: a page that drew only every 100 ms would show a gap over 50 ms in any window
 * of 150 ms. */
const PROOF_MS = 3 * FRAME_GAP;

/**
 * @typedef {object} Read
 * @property {number | null} change when the font input changed, ms
 * @property {number | null} loadFont when the page had read the font and started to show it, ms
 * @property {number[]} frames the time of each animation frame
 * @property {{ start: number, end: number }[]} tasks the long tasks
 */

/** One read's times. @param {Read} read */
function readTimes({ change, loadFont, frames, tasks }) {
  if (change == null || loadFont == null || !(loadFont > change)) return null;
  const drawn = frames.filter((t) => t >= change && t <= loadFont);
  const marks = [change, ...drawn, loadFont];
  const gaps = marks.slice(1).map((t, i) => t - marks[i]);
  return { ms: loadFont - change, drawn: drawn.length, longest: Math.max(...gaps), over: gaps.filter((g) => g > FRAME_GAP).length, long: tasks.filter((t) => t.end > change && t.start < loadFont).map((t) => Math.round(t.end - t.start)) };
}

/** What is wrong with one read, as readable lines; none when the page kept drawing. @param {Read} read */
function readProblems(read) {
  const t = readTimes(read);
  if (!t) return [`no read to time: change at ${read.change}, loadFont at ${read.loadFont}`];
  const out = [];
  if (t.long.length) out.push(`long tasks of ${t.long.join(', ')} ms between the font input's change and loadFont`);
  if (t.over) out.push(`${t.over} frame gaps over ${FRAME_GAP} ms while the page read the font (longest ${Math.round(t.longest)} ms, ${t.drawn} frames in ${Math.round(t.ms)} ms)`);
  return out;
}

/**
 * The verdict over the reads, in order: the last one must be clean, and when it stands in for a read that was not, long
 * enough to prove the bound.
 * @param {Read[]} reads
 * @returns {{ ok: boolean, says: string }}
 */
function readsVerdict(reads) {
  const last = reads[reads.length - 1], problems = readProblems(last), t = readTimes(last);
  if (problems.length || !t) return { ok: false, says: `${reads.length > 1 ? 'on both reads; the second: ' : ''}${problems.join('; ')}` };
  const short = t.ms < PROOF_MS;
  if (short && reads.length > 1) return { ok: false, says: `the first read had ${readProblems(reads[0]).join('; ')}, and the second took ${Math.round(t.ms)} ms, too short to prove the page draws (${PROOF_MS} ms)` };
  return { ok: true, says: `the page drew ${t.drawn} frames in the ${Math.round(t.ms)} ms it read the font, no long task and none more than ${FRAME_GAP} ms apart (longest ${Math.round(t.longest)} ms)${reads.length > 1 ? ', on the second read' : ''}${short ? `; a read under ${PROOF_MS} ms is too short to prove the bound` : ''}` };
}

module.exports = { readProblems, readsVerdict };
