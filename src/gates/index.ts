import { createHmac } from "node:crypto";
import type { ZodError } from "zod";
import type {
  GatewayContext,
  GatewayDecision,
  KillLevel,
  ToolCall,
  ToolDefinition,
  AuthToken,
} from "../types.ts";
import type {
  CircuitBreakerStore,
  DenialStore,
  IdempotencyStore,
  KillSwitchStore,
  RateLimitStore,
} from "../stores/memory.ts";

export type GateDependencies = {
  denials: DenialStore;
  breaker: CircuitBreakerStore;
  kill: KillSwitchStore;
  rateLimit: RateLimitStore;
  idempotency: IdempotencyStore;
  idempotencyKeyTtlSeconds: number;
  /** Max consecutive tool rejections before the breaker opens (default 3). */
  maxConsecutiveRejections: number;
  /** Tenant-level per-minute cap (default 60). */
  rpmLimit: number;
  /** Secret used to derive idempotency keys (never leaves Zone 0). */
  idempotencySigningKey: string;
  /** Whether the local gateway node is accepting new work. */
  isNodeHealthy: () => boolean;
};

// ---------------------------------------------------------------------------
// Stage 1: Health & Drain Guard
// ---------------------------------------------------------------------------
export function stageHealth(deps: GateDependencies): GatewayDecision {
  return deps.isNodeHealthy()
    ? { kind: "pass" }
    : { kind: "deny", status: 5030, reason: "stage 1: gateway node draining" };
}

// ---------------------------------------------------------------------------
// Stage 2: OAuth 2.1 & Scoped Bearer Auth
// ---------------------------------------------------------------------------
export function stageAuth(token: AuthToken, tool: ToolDefinition, call: ToolCall): GatewayDecision {
  if (token.scope.includes("*")) {
    // The blueprint forbids wildcard scopes outright.
    return { kind: "deny", status: 4010, reason: "stage 2: wildcard scopes prohibited by policy" };
  }
  if (token.tenantId !== call.tenantId || token.agentSessionId !== call.agentSessionId) {
    return { kind: "deny", status: 4010, reason: "stage 2: token/session mismatch" };
  }
  if (token.exp <= Date.now()) {
    return { kind: "deny", status: 4010, reason: "stage 2: token expired" };
  }
  if (token.scope !== tool.requiredScope) {
    return {
      kind: "deny",
      status: 4010,
      reason: `stage 2: token lacks scope for tool "${tool.name}"`,
    };
  }
  return { kind: "pass" };
}

// ---------------------------------------------------------------------------
// Stage 3: Out-of-Band Kill-Switch + Denial Memory
// ---------------------------------------------------------------------------
export async function stageKillAndDenial(
  deps: GateDependencies,
  call: ToolCall,
): Promise<GatewayDecision> {
  const checks: Array<[KillLevel, string | undefined]> = [
    ["global", undefined],
    ["tenant", call.tenantId],
    ["tool", call.toolName],
    ["session", call.agentSessionId],
  ];
  for (const [level, key] of checks) {
    if (await deps.kill.isActive(level, key)) {
      return {
        kind: "deny",
        status: 5030,
        reason: `stage 3: ${level === "global" ? "level-0 global" : level} kill switch active`,
      };
    }
  }
  if (await deps.denials.isDenied(call.tenantId, call.agentSessionId, call.toolName)) {
    // Non-overridable: once a user denied this tool in-session the model cannot
    // re-probe it, closing the NewCore 31-call loop.
    return {
      kind: "deny",
      status: 4030,
      reason: "stage 3: PERMISSION_PERMANENTLY_DENIED for this session",
    };
  }
  const rejections = await deps.breaker.getRejectionCount(call.tenantId, call.agentSessionId);
  if (rejections >= deps.maxConsecutiveRejections) {
    return {
      kind: "deny",
      status: 4030,
      reason: "stage 3: circuit breaker open after max consecutive rejections",
    };
  }
  return { kind: "pass" };
}

// ---------------------------------------------------------------------------
// Stage 4: Token-Bucket Rate Limiter
// ---------------------------------------------------------------------------
export async function stageRateLimit(
  deps: GateDependencies,
  call: ToolCall,
): Promise<GatewayDecision> {
  const throttled = await deps.rateLimit.shouldThrottle(call.tenantId, deps.rpmLimit);
  return throttled
    ? { kind: "deny", status: 4290, reason: "stage 4: tenant RPM rate limit exceeded" }
    : { kind: "pass" };
}

// ---------------------------------------------------------------------------
// Stage 5: Strict JSON Schema Validation
// ---------------------------------------------------------------------------
export function stageSchema(tool: ToolDefinition, call: ToolCall): GatewayDecision {
  const parsed = tool.schema.safeParse(call.arguments);
  if (parsed.success) return { kind: "pass", result: parsed.data };
  const err = parsed.error as ZodError;
  return {
    kind: "deny",
    status: 4220,
    reason: `stage 5: schema validation failed: ${err.issues
      .map((i) => `${i.path.join(".")} ${i.message}`)
      .join("; ")}`,
  };
}

// ---------------------------------------------------------------------------
// Stage 6: Idempotency Replay Guard
// ---------------------------------------------------------------------------
export async function stageIdempotency(
  deps: GateDependencies,
  ctx: GatewayContext,
): Promise<GatewayDecision> {
  const canonical = canonicalJson(ctx.call.arguments);
  const hmac = createHmac("sha256", deps.idempotencySigningKey);
  hmac.update(`${ctx.call.tenantId}|${ctx.call.agentSessionId}|${ctx.call.toolName}|${canonical}`);
  const key = hmac.digest("hex");
  ctx.idempotencyKey = key;

  const cached = await deps.idempotency.getCached(key);
  if (cached !== undefined) {
    // Return the cached effect-layer result instead of re-executing.
    return { kind: "pass", result: { fromCache: true, value: cached } };
  }
  return { kind: "pass" };
}

// ---------------------------------------------------------------------------
// Stage 7: Egress-Pinned Bounded Execution + Audit Commit
// ---------------------------------------------------------------------------
export type Stage7Outcome = {
  decision: GatewayDecision;
  /** Validated arguments produced by Stage 5 so we don't re-parse untrusted input. */
  validatedArguments: Record<string, unknown>;
};

export function canonicalJson(value: unknown): string {
  // RFC-8785-lite: deterministic key ordering for stable idempotency hashes.
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) =>
    a.localeCompare(b),
  );
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
}
