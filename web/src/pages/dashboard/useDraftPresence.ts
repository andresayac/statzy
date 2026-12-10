import { useEffect, useRef, useState } from 'react';
import { api, type DraftPresence } from '../../api';

/** How often a window with the draft open says it is still there, while it is in front. */
export const BEAT_MS = 4_000;

export type Present = DraftPresence['people'];

/**
 * An id for this window, made once. crypto.randomUUID exists only in secure
 * contexts (https, localhost): an installation reached over plain http on its
 * network lacks it, and calling it broke every dashboard there.
 * getRandomValues is everywhere.
 */
export function windowId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return `w-${Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')}`;
}

/**
 * Editing a draft with others (CRE-15): while the draft is on screen and the
 * person can edit it, this window says every few seconds that it is there,
 * whether its person edits and which block they work on. The answer says who
 * else has the draft open, and the newest draft version: one newer than the
 * page knows (someone else saved, or the person in another window) is passed
 * on, so the page reads it. A window behind others' does not ask; it asks at
 * once when it comes to the front. Closing it says it is gone.
 */
export function useDraftPresence(o: {
  name: string;
  /** The draft is on screen, and the person can edit it. */
  enabled: boolean;
  editing: boolean;
  /** The block the person works on, while editing. */
  block: string | null;
  /** The newest draft version this page knows. */
  known: () => number | null;
  /** A newer draft than the page knows was saved. */
  onNewer: (p: DraftPresence) => void;
}): Present {
  const [present, setPresent] = useState<Present>([]);
  const client = useRef('');
  client.current ||= windowId();
  const now = useRef(o);
  now.current = o;
  const beatRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    if (!o.enabled) {
      setPresent([]);
      return;
    }
    const name = o.name;
    let stopped = false;
    let timer: number | undefined;
    let inFlight = false;
    const beat = async () => {
      window.clearTimeout(timer);
      if (stopped) return;
      if (document.visibilityState === 'visible' && !inFlight) {
        inFlight = true;
        try {
          const { editing, block } = now.current;
          const p = await api.presence(name, { client: client.current, editing, block: editing ? block : null });
          if (stopped) return;
          setPresent(p.people);
          const known = now.current.known();
          if (known !== null && p.draft_version > known) now.current.onNewer(p);
        } catch {
          // Asked again at the next beat.
        } finally {
          inFlight = false;
        }
      }
      if (!stopped) timer = window.setTimeout(() => void beat(), BEAT_MS);
    };
    beatRef.current = () => void beat();
    void beat();
    const onVisible = () => {
      if (document.visibilityState === 'visible') void beat();
    };
    const leave = () => void api.leaveDraft(name, client.current).catch(() => undefined);
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('pagehide', leave);
    return () => {
      stopped = true;
      beatRef.current = null;
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('pagehide', leave);
      leave();
      setPresent([]);
    };
  }, [o.enabled, o.name]);

  // Starting or stopping to edit, or another block: the others hear it at once.
  useEffect(() => {
    beatRef.current?.();
  }, [o.editing, o.block]);

  return present;
}
