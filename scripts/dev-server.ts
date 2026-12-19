import { createServer, IncomingMessage, ServerResponse } from "node:http";
import invoke from "../api/invoke.js";
import kill from "../api/admin/kill.js";
import deny from "../api/admin/deny.js";
import verify from "../api/audit/verify.js";
import { effectiveEnv } from "../api/_control-plane.js";

type Handler = (req: IncomingMessage, res: ServerResponse) => unknown;

const routes: Array<[string, string, Handler]> = [
  ["POST", "/api/invoke", invoke],
  ["POST", "/api/admin/kill", kill],
  ["POST", "/api/admin/deny", deny],
  ["GET", "/api/audit/verify", verify],
];

const server = createServer(async (req, res) => {
  const method = req.method ?? "GET";
  const path = (req.url ?? "/").split("?")[0];
  const route = routes.find(([m, p]) => m === method && p === path);
  if (!route) {
    res.statusCode = 404;
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ error: "not_found", method, path }));
    return;
  }
  try {
    await route[2](req, res);
  } catch (err) {
    if (!res.headersSent) {
      res.statusCode = 500;
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ error: err instanceof Error ? err.message : String(err) }));
    }
  }
});

const port = Number(process.env.PORT ?? 3000);
server.listen(port, () => {
  console.log(`[dev-server] listening on http://localhost:${port}`);
  console.log(`[dev-server] routes:`);
  for (const [m, p] of routes) console.log(`  ${m.padEnd(4)} ${p}`);
  console.log(`[dev-server] effective ARM_* config:`, {
    ARM_TENANT_RPM: effectiveEnv.ARM_TENANT_RPM,
    ARM_AUDIT_LOG_PATH: effectiveEnv.ARM_AUDIT_LOG_PATH ?? "(in-memory)",
    ARM_ADMIN_TOKEN_SET: effectiveEnv.ARM_ADMIN_TOKEN_SET,
    secrets: "redacted (ARM_APPROVAL_SECRET, ARM_IDEMPOTENCY_SECRET)",
  });
});
