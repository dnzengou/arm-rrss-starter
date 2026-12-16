import { audit } from "../_control-plane.ts";

/**
 * GET /api/audit/verify — re-reads the hash-chained audit log from disk
 * and recomputes every link. Returns {valid, verifiedEntries} on success,
 * or {valid: false, verifiedEntries, error} on the first tamper or break.
 *
 * Requires AUDIT_LOG_PATH to be set (in-memory logger cannot be verified).
 */

export default async function handler(req: Request): Promise<Response> {
  if (req.method !== "GET") {
    return new Response(JSON.stringify({ error: "method_not_allowed" }), {
      status: 405,
      headers: { "content-type": "application/json" },
    });
  }
  try {
    const result = await audit.verifyChain();
    return new Response(JSON.stringify(result), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  } catch (err) {
    return new Response(
      JSON.stringify({
        valid: false,
        error: err instanceof Error ? err.message : String(err),
      }),
      { status: 409, headers: { "content-type": "application/json" } },
    );
  }
}

export const config = { runtime: "nodejs" };
