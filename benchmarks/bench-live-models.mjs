#!/usr/bin/env node
/**
 * Live model benchmark against real Compact Fact DSL prompts from Lichess-analyzed games.
 * Injects secrets via Infisical (NEVER prints secrets!):
 *   bash scripts/with-infisical.sh -- node benchmarks/bench-live-models.mjs
 *
 * Tests:
 * - Google AI Studio: gemma-4-31b-it, gemma-4-26b-a4b-it, gemini-3.5-flash-lite
 *   (uses google_ai_studio_api_key or GOOGLE_AI_STUDIO_API_KEY)
 * - Cloudflare Workers AI: @cf/google/gemma-4-26b-a4b-it (+ optional @cf/zai-org/glm-4.7-flash)
 *   (uses CLOUDFLARE_API_TOKEN / cloudflare_api_token & CLOUDFLARE_ACCOUNT_ID / cloudflare_account_id)
 *
 * Measures REAL: latency ms, input/output tokens, JSON validity, 7-gate Claim Verifier 1st-pass rate,
 * repair rate, fallback rate, and Workers AI Neuron cost (published Dec 2026 rates).
 */
import fs from "node:fs";
import path from "node:path";
import { build } from "esbuild";

const ROOT = path.resolve(import.meta.dirname, "..");
const TMP_OUT = "/tmp/chess-coach-live-bench-bundle.mjs";

await build({
  entryPoints: [path.join(ROOT, "benchmarks/bench-live-entry.ts")],
  bundle: true,
  platform: "node",
  format: "esm",
  outfile: TMP_OUT,
  logLevel: "silent",
});

const mod = await import(`${TMP_OUT}?t=${Date.now()}`);

function envAny(...names) {
  for (const n of names) {
    const v = process.env[n];
    if (typeof v === "string" && v.trim()) return v.trim();
  }
  return null;
}

const googleKey = envAny("google_ai_studio_api_key", "GOOGLE_AI_STUDIO_API_KEY", "GEMINI_API_KEY");
const cfToken = envAny("CLOUDFLARE_API_TOKEN", "cloudflare_api_token");
const cfAccount = envAny("CLOUDFLARE_ACCOUNT_ID", "cloudflare_account_id");

const report = await mod.runLiveBench({
  corpusFiles: ["/tmp/eric_analyzed.ndjson", "/tmp/thibault_analyzed.ndjson"],
  maxGames: 4,
  googleKey,
  cfToken,
  cfAccount,
});

console.log(JSON.stringify(report, null, 2));
