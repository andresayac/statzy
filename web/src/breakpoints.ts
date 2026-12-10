/**
 * The window widths the app's layout changes at, the same ones styles.css uses. Written as ranges
 * ("width < 768px" / "width >= 768px"), so a window exactly at an edge is on one side only.
 *
 * 480: small phones · 640: phones (panels become sheets) · 768: the menu goes over the page ·
 * 900: pages go to one column · 1024: tabs fold into a switcher, panels cover the page ·
 * 1100: the studio's properties float over the canvas · 1280 and 1440: room for side columns · 1480: the studio's
 * outline has a column of its own.
 */
export const MEDIA = {
  /** Phones: side panels open as sheets from the bottom. */
  phone: '(width < 640px)',
  /** The menu sits beside the page (and a short window does not count as one that has room). */
  menuBeside: '(width >= 768px) and (height >= 560px)',
  /** One column for pages with a side list (the guide reader). */
  oneColumn: '(width < 900px)',
  /** Tablets and below: a side panel covers the page. */
  covered: '(width < 1024px)',
  /** The studio's properties float over the canvas instead of taking a column. */
  studioNarrow: '(width < 1100px)',
  /**
   * The studio's outline folds above the canvas: with its column and the properties' beside it, a laptop's canvas
   * (617 px at 1280) drew the page in another layout than the one people read.
   */
  outlineFolds: '(width < 1480px)',
  /** A docked panel leaves the dashboard little room: the menu folds. */
  docksTight: '(1024px <= width < 1440px)',
} as const;
