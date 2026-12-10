import type { ConversationMode } from '../../api';

/**
 * The addresses of conversations, in one place: beside a dashboard's draft, on
 * the analysis page, in the creation wizard, or on the assistant's page.
 */

const q = (id: string) => `chat=${encodeURIComponent(id)}`;

/** A conversation beside the draft of the dashboard it works on. */
export const draftChatHref = (dashboard: string, id: string) => `/d/${encodeURIComponent(dashboard)}?version=draft&${q(id)}`;

/** A conversation on one of the assistant's own pages. */
export const pageChatHref = (page: 'analysis' | 'assistant' | 'new', id: string) => `/${page}?${q(id)}`;

/** Where a conversation of a list opens, from what it is. */
export function conversationHref(c: { id: string; mode: ConversationMode; dashboard?: string | null }): string {
  if (c.mode === 'analysis') return pageChatHref('analysis', c.id);
  if (c.dashboard) return draftChatHref(c.dashboard, c.id);
  return pageChatHref(c.mode === 'create' ? 'new' : 'assistant', c.id);
}
