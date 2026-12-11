// Makes the web app's icons and the repository's social preview from the
// brand's SVG files, drawn by Chromium (playwright-core, which the platform
// already uses for PDF files). Run after changing a file in brand/:
//
//   pnpm brand:icons
//
// Writes web/public/ (favicon.svg, favicon.ico, apple-touch-icon.png,
// icon-192.png, icon-512.png, icon-maskable-512.png) and brand/social-preview.png.
import { readFileSync, writeFileSync } from 'node:fs';
import { chromium } from 'playwright-core';

const here = (p) => new URL(p, import.meta.url);
const icon = readFileSync(here('./statzy-icon.svg'), 'utf8');
const logo = readFileSync(here('./statzy-logo.svg'), 'utf8');

/** The icon with its mark at another scale: larger in a browser tab, smaller where the system masks it. */
const scaled = (scale, { radius = 300 } = {}) =>
  icon
    .replace('scale(0.9)', `scale(${scale})`)
    .replace('rx="300"', `rx="${radius}"`)
    .replace(/<title[^>]*>.*?<\/title>\s*/s, '');

// In a tab the mark fills the tile more, so it still reads at 16 pixels.
const favicon = scaled(1.02).replace(/ width="1360" height="1360"/, '').replace(' role="img" aria-labelledby="title"', '');
writeFileSync(here('../web/public/favicon.svg'), favicon);

const browser = await chromium.launch();
const page = await browser.newPage({ deviceScaleFactor: 1 });

async function png(svg, size) {
  await page.setViewportSize({ width: size, height: size });
  const sized = svg.replace(/<svg([^>]*?)( width="\d+" height="\d+")?( viewBox)/, `<svg$1 width="${size}" height="${size}"$3`);
  await page.setContent(`<html><body style="margin:0;background:transparent">${sized}</body></html>`);
  return page.screenshot({ omitBackground: true, clip: { x: 0, y: 0, width: size, height: size } });
}

const small = { 16: await png(favicon, 16), 32: await png(favicon, 32), 48: await png(favicon, 48) };
writeFileSync(here('../web/public/apple-touch-icon.png'), await png(scaled(0.9, { radius: 0 }), 180));
writeFileSync(here('../web/public/icon-192.png'), await png(scaled(0.9), 192));
writeFileSync(here('../web/public/icon-512.png'), await png(scaled(0.9), 512));
// Maskable: a full square, the mark inside the safe circle (80% of the side).
writeFileSync(here('../web/public/icon-maskable-512.png'), await png(scaled(0.7, { radius: 0 }), 512));

// favicon.ico: an icon directory with the three small PNG files inside.
const images = [16, 32, 48].map((s) => ({ size: s, data: small[s] }));
const header = Buffer.alloc(6 + 16 * images.length);
header.writeUInt16LE(0, 0);
header.writeUInt16LE(1, 2);
header.writeUInt16LE(images.length, 4);
let offset = header.length;
images.forEach(({ size, data }, i) => {
  const at = 6 + 16 * i;
  header.writeUInt8(size, at);
  header.writeUInt8(size, at + 1);
  header.writeUInt8(0, at + 2);
  header.writeUInt8(0, at + 3);
  header.writeUInt16LE(1, at + 4);
  header.writeUInt16LE(32, at + 6);
  header.writeUInt32LE(data.length, at + 8);
  header.writeUInt32LE(offset, at + 12);
  offset += data.length;
});
writeFileSync(here('../web/public/favicon.ico'), Buffer.concat([header, ...images.map((x) => x.data)]));

// The repository's social preview (GitHub: Settings › Social preview), 1280 × 640.
const font = (weight) =>
  readFileSync(here(`../node_modules/@fontsource/space-grotesk/files/space-grotesk-latin-${weight}-normal.woff2`)).toString('base64');
await page.setViewportSize({ width: 1280, height: 640 });
await page.setContent(`<html><head><style>
  @font-face { font-family: 'Space Grotesk'; font-weight: 500; src: url(data:font/woff2;base64,${font(500)}) format('woff2'); }
  @font-face { font-family: 'Space Grotesk'; font-weight: 600; src: url(data:font/woff2;base64,${font(600)}) format('woff2'); }
  body { margin: 0; width: 1280px; height: 640px; display: flex; align-items: center; gap: 64px; padding: 0 96px; box-sizing: border-box;
         background: #F3FAF7; font-family: 'Space Grotesk', sans-serif; color: #0B2E33; }
  svg { width: 420px; height: auto; flex: none; }
  h1 { margin: 0; font-size: 120px; font-weight: 600; letter-spacing: -0.035em; line-height: 1; }
  p { margin: 28px 0 0; font-size: 34px; font-weight: 500; line-height: 1.3; color: #12535C; max-width: 620px; }
</style></head><body>${logo.replace(/ width="1200" height="780"/, '')}<div><h1>Statzy</h1>
<p>Ask for a report in your own words and get it from your own data.</p></div></body></html>`);
// Runs in the page, where document is.
await page.evaluate(() => globalThis.document.fonts.ready);
writeFileSync(here('./social-preview.png'), await page.screenshot());

await browser.close();
console.log('icons written to web/public, social preview to brand/social-preview.png');
