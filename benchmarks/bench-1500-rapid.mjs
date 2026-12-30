import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { performance } from "node:perf_hooks";
import { parsePgn, startingPosition } from "chessops/pgn";
import { parseSan } from "chessops/san";
import { makeFen } from "chessops/fen";

// Real ~1500 Rapid games benchmark (Ticket #10):
// Fixes the GM-game caveat (n=1 blunder) by comparing SF19 Lite fast Pass 1 (d12/250ms)
// against deeper SF19 Lite reference (d16/1200ms) on real 1350-1650 Lichess Rapid Arena games.

const FIXTURE = "/tmp/rapid_1500_slice.ndjson";
const winW = (cp) => 50 + 50 * (2 / (1 + Math.exp(-0.00368208 * cp)) - 1);
const moverWin = (cpWhite, color) => (color === "white" ? winW(cpWhite) : 100 - winW(cpWhite));

const games = fs.readFileSync(FIXTURE, "utf8").trim().split("\n").map((l) => JSON.parse(l));
const selectedGames = games.slice(0, 6);
const pairs = [];
for (const g of selectedGames) {
  const parsed = parsePgn(g.pgn)[0];
  const pos = startingPosition(parsed.headers).unwrap();
  const fens = [makeFen(pos.toSetup())];
  let node = parsed.moves;
  while (node.children.length > 0) {
    const mv = parseSan(pos, node.children[0].data.san);
    if (!mv) break;
    pos.play(mv);
    fens.push(makeFen(pos.toSetup()));
    node = node.children[0];
  }
  for (let ply = 2; ply < fens.length - 1; ply++) {
    pairs.push({
      id: `${g.id}#${ply}`,
      ratings: `${g.players.white.rating}v${g.players.black.rating}`,
      opening: g.opening?.name ?? "Unknown",
      color: ply % 2 === 0 ? "white" : "black",
      fenBefore: fens[ply],
      fenAfter: fens[ply + 1],
    });
  }
}

const uniqueFens = [...new Set(pairs.flatMap((p) => [p.fenBefore, p.fenAfter]))];

function runEngine(fens, depth, movetime) {
  return new Promise((resolve) => {
    const sfPath = path.resolve("node_modules/stockfish/bin/stockfish-19-lite-single.js");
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

const [fast, ref] = await Promise.all([
  runEngine(uniqueFens, 12, 250),
  runEngine(uniqueFens, 16, 1200),
]);

let winErrSum = 0, n = 0, within5 = 0;
let tp = 0, fp = 0, fn = 0, tn = 0, refBlunders = 0, refMistakes = 0;
for (const p of pairs) {
  const fb = fast.evals.get(p.fenBefore), fa = fast.evals.get(p.fenAfter);
  const rb = ref.evals.get(p.fenBefore), ra = ref.evals.get(p.fenAfter);
  if (fb == null || fa == null || rb == null || ra == null) continue;
  const fLoss = Math.max(0, moverWin(fb, p.color) - moverWin(fa, p.color));
  const rLoss = Math.max(0, moverWin(rb, p.color) - moverWin(ra, p.color));
  const err = Math.abs(fLoss - rLoss);
  winErrSum += err;
  if (err <= 5) within5++;
  n++;
  if (rLoss > 20) refBlunders++;
  else if (rLoss >= 10) refMistakes++;
  if (rLoss >= 10 && rLoss <= 20) continue; // exclude gray band matching bench-sf19
  const rBad = rLoss > 20;
  const fBad = fLoss >= 10;
  if (rBad && fBad) tp++;
  else if (!rBad && fBad) fp++;
  else if (rBad && !fBad) fn++;
  else tn++;
}

const med = (a) => { const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };
console.log(JSON.stringify({
  games: selectedGames.map((g) => ({ id: g.id, w: g.players.white.rating, b: g.players.black.rating, opening: g.opening?.name })),
  moveTransitions: n,
  uniqueFens: uniqueFens.length,
  fastInitMs: Number(fast.initMs.toFixed(1)),
  fastMedMs: Number(med(fast.times).toFixed(1)),
  fastMaxMs: Number(Math.max(...fast.times).toFixed(1)),
  fastErrors: fast.errors,
  refMedMs: Number(med(ref.times).toFixed(1)),
  refMaxMs: Number(Math.max(...ref.times).toFixed(1)),
  refErrors: ref.errors,
  winLossMaePct: Number((winErrSum / n).toFixed(2)),
  within5Pct: `${within5}/${n} (${((within5 / n) * 100).toFixed(1)}%)`,
  refBlundersOver20: refBlunders,
  refMistakes10to20: refMistakes,
  blunderConfusionExcludingGray: { tp, fp, fn, tn, recallPct: tp + fn ? Number(((tp / (tp + fn)) * 100).toFixed(1)) : null, precisionPct: tp + fp ? Number(((tp / (tp + fp)) * 100).toFixed(1)) : null },
}, null, 2));
