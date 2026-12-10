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

export function isNoticeCode(code: string): code is NoticeCode {
  return (NOTICE_CODES as readonly string[]).includes(code);
}
