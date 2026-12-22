# TRL_CRL.md — Readiness tracker for arm-rrss-starter

A daily scheduled task reads this file, picks the first unchecked item, opens
a draft PR against `main`, and checks the item off in the same PR. One item
per run; 40-minute wall-clock budget. See the trigger prompt for rules.

## Technology readiness
- [ ] Wire Upstash Redis for stores (depends on Marketplace terms acceptance)
- [ ] Replace static ARM_ADMIN_TOKEN with Vercel OIDC + short-lived JWT verification
- [ ] Add `@vercel/functions` `metric()` calls on every gate outcome (counter + latency, per gatewayCode)
- [ ] Add rate-limiting + WAF rule on /api/invoke via Vercel Firewall
- [ ] Generate OpenAPI 3.1 spec from Zod schemas; publish at /api/openapi.json
- [ ] Load test: 500 req/s for 5min against a preview deployment, report p50/p95/p99 + error rate in docs/benchmarks/load-YYYYMMDD.md
- [ ] Add /api/stats returning counters by tenant/tool/code for the last 24h (from the Blob audit log)
- [ ] Add `llm.generate` tool with provider abstraction (OpenAI, DeepSeek, Anthropic, local via Ollama) through Vercel AI Gateway; egress-pin each provider host
- [ ] Write JS SDK client (@arm-rrss/client) with retries, idempotency-key auto-generation
- [ ] Write Python SDK client mirroring the JS one
- [ ] Add CI workflow running typecheck + tests + eval harness on every PR

## Commercial readiness
- [ ] Replace public/index.html with a positioning page (problem, who it's for, three bullets)
- [ ] Draft pricing page (tiers, metered-invoke, SLA)
- [ ] Draft SECURITY.md (threat model, disclosure process, SOC2 roadmap)
- [ ] Draft a 10-slide pitch outline committed to docs/pitch.md
- [ ] Draft 3 pilot-outreach email templates in docs/outreach.md
- [ ] Set up a waitlist form (Vercel-hosted, writes to Blob or Redis)
