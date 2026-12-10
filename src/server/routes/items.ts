import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import multer from 'multer';
import { UPLOAD_LIMITS } from '../../shared/constants.js';
import {
  CreateItemRequestSchema,
  ItemCategorySchema,
  ItemStatusSchema,
  ItemTypeSchema,
} from '../../shared/schemas.js';
import { toPublicItemView, toPublicMatchView, type DetectiveOrchestrator } from '../agents/orchestrator.js';
import { requireAuth, type AuthenticatedRequest } from '../auth/session.js';
import { validateImageUpload } from '../security/fileValidation.js';
import type { MediaStore, Repository } from '../storage/repository.js';

export function createItemsRouter(deps: {
  repo: Repository;
  media: MediaStore;
  orchestrator: DetectiveOrchestrator;
  recoverySecret: string;
}): Router {
  const router = Router();
  const upload = multer({
    storage: multer.memoryStorage(),
    limits: {
      fileSize: UPLOAD_LIMITS.maxBytes,
      files: 1,
    },
  });

  const reportLimiter = rateLimit({
    windowMs: 10 * 60 * 1000,
    max: 30,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'Report submission rate limit exceeded. Please wait briefly.' },
  });

  router.get('/items', async (req: AuthenticatedRequest, res, next) => {
    try {
      const type = req.query.type ? ItemTypeSchema.safeParse(req.query.type) : null;
      const category = req.query.category
        ? ItemCategorySchema.safeParse(req.query.category)
        : null;
      const status = req.query.status ? ItemStatusSchema.safeParse(req.query.status) : null;
      const mine = req.query.mine === 'true';
      const query = typeof req.query.q === 'string' ? req.query.q : undefined;

      const items = await deps.repo.listItems({
        type: type?.success ? type.data : undefined,
        category: category?.success ? category.data : undefined,
        status: status?.success ? status.data : undefined,
        reporterId: mine && req.user ? req.user.id : undefined,
        query,
      });

      res.json({
        items: items.map((item) => toPublicItemView(item, req.user?.id)),
      });
    } catch (err) {
      next(err);
    }
  });

  router.get('/items/:id', async (req: AuthenticatedRequest, res, next) => {
    try {
      const item = await deps.repo.getItemById(String(req.params.id));
      if (!item) {
        res.status(404).json({ error: 'Item report not found.' });
        return;
      }
      res.json({ item: toPublicItemView(item, req.user?.id) });
    } catch (err) {
      next(err);
    }
  });

  router.get('/items/:id/image', async (req, res, next) => {
    try {
      const item = await deps.repo.getItemById(String(req.params.id));
      if (!item || !item.imageKey) {
        res.status(404).json({ error: 'Image not found.' });
        return;
      }
      const media = await deps.media.readImage(item.imageKey);
      if (!media) {
        res.status(404).json({ error: 'Image file unavailable.' });
        return;
      }
      res.setHeader('Content-Type', media.mimeType);
      res.setHeader('Content-Disposition', 'inline');
      res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', 'private, max-age=3600');
      res.send(media.buffer);
    } catch (err) {
      next(err);
    }
  });

  router.post(
    '/items',
    requireAuth,
    reportLimiter,
    upload.single('image'),
    async (req: AuthenticatedRequest, res, next) => {
      try {
        const user = req.user;
        if (!user) {
          res.status(401).json({ error: 'Authentication required.' });
          return;
        }

        const parsed = CreateItemRequestSchema.safeParse(req.body);
        if (!parsed.success) {
          res.status(400).json({
            error: parsed.error.issues[0]?.message || 'Invalid item report payload.',
            issues: parsed.error.issues,
          });
          return;
        }

        const occurredDate = new Date(parsed.data.occurredAt);
        if (Number.isNaN(occurredDate.getTime())) {
          res.status(400).json({ error: 'Invalid occurredAt timestamp.' });
          return;
        }

        const imageUpload = req.file
          ? validateImageUpload(req.file.buffer, req.file.mimetype)
          : null;

        const result = await deps.orchestrator.submitReportAndRunDetective({
          reporter: user,
          type: parsed.data.type,
          title: parsed.data.title,
          category: parsed.data.category,
          description: parsed.data.description,
          privateNotes: parsed.data.privateNotes,
          location: {
            placeName: parsed.data.placeName,
            zone: parsed.data.zone,
            lat: parsed.data.lat,
            lng: parsed.data.lng,
            radiusMeters: parsed.data.radiusMeters,
          },
          occurredAt: occurredDate.toISOString(),
          imageUpload,
        });

        const matchViews = await Promise.all(
          result.matchesCreated.map(async (m) => {
            const [lost, found] = await Promise.all([
              deps.repo.getItemById(m.lostItemId),
              deps.repo.getItemById(m.foundItemId),
            ]);
            if (!lost || !found) return null;
            return toPublicMatchView(m, lost, found, user.id, deps.recoverySecret);
          }),
        );

        res.status(201).json({
          item: toPublicItemView(result.item, user.id),
          matchesCreated: matchViews.filter((m): m is NonNullable<typeof m> => Boolean(m)),
        });
      } catch (err) {
        next(err);
      }
    },
  );

  router.patch('/items/:id/close', requireAuth, async (req: AuthenticatedRequest, res, next) => {
    try {
      const user = req.user;
      if (!user) {
        res.status(401).json({ error: 'Authentication required.' });
        return;
      }

      const item = await deps.repo.getItemById(String(req.params.id));
      if (!item) {
        res.status(404).json({ error: 'Item not found.' });
        return;
      }

      if (item.reporterId !== user.id && user.role !== 'steward') {
        res.status(403).json({ error: 'Only the reporter or a steward can close this report.' });
        return;
      }

      if (item.status === 'recovered') {
        res.status(409).json({ error: 'Recovered items cannot be modified.' });
        return;
      }

      const updated = {
        ...item,
        status: 'closed' as const,
        updatedAt: new Date().toISOString(),
      };
      await deps.repo.updateItem(updated);
      res.json({ item: toPublicItemView(updated, user.id) });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
