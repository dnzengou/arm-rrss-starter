# TRL_CRL.md — Readiness tracker for arm-rrss-starter

A daily scheduled task reads this file, picks the first unchecked item, opens
a draft PR against `main`, and checks the item off in the same PR. One item
per run; 40-minute wall-clock budget. See the trigger prompt for rules.

Items are ordered so the next run picks something that can succeed without
new Marketplace integrations, connector grants, or dashboard clicks. Items
that require those are grouped at the bottom and marked `[blocked:<reason>]`;
move them up once the dependency is cleared.

## Technology readiness
- [ ] Add `@vercel/functions` `metric()` calls on every gate outcome (counter + latency, labelled by gatewayCode and stage) in src/gateway.ts
- [ ] Generate OpenAPI 3.1 spec from the Zod schemas in api/invoke.ts + api/admin/*.ts; publish at /api/openapi.json and commit the static JSON to docs/openapi.json
- [ ] Write JS SDK client (packages/client-js) with retries, idempotency-key auto-generation, and a tiny README; publish-ready but not published
- [ ] Write Python SDK client (packages/client-py) mirroring the JS one
- [ ] Add /api/stats returning counters by tenant / tool / gatewayCode for the last 24h, reading from the Blob audit log
- [ ] Add `llm.generate` tool with provider abstraction (OpenAI, DeepSeek, Anthropic, local via Ollama) through Vercel AI Gateway; egress-pin each provider host. Dev can stub providers; real keys land under env on first use.
- [ ] Add CI workflow (.github/workflows/ci.yml) running typecheck + node tests + python eval tests on every PR
- [ ] [blocked:marketplace] Wire Upstash Redis for stores (depends on accepting Upstash Marketplace terms in the Vercel dashboard)
- [ ] [blocked:dashboard] Replace static ARM_ADMIN_TOKEN with Vercel OIDC + short-lived JWT verification (needs OIDC configured on the project)
- [ ] [blocked:dashboard] Add rate-limiting + WAF rule on /api/invoke via Vercel Firewall
- [ ] [blocked:preview] Load test: 500 req/s for 5min against a preview deployment, report p50/p95/p99 + error rate in docs/benchmarks/load-YYYYMMDD.md

## Commercial readiness
- [ ] Replace public/index.html with a positioning page (problem, who it's for, three bullets, link to OpenAPI)
- [ ] Draft pricing page as a static HTML at public/pricing.html (tiers, metered-invoke, SLA)
- [ ] Draft SECURITY.md (threat model, disclosure process, SOC2 roadmap)
- [ ] Draft a 10-slide pitch outline committed to docs/pitch.md
- [ ] Draft 3 pilot-outreach email templates in docs/outreach.md
- [ ] [blocked:dashboard] Set up a waitlist form (Vercel-hosted, writes to Blob or Redis)
