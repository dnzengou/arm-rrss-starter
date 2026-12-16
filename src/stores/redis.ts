/**
 * Redis-backed store adapter scaffold (per the starter README "Next Steps":
 * "Replace the in-memory maps in GatewayState with Redis-backed stores").
 *
 * This file is a wiring template — it does not import a Redis client so
 * the project stays zero-runtime-deps for local use. To activate:
 *   1. `npm install ioredis`  (or `@upstash/redis` for Vercel-native)
 *   2. Uncomment the client import below.
 *   3. Pass a `RedisStores` instance to the Gateway options in
 *      `api/_control-plane.ts` (one adapter implements every store
 *      interface, just like `InMemoryStores`).
 *
 * The 24-hour TTL on denial memory and the per-minute token-bucket window
 * are enforced server-side by Redis TTLs, so the gateway code stays unchanged.
 */

import type {
  CircuitBreakerStore,
  DenialStore,
  IdempotencyStore,
  KillSwitchStore,
  RateLimitStore,
} from "./memory.ts";
import type { KillLevel } from "../types.ts";

// import type { Redis } from "ioredis";  // ← uncomment on install
type Redis = {
  get(k: string): Promise<string | null>;
  set(k: string, v: string, ...args: unknown[]): Promise<unknown>;
  del(k: string): Promise<number>;
  exists(k: string): Promise<number>;
  incr(k: string): Promise<number>;
  expire(k: string, seconds: number): Promise<number>;
  zadd(k: string, score: number, member: string): Promise<number>;
  zremrangebyscore(k: string, min: number, max: number): Promise<number>;
  zcard(k: string): Promise<number>;
};

export class RedisStores
  implements DenialStore, CircuitBreakerStore, KillSwitchStore, IdempotencyStore, RateLimitStore
{
  constructor(
    private readonly rdb: Redis,
    private readonly denialTtlSeconds = 24 * 60 * 60,
  ) {}

  private denialKey(t: string, s: string, tool: string): string {
    return `denial:${t}:${s}:${tool}`;
  }

  async isDenied(t: string, s: string, tool: string): Promise<boolean> {
    return (await this.rdb.exists(this.denialKey(t, s, tool))) > 0;
  }
  async recordDenial(t: string, s: string, tool: string): Promise<void> {
    const k = this.denialKey(t, s, tool);
    await this.rdb.set(k, "1", "EX", this.denialTtlSeconds);
  }

  async incrementRejection(t: string, s: string): Promise<number> {
    const k = `breaker:${t}:${s}`;
    const n = await this.rdb.incr(k);
    if (n === 1) await this.rdb.expire(k, 60);
    return n;
  }
  async resetRejections(t: string, s: string): Promise<void> {
    await this.rdb.del(`breaker:${t}:${s}`);
  }
  async getRejectionCount(t: string, s: string): Promise<number> {
    const raw = await this.rdb.get(`breaker:${t}:${s}`);
    return raw ? Number.parseInt(raw, 10) : 0;
  }

  async isActive(level: KillLevel, key?: string): Promise<boolean> {
    return (await this.rdb.exists(`kill:${level}${key ? `:${key}` : ""}`)) > 0;
  }
  async activate(level: KillLevel, key?: string): Promise<void> {
    await this.rdb.set(`kill:${level}${key ? `:${key}` : ""}`, "1");
  }
  async deactivate(level: KillLevel, key?: string): Promise<void> {
    await this.rdb.del(`kill:${level}${key ? `:${key}` : ""}`);
  }

  async getCached(key: string): Promise<unknown | undefined> {
    const raw = await this.rdb.get(`idem:${key}`);
    return raw === null ? undefined : JSON.parse(raw);
  }
  async setCached(key: string, value: unknown, ttlSeconds: number): Promise<void> {
    await this.rdb.set(`idem:${key}`, JSON.stringify(value), "EX", ttlSeconds);
  }

  async shouldThrottle(tenantId: string, perMinuteLimit: number): Promise<boolean> {
    // Sliding-window token bucket in a Redis sorted set keyed by timestamp.
    const key = `rate:${tenantId}`;
    const now = Date.now();
    await this.rdb.zremrangebyscore(key, 0, now - 60_000);
    await this.rdb.zadd(key, now, `${now}-${Math.random()}`);
    await this.rdb.expire(key, 61);
    const count = await this.rdb.zcard(key);
    return count > perMinuteLimit;
  }
}
