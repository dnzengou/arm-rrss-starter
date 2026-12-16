import { z } from "zod";
import { gateway } from "./_control-plane.ts";
import type { AuthToken } from "../src/types.ts";

/**
 * POST /api/invoke — the main gateway entry point.
 * Mirrors `POST /v1/tools/execute` from the Go starter's README.
 */

const requestSchema = z.object({
  call: z.object({
    tenantId: z.string().min(1),
    agentSessionId: z.string().min(1),
    toolName: z.string().min(1),
    arguments: z.record(z.unknown()),
    callIssuedAt: z.string().datetime(),
    approved: z.boolean().optional(),
    approvalSignature: z.string().optional(),
  }),
  token: z.object({
    bearer: z.string().min(1),
    scope: z.string().min(1),
    exp: z.number().int(),
    tenantId: z.string().min(1),
    agentSessionId: z.string().min(1),
  }),
});

export default async function handler(req: Request): Promise<Response> {
  if (req.method !== "POST") {
    return json({ error: "method_not_allowed" }, 405);
  }
  const body = await req.json().catch(() => null);
  const parsed = requestSchema.safeParse(body);
  if (!parsed.success) {
    return json({ error: "bad_request", issues: parsed.error.issues }, 400);
  }
  const { call, token } = parsed.data;
  const result = await gateway.invoke(call, token as AuthToken);
  const httpStatus =
    result.status === "EXECUTED" || result.status === "CACHED_REPLAY"
      ? 200
      : result.status === "STAGED_DRAFT_ONLY"
      ? 202
      : httpForGatewayCode(result.gatewayCode);
  return json(result, httpStatus);
}

function httpForGatewayCode(code: number): number {
  switch (code) {
    case 4010:
      return 401;
    case 4030:
      return 403;
    case 4220:
      return 422;
    case 4290:
      return 429;
    case 5020:
      return 502;
    case 5030:
      return 503;
    default:
      return 500;
  }
}

function json(payload: unknown, status: number): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "content-type": "application/json" },
  });
}

export const config = { runtime: "nodejs" };
