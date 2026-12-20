// Paths on the person's computer, cut to the file's name in what git keeps: the committed session script
// (agent/scriptCommitted.js), and the reasons in history/ (store/project.js, store/checkpoints.js). #703;
// docs/design/foundation-gaps.md.
//
//   shortPaths('From /Users/me/Work/Brief.pdf')   'From Brief.pdf'
//   shortPaths('n/Light/n2 and/or v1/final')      unchanged: not a path from a disk's root

/** A path up to its last part: ~/…, file://…, C:\… or a folder at the root of a Mac or Linux disk. */
const FOLDERS = /(?<![\w.])(?:file:\/\/\/?|~\/|\/(?:Users|home|Volumes|private|tmp|var|mnt|media|root|opt)\/|\b[A-Za-z]:\\)(?:[^\s"'/\\]+[/\\])*/g;

/** Text with each path in it cut to the file's name. @param {string} text */
export const shortPaths = (text) => text.replace(FOLDERS, '');
