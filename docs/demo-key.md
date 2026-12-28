# BYOK + No-Key Demo Mode — Decision Record

Decision (updated **2026-12-18**): Agent Bazaar uses **BYOK + no-key demo
mode**. The earlier D4-b plan (seeding a capped DeepSeek key into visitor
`localStorage`) is **cancelled** per the organizers' Dec 17 FAQ.

## Why D4-b was cancelled

Per the Open Agentic Web Challenge organizers' Dec 17 FAQ:

- Publisher API keys must never be embedded in or shipped with the page.
- Visitor API keys must stay in the visitor's browser and be sent **only**
  to the visitor's chosen model router — never to the publisher's server
  or to peer agent sites.
- Judges bring their own keys (any OpenAI-compatible endpoint) when
  testing live model execution.
- No NANDA integration is required; local Ed25519 pinned trust is reported
  honestly in the UI.

## How Agent Bazaar works now

### 1. No-key demo mode (zero friction, zero spend)

A visitor or judge with **no API key** still sees the complete bazaar flow:

1. Enter or submit the pre-filled Austin weekend prompt.
2. Review and approve the cross-origin **consent** dialog listing the
   external origins to contact.
3. Watch real **four-step peer verification** run live against the peer
   origins: manifest exact-name match → Ed25519 signature over the
   network definition → local pinned-key trust → peer policy check (with
   per-fetch timeouts and fail-closed refusals).
4. See the team form and assemble a deterministic, clearly labeled mock
   itinerary (`mode: "no-key"`, `mock: true`) under the $800 budget, with
   each item attributed to its peer (`flights`, `stays`, `local-guide`).

No LLM provider is called, no key is needed, and no money is spent.

### 2. BYOK live runs (bring your own key)

Judges or visitors with an OpenAI-compatible endpoint can configure their
own router base URL, model, and API key in the **Your model key (BYOK)**
panel:

- Stored only in origin-isolated `localStorage` (`nsweb-byok-profiles-v1`)
  and deletable at any time with one click.
- Sent only to the router chosen by the visitor — never attached to peer
  verification requests, never sent to peer origins, and never written to
  manifests, network definitions, or traces.
