import { FRAUD_LIMITS } from '../../shared/constants.js';
import type { FraudRiskLevel } from '../../shared/schemas.js';

export interface UserFraudProfile {
  riskLevel: FraudRiskLevel;
  signals: string[];
  recentClaims24h: number;
  recentFailedVerifications24h: number;
  claimRateLimited: boolean;
  verificationLocked: boolean;
}

export interface ClaimAttemptInput {
  userId: string;
  matchId: string | null;
  action: 'claim_created' | 'verification_failed' | 'verification_passed' | 'pin_failed';
  createdAt: string;
}

export function assessUserFraudProfile(
  attempts: ClaimAttemptInput[],
  matchId?: string,
  nowMs = Date.now(),
): UserFraudProfile {
  const window24hCutoff = nowMs - FRAUD_LIMITS.claimWindowHours * 60 * 60 * 1000;
  const recent24h = attempts.filter((a) => new Date(a.createdAt).getTime() >= window24hCutoff);

  const recentClaims24h = recent24h.filter((a) => a.action === 'claim_created').length;
  const recentFailedVerifications24h = recent24h.filter(
    (a) => a.action === 'verification_failed',
  ).length;

  const failedOnThisMatch = matchId
    ? attempts.filter((a) => a.matchId === matchId && a.action === 'verification_failed').length
    : 0;
  const pinFailedOnThisMatch = matchId
    ? attempts.filter((a) => a.matchId === matchId && a.action === 'pin_failed').length
    : 0;

  const signals: string[] = [];
  if (recentClaims24h >= FRAUD_LIMITS.maxClaimsPerWindow) {
    signals.push(
      `Repeated claim threshold reached (${recentClaims24h} claims in 24h).`,
    );
  }
  if (recentFailedVerifications24h >= FRAUD_LIMITS.maxFailedVerificationsPerUser24h) {
    signals.push(
      `High failed ownership verification count (${recentFailedVerifications24h} failures in 24h).`,
    );
  } else if (recentFailedVerifications24h >= 2) {
    signals.push(`Multiple failed verification attempts in 24h (${recentFailedVerifications24h}).`);
  }
  if (failedOnThisMatch >= FRAUD_LIMITS.maxFailedVerificationsPerMatch) {
    signals.push(
      `Match verification retry limit exceeded (${failedOnThisMatch} failed attempts).`,
    );
  }
  if (pinFailedOnThisMatch >= FRAUD_LIMITS.maxPinAttemptsPerMatch) {
    signals.push(
      `Single-use handover code brute-force threshold reached (${pinFailedOnThisMatch} wrong PINs).`,
    );
  }

  // R11: Decouple new-claim creation velocity from existing-claim verification attempts
  const claimRateLimited = recentClaims24h >= FRAUD_LIMITS.maxClaimsPerWindow;
  const verificationLocked =
    recentFailedVerifications24h >= FRAUD_LIMITS.maxFailedVerificationsPerUser24h ||
    failedOnThisMatch >= FRAUD_LIMITS.maxFailedVerificationsPerMatch;

  let riskLevel: FraudRiskLevel = 'low';
  if (
    claimRateLimited ||
    verificationLocked ||
    pinFailedOnThisMatch >= FRAUD_LIMITS.maxPinAttemptsPerMatch ||
    signals.length >= 2
  ) {
    riskLevel = 'high';
  } else if (signals.length === 1) {
    riskLevel = 'medium';
  }

  return {
    riskLevel,
    signals,
    recentClaims24h,
    recentFailedVerifications24h,
    claimRateLimited,
    verificationLocked,
  };
}
