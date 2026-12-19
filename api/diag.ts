import type { IncomingMessage, ServerResponse } from "node:http";

// Diagnostic endpoint: lazily imports _control-plane and reports what fails.
export default async function handler(_req: IncomingMessage, res: ServerResponse) {
  const results: Record<string, unknown> = {};
  try {
    results.zod = typeof (await import("zod")).z === "object" ? "ok" : "unexpected";
  } catch (err) {
    results.zod = errOf(err);
  }
  try {
    const mod = await import("../src/gateway.js");
    results.gateway = typeof mod.Gateway === "function" ? "ok" : "unexpected";
  } catch (err) {
    results.gateway = errOf(err);
  }
  try {
    const mod = await import("../src/audit.js");
    results.audit = typeof mod.HashChainedAuditLogger === "function" ? "ok" : "unexpected";
  } catch (err) {
    results.audit = errOf(err);
  }
  try {
    const mod = await import("../src/stores/memory.js");
    results.stores = typeof mod.InMemoryStores === "function" ? "ok" : "unexpected";
  } catch (err) {
    results.stores = errOf(err);
  }
  try {
    const mod = await import("../src/egress.js");
    results.egress = typeof mod.pinEgress === "function" ? "ok" : "unexpected";
  } catch (err) {
    results.egress = errOf(err);
  }
  try {
    const mod = await import("./_control-plane.js");
    results.controlPlane = mod.gateway ? "ok" : "unexpected";
  } catch (err) {
    results.controlPlane = errOf(err);
  }
  res.statusCode = 200;
  res.setHeader("content-type", "application/json");
  res.end(JSON.stringify({ node: process.version, results }, null, 2));
}

function errOf(err: unknown): object {
  if (err instanceof Error) {
    return { message: err.message, name: err.name, stack: err.stack?.split("\n").slice(0, 6) };
  }
  return { message: String(err) };
}
