import type { Migration } from './types.js';

export default {
  version: 59,
  sql: `
-- The language each person chose for the interface, wherever they sign in;
-- the emails they get come in it too. NULL: they have not chosen one, and
-- their team's language applies.
ALTER TABLE users ADD COLUMN language text;
`,
} satisfies Migration;
