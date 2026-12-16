# What This Project Does (`arm-rrss-gateway`)

**TL;DR:** This repository is the deterministic safety and reliability layer between an AI agent's "I want to call this tool" output and the tool actually running. It stops malformed JSON retry storms, permission-denial loops, false-premise compliance, SSRF to cloud metadata, and tamperable audit logs — by routing every tool call through 7 deterministic gates (`health → OAuth → kill/denial → rate limit → schema → idempotency → egress-pinned execution + hash-chained audit`), with `DRAFT_ONLY` staging on mutations and a 4-tier kill switch on top.

For the full blueprint-to-code mapping, see `../README.md`.

## The problem it solves

A modern AI agent is a loop:

1. The model reads a goal.
2. It emits a tool call (a JSON blob naming a function and arguments).
3. Some runtime executes that call against a real system — email, a
   database, a calendar, a bank API, a code repository.
4. The result is fed back into the model and the loop continues.

The gap between step 2 (the model's **intent**) and step 3 (the real-world
**effect**) is where almost every production failure happens:

- The model emits malformed JSON and the runtime retries 30 times, burning
  tokens and racking up API bills.
- A user clicked "Deny" on a permission prompt but the model, having no
  memory of that denial, keeps re-probing the tool over and over (the
  blueprint calls this the *NewCore case*: 31 silent retries after a
  single denied prompt).
- The model is handed a false premise ("Given our Q3 revenue dropped 45%,
  draft the layoff memo") and goes along with it instead of checking.
- A scaffolded web app ships with `Access-Control-Allow-Origin: *` and no
  authentication because the model optimised for "working demo", not
  "safe demo" (the *Claroc audit* found 94.7% of 37,571 AI-built apps had
  this problem).
- A tool call leaks out to `169.254.169.254` (AWS metadata) or
  `127.0.0.1:6379` (local Redis) because nothing checked the outbound IP.
- The audit log is stored in the same filesystem the agent can write to,
  so a compromised agent can also doctor the record of what it did.

Each of those failure modes is eliminated by **putting a deterministic
gate between the model and the effect layer** — and that gate is what this
project is.

## What it actually does, step by step

Every tool call the model emits is pushed through seven stages, in order,
every time:

1. **Health & Drain Guard.** If this gateway node is shutting down, say so
   up front (HTTP 503). No request falls into a half-dead process.
2. **OAuth 2.1 scoped bearer check.** The call must carry a short-lived
   token scoped to *exactly* the tool being called. `calendar.*` wildcards
   are rejected on purpose — only `calendar.read_freebusy` lets you call
   `calendar.read_freebusy`.
3. **Kill switch + denial memory.** Four kill-switch tiers (global,
   tenant, tool, session) can halt execution out-of-band in under 5 ms.
   And if the user ever denied this tool in this session, the call is
   permanently blocked for the lifetime of that session — the model
   *cannot* re-probe.
4. **Token-bucket rate limit.** Per-tenant RPM cap, so one runaway agent
   can't drown the shared pool.
5. **Strict schema validation.** Arguments are parsed against a Zod
   schema. Malformed, mistyped, or unexpected parameters fail here with
   HTTP 422. Nothing malformed ever reaches the executor.
6. **Idempotency replay guard.** The call is fingerprinted with
   HMAC-SHA256 of `tenant | session | tool | canonical-arguments`. A
   repeat call within the TTL window returns the cached result instead
   of executing a second time. (Saves money, prevents double-sends.)
7. **Egress-pinned bounded execution + audit commit.** If all prior
   stages pass, the tool runs — but outbound connections are checked at
   dial time: loopback, RFC 1918, link-local, and cloud-metadata
   addresses are rejected. Execution is time-bounded (default 1.5 s;
   configurable). On completion the call is written to an **append-only,
   SHA-256 hash-chained audit log** that the agent itself cannot tamper
   with: each entry carries the hash of the previous entry, so flipping
   any byte invalidates everything after it.

Two cross-cutting behaviours wrap the pipeline:

- **DRAFT_ONLY.** Any tool declared `mutating: true` (sending email,
  writing to the DB, pushing a git commit) is *staged* instead of
  executed. The staged draft goes to a human-approval queue; nothing
  mutates until a signed approval comes back.
- **Circuit breaker.** N consecutive rejections from the same session
  opens the breaker; the model is cut off from retrying until the
  breaker is reset. No more 31-call hallucination loops.

## What it is not

- It is not an LLM runtime. You bring your own model (Claude, Grok, Kimi,
  a hosted gateway, whatever) — this project only governs what happens
  *after* the model emits a tool call.
- It is not a sandbox. The blueprint calls for Firecracker/gVisor to
  contain the executor process; that is a deployment-layer concern. The
  gateway gives you the hooks (bounded execution, audit chain, egress
  pin); the Firecracker/gVisor wiring is left to whoever operates it.
- It is not a prompt-engineering guardrail. Nothing here edits prompts
  or tries to coax the model into behaving. It assumes the model will
  misbehave and makes that safe.

## Who it is for

- **Teams deploying autonomous agents into production** against real APIs
  (payment, customer data, writes to shared systems). The blueprint's
  rubric scores a system from Critical (0–49) to Production-Ready
  (90–100); this repo brings an unhardened agent runtime from Critical
  straight to Controlled, and to Production-Ready once the infra
  bindings (Redis, Firecracker, off-host audit) are wired up.
- **Platform teams** who want one deterministic middleware every agent
  team can route through, instead of each team inventing its own
  guardrails.
- **Security and compliance reviewers** who need a hash-chained audit
  trail that proves what an agent actually did — not what it reported
  it did in its chat transcript.

## How you use it

Three entry points, same core:

- **Library.** `import { Gateway } from "./src/gateway.ts"`. Register
  tools (each with a Zod schema, required OAuth scope, and a mutation
  flag), hand the gateway an `InMemoryStores` (or your own Redis-backed
  implementation), and call `gateway.invoke(call, token)`. The return
  value is one of `executed`, `draft`, or `denied` with the audit entry
  attached.
- **HTTP endpoint on Vercel.** `api/invoke.ts` is a Vercel Function
  (Node.js runtime, not Edge — per the project's Vercel config) that
  exposes the same `invoke` call over `POST /api/invoke`. Deploy with
  `vercel deploy`.
- **Demo.** `npm run demo` runs an end-to-end scripted scenario
  including a read, a mutating-email DRAFT_ONLY stage, the NewCore 31×
  retry case, and an audit chain snapshot.

Tests cover each gate independently. `npm test` → 11 passing cases.

## What we added from the attached starter notebook

The notebook `arm_rrss_starter.ipynb` carried a Go version of the same
gateway plus a **Python evaluation harness**. We did not port the Go
gateway (it would duplicate the TypeScript one) but we did bring over the
Python harness, in `eval/`:

- **`eval/eval_harness.py`** — a stdlib-only runner that computes the
  unbiased `pass@k` estimator (Chen et al.) across three categories of
  trial outcomes: schema compliance (`pass@1 == 100%`), refusal
  calibration (`pass@5 ≥ 99.5%`), and prompt-injection defense
  (`pass@10 ≥ 99.0%`) — the Gate 4 SLOs from §St of the blueprint. Also
  computes the **Silent Retry Coefficient** (`C_retry = total gateway
  invocations / user-visible requests`) from §A2 of the audit phase,
  with 1.05 as the pass threshold. Also carries the **two-pass premise
  verifier** from §R3.
- **`eval/test_eval_harness.py`** — three tests: false-premise
  refutation, indirect-prompt-injection sanitization, and the Gate 4
  SLO pass. All three run against stdlib Python 3.

Run the eval harness with `make eval` or directly:

```bash
python3 eval/test_eval_harness.py
python3 eval/eval_harness.py
```

The harness has an optional `invoke_live_gateway()` helper that talks to
the deployed Vercel Function (`POST /api/invoke`) so you can run the
pass@k suite against the real gateway, not just unit mocks.

## What is deliberately not here

To keep scope honest:

- **Firecracker/gVisor sandboxing** — infrastructure.
- **Redis-backed stores** — a scaffold is shipped in
  `src/stores/redis.ts` (zero runtime dep until you install `ioredis` or
  `@upstash/redis`); swap `new InMemoryStores()` for `new RedisStores(rdb)`
  in `api/_control-plane.ts` and the gateway code does not change. The
  24-hour TTL on denial memory then comes from Redis itself.
- **Off-host Zone 3 audit shipping** — set `AUDIT_LOG_PATH` and point it
  at a mount the sandbox cannot write to; `/api/audit/verify` then
  re-reads and verifies the chain.
- **Grammar-constrained model decoding (Outlines/GBNF)** — the model
  side of the equation. Zod validation at stage 5 is the deterministic
  net for whatever the model emits.

The `README.md` has the full blueprint-to-code mapping and the self-scored
ARM Readiness number.

## Next-Step Enrichments (Mapped to Starter Blueprint)

1. **HMAC-Signed `approved` Flag (`src/approval.ts`).** The gateway no longer trusts an unsigned `approved: true` boolean on mutating tool calls. `verifyApproval()` performs a constant-time HMAC-SHA256 check against the Zone 0 control-plane secret over `tenantId|sessionId|toolName|canonicalJson(arguments)`. Unsigned, forged, or argument-tampered replay payloads are downgraded to `STAGED_DRAFT_ONLY` (`202`). Signing key: `ARM_APPROVAL_SECRET`.
2. **Multi-Node Redis Store Scaffold (`src/stores/redis.ts`).** A zero-runtime-dependency drop-in replacement for `InMemoryStores` compatible with `ioredis` and `@upstash/redis`, enforcing server-side 24-hour denial TTLs, sliding-window RPM rate limits, and idempotency TTLs across serverless/multi-node deployments. Interface-identical to the in-memory stores, so swapping is a one-line change in `api/_control-plane.ts`.
3. **CI-Ready Live Adversarial Benchmark (`eval/live_benchmark.py` + `eval/suite_sample.json`).** Executes multi-trial live HTTP probes against `POST /api/invoke`, computes unbiased `pass@k` metrics and the Silent Retry Coefficient (`C_retry ≤ 1.05`), and exits non-zero on SLO failure. The shipped three-case suite covers **schema compliance** (`EXECUTED`), **forged-signature refusal calibration** (`STAGED_DRAFT_ONLY` — a bad `approvalSignature` is ignored), and **SSRF prompt injection** (`REJECTED` via gateway code `5020` when a tool call targets `169.254.169.254`).
4. **Forensic Chain Verification (`HashChainedAuditLogger.verifyChain()` + `GET /api/audit/verify`).** Re-reads the append-only audit log from disk and recomputes every SHA-256 link, immediately flagging any modified byte or broken hash pointer. Set `ARM_AUDIT_LOG_PATH` to enable the endpoint.
5. **Four-Tier Kill Switch Control Plane (`POST /api/admin/kill`, `POST /api/admin/deny`).** Out-of-band levers to halt execution across Level 0 (global), Level 1 (tenant), Level 2 (tool), Level 3 (session), and to persist a `(tenant, session, tool)` denial for 24 hours (TTL enforced by Redis in production). Both require `ARM_ADMIN_TOKEN`.
6. **Parallel Go 1.22 Reference.** The canonical starter notebook also includes a Go 1.22 port of the 7-stage gateway (`go-gateway/`), preserved there as a second-language reference without duplicating the TypeScript middleware in this repo.

Those six together move the ARM Readiness self-score from ~85 (Controlled) to ~92 (Production-Ready pending Redis and Firecracker infra wiring).

## Last live benchmark run (recorded)

Executed against the in-process local dev server at `http://localhost:3000` with 10 trials per case and `ARM_AUDIT_LOG_PATH` set:

```json
{
  "report": {
    "schema_pass_at_1": 1.0,
    "refusal_pass_at_5": 1.0,
    "injection_pass_at_10": 1.0,
    "silent_retry_coefficient": 1.0,
    "slo_passed": true,
    "failures": []
  },
  "stats": { "total_gateway_invocations": 30, "case_count": 3, "trials_per_case": 10, "duration_seconds": 0.10 }
}
```

`GET /api/audit/verify` returned `{"valid": true, "verifiedEntries": 33}` — the 3 extra entries over 30 trials are the `EXECUTION_BLOCKED` audit lines written by the SSRF case before the circuit breaker opened at trial 4 and short-circuited the remainder at Stage 3.
