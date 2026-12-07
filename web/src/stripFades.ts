/**
 * Strips that scroll sideways when their items do not fit (tab lists, the
 * settings menu and the wizard's steps on narrow screens) hide their scrollbar.
 * Without a sign, the items past the edge look like they are not there. Each
 * strip says which way it has more (data-more="left", "right" or "both"), for
 * the style sheet to fade that edge, and keeps its selected item in view. New
 * strips are found as pages draw them.
 */

const STRIPS = '.tabs, .settings-nav, .wizard-steps';
const SELECTED = '[aria-selected="true"], [aria-current="page"], [aria-current="step"], [aria-current="true"]';

const watched = new WeakSet<HTMLElement>();

function mark(strip: HTMLElement) {
  const over = strip.scrollWidth > strip.clientWidth + 1;
  const left = over && strip.scrollLeft > 1;
  const right = over && strip.scrollLeft + strip.clientWidth < strip.scrollWidth - 1;
  const more = left && right ? 'both' : left ? 'left' : right ? 'right' : '';
  if (more) strip.setAttribute('data-more', more);
  else strip.removeAttribute('data-more');
}

/** Brings the selected item into the strip's view, without moving the page. */
function showSelected(strip: HTMLElement) {
  const item = strip.querySelector<HTMLElement>(SELECTED);
  if (!item || strip.scrollWidth <= strip.clientWidth + 1) return;
  const from = item.offsetLeft - strip.offsetLeft;
  if (from < strip.scrollLeft || from + item.offsetWidth > strip.scrollLeft + strip.clientWidth) {
    strip.scrollLeft = Math.max(0, from - (strip.clientWidth - item.offsetWidth) / 2);
  }
}

function watch(strip: HTMLElement, resize: ResizeObserver, selection: MutationObserver) {
  if (watched.has(strip)) return;
  watched.add(strip);
  strip.addEventListener('scroll', () => mark(strip), { passive: true });
  resize.observe(strip);
  selection.observe(strip, { subtree: true, attributes: true, attributeFilter: ['aria-selected', 'aria-current'] });
  showSelected(strip);
  mark(strip);
}

export function watchStrips() {
  if (typeof ResizeObserver === 'undefined' || typeof MutationObserver === 'undefined') return;
  const resize = new ResizeObserver((entries) => {
    for (const e of entries) {
      const strip = e.target as HTMLElement;
      showSelected(strip);
      mark(strip);
    }
  });
  const selection = new MutationObserver((records) => {
    const strips = new Set(records.map((r) => (r.target as HTMLElement).closest<HTMLElement>(STRIPS)).filter((s): s is HTMLElement => s !== null));
    for (const strip of strips) {
      showSelected(strip);
      mark(strip);
    }
  });
  let queued = false;
  const scan = () => {
    queued = false;
    for (const strip of document.querySelectorAll<HTMLElement>(STRIPS)) watch(strip, resize, selection);
  };
  new MutationObserver(() => {
    if (queued) return;
    queued = true;
    requestAnimationFrame(scan);
  }).observe(document.body, { childList: true, subtree: true });
  scan();
}
