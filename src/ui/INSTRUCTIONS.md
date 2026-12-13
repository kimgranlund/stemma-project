# Mounting a piece of the page (P7)

The rule is P7 in `.claude/rules/state.md`; the check is `listener-signal`. The recipe:

1. A mount makes one `AbortController` and returns `dispose: () => ac.abort()`. A control mounted by its owner may take the owner's `signal` instead, or make a child of it with `childController(signal)` from `redraw.js` and still return its own dispose.
2. Pass `{ signal }` to every `addEventListener`.
3. Hand a subscription's stop to the signal: `signal.addEventListener('abort', stop, { once: true })`. Do the same for a `MutationObserver` (`disconnect`), a timer (`clearTimeout`) and a request still in flight (`stop` or `abort`). A callback that can arrive late (a fetch, a queued microtask, a retry) checks `signal.aborted` before it draws.
4. Markup drawn again from scratch (`innerHTML`, `replaceChildren`) takes a signal of its own, not the mount's: make `const scope = redrawScope(signal)` once and call `scope(host)` at the start of each drawing, which aborts the last drawing's listeners. With the mount's signal, every drawing's listeners stay reachable until the mount goes.
5. Lines that are only ever appended (the chat log) take no listener each: one delegated listener on the container, looking up a handler per element in a `WeakMap`.
6. Listeners that live only as long as a gesture (a resize drag) share one child controller, aborted when the gesture ends however it ends.
7. `npm run validate`; for a panel, its browser smoke.
