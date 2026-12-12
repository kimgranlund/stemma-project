# Adding words

1. A concept goes in the scheme it belongs to in `schemes/`, with `prefLabel` in Glyphs' words and UFO names in `altLabel`. Give it a camelCase `code` (the name code uses, such as `inkTrap`) and an `id` made from the scheme and that code in kebab case (`treatment:ink-trap`). `broader` and `related` name other concepts by `id`; fields code reads (`of`, `appliesTo`, `unit`, `default.property`) use the `code`.
2. An operation concept has the op's name, namespace, effects and masters; `npm run validate` checks they match the registry.
3. Never guess a word: an unknown word goes to the queue (`queue.js`) for a person to place.
4. A new scheme is a new JSON file in `schemes/`; run `node scripts/build-registries.mjs` to add it to `schemes.generated.js`, which `index.js` reads. Don't import schemes by hand.
5. `npm run validate` runs `scripts/validate-vocab.mjs` and `build-registries.mjs --check`.
