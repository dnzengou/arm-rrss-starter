import type { IncomingMessage, ServerResponse } from "node:http";
import { audit } from "../_control-plane.js";

export default async function handler(req: IncomingMessage, res: ServerResponse) {
  if (req.method !== "GET") {
    return sendJson(res, 405, { error: "method_not_allowed" });
  }
  try {
    const result = await audit.verifyChain();
    sendJson(res, 200, result);
  } catch (err) {
    sendJson(res, 409, {
      valid: false,
      error: err instanceof Error ? err.message : String(err),
    });
  }
}

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  res.statusCode = status;
  res.setHeader("content-type", "application/json");
  res.end(JSON.stringify(payload));
}
