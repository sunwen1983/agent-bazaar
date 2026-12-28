// Tests for the bazaar core logic exported from the concierge site.js.
// The seam under test: the four-step peer verification state machine,
// execution budget, BYOK profile shape, and the offline demo itinerary.
// Run: node --test tests/
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  parsePeerUrl,
  verifyPeer,
  createBudget,
  buildByokProfile,
  demoItinerary,
  STEP_IDS,
} from "../networks/sites/concierge/site.js";

const subtle = globalThis.crypto.subtle;
const b64url = (buf) =>
  Buffer.from(buf).toString("base64").replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");

async function makePeer({ name = "flights", tamperSignature = false, manifestName = null, policy = null } = {}) {
  const keyPair = await subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
  const rawPub = await subtle.exportKey("raw", keyPair.publicKey);
  const networkText = JSON.stringify({ metadata: { name }, tools: [{ name: `${name}_agent` }] });
  const sig = await subtle.sign(
    { name: "Ed25519" },
    keyPair.privateKey,
    new TextEncoder().encode(networkText),
  );
  const sigBytes = new Uint8Array(sig);
  if (tamperSignature) sigBytes[0] ^= 0xff;
  const manifest = {
    brand: "Flights",
    networks: [{ name: manifestName ?? name, front_man: `${name}_agent`, hocon: `./${name}.network.json`, description: "peer" }],
    peer_policy: policy ?? { mode: "open", deny_origins: [] },
  };
  const trust = {
    network: name,
    algorithm: "Ed25519",
    public_key: b64url(rawPub),
    signature: b64url(sigBytes),
    signed_file: `${name}.network.json`,
    registry: { status: "local-trust", air: null, note: "NANDA not connected" },
  };
  const files = {
    "https://peer.example/agent-manifest.json": JSON.stringify(manifest),
    [`https://peer.example/${name}.network.json`]: networkText,
    [`https://peer.example/${name}.trust.json`]: JSON.stringify(trust),
  };
  const fetchFn = async (url) => {
    const body = files[String(url)];
    if (body === undefined) return { ok: false, status: 404, text: async () => "not found" };
    return { ok: true, status: 200, text: async () => body };
  };
  return { fetchFn, pinnedKey: b64url(rawPub) };
}

test("parsePeerUrl splits base and network name, rejects junk", () => {
  assert.deepEqual(parsePeerUrl("https://peer.example/flights"), {
    base: "https://peer.example/",
    origin: "https://peer.example",
    name: "flights",
  });
  assert.equal(parsePeerUrl("not a url"), null);
  assert.equal(parsePeerUrl("https://peer.example/"), null);
  assert.equal(parsePeerUrl("javascript:alert(1)"), null);
});

test("verifyPeer passes all four steps for a well-formed pinned peer", async () => {
  const { fetchFn, pinnedKey } = await makePeer();
  const seen = [];
  const result = await verifyPeer("https://peer.example/flights", {
    fetchFn,
    pinnedKeys: { flights: pinnedKey },
    callerOrigin: "https://bazaar.example",
    onStep: (s) => seen.push(s),
  });
  assert.equal(result.ok, true);
  assert.deepEqual(result.steps.map((s) => s.id), STEP_IDS);
  assert.ok(result.steps.every((s) => s.status === "pass"));
  assert.equal(seen.length, 4);
});

test("verifyPeer refuses a tampered signature (fail closed at step 2)", async () => {
  const { fetchFn, pinnedKey } = await makePeer({ tamperSignature: true });
  const result = await verifyPeer("https://peer.example/flights", {
    fetchFn,
    pinnedKeys: { flights: pinnedKey },
    callerOrigin: "https://bazaar.example",
  });
  assert.equal(result.ok, false);
  assert.equal(result.steps[0].status, "pass");
  assert.equal(result.steps[1].status, "fail");
  assert.match(result.steps[1].detail, /signature/i);
  assert.equal(result.steps[2].status, "skipped");
});

test("verifyPeer refuses name mismatch (exact-name rule, step 1)", async () => {
  const { fetchFn, pinnedKey } = await makePeer({ manifestName: "stays" });
  const result = await verifyPeer("https://peer.example/flights", {
    fetchFn,
    pinnedKeys: { flights: pinnedKey },
    callerOrigin: "https://bazaar.example",
  });
  assert.equal(result.ok, false);
  assert.equal(result.steps[0].status, "fail");
  assert.match(result.steps[0].detail, /exact/i);
});

test("verifyPeer refuses an unpinned/unregistered peer (step 3 local trust)", async () => {
  const { fetchFn } = await makePeer();
  const result = await verifyPeer("https://peer.example/flights", {
    fetchFn,
    pinnedKeys: {},
    callerOrigin: "https://bazaar.example",
  });
  assert.equal(result.ok, false);
  assert.equal(result.steps[2].status, "fail");
  assert.match(result.steps[2].detail, /not in the local trust list/i);
});

test("verifyPeer refuses when peer policy denies the caller origin (step 4)", async () => {
  const { fetchFn, pinnedKey } = await makePeer({
    policy: { mode: "open", deny_origins: ["https://bazaar.example"] },
  });
  const result = await verifyPeer("https://peer.example/flights", {
    fetchFn,
    pinnedKeys: { flights: pinnedKey },
    callerOrigin: "https://bazaar.example",
  });
  assert.equal(result.ok, false);
  assert.equal(result.steps[3].status, "fail");
});

test("verifyPeer refuses an unreachable manifest", async () => {
  const result = await verifyPeer("https://peer.example/flights", {
    fetchFn: async () => ({ ok: false, status: 503, text: async () => "" }),
    pinnedKeys: {},
    callerOrigin: "https://bazaar.example",
  });
  assert.equal(result.ok, false);
  assert.equal(result.steps[0].status, "fail");
});

test("budget enforces call count, depth, and deadline with visible errors", () => {
  let now = 1000;
  const budget = createBudget({ maxCalls: 2, maxDepth: 1, deadlineMs: 5000, now: () => now });
  budget.charge({ depth: 1, label: "flights" });
  budget.charge({ depth: 1, label: "stays" });
  assert.throws(() => budget.charge({ depth: 1, label: "guide" }), /call limit/i);
  const deep = createBudget({ maxCalls: 9, maxDepth: 1, deadlineMs: 5000, now: () => now });
  assert.throws(() => deep.charge({ depth: 2, label: "nested" }), /depth limit/i);
  const slow = createBudget({ maxCalls: 9, maxDepth: 3, deadlineMs: 5000, now: () => now });
  now = 7000;
  assert.throws(() => slow.charge({ depth: 1, label: "late" }), /time limit/i);
});

test("buildByokProfile matches the nsDeploy runtime profile shape", () => {
  const p = buildByokProfile({ router: "https://api.deepseek.com/v1", model: "deepseek-chat", key: "sk-test" });
  assert.equal(p.router, "https://api.deepseek.com/v1");
  assert.equal(p.model, "deepseek-chat");
  assert.equal(p.key, "sk-test");
  assert.ok(p.id && p.name && p.updatedAt);
  assert.equal(buildByokProfile({ router: "", model: "", key: "" }), null);
});

test("demoItinerary stays under the $800 budget and labels sources", () => {
  const plan = demoItinerary({ budgetUsd: 800 });
  assert.ok(plan.totalUsd <= 800, `total ${plan.totalUsd}`);
  assert.deepEqual(plan.items.map((i) => i.source), ["flights", "stays", "local-guide"]);
  assert.equal(plan.mock, true);
});

test("verifyPeer times out on a hanging fetch and fails closed at step 1", async () => {
  let receivedOpts;
  const hangingFetch = (_url, opts) => new Promise((resolve, reject) => {
    receivedOpts = opts;
    const fallback = setTimeout(() => resolve({ ok: false, status: 504, text: async () => "" }), 300);
    fallback.unref?.();
    opts?.signal?.addEventListener("abort", () => {
      clearTimeout(fallback);
      reject(new Error("aborted"));
    });
  });
  const result = await verifyPeer("https://peer.example/flights", {
    fetchFn: hangingFetch,
    timeoutMs: 50,
    pinnedKeys: {},
    callerOrigin: "https://bazaar.example",
  });
  assert.equal(result.ok, false);
  assert.ok(receivedOpts?.headers, "fetchFn should receive headers");
  assert.ok(receivedOpts?.signal, "fetchFn should receive AbortSignal");
  assert.equal(result.steps[0].status, "fail");
  assert.match(result.steps[0].detail, /timed? ?out/i);
  assert.equal(result.steps[1].status, "skipped");
  assert.equal(result.steps[2].status, "skipped");
  assert.equal(result.steps[3].status, "skipped");
});

test("demoItinerary reports mode 'no-key'", () => {
  const plan = demoItinerary({ budgetUsd: 800 });
  assert.equal(plan.mode, "no-key");
});
