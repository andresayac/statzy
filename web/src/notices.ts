import { isNoticeCode } from '../../src/shared/chat';
import { t, type MessageKey } from './i18n';

/**
 * Notices the assistant sends while it answers (it stopped, the conversation got
 * long, another model answered…), by the server's code. The interface has its own
 * text for each, in every language; a notice it does not know yet (from a newer
 * server) shows as the server wrote it. The chat and the creation wizard both use it.
 */
/** A notice of the assistant in the interface language, when there is a text for its code. */
export function noticeText(code: string, message: string): string {
  return isNoticeCode(code) ? t(`chat.notice.${code}` satisfies MessageKey) : message;
}
