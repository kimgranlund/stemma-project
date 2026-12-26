// The canvas keyboard map: which key press means which canvas command. It is
// pure (a key event's fields in, a command out), so the shortcuts are tested
// without a DOM and the Select tool only carries the command out.
//
//   canvasKey(e, { mac, inView })  -> { cmd, ...params, refused? } | null; one that edits only with a letter canvas in view
//   cmdKey(e, mac)         Cmd on a Mac, Ctrl elsewhere
//   IS_MAC                 which of the two this is, for the labels too (src/ui/keyLabels.js)
//   ALT_NAME               the Alt key's name here: Option on a Mac
//   yieldsToControl(k, e)  whether a command leaves the key to a control reached by the keyboard
//   onKeyboardControl(t)   whether a key's target is a chrome control focused by the keyboard
//   underModal(doc)        whether a modal dialog covers the canvas, so a key is not for it
//   harmsUnderModal(e)     whether the browser's own answer to a key there would lose work
//   undoesElsewhere(e)     whether an undo or redo is about to change a field that does not have the focus
//   inPageText(t)          whether a key is for the text of a pane, the chat or a scene view
//
// The letters follow Glyphs where its Handbook names them; the comparison,
// the sources with dates and Stemma's own choices are in the Keyboard
// shortcuts section of docs/design/bezier-editor-spec.md. Keys with Option
// are matched by key code (e.code): on a Mac Option changes the character,
// so Option-P arrives as e.key "π".

/** Whether Cmd is the command key here; elsewhere it is Ctrl. */
export const IS_MAC = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);

/** The Alt key's name on this platform, for what the canvas tools say. */
export const ALT_NAME = IS_MAC ? 'Option' : 'Alt';

/** @typedef {{ key: string, code?: string, metaKey?: boolean, ctrlKey?: boolean, altKey?: boolean, shiftKey?: boolean }} KeyLike */

/** @param {KeyLike} e @param {boolean} [mac] */
export const cmdKey = (e, mac = IS_MAC) => !!(mac ? e.metaKey : e.ctrlKey);

const ARROWS = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] };

/**
 * The commands that need no letter canvas in view: those that change the view, the selection, the mode or the history,
 * and Copy and Paste (#920). Any other edits the outline, and a new one counts as such until it is named here.
 */
const ANYWHERE = new Set(['undo', 'redo', 'copy', 'paste', 'zoom', 'master', 'selectAll', 'deselectAll', 'invertSelection', 'nextPoint', 'cutMode', 'escape']);

/**
 * What a key press asks of the canvas, or null when it is not a canvas shortcut.
 *
 * With only Proof, Grid or Table on screen (inView false) a key that edits the outline does nothing (issue #950). A plain
 * one (Shift alone is plain) is then no shortcut, so the page gets it and a table scrolls. One with Cmd, Ctrl or Alt, and
 * Backspace always, comes back `refused`: the caller keeps it from the browser and does no more, since there it can reload
 * the page or go back (Cmd-Shift-R, Cmd-Left, Alt-Left; Backspace in WebKit), and edits not saved would be lost.
 *
 * State (a selection, the cut mode, a clipboard) is the caller's to check.
 * @param {KeyLike} e
 * @param {{ mac?: boolean, inView?: boolean }} [o] inView: a letter canvas (Letter, Line or Masters) shows, in either half
 * @returns {Record<string, any> | null}
 */
export function canvasKey(e, { mac = IS_MAC, inView = true } = {}) {
  const k = commandOf(e, mac);
  if (!k || inView || ANYWHERE.has(k.cmd)) return k;
  return e.metaKey || e.ctrlKey || e.altKey || e.key === 'Backspace' ? { ...k, refused: true } : null;
}

/** @param {KeyLike} e @param {boolean} mac @returns {Record<string, any> | null} */
function commandOf(e, mac) {
  const cmd = cmdKey(e, mac);
  const { altKey: alt = false, shiftKey: shift = false, ctrlKey: ctrl = false } = e;
  const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
  const code = e.code ?? '';

  if (cmd && k === 'z') return { cmd: shift ? 'redo' : 'undo' };
  // Cmd-1 to Cmd-9: the first nine masters, as in Glyphs. By key code, so a layout whose digits need Shift still works.
  // Zoom In and Out first, by the character: on AZERTY "-" sits on the 6 key, and the zoom key wins there.
  if (cmd && !alt && (k === '+' || k === '=' || code === 'Equal')) return { cmd: 'zoom', to: 'in' };
  if (cmd && !alt && (k === '-' || code === 'Minus')) return { cmd: 'zoom', to: 'out' };
  const digit = /^Digit([1-9])$/.exec(code);
  if (cmd && digit && !alt && !shift) return { cmd: 'master', index: Number(digit[1]) - 1 };
  // Fit Curve, Option-Ctrl-1 to 8 (Glyphs 4 Handbook, Palette > Fit Curve, read 2026-12-13). Off the Mac this is Ctrl-Alt with a digit.
  if (ctrl && alt && !shift && !(mac && e.metaKey) && /^Digit[1-8]$/.test(code)) return { cmd: 'fitCurve', index: Number(code.slice(5)) - 1 };
  // View > Zoom In, Zoom Out, Zoom to Active Layer (Cmd-0) and Zoom to Actual Size (Cmd-Option-0), Handbook, Zooming, read 2026-12-13.
  if (cmd && code === 'Digit0') return { cmd: 'zoom', to: alt ? 'actual' : 'fit' };
  if (cmd && !shift && !alt && k === 'c') return { cmd: 'copy' };
  if (cmd && !shift && !alt && k === 'v') return { cmd: 'paste' };
  // Remove Overlap in Glyphs; Option there means all masters, which Stemma's union always is (Kim, 13 December 2026).
  // The one-master union is in ⌘K ("Union in this master only").
  // The letter without Option, so other layouts keep it; Option changes the letter typed on a Mac, so the key code then.
  if (cmd && shift && (alt ? code === 'KeyO' : k === 'o')) return { cmd: 'union' };
  if (alt && !cmd && !ctrl && code === 'KeyJ') return { cmd: 'splitCorner' };
  if (k === 'j' && !cmd && !alt) return { cmd: 'cutMode' };
  if (k === 'Escape') return { cmd: 'escape' };
  if (ARROWS[k]) {
    // Glyphs: 1 unit, 10 with Shift, 100 with Cmd; Ctrl-Option keeps the curvature. Cmd-Option arrows are left to the browser (Chrome on a Mac switches tabs with them).
    if (cmd && alt && mac) return null;
    const step = cmd && !alt ? 100 : shift ? 10 : 1;
    const [x, y] = ARROWS[k];
    return { cmd: 'nudge', dx: x * step, dy: y * step, keepCurvature: ctrl && alt };
  }
  if (k === 'Tab') return { cmd: 'nextPoint', dir: shift ? -1 : 1 };
  if (cmd && !alt && k === 'a') return { cmd: 'selectAll' };
  // Edit > Deselect All in Glyphs. By key code: Option-A types "å" on a Mac.
  if (cmd && alt && !shift && (k === 'a' || code === 'KeyA')) return { cmd: 'deselectAll' };
  // Edit > Invert Selection, Cmd-Option-Shift-I (Handbook, Selecting Nodes and Paths, read 2026-12-13).
  if (cmd && alt && shift && code === 'KeyI') return { cmd: 'invertSelection' };
  // Correct Path Direction and Tidy Up Paths, and Glyphs' all-masters spellings with Option. Stemma runs both in every
  // master either way, and Cmd-Option-Shift-T is the one that reaches the page in a Chrome tab, which keeps Cmd-Shift-T.
  if (cmd && shift && code === 'KeyR') return { cmd: 'correctDirection' };
  if (cmd && shift && code === 'KeyT') return { cmd: 'tidyPaths' };
  // Cmd-Option-P is Window > Palette in Glyphs, so it is left free; balance handles is in ⌘K.
  if (k === 'Enter') return { cmd: 'nodeType', type: shift && alt ? 'g2' : 'toggle' };
  if (k === 'Backspace' || k === 'Delete') return { cmd: 'delete', breakPath: shift, handlesOnly: cmd };
  return null;
}

/**
 * Whether a canvas command leaves its key to a control that has focus by the keyboard (issue #396): Enter presses the
 * control, and Backspace, Delete and a bare or Shift arrow mean nothing to it, so editing the selection from there
 * would surprise a keyboard user who is on a button, not on the drawing. Commands with Cmd, Ctrl or Option (undo, zoom,
 * the masters, Cmd-Arrow nudges) still act, since no control takes them, and so do Escape and J, which no control
 * takes either. A control focused by a click keeps every canvas key (src/ui/controls.js, data-focus-by).
 * @param {Record<string, any>} k a command from canvasKey
 * @param {KeyLike} e
 */
export function yieldsToControl(k, e) {
  if (k.cmd === 'nodeType' || k.cmd === 'delete') return true;
  if (k.cmd === 'nudge') return !e.metaKey && !e.ctrlKey && !e.altKey;
  return false;
}

/**
 * Whether a modal dialog covers the canvas (issue #1128). Then no key is for the canvas, wherever the focus is: on the
 * dialog, on a control in it, or on the page, where WebKit drops it after an undo.
 * @param {any} doc
 */
export const underModal = (doc) => Boolean(doc?.querySelector('dialog:modal'));

/** The kinds of input that take no text. */
const NO_TEXT = new Set(['button', 'checkbox', 'color', 'file', 'image', 'radio', 'range', 'reset', 'submit']);

/**
 * Whether the browser's own answer to a key under a modal dialog would lose work: leave or reload the page (Backspace and
 * Cmd-Left in WebKit, Alt-Left elsewhere, Cmd-Shift-R), or undo in a field behind the dialog. In a text field the key is the field's.
 * @param {any} e the key event
 */
export function harmsUnderModal(e) {
  const t = e.target ?? {};
  if (t.tagName === 'TEXTAREA' || (t.tagName === 'INPUT' && !NO_TEXT.has(t.type))) return false;
  const k = canvasKey(e);
  if (k?.cmd === 'nudge') return k.dx !== 0 && Boolean(e.metaKey || e.ctrlKey || e.altKey);
  return e.key === 'Backspace' || ['undo', 'redo', 'correctDirection'].includes(k?.cmd);
}

/**
 * Whether a beforeinput event is an undo or a redo of a field that does not have the focus (#1132). WebKit keeps one undo history
 * for all the fields of a page, so an undo in an empty field emptied the chat box, the message not sent yet with it.
 * @param {any} e
 */
export const undoesElsewhere = (e) => /^history/.test(e.inputType ?? '') && e.target !== e.target?.ownerDocument?.activeElement;

/**
 * Whether Select all is for the text of a pane, the chat or a scene view, and not for the canvas: on a control there
 * reached by the keyboard, or else when the last press of the pointer was on the text of a pane or the chat
 * and the canvas took no key since (data-pointer-in, which src/ui/controls.js sets). The page's selection does not say
 * where that press was: a redraw, a pane that closes or the browser's own Select all moves it.
 * @param {any} t the key event's target
 */
export function inPageText(t) {
  if (onKeyboardControl(t)) return Boolean(t.closest('.left-pane, .right-pane, .scene-view'));
  return t?.ownerDocument?.documentElement?.dataset?.pointerIn === 'text';
}

/**
 * Whether a key landed on a control of the chrome that has focus by the keyboard (data-focus-by, which
 * src/ui/controls.js sets), not on the canvas or the page. Reads only the target's fields, so tests pass a stand-in.
 * @param {any} t the key event's target
 */
export function onKeyboardControl(t) {
  const doc = t?.ownerDocument;
  return Boolean(t && t !== doc?.body && t !== doc?.documentElement && t.dataset?.focusBy === 'keyboard' && !t.closest?.('.stage'));
}
