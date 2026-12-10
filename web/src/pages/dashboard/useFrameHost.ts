import { useEffect, useState, type RefObject } from 'react';
import type { RenderMessage } from '../../../../src/shared/frame-protocol';
import { answerScriptRequest } from '../../frameScripts';

/**
 * The page's side of a small frame (an analysis answer's chart, a component's
 * example): it answers the frame's request for scripts, waits for it to be
 * ready, sends what to draw (again whenever that changes) and follows its
 * height within bounds. The dashboard's own frame (frame.tsx) does more.
 * Pass the message memoized: a new object draws again.
 */
export function useFrameHost(
  ref: RefObject<HTMLIFrameElement | null>,
  o: { message: Omit<RenderMessage, 'type'> | null; minHeight?: number; maxHeight: number; initialHeight?: number },
): { ready: boolean; height: number } {
  const [ready, setReady] = useState(false);
  const [height, setHeight] = useState(o.initialHeight ?? 240);
  const min = o.minHeight ?? 80;
  const max = o.maxHeight;

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      const frame = ref.current?.contentWindow;
      if (!frame || event.source !== frame) return;
      const msg = event.data as { type?: string; height?: unknown } | null;
      if (answerScriptRequest(msg, frame)) return;
      if (msg?.type === 'ready') setReady(true);
      if (msg?.type === 'height' && typeof msg.height === 'number') setHeight(Math.min(Math.max(msg.height, min), max));
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [ref, min, max]);

  useEffect(() => {
    if (!ready || !o.message) return;
    ref.current?.contentWindow?.postMessage({ type: 'render', ...o.message }, '*');
  }, [ready, o.message, ref]);

  return { ready, height };
}
