# Statzy's brand

Statzy's mark is three report bars. The middle one ends in a spark, standing for the assistant that writes the report.

| File | What it is |
|---|---|
| `statzy-logo.svg` | The mark, for light backgrounds. |
| `statzy-logo-dark.svg` | The mark for dark backgrounds. The top bar is light. |
| `statzy-icon.svg` | The mark on its tile, for square icons: browser tab, phone, installed app. |
| `social-preview.png` | The repository's social preview (1280 × 640). Upload it on GitHub in Settings › Social preview. |
| `icons.mjs` | Makes the app's icons in `web/public/`, and `social-preview.png`, from the SVG files. |

## Colors

| Part | Light background | Dark background | On the tile |
|---|---|---|---|
| Top bar | `#12535C` | `#BDF2E0` | `#E3FBF2` |
| Bar with the spark | `#06AD7D` | `#06AD7D` | `#2BD39D` |
| Bottom bar | `#59CFA9` | `#59CFA9` | `#7FE0BF` |
| Tile | — | — | `#12535C` |

The web app draws the mark from `web/src/brand.tsx`, in these colors, in both themes.

## Changing it

Edit the SVG files, then run `pnpm brand:icons`. It uses the Chromium that `npx playwright install chromium` installs, and writes:

- `favicon.svg` and `favicon.ico` (16, 32 and 48 pixels);
- `apple-touch-icon.png`;
- `icon-192.png`, `icon-512.png` and `icon-maskable-512.png`;
- `social-preview.png`.

If the shapes change, update the paths in `web/src/brand.tsx` too.
