#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, "../../..");
const BENCH_DIR = path.join(REPO_ROOT, "benchmarks");
const DEFAULT_EVIDENCE_ROOT = path.join(os.homedir(), ".cache", "chess-coach-verify");
const FIXTURE_GAMES = "/tmp/lichess_games.ndjson";

const BENCH_TARGETS = {
  pgn: { script: "bench-pgn-parsers.mjs", needsFixture: false },
  sf19: { script: "bench-stockfish-wasm.mjs", needsFixture: false },
  "sf19-accuracy": { script: "bench-sf19-accuracy-and-asm.mjs", needsFixture: true },
  "worker-bundle": { script: "bench-worker-bundle-and-cpu.mjs", needsFixture: false },
  verifier: { script: "bench-verifier-eval.mjs", needsFixture: false },
  motifs: { script: "bench-motifs-and-personalization.mjs", needsFixture: true },
};

function printHelp() {
  console.log(`control-chess-coach — verification CLI for chess-coach (current surface: domain + benchmarks)

Usage:
  node .agents/skills/verify-chess-coach/control-chess-coach.mjs <command> [options]

Commands:
  doctor                          Read-only health check (Node, deps, WASM, fixtures, domain files)
  check-domain [--out <dir>]      Compile src/domain/*.ts with esbuild and assert 0 runtime bytes
  run-bench <target> [--out <dir>] Run one benchmark (${Object.keys(BENCH_TARGETS).join(" | ")})
  verify-evidence <dir>           Verify saved proof JSON/log exist and exited 0
  cleanup [--scratch <dir>]       Remove transient /tmp/chess-coach-verify-* dirs (keeps evidence)
  --help                          Show this help text

Evidence defaults to ~/.cache/chess-coach-verify/<timestamp>-<cmd>/.`);
}

function makeEvidenceDir(cmd, outArg) {
  if (outArg) {
    fs.mkdirSync(outArg, { recursive: true });
    return path.resolve(outArg);
  }
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const dir = path.join(DEFAULT_EVIDENCE_ROOT, `${stamp}-${cmd}`);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function parseFlag(args, flag) {
  const idx = args.indexOf(flag);
  if (idx === -1) return null;
  const val = args[idx + 1];
  if (!val) {
    console.error(`Missing value after ${flag}. Run with --help for usage.`);
    process.exit(2);
  }
  return val;
}

function cmdDoctor() {
  const nodeMajor = Number(process.versions.node.split(".")[0]);
  const wasmPath = path.join(BENCH_DIR, "node_modules/stockfish/bin/stockfish-19-lite-single.wasm");
  const esbuildPath = path.join(BENCH_DIR, "node_modules/.bin/esbuild");
  const domainTypes = path.join(REPO_ROOT, "src/domain/types.ts");
  const domainContracts = path.join(REPO_ROOT, "src/domain/contracts.ts");

  const wasmBytes = fs.existsSync(wasmPath) ? fs.statSync(wasmPath).size : 0;
  const checks = [
    { name: "node_version", ok: nodeMajor >= 20, detail: `v${process.versions.node} (need >=20)` },
    { name: "benchmarks_node_modules", ok: fs.existsSync(path.join(BENCH_DIR, "node_modules")), detail: path.join(BENCH_DIR, "node_modules") },
    { name: "esbuild_binary", ok: fs.existsSync(esbuildPath), detail: esbuildPath },
    { name: "sf19_lite_wasm_under_25mib", ok: wasmBytes > 0 && wasmBytes < 25 * 1024 * 1024, detail: wasmBytes ? `${(wasmBytes / (1024 * 1024)).toFixed(2)} MiB` : "missing" },
    { name: "domain_types", ok: fs.existsSync(domainTypes), detail: domainTypes },
    { name: "domain_contracts", ok: fs.existsSync(domainContracts), detail: domainContracts },
    { name: "lichess_games_fixture_optional", ok: true, detail: fs.existsSync(FIXTURE_GAMES) ? `present (${FIXTURE_GAMES})` : `absent (needed only for sf19-accuracy, motifs)` },
    { name: "web_app_scaffold", ok: true, detail: fs.existsSync(path.join(REPO_ROOT, "package.json")) ? "present" : "not yet scaffolded (Ticket #2)" },
  ];

  const allOk = checks.every((c) => c.ok);
  console.log(JSON.stringify({ ok: allOk, repoRoot: REPO_ROOT, checks }, null, 2));
  if (!allOk) {
    console.error("Doctor failed. Run `npm install` in benchmarks/ or check missing files above.");
    process.exit(1);
  }
}

function cmdCheckDomain(args) {
  const outArg = parseFlag(args, "--out");
  const evidenceDir = makeEvidenceDir("check-domain", outArg);
  const scratchDir = fs.mkdtempSync(path.join(os.tmpdir(), "chess-coach-verify-domain-"));
  const esbuildPath = path.join(BENCH_DIR, "node_modules/.bin/esbuild");
  const files = ["src/domain/types.ts", "src/domain/contracts.ts"];

  const start = Date.now();
  const res = spawnSync(
    esbuildPath,
    [...files, "--format=esm", `--outdir=${scratchDir}`, "--log-level=warning"],
    { cwd: REPO_ROOT, encoding: "utf8" },
  );
  const durationMs = Date.now() - start;

  const outputs = {};
  if (res.status === 0) {
    for (const f of ["types.js", "contracts.js"]) {
      const p = path.join(scratchDir, f);
      outputs[f] = fs.existsSync(p) ? fs.statSync(p).size : -1;
    }
  }

  const zeroRuntime = res.status === 0 && Object.values(outputs).every((b) => b === 0);
  const hasTsc = fs.existsSync(path.join(REPO_ROOT, "node_modules/.bin/tsc"));
  const proof = {
    command: "check-domain",
    ok: zeroRuntime,
    exitCode: zeroRuntime ? 0 : res.status || 1,
    durationMs,
    timestamp: new Date().toISOString(),
    outputs,
    tscChecked: hasTsc,
    note: hasTsc ? "tsc available" : "esbuild syntax check only; full tsc --noEmit lands in Ticket #2",
    scratchDir,
  };

  fs.writeFileSync(path.join(evidenceDir, "stdout.log"), res.stdout || "");
  fs.writeFileSync(path.join(evidenceDir, "stderr.log"), res.stderr || "");
  fs.writeFileSync(path.join(evidenceDir, "proof.json"), JSON.stringify(proof, null, 2));
  console.log(JSON.stringify({ evidenceDir, ...proof }, null, 2));
  if (!zeroRuntime) process.exit(1);
}

function cmdRunBench(args) {
  const target = args.find((a) => !a.startsWith("--"));
  if (!target || !BENCH_TARGETS[target]) {
    console.error(`Unknown bench target "${target ?? ""}". Valid targets: ${Object.keys(BENCH_TARGETS).join(", ")}`);
    process.exit(2);
  }
  const spec = BENCH_TARGETS[target];
  if (spec.needsFixture && !fs.existsSync(FIXTURE_GAMES)) {
    console.error(`Target "${target}" requires ${FIXTURE_GAMES}. Fetch real Lichess NDJSON games first or pick another target.`);
    process.exit(2);
  }

  const outArg = parseFlag(args, "--out");
  const evidenceDir = makeEvidenceDir(`bench-${target}`, outArg);
  const start = Date.now();
  const res = spawnSync(process.execPath, [spec.script], {
    cwd: BENCH_DIR,
    encoding: "utf8",
    timeout: 120000,
  });
  const durationMs = Date.now() - start;

  const proof = {
    command: `run-bench ${target}`,
    script: spec.script,
    ok: res.status === 0,
    exitCode: res.status ?? 1,
    durationMs,
    timestamp: new Date().toISOString(),
    nodeVersion: process.version,
  };

  fs.writeFileSync(path.join(evidenceDir, "stdout.log"), res.stdout || "");
  fs.writeFileSync(path.join(evidenceDir, "stderr.log"), res.stderr || "");
  fs.writeFileSync(path.join(evidenceDir, "proof.json"), JSON.stringify(proof, null, 2));
  console.log(JSON.stringify({ evidenceDir, ...proof }, null, 2));
  if (res.status !== 0) {
    process.stderr.write(res.stderr || "");
    process.exit(res.status ?? 1);
  }
}

function cmdVerifyEvidence(args) {
  const dir = args[0];
  if (!dir) {
    console.error("Usage: verify-evidence <evidence-dir>");
    process.exit(2);
  }
  const proofPath = path.join(dir, "proof.json");
  const stdoutPath = path.join(dir, "stdout.log");
  if (!fs.existsSync(proofPath) || !fs.existsSync(stdoutPath)) {
    console.error(`Missing proof.json or stdout.log in ${dir}`);
    process.exit(1);
  }
  const proof = JSON.parse(fs.readFileSync(proofPath, "utf8"));
  const ok = proof.ok === true && proof.exitCode === 0;
  console.log(JSON.stringify({ ok, dir, proof }, null, 2));
  if (!ok) process.exit(1);
}

function cmdCleanup(args) {
  const customScratch = parseFlag(args, "--scratch");
  const removed = [];
  if (customScratch) {
    const resolved = path.resolve(customScratch);
    if (!resolved.startsWith(path.join(os.tmpdir(), "chess-coach-verify-"))) {
      console.error(`Refusing to delete ${resolved}: only /tmp/chess-coach-verify-* scratch dirs are cleaned.`);
      process.exit(2);
    }
    if (fs.existsSync(resolved)) {
      fs.rmSync(resolved, { recursive: true, force: true });
      removed.push(resolved);
    }
  } else {
    for (const entry of fs.readdirSync(os.tmpdir())) {
      if (entry.startsWith("chess-coach-verify-")) {
        const full = path.join(os.tmpdir(), entry);
        fs.rmSync(full, { recursive: true, force: true });
        removed.push(full);
      }
    }
  }
  console.log(JSON.stringify({ ok: true, removed, evidenceRootPreserved: DEFAULT_EVIDENCE_ROOT }, null, 2));
}

const [, , cmd, ...rest] = process.argv;
switch (cmd) {
  case "doctor":
    cmdDoctor();
    break;
  case "check-domain":
    cmdCheckDomain(rest);
    break;
  case "run-bench":
    cmdRunBench(rest);
    break;
  case "verify-evidence":
    cmdVerifyEvidence(rest);
    break;
  case "cleanup":
    cmdCleanup(rest);
    break;
  case "--help":
  case "-h":
  case undefined:
    printHelp();
    break;
  default:
    console.error(`Unknown command "${cmd}". Run with --help for valid commands.`);
    process.exit(2);
}
