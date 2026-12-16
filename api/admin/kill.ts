import { z } from "zod";
import { adminAuthorized, stores } from "../_control-plane.ts";

/**
 * POST /api/admin/kill — operate the 4-tier kill switch (blueprint §M1).
 *
 * Body: { "level": "global"|"tenant"|"tool"|"session", "target": string, "active": boolean }
 *   - level "global" ignores target.
 *   - level "tenant" / "tool" / "session" takes the tenant_id, tool name, or session id.
 *
 * Requires an admin bearer (env ADMIN_BEARER). This endpoint is the Zone 0
 * control-plane counterpart to the gateway's data-plane POST /api/invoke.
 */

const body = z.object({
  level: z.enum(["global", "tenant", "tool", "session"]),
  target: z.string().optional(),
  active: z.boolean(),
});

export default async function handler(req: Request): Promise<Response> {
  if (req.method !== "POST") return text("method_not_allowed", 405);
  if (!adminAuthorized(req)) return text("admin_bearer_required", 401);

  const parsed = body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return new Response(JSON.stringify({ error: "bad_request", issues: parsed.error.issues }), {
      status: 400,
      headers: { "content-type": "application/json" },
    });
  }
  const { level, target, active } = parsed.data;
  if (active) await stores.activate(level, target);
  else await stores.deactivate(level, target);
  return new Response(null, { status: 204 });
}

function text(msg: string, status: number): Response {
  return new Response(msg, { status, headers: { "content-type": "text/plain" } });
}

export const config = { runtime: "nodejs" };
