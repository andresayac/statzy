/**
 * Links in a page: <a href="https://…">. The frame never follows one (it could
 * take the dashboard's own frame to another site): it asks the page around it,
 * which says where the link leads and opens it in a new tab. The server, the
 * frame and the page check an address the same way, here.
 */

/** Longest address a link may have, after its bindings are filled in. */
export const MAX_LINK = 2000;

/**
 * The fixed start of a link's address, as written in the page: https://, then a
 * host (and port) with no binding in it, then the end or a /, ? or #. Bindings
 * may come after it ({{r.id}} in a path or a query) but never decide the site.
 */
const LINK_START = /^https:\/\/([a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?)+)(?::\d{1,5})?(?=[/?#]|$)/i;

/** The host a link written in a page goes to, or null when it does not start as LINK_START says. */
export function linkHost(href: string): string | null {
  const m = LINK_START.exec(href.trim());
  return m ? m[1]!.toLowerCase() : null;
}

/**
 * An address a link may open: https, no user or password in it, at most
 * MAX_LINK characters; with a host given, only that host. Null otherwise.
 */
export function linkTarget(href: string, host?: string): URL | null {
  if (href.length > MAX_LINK) return null;
  let url: URL;
  try {
    url = new URL(href);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || url.username || url.password) return null;
  if (host !== undefined && url.hostname.toLowerCase() !== host) return null;
  return url;
}
