# M3 Interop Self-Check (MVP Profile 0.2 §6)

This document maps the MVP Profile 0.2 §6 interoperability checklist to:

1. **Automated local checks** (`node scripts/selfcheck.mjs` and
   `node --test tests/bazaar-core.test.mjs`) against the three static
   bundles served locally on `127.0.0.1:8101–8103`.
2. **Manual / post-deploy checks** that cannot be completed until the
   three Cloudflare Pages origins and `mcpgate` are live and tested in a
   real browser.

> **Honest status note:** Cloudflare Pages deployment, fly.io `mcpgate`
> deployment, real-browser runs, and the official conformance script have
> **not** been executed yet. Everything in the post-deploy column is
> **UNVERIFIED**.

## §6 Checklist Mapping

| §6 Requirement | Automated local check | Local status | Manual / post-deploy check | Post-deploy status |
|---|---|---|---|---|
| Publish HOCON-derived network + `agent-manifest.json` over HTTPS with CORS | `scripts/selfcheck.mjs` (a) manifest 200 + exact names (`concierge`, `flights`, `stays`+`local-guide`); (g) `_headers` declares `Access-Control-Allow-Origin` for manifest, network, and `*.trust.json` files | Automated (local HTTP + `_headers` static check) | `*.trust.json` CORS rules are in the bundles + `scripts/build-bundles.sh`; live HTTPS & CORS verification on all 3 `*.pages.dev` origins still needed | **UNVERIFIED** |
| Run in browser without publisher key (no-key mode) and support BYOK path | `scripts/selfcheck.mjs` (e) `demoItinerary` returns `mode: "no-key"`, under budget, sources labeled; unit test `buildByokProfile` | Automated (core logic) | Real browser: run no-key flow, then configure a personal OpenAI-compatible BYOK key, run live chat, and delete profile | **UNVERIFIED** |
| Invoke internal agent + MCP or local site-action capability | Local mock itinerary (`demoItinerary`); `mcpgate/LOCAL_E2E.md` covers gateway separately | Partial (local mocks only) | Real browser: verify live MCP calls against `https://agent-bazaar-mcpgate.fly.dev` (requires mcpgate CORS PR #20 merged) | **UNVERIFIED** |
| After user consent, load exact-named peer network from a second origin and run locally | `scripts/selfcheck.mjs` (b) all 3 peers pass all 4 `verifyPeer` steps over cross-origin local HTTP (`8101` → `8102`/`8103`) | Automated (HTTP verification) | Real browser: verify consent modal blocks contact until Allow, and peer loads cross-origin on live URLs | **UNVERIFIED** |
| Visitor key isolation: peer sites receive no key and cannot override caller router | `scripts/selfcheck.mjs` (f) static check on both `site.js` copies: no embedded/seeded key path and no `Authorization` header in peer verification fetches | Automated (static source check) | Real browser DevTools Network tab with BYOK key active: confirm `Authorization` goes only to chosen router, never to peer origins | **UNVERIFIED** |
| Private context (`sly_data`) does not leak to peer unless explicitly allowed | Not covered locally (runtime execution path) | **UNVERIFIED** | Real browser trace / network inspection during live BYOK multi-origin run | **UNVERIFIED** |
| Refuse invalid networks, tampered signatures, unpinned peers, composition cycles / over-budget calls, denied origins, and slow/dead peers (fail closed visibly) | `scripts/selfcheck.mjs` (c) unknown name, tampered signature, unpinned peer; (d) `createBudget` over-call throws; `tests/bazaar-core.test.mjs` covers depth cap (`maxDepth`), deny policy, and `verifyPeer` timeout (`timeoutMs`) | Automated (unit + local HTTP) | Real browser: click "Try a tampered peer", paste an invalid/unregistered URL, confirm visible fail-closed UI; multi-hop cycle test live | **UNVERIFIED** |

## Local commands

```bash
node --test tests/bazaar-core.test.mjs
node scripts/e2e-local.mjs
node scripts/selfcheck.mjs
```

## Post-deploy conformance & hosting requirements (UNVERIFIED)

1. Deploy all three Cloudflare Pages projects (`agent-bazaar`,
   `agent-bazaar-flights`, `agent-bazaar-stays`) and `mcpgate` per
   `docs/deploy.md`.
2. Verify cross-origin `GET` headers on the live origins (including
   `*.trust.json` on origins B and C; `_headers` rules are in the
   bundles and `scripts/build-bundles.sh`, live verification is still
   **UNVERIFIED**).
3. Run the official conformance check against the deployed Origin A URL:

```bash
node conformance/check_site.mjs https://agent-bazaar.pages.dev/
```

4. Run a real-browser check (no-key flow, tampered-peer refusal, and BYOK
   flow with DevTools Network tab verifying key isolation).
5. **Live-site retention:** keep the deployed site live and working until
   at least **2027-01-18** (one week past the 2027-01-11 submission
   deadline) so judges can test it throughout evaluation.
