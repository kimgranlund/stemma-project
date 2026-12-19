// What the agent sees of the screen around the canvas (docs/design/agent-tool-api.md, "What the
// agent sees of the screen"): the scene and split, the open left pane, the right tab, the canvas
// tool and the view modes that are on, read from the session state; and the UI manifest the page
// hands over (src/ui/uiManifest.js) so each id has a label and a one-line title. Three outputs:
// context.view (screenNow), describe("ui") (screenManifest) and the note that goes with a chat
// message when the view changed (screenNote). Outside the page there is no manifest and no pane,
// tab or tool; the scene and modes still read from the state.

import { SCENES, sceneById } from '../core/scenes.js';

/** @typedef {{ id: string, label: string, title?: string, reads?: string[] }} UiPart */
/** @typedef {{ scenes: UiPart[], panes: UiPart[], tabs: UiPart[], tools: UiPart[], modes: UiPart[] }} UiManifest */

/**
 * The screen helpers over one session's state.
 * @param {any} s the session state (sessionState.js)
 */
export function screenHelpers(s) {
  /** The ids of the view modes that are on, in the manifest's order (src/ui/uiManifest.js VIEW_MODES). */
  function modesOn() {
    return [
      s.allMasters && 'allMasters',
      s.cutMode && 'cutMode',
      s.showZones && 'showZones',
      s.hidden?.length && 'partsHidden',
      s.inspect && 'inspect',
      s.proofKerning === false && 'proofUnkerned',
      s.proofFeatures?.calt === false && 'proofUnshaped',
    ].filter(Boolean);
  }

  /**
   * The view as ids, for context.view: { scene, split?, focus?, pane?, tab?, tool?, modes }.
   * pane is null when the page reports the left pane closed, and left out outside the page.
   */
  function screenNow() {
    const ui = s.ui ?? {};
    return {
      scene: s.scene,
      ...(s.split ? { split: s.split, focus: s.focus } : {}),
      ...(ui.manifest ? { pane: ui.pane ?? null, tab: ui.tab, tool: ui.tool } : {}),
      modes: modesOn(),
    };
  }

  /** describe("ui"): every part of the screen with what it shows, and what is showing now. */
  function screenManifest() {
    const m = s.ui?.manifest;
    if (!m) {
      return {
        scenes: SCENES.map((x) => ({ id: x.id, label: x.label, title: x.title, edits: x.canvas })),
        now: screenNow(),
        note: 'No page is attached (the command line or a test), so there are no panes, tabs or tools to report.',
      };
    }
    return { ...m, now: screenNow(), more: 'A pane\'s reads names the tools that give what it shows. view opens a pane, shows a tab, takes a tool or zooms, by these ids, as a click would.' };
  }

  /** @param {keyof UiManifest} list @param {string | null | undefined} id */
  const part = (list, id) => (id ? s.ui?.manifest?.[list]?.find((/** @type {UiPart} */ x) => x.id === id) ?? null : null);

  /**
   * The view as a note for one chat message, or null outside the page. The chat sends it only when
   * it differs from the newest one in the conversation (src/agent/chat.js), so it costs tokens once
   * per change of view, not per message.
   */
  function screenNote() {
    if (!s.ui?.manifest) return null;
    const now = screenNow();
    const scene = sceneById(now.scene);
    const bits = [`Scene: ${scene?.label ?? now.scene}${scene?.title ? ` (${scene.title})` : ''}`];
    if (now.split) bits.push(`split with ${sceneById(now.split)?.label ?? now.split}, the ${now.focus} half focused`);
    const pane = part('panes', now.pane);
    // A pane group is in view by its own id only when it shows its subpanes together, so their reads add up; one pane's
    // reads are alternatives.
    const reads = pane?.reads?.join(pane.subpanes ? ' and ' : ' or ');
    bits.push(pane ? `Left pane: ${pane.label} (${pane.title}${reads ? `; read it with ${reads}` : ''})` : 'Left pane: closed');
    const tab = part('tabs', now.tab);
    if (tab) bits.push(`Right tab: ${tab.label}`);
    const tool = part('tools', now.tool);
    if (tool) bits.push(`Tool: ${tool.label}`);
    if (now.modes.length) bits.push(`Modes on: ${now.modes.map((id) => part('modes', id)?.label ?? id).join(', ')}`);
    return `[View when this message was sent] ${bits.join('. ')}. "This pane", "this view" and "this tool" mean these. It holds until a newer view note; describe("ui") lists every part of the screen.`;
  }

  return { screenNow, screenManifest, screenNote };
}
