import { useEffect, useRef } from 'react';
import type { NotificationItem } from '../../shared/schemas.js';

export interface EventStreamCallbacks {
  onNotification: (n: NotificationItem) => void;
  onMatchUpdated: () => void;
  onItemUpdated: () => void;
}

export function useEventStream(
  enabled: boolean,
  callbacks: EventStreamCallbacks,
): void {
  const callbacksRef = useRef(callbacks);
  callbacksRef.current = callbacks;

  useEffect(() => {
    if (!enabled) return;

    const es = new EventSource('/api/events', { withCredentials: true });

    const handleNotif = (ev: MessageEvent) => {
      try {
        const parsed = JSON.parse(String(ev.data)) as NotificationItem;
        callbacksRef.current.onNotification(parsed);
      } catch {
        // ignore malformed ping
      }
    };

    const handleMatch = () => callbacksRef.current.onMatchUpdated();
    const handleItem = () => callbacksRef.current.onItemUpdated();

    es.addEventListener('notification', handleNotif);
    es.addEventListener('match_updated', handleMatch);
    es.addEventListener('item_updated', handleItem);

    return () => {
      es.removeEventListener('notification', handleNotif);
      es.removeEventListener('match_updated', handleMatch);
      es.removeEventListener('item_updated', handleItem);
      es.close();
    };
  }, [enabled]);
}
