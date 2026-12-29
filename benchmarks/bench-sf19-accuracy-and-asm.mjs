import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { performance } from "node:perf_hooks";
import { parsePgn, startingPosition } from "chessops/pgn";
import { parseSan } from "chessops/san";
import { makeFen } from "chessops/fen";

// End-to-end accuracy & speed benchmark:
// Compares stockfish-19-lite-single.wasm (1.76 MiB) and stockfish-19-asm.js (3.01 MiB fallback)
// against Lichess's real server Stockfish analysis in /tmp/lichess_games.ndjson.

const winW = (cp) => 50 + 50 * (2 / (1 + Math.exp(-0.00368208 * cp)) - 1);
const moverWin = (cpWhite, color) => (color === "white" ? winW(cpWhite) : 100 - winW(cpWhite));

function lichessEvalToWhiteCp(ev) {
  if (ev.eval !== undefined) return ev.eval;
  if (ev.cp !== undefined) return ev.cp;
  if (ev.mate !== undefined) return ev.mate > 0 ? 10000 : -10000;
  return null;
}

const games = fs.readFileSync("/tmp/lichess_games.ndjson", "utf8")
  .trim().split("\n").map((l) => JSON.parse(l))
  .filter((g) => g.analysis && g.analysis.length >= 20);

// Collect ~60 real consecutive position pairs from 2 games (White + Black moves, including real blunders!)
const pairs = [];
for (const g of games.slice(0, 2)) {
  const parsed = parsePgn(g.pgn)[0];
  const pos = startingPosition(parsed.headers).unwrap();
  const fens = [makeFen(pos.toSetup())];
  let node = parsed.moves;
  while (node.children.length > 0) {
    pos.play(parseSan(pos, node.children[0].data.san));
    fens.push(makeFen(pos.toSetup()));
    node = node.children[0];
  }
  const limit = Math.min(g.analysis.length - 1, 36);
  for (let ply = 4; ply < limit; ply++) {
    const before = lichessEvalToWhiteCp(g.analysis[ply - 1]);
    const after = lichessEvalToWhiteCp(g.analysis[ply]);
    if (before === null || after === null) continue;
    const color = ply % 2 === 0 ? "white" : "black";
    const lichessLoss = Math.max(0, moverWin(before, color) - moverWin(after, color));
    pairs.push({
      id: `${g.id}#${ply}`,
      color,
      fenBefore: fens[ply],
      fenAfter: fens[ply + 1],
      lichessBeforeCpW: before,
      lichessAfterCpW: after,
      lichessLoss,
    });
  }
}

// Unique FENs to evaluate
const uniqueFens = [...new Set(pairs.flatMap((p) => [p.fenBefore, p.fenAfter]))];
console.log(`Loaded ${pairs.length} real move transitions (${uniqueFens.length} unique FENs) from ${games.slice(0,2).map(g=>g.id).join(", ")}`);

function runEngine(scriptFile, fens, depth, movetime) {
  return new Promise((resolve) => {
    const sfPath = path.resolve("node_modules/stockfish/bin", scriptFile);
    const proc = spawn(process.execPath, [sfPath], { stdio: ["pipe", "pipe", "pipe"] });
    let buf = "", wp = null, wr = null;
    proc.stdout.on("data", (c) => {
      buf += c.toString();
      const lines = buf.split(/\r?\n/); buf = lines.pop() ?? "";
      for (const l of lines) if (wp && wp(l)) { const r = wr; wp = null; wr = null; r(l); }
    });
    const send = (s) => proc.stdin.write(s + "\n");
    const wait = (pred) => new Promise((res) => { wp = pred; wr = res; });

    (async () => {
      const tInit0 = performance.now();
      send("uci"); await wait((l) => l === "uciok");
      send("isready"); await wait((l) => l === "readyok");
      const initMs = performance.now() - tInit0;

      const evals = new Map();
      const times = [];
      let errors = 0;
      for (const fen of fens) {
        const turn = fen.split(" ")[1] === "w" ? "white" : "black";
        const lines = [];
        const t0 = performance.now();
        send(`position fen ${fen}`);
        send(`go depth ${depth} movetime ${movetime}`);
        await wait((l) => { if (l.startsWith("info ")) lines.push(l); return l.startsWith("bestmove "); });
        times.push(performance.now() - t0);
        let cpStm = null, mateStm = null;
        for (const l of lines) {
          const cm = l.match(/\bscore cp (-?\d+)/);
          const mm = l.match(/\bscore mate (-?\d+)/);
          if (cm) { cpStm = +cm[1]; mateStm = null; }
          if (mm) { mateStm = +mm[1]; cpStm = null; }
        }
        if (cpStm === null && mateStm === null) { errors++; continue; }
        const rawWhite = mateStm !== null
          ? (mateStm > 0 ? 10000 : -10000) * (turn === "white" ? 1 : -1)
          : cpStm * (turn === "white" ? 1 : -1);
        evals.set(fen, rawWhite);
      }
      send("quit");
      proc.kill();
      resolve({ initMs, evals, times, errors });
    })();
  });
}

// 1. Compare SF19 Lite WASM (d12 movetime 250ms) vs Lichess Server Stockfish
console.log("\n=== 1. ACCURACY: stockfish-19-lite-single.wasm (d12 / 250ms) vs Lichess Server SF ===");
const sfLite = await runEngine("stockfish-19-lite-single.js", uniqueFens, 12, 250);
let winErrSum = 0, n = 0;
let tp = 0, fp = 0, fn = 0, tn = 0;
let allWinMatches = 0;
for (const p of pairs) {
  const bW = sfLite.evals.get(p.fenBefore);
  const aW = sfLite.evals.get(p.fenAfter);
  if (bW === undefined || aW === undefined) continue;
  const sfLoss = Math.max(0, moverWin(bW, p.color) - moverWin(aW, p.color));
  winErrSum += Math.abs(sfLoss - p.lichessLoss);
  n++;
  if (Math.abs(sfLoss - p.lichessLoss) <= 5.0) allWinMatches++;

  // Binary bad-move agreement excluding 10-20 gray band (per ACT-Eval §3.4)
  const truthBad = p.lichessLoss > 20 ? true : p.lichessLoss <= 10 ? false : null;
  if (truthBad !== null) {
    const predBad = sfLoss > 15; // midpoint threshold
    if (truthBad && predBad) tp++;
    else if (!truthBad && predBad) fp++;
    else if (truthBad && !predBad) fn++;
    else tn++;
  }
}
const prec = tp + fp ? tp / (tp + fp) : 1;
const rec = tp + fn ? tp / (tp + fn) : 1;
const f1 = prec + rec ? (2 * prec * rec) / (prec + rec) : 0;
const sortedTimes = [...sfLite.times].sort((a, b) => a - b);
console.log({
  init_ms: Number(sfLite.initMs.toFixed(1)),
  median_ms_per_fen: Number(sortedTimes[Math.floor(sortedTimes.length / 2)].toFixed(1)),
  max_ms_per_fen: Number(sortedTimes[sortedTimes.length - 1].toFixed(1)),
  errors: sfLite.errors,
  transitions_compared: n,
  win_pct_loss_mae: Number((winErrSum / n).toFixed(2)),
  within_5pct_win_rate: `${allWinMatches}/${n} (${((allWinMatches / n) * 100).toFixed(1)}%)`,
  bad_move_confusion: { tp, fp, fn, tn },
  bad_move_note: tp + fn === 0 ? "GM games had 0 >20% blunders in plies 4-35" : `F1=${(f1 * 100).toFixed(1)}%`,
});

// 2. Also compare stockfish-19-asm.js speed (6-position sample) vs lite-single.wasm
console.log("\n=== 2. SPEED: stockfish-19-asm.js (legacy fallback) vs stockfish-19-lite-single.wasm ===");
const miniFens = uniqueFens.slice(0, 6);
const sfAsm = await runEngine("stockfish-19-asm.js", miniFens, 10, 500);
const sfLite10 = await runEngine("stockfish-19-lite-single.js", miniFens, 10, 500);
const avg = (a) => a.reduce((x, y) => x + y, 0) / a.length;
console.log(`lite-single.wasm (d10/500ms): init=${sfLite10.initMs.toFixed(0)}ms  avg=${avg(sfLite10.times).toFixed(0)}ms/fen  errs=${sfLite10.errors}`);
console.log(`asm.js fallback  (d10/500ms): init=${sfAsm.initMs.toFixed(0)}ms  avg=${avg(sfAsm.times).toFixed(0)}ms/fen  errs=${sfAsm.errors}`);
console.log(`WASM speedup over asm.js: ${(avg(sfAsm.times) / avg(sfLite10.times)).toFixed(1)}x faster`);
