#!/usr/bin/env node
// Sign each peer network definition and pin the public keys in the bazaar.
//
// For every peer network this writes <network>.trust.json next to its
// manifest in public/ (Ed25519 public key + signature over the exact
// <network>.network.json bytes) and rewrites the PINNED_KEYS block in
// networks/sites/concierge/site.js, then copies site.js into
// public/origin-a/ so the committed bundle matches the source.
//
// Private keys live in .keys/ (gitignored, never committed). If a key is
// missing a fresh keypair is generated and re-pinned — local trust is
// self-anchored, so rotation is just re-running this script. Re-run after
// every bundle rebuild (network.json bytes change => signature changes).
import { generateKeyPairSync, sign, createPrivateKey, createPublicKey } from "node:crypto";
import { readFileSync, writeFileSync, mkdirSync, existsSync, copyFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const PEERS = [
  { name: "flights", originDir: "public/origin-b" },
  { name: "stays", originDir: "public/origin-c" },
  { name: "local-guide", originDir: "public/origin-c" },
];

const b64url = (buf) => Buffer.from(buf).toString("base64url");

mkdirSync(join(ROOT, ".keys"), { recursive: true });
const pinned = {};

for (const peer of PEERS) {
  const keyPath = join(ROOT, ".keys", `${peer.name}.pem`);
  let privateKey;
  if (existsSync(keyPath)) {
    privateKey = createPrivateKey(readFileSync(keyPath, "utf8"));
  } else {
    const pair = generateKeyPairSync("ed25519");
    privateKey = pair.privateKey;
    writeFileSync(keyPath, privateKey.export({ type: "pkcs8", format: "pem" }), { mode: 0o600 });
    console.log(`generated new Ed25519 keypair for ${peer.name} (.keys/${peer.name}.pem, gitignored)`);
  }
  const publicKey = createPublicKey(privateKey);
  const rawPub = publicKey.export({ type: "spki", format: "der" }).subarray(-32);

  const networkPath = join(ROOT, peer.originDir, `${peer.name}.network.json`);
  const networkBytes = readFileSync(networkPath);
  const signature = sign(null, networkBytes, privateKey);

  const trust = {
    network: peer.name,
    algorithm: "Ed25519",
    public_key: b64url(rawPub),
    signature: b64url(signature),
    signed_file: `${peer.name}.network.json`,
    registry: {
      status: "local-trust",
      air: null,
      note: "NANDA/NandaIndex not connected yet; trust is anchored by the key pinned in the bazaar (plan D6-B).",
    },
  };
  const trustPath = join(ROOT, peer.originDir, `${peer.name}.trust.json`);
  writeFileSync(trustPath, JSON.stringify(trust, null, 2) + "\n");
  pinned[peer.name] = trust.public_key;
  console.log(`signed ${peer.originDir}/${peer.name}.network.json -> ${peer.name}.trust.json`);
}

const sitePath = join(ROOT, "networks/sites/concierge/site.js");
const site = readFileSync(sitePath, "utf8");
const block = Object.entries(pinned)
  .map(([name, key]) => `  ${JSON.stringify(name)}: ${JSON.stringify(key)},`)
  .join("\n");
const next = site.replace(
  /(\/\/ PINNED_KEYS_START\n)[\s\S]*?(\/\/ PINNED_KEYS_END)/,
  `$1${block}\n  $2`,
);
if (next === site && !site.includes(pinned.flights)) {
  console.error("PINNED_KEYS markers not found in site.js");
  process.exit(1);
}
writeFileSync(sitePath, next);
copyFileSync(sitePath, join(ROOT, "public/origin-a/site.js"));
console.log("pinned keys written to networks/sites/concierge/site.js and copied to public/origin-a/site.js");

// Sync bazaar CSS into the committed bundle (a full bundle rebuild via
// build-bundles.sh regenerates theme.css from the same source file).
const cssSource = readFileSync(join(ROOT, "networks/sites/concierge/theme.css"), "utf8");
const bundleCssPath = join(ROOT, "public/origin-a/theme.css");
const bundleCss = readFileSync(bundleCssPath, "utf8");
if (!bundleCss.includes(".bazaar{")) {
  writeFileSync(bundleCssPath, bundleCss + "\n" + cssSource);
  console.log("bazaar CSS appended to public/origin-a/theme.css");
}
