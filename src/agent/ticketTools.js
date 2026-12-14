// The session's ticket tool (docs/design/problems-and-diagnostics.md, "Tickets the agent drafts"):
// the agent drafts a ticket of one of the kinds in src/diag/ticketKinds.json (bug, feature,
// question), field by field, and the page shows it as a card in the chat whose one button opens
// the Report form filled in. Nothing leaves the page here: the person reviews the draft and opens
// the GitHub issue themselves.

import { checkTicket, ticketBody, ticketKind } from '../diag/tickets.js';
/** @import { TicketCard } from '../diag/tickets.js' */

/** shared: the session's state and helpers, built by createSession in session.js. */
export function ticketTools(shared) {
  const { s, emit } = shared;
  let count = 0; // drafts outlive the font: their handles never count from 1 again in a session

  return {
    /**
     * Draft a ticket for the person to review and file.
     *   kind     bug | feature | question (src/diag/ticketKinds.json)
     *   title    one line
     *   fields   the kind's fields by id, each Markdown text; a required one must be there
     *   labels   more of the repository's labels (area:treatments); the kind's own always come along
     *   images   refs (sha256:…) of chat images to attach to the report JSON
     * The page shows a card in the chat with one button that opens the Report form filled in.
     * @param {{ kind?: string, title?: string, fields?: Record<string, unknown>, labels?: string[] | string, images?: string[] | string }} [input]
     */
    ticket(input = {}) {
      const d = checkTicket(input, { by: (shared.callerNow() === 'person' ? 'person' : 'agent') });
      // With the chat's image shelf attached, a ref it does not hold is named, so the agent can say so.
      const missing = s.images ? d.images.filter((i) => !s.images.get(i)) : [];
      const id = `$d${++count}`;
      /** @type {TicketCard} */
      const draft = { id, ...d, kindLabel: ticketKind(d.kind)?.label ?? d.kind, body: ticketBody(d.kind, d.fields), by: (shared.callerNow() === 'person' ? 'person' : 'agent'), at: Date.now() };
      s.tickets.set(id, draft);
      s.log.push({ tool: 'ticket', ticket: id });
      const shown = shared.api?.canvas.offerDraft(draft) ?? false;
      emit('ticket');
      return {
        draft: id, kind: draft.kindLabel, title: d.title, fields: Object.keys(d.fields), labels: d.labels,
        ...(d.images.length ? { images: d.images.length } : {}),
        ...(missing.length ? { note: `The chat has no image ${missing.join(', ')}; the form leaves it out.` } : {}),
        next: shown
          ? 'A card with the draft is in the chat. Its button opens the Report form filled in; the person reviews it and opens the GitHub issue. Nothing is sent until they do. Say so in a line; do not paste the ticket into your reply.'
          : 'No page is attached, so the draft is kept in the session; the person opens it from the app.',
      };
    },
  };
}
