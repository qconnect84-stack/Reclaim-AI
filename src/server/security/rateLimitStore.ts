import type { ClientRateLimitInfo, Options, Store } from 'express-rate-limit';
import type { Repository } from '../storage/repository.js';

interface MemoryBucket {
  count: number;
  resetAtMs: number;
}

/**
 * Distributed rate-limit store backed by the active Repository (PostgreSQL atomic upsert in Supabase mode)
 * with safe in-memory fallback for local SQLite or transient connectivity hiccups.
 */
export class DistributedRateLimitStore implements Store {
  private readonly repo: Repository;
  private readonly namespace: string;
  private windowMs = 60_000;
  private readonly memoryFallback = new Map<string, MemoryBucket>();

  constructor(repo: Repository, namespace: string) {
    this.repo = repo;
    this.namespace = namespace;
  }

  init(options: Options): void {
    this.windowMs = options.windowMs;
  }

  private namespacedKey(key: string): string {
    return `${this.namespace}:${key}`;
  }

  async increment(key: string): Promise<ClientRateLimitInfo> {
    const fullKey = this.namespacedKey(key);
    if (this.repo.incrementRateLimit) {
      try {
        return await this.repo.incrementRateLimit(fullKey, this.windowMs);
      } catch {
        // Fallback to local memory window so rate-limiter storage glitches never take down API traffic
      }
    }

    const now = Date.now();
    const existing = this.memoryFallback.get(fullKey);
    if (!existing || existing.resetAtMs <= now) {
      const next: MemoryBucket = { count: 1, resetAtMs: now + this.windowMs };
      if (this.memoryFallback.size > 5000) {
        this.memoryFallback.clear();
      }
      this.memoryFallback.set(fullKey, next);
      return { totalHits: 1, resetTime: new Date(next.resetAtMs) };
    }
    existing.count += 1;
    return { totalHits: existing.count, resetTime: new Date(existing.resetAtMs) };
  }

  async decrement(key: string): Promise<void> {
    const fullKey = this.namespacedKey(key);
    const existing = this.memoryFallback.get(fullKey);
    if (existing && existing.count > 0) {
      existing.count -= 1;
    }
  }

  async resetKey(key: string): Promise<void> {
    const fullKey = this.namespacedKey(key);
    this.memoryFallback.delete(fullKey);
    if (this.repo.resetRateLimit) {
      await this.repo.resetRateLimit(fullKey).catch(() => undefined);
    }
  }
}
