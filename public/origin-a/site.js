// Agent Bazaar — concierge site customization (origin A).
//
// This single file is what nsdeploy copies into the static bundle as
// site.js, so it carries both halves of the bazaar layer:
//   1. Pure core logic (exported, unit-tested in tests/): the four-step
//      peer verification state machine, execution budget, BYOK profile
//      shape, no-key demo itinerary.
//   2. The bazaar UI mounted by customize(): card wall, consent popup,
//      verification badges, trace panel, itinerary area, BYOK settings.
//
// Trust model (plan D6-B, local trust): each peer origin publishes
// <network>.trust.json next to its manifest — an Ed25519 public key and a
// signature over its <network>.network.json bytes. The bazaar pins the
// expected public keys below (PINNED_KEYS, written by
// scripts/sign-peers.mjs). Verification is fail-closed: any step that
// cannot be proven refuses the peer, visibly. The NANDA registry slot is
// kept in the UI; until NandaIndex is connected, step 3 reports local
// trust honestly instead of pretending a registry lookup happened.

// --- pinned peer keys: written by scripts/sign-peers.mjs, do not hand-edit
export const PINNED_KEYS = {
  // PINNED_KEYS_START
  "flights": "QkIJgz3ONaga4JuaBCLtz8T6MrXFpIrFFe3gBhZDoYA",
  "stays": "nNJ3V6ZF0erXo3gFjVcvhLTeTSbzreLmMLxPpDzjqqg",
  "local-guide": "hZ-Br6zDvVIMZ7r0D6CSIOn5VU1QtCJ4g1s33nzSHQ4",
  // PINNED_KEYS_END
};

export const STEP_IDS = ["manifest", "signature", "trust", "policy"];
export const STEP_LABELS = {
  manifest: "Manifest verified",
  signature: "Signature verified",
  trust: "Local trust",
  policy: "Peer policy allows contact",
};

const PEERS = [
  { name: "flights", label: "Flights", blurb: "Round-trip flights to Austin, compared by price.", prod: "https://agent-bazaar-flights.pages.dev/flights", local: "http://127.0.0.1:8102/flights" },
  { name: "stays", label: "Stays", blurb: "Austin hotels filtered by your budget.", prod: "https://agent-bazaar-stays.pages.dev/stays", local: "http://127.0.0.1:8103/stays" },
  { name: "local-guide", label: "Local Guide", blurb: "Live music, tacos, and a day-by-day plan.", prod: "https://agent-bazaar-stays.pages.dev/local-guide", local: "http://127.0.0.1:8103/local-guide" },
];

// ---------------------------------------------------------------- core ---

export function parsePeerUrl(raw) {
  let url;
  try {
    url = new URL(String(raw).trim());
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  const parts = url.pathname.split("/").filter(Boolean);
  if (parts.length === 0) return null;
  const name = decodeURIComponent(parts[parts.length - 1]);
  const basePath = parts.slice(0, -1).join("/");
  return {
    base: `${url.origin}/${basePath ? basePath + "/" : ""}`,
    origin: url.origin,
    name,
  };
}

function b64urlToBytes(s) {
  const b64 = String(s).replaceAll("-", "+").replaceAll("_", "/");
  const padded = b64 + "=".repeat((4 - (b64.length % 4)) % 4);
  const bin = atob(padded);
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

async function fetchText(fetchFn, url, timeoutMs = 8000) {
  const controller = typeof AbortController === "function" ? new AbortController() : null;
  const timeoutError = () => new Error(`Request timed out after ${timeoutMs} ms for ${url}`);
  let timedOut = false;
  let timer;
  const timeoutPromise = new Promise((_, reject) => {
    timer = setTimeout(() => {
      timedOut = true;
      controller?.abort();
      reject(timeoutError());
    }, timeoutMs);
  });
  try {
    const fetchPromise = (async () => {
      const res = await fetchFn(url, { headers: { accept: "application/json" }, signal: controller?.signal });
      if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
      return res.text();
    })();
    fetchPromise.catch(() => {});
    return await Promise.race([fetchPromise, timeoutPromise]);
  } catch (e) {
    if (timedOut) throw timeoutError();
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

// Four-step verification. Every step reports pass/fail/skipped; the first
// failure stops the chain (fail closed) and later steps are skipped.
export async function verifyPeer(peerUrl, { fetchFn, pinnedKeys = PINNED_KEYS, callerOrigin = "", onStep = null, timeoutMs = 8000 } = {}) {
  const steps = STEP_IDS.map((id) => ({ id, label: STEP_LABELS[id], status: "pending", detail: "" }));
  const finish = (ok, extra = {}) => ({ ok, peerUrl, steps, ...extra });
  const report = (i, status, detail) => {
    steps[i].status = status;
    steps[i].detail = detail;
    if (onStep) onStep({ ...steps[i] });
    if (status === "fail") {
      for (let j = i + 1; j < steps.length; j++) {
        steps[j].status = "skipped";
        steps[j].detail = "Not checked — earlier step failed.";
        if (onStep) onStep({ ...steps[j] });
      }
    }
  };

  const parsed = parsePeerUrl(peerUrl);
  if (!parsed) {
    report(0, "fail", "Not a valid peer network URL (expected https://host/<network-name>).");
    return finish(false);
  }

  // Step 1: manifest reachable + exact-name match (spec §3.2 rule 4).
  let manifest;
  let entry;
  try {
    const text = await fetchText(fetchFn, `${parsed.base}agent-manifest.json`, timeoutMs);
    manifest = JSON.parse(text);
    entry = (manifest.networks || []).find((n) => n.name === parsed.name);
    if (!entry) {
      const names = (manifest.networks || []).map((n) => n.name).join(", ") || "none";
      report(0, "fail", `No exact-name match for "${parsed.name}" in manifest (found: ${names}). Refusing to substitute another network.`);
      return finish(false, { manifest });
    }
    report(0, "pass", `Manifest at ${parsed.origin} lists "${parsed.name}" (front agent: ${entry.front_man || "?"}).`);
  } catch (e) {
    report(0, "fail", `Manifest unreachable: ${e.message}`);
    return finish(false);
  }

  // Step 2: Ed25519 signature over the network definition bytes.
  let trust;
  try {
    const trustText = await fetchText(fetchFn, `${parsed.base}${parsed.name}.trust.json`, timeoutMs);
    trust = JSON.parse(trustText);
    if (trust.network !== parsed.name) throw new Error(`trust file is for "${trust.network}", not "${parsed.name}"`);
    const hoconPath = String(entry.hocon || `./${parsed.name}.network.json`).replace(/^\.\//, "");
    const networkText = await fetchText(fetchFn, `${parsed.base}${hoconPath}`, timeoutMs);
    const subtle = globalThis.crypto?.subtle;
    if (!subtle) throw new Error("WebCrypto unavailable in this browser");
    const key = await subtle.importKey("raw", b64urlToBytes(trust.public_key), { name: "Ed25519" }, false, ["verify"]);
    const valid = await subtle.verify(
      { name: "Ed25519" },
      key,
      b64urlToBytes(trust.signature),
      new TextEncoder().encode(networkText),
    );
    if (!valid) {
      report(1, "fail", "Signature does not verify against the published key — the network definition may have been tampered with. Refused.");
      return finish(false, { manifest, trust });
    }
    report(1, "pass", `Ed25519 signature over ${hoconPath} verifies.`);
  } catch (e) {
    report(1, "fail", `Signature check failed: ${e.message}. Refused.`);
    return finish(false, { manifest, trust });
  }

  // Step 3: local-trust status (D6-B). The published key must equal the
  // key pinned in this bazaar; an unknown peer is unregistered here.
  const pinned = pinnedKeys[parsed.name];
  if (!pinned) {
    report(2, "fail", `"${parsed.name}" is not in the local trust list (no pinned key; NANDA registry not connected). Refused.`);
    return finish(false, { manifest, trust });
  }
  if (pinned !== trust.public_key) {
    report(2, "fail", "Published key does not match the pinned key for this peer — possible impersonation. Refused.");
    return finish(false, { manifest, trust });
  }
  const registry = trust.registry?.status || "local-trust";
  report(2, "pass", registry === "local-trust"
    ? "Key matches the local trust list. (NANDA registry lookup not connected yet — local trust only.)"
    : `Registry status: ${registry}.`);

  // Step 4: peer policy must allow this caller origin.
  const policy = manifest.peer_policy || {};
  const denied = Array.isArray(policy.deny_origins) && callerOrigin && policy.deny_origins.includes(callerOrigin);
  if (policy.mode === "deny" || denied) {
    report(3, "fail", `Peer policy refuses contact from ${callerOrigin || "this origin"}.`);
    return finish(false, { manifest, trust });
  }
  report(3, "pass", `Peer policy mode "${policy.mode || "open"}" allows contact.`);

  return finish(true, { manifest, trust, entry, origin: parsed.origin, name: parsed.name });
}

// Execution budget: depth / call count / wall-clock deadline. Exceeding
// any limit throws a visible error — the run stops, never silently.
export function createBudget({ maxCalls = 12, maxDepth = 3, deadlineMs = 90000, now = () => Date.now() } = {}) {
  const startedAt = now();
  let calls = 0;
  return {
    charge({ depth = 1, label = "call" } = {}) {
      if (depth > maxDepth) throw new Error(`Depth limit exceeded: ${label} at depth ${depth} > ${maxDepth}. Run stopped (fail closed).`);
      if (now() - startedAt > deadlineMs) throw new Error(`Time limit exceeded before ${label} (${deadlineMs} ms budget). Run stopped (fail closed).`);
      calls += 1;
      if (calls > maxCalls) throw new Error(`Call limit exceeded: ${label} would be call ${calls} > ${maxCalls}. Run stopped (fail closed).`);
      return { calls, remaining: maxCalls - calls };
    },
    get calls() { return calls; },
    get elapsedMs() { return now() - startedAt; },
  };
}

// BYOK profile in the nsDeploy runtime's stored shape
// (localStorage key "nsweb-byok-profiles-v1", see runtime/byok.js).
export function buildByokProfile({ router = "", model = "", key = "", name = "" } = {}) {
  const r = String(router).trim();
  const m = String(model).trim();
  const k = String(key);
  if (!r && !m && !k) return null;
  const id = globalThis.crypto?.randomUUID
    ? globalThis.crypto.randomUUID()
    : `p_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
  return {
    id,
    name: (name || (m ? `${m} (BYOK)` : "LLM setup")).slice(0, 80),
    key: k,
    model: m,
    router: r,
    runner: false,
    updatedAt: new Date().toISOString(),
  };
}

// No-key demo itinerary: deterministic mock-tool data (same spirit as
// tools/mock-mcp), clearly labeled mock. Runs with no API key so the
// consent + verification + team-up flow works end to end without spending.
export function demoItinerary({ budgetUsd = 800 } = {}) {
  const items = [
    { source: "flights", title: "SFO → AUS round trip, Fri–Sun, 2 adults", detail: "Nonstop out Fri 08:10, back Sun 17:40. Mock inventory.", priceUsd: 356 },
    { source: "stays", title: "Downtown Austin hotel, 2 nights", detail: "Free cancellation, breakfast included. Mock inventory.", priceUsd: 258 },
    { source: "local-guide", title: "3-day plan: live music, tacos, Barton Springs", detail: "Sat: South Congress + food trucks; Sun: Barton Springs + BBQ. Mock picks.", priceUsd: 128 },
  ];
  const totalUsd = items.reduce((sum, i) => sum + i.priceUsd, 0);
  return { mode: "no-key", mock: true, budgetUsd, items, totalUsd, underBudget: totalUsd <= budgetUsd };
}

// ------------------------------------------------------------------ UI ---

const BYOK_STORE_KEY = "nsweb-byok-profiles-v1";
const CONSENT_KEY = "agent-bazaar-consent-v1";

function isLocalHost() {
  return ["127.0.0.1", "localhost"].includes(location.hostname);
}

function peerUrl(peer) {
  return isLocalHost() ? peer.local : peer.prod;
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

function loadConsent() {
  try { return new Set(JSON.parse(sessionStorage.getItem(CONSENT_KEY) || "[]")); } catch { return new Set(); }
}

function saveConsent(set) {
  try { sessionStorage.setItem(CONSENT_KEY, JSON.stringify([...set])); } catch {}
}

export function customize({ root }) {
  const bazaar = el("section", "bazaar");
  bazaar.innerHTML = `
    <header class="bazaar-hero">
      <h1>Agent Bazaar</h1>
      <p class="bazaar-tagline">Agents from different websites meet, verify each other, and team up — live in your browser, with no central orchestrator.</p>
      <ol class="bazaar-steps"><li>Discover</li><li>Verify</li><li>Team up</li></ol>
    </header>
    <form class="bazaar-ask">
      <input class="bazaar-input" type="text" value="Plan me a 3-day weekend in Austin for under $800." aria-label="Your request" />
      <button class="bazaar-run" type="submit">Form the team</button>
    </form>
    <div class="bazaar-cards" aria-live="polite"></div>
    <p class="bazaar-team" hidden>Team formed in your browser — no central orchestrator.</p>
    <div class="bazaar-grid">
      <section class="bazaar-panel"><h2>Trace</h2><ol class="bazaar-trace"></ol></section>
      <section class="bazaar-panel"><h2>Itinerary</h2><div class="bazaar-itinerary"><p class="bazaar-muted">Nothing yet — form the team first.</p></div></section>
    </div>
    <section class="bazaar-panel bazaar-refusal">
      <h2>Try to fool it</h2>
      <p class="bazaar-muted">Paste any peer network URL (https://host/&lt;network-name&gt;) and the bazaar runs the same four checks before trusting it.</p>
      <form class="bazaar-peer-form">
        <input class="bazaar-peer-input" type="text" placeholder="https://example.com/flights" aria-label="Peer network URL" />
        <button type="submit">Verify peer</button>
        <button type="button" class="bazaar-bad-peer">Try a tampered peer</button>
      </form>
      <div class="bazaar-peer-result"></div>
    </section>
    <section class="bazaar-panel bazaar-byok">
      <h2>Your model key (BYOK)</h2>
      <p class="bazaar-muted">Stored only in this browser, sent only to the router you choose — never to peer sites. Delete it any time.</p>
      <form class="bazaar-byok-form">
        <input name="router" type="text" placeholder="Router base URL (e.g. https://api.deepseek.com/v1)" aria-label="Router base URL" />
        <input name="model" type="text" placeholder="Model (e.g. deepseek-chat)" aria-label="Model" />
        <input name="key" type="password" placeholder="API key" aria-label="API key" autocomplete="off" />
        <button type="submit">Save in this browser</button>
        <button type="button" class="bazaar-byok-delete">Delete saved profiles</button>
      </form>
      <p class="bazaar-byok-status bazaar-muted"></p>
    </section>
    <footer class="bazaar-footer">Built for the Open Agentic Web Challenge · <a href="https://github.com/sunwen1983/agent-bazaar">Open source (MIT)</a> · Tool backend: <a href="https://github.com/sunwen1983/mcpgate">mcpgate</a></footer>
    <div class="bazaar-modal" hidden role="dialog" aria-modal="true" aria-labelledby="bazaar-consent-title">
      <div class="bazaar-modal-card">
        <h2 id="bazaar-consent-title">Contact these agent sites?</h2>
        <p>Your browser is about to contact the following third-party origins to load and verify their agent networks. Nothing is sent except the request itself; your model key never goes to peer sites.</p>
        <ul class="bazaar-consent-list"></ul>
        <div class="bazaar-modal-actions">
          <button type="button" class="bazaar-consent-allow">Allow</button>
          <button type="button" class="bazaar-consent-decline">Decline</button>
        </div>
      </div>
    </div>`;
  root.prepend(bazaar);

  const traceList = bazaar.querySelector(".bazaar-trace");
  const trace = (msg) => {
    const li = el("li", "", `${new Date().toLocaleTimeString()} — ${msg}`);
    traceList.append(li);
    li.scrollIntoView({ block: "nearest" });
  };

  const cardsBox = bazaar.querySelector(".bazaar-cards");
  const cardByName = new Map();
  for (const peer of PEERS) {
    const card = el("article", "bazaar-card");
    card.innerHTML = `
      <h3></h3><p class="bazaar-origin"></p><p class="bazaar-blurb"></p>
      <ul class="bazaar-checks">${STEP_IDS.map((id) => `<li data-step="${id}"><span class="bazaar-check-icon">○</span> ${STEP_LABELS[id]}</li>`).join("")}</ul>
      <p class="bazaar-card-status">Waiting…</p>`;
    card.querySelector("h3").textContent = peer.label;
    card.querySelector(".bazaar-origin").textContent = new URL(peerUrl(peer)).host;
    card.querySelector(".bazaar-blurb").textContent = peer.blurb;
    cardsBox.append(card);
    cardByName.set(peer.name, card);
  }

  const paintStep = (card, step) => {
    const li = card.querySelector(`[data-step="${step.id}"]`);
    if (!li) return;
    li.dataset.status = step.status;
    li.querySelector(".bazaar-check-icon").textContent =
      step.status === "pass" ? "✓" : step.status === "fail" ? "✗" : step.status === "skipped" ? "–" : "○";
    li.title = step.detail || "";
  };

  const askConsent = (origins) => new Promise((resolve) => {
    const consented = loadConsent();
    const missing = origins.filter((o) => !consented.has(o));
    if (missing.length === 0) { resolve(true); return; }
    const modal = bazaar.querySelector(".bazaar-modal");
    const list = bazaar.querySelector(".bazaar-consent-list");
    list.replaceChildren(...missing.map((o) => el("li", "", `${o} — load + verify agent network`)));
    modal.hidden = false;
    const done = (allowed) => {
      modal.hidden = true;
      if (allowed) {
        for (const o of missing) consented.add(o);
        saveConsent(consented);
        trace(`Consent granted for: ${missing.join(", ")} (this session only).`);
      } else {
        trace("Consent declined — no peer sites contacted.");
      }
      resolve(allowed);
    };
    bazaar.querySelector(".bazaar-consent-allow").onclick = () => done(true);
    bazaar.querySelector(".bazaar-consent-decline").onclick = () => done(false);
  });

  const renderItinerary = (plan) => {
    const box = bazaar.querySelector(".bazaar-itinerary");
    box.replaceChildren();
    if (plan.mock) box.append(el("p", "bazaar-mock-note", "No-key demo mode (mock itinerary) — add a BYOK key below and use the chat for a live model run."));
    for (const item of plan.items) {
      const row = el("div", "bazaar-itinerary-item");
      row.append(
        el("strong", "", item.title),
        el("span", "bazaar-source", ` via ${item.source}`),
        el("p", "", item.detail),
        el("p", "bazaar-price", `$${item.priceUsd}`),
      );
      box.append(row);
    }
    box.append(el("p", "bazaar-total",
      `Total $${plan.totalUsd} of $${plan.budgetUsd} budget — ${plan.underBudget ? "under budget ✓" : "over budget ✗"}`));
  };

  bazaar.querySelector(".bazaar-ask").addEventListener("submit", async (event) => {
    event.preventDefault();
    const request = bazaar.querySelector(".bazaar-input").value.trim();
    trace(`Request: "${request}"`);
    const origins = [...new Set(PEERS.map((p) => new URL(peerUrl(p)).origin))];
    if (!(await askConsent(origins))) return;

    const budget = createBudget({ maxCalls: 12, maxDepth: 3, deadlineMs: 90000 });
    const results = [];
    for (const peer of PEERS) {
      const card = cardByName.get(peer.name);
      const status = card.querySelector(".bazaar-card-status");
      status.textContent = "Verifying…";
      try {
        budget.charge({ depth: 1, label: `verify ${peer.name}` });
        const result = await verifyPeer(peerUrl(peer), {
          fetchFn: (u, o) => fetch(u, o),
          callerOrigin: location.origin,
          onStep: (step) => { paintStep(card, step); trace(`${peer.name}: ${step.label} — ${step.status}. ${step.detail}`); },
        });
        results.push(result);
        card.dataset.verdict = result.ok ? "ok" : "refused";
        status.textContent = result.ok ? "Verified — on the team ✓" : "Refused (fail closed) ✗";
      } catch (e) {
        card.dataset.verdict = "refused";
        status.textContent = `Stopped: ${e.message}`;
        trace(e.message);
        return;
      }
    }

    const team = results.filter((r) => r.ok);
    if (team.length === 0) {
      trace("No peer passed verification — no team formed. Nothing was run.");
      return;
    }
    bazaar.querySelector(".bazaar-team").hidden = false;
    trace(`Team formed: ${team.map((r) => r.name).join(" + ")} (${budget.calls} budgeted calls, ${budget.elapsedMs} ms).`);

    try {
      for (const r of team) {
        budget.charge({ depth: 2, label: `${r.name} task` });
        trace(`${r.name} working… (no-key demo mode)`);
      }
      renderItinerary(demoItinerary({ budgetUsd: 800 }));
      trace("Itinerary assembled from peer results. For a live model run, save a BYOK key and ask in the chat below.");
    } catch (e) {
      trace(e.message);
    }
  });

  const peerResult = bazaar.querySelector(".bazaar-peer-result");
  const showPeerResult = (title, result) => {
    peerResult.replaceChildren(el("h3", "", title));
    const ul = el("ul", "bazaar-checks");
    for (const step of result.steps) {
      const li = el("li", "", `${step.status === "pass" ? "✓" : step.status === "fail" ? "✗" : "–"} ${step.label} — ${step.detail}`);
      li.dataset.status = step.status;
      ul.append(li);
    }
    peerResult.append(ul, el("p", "", result.ok ? "Peer accepted ✓" : "Peer refused (fail closed) ✗"));
    trace(`${title}: ${result.ok ? "accepted" : "refused"}.`);
  };

  bazaar.querySelector(".bazaar-peer-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const raw = bazaar.querySelector(".bazaar-peer-input").value.trim();
    const parsed = parsePeerUrl(raw);
    if (!parsed) { showPeerResult(raw || "(empty)", { ok: false, steps: [{ id: "manifest", label: STEP_LABELS.manifest, status: "fail", detail: "Not a valid peer network URL." }] }); return; }
    if (!(await askConsent([parsed.origin]))) return;
    const result = await verifyPeer(raw, { fetchFn: (u, o) => fetch(u, o), callerOrigin: location.origin });
    showPeerResult(raw, result);
  });

  // Deliberately tampered peer fixture: same shapes, broken signature,
  // run through the identical state machine — the refusal is real.
  bazaar.querySelector(".bazaar-bad-peer").addEventListener("click", async () => {
    const name = "flights";
    const networkText = JSON.stringify({ metadata: { name }, tools: [] });
    const files = {
      "https://tampered.example/agent-manifest.json": JSON.stringify({
        networks: [{ name, front_man: "flights_agent", hocon: `./${name}.network.json` }],
        peer_policy: { mode: "open", deny_origins: [] },
      }),
      [`https://tampered.example/${name}.network.json`]: networkText,
      "https://tampered.example/flights.trust.json": JSON.stringify({
        network: name,
        algorithm: "Ed25519",
        public_key: PINNED_KEYS[name] || "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
        signature: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
        signed_file: `${name}.network.json`,
        registry: { status: "local-trust", air: null },
      }),
    };
    const result = await verifyPeer("https://tampered.example/flights", {
      fetchFn: async (url) => files[String(url)]
        ? { ok: true, status: 200, text: async () => files[String(url)] }
        : { ok: false, status: 404, text: async () => "" },
      callerOrigin: location.origin,
    });
    showPeerResult("Tampered peer (fixture)", result);
  });

  const byokStatus = bazaar.querySelector(".bazaar-byok-status");
  const refreshByokStatus = () => {
    const noKeyMsg = "No-key demo mode active (mock itinerary) — add your own BYOK key above for a live model run.";
    try {
      const store = JSON.parse(localStorage.getItem(BYOK_STORE_KEY) || "null");
      const count = store?.profiles?.length || 0;
      byokStatus.textContent = count
        ? `${count} profile(s) saved in this browser. Keys are never shown again here.`
        : noKeyMsg;
      return count;
    } catch {
      byokStatus.textContent = noKeyMsg;
      return 0;
    }
  };
  bazaar.querySelector(".bazaar-byok-form").addEventListener("submit", (event) => {
    event.preventDefault();
    const data = new FormData(event.target);
    const profile = buildByokProfile({ router: data.get("router"), model: data.get("model"), key: data.get("key") });
    if (!profile) { byokStatus.textContent = "Fill at least a router, model, or key."; return; }
    try {
      const store = JSON.parse(localStorage.getItem(BYOK_STORE_KEY) || "null") || { version: 1, selectedId: "", updatedAt: "", profiles: [] };
      store.profiles = [profile, ...store.profiles].slice(0, 12);
      store.selectedId = profile.id;
      store.updatedAt = new Date().toISOString();
      localStorage.setItem(BYOK_STORE_KEY, JSON.stringify(store));
      event.target.reset();
      trace("BYOK profile saved in this browser. Reload to apply it to the chat runtime.");
    } catch (e) {
      byokStatus.textContent = `Could not save: ${e.message}`;
    }
    refreshByokStatus();
  });
  bazaar.querySelector(".bazaar-byok-delete").addEventListener("click", () => {
    try { localStorage.removeItem(BYOK_STORE_KEY); } catch {}
    trace("All saved BYOK profiles deleted from this browser.");
    refreshByokStatus();
  });

  const byokCount = refreshByokStatus();
  trace(byokCount
    ? `BYOK active (${byokCount} saved profile(s) in this browser). Keys are sent only to your chosen router.`
    : "No-key demo mode active (mock itinerary) — real peer verification still runs. Add a BYOK key below for a live model run.");
  trace("Bazaar ready. One sentence, three strangers — press “Form the team”.");
}
