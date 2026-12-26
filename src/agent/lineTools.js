// The session's command tool: one line of the command line, as whoever is running (docs/design/chat-commands.md, "The tool").
//
//   command(line)   runToolLine in cli.js, which refuses what a tool's line may not hold and writes the line in the script

import { runToolLine } from './cli.js';

/** shared: the session's state and helpers, built by createSession in session.js. */
export function lineTools(shared) {
  return {
    /**
     * Run one command, or one pipeline, as the caller whose call is running now. It is read here, before anything waits.
     * @param {string} line @param {{ record?: boolean }} [opts]
     */
    command(line, { record = true } = {}) {
      const { caller, turn, hold, replay } = shared.whoNow();
      return runToolLine(shared.api, line, { record, by: caller, turn, hold, replay });
    },
  };
}
