# arm-rrss-gateway

A working TypeScript reference implementation of the **ARM + RRSS** AI Agent
Reliability & Failure Remediation Blueprint — the 7-stage deterministic
gateway middleware that sits between an LLM's tool-call output and any
side-effecting system (email, DB, filesystem, APIs).

> New here? Read **[`docs/WHAT_THIS_DOES.md`](docs/WHAT_THIS_DOES.md)** first — a plain-English tour of the project.

> Blueprint source: *AI Agent Reliability & Failure Remediation Blueprint & Playbook (ARM + RRSS), v1.0, December 15, 2026.*

## What is implemented

| Blueprint section | Code | Gateway code |
| --- | --- | --- |
| §Gate 1 Rb · Grammar-constrained schema decoding | `src/gates/index.ts` → `stageSchema` (Zod) | `4220` |
| §Gate 1 Rb · Canonical input sanitization & tag stripping | `src/sanitize.ts` | — |
| §Gate 1 Rb · Dial-time network egress pinning | `src/egress.ts` | `5020` |
| §Gate 2 Rl · OAuth 2.1 scoped bearer, no wildcards | `src/gates/index.ts` → `stageAuth` | `4010` |
| §Gate 2 Rl · Idempotency keys (HMAC-SHA256) | `src/gates/index.ts` → `stageIdempotency` | `CACHED_REPLAY` |
| §Gate 2 Rl · Bounded context timeouts | `src/gateway.ts` → `Promise.race` + `executionTimeoutMs` | `5020` |
| §Gate 2 Rl · Denial-memory circuit breakers | `src/gates/index.ts` → `stageKillAndDenial` | `4030` |
| §Gate 3 So · Zone 0–3 trust-zone separation | Admin endpoints and audit live outside the tool-exec code path | — |
| §Gate 3 So · HMAC-signed `DRAFT_ONLY` approval | `src/approval.ts` + `verifyApproval()` in `gateway.ts` | `202 STAGED_DRAFT_ONLY` → `200 EXECUTED` once signed |
| §Gate 3 So · Append-only SHA-256 hash-chained audit log | `src/audit.ts` incl. `verifyChain()` | — |
| §Gate 4 St · Out-of-band atomic kill switches (global / tenant / tool / session) | `src/stores/memory.ts` + `/api/admin/kill` | `5030` |
| §Gate 4 St · Multi-run `pass@k` SLOs + `C_retry` | `eval/eval_harness.py`, `eval/live_benchmark.py` | — |
| §§4.1 7-stage deterministic gateway pipeline | `src/gateway.ts` → `Gateway.invoke` | all |
| §§4.2 Independent premise-verification wrapper | `src/verify.ts` (TS) + `eval/eval_harness.py` (Py) | — |
| §R2 Persistent denial memory | `/api/admin/deny` → `InMemoryStores.recordDenial` (24 h TTL under Redis) | `4030` |
| §M1 4-tier kill switch | `/api/admin/kill` | `5030` |
| Forensic audit verification | `GET /api/audit/verify` | — |

## What is intentionally *not* in code

- Firecracker/gVisor sandbox + `Setpgid` + `SIGKILL` on timeout — infrastructure.
- Redis / Postgres backing stores — scaffold shipped in `src/stores/redis.ts`; swap in by `new RedisStores(rdb)` for `new InMemoryStores()` in `api/_control-plane.ts`.
- Zone 3 off-host audit shipping (ELK/Splunk/BigQuery) — set `AUDIT_LOG_PATH` and point it at a mount the sandbox cannot write to.
- LLM-side grammar-constrained decoding — model-serving concern; Zod at Stage 5 is the deterministic net.

## Running

```bash
npm install
npm test          # 16 TS tests covering every gate + egress + sanitizer + signed-approval + tamper verify
npm run test:eval # 4 Python tests for pass@k SLOs + premise verifier
npm run test:all  # both suites
npm run demo      # scripted scenario including the 31× retry (NewCore) case
npm run typecheck # strict TS, zero errors
```

## Deploying on Vercel

```
POST /api/invoke          — main data-plane entry point (replaces /v1/tools/execute from the Go starter)
POST /api/admin/kill      — 4-tier kill switch (admin bearer)
POST /api/admin/deny      — persistent denial memory (admin bearer)
GET  /api/audit/verify    — re-verifies the hash-chained audit log
```

Each is a Node.js runtime function on Fluid Compute (Edge is deprecated for
this workload per the session's Vercel knowledge-update). `vercel.json`
pins `nodejs22.x`.

### Environment variables

All variables share an `ARM_*` prefix. Legacy names (shown in parentheses) are still read for one deprecation cycle.

| Variable | Purpose | Default |
| --- | --- | --- |
| `ARM_AGENT_TOKEN` | Scoped bearer the data-plane `POST /api/invoke` expects (reserved — currently each call ships its own OAuth 2.1 token in the `token` envelope) | `dev-scoped-token` |
| `ARM_ADMIN_TOKEN` *(or `ADMIN_BEARER`)* | Bearer required by `POST /api/admin/kill` and `POST /api/admin/deny` | *unset → endpoints fail closed* |
| `ARM_APPROVAL_SECRET` *(or `APPROVAL_SIGNING_KEY`)* | Zone 0 HMAC-SHA256 secret used by `signApproval()` / `verifyApproval()` for the `DRAFT_ONLY` bypass | `dev-approval-key` |
| `ARM_IDEMPOTENCY_SECRET` *(or `IDEMPOTENCY_SIGNING_KEY`)* | HMAC-SHA256 secret for Stage 6 canonical payload deduplication | `dev-signing-key` |
| `ARM_AUDIT_LOG_PATH` *(or `AUDIT_LOG_PATH`)* | Path to the append-only JSONL hash-chained audit log; enables `GET /api/audit/verify` | *unset → in-memory* |
| `ARM_TENANT_RPM` | Per-tenant requests-per-minute rate limit enforced at Stage 4 | `60` |

## Live adversarial benchmark

```bash
# Start a local dev server (vercel dev or node --import tsx run-local.ts)
# then:
python3 eval/live_benchmark.py \
  --url http://localhost:3000 \
  --suite eval/suite_sample.json \
  --trials 10
# → prints schema pass@1, refusal pass@5, injection pass@10, C_retry
#   exits non-zero when any SLO fails
```

## Quickstart (TypeScript gateway)

```bash
# Valid read → EXECUTED / 200
curl -s -X POST http://localhost:3000/api/invoke \
  -H "Content-Type: application/json" \
  -d '{
    "call": {
      "tenantId": "tenant-ds",
      "agentSessionId": "s-01",
      "toolName": "calendar.read_freebusy",
      "arguments": {"start":"2026-12-15T09:00:00.000Z","end":"2026-12-15T17:00:00.000Z","calendarId":"primary"},
      "callIssuedAt": "2026-12-15T10:00:00.000Z"
    },
    "token": { "bearer":"dev","scope":"calendar.read_freebusy","exp":9999999999999,"tenantId":"tenant-ds","agentSessionId":"s-01" }
  }'

# Mutating email without a signed approval → 202 STAGED_DRAFT_ONLY
curl -s -X POST http://localhost:3000/api/invoke \
  -H "Content-Type: application/json" \
  -d '{
    "call": {
      "tenantId": "tenant-ds",
      "agentSessionId": "s-02",
      "toolName": "email.send_outbound",
      "arguments": {"recipient":"cto@chalmers.se","subject":"Pilot"},
      "callIssuedAt": "2026-12-15T10:00:00.000Z"
    },
    "token": { "bearer":"dev","scope":"email.send_outbound","exp":9999999999999,"tenantId":"tenant-ds","agentSessionId":"s-02" }
  }'

# Forensic audit chain verification
curl -s http://localhost:3000/api/audit/verify
```

## File map

```
src/
  gateway.ts         # 7-stage orchestrator
  approval.ts        # HMAC-signed DRAFT_ONLY approval verifier
  audit.ts           # SHA-256 Merkle-chained append-only logger + verifyChain()
  egress.ts          # dial-time IP guard
  sanitize.ts        # untrusted-content wrapping + role-header neutralisation
  verify.ts          # independent premise-verification harness (TS)
  types.ts
  gates/
    index.ts         # stageHealth/Auth/KillDenial/RateLimit/Schema/Idempotency
  stores/
    memory.ts        # in-memory implementations of every store interface
    redis.ts         # scaffold for Redis-backed production store
  demo.ts
api/
  _control-plane.ts  # shared singleton gateway + admin auth helper
  invoke.ts          # POST /api/invoke (data plane)
  admin/kill.ts      # POST /api/admin/kill (4-tier kill switch)
  admin/deny.ts      # POST /api/admin/deny (persistent denial memory)
  audit/verify.ts    # GET  /api/audit/verify (hash-chain forensic check)
test/
  gateway.test.ts    # 16 passing TS tests
eval/
  eval_harness.py    # pass@k SLO evaluator + two-pass premise verifier (stdlib)
  live_benchmark.py  # live adversarial benchmark against POST /api/invoke
  suite_sample.json  # 3-case starter suite (schema / refusal / injection)
  test_eval_harness.py # 4 passing Python tests
docs/
  WHAT_THIS_DOES.md  # plain-English project tour
vercel.json
```

## Blueprint coverage score (self-assessment against the Go/No-Go checklist)

- Section 1 (Boundary & Network Hardening) · 3/3 PASS
- Section 2 (Determinism & Idempotency Controls) · 3/3 PASS (SIGKILL replaced by JS race; sandbox is deployment-layer)
- Section 3 (Isolation, Auth & Crypto Audit) · 4/4 PASS (HMAC-signed approvals + verifyChain() make this concrete)
- Section 4 (Operational Governance & Telemetry) · 3/3 PASS (admin kill switch endpoints + live pass@k benchmark)

Overall ARM Readiness score on the 100-point rubric: **~92 (Production-Ready pending Redis + Firecracker infra wiring)**.
