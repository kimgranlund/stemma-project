// What the agent hears with the next message to it, and not before (docs/design/screen-layout.md, "A rejected export
// starts no answer"). A message takes along what waits when it is sent; what comes while its answer runs waits for the
// one after. A message the chat did not keep told the agent nothing, so what it took still waits.

/** What waits, for one chat. of: the project it was said in, as it was opened (any value that is another one once a project opens). */
export function createCarried() {
  /** @type {{ text: string, of: unknown }[]} */
  let waiting = [];
  return {
    /** @param {string} text @param {unknown} of */
    hold(text, of) { waiting.push({ text, of }); },
    /**
     * What goes with a message sent now. What was said before a project was opened is dropped: its handles ($p1) count again.
     * @param {unknown} of @returns {{ texts: string[], kept: () => void }} kept: call it once the chat has kept the message
     */
    take(of) {
      waiting = waiting.filter((w) => w.of === of);
      const taken = [...waiting];
      return { texts: taken.map((w) => w.text), kept: () => { waiting = waiting.filter((w) => !taken.includes(w)); } };
    },
  };
}
