// What an open found, in words: the line for one problem, and the app's whole message. The app's status line
// (src/ui/fileMenu.js) and the stemma binary (bin/terminal.mjs) both say a problem with problemLine, so the
// words are the same whichever door opened the font.

/**
 * A problem found on opening a font: the glyph or the file it is about, when it is about one, and what is wrong.
 * @typedef {{ glyph?: string, file?: string, problem: string, fix?: string }} OpeningProblem
 */

/**
 * One problem as a line: what it is about, then what is wrong. A skill's problem opens with its file already,
 * so the file is not said again.
 * @param {OpeningProblem} problem
 * @returns {string}
 */
export function problemLine({ glyph, file, problem }) {
  const about = glyph ?? file;
  return about && !problem.startsWith(`${about}:`) ? `${about} ${problem}` : problem;
}

/**
 * The app's message once a font is open: what was opened, from where, the notes and every problem.
 * @param {{ opened: string, from: string, notes: string[], problems: OpeningProblem[] }} report what the files service answers an open with
 * @returns {string}
 */
export function openedMessage({ opened, from, notes, problems }) {
  return [`Opened ${opened} from ${from}`, ...notes, ...problems.map(problemLine)].join(' · ');
}
