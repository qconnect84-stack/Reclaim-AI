import { Firestore } from '@google-cloud/firestore';
import { Storage } from '@google-cloud/storage';
import path from 'node:path';
import type { AgentDecisionRecord, ItemType, NotificationItem, RecoveryLocation, UserPublic } from '../../shared/schemas.js';
import { computePublicApproximateLocation, haversineDistanceKm } from '../matching/geo.js';
import type {
  AtomicApproveOutcome,
  AtomicRedeemOutcome,
  ClaimAttemptRecord,
  ItemListFilter,
  ItemRecord,
  MatchRecord,
  MediaStore,
  NearbyCandidateRecord,
  Repository,
  UserRecord,
} from './repository.js';
import { buildPublicSearchText } from './sqliteRepository.js';
import crypto from 'node:crypto';
import { AdmissionError, assertClaimAdmission, reconcileClaimConflicts } from './admission.js';

export class GcsMediaStore implements MediaStore {
  private readonly storage: Storage;
  private readonly bucketName: string;

  constructor(bucketName: string, projectId?: string | null) {
    this.storage = new Storage(projectId ? { projectId } : {});
    this.bucketName = bucketName;
  }

  private safeObjectName(key: string): string {
    const clean = path.basename(key);
    if (!clean || clean !== key) {
      throw new Error('Invalid GCS media key');
    }
    return `items/${clean}`;
  }

  async saveImage(key: string, buffer: Buffer, mimeType: string): Promise<void> {
    const file = this.storage.bucket(this.bucketName).file(this.safeObjectName(key));
    await file.save(buffer, {
      contentType: mimeType,
      resumable: false,
      metadata: {
        cacheControl: 'private, max-age=86400',
      },
    });
  }

  async readImage(key: string): Promise<{ buffer: Buffer; mimeType: string } | null> {
    const file = this.storage.bucket(this.bucketName).file(this.safeObjectName(key));
    try {
      const [exists] = await file.exists();
      if (!exists) return null;
      const [[buffer], [metadata]] = await Promise.all([file.download(), file.getMetadata()]);
      return {
        buffer,
        mimeType: metadata.contentType || 'application/octet-stream',
      };
    } catch {
      return null;
    }
  }

  async deleteImage(key: string): Promise<void> {
    const file = this.storage.bucket(this.bucketName).file(this.safeObjectName(key));
    await file.delete({ ignoreNotFound: true });
  }
}

export class FirestoreRepository implements Repository {
  private readonly db: Firestore;
  private readonly prefix: string;

  constructor(projectId: string | null, prefix = 'reclaim_') {
    this.db = new Firestore(projectId ? { projectId } : {});
    this.prefix = prefix;
  }

  private col(
    name:
      | 'users'
      | 'items'
      | 'matches'
      | 'notifications'
      | 'agent_decisions'
      | 'claim_attempts'
      | 'report_requests'
      | 'claim_guards',
  ) {
    return this.db.collection(`${this.prefix}${name}`);
  }

  async init(): Promise<void> {
    await this.col('users').limit(1).get();
  }

  async close(): Promise<void> {
    await this.db.terminate();
  }

  async createUser(user: UserRecord): Promise<void> {
    await this.col('users').doc(user.id).set({
      ...user,
      email: user.email.toLowerCase(),
    });
  }

  async findUserByEmail(email: string): Promise<UserRecord | null> {
    const snap = await this.col('users')
      .where('email', '==', email.toLowerCase())
      .limit(1)
      .get();
    const doc = snap.docs[0];
    return doc ? (doc.data() as UserRecord) : null;
  }

  async findUserById(id: string): Promise<UserRecord | null> {
    const doc = await this.col('users').doc(id).get();
    return doc.exists ? (doc.data() as UserRecord) : null;
  }

  async listDemoUsers(): Promise<UserPublic[]> {
    const snap = await this.col('users').where('isDemo', '==', true).get();
    return snap.docs.map((doc) => {
      const d = doc.data() as UserRecord;
      return {
        id: d.id,
        name: d.name,
        email: d.email,
        role: d.role,
        createdAt: d.createdAt,
      };
    });
  }

  async createItem(item: ItemRecord): Promise<void> {
    await this.col('items').doc(item.id).set(item);
  }

  async updateItem(item: ItemRecord): Promise<void> {
    const ref = this.col('items').doc(item.id);
    await this.db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      const prior = snap.data() as ItemRecord | undefined;
      if (prior?.status === 'closed' || prior?.status === 'recovered') return;
      tx.set(ref, item);
    });
  }

  async getItemById(id: string): Promise<ItemRecord | null> {
    const doc = await this.col('items').doc(id).get();
    return doc.exists ? (doc.data() as ItemRecord) : null;
  }

  async findItemByIdempotencyKey(
    reporterId: string,
    idempotencyKey: string,
  ): Promise<ItemRecord | null> {
    const snap = await this.col('items').where('reporterId', '==', reporterId).get();
    const match = snap.docs
      .map((d) => d.data() as ItemRecord)
      .find((i) => i.idempotencyKey === idempotencyKey);
    return match ?? null;
  }

  async listItems(filter: ItemListFilter = {}): Promise<ItemRecord[]> {
    let query: FirebaseFirestore.Query = this.col('items');
    if (filter.type) {
      query = query.where('type', '==', filter.type);
    } else if (filter.reporterId) {
      query = query.where('reporterId', '==', filter.reporterId);
    }

    const snap = await query.limit(200).get();
    let items = snap.docs.map((d) => d.data() as ItemRecord);

    if (filter.type && filter.reporterId) {
      items = items.filter((i) => i.reporterId === filter.reporterId);
    }
    if (filter.category) {
      items = items.filter((i) => i.category === filter.category);
    }
    if (filter.status) {
      items = items.filter((i) => i.status === filter.status);
    }

    if (filter.query && filter.query.trim()) {
      const q = filter.query.trim().toLowerCase();
      // R01: Search strictly against approved public fields
      items = items.filter((item) => buildPublicSearchText(item).includes(q));
    }

    if (
      typeof filter.nearLat === 'number' &&
      Number.isFinite(filter.nearLat) &&
      typeof filter.nearLng === 'number' &&
      Number.isFinite(filter.nearLng)
    ) {
      const maxRadiusKm =
        typeof filter.radiusKm === 'number' && Number.isFinite(filter.radiusKm)
          ? filter.radiusKm
          : 50;
      const nearLat = filter.nearLat;
      const nearLng = filter.nearLng;
      return items
        .map((item) => {
          const pubLoc =
            item.publicLocation ??
            computePublicApproximateLocation({ itemId: item.id, location: item.location });
          const dist = haversineDistanceKm(nearLat, nearLng, pubLoc.lat, pubLoc.lng);
          return { item, dist };
        })
        .filter((x) => x.dist <= maxRadiusKm)
        .sort((a, b) => a.dist - b.dist)
        .map((x) => x.item);
    }

    return items.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async listOpenOppositeItems(sourceType: ItemType): Promise<ItemRecord[]> {
    const opposite: ItemType = sourceType === 'lost' ? 'found' : 'lost';
    const snap = await this.col('items').where('type', '==', opposite).limit(200).get();
    return snap.docs
      .map((d) => d.data() as ItemRecord)
      .filter(
        (item) =>
          item.status === 'open' ||
          item.status === 'matched' ||
          item.status === 'needs_review',
      );
  }

  async listOpenOppositeItemsNearby(
    sourceType: ItemType,
    originLat: number,
    originLng: number,
    maxRadiusKm: number,
  ): Promise<NearbyCandidateRecord[]> {
    const items = await this.listOpenOppositeItems(sourceType);
    return items
      .map((item) => ({
        item,
        distanceKm: haversineDistanceKm(
          originLat,
          originLng,
          item.location.lat,
          item.location.lng,
        ),
      }))
      .filter((entry) => entry.distanceKm <= maxRadiusKm)
      .sort((a, b) => a.distanceKm - b.distanceKm);
  }

  async createMatch(match: MatchRecord): Promise<void> {
    await this.db.runTransaction(async (tx) => {
      const items = await tx.getAll(this.col('items').doc(match.lostItemId), this.col('items').doc(match.foundItemId));
      if (items.some((d) => ['closed', 'recovered'].includes(d.data()?.status))) throw new AdmissionError('Cannot match a closed or recovered report.');
      tx.create(this.col('matches').doc(match.id), match);
    });
  }

  async updateMatch(match: MatchRecord): Promise<void> {
    await this.col('matches').doc(match.id).set(match);
  }

  async getMatchById(id: string): Promise<MatchRecord | null> {
    const doc = await this.col('matches').doc(id).get();
    return doc.exists ? (doc.data() as MatchRecord) : null;
  }

  async findMatchByItemPair(lostItemId: string, foundItemId: string): Promise<MatchRecord | null> {
    const snap = await this.col('matches').where('lostItemId', '==', lostItemId).get();
    const match = snap.docs
      .map((d) => d.data() as MatchRecord)
      .find((m) => m.foundItemId === foundItemId);
    return match ?? null;
  }

  async listMatchesForFoundItem(foundItemId: string): Promise<MatchRecord[]> {
    const snap = await this.col('matches').where('foundItemId', '==', foundItemId).get();
    return snap.docs
      .map((d) => d.data() as MatchRecord)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  async listMatchesForLostItem(lostItemId: string): Promise<MatchRecord[]> {
    const snap = await this.col('matches').where('lostItemId', '==', lostItemId).get();
    return snap.docs
      .map((d) => d.data() as MatchRecord)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  async listMatchesForUser(userId: string): Promise<MatchRecord[]> {
    const [lostSnap, foundSnap] = await Promise.all([
      this.col('matches').where('lostReporterId', '==', userId).get(),
      this.col('matches').where('foundReporterId', '==', userId).get(),
    ]);
    const map = new Map<string, MatchRecord>();
    for (const d of [...lostSnap.docs, ...foundSnap.docs]) {
      const m = d.data() as MatchRecord;
      map.set(m.id, m);
    }
    return Array.from(map.values()).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  async listAllMatches(): Promise<MatchRecord[]> {
    const snap = await this.col('matches').limit(250).get();
    return snap.docs
      .map((d) => d.data() as MatchRecord)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  async approveRecoveryAtomic(params: {
    matchId: string;
    reviewerId: string;
    reviewerName: string;
    isSteward: boolean;
    renewOnly: boolean;
    manualReviewReason?: string | null;
    safeMeetupSuggestion?: string | null;
    privateRecoveryLocation?: RecoveryLocation | null;
    recoveryPinHash: string;
    recoveryPinSealed: string;
    recoveryTokenId: string;
    recoveryTokenSigned: string;
    recoveryExpiresAt: string;
    nowIso: string;
  }): Promise<AtomicApproveOutcome> {
    return this.db.runTransaction(async (tx) => {
      const matchRef = this.col('matches').doc(params.matchId);
      const matchSnap = await tx.get(matchRef);
      if (!matchSnap.exists) {
        return { ok: false, statusCode: 404, error: 'Match case not found.' };
      }
      const match = matchSnap.data() as MatchRecord;

      if (match.foundReporterId !== params.reviewerId && !params.isSteward) {
        return {
          ok: false,
          statusCode: 403,
          error: 'Only the finder or an authorized human steward/admin can approve recovery.',
        };
      }
      if (match.status === 'recovered' || match.recoveryUsedAt) {
        return { ok: false, statusCode: 409, error: 'This match has already been recovered.' };
      }
      if (match.status === 'dismissed' || match.resolutionStatus === 'resolved_rejected') {
        return { ok: false, statusCode: 409, error: 'Dismissed matches cannot be approved.' };
      }

      const lostRef = this.col('items').doc(match.lostItemId);
      const foundRef = this.col('items').doc(match.foundItemId);
      const [lostSnap, foundSnap, foundMatchesSnap, lostMatchesSnap] = await Promise.all([
        tx.get(lostRef),
        tx.get(foundRef),
        tx.get(this.col('matches').where('foundItemId', '==', match.foundItemId)),
        tx.get(this.col('matches').where('lostItemId', '==', match.lostItemId)),
      ]);

      if (!lostSnap.exists || !foundSnap.exists) {
        return { ok: false, statusCode: 404, error: 'Associated lost/found items missing.' };
      }
      const lostItem = lostSnap.data() as ItemRecord;
      const foundItem = foundSnap.data() as ItemRecord;

      if (
        lostItem.status === 'recovered' ||
        lostItem.status === 'closed' ||
        foundItem.status === 'recovered' ||
        foundItem.status === 'closed'
      ) {
        return {
          ok: false,
          statusCode: 409,
          error: 'An associated item is already recovered or closed.',
        };
      }

      const siblingMap = new Map<string, MatchRecord>();
      for (const doc of [...foundMatchesSnap.docs, ...lostMatchesSnap.docs]) {
        const m = doc.data() as MatchRecord;
        if (m.id !== match.id) siblingMap.set(m.id, m);
      }

      if (params.renewOnly) {
        if (match.status !== 'approved_for_recovery') {
          return {
            ok: false,
            statusCode: 409,
            error: 'Handover code renewal is only allowed for approved recovery cases.',
          };
        }
      } else {
        if (match.status === 'approved_for_recovery') {
          return {
            ok: false,
            statusCode: 409,
            error: 'Match is already approved for recovery.',
          };
        }

        const activeConflict = Array.from(siblingMap.values()).some(
          (m) => m.status === 'approved_for_recovery' || m.status === 'recovered',
        );
        if (activeConflict) {
          return {
            ok: false,
            statusCode: 409,
            error: 'Another match already holds an active or completed recovery.',
          };
        }

        const escalated =
          match.conflictDetected ||
          match.ambiguityDetected ||
          match.fraudRisk === 'high' ||
          match.status === 'manual_review_required' ||
          match.resolutionStatus === 'unresolved_manual_review';

        if (escalated && !params.isSteward) {
          return {
            ok: false,
            statusCode: 403,
            error: 'Escalated cases require Steward/Admin verification.',
          };
        }
        if (!params.isSteward && match.claimantAnswers.length === 0) {
          return {
            ok: false,
            statusCode: 400,
            error: 'Claimant must answer verification questions before approval.',
          };
        }
        if (!params.isSteward && match.status !== 'verification_passed') {
          return {
            ok: false,
            statusCode: 409,
            error: 'Finder can only approve after verification passes.',
          };
        }
      }

      const dismissedSiblings: MatchRecord[] = [];
      if (!params.renewOnly) {
        for (const sib of siblingMap.values()) {
          if (sib.status === 'dismissed' || sib.status === 'recovered') continue;
          const dismissed: MatchRecord = {
            ...sib,
            status: 'dismissed',
            resolutionStatus: 'resolved_rejected',
            manualReviewReason: `Competing claim closed in favor of approved recovery (${params.reviewerName}).`,
            updatedAt: params.nowIso,
          };
          tx.set(this.col('matches').doc(sib.id), dismissed);
          dismissedSiblings.push(dismissed);
        }
      }

      const updatedMatch: MatchRecord = {
        ...match,
        status: 'approved_for_recovery',
        resolutionStatus: 'resolved_approved',
        manualReviewReason:
          params.manualReviewReason !== undefined
            ? params.manualReviewReason
            : match.manualReviewReason,
        safeMeetupSuggestion:
          params.safeMeetupSuggestion ?? match.safeMeetupSuggestion,
        privateRecoveryLocation:
          params.privateRecoveryLocation !== undefined
            ? params.privateRecoveryLocation
            : match.privateRecoveryLocation ?? null,
        recoveryIssuedToUserId: match.lostReporterId,
        recoveryPinHash: params.recoveryPinHash,
        recoveryPinSealed: params.recoveryPinSealed,
        recoveryTokenId: params.recoveryTokenId,
        recoveryTokenSigned: params.recoveryTokenSigned,
        recoveryExpiresAt: params.recoveryExpiresAt,
        recoveryUsedAt: null,
        pinFailedAttempts: 0,
        updatedAt: params.nowIso,
      };
      tx.set(matchRef, updatedMatch);

      for (const [ref, it] of [
        [lostRef, lostItem] as const,
        [foundRef, foundItem] as const,
      ]) {
        tx.set(ref, {
          ...it,
          status: 'recovery_pending',
          updatedAt: params.nowIso,
          workflowTrace: it.workflowTrace.map((step) =>
            step.stage === 'verification_agent'
              ? {
                  ...step,
                  status: 'completed' as const,
                  completedAt: params.nowIso,
                  summary: `Ownership approved via human-in-the-loop review by ${params.reviewerName}.`,
                }
              : step,
          ),
        });
      }

      return { ok: true, match: updatedMatch, dismissedSiblings };
    });
  }

  async completeRecoveryAtomic(params: {
    matchId: string;
    verifierId: string;
    isSteward: boolean;
    nowIso: string;
    maxPinAttempts: number;
    verifyPin: (match: MatchRecord) => boolean;
    verifyToken?: (match: MatchRecord) => boolean;
  }): Promise<AtomicRedeemOutcome> {
    return this.db.runTransaction(async (tx) => {
      const matchRef = this.col('matches').doc(params.matchId);
      const matchSnap = await tx.get(matchRef);
      if (!matchSnap.exists) {
        return { ok: false, reason: 'not_found', statusCode: 404, error: 'Match case not found.' };
      }
      const match = matchSnap.data() as MatchRecord;

      if (match.foundReporterId !== params.verifierId && !params.isSteward) {
        return {
          ok: false,
          reason: 'forbidden',
          statusCode: 403,
          error: 'Only the finder or an authorized steward can finalize item handoff.',
        };
      }
      if (match.recoveryUsedAt || match.status === 'recovered') {
        return {
          ok: false,
          reason: 'already_consumed',
          statusCode: 409,
          error: 'Single-use handover code has already been redeemed.',
        };
      }
      if (match.status !== 'approved_for_recovery') {
        return {
          ok: false,
          reason: 'invalid_state',
          statusCode: 409,
          error: 'Match must be approved before redeeming handover code.',
        };
      }
      if (!match.recoveryPinHash || !match.recoveryExpiresAt) {
        return {
          ok: false,
          reason: 'invalid_state',
          statusCode: 409,
          error: 'Recovery handover code metadata missing or invalidated.',
        };
      }
      if (new Date(match.recoveryExpiresAt).getTime() <= new Date(params.nowIso).getTime()) {
        return {
          ok: false,
          reason: 'expired',
          statusCode: 410,
          error: 'Recovery handover code has expired. Please renew the handover code.',
        };
      }
      if (params.verifyToken && !params.verifyToken(match)) {
        return {
          ok: false,
          reason: 'invalid_token',
          statusCode: 403,
          error: 'Invalid or expired signed recovery token.',
        };
      }

      const lostRef = this.col('items').doc(match.lostItemId);
      const foundRef = this.col('items').doc(match.foundItemId);
      const [lostSnap, foundSnap, foundMatchesSnap, lostMatchesSnap] = await Promise.all([
        tx.get(lostRef),
        tx.get(foundRef),
        tx.get(this.col('matches').where('foundItemId', '==', match.foundItemId)),
        tx.get(this.col('matches').where('lostItemId', '==', match.lostItemId)),
      ]);
      if (!lostSnap.exists || !foundSnap.exists) {
        return { ok: false, reason: 'invalid_state', statusCode: 404, error: 'Items missing.' };
      }
      const lostItem = lostSnap.data() as ItemRecord;
      const foundItem = foundSnap.data() as ItemRecord;

      if (lostItem.status === 'recovered' || foundItem.status === 'recovered') {
        return {
          ok: false,
          reason: 'already_consumed',
          statusCode: 409,
          error: 'Item has already been recovered.',
        };
      }

      if (!params.verifyPin(match)) {
        const nextAttempts = match.pinFailedAttempts + 1;
        const locked = nextAttempts >= params.maxPinAttempts;
        const failedMatch: MatchRecord = {
          ...match,
          pinFailedAttempts: nextAttempts,
          status: locked ? 'manual_review_required' : match.status,
          resolutionStatus: locked ? 'unresolved_manual_review' : match.resolutionStatus,
          fraudRisk: locked ? 'high' : match.fraudRisk,
          fraudSignals: locked
            ? Array.from(
                new Set([
                  ...match.fraudSignals,
                  `Single-use handover code brute-force lockout after ${nextAttempts} wrong PIN attempts.`,
                ]),
              )
            : match.fraudSignals,
          recoveryPinHash: locked ? null : match.recoveryPinHash,
          recoveryPinSealed: locked ? null : match.recoveryPinSealed,
          manualReviewReason: locked
            ? 'Handover code invalidated after 3 wrong PIN attempts; escalated to admin review.'
            : match.manualReviewReason,
          updatedAt: params.nowIso,
        };
        tx.set(matchRef, failedMatch);
        return {
          ok: false,
          reason: 'invalid_pin',
          statusCode: 403,
          attempts: nextAttempts,
          locked,
          match: failedMatch,
          error: locked
            ? 'Handover code invalidated after too many failed attempts. Case routed to manual review.'
            : `Incorrect 6-digit handover code (${nextAttempts}/${params.maxPinAttempts} attempts).`,
        };
      }

      const completed: MatchRecord = {
        ...match,
        status: 'recovered',
        resolutionStatus: 'resolved_approved',
        recoveryUsedAt: params.nowIso,
        recoveredAt: params.nowIso,
        recoveryPinHash: null,
        recoveryPinSealed: null,
        updatedAt: params.nowIso,
      };
      tx.set(matchRef, completed);

      for (const [ref, it] of [
        [lostRef, lostItem] as const,
        [foundRef, foundItem] as const,
      ]) {
        tx.set(ref, {
          ...it,
          status: 'recovered',
          updatedAt: params.nowIso,
          workflowTrace: it.workflowTrace.map((step) =>
            step.stage === 'recovery_agent'
              ? {
                  ...step,
                  status: 'completed' as const,
                  completedAt: params.nowIso,
                  toolsInvoked: ['single_use_pin_hmac', 'handoff_ledger'],
                  summary:
                    'Item Successfully Reclaimed — single-use handover code verified and invalidated.',
                }
              : step,
          ),
        });
      }

      for (const doc of [...foundMatchesSnap.docs, ...lostMatchesSnap.docs]) {
        const sib = doc.data() as MatchRecord;
        if (sib.id === match.id || sib.status === 'dismissed' || sib.status === 'recovered') {
          continue;
        }
        tx.set(this.col('matches').doc(sib.id), {
          ...sib,
          status: 'dismissed',
          resolutionStatus: 'resolved_rejected',
          manualReviewReason: 'Item was recovered under another verified match.',
          updatedAt: params.nowIso,
        });
      }

      return { ok: true, match: completed };
    });
  }

  async createNotification(notification: NotificationItem): Promise<void> {
    await this.col('notifications').doc(notification.id).set(notification);
  }

  async listNotificationsForUser(userId: string): Promise<NotificationItem[]> {
    const snap = await this.col('notifications').where('userId', '==', userId).get();
    return snap.docs
      .map((d) => d.data() as NotificationItem)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, 50);
  }

  async markNotificationRead(id: string, userId: string): Promise<boolean> {
    const doc = await this.col('notifications').doc(id).get();
    if (!doc.exists) return false;
    const data = doc.data() as NotificationItem;
    if (data.userId !== userId) return false;
    await this.col('notifications').doc(id).update({ read: true });
    return true;
  }

  async recordDecision(decision: AgentDecisionRecord): Promise<void> {
    await this.col('agent_decisions').doc(decision.id).set(decision);
  }

  async listDecisionsForMatch(matchId: string): Promise<AgentDecisionRecord[]> {
    const snap = await this.col('agent_decisions').where('matchId', '==', matchId).get();
    return snap.docs
      .map((d) => d.data() as AgentDecisionRecord)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  async listDecisionsForItem(itemId: string): Promise<AgentDecisionRecord[]> {
    const snap = await this.col('agent_decisions').where('itemId', '==', itemId).get();
    return snap.docs
      .map((d) => d.data() as AgentDecisionRecord)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  async listRecentDecisions(limit = 100): Promise<AgentDecisionRecord[]> {
    const snap = await this.col('agent_decisions').limit(250).get();
    return snap.docs
      .map((d) => d.data() as AgentDecisionRecord)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, limit);
  }

  async recordClaimAttempt(attempt: ClaimAttemptRecord): Promise<void> {
    await this.col('claim_attempts').doc(attempt.id).set(attempt);
  }

  async acceptReportAtomic(item: ItemRecord, requestHash: string) {
    return this.db.runTransaction(async (tx) => {
      if (item.idempotencyKey) {
        const key = crypto.createHash('sha256').update(JSON.stringify([item.reporterId, item.idempotencyKey])).digest('hex');
        const ref = this.col('report_requests').doc(key);
        const prior = await tx.get(ref);
        if (prior.exists) {
          const value = prior.data()!;
          if (value.requestHash !== requestHash) throw new AdmissionError('Idempotency key was used with different report content. Use a new key.');
          const existing = await tx.get(this.col('items').doc(value.itemId));
          if (!existing.exists) throw new AdmissionError('Prior report is unavailable. Use a new idempotency key.');
          return { item: existing.data() as ItemRecord, deduplicated: true };
        }
        const legacy = await tx.get(this.col('items').where('reporterId', '==', item.reporterId));
        if (legacy.docs.some((d) => d.data().idempotencyKey === item.idempotencyKey)) throw new AdmissionError('This legacy idempotency key has no request hash. Use a new key.');
        tx.create(ref, {requestHash, itemId: item.id});
      }
      tx.create(this.col('items').doc(item.id), item);
      return {item, deduplicated: false};
    });
  }

  async commitDirectClaimAtomic(input: {foundItemId: string; attempt: ClaimAttemptRecord; item: ItemRecord | null; match: MatchRecord | null}): Promise<void> {
    const originalMatch = input.match ? structuredClone(input.match) : null;
    const committed = await this.db.runTransaction(async (tx) => {
      const guardKey = crypto.createHash('sha256').update(input.attempt.userId).digest('hex');
      const guard = this.col('claim_guards').doc(guardKey);
      const [foundDoc, guardDoc, matchDocs, attemptDocs] = await Promise.all([
        tx.get(this.col('items').doc(input.foundItemId)), tx.get(guard),
        tx.get(this.col('matches').where('foundItemId', '==', input.foundItemId)),
        tx.get(this.col('claim_attempts').where('userId', '==', input.attempt.userId)),
      ]);
      const found = foundDoc.exists ? foundDoc.data() as ItemRecord : null;
      const matches = matchDocs.docs.map((d) => d.data() as MatchRecord);
      const attempts = attemptDocs.docs.map((d) => d.data() as ClaimAttemptRecord);
      assertClaimAdmission(found, input.attempt.userId, matches, attempts);
      const match = originalMatch ? structuredClone(originalMatch) : null;
      if (input.item && match) {
        const others = reconcileClaimConflicts(match, matches);
        tx.create(this.col('items').doc(input.item.id), input.item);
        tx.create(this.col('matches').doc(match.id), match);
        others.forEach((m) => tx.set(this.col('matches').doc(m.id), m));
        if (others.length && found) tx.set(foundDoc.ref, {...found, status: 'needs_review', updatedAt: match.updatedAt});
      }
      tx.set(guard, {version: Number(guardDoc.data()?.version ?? 0) + 1});
      tx.create(this.col('claim_attempts').doc(input.attempt.id), {...input.attempt, createdAt: new Date().toISOString()});
      return match;
    });
    if (input.match && committed) Object.assign(input.match, committed);
  }

  async listClaimAttemptsForUser(userId: string): Promise<ClaimAttemptRecord[]> {
    const snap = await this.col('claim_attempts').where('userId', '==', userId).get();
    return snap.docs
      .map((d) => d.data() as ClaimAttemptRecord)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, 200);
  }
}