# Adding words

1. A concept goes in the scheme it belongs to in `schemes/`, with `prefLabel` in Glyphs' words and UFO names in `altLabel`.
2. An operation concept has the op's name, namespace, effects and masters; `npm run validate` checks they match the registry.
3. Never guess a word: an unknown word goes to the queue (`queue.js`) for a person to place.
4. `npm run validate` runs `scripts/validate-vocab.mjs`.
