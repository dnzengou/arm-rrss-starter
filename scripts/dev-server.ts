import { createServer, IncomingMessage, ServerResponse } from "node:http";
import invoke from "../api/invoke.ts";
import kill from "../api/admin/kill.ts";
import deny from "../api/admin/deny.ts";
import verify from "../api/audit/verify.ts";
import { effectiveEnv } from "../api/_control-plane.ts";

type Handler = (req: Request) => Promise<Response>;

const routes: Array<[string, string, Handler]> = [
  ["POST", "/api/invoke", invoke],
  ["POST", "/api/admin/kill", kill],
  ["POST", "/api/admin/deny", deny],
  ["GET", "/api/audit/verify", verify],
];

async function toWebRequest(req: IncomingMessage, host: string): Promise<Request> {
  const url = new URL(req.url ?? "/", `http://${host}`);
  const method = req.method ?? "GET";
  const headers = new Headers();
  for (const [k, v] of Object.entries(req.headers)) {
    if (Array.isArray(v)) headers.set(k, v.join(", "));
    else if (typeof v === "string") headers.set(k, v);
  }
  const body: Buffer[] = [];
  for await (const chunk of req) body.push(chunk as Buffer);
  const init: RequestInit = { method, headers };
  if (method !== "GET" && method !== "HEAD" && body.length > 0) {
    init.body = Buffer.concat(body);
  }
  return new Request(url.toString(), init);
}

async function sendWebResponse(res: ServerResponse, webRes: Response): Promise<void> {
  res.statusCode = webRes.status;
  webRes.headers.forEach((v, k) => res.setHeader(k, v));
  const buf = Buffer.from(await webRes.arrayBuffer());
  res.end(buf);
}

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
    const webReq = await toWebRequest(req, req.headers.host ?? "localhost");
    const webRes = await route[2](webReq);
    await sendWebResponse(res, webRes);
  } catch (err) {
    res.statusCode = 500;
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ error: err instanceof Error ? err.message : String(err) }));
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
