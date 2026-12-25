// What an open found, in words: the line for one problem, and the app's whole message. The app's status line
// (src/ui/fileMenu.js) and the stemma binary (bin/terminal.mjs) both say a problem with problemLine, so the
// words are the same whichever door opened the font.

/**
 * A problem found on opening a font: the glyph or the file it is about, when it is about one, and what is wrong.
 * altered: reading changed or left out something the file has, so a save keeps it that way; set where the problem is
 * made. Without it, what the problem is about is kept as it is, or got something it lacked, such as an id; or the
 * line is said of every file of its kind, whatever that file has (a compiled font's hints).
 * places: each place in a file it is about (src/core/problemIds.js), at least one; every maker gives them.
 * more: what the problem only counts, in words: a CI run says it, since it has no record to look in.
 * @typedef {{ glyph?: string, file?: string, problem: string, more?: string, fix?: string, altered?: true, places?: import('../core/problemIds.js').ProblemPlace[] }} OpeningProblem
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
