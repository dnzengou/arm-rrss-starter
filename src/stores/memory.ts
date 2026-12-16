import type { KillLevel } from "../types.ts";

export interface DenialStore {
  isDenied(tenantId: string, agentSessionId: string, toolName: string): Promise<boolean>;
  recordDenial(tenantId: string, agentSessionId: string, toolName: string): Promise<void>;
}

export interface CircuitBreakerStore {
  incrementRejection(tenantId: string, agentSessionId: string): Promise<number>;
  resetRejections(tenantId: string, agentSessionId: string): Promise<void>;
  getRejectionCount(tenantId: string, agentSessionId: string): Promise<number>;
}

export interface KillSwitchStore {
  isActive(level: KillLevel, key?: string): Promise<boolean>;
  activate(level: KillLevel, key?: string): Promise<void>;
  deactivate(level: KillLevel, key?: string): Promise<void>;
}

export interface IdempotencyStore {
  getCached(key: string): Promise<unknown | undefined>;
  setCached(key: string, value: unknown, ttlSeconds: number): Promise<void>;
}

export interface RateLimitStore {
  /** Returns true when the request should be rejected. */
  shouldThrottle(tenantId: string, perMinuteLimit: number): Promise<boolean>;
}

type Entry<T> = { value: T; expiresAt: number };

export class InMemoryStores
  implements DenialStore, CircuitBreakerStore, KillSwitchStore, IdempotencyStore, RateLimitStore
{
  private readonly denials = new Set<string>();
  private readonly rejections = new Map<string, number>();
  private readonly killFlags = new Set<string>();
  private readonly idempotency = new Map<string, Entry<unknown>>();
  private readonly rateWindows = new Map<string, number[]>();

  // --- denial memory --------------------------------------------------------
  async isDenied(tenantId: string, sessionId: string, tool: string): Promise<boolean> {
    return this.denials.has(`${tenantId}:${sessionId}:${tool}`);
  }
  async recordDenial(tenantId: string, sessionId: string, tool: string): Promise<void> {
    this.denials.add(`${tenantId}:${sessionId}:${tool}`);
  }

  // --- circuit breaker ------------------------------------------------------
  async incrementRejection(tenantId: string, sessionId: string): Promise<number> {
    const key = `${tenantId}:${sessionId}`;
    const next = (this.rejections.get(key) ?? 0) + 1;
    this.rejections.set(key, next);
    return next;
  }
  async resetRejections(tenantId: string, sessionId: string): Promise<void> {
    this.rejections.delete(`${tenantId}:${sessionId}`);
  }
  async getRejectionCount(tenantId: string, sessionId: string): Promise<number> {
    return this.rejections.get(`${tenantId}:${sessionId}`) ?? 0;
  }

  // --- kill switches --------------------------------------------------------
  async isActive(level: KillLevel, key?: string): Promise<boolean> {
    return this.killFlags.has(this.killKey(level, key));
  }
  async activate(level: KillLevel, key?: string): Promise<void> {
    this.killFlags.add(this.killKey(level, key));
  }
  async deactivate(level: KillLevel, key?: string): Promise<void> {
    this.killFlags.delete(this.killKey(level, key));
  }
  private killKey(level: KillLevel, key?: string): string {
    return key ? `${level}:${key}` : level;
  }

  // --- idempotency ----------------------------------------------------------
  async getCached(key: string): Promise<unknown | undefined> {
    const hit = this.idempotency.get(key);
    if (!hit) return undefined;
    if (hit.expiresAt < Date.now()) {
      this.idempotency.delete(key);
      return undefined;
    }
    return hit.value;
  }
  async setCached(key: string, value: unknown, ttlSeconds: number): Promise<void> {
    this.idempotency.set(key, { value, expiresAt: Date.now() + ttlSeconds * 1000 });
  }

  // --- rate limit (token-bucket surrogate) ----------------------------------
  async shouldThrottle(tenantId: string, perMinuteLimit: number): Promise<boolean> {
    const now = Date.now();
    const window = this.rateWindows.get(tenantId) ?? [];
    const cutoff = now - 60_000;
    const pruned = window.filter((ts) => ts >= cutoff);
    pruned.push(now);
    this.rateWindows.set(tenantId, pruned);
    return pruned.length > perMinuteLimit;
  }
}
