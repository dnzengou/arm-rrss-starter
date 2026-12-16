import { createHmac, timingSafeEqual } from "node:crypto";
import { canonicalJson } from "./gates/index.ts";
import type { ToolCall } from "./types.ts";

/**
 * HMAC-signed human-approval flag (per the starter README "Next Steps":
 * "sign the Approved flag on mutating tool requests with cryptographic
 * HMAC/JWT verification").
 *
 * The control-plane approval queue computes:
 *   signature = HMAC-SHA256(secret,
 *                           tenantId | agentSessionId | toolName | canonicalJson(arguments))
 *
 * The gateway accepts `approved: true` only when `approvalSignature` is
 * attached and verifies against the same secret in constant time. Any
 * reused signature for a different payload is rejected automatically
 * because the payload is part of the input.
 */

export function signApproval(secret: string, call: Pick<ToolCall, "tenantId" | "agentSessionId" | "toolName" | "arguments">): string {
  const hmac = createHmac("sha256", secret);
  hmac.update(`${call.tenantId}|${call.agentSessionId}|${call.toolName}|${canonicalJson(call.arguments)}`);
  return hmac.digest("hex");
}

export function verifyApproval(
  secret: string,
  call: Pick<ToolCall, "tenantId" | "agentSessionId" | "toolName" | "arguments">,
  signature: string | undefined,
): boolean {
  if (!signature || signature.length !== 64) return false;
  const expected = signApproval(secret, call);
  // timingSafeEqual needs equal-length Buffers; above length check guarantees it.
  return timingSafeEqual(Buffer.from(expected, "hex"), Buffer.from(signature, "hex"));
}
