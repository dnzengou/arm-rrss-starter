import { z } from "zod";
import { adminAuthorized, stores } from "../_control-plane.ts";

/**
 * POST /api/admin/deny — persist a user denial for a (tenant, session, tool)
 * tuple (blueprint §R2). The gateway rejects every subsequent call for that
 * tuple with code 4030 PERMISSION_PERMANENTLY_DENIED until the entry
 * expires (24h by default; this in-memory implementation currently keeps it
 * for the lifetime of the process — swap for the Redis store to get the
 * 24h TTL from the blueprint).
 */

const body = z.object({
  tenant_id: z.string().min(1),
  session_id: z.string().min(1),
  tool_name: z.string().min(1),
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
  await stores.recordDenial(parsed.data.tenant_id, parsed.data.session_id, parsed.data.tool_name);
  return new Response(null, { status: 204 });
}

function text(msg: string, status: number): Response {
  return new Response(msg, { status, headers: { "content-type": "text/plain" } });
}

export const config = { runtime: "nodejs" };
