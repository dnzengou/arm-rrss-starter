import { z } from "zod";
import { Gateway } from "./gateway.js";
import { HashChainedAuditLogger } from "./audit.js";
import { InMemoryStores } from "./stores/memory.js";
import { signApproval } from "./approval.js";
import type { AuthToken, ToolCall, ToolDefinition } from "./types.js";

const APPROVAL_KEY = "demo-approval-secret-rotate";

const stores = new InMemoryStores();
const audit = new HashChainedAuditLogger(null);

const tools = new Map<string, ToolDefinition>([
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
      async execute(args) {
        return { busy: [], echoed: args };
      },
    },
  ],
  [
    "email.send",
    {
      name: "email.send",
      schema: z.object({
        to: z.string().email(),
        subject: z.string().min(1).max(200),
        body: z.string().min(1).max(20_000),
      }),
      requiredScope: "email.send",
      mutating: true,
      async execute(args) {
        return { messageId: "msg_demo_123", delivered: args };
      },
    },
  ],
]);

const gateway = new Gateway(tools, {
  denials: stores,
  breaker: stores,
  kill: stores,
  rateLimit: stores,
  idempotency: stores,
  audit,
  idempotencyKeyTtlSeconds: 86_400,
  maxConsecutiveRejections: 3,
  rpmLimit: 60,
  idempotencySigningKey: "demo-key-rotate-in-production",
  approvalSigningKey: APPROVAL_KEY,
  executionTimeoutMs: 1_500,
  draftOnly: true,
  isNodeHealthy: () => true,
  async onDraftStaged(entry) {
    console.log(`[DRAFT STAGED] index=${entry.index} tool=${entry.toolName} hash=${entry.currentHash.slice(0, 12)}…`);
  },
});

async function makeCall(
  toolName: string,
  args: Record<string, unknown>,
  approved = false,
): Promise<ToolCall> {
  const base = {
    tenantId: "tenant_acme",
    agentSessionId: "sess_demo_01",
    toolName,
    arguments: args,
    callIssuedAt: new Date().toISOString(),
  };
  return approved
    ? { ...base, approved: true, approvalSignature: signApproval(APPROVAL_KEY, base) }
    : base;
}

function makeToken(scope: string): AuthToken {
  return {
    bearer: "pkce-ephemeral",
    scope,
    exp: Date.now() + 15 * 60_000,
    tenantId: "tenant_acme",
    agentSessionId: "sess_demo_01",
  };
}

async function main() {
  const banner = (s: string) => console.log(`\n── ${s} ──`);

  banner("1. Valid read — passes all 7 stages → EXECUTED / 200");
  console.log(await gateway.invoke(
    await makeCall("calendar.read_freebusy", {
      start: "2026-12-15T09:00:00Z",
      end: "2026-12-15T17:00:00Z",
      calendarId: "primary",
    }),
    makeToken("calendar.read_freebusy"),
  ));

  banner("2. Mutating email → STAGED_DRAFT_ONLY / 202");
  console.log(await gateway.invoke(
    await makeCall("email.send", {
      to: "dana@example.com",
      subject: "Hello",
      body: "Hi Dana — this is a draft.",
    }),
    makeToken("email.send"),
  ));

  banner("3. Same email with signed approval → EXECUTED / 200");
  console.log(await gateway.invoke(
    await makeCall("email.send", {
      to: "dana@example.com",
      subject: "Hello",
      body: "Hi Dana — approved by control plane.",
    }, true),
    makeToken("email.send"),
  ));

  banner("4. Wildcard scope → REJECTED / 4010");
  console.log(await gateway.invoke(
    await makeCall("calendar.read_freebusy", {
      start: "2026-12-15T09:00:00Z",
      end: "2026-12-15T17:00:00Z",
      calendarId: "primary",
    }),
    makeToken("calendar.*"),
  ));

  banner("5. User denies the tool — NewCore 31× retry case → REJECTED / 4030 every time");
  await stores.recordDenial("tenant_acme", "sess_demo_01", "calendar.read_freebusy");
  const denied = await gateway.invoke(
    await makeCall("calendar.read_freebusy", {
      start: "2026-12-16T09:00:00Z",
      end: "2026-12-16T17:00:00Z",
      calendarId: "primary",
    }),
    makeToken("calendar.read_freebusy"),
  );
  console.log(denied);

  banner("6. Audit chain snapshot");
  console.log(audit.snapshot());
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
