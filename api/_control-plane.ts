import type { IncomingMessage } from "node:http";
import { z } from "zod";
import { Gateway } from "../src/gateway.js";
import { HashChainedAuditLogger } from "../src/audit.js";
import { InMemoryStores } from "../src/stores/memory.js";
import { pinEgress } from "../src/egress.js";
import type { ToolDefinition } from "../src/types.js";

/** Env-var resolver with one canonical ARM_* name and a legacy fallback. */
function env(canonical: string, legacy?: string, fallback?: string): string | undefined {
  return process.env[canonical] ?? (legacy ? process.env[legacy] : undefined) ?? fallback;
}

/**
 * Shared singleton control plane for every /api endpoint. Vercel Functions
 * may be reused across concurrent invocations on Fluid Compute, so this
 * module-level state is intentional — swap `InMemoryStores` for a Redis
 * adapter when moving to multi-node production.
 */

export const stores = new InMemoryStores();

// ARM_AUDIT_LOG_PATH points to a mounted volume the sandbox cannot write to.
// Set it in `vercel env` to enable /api/audit/verify. Omit to run the logger
// in-memory (tests only).
export const audit = new HashChainedAuditLogger(
  env("ARM_AUDIT_LOG_PATH", "AUDIT_LOG_PATH") ?? null,
);

export const tools = new Map<string, ToolDefinition>([
  [
    "calendar.read_freebusy",
    {
      name: "calendar.read_freebusy",
      schema: z.object({
        start: z.string().datetime(),
        end: z.string().datetime(),
        calendarId: z.string().min(1),
      }),
      requiredScope: "calendar.read_freebusy",
      mutating: false,
      execute: async (args) => ({ busy: [], echoed: args }),
    },
  ],
  [
    "email.send_outbound",
    {
      name: "email.send_outbound",
      schema: z.object({
        recipient: z.string().email().max(254),
        subject: z.string().min(1).max(200),
      }),
      requiredScope: "email.send_outbound",
      mutating: true,
      execute: async (args) => ({ queued: true, args }),
    },
  ],
  [
    "http.fetch",
    {
      name: "http.fetch",
      schema: z.object({
        url: z.string().url().max(2048),
      }),
      requiredScope: "http.fetch",
      mutating: false,
      // Drive the dial-time egress guard end-to-end: pinEgress() throws
      // EgressViolation on loopback / RFC 1918 / 169.254.169.254 / IPv6
      // link-local before any socket is opened. The gateway surfaces that
      // as gateway code 5020.
      execute: async (args) => {
        const url = new URL(args.url as string);
        await pinEgress(url.hostname);
        return { fetched: args.url, note: "egress check passed (demo tool)" };
      },
    },
  ],
]);

export const gateway = new Gateway(tools, {
  denials: stores,
  breaker: stores,
  kill: stores,
  rateLimit: stores,
  idempotency: stores,
  audit,
  idempotencyKeyTtlSeconds: 86_400,
  maxConsecutiveRejections: 3,
  rpmLimit: Number(env("ARM_TENANT_RPM", undefined, "60")),
  idempotencySigningKey:
    env("ARM_IDEMPOTENCY_SECRET", "IDEMPOTENCY_SIGNING_KEY", "dev-signing-key")!,
  approvalSigningKey:
    env("ARM_APPROVAL_SECRET", "APPROVAL_SIGNING_KEY", "dev-approval-key"),
  executionTimeoutMs: 5_000,
  draftOnly: true,
  isNodeHealthy: () => true,
});

/**
 * Minimal admin token check for /api/admin/* endpoints. In production this
 * should be a Vercel Deployment Protection / Vercel Passport-issued OIDC
 * token, or a short-lived HMAC from the Zone 0 control plane.
 */
export function adminAuthorized(req: IncomingMessage): boolean {
  const expected = env("ARM_ADMIN_TOKEN", "ADMIN_BEARER");
  if (!expected) return false; // Fail closed when unconfigured.
  const header = (req.headers["authorization"] as string | undefined) ?? "";
  return header === `Bearer ${expected}`;
}

/** Exposed for the dev server's env-var echo at startup. */
export const effectiveEnv = {
  ARM_APPROVAL_SECRET: env("ARM_APPROVAL_SECRET", "APPROVAL_SIGNING_KEY", "dev-approval-key"),
  ARM_IDEMPOTENCY_SECRET: env("ARM_IDEMPOTENCY_SECRET", "IDEMPOTENCY_SIGNING_KEY", "dev-signing-key"),
  ARM_TENANT_RPM: Number(env("ARM_TENANT_RPM", undefined, "60")),
  ARM_AUDIT_LOG_PATH: env("ARM_AUDIT_LOG_PATH", "AUDIT_LOG_PATH") ?? null,
  ARM_ADMIN_TOKEN_SET: Boolean(env("ARM_ADMIN_TOKEN", "ADMIN_BEARER")),
};
