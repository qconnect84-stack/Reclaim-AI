import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import {
  ApproveRecoverySchema,
  CompleteRecoverySchema,
  RenewHandoverCodeSchema,
  SubmitAdditionalEvidenceSchema,
  SubmitVerificationSchema,
  type UserPublic,
} from '../../shared/schemas.js';
import { toPublicMatchView, type DetectiveOrchestrator } from '../agents/orchestrator.js';
import { requireAuth, type AuthenticatedRequest } from '../auth/session.js';
import { DistributedRateLimitStore } from '../security/rateLimitStore.js';
import type { MatchRecord, Repository } from '../storage/repository.js';

export function createMatchesRouter(deps: {
  repo: Repository;
  orchestrator: DetectiveOrchestrator;
  recoverySecret: string;
}): Router {
  const router = Router();

  const sensitiveActionLimiter = rateLimit({
    windowMs: 10 * 60 * 1000,
    max: 40,
    standardHeaders: true,
    legacyHeaders: false,
    store: new DistributedRateLimitStore(deps.repo, 'matches_sensitive'),
    message: { error: 'Too many verification or PIN attempts. Please wait and retry.' },
  });

  async function hydrateMatch(match: MatchRecord, user: UserPublic) {
    const [lostItem, foundItem, history] = await Promise.all([
      deps.repo.getItemById(match.lostItemId),
      deps.repo.getItemById(match.foundItemId),
      deps.repo.listDecisionsForMatch(match.id),
    ]);
    if (!lostItem || !foundItem) return null;
    return toPublicMatchView(
      match,
      lostItem,
      foundItem,
      user.id,
      user.role,
      deps.recoverySecret,
      history,
    );
  }

  router.get('/matches', requireAuth, async (req: AuthenticatedRequest, res, next) => {
    try {
      const user = req.user;
      if (!user) {
        res.status(401).json({ error: 'Authentication required.' });
        return;
      }

      const matches =
        user.role === 'steward'
          ? await deps.repo.listAllMatches()
          : await deps.repo.listMatchesForUser(user.id);

      const views = await Promise.all(matches.map((m) => hydrateMatch(m, user)));
      res.json({
        matches: views.filter((v): v is NonNullable<typeof v> => Boolean(v)),
      });
    } catch (err) {
      next(err);
    }
  });

  router.get('/matches/:id', requireAuth, async (req: AuthenticatedRequest, res, next) => {
    try {
      const user = req.user;
      if (!user) {
        res.status(401).json({ error: 'Authentication required.' });
        return;
      }

      const match = await deps.repo.getMatchById(String(req.params.id));
      if (!match) {
        res.status(404).json({ error: 'Match case not found.' });
        return;
      }

      const isParticipant =
        match.lostReporterId === user.id || match.foundReporterId === user.id;
      if (!isParticipant && user.role !== 'steward') {
        res.status(403).json({ error: 'You do not have permission to view this match case.' });
        return;
      }

      const view = await hydrateMatch(match, user);
      if (!view) {
        res.status(404).json({ error: 'Match items not found.' });
        return;
      }
      res.json({ match: view });
    } catch (err) {
      next(err);
    }
  });

  router.post(
    '/matches/:id/verify',
    requireAuth,
    sensitiveActionLimiter,
    async (req: AuthenticatedRequest, res, next) => {
      try {
        const user = req.user;
        if (!user) {
          res.status(401).json({ error: 'Authentication required.' });
          return;
        }

        const parsed = SubmitVerificationSchema.safeParse(req.body);
        if (!parsed.success) {
          res.status(400).json({
            error: parsed.error.issues[0]?.message || 'Invalid verification answers.',
          });
          return;
        }

        const updated = await deps.orchestrator.submitVerificationAnswers(
          String(req.params.id),
          user,
          parsed.data.answers,
        );

        const view = await hydrateMatch(updated, user);
        res.json({ match: view });
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/matches/:id/evidence',
    requireAuth,
    sensitiveActionLimiter,
    async (req: AuthenticatedRequest, res, next) => {
      try {
        const user = req.user;
        if (!user) {
          res.status(401).json({ error: 'Authentication required.' });
          return;
        }

        const parsed = SubmitAdditionalEvidenceSchema.safeParse(req.body);
        if (!parsed.success) {
          res.status(400).json({
            error: parsed.error.issues[0]?.message || 'Invalid additional evidence payload.',
          });
          return;
        }

        const updated = await deps.orchestrator.submitAdditionalEvidence(
          String(req.params.id),
          user,
          parsed.data,
        );

        const view = await hydrateMatch(updated, user);
        res.json({ match: view });
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/matches/:id/review',
    requireAuth,
    sensitiveActionLimiter,
    async (req: AuthenticatedRequest, res, next) => {
      try {
        const user = req.user;
        if (!user) {
          res.status(401).json({ error: 'Authentication required.' });
          return;
        }

        const parsed = ApproveRecoverySchema.safeParse(req.body);
        if (!parsed.success) {
          res.status(400).json({
            error: parsed.error.issues[0]?.message || 'Invalid review request.',
          });
          return;
        }

        const updated = await deps.orchestrator.reviewAndApproveRecovery(
          String(req.params.id),
          user,
          {
            approve: parsed.data.approve,
            safeMeetupSuggestion: parsed.data.safeMeetupSuggestion,
            privateRecoveryLocation: parsed.data.privateRecoveryLocation,
            reviewerNotes: parsed.data.reviewerNotes,
            requestMoreEvidencePrompt: parsed.data.requestMoreEvidencePrompt,
          },
        );

        const view = await hydrateMatch(updated, user);
        res.json({ match: view });
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/matches/:id/renew-code',
    requireAuth,
    sensitiveActionLimiter,
    async (req: AuthenticatedRequest, res, next) => {
      try {
        const user = req.user;
        if (!user) {
          res.status(401).json({ error: 'Authentication required.' });
          return;
        }

        const parsed = RenewHandoverCodeSchema.safeParse(req.body ?? {});
        if (!parsed.success) {
          res.status(400).json({
            error: parsed.error.issues[0]?.message || 'Invalid handover code renewal payload.',
          });
          return;
        }

        const updated = await deps.orchestrator.renewHandoverCode(
          String(req.params.id),
          user,
          {
            safeMeetupSuggestion: parsed.data.safeMeetupSuggestion,
            privateRecoveryLocation: parsed.data.privateRecoveryLocation,
          },
        );

        const view = await hydrateMatch(updated, user);
        res.json({ match: view });
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/matches/:id/complete-recovery',
    requireAuth,
    sensitiveActionLimiter,
    async (req: AuthenticatedRequest, res, next) => {
      try {
        const user = req.user;
        if (!user) {
          res.status(401).json({ error: 'Authentication required.' });
          return;
        }

        const parsed = CompleteRecoverySchema.safeParse(req.body);
        if (!parsed.success) {
          res.status(400).json({
            error: parsed.error.issues[0]?.message || 'Invalid 6-digit recovery PIN.',
          });
          return;
        }

        const completed = await deps.orchestrator.completeRecoveryHandoff(
          String(req.params.id),
          user,
          {
            pin: parsed.data.pin,
            token: parsed.data.token,
          },
        );

        const view = await hydrateMatch(completed, user);
        res.json({ match: view });
      } catch (err) {
        next(err);
      }
    },
  );

  return router;
}
