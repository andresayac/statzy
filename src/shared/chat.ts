/**
 * Notices the assistant sends while it answers, by code: the server sends
 * them and the web app has a text of its own for each, in every language.
 */
export const NOTICE_CODES = [
  'refusal',
  'limit',
  'max_steps',
  'truncated',
  'stopped',
  'fallback',
  'budget',
  'turn_budget',
  'model_changed',
  'long_conversation',
  'compacted',
  'context_full',
] as const;

export type NoticeCode = (typeof NOTICE_CODES)[number];

/** Notices that end a turn before its answer is whole, and so say how it ended: the turn can be tried again or continued. */
export const TURN_ENDINGS: ReadonlySet<string> = new Set(['stopped', 'limit', 'refusal', 'max_steps', 'budget', 'turn_budget', 'truncated', 'context_full']);

export function isNoticeCode(code: string): code is NoticeCode {
  return (NOTICE_CODES as readonly string[]).includes(code);
}

/**
 * How full a conversation is, in tokens of its last request: past the first
 * mark the API leaves older tool results out of what the model reads, past the
 * second it summarizes the earlier part. The chat shows both marks.
 */
export const CONTEXT_TRIM_AT = 150_000;
export const CONTEXT_SUMMARY_AT = 400_000;
