import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { performance } from "node:perf_hooks";

const BLOOD_BIN = process.env.BLOOD_BIN ?? "/tmp/blood-rd/blood";
const DIR = path.resolve(path.dirname(new URL(import.meta.url).pathname));
const OUT_BIN = "/tmp/blood-rd-fen-bench";
const ITERS = 200000;

const FENS = [
  "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1",
  "r1bqk2r/pppp1ppp/2n2n2/2b1p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 4 4",
  "r2q1rk1/ppp2ppp/2np1n2/2b1p3/4P3/2NP1N2/PPP2PPP/R1BQ1RK1 w - - 0 8",
  "8/5pk1/6p1/3P4/3K4/8/5PPP/8 b - - 0 40",
];

function scanFenScoreJs(fen) {
  let pieces = 0;
  let mat = 0;
  for (let i = 0; i < fen.length; i++) {
    const b = fen.charCodeAt(i);
    if (b === 32) break;
    if (b === 80) { pieces++; mat++; }
    else if (b === 112) { pieces++; mat--; }
    else if (b === 78 || b === 66) { pieces++; mat += 3; }
    else if (b === 110 || b === 98) { pieces++; mat -= 3; }
    else if (b === 82) { pieces++; mat += 5; }
    else if (b === 114) { pieces++; mat -= 5; }
    else if (b === 81) { pieces++; mat += 9; }
    else if (b === 113) { pieces++; mat -= 9; }
    else if (b === 75 || b === 107) { pieces++; }
  }
  return pieces * 1000 + mat + 500;
}

function runJsChecksum() {
  let sum = 0;
  for (let i = 0; i < ITERS; i++) {
    sum += scanFenScoreJs(FENS[i % 4]);
  }
  return sum;
}

const median = (arr) => {
  const s = [...arr].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
};

if (!fs.existsSync(BLOOD_BIN)) {
  console.log(`Blood binary not found at ${BLOOD_BIN}; skipping native comparison.`);
  process.exit(0);
}

// Build Blood binary once (release native; note wasm-ld missing for wasm32 target on this VM).
execFileSync(BLOOD_BIN, ["test"], { cwd: DIR, stdio: "inherit" });
const tBuild0 = performance.now();
execFileSync(BLOOD_BIN, ["build", "fen_bench.main", "-o", OUT_BIN], { cwd: DIR, stdio: "inherit" });
const buildMs = performance.now() - tBuild0;
const binBytes = fs.statSync(OUT_BIN).size;

const bloodRuns = [];
const jsRuns = [];
let bloodChecksum = "";
let jsChecksum = 0;
let errors = 0;

for (let r = 0; r < 5; r++) {
  const tb0 = performance.now();
  const out = execFileSync(OUT_BIN, [], { encoding: "utf8" }).trim();
  bloodRuns.push(performance.now() - tb0);
  bloodChecksum = out;

  const tj0 = performance.now();
  jsChecksum = runJsChecksum();
  jsRuns.push(performance.now() - tj0);

  if (Number(bloodChecksum) !== jsChecksum) errors++;
}

console.log(JSON.stringify({
  iters: ITERS,
  bloodVersion: execFileSync(BLOOD_BIN, ["--version"], { encoding: "utf8" }).trim(),
  bloodBinaryKiB: Number((binBytes / 1024).toFixed(1)),
  bloodBuildMs: Number(buildMs.toFixed(0)),
  checksumMatch: Number(bloodChecksum) === jsChecksum,
  bloodChecksum,
  jsChecksum,
  errors,
  bloodNativeMs: { median: Number(median(bloodRuns).toFixed(2)), range: [Number(Math.min(...bloodRuns).toFixed(2)), Number(Math.max(...bloodRuns).toFixed(2))] },
  nodeJsMs: { median: Number(median(jsRuns).toFixed(2)), range: [Number(Math.min(...jsRuns).toFixed(2)), Number(Math.max(...jsRuns).toFixed(2))] },
  note: "Includes subprocess spawn overhead for Blood native binary (~2ms); wasm32-unknown-unknown skipped because wasm-ld is not installed on this VM.",
}, null, 2));
