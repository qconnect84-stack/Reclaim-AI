export interface TemporalMatchResult {
  timeDeltaHours: number; // foundAt - lostAt in hours
  temporalDirectionValid: boolean;
  score: number;
}

/**
 * Evaluates temporal plausibility between a lost item timestamp and a found item timestamp.
 * In real lost-and-found scenarios, a found report occurs after (or within a small clock/memory
 * uncertainty tolerance of ~2 hours before) the reported lost time.
 */
export function computeTemporalScore(
  lostOccurredAtIso: string,
  foundOccurredAtIso: string,
): TemporalMatchResult {
  const lostMs = new Date(lostOccurredAtIso).getTime();
  const foundMs = new Date(foundOccurredAtIso).getTime();

  if (Number.isNaN(lostMs) || Number.isNaN(foundMs)) {
    return {
      timeDeltaHours: 0,
      temporalDirectionValid: false,
      score: 0,
    };
  }

  const deltaHours = (foundMs - lostMs) / (1000 * 60 * 60);

  // Found > 2 hours before lost report is typically chronologically implausible
  if (deltaHours < -2) {
    const hoursEarly = Math.abs(deltaHours);
    // Still allow small penalty up to 24h in case user mistyped lost time slightly, near-zero beyond
    const score = hoursEarly <= 24 ? Math.max(0.05, 0.25 * Math.exp(-hoursEarly / 8)) : 0.02;
    return {
      timeDeltaHours: Number(deltaHours.toFixed(2)),
      temporalDirectionValid: false,
      score: Number(score.toFixed(4)),
    };
  }

  const effectiveHours = Math.max(0, deltaHours);
  // Half-life decay around ~7 days (168h): same day -> >0.90, 3 days -> ~0.70, 7 days -> ~0.46
  const score = Math.exp(-effectiveHours / 216);

  return {
    timeDeltaHours: Number(deltaHours.toFixed(2)),
    temporalDirectionValid: true,
    score: Number(Math.min(1, Math.max(0, score)).toFixed(4)),
  };
}
