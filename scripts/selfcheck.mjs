#!/usr/bin/env node
// Automated MVP Profile 0.2 §6 interop self-check against the local
// three-origin static bundles (ports 8101/8102/8103 via serve-local.mjs).
// Usage: node scripts/selfcheck.mjs   (exit 0 = all checks pass, exit 1 = any fail)
import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { verifyPeer, createBudget, demoItinerary } from "../networks/sites/concierge/site.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const server = spawn(process.execPath, [join(ROOT, "scripts/serve-local.mjs")], { stdio: "pipe" });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
let failures = 0;

function check(label, cond, detail = "") {
  console.log(`${cond ? "PASS" : "FAIL"}  ${label}${detail ? ` — ${detail}` : ""}`);
  if (!cond) failures += 1;
}

async function waitForOrigins(urls, timeoutMs = 4000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const results = await Promise.all(urls.map((u) => fetch(u)));
      if (results.every((r) => r.ok)) return true;
    } catch {
      // Server still starting.
    }
    await wait(100);
  }
  return false;
}

function parseHeadersFile(text) {
  const map = new Map();
  let currentPath = null;
  for (const rawLine of text.split(/\r?\n/)) {
    if (!rawLine.trim() || rawLine.trim().startsWith("#")) continue;
    if (!/^\s/.test(rawLine)) {
      currentPath = rawLine.trim();
      if (!map.has(currentPath)) map.set(currentPath, []);
    } else if (currentPath) {
      map.get(currentPath).push(rawLine.trim());
    }
  }
  return map;
}

try {
  const origins = [
    { name: "origin-a", url: "http://127.0.0.1:8101", networks: ["concierge"] },
    { name: "origin-b", url: "http://127.0.0.1:8102", networks: ["flights"] },
    { name: "origin-c", url: "http://127.0.0.1:8103", networks: ["stays", "local-guide"] },
  ];

  const ready = await waitForOrigins(origins.map((o) => `${o.url}/agent-manifest.json`));
  check("serve-local ready on ports 8101/8102/8103", ready);
  if (!ready) throw new Error("Local origin servers did not become ready in time.");

  // (a) Each origin serves agent-manifest.json (200) listing its exact network(s).
  for (const origin of origins) {
    const res = await fetch(`${origin.url}/agent-manifest.json`);
    const manifest = res.ok ? await res.json() : null;
    const actual = (manifest?.networks || []).map((n) => n.name);
    const exactMatch =
      res.status === 200 &&
      actual.length === origin.networks.length &&
      origin.networks.every((name) => actual.includes(name));
    check(
      `(a) ${origin.name} manifest 200 with exact networks [${origin.networks.join(", ")}]`,
      exactMatch,
      `status=${res.status}, found=[${actual.join(", ")}]`,
    );
  }

  // (b) Each peer verifies end-to-end via verifyPeer (all 4 steps).
  const peers = [
    "http://127.0.0.1:8102/flights",
    "http://127.0.0.1:8103/stays",
    "http://127.0.0.1:8103/local-guide",
  ];
  let sawPeerAuthHeader = false;
  const peerFetch = (u, o) => {
    const headerKeys = Object.keys(o?.headers || {});
    if (headerKeys.some((k) => k.toLowerCase() === "authorization")) sawPeerAuthHeader = true;
    return fetch(u, o);
  };
  for (const url of peers) {
    const result = await verifyPeer(url, {
      fetchFn: peerFetch,
      callerOrigin: "http://127.0.0.1:8101",
    });
    const allPass = result.ok && result.steps.length === 4 && result.steps.every((s) => s.status === "pass");
    check(`(b) peer verified end-to-end: ${url}`, allPass);
  }

  // (c) Refusal cases: unknown network name, tampered signature fixture, unpinned peer.
  const unknown = await verifyPeer("http://127.0.0.1:8102/concierge", {
    fetchFn: (u, o) => fetch(u, o),
    callerOrigin: "http://127.0.0.1:8101",
  });
  check(
    "(c) refusal: unknown network name fails at step 1",
    !unknown.ok && unknown.steps[0].status === "fail",
  );

  const tampered = await verifyPeer("http://127.0.0.1:8102/flights", {
    fetchFn: async (u, o) => {
      const res = await fetch(u, o);
      if (!String(u).endsWith(".trust.json")) return res;
      const trust = await res.json();
      trust.signature = "A".repeat(86);
      return { ok: true, status: 200, text: async () => JSON.stringify(trust) };
    },
    callerOrigin: "http://127.0.0.1:8101",
  });
  check(
    "(c) refusal: tampered signature fails at step 2",
    !tampered.ok && tampered.steps[0].status === "pass" && tampered.steps[1].status === "fail",
  );

  const unpinned = await verifyPeer("http://127.0.0.1:8102/flights", {
    fetchFn: (u, o) => fetch(u, o),
    pinnedKeys: {},
    callerOrigin: "http://127.0.0.1:8101",
  });
  check(
    "(c) refusal: unpinned peer fails at step 3",
    !unpinned.ok &&
      unpinned.steps[0].status === "pass" &&
      unpinned.steps[1].status === "pass" &&
      unpinned.steps[2].status === "fail",
  );

  // (d) Budget refusal: createBudget over-call throws.
  const budget = createBudget({ maxCalls: 2, maxDepth: 3, deadlineMs: 90000 });
  budget.charge({ depth: 1, label: "call-1" });
  budget.charge({ depth: 1, label: "call-2" });
  let budgetThrew = false;
  try {
    budget.charge({ depth: 1, label: "call-3" });
  } catch (e) {
    budgetThrew = /call limit/i.test(e.message);
  }
  check("(d) budget refusal: over-call throws visible error", budgetThrew);

  // (e) No-key itinerary: mode "no-key", under budget, sources labeled.
  const plan = demoItinerary({ budgetUsd: 800 });
  const expectedSources = ["flights", "stays", "local-guide"];
  const sourcesOk =
    plan.items.length === expectedSources.length &&
    expectedSources.every((s, i) => plan.items[i].source === s);
  check(
    `(e) no-key itinerary: mode="no-key", $${plan.totalUsd} <= $${plan.budgetUsd}, sources labeled`,
    plan.mode === "no-key" && plan.mock === true && plan.underBudget && plan.totalUsd <= 800 && sourcesOk,
  );

  // (f) Key isolation (static): no demo-key seeding artifacts and no Authorization header on peer fetches.
  const siteFiles = [
    "networks/sites/concierge/site.js",
    "public/origin-a/site.js",
  ];
  const forbiddenTokens = ["DEMO_KEY", "seedDemoKey", "Demo (DeepSeek)"];
  for (const rel of siteFiles) {
    const src = await readFile(join(ROOT, rel), "utf8");
    const foundForbidden = forbiddenTokens.filter((tok) => src.includes(tok));
    check(
      `(f) static key hygiene (${rel}): no demo-key seeding`,
      foundForbidden.length === 0,
      foundForbidden.length ? `found: ${foundForbidden.join(", ")}` : "clean",
    );

    const noAuthHeader = !/authorization/i.test(src) && !sawPeerAuthHeader;
    check(
      `(f) static key isolation (${rel}): peer verification sends no Authorization header`,
      noAuthHeader,
    );
  }

  // (g) _headers in each public/origin-* declares Access-Control-Allow-Origin for manifest, network, and trust files.
  const headerTargets = [
    { dir: "public/origin-a", paths: ["/agent-manifest.json", "/concierge.network.json"] },
    { dir: "public/origin-b", paths: ["/agent-manifest.json", "/flights.network.json", "/flights.trust.json"] },
    {
      dir: "public/origin-c",
      paths: [
        "/agent-manifest.json",
        "/stays.network.json",
        "/stays.trust.json",
        "/local-guide.network.json",
        "/local-guide.trust.json",
      ],
    },
  ];
  for (const target of headerTargets) {
    const raw = await readFile(join(ROOT, target.dir, "_headers"), "utf8");
    const rules = parseHeadersFile(raw);
    const missing = target.paths.filter((p) => {
      const headers = rules.get(p) || [];
      return !headers.some((h) => /^Access-Control-Allow-Origin:\s+\S+/i.test(h));
    });
    check(
      `(g) ${target.dir}/_headers declares Access-Control-Allow-Origin for ${target.paths.join(", ")}`,
      missing.length === 0,
      missing.length ? `missing: ${missing.join(", ")}` : "ok",
    );
  }
} finally {
  server.kill();
}

console.log(failures === 0 ? "\nSELFCHECK: ALL PASS" : `\nSELFCHECK: ${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
