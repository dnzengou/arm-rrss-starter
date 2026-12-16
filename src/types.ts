import type { ZodSchema } from "zod";

/**
 * Blueprint-canonical gateway status codes (per the ARM+RRSS starter README):
 *   4010 unauthorised scope / expired or tenant-mismatched token
 *   4030 permission permanently denied (denial memory, circuit breaker)
 *   4220 strict schema violation
 *   4290 tenant rate-limit exceeded
 *   5020 egress / execution failure (SSRF block, timeout, exec error)
 *   5030 kill switch active or node draining
 *   5000 audit commit failure (unrecoverable)
 */
export type GatewayCode =
  | 4010
  | 4030
  | 4220
  | 4290
  | 5000
  | 5020
  | 5030;

export type ToolStatus =
  | "EXECUTED"
  | "STAGED_DRAFT_ONLY"
  | "CACHED_REPLAY"
  | "REJECTED";

export type ToolCall = {
  tenantId: string;
  agentSessionId: string;
  /** Alias kept for the blueprint's `session_id` key. */
  toolName: string;
  arguments: Record<string, unknown>;
  callIssuedAt: string;
  /**
   * HMAC-signed human-approval flag that lets a DRAFT_ONLY-staged mutation
   * execute. `approved: true` alone is not enough — `approvalSignature`
   * must verify against the control-plane secret for the exact payload.
   */
  approved?: boolean;
  approvalSignature?: string;
};

export type ToolDefinition = {
  name: string;
  schema: ZodSchema;
  /** Minimum OAuth-scoped claim required to call this tool (e.g. `calendar.read_freebusy`). */
  requiredScope: string;
  /** If true, the tool mutates external state; mutations are forced through DRAFT_ONLY. */
  mutating: boolean;
  /** Executed only after all seven gates pass. */
  execute: (args: Record<string, unknown>) => Promise<unknown>;
};

export type GatewayDecision =
  | { kind: "pass"; result?: unknown }
  | { kind: "deny"; status: GatewayCode; reason: string };

export type AuthToken = {
  /** Signed, PKCE-derived, short-lived bearer. */
  bearer: string;
  /** Exact non-wildcard scope claim, e.g. `calendar.read_freebusy`. */
  scope: string;
  /** Milliseconds since epoch at which the token expires. */
  exp: number;
  tenantId: string;
  agentSessionId: string;
};

export type KillLevel = "global" | "tenant" | "tool" | "session";

export type AuditOutcome = "EXECUTED" | "STAGED_DRAFT_ONLY" | "EXECUTION_BLOCKED" | "REJECTED";

export type AuditEntry = {
  index: number;
  timestampUtc: string;
  tenantId: string;
  agentSessionId: string;
  toolName: string;
  status: AuditOutcome;
  payloadJson: string;
  previousHash: string;
  currentHash: string;
};

export type GatewayContext = {
  call: ToolCall;
  tool: ToolDefinition;
  token: AuthToken;
  /** Idempotency key is computed in Stage 6 but may be inspected downstream. */
  idempotencyKey?: string;
};
