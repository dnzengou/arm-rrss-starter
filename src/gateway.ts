import { setTimeout as delay } from "node:timers/promises";
import { HashChainedAuditLogger } from "./audit.js";
import {
  canonicalJson,
  stageAuth,
  stageHealth,
  stageIdempotency,
  stageKillAndDenial,
  stageRateLimit,
  stageSchema,
  type GateDependencies,
} from "./gates/index.js";
import type {
  AuthToken,
  GatewayContext,
  GatewayDecision,
  ToolCall,
  ToolDefinition,
  AuditEntry,
} from "./types.js";
import { verifyApproval } from "./approval.js";

export type GatewayOptions = GateDependencies & {
  audit: HashChainedAuditLogger;
  /** Wall-clock budget for the tool's execute() call (default 5000ms). */
  executionTimeoutMs: number;
  /** When true, mutating tools are staged as DRAFT instead of executing. */
  draftOnly: boolean;
  /**
   * HMAC secret the Zone 0 control plane used to sign `approvalSignature`
   * on a DRAFT release. Must be set when draftOnly is true. Must NOT equal
   * `idempotencySigningKey`.
   */
  approvalSigningKey?: string;
  /**
   * Called when the gateway stages mutations. Hand-off to an out-of-band
   * human-approval queue (Zone 0). The staged payload is append-only.
   */
  onDraftStaged?: (entry: AuditEntry) => Promise<void>;
};

export type ExecutionResult =
  | {
      status: "EXECUTED" | "CACHED_REPLAY";
      gatewayCode: 200;
      durationMs: number;
      result: unknown;
      idempotencyKey?: string;
      auditHash: string;
      audit: AuditEntry;
    }
  | {
      status: "STAGED_DRAFT_ONLY";
      gatewayCode: 202;
      idempotencyKey?: string;
      auditHash: string;
      audit: AuditEntry;
      result: { draft_queued: true; requires_human_approval: true };
    }
  | {
      status: "REJECTED";
      gatewayCode: Extract<GatewayDecision, { kind: "deny" }>["status"];
      stage: string;
      error: string;
      auditHash: string;
      audit: AuditEntry;
    };

export class Gateway {
  constructor(
    private readonly tools: Map<string, ToolDefinition>,
    private readonly opts: GatewayOptions,
  ) {}

  async invoke(call: ToolCall, token: AuthToken): Promise<ExecutionResult> {
    const tool = this.tools.get(call.toolName);
    if (!tool) {
      return this.deny(call, "unknown_tool", {
        kind: "deny",
        status: 4030,
        reason: `unknown tool "${call.toolName}"`,
      });
    }

    const stages: Array<[string, () => Promise<GatewayDecision> | GatewayDecision]> = [
      ["health", () => stageHealth(this.opts)],
      ["auth", () => stageAuth(token, tool, call)],
      ["kill_denial", () => stageKillAndDenial(this.opts, call)],
      ["rate_limit", () => stageRateLimit(this.opts, call)],
      ["schema", () => stageSchema(tool, call)],
    ];

    let validatedArgs: Record<string, unknown> = call.arguments;
    for (const [name, step] of stages) {
      const decision = await step();
      if (decision.kind === "deny") {
        await this.opts.breaker.incrementRejection(call.tenantId, call.agentSessionId);
        // A permission denial must also persist to denial memory so a later
        // re-probe short-circuits at Stage 3 (blueprint §R2).
        if (decision.status === 4030) {
          await this.opts.denials.recordDenial(call.tenantId, call.agentSessionId, call.toolName);
        }
        return this.deny(call, name, decision);
      }
      if (name === "schema" && decision.result) {
        validatedArgs = decision.result as Record<string, unknown>;
      }
    }

    // Stages 6 + 7 share context so the idempotency key can be returned in audit.
    const ctx: GatewayContext = { call, tool, token };
    const idemp = await stageIdempotency(this.opts, ctx);
    if (idemp.kind === "deny") return this.deny(call, "idempotency", idemp);

    if (idemp.result && (idemp.result as { fromCache?: boolean }).fromCache) {
      const value = (idemp.result as { value: unknown }).value;
      const audit = await this.opts.audit.logEffect(
        call.tenantId,
        call.agentSessionId,
        call.toolName,
        { args: validatedArgs, cacheHit: true, idempotencyKey: ctx.idempotencyKey },
        "EXECUTED",
      );
      return {
        status: "CACHED_REPLAY",
        gatewayCode: 200,
        durationMs: 0,
        result: value,
        idempotencyKey: ctx.idempotencyKey,
        auditHash: audit.currentHash,
        audit,
      };
    }

    // DRAFT_ONLY gate for mutating tools (blueprint §Gate 3 So·3 / §R4).
    // A signed `approved: true` flag from the control-plane approval queue
    // lets the mutation proceed. The signature is HMAC-SHA256 over the
    // canonical call payload so a stolen signature cannot be replayed on a
    // different tool or different arguments.
    const approvalValid = Boolean(
      call.approved &&
        this.opts.approvalSigningKey &&
        verifyApproval(this.opts.approvalSigningKey, call, call.approvalSignature),
    );
    if (tool.mutating && this.opts.draftOnly && !approvalValid) {
      const audit = await this.opts.audit.logEffect(
        call.tenantId,
        call.agentSessionId,
        call.toolName,
        { args: validatedArgs, idempotencyKey: ctx.idempotencyKey },
        "STAGED_DRAFT_ONLY",
      );
      await this.opts.onDraftStaged?.(audit);
      return {
        status: "STAGED_DRAFT_ONLY",
        gatewayCode: 202,
        idempotencyKey: ctx.idempotencyKey,
        auditHash: audit.currentHash,
        audit,
        result: { draft_queued: true, requires_human_approval: true },
      };
    }

    // Stage 7: bounded execution with race-based timeout. In production this
    // runs in a Firecracker/gVisor sandbox with Setpgid=true and SIGKILL on
    // timeout (blueprint §Gate 2 Rl·2); here Promise.race is the JS analogue.
    const start = Date.now();
    let value: unknown;
    try {
      value = await Promise.race([
        tool.execute(validatedArgs),
        delay(this.opts.executionTimeoutMs, undefined, { ref: false }).then(() => {
          throw new Error(`execution timed out after ${this.opts.executionTimeoutMs}ms`);
        }),
      ]);
    } catch (err) {
      await this.opts.breaker.incrementRejection(call.tenantId, call.agentSessionId);
      // Blueprint code 5020 covers egress blocks, timeouts, and sandbox failures.
      const reason = err instanceof Error ? err.message : String(err);
      await this.opts.audit.logEffect(
        call.tenantId,
        call.agentSessionId,
        call.toolName,
        { args: validatedArgs, error: reason },
        "EXECUTION_BLOCKED",
      );
      return this.deny(call, "execution", { kind: "deny", status: 5020, reason: `stage 7: ${reason}` });
    }

    await this.opts.breaker.resetRejections(call.tenantId, call.agentSessionId);
    await this.opts.idempotency.setCached(
      ctx.idempotencyKey!,
      value,
      this.opts.idempotencyKeyTtlSeconds,
    );
    const audit = await this.opts.audit.logEffect(
      call.tenantId,
      call.agentSessionId,
      call.toolName,
      { args: validatedArgs, idempotencyKey: ctx.idempotencyKey, result: value },
      "EXECUTED",
    );
    return {
      status: "EXECUTED",
      gatewayCode: 200,
      durationMs: Date.now() - start,
      result: value,
      idempotencyKey: ctx.idempotencyKey,
      auditHash: audit.currentHash,
      audit,
    };
  }

  private async deny(
    call: ToolCall,
    stage: string,
    decision: Extract<GatewayDecision, { kind: "deny" }>,
  ): Promise<ExecutionResult> {
    const audit = await this.opts.audit.logEffect(
      call.tenantId,
      call.agentSessionId,
      call.toolName,
      { args: redactArgs(call.arguments), decision },
      "REJECTED",
    );
    return {
      status: "REJECTED",
      gatewayCode: decision.status,
      stage,
      error: decision.reason,
      auditHash: audit.currentHash,
      audit,
    };
  }
}

// Avoid writing raw arguments for a denied call to the audit log — they may
// hold the content that caused the denial (e.g. secret-looking strings).
function redactArgs(args: Record<string, unknown>): Record<string, unknown> {
  const canonical = canonicalJson(args);
  return canonical.length > 512 ? { redacted: true, bytes: canonical.length } : args;
}
