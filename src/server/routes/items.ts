import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import multer from 'multer';
import { UPLOAD_LIMITS } from '../../shared/constants.js';
import {
  CreateItemRequestSchema,
  DirectClaimRequestSchema,
  ItemCategorySchema,
  ItemStatusSchema,
  ItemTypeSchema,
  NearbyItemsQuerySchema,
  SignedUploadRequestSchema,
} from '../../shared/schemas.js';
import {
  DomainError,
  toPublicItemView,
  toPublicMatchView,
  type DetectiveOrchestrator,
} from '../agents/orchestrator.js';
import { requireAuth, type AuthenticatedRequest } from '../auth/session.js';
import { validateImageUpload, type ValidatedImageUpload } from '../security/fileValidation.js';
import { DistributedRateLimitStore } from '../security/rateLimitStore.js';
import type { MediaStore, Repository } from '../storage/repository.js';
import { SupabaseMediaStore } from '../storage/supabaseStorage.js';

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
    store: new DistributedRateLimitStore(deps.repo, 'items_report'),
    message: { error: 'Report submission rate limit exceeded. Please wait briefly.' },
  });

  const sensitiveActionLimiter = rateLimit({
    windowMs: 10 * 60 * 1000,
    max: 40,
    standardHeaders: true,
    legacyHeaders: false,
    store: new DistributedRateLimitStore(deps.repo, 'items_sensitive'),
    message: { error: 'Too many retry requests. Please wait briefly.' },
  });

  /**
   * Authorized signed-upload endpoint for private Supabase Storage (supports full 5 MB images
   * without hitting Vercel Function 4.5 MB request payload caps; falls back to multipart locally).
   */
  router.post(
    '/uploads/sign',
    requireAuth,
    reportLimiter,
    async (req: AuthenticatedRequest, res, next) => {
      try {
        const user = req.user;
        if (!user) {
          res.status(401).json({ error: 'Authentication required.' });
          return;
        }
        const parsed = SignedUploadRequestSchema.safeParse(req.body);
        if (!parsed.success) {
          res.status(400).json({
            error: parsed.error.issues[0]?.message || 'Invalid upload metadata.',
          });
          return;
        }

        if (!(deps.media instanceof SupabaseMediaStore)) {
          res.json({
            mode: 'multipart',
            maxBytes: UPLOAD_LIMITS.maxBytes,
          });
          return;
        }

        const ticket = await deps.media.createSignedUploadTicket(
          user.id,
          parsed.data.mimeType,
        );
        res.json({
          mode: 'signed',
          ...ticket,
        });
      } catch (err) {
        next(err);
      }
    },
  );

  router.get('/items', async (req: AuthenticatedRequest, res, next) => {
    try {
      const type = req.query.type ? ItemTypeSchema.safeParse(req.query.type) : null;
      const category = req.query.category
        ? ItemCategorySchema.safeParse(req.query.category)
        : null;
      const status = req.query.status ? ItemStatusSchema.safeParse(req.query.status) : null;
      const mine = req.query.mine === 'true';
      const query = typeof req.query.q === 'string' ? req.query.q : undefined;

      let nearLat: number | undefined;
      let nearLng: number | undefined;
      let radiusKm: number | undefined;

      if (req.query.lat !== undefined || req.query.lng !== undefined) {
        const nearby = NearbyItemsQuerySchema.safeParse({
          lat: req.query.lat,
          lng: req.query.lng,
          radiusKm: req.query.radiusKm ?? 10,
        });
        if (!nearby.success) {
          res.status(400).json({
            error: nearby.error.issues[0]?.message || 'Invalid lat/lng/radiusKm filter parameters.',
          });
          return;
        }
        nearLat = nearby.data.lat;
        nearLng = nearby.data.lng;
        radiusKm = nearby.data.radiusKm;
      }

      const items = await deps.repo.listItems({
        type: type?.success ? type.data : undefined,
        category: category?.success ? category.data : undefined,
        status: status?.success ? status.data : undefined,
        reporterId: mine && req.user ? req.user.id : undefined,
        query,
        nearLat,
        nearLng,
        radiusKm,
      });

      res.json({
        items: items.map((item) =>
          toPublicItemView(item, req.user?.id, req.user?.role, {
            nearLat,
            nearLng,
            secret: deps.recoverySecret,
          }),
        ),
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
      res.json({
        item: toPublicItemView(item, req.user?.id, req.user?.role, {
          secret: deps.recoverySecret,
        }),
      });
    } catch (err) {
      next(err);
    }
  });

  router.get('/items/:id/image', async (req: AuthenticatedRequest, res, next) => {
    try {
      const item = await deps.repo.getItemById(String(req.params.id));
      if (!item || !item.imageKey) {
        res.status(404).json({ error: 'Image not found.' });
        return;
      }

      const restrictedState = item.status === 'recovered' || item.status === 'closed';
      if (restrictedState) {
        const user = req.user;
        if (!user) {
          res.status(403).json({ error: 'Authentication required to access closed or recovered case evidence.' });
          return;
        }
        const isReporterOrSteward = item.reporterId === user.id || user.role === 'steward';
        if (!isReporterOrSteward) {
          const userMatches = await deps.repo.listMatchesForUser(user.id);
          const isMatchParticipant = userMatches.some(
            (m) => m.lostItemId === item.id || m.foundItemId === item.id,
          );
          if (!isMatchParticipant) {
            res.status(403).json({ error: 'You do not have permission to access this evidence image.' });
            return;
          }
        }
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
      res.setHeader('Cache-Control', restrictedState ? 'private, no-store' : 'private, max-age=3600');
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

        let imageUpload: ValidatedImageUpload | null = req.file
          ? validateImageUpload(req.file.buffer, req.file.mimetype)
          : null;

        let stagedPathToDelete: string | null = null;
        if (!imageUpload && parsed.data.uploadedImagePath) {
          if (!(deps.media instanceof SupabaseMediaStore)) {
            res.status(400).json({
              error: 'Signed staged uploads are only supported when Supabase Storage is active.',
            });
            return;
          }
          let safeStagedPath: string;
          try {
            safeStagedPath = deps.media.resolveOwnedStagedPath(
              user.id,
              parsed.data.uploadedImagePath,
            );
          } catch (err) {
            const msg = err instanceof Error ? err.message : 'Forbidden staged image upload.';
            const status = msg.toLowerCase().includes('forbidden') ? 403 : 400;
            res.status(status).json({ error: msg });
            return;
          }
          stagedPathToDelete = safeStagedPath;
          try {
            const downloaded = await deps.media.downloadObject(safeStagedPath);
            if (!downloaded) {
              res.status(400).json({ error: 'Staged uploaded image was not found in private storage.' });
              return;
            }
            imageUpload = validateImageUpload(downloaded.buffer, downloaded.mimeType);
          } catch (err) {
            await deps.media.deleteObject(safeStagedPath).catch(() => undefined);
            throw err;
          }
        }

        const headerIdempotencyKey = req.header('idempotency-key')?.trim() || undefined;
        let result: Awaited<ReturnType<DetectiveOrchestrator['submitReportAndRunDetective']>>;
        try {
          result = await deps.orchestrator.submitReportAndRunDetective({
            reporter: user,
            type: parsed.data.type,
            title: parsed.data.title,
            category: parsed.data.category,
            description: parsed.data.description,
            privateNotes: parsed.data.privateNotes,
            privateSerialNumber: parsed.data.privateSerialNumber,
            serialIsTailOnly: parsed.data.serialIsTailOnly,
            confidentialEvidence: parsed.data.confidentialEvidence,
            idempotencyKey: parsed.data.idempotencyKey || headerIdempotencyKey,
            location: {
              placeName: parsed.data.placeName,
              zone: parsed.data.zone,
              lat: parsed.data.lat,
              lng: parsed.data.lng,
              radiusMeters: parsed.data.radiusMeters,
              isPrivateAddress: parsed.data.isPrivateAddress,
            },
            privateLocationDetails: parsed.data.privateLocationDetails,
            occurredAt: occurredDate.toISOString(),
            imageUpload,
          });
        } finally {
          if (stagedPathToDelete && deps.media instanceof SupabaseMediaStore) {
            await deps.media.deleteObject(stagedPathToDelete).catch(() => undefined);
          }
        }

        const matchViews = await Promise.all(
          result.matchesCreated.map(async (m) => {
            const [lost, found, history] = await Promise.all([
              deps.repo.getItemById(m.lostItemId),
              deps.repo.getItemById(m.foundItemId),
              deps.repo.listDecisionsForMatch(m.id),
            ]);
            if (!lost || !found) return null;
            return toPublicMatchView(
              m,
              lost,
              found,
              user.id,
              user.role,
              deps.recoverySecret,
              history,
            );
          }),
        );

        const httpStatus = result.deduplicated
          ? 200
          : result.item.processingStatus !== 'ready'
            ? 202
            : 201;

        res.status(httpStatus).json({
          item: toPublicItemView(result.item, user.id, user.role, {
            secret: deps.recoverySecret,
          }),
          matchesCreated: matchViews.filter((m): m is NonNullable<typeof m> => Boolean(m)),
          deduplicated: Boolean(result.deduplicated),
        });
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/items/:id/retry-detective',
    requireAuth,
    sensitiveActionLimiter,
    async (req: AuthenticatedRequest, res, next) => {
      try {
        const user = req.user;
        if (!user) {
          res.status(401).json({ error: 'Authentication required.' });
          return;
        }

        const result = await deps.orchestrator.retryItemDetective(
          String(req.params.id),
          user,
        );

        const matchViews = await Promise.all(
          result.matchesCreated.map(async (m) => {
            const [lost, found, history] = await Promise.all([
              deps.repo.getItemById(m.lostItemId),
              deps.repo.getItemById(m.foundItemId),
              deps.repo.listDecisionsForMatch(m.id),
            ]);
            if (!lost || !found) return null;
            return toPublicMatchView(
              m,
              lost,
              found,
              user.id,
              user.role,
              deps.recoverySecret,
              history,
            );
          }),
        );

        res.json({
          item: toPublicItemView(result.item, user.id, user.role, {
            secret: deps.recoverySecret,
          }),
          matchesCreated: matchViews.filter((m): m is NonNullable<typeof m> => Boolean(m)),
        });
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/items/:id/claim',
    requireAuth,
    reportLimiter,
    async (req: AuthenticatedRequest, res, next) => {
      try {
        const user = req.user;
        if (!user) {
          res.status(401).json({ error: 'Authentication required.' });
          return;
        }

        const parsed = DirectClaimRequestSchema.safeParse(req.body);
        if (!parsed.success) {
          res.status(400).json({
            error: parsed.error.issues[0]?.message || 'Invalid claim payload.',
          });
          return;
        }

        const match = await deps.orchestrator.submitDirectClaimOnFoundItem(
          String(req.params.id),
          user,
          parsed.data,
        );

        const [lost, found, history] = await Promise.all([
          deps.repo.getItemById(match.lostItemId),
          deps.repo.getItemById(match.foundItemId),
          deps.repo.listDecisionsForMatch(match.id),
        ]);
        if (!lost || !found) {
          res.status(404).json({ error: 'Claim items not found.' });
          return;
        }

        res.status(201).json({
          match: toPublicMatchView(
            match,
            lost,
            found,
            user.id,
            user.role,
            deps.recoverySecret,
            history,
          ),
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
      res.json({
        item: toPublicItemView(updated, user.id, user.role, {
          secret: deps.recoverySecret,
        }),
      });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
