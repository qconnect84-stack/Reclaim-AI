import { useEffect, useRef } from 'react';
import type { NotificationItem } from '../../shared/schemas.js';

export interface EventStreamCallbacks {
  onNotification: (n: NotificationItem) => void;
  onMatchUpdated: () => void;
  onItemUpdated: () => void;
  onSync?: () => void;
  realtimeMode?: 'sse' | 'polling';
}

/**
 * R08 & R16 + Serverless compatibility:
 * - Keyed on `userId` (clears/reconnects cleanly on identity switches).
 * - In persistent servers (`sse`), streams live SSE + 20s reconciliation.
 * - In serverless deployments (`polling`), avoids cross-instance in-memory SSE gaps
 *   and reconciles persisted notifications/matches/items directly from PostgreSQL every 6s
 *   plus immediately on tab focus.
 */
export function useEventStream(
  userId: string | null,
  callbacks: EventStreamCallbacks,
): void {
  const callbacksRef = useRef(callbacks);
  callbacksRef.current = callbacks;
  const mode = callbacks.realtimeMode ?? 'sse';

  useEffect(() => {
    if (!userId) return;

    let closed = false;
    const handleVisibility = () => {
      if (!closed && document.visibilityState === 'visible') {
        callbacksRef.current.onSync?.();
      }
    };
    const handleFocus = () => {
      if (!closed) callbacksRef.current.onSync?.();
    };

    document.addEventListener('visibilitychange', handleVisibility);
    window.addEventListener('focus', handleFocus);

    const pollIntervalMs = mode === 'polling' ? 6000 : 20000;
    const pollTimer = window.setInterval(() => {
      if (!closed && document.visibilityState === 'visible') {
        callbacksRef.current.onSync?.();
      }
    }, pollIntervalMs);

    if (mode === 'polling') {
      callbacksRef.current.onSync?.();
      return () => {
        closed = true;
        window.clearInterval(pollTimer);
        document.removeEventListener('visibilitychange', handleVisibility);
        window.removeEventListener('focus', handleFocus);
      };
    }

    const es = new EventSource('/api/events', { withCredentials: true });

    const handleNotif = (ev: MessageEvent) => {
      if (closed) return;
      try {
        const parsed = JSON.parse(String(ev.data)) as NotificationItem;
        callbacksRef.current.onNotification(parsed);
      } catch {
        // ignore malformed ping
      }
    };

    const handleMatch = () => {
      if (!closed) callbacksRef.current.onMatchUpdated();
    };
    const handleItem = () => {
      if (!closed) callbacksRef.current.onItemUpdated();
    };
    const handleOpen = () => {
      if (!closed) callbacksRef.current.onSync?.();
    };

    es.addEventListener('notification', handleNotif);
    es.addEventListener('match_updated', handleMatch);
    es.addEventListener('item_updated', handleItem);
    es.addEventListener('open', handleOpen);

    return () => {
      closed = true;
      window.clearInterval(pollTimer);
      document.removeEventListener('visibilitychange', handleVisibility);
      window.removeEventListener('focus', handleFocus);
      es.removeEventListener('notification', handleNotif);
      es.removeEventListener('match_updated', handleMatch);
      es.removeEventListener('item_updated', handleItem);
      es.removeEventListener('open', handleOpen);
      es.close();
    };
  }, [userId, mode]);
}
