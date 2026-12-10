import { Router } from 'express';
import type { DetectiveEventBus } from '../agents/orchestrator.js';
import { requireAuth, type AuthenticatedRequest } from '../auth/session.js';
import type { Repository } from '../storage/repository.js';

export function createNotificationsRouter(
  repo: Repository,
  events: DetectiveEventBus,
  options?: { isServerless?: boolean },
): Router {
  const router = Router();
  const isServerless = Boolean(options?.isServerless);

  router.get('/notifications', requireAuth, async (req: AuthenticatedRequest, res, next) => {
    try {
      const user = req.user;
      if (!user) {
        res.status(401).json({ error: 'Authentication required.' });
        return;
      }
      const notifications = await repo.listNotificationsForUser(user.id);
      res.json({ notifications });
    } catch (err) {
      next(err);
    }
  });

  /**
   * Serverless-compatible durable notification synchronization endpoint.
   * Reads persisted notifications directly from DB across instances instead of relying
   * on an in-memory event bus.
   */
  router.get('/notifications/sync', requireAuth, async (req: AuthenticatedRequest, res, next) => {
    try {
      const user = req.user;
      if (!user) {
        res.status(401).json({ error: 'Authentication required.' });
        return;
      }
      const sinceRaw = typeof req.query.since === 'string' ? req.query.since.trim() : '';
      const sinceMs = sinceRaw ? Date.parse(sinceRaw) : NaN;

      const notifications = await repo.listNotificationsForUser(user.id);
      const unreadCount = notifications.filter((n) => !n.read).length;
      const newNotifications = Number.isFinite(sinceMs)
        ? notifications.filter((n) => Date.parse(n.createdAt) > sinceMs)
        : notifications;

      res.json({
        notifications,
        newNotifications,
        unreadCount,
        realtimeMode: isServerless ? 'polling' : 'sse',
        serverTime: new Date().toISOString(),
      });
    } catch (err) {
      next(err);
    }
  });

  router.post(
    '/notifications/:id/read',
    requireAuth,
    async (req: AuthenticatedRequest, res, next) => {
      try {
        const user = req.user;
        if (!user) {
          res.status(401).json({ error: 'Authentication required.' });
          return;
        }
        const ok = await repo.markNotificationRead(String(req.params.id), user.id);
        if (!ok) {
          res.status(404).json({ error: 'Notification not found.' });
          return;
        }
        res.json({ ok: true });
      } catch (err) {
        next(err);
      }
    },
  );

  router.get('/events', requireAuth, (req: AuthenticatedRequest, res) => {
    const user = req.user;
    if (!user) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    const send = (eventName: string, data: unknown) => {
      res.write(`event: ${eventName}\ndata: ${JSON.stringify(data)}\n\n`);
    };

    if (isServerless) {
      res.write('retry: 10000\n');
      send('connected', {
        userId: user.id,
        mode: 'polling',
        timestamp: new Date().toISOString(),
      });
      res.end();
      return;
    }

    send('connected', { userId: user.id, mode: 'sse', timestamp: new Date().toISOString() });

    const keepAlive = setInterval(() => {
      res.write(': ping\n\n');
    }, 25000);

    const unsubscribe = events.subscribe((event) => {
      if (event.type === 'notification.created') {
        if (event.notification.userId === user.id) {
          send('notification', event.notification);
        }
      } else if (event.type === 'match.updated') {
        if (
          event.lostReporterId === user.id ||
          event.foundReporterId === user.id ||
          user.role === 'steward'
        ) {
          send('match_updated', { matchId: event.matchId });
        }
      } else if (event.type === 'item.updated') {
        send('item_updated', { itemId: event.itemId });
      }
    });

    req.on('close', () => {
      clearInterval(keepAlive);
      unsubscribe();
      res.end();
    });
  });

  return router;
}
