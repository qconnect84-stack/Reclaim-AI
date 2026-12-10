import { Router } from 'express';
import { publicDecision } from '../security/publicProjection.js';
import { AdminDecisionSchema } from '../../shared/schemas.js';
import { toPublicMatchView, type DetectiveOrchestrator } from '../agents/orchestrator.js';
import { requireAuth, type AuthenticatedRequest } from '../auth/session.js';
import type { Repository } from '../storage/repository.js';

export function createAdminRouter(deps: {
  repo: Repository;
  orchestrator: DetectiveOrchestrator;
  recoverySecret: string;
}): Router {
  const router = Router();

  router.get('/audit', requireAuth, async (req: AuthenticatedRequest, res, next) => {
    try {
      const user = req.user;
      if (!user) {
        res.status(401).json({ error: 'Authentication required.' });
        return;
      }

      const decisions = await deps.repo.listRecentDecisions(100);
      if (user.role === 'steward') {
        res.json({ decisions });
        return;
      }

      const [myItems, myMatches] = await Promise.all([
        deps.repo.listItems({ reporterId: user.id }),
        deps.repo.listMatchesForUser(user.id),
      ]);
      const itemIds = new Set(myItems.map((i) => i.id));
      const matchIds = new Set(myMatches.map((m) => m.id));

      const scoped = decisions.filter(
        (d) =>
          (d.itemId && itemIds.has(d.itemId)) ||
          (d.matchId && matchIds.has(d.matchId)) ||
          d.actorUserId === user.id,
      );
      res.json({ decisions: scoped.map(publicDecision) });
    } catch (err) {
      next(err);
    }
  });

  router.get('/admin/review-queue', requireAuth, async (req: AuthenticatedRequest, res, next) => {
    try {
      const user = req.user;
      if (!user) {
        res.status(401).json({ error: 'Authentication required.' });
        return;
      }
      if (user.role !== 'steward') {
        res.status(403).json({ error: 'Steward / Admin privileges required.' });
        return;
      }

      const allMatches = await deps.repo.listAllMatches();
      // R18: Only surface active, unresolved cases in the steward review queue.
      // Terminal (recovered, dismissed, approved_for_recovery) or resolved matches
      // stay accessible in audit history without cluttering the pending queue.
      const flagged = allMatches.filter((m) => {
        if (
          m.status === 'recovered' ||
          m.status === 'dismissed' ||
          m.status === 'approved_for_recovery'
        ) {
          return false;
        }
        if (m.resolutionStatus === 'resolved_approved' || m.resolutionStatus === 'resolved_rejected') {
          return false;
        }
        return (
          m.status === 'manual_review_required' ||
          m.status === 'additional_evidence_required' ||
          m.conflictDetected ||
          m.ambiguityDetected ||
          m.fraudRisk !== 'low' ||
          m.resolutionStatus === 'unresolved_manual_review'
        );
      });

      const views = await Promise.all(
        flagged.map(async (m) => {
          const [lostItem, foundItem, history] = await Promise.all([
            deps.repo.getItemById(m.lostItemId),
            deps.repo.getItemById(m.foundItemId),
            deps.repo.listDecisionsForMatch(m.id),
          ]);
          if (!lostItem || !foundItem) return null;
          return toPublicMatchView(
            m,
            lostItem,
            foundItem,
            user.id,
            user.role,
            deps.recoverySecret,
            history,
          );
        }),
      );

      const recentDecisions = await deps.repo.listRecentDecisions(50);
      res.json({
        queue: views.filter((v): v is NonNullable<typeof v> => Boolean(v)),
        recentDecisions,
      });
    } catch (err) {
      next(err);
    }
  });

  router.post(
    '/admin/matches/:id/decision',
    requireAuth,
    async (req: AuthenticatedRequest, res, next) => {
      try {
        const user = req.user;
        if (!user) {
          res.status(401).json({ error: 'Authentication required.' });
          return;
        }
        if (user.role !== 'steward') {
          res.status(403).json({ error: 'Steward / Admin privileges required.' });
          return;
        }

        const parsed = AdminDecisionSchema.safeParse(req.body);
        if (!parsed.success) {
          res.status(400).json({
            error: parsed.error.issues[0]?.message || 'Invalid admin decision payload.',
          });
          return;
        }

        const updated = await deps.orchestrator.adminReviewDecision(
          String(req.params.id),
          user,
          parsed.data,
        );

        const [lostItem, foundItem, history] = await Promise.all([
          deps.repo.getItemById(updated.lostItemId),
          deps.repo.getItemById(updated.foundItemId),
          deps.repo.listDecisionsForMatch(updated.id),
        ]);
        if (!lostItem || !foundItem) {
          res.status(404).json({ error: 'Match items missing.' });
          return;
        }

        res.json({
          match: toPublicMatchView(
            updated,
            lostItem,
            foundItem,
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

  return router;
}
