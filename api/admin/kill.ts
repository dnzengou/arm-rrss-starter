import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import { adminAuthorized, stores } from "../_control-plane.js";

const body = z.object({
  level: z.enum(["global", "tenant", "tool", "session"]),
  target: z.string().optional(),
  active: z.boolean(),
});

export default async function handler(req: IncomingMessage, res: ServerResponse) {
  try {
    if (req.method !== "POST") return send(res, 405, "method_not_allowed");
    if (!adminAuthorized(req)) return send(res, 401, "admin_bearer_required");
    const raw = await readJson(req);
    const parsed = body.safeParse(raw);
    if (!parsed.success) return sendJson(res, 400, { error: "bad_request", issues: parsed.error.issues });
    const { level, target, active } = parsed.data;
    if (active) await stores.activate(level, target);
    else await stores.deactivate(level, target);
    res.statusCode = 204;
    res.end();
  } catch (err) {
    sendJson(res, 500, {
      error: "handler_exception",
      message: err instanceof Error ? err.message : String(err),
    });
  }
}

function send(res: ServerResponse, status: number, msg: string): void {
  res.statusCode = status;
  res.setHeader("content-type", "text/plain");
  res.end(msg);
}
function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  res.statusCode = status;
  res.setHeader("content-type", "application/json");
  res.end(JSON.stringify(payload));
}
async function readJson(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  const raw = Buffer.concat(chunks).toString("utf8");
  if (!raw) return null;
  try { return JSON.parse(raw); } catch { return null; }
}
