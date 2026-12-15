# Phosphor icons (vendored)

- What: the icons Stemma's chrome shows, each an SVG file from Phosphor's regular weight, copied as is. Kim chose Phosphor for every icon on 2026-12-15.
- Version 2.1.1 of the npm package `@phosphor-icons/core` (`assets/regular/*.svg`), published 29 March 2024, checked 2026-12-15. Source: https://github.com/phosphor-icons/core and https://phosphoricons.com
- Licence: MIT (`LICENSE`, copied from the package).
- Integrity of the package tarball: `sha512-v4ARvrip4qBCImOE5rmPUylOEK4iiED9ZyKjcvzuezqMaiRASCHKcRIuvvxL/twvLpkfnEODCOJp5dM4eZilxQ==`.
- Each file is a 256-unit square drawn with `fill="currentColor"`. The page paints one as a CSS mask over `currentColor` (`.icon` in `src/app.css`), so an icon takes the text colour and its size from the icon tokens in `src/tokens.css`.

Only the icons in use are here; `test/icons.test.js` fails on an icon class with no file and on a file no class names. To add one: `npm pack @phosphor-icons/core@2.1.1`, copy `package/assets/regular/<name>.svg` here, and add its `.icon-<name>` rule in the Icons section of `src/app.css`.
