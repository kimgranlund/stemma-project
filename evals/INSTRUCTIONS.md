# Adding an eval case

1. Add the case to `geometric.json` next to its category: `id`, `category`, `request` in the designer's words, the reference `calls` in CLI spelling, and `expect` assertions on the result and the font.
2. Assert geometry (node counts, positions, compatibility, metrics), not the text of calls, so any correct translation passes.
3. Write the file with `json.dumps(indent=1, ensure_ascii=True)` (or keep its formatting) so the diff shows only your case.
4. `npm run eval`.
