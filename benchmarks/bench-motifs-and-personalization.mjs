import fs from "node:fs";
import { performance } from "node:perf_hooks";
import { parsePgn, startingPosition } from "chessops/pgn";
import { parseSan } from "chessops/san";
import { makeFen } from "chessops/fen";
import { attacks, between, pawnAttacks } from "chessops/attacks";
import { SquareSet } from "chessops/squareSet";
import { fsrs, createEmptyCard, Rating } from "ts-fsrs";

// 1. Prototype BinProp-style executable deterministic motif detectors using chessops/attacks
//    Returns true/false + concrete evidence squares (zero LLM involved!).
const PIECE_VALUE = { pawn: 1, knight: 3, bishop: 3, rook: 5, queen: 9, king: 0 };

function extractMotifs(pos) {
  const b = pos.board;
  const turn = pos.turn;
  const opp = turn === "white" ? "black" : "white";
  const occ = b.occupied;

  // Compute attack maps once
  const myAttacked = new Set();
  const oppAttacked = new Set();
  const hangingOpp = [];
  const hangingMine = [];
  const myAttackCount = new Int8Array(64);
  const oppAttackCount = new Int8Array(64);

  for (const sq of occ) {
    const p = b.get(sq);
    if (!p) continue;
    const set = p.role === "pawn"
      ? pawnAttacks(p.color, sq)
      : attacks(p, sq, occ);
    for (const target of set) {
      if (p.color === turn) {
        myAttacked.add(target);
        myAttackCount[target]++;
      } else {
        oppAttacked.add(target);
        oppAttackCount[target]++;
      }
    }
  }

  // Hanging non-king pieces
  for (const sq of b[opp]) {
    const p = b.get(sq);
    if (!p || p.role === "king") continue;
    if (myAttackCount[sq] > 0 && oppAttackCount[sq] === 0) hangingOpp.push({ sq, role: p.role });
  }
  for (const sq of b[turn]) {
    const p = b.get(sq);
    if (!p || p.role === "king") continue;
    if (oppAttackCount[sq] > 0 && myAttackCount[sq] === 0) hangingMine.push({ sq, role: p.role });
  }

  // Bishop pair
  const myBishops = (b[turn].intersect(b.bishop)).size();
  const oppBishops = (b[opp].intersect(b.bishop)).size();

  // Open & half-open files
  const openFiles = [];
  for (let file = 0; file < 8; file++) {
    const fileMask = SquareSet.fromFile(file);
    if (fileMask.intersect(b.pawn).isEmpty()) openFiles.push("abcdefgh"[file]);
  }

  // Isolated pawns (side to move)
  const myPawns = b[turn].intersect(b.pawn);
  let isolatedMine = 0;
  for (const sq of myPawns) {
    const file = sq & 7;
    let adj = SquareSet.empty();
    if (file > 0) adj = adj.union(SquareSet.fromFile(file - 1));
    if (file < 7) adj = adj.union(SquareSet.fromFile(file + 1));
    if (adj.intersect(myPawns).isEmpty()) isolatedMine++;
  }

  // Passed pawns (side to move)
  const oppPawns = b[opp].intersect(b.pawn);
  let passedMine = 0;
  for (const sq of myPawns) {
    const file = sq & 7;
    const rank = sq >> 3;
    let span = SquareSet.fromFile(file);
    if (file > 0) span = span.union(SquareSet.fromFile(file - 1));
    if (file < 7) span = span.union(SquareSet.fromFile(file + 1));
    const ahead = [...span.intersect(oppPawns)].some((osq) => turn === "white" ? (osq >> 3) > rank : (osq >> 3) < rank);
    if (!ahead) passedMine++;
  }

  // Material balance (side to move minus opponent)
  let mat = 0;
  for (const sq of occ) {
    const p = b.get(sq);
    if (!p) continue;
    mat += (p.color === turn ? 1 : -1) * PIECE_VALUE[p.role];
  }

  // Center control (d4, e4, d5, e5 = 27, 28, 35, 36)
  const centerSqs = [27, 28, 35, 36];
  const centerBalance = centerSqs.reduce((acc, s) => acc + myAttackCount[s] - oppAttackCount[s], 0);

  // King safety: uncastled king in center after move 1 (e1=4, e8=60)
  const myKingSq = b.kingOf(turn);
  const kingInCenter = myKingSq !== undefined && ((myKingSq & 7) >= 3 && (myKingSq & 7) <= 5);

  return {
    inCheck: pos.isCheck(),
    materialDelta: mat,
    hasBishopPair: myBishops >= 2 && oppBishops < 2,
    hangingOppCount: hangingOpp.length,
    hangingMineCount: hangingMine.length,
    openFiles,
    isolatedPawns: isolatedMine,
    passedPawns: passedMine,
    centerAttackBalance: centerBalance,
    kingInCenter,
    // Example boolean motif check for BinProp nearby-negative contrast
    doubleAttackOnHighValue: (() => {
      for (const sq of b[turn]) {
        const p = b.get(sq);
        if (!p || p.role === "king") continue;
        const hits = p.role === "pawn" ? pawnAttacks(turn, sq) : attacks(p, sq, occ);
        const valuable = [...hits.intersect(b[opp])].filter((t) => {
          const tp = b.get(t);
          return tp && (tp.role === "king" || tp.role === "queen" || tp.role === "rook" || (oppAttackCount[t] === 0 && PIECE_VALUE[tp.role] >= 3));
        });
        if (valuable.length >= 2) return true;
      }
      return false;
    })(),
  };
}

// Run motif extractor across ALL plies of the 5 real Lichess games
const games = fs.readFileSync("/tmp/lichess_games.ndjson", "utf8").trim().split("\n").map((l) => JSON.parse(l));
const allPositions = [];
for (const g of games) {
  const parsed = parsePgn(g.pgn)[0];
  const pos = startingPosition(parsed.headers).unwrap();
  let node = parsed.moves;
  while (node.children.length > 0) {
    pos.play(parseSan(pos, node.children[0].data.san));
    allPositions.push(pos.clone());
    node = node.children[0];
  }
}

const tMotif0 = performance.now();
let motifCounts = { inCheck: 0, hangingOpp: 0, hangingMine: 0, bishopPair: 0, isolated: 0, passed: 0, forkLike: 0 };
for (const p of allPositions) {
  const m = extractMotifs(p);
  if (m.inCheck) motifCounts.inCheck++;
  if (m.hangingOppCount > 0) motifCounts.hangingOpp++;
  if (m.hangingMineCount > 0) motifCounts.hangingMine++;
  if (m.hasBishopPair) motifCounts.bishopPair++;
  if (m.isolatedPawns > 0) motifCounts.isolated++;
  if (m.passedPawns > 0) motifCounts.passed++;
  if (m.doubleAttackOnHighValue) motifCounts.forkLike++;
}
const motifMs = performance.now() - tMotif0;
console.log(`=== 1. BINPROP-STYLE MOTIF EXTRACTOR (${allPositions.length} real game plies) ===`);
console.log(`Total: ${motifMs.toFixed(2)}ms  per-position: ${((motifMs * 1000) / allPositions.length).toFixed(1)}µs`);
console.log("Motif prevalence across 5 real games:", motifCounts);

// 2. Prototype Personalization Engine:
//    Transposition DAG (4-field legal-EP FEN) + Reach * ΔWin% ranking + FSRS-6 auto-credit + Strength/Weakness profiler
const tPers0 = performance.now();
const REPERTOIRE_PGN = `[Event "Sample White Repertoire"]
1. b4 g6 2. Bb2 Nf6 3. e3 Bg7 4. c4 O-O 5. Nf3 d6 6. d4
(1. d4 d5 2. c4 e6 3. Nc3 Nf6 4. Nf3 Be7)
(1. e4 e5 2. Nc3 Nf6 3. f4 d5 4. fxe5 Nxe4 5. Nf3)
*`;
const rep = new Map();
const winW = (cp) => 50 + 50 * (2 / (1 + Math.exp(-0.00368208 * cp)) - 1);
const moverWin = (cpW, c) => (c === "white" ? winW(cpW) : 100 - winW(cpW));

// Index repertoire with transposition DAG nodes
const addLine = (sanList, reachProb, note) => {
  const pos = startingPosition(new Map()).unwrap();
  for (let i = 0; i < sanList.length; i++) {
    const key = makeFen(pos.toSetup(), { epd: true });
    if (!rep.has(key)) rep.set(key, { expectedSan: sanList[i], reachProb, note });
    pos.play(parseSan(pos, sanList[i]));
  }
};
addLine(["b4", "g6", "Bb2", "Nf6", "e3", "Bg7", "c4", "O-O", "Nf3", "d6", "d4"], 0.08, "Polish vs KID: clamp d5, develop Bf1-e2");
addLine(["d4", "d5", "c4", "e6", "Nc3", "Nf6", "Nf3", "Be7"], 0.14, "QGD: maintain central tension");
addLine(["e4", "e5", "Nc3", "Nf6", "f4", "d5", "fxe5", "Nxe4", "Nf3"], 0.11, "Vienna Gambit main line: fight for f-file");
// Transposed entry reaching exact same QGD position via 1.c4 e6 2.Nc3 Nf6 3.d4 d5
const qgdTransposed = startingPosition(new Map()).unwrap();
for (const s of ["c4", "e6", "Nc3", "Nf6", "d4", "d5"]) qgdTransposed.play(parseSan(qgdTransposed, s));
const transposedHit = rep.has(makeFen(qgdTransposed.toSetup(), { epd: true }));

// Walk the 5 real games, infer player rating band silently, credit live moves in FSRS-6,
// track phase accuracy & recurring motif leaks
const scheduler = fsrs();
const fsrsCards = new Map();
const deviations = [];
const motifLeaks = { hangingMine: 0, isolatedPawns: 0, kingInCenter: 0, earlyOpeningLoss: 0, middlegameLoss: 0, endgameLoss: 0 };
const ratings = [];

for (const g of games) {
  const isWhite = g.players.white.user?.id === "drnykterstein";
  const myColor = isWhite ? "white" : "black";
  ratings.push(isWhite ? g.players.white.rating : g.players.black.rating);
  const parsed = parsePgn(g.pgn)[0];
  const pos = startingPosition(parsed.headers).unwrap();
  let node = parsed.moves;
  let ply = 0;
  let foundDev = false;
  while (node.children.length > 0) {
    const san = node.children[0].data.san;
    const turn = pos.turn;
    const key = makeFen(pos.toSetup(), { epd: true });
    const entry = rep.get(key);
    const evBObj = g.analysis?.[ply - 1];
    const evAObj = g.analysis?.[ply];
    const toCp = (o) => o?.eval ?? o?.cp ?? (o?.mate !== undefined ? (o.mate > 0 ? 10000 : -10000) : undefined);
    const evBefore = toCp(evBObj);
    const evAfter = toCp(evAObj);
    const loss = (evBefore !== undefined && evAfter !== undefined)
      ? Math.max(0, moverWin(evBefore, turn) - moverWin(evAfter, turn))
      : 0;

    if (entry && !foundDev) {
      if (!fsrsCards.has(key)) fsrsCards.set(key, createEmptyCard(new Date()));
      if (san === entry.expectedSan) {
        if (turn === myColor) {
          fsrsCards.set(key, scheduler.repeat(fsrsCards.get(key), new Date())[Rating.Good].card);
        }
      } else {
        foundDev = true;
        const actor = turn === myColor ? "player" : "opponent";
        if (turn === myColor) {
          fsrsCards.set(key, scheduler.repeat(fsrsCards.get(key), new Date())[Rating.Again].card);
        }
        deviations.push({
          game: g.id,
          ply: ply + 1,
          actor,
          played: san,
          expected: entry.expectedSan,
          winPctLoss: Number(loss.toFixed(1)),
          priorityScore: Number((entry.reachProb * Math.max(loss, 5)).toFixed(2)),
          note: entry.note,
        });
      }
    }

    if (turn === myColor && loss > 10) {
      const m = extractMotifs(pos);
      if (ply < 16) motifLeaks.earlyOpeningLoss++;
      else if (ply < 50) motifLeaks.middlegameLoss++;
      else motifLeaks.endgameLoss++;
      if (m.hangingMineCount > 0) motifLeaks.hangingMine++;
      if (m.isolatedPawns > 0) motifLeaks.isolatedPawns++;
      if (m.kingInCenter && ply >= 14) motifLeaks.kingInCenter++;
    }

    pos.play(parseSan(pos, san));
    node = node.children[0];
    ply++;
  }
}

deviations.sort((a, b) => b.priorityScore - a.priorityScore);
ratings.sort((a, b) => a - b);
const inferredBand = ratings[Math.floor(ratings.length / 2)];
const persMs = performance.now() - tPers0;

console.log(`\n=== 2. PERSONALIZATION ENGINE (5 real games, transposition DAG + FSRS-6 + Leaks) ===`);
console.log(`Total pipeline CPU time (5 games): ${persMs.toFixed(2)}ms (${(persMs / games.length).toFixed(2)}ms/game avg vs 10ms Workers Free cap)`);
console.log(`Transposition hit (QGD via 1.c4 e6 2.Nc3 Nf6 3.d4 d5): ${transposedHit}`);
console.log(`Silently inferred rating median (hidden in Zen Mode): ${inferredBand}`);
console.log(`FSRS-6 cards auto-updated from live games: ${fsrsCards.size}`);
console.log(`Top prioritized deviations (P_reach * ΔWin%):`, deviations.slice(0, 5));
console.log(`Personalized mistake/weakness buckets (loss > 10%):`, motifLeaks);
