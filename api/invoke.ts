import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import { gateway } from "./_control-plane.js";
import type { AuthToken } from "../src/types.js";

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

export default async function handler(req: IncomingMessage, res: ServerResponse) {
  try {
    if (req.method !== "POST") return send(res, 405, { error: "method_not_allowed" });
    const body = await readJson(req);
    const parsed = requestSchema.safeParse(body);
    if (!parsed.success) return send(res, 400, { error: "bad_request", issues: parsed.error.issues });
    const { call, token } = parsed.data;
    const result = await gateway.invoke(call, token as AuthToken);
    const httpStatus =
      result.status === "EXECUTED" || result.status === "CACHED_REPLAY"
        ? 200
        : result.status === "STAGED_DRAFT_ONLY"
        ? 202
        : httpForGatewayCode(result.gatewayCode);
    return send(res, httpStatus, result);
  } catch (err) {
    return send(res, 500, {
      error: "handler_exception",
      message: err instanceof Error ? err.message : String(err),
      stack: err instanceof Error ? err.stack?.split("\n").slice(0, 8) : undefined,
    });
  }
}

function httpForGatewayCode(code: number): number {
  switch (code) {
    case 4010: return 401;
    case 4030: return 403;
    case 4220: return 422;
    case 4290: return 429;
    case 5020: return 502;
    case 5030: return 503;
    default: return 500;
  }
}

function send(res: ServerResponse, status: number, payload: unknown): void {
  res.statusCode = status;
  res.setHeader("content-type", "application/json");
  res.end(JSON.stringify(payload));
}

async function readJson(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  const raw = Buffer.concat(chunks).toString("utf8");
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}
