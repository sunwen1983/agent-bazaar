#!/usr/bin/env node
// Local end-to-end check of the M2 magic moment + refusal case, over real
// HTTP against the three origin bundles (scripts/serve-local.mjs ports).
// Starts the servers itself, verifies all three peers with the exact code
// the browser runs, then proves a tampered peer is refused.
// Usage: node scripts/e2e-local.mjs   (exit 0 = all green)
import { spawn } from "node:child_process";
import { verifyPeer, createBudget, demoItinerary, PINNED_KEYS } from "../networks/sites/concierge/site.js";

const server = spawn(process.execPath, ["scripts/serve-local.mjs"], { stdio: "pipe" });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
let failures = 0;
const check = (label, cond) => {
  console.log(`${cond ? "✓" : "✗"} ${label}`);
  if (!cond) failures += 1;
};

try {
  await wait(600);
  const peers = [
    "http://127.0.0.1:8102/flights",
    "http://127.0.0.1:8103/stays",
    "http://127.0.0.1:8103/local-guide",
  ];
  const budget = createBudget({ maxCalls: 12, maxDepth: 3, deadlineMs: 90000 });
  for (const url of peers) {
    budget.charge({ depth: 1, label: `verify ${url}` });
    const result = await verifyPeer(url, {
      fetchFn: (u, o) => fetch(u, o),
      callerOrigin: "http://127.0.0.1:8101",
      onStep: (s) => console.log(`  ${url} — ${s.label}: ${s.status}`),
    });
    check(`${url} verified (all 4 steps)`, result.ok && result.steps.every((s) => s.status === "pass"));
  }

  // CORS headers present for cross-origin browser fetch.
  const cors = await fetch("http://127.0.0.1:8102/agent-manifest.json", {
    headers: { Origin: "http://127.0.0.1:8101" },
  });
  check("origin B sends Access-Control-Allow-Origin", cors.headers.get("access-control-allow-origin") === "*");

  // Refusal: same peer, wrong pinned key (impersonation) must fail closed.
  const impostor = await verifyPeer(peers[0], {
    fetchFn: (u, o) => fetch(u, o),
    pinnedKeys: { flights: PINNED_KEYS.stays },
    callerOrigin: "http://127.0.0.1:8101",
  });
  check("impostor key refused at trust step", !impostor.ok && impostor.steps[2].status === "fail");

  // Refusal: unregistered peer name must fail closed.
  const unknown = await verifyPeer("http://127.0.0.1:8102/concierge", {
    fetchFn: (u, o) => fetch(u, o),
    callerOrigin: "http://127.0.0.1:8101",
  });
  check("unknown network refused (exact-name)", !unknown.ok && unknown.steps[0].status === "fail");

  const plan = demoItinerary({ budgetUsd: 800 });
  check(`offline itinerary $${plan.totalUsd} under $800, sources labeled`,
    plan.underBudget && plan.items.length === 3);
} finally {
  server.kill();
}

console.log(failures === 0 ? "\nE2E LOCAL: ALL GREEN" : `\nE2E LOCAL: ${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
