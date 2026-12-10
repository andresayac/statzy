import type { Migration } from './types.js';

export default {
  version: 34,
  sql: `
-- A share link may be embedded in other sites: the sites (origins) whose pages
-- may show it in a frame; none: it opens only on its own. With a signing secret
-- (sealed with the server's key), each view must carry a token the site's server
-- signs with it, which may fix filters to values the viewer cannot change.
ALTER TABLE share_links ADD COLUMN embed_sites text[] NOT NULL DEFAULT '{}';
ALTER TABLE share_links ADD COLUMN embed_secret text;
`,
} satisfies Migration;
