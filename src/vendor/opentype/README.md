# opentype.js (vendored)

- Version 2.0.1, from the npm package `opentype.js` (`dist/opentype.min.mjs`), published 10 December 2026. Source: https://github.com/opentypejs/opentype.js
- Licence: MIT (`LICENSE`, copied from the package).
- Changed: the last line, `//# sourceMappingURL=opentype.min.mjs.map`, is removed because the map is not vendored. Nothing else.
- SHA-256 of the package's file: `9329bba8e45aa1d186eb82be14ff09cb07109d817d23a5c398d4c31924ef69f9`. SHA-256 of this copy is checked by `test/export.test.js`.
- Size: 245 KB, 68 KB gzipped. Loaded by dynamic `import()` only when a sample compare reads a built font (`src/export/proof.js`), and by the tests to read fonts back.

Stemma uses it only to read fonts: the sample compare reads a built font's bytes with it (`src/export/proof.js`). Since 17 December 2026 Stemma writes every table itself, the `CFF ` table included (`src/export/cffWrite.js`; Kim's choice, `docs/design/stemma-project-folder.md`, Decisions). The tests also use its parser to read exported fonts back, as a reader independent of Stemma's own writers.

To update: `npm pack opentype.js@<version>`, copy `package/dist/opentype.min.mjs` and `package/LICENSE` here, remove the sourceMappingURL line, and update this file and the hash in the test.
- Added beside it: `opentype.min.d.mts`, types that leave the vendored build open (`any`), so `tsc` checks our code and not the minified file.
