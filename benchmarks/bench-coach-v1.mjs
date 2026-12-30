#!/usr/bin/env node
/**
 * Chess Coach v1 Benchmark Suite (reproducible, zero-LLM local measurements + modeled pricing).
 *
 * Compares:
 * 1. Exact lila parity vs real Lichess server-analyzed games (accuracy, ACPL, judgments)
 * 2. Token & Neuron economics: Verbose JSON + 5-round Tool Agent vs Compact Fact DSL One-Shot vs Hybrid
 *    across Gemma 4 26B A4B (Workers AI floor), Gemma 4 31B (BYO AI Studio), and Gemini 3.5 Flash Lite
 * 3. Deterministic VerifiedFact coverage & replay soundness (0 unverifiable facts target)
 * 4. 100-case adversarial Claim Verifier catch rate & clean false-reject rate
 * 5. Stockfish 19 Lite WASM hang-regression check (stockfish.js#124 FEN with go nodes + watchdog)
 *
 * Run: node benchmarks/bench-coach-v1.mjs
 */
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { build } from "esbuild";

const ROOT = path.resolve(import.meta.dirname, "..");
const TMP_OUT = "/tmp/chess-coach-bench-bundle.mjs";

await build({
  entryPoints: [path.join(ROOT, "benchmarks/bench-coach-entry.ts")],
  bundle: true,
  platform: "node",
  format: "esm",
  outfile: TMP_OUT,
  logLevel: "silent",
});

const mod = await import(`${TMP_OUT}?t=${Date.now()}`);

function testSf19HangRegression() {
  const sfJs = path.join(ROOT, "node_modules/stockfish/bin/stockfish-19-lite-single.js");
  if (!fs.existsSync(sfJs)) {
    return { status: "skipped", reason: "stockfish-19-lite-single.js not found" };
  }
  const hangFen = "3r3k/pbq1rpp1/1p2pNnp/2p1P2Q/2BP2R1/2P4R/P4PPP/6K1 b - - 3 24";
  return new Promise((resolve) => {
    const start = performance.now();
    const child = spawn(process.execPath, [sfJs], { stdio: ["pipe", "pipe", "pipe"] });
    let bestmove = null;
    let maxDepth = 0;
    let done = false;
    let buf = "";

    const finish = (timedOut) => {
      if (done) return;
      done = true;
      clearTimeout(soft);
      clearTimeout(hard);
      try { child.kill("SIGKILL"); } catch {}
      resolve({
        status: timedOut ? "watchdog_killed" : "ok",
        fen: hangFen,
        command: "go nodes 60000",
        bestmove,
        depth: maxDepth,
        elapsedMs: Math.round(performance.now() - start),
      });
    };

    const soft = setTimeout(() => child.stdin.write("stop\n"), 4000);
    const hard = setTimeout(() => finish(true), 8000);

    child.stdout.on("data", (chunk) => {
      buf += chunk.toString();
      const lines = buf.split("\n");
      buf = lines.pop() ?? "";
      for (const line of lines) {
        if (line.includes("uciok")) {
          child.stdin.write("setoption name Hash value 16\nsetoption name UCI_ShowWDL value true\nisready\n");
        } else if (line.includes("readyok")) {
          child.stdin.write(`position fen ${hangFen}\ngo nodes 60000\n`);
        } else if (line.startsWith("info ") && line.includes(" depth ")) {
          const m = line.match(/\bdepth (\d+)/);
          if (m) maxDepth = Math.max(maxDepth, Number(m[1]));
        } else if (line.startsWith("bestmove ")) {
          bestmove = line.trim().split(/\s+/)[1] ?? null;
          finish(false);
        }
      }
    });
    child.on("error", () => finish(true));
    child.stdin.write("uci\n");
  });
}

const corpusFiles = ["/tmp/eric_analyzed.ndjson", "/tmp/thibault_analyzed.ndjson", "/tmp/u1700_rapid_raw.ndjson"];
const results = await mod.runBench(corpusFiles);
const sf19Hang = await testSf19HangRegression();
const finalReport = { ...results, sf19HangRegression: sf19Hang };
console.log(JSON.stringify(finalReport, null, 2));
