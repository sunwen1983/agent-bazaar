#!/usr/bin/env node
// Serve the three origin bundles locally on separate ports with CORS,
// mirroring the Cloudflare Pages deployment (which enforces _headers).
//   origin A (bazaar)        http://127.0.0.1:8101
//   origin B (flights)       http://127.0.0.1:8102
//   origin C (stays + guide) http://127.0.0.1:8103
// The concierge site.js detects a localhost host and points peer URLs at
// these ports, so the full consent -> verify -> team-up flow runs locally.
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { dirname, extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const ORIGINS = [
  { dir: "public/origin-a", port: 8101, label: "bazaar (concierge)" },
  { dir: "public/origin-b", port: 8102, label: "flights peer" },
  { dir: "public/origin-c", port: 8103, label: "stays + local-guide peer" },
];
const TYPES = {
  ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript",
  ".css": "text/css", ".json": "application/json", ".svg": "image/svg+xml",
};

for (const { dir, port, label } of ORIGINS) {
  const base = join(ROOT, dir);
  createServer(async (req, res) => {
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Methods", "GET, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "accept, content-type");
    if (req.method === "OPTIONS") { res.writeHead(204); res.end(); return; }
    const path = normalize(decodeURIComponent(new URL(req.url, "http://x").pathname));
    const file = join(base, path === "/" ? "index.html" : path);
    if (!file.startsWith(base)) { res.writeHead(403); res.end(); return; }
    try {
      const body = await readFile(file);
      res.writeHead(200, { "Content-Type": TYPES[extname(file)] || "application/octet-stream" });
      res.end(body);
    } catch {
      res.writeHead(404); res.end("not found");
    }
  }).listen(port, "127.0.0.1", () => console.log(`${label}: http://127.0.0.1:${port}`));
}
