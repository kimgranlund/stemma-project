// The canvas keyboard map: which key press means which canvas command. It is
// pure (a key event's fields in, a command out), so the shortcuts are tested
// without a DOM and the Select tool only carries the command out.
//
//   canvasKey(e, { mac })  -> { cmd, ...params } | null
//   cmdKey(e, mac)         Cmd on a Mac, Ctrl elsewhere
//
// The letters follow Glyphs where its Handbook names them; the comparison,
// the sources with dates and Stemma's own choices are in the Keyboard
// shortcuts section of docs/design/bezier-editor-spec.md. Keys with Option
// are matched by key code (e.code): on a Mac Option changes the character,
// so Option-P arrives as e.key "π".

const IS_MAC = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);

/** @typedef {{ key: string, code?: string, metaKey?: boolean, ctrlKey?: boolean, altKey?: boolean, shiftKey?: boolean }} KeyLike */

/** @param {KeyLike} e @param {boolean} [mac] */
export const cmdKey = (e, mac = IS_MAC) => !!(mac ? e.metaKey : e.ctrlKey);

const ARROWS = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] };

/**
 * What a key press asks of the canvas, or null when it is not a canvas shortcut.
 * State (a selection, the cut mode, a clipboard) is the caller's to check.
 * @param {KeyLike} e
 * @param {{ mac?: boolean }} [o]
 * @returns {Record<string, any> | null}
 */
export function canvasKey(e, { mac = IS_MAC } = {}) {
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
