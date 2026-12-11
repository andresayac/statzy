/*
 * The page as a picture (a PNG), drawn in the frame itself: a copy of the page with its computed styles written in,
 * drawn through an SVG on a canvas. Nothing leaves the frame but the image. The frame cannot load anything, so text
 * uses the system's fonts. runtime.ts says when it cannot be made, in the page's language.
 */

/** The image copies the style of every element: past these, it is refused with a reason rather than left to fail. */
export const SNAPSHOT_MAX_ELEMENTS = 20_000;
/** Browsers do not draw a canvas much taller than this. */
export const SNAPSHOT_MAX_SIDE = 32_000;
const SVG_NS = 'http://www.w3.org/2000/svg';

/** Properties every browser passes from an element to its children: a child that has its parent's value needs none of its own. */
const INHERITED = new Set([
  'color', 'font-family', 'font-size', 'font-style', 'font-weight', 'font-stretch', 'font-variant', 'font-variant-ligatures',
  'font-variant-caps', 'font-variant-numeric', 'font-variant-east-asian', 'font-variant-alternates', 'font-variant-position',
  'font-feature-settings', 'font-kerning', 'font-optical-sizing', 'font-variation-settings', 'font-size-adjust', 'font-palette',
  'font-synthesis', 'font-synthesis-weight', 'font-synthesis-style', 'font-synthesis-small-caps', 'line-height', 'letter-spacing',
  'word-spacing', 'text-align', 'text-align-last', 'text-indent', 'text-transform', 'text-rendering', 'text-shadow', 'white-space',
  'white-space-collapse', 'text-wrap', 'text-wrap-mode', 'text-wrap-style', 'word-break', 'overflow-wrap', 'word-wrap', 'hyphens',
  'line-break', 'direction', 'writing-mode', 'text-orientation', 'visibility', 'cursor', 'pointer-events', 'caret-color',
  'accent-color', 'color-scheme', 'list-style-type', 'list-style-position', 'list-style-image', 'border-collapse', 'border-spacing',
  'caption-side', 'empty-cells', 'quotes', 'tab-size', 'orphans', 'widows', 'image-rendering', 'print-color-adjust',
  '-webkit-print-color-adjust', '-webkit-font-smoothing', '-webkit-text-fill-color', '-webkit-text-stroke-color',
  '-webkit-text-stroke-width', '-webkit-locale', 'text-underline-position', 'text-decoration-skip-ink', 'text-emphasis-color',
  'text-emphasis-position', 'text-emphasis-style', 'ruby-position', 'paint-order', 'fill', 'fill-opacity', 'fill-rule', 'stroke',
  'stroke-width', 'stroke-opacity', 'stroke-dasharray', 'stroke-dashoffset', 'stroke-linecap', 'stroke-linejoin',
  'stroke-miterlimit', 'text-anchor', 'clip-rule', 'color-interpolation', 'color-interpolation-filters', 'shape-rendering',
  'marker-start', 'marker-mid', 'marker-end',
]);

/**
 * What each tag looks like with none of the page's styles: elements in a shadow
 * root (the page's style sheet does not reach it) under a host that resets
 * what they inherit, as the image's own document will.
 */
function styleBaselines() {
  const host = document.createElement('div');
  host.style.cssText = 'all: initial; position: absolute; left: -100000px; top: 0; width: 1000px;';
  const root = host.attachShadow({ mode: 'open' });
  const svg = document.createElementNS(SVG_NS, 'svg');
  root.appendChild(svg);
  document.body.appendChild(host);
  const known = new Map<string, CSSStyleDeclaration>();
  return {
    of(el: Element): CSSStyleDeclaration {
      const inSvg = el.namespaceURI === SVG_NS;
      const key = `${inSvg ? 'svg:' : ''}${el.localName}`;
      let css = known.get(key);
      if (!css) {
        const probe = inSvg ? document.createElementNS(SVG_NS, el.localName) : document.createElement(el.localName);
        (inSvg && el.localName !== 'svg' ? svg : root).appendChild(probe);
        css = getComputedStyle(probe);
        known.set(key, css);
      }
      return css;
    },
    remove: () => host.remove(),
  };
}

type Baselines = ReturnType<typeof styleBaselines>;

/**
 * Writes the properties the copy would not get by itself: those that differ from
 * what it inherits (for inherited ones) or from its tag's plain look (for the rest).
 * Writing all of them, on every element, made the image too heavy to draw.
 */
function writeStyles(css: CSSStyleDeclaration, to: CSSStyleDeclaration, base: CSSStyleDeclaration, parent: CSSStyleDeclaration | null) {
  for (let i = 0; i < css.length; i++) {
    const prop = css.item(i);
    if (prop === 'content') continue;
    const value = css.getPropertyValue(prop);
    const inherits = parent ? parent.getPropertyValue(prop) : base.getPropertyValue(prop);
    if (INHERITED.has(prop) ? value === inherits : value === inherits && value === base.getPropertyValue(prop)) continue;
    to.setProperty(prop, value);
  }
}

function copyStyles(from: Element, to: Element, parent: CSSStyleDeclaration | null, baselines: Baselines) {
  const css = getComputedStyle(from);
  const style = (to as HTMLElement | SVGElement).style;
  if (style) writeStyles(css, style, baselines.of(from), parent);
  for (let i = 0; i < from.children.length; i++) {
    const b = to.children[i];
    if (b) copyStyles(from.children[i]!, b, css, baselines);
  }
  // Text the style sheet adds (the warning sign before a note) is not in the page: the copy gets it as text.
  if (!(from instanceof HTMLElement)) return;
  for (const which of ['::before', '::after'] as const) {
    const pseudo = getComputedStyle(from, which);
    const m = /^"((?:[^"\\]|\\.)*)"/.exec(pseudo.content);
    if (!m) continue;
    const span = document.createElement('span');
    span.textContent = m[1]!.replace(/\\(.)/g, '$1');
    writeStyles(pseudo, span.style, baselines.of(span), css);
    if (which === '::before') to.insertBefore(span, to.firstChild);
    else to.appendChild(span);
  }
}

/** A copy of the page with every style it needs written in: the page on screen may move again once it is made. */
export function styledCopy(page: HTMLElement): HTMLElement {
  const clone = page.cloneNode(true) as HTMLElement;
  const baselines = styleBaselines();
  try {
    copyStyles(page, clone, null, baselines);
  } finally {
    baselines.remove();
  }
  return clone;
}

/** The copy drawn as a PNG, as a data: address; null when the browser gives no canvas to draw on. */
export async function pictureOf(clone: HTMLElement, width: number, height: number): Promise<string | null> {
  // Controls only for the screen (selection boxes, edit bars) are left out of the image.
  clone.querySelectorAll('.pt-select-hover, .pt-select-select, .pt-edit-bar, .pt-drop-line, .pt-player').forEach((n) => n.remove());
  const background = getComputedStyle(document.body).backgroundColor;
  const xml = new XMLSerializer().serializeToString(clone);
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">` +
    `<foreignObject x="0" y="0" width="100%" height="100%">` +
    `<div xmlns="http://www.w3.org/1999/xhtml" style="width:${width}px;height:${height}px;background:${background};padding:0;margin:0">${xml}</div>` +
    `</foreignObject></svg>`;
  const image = new Image();
  image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  await image.decode();
  // Twice the resolution, within what browsers allow for one canvas.
  const scale = Math.max(1, Math.min(2, 16_000 / height, 16_000 / width));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(width * scale);
  canvas.height = Math.round(height * scale);
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.fillStyle = background;
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.scale(scale, scale);
  ctx.drawImage(image, 0, 0);
  return canvas.toDataURL('image/png');
}
