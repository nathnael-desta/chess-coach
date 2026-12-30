import { attacks, pawnAttacks } from "chessops/attacks";
import { Chess } from "chessops/chess";
import { parseFen } from "chessops/fen";
import { SquareSet } from "chessops/squareSet";
import type { BoardMotifs, ValidatedFen } from "./types.js";

const PIECE_VALUE = {
  pawn: 1,
  knight: 3,
  bishop: 3,
  rook: 5,
  queen: 9,
  king: 0,
} as const;

export function extractMotifs(fen: ValidatedFen): BoardMotifs {
  const setup = parseFen(fen).unwrap();
  const pos = Chess.fromSetup(setup).unwrap();
  const b = pos.board;
  const turn = pos.turn;
  const opp = turn === "white" ? "black" : "white";
  const occ = b.occupied;

  const myAttackCount = new Int8Array(64);
  const oppAttackCount = new Int8Array(64);

  for (const sq of occ) {
    const p = b.get(sq);
    if (!p) continue;
    const set = p.role === "pawn" ? pawnAttacks(p.color, sq) : attacks(p, sq, occ);
    for (const target of set) {
      if (p.color === turn) myAttackCount[target] = (myAttackCount[target] ?? 0) + 1;
      else oppAttackCount[target] = (oppAttackCount[target] ?? 0) + 1;
    }
  }

  let hangingOppCount = 0;
  for (const sq of b[opp]) {
    const p = b.get(sq);
    if (!p || p.role === "king") continue;
    if ((myAttackCount[sq] ?? 0) > 0 && (oppAttackCount[sq] ?? 0) === 0) hangingOppCount++;
  }

  let hangingMineCount = 0;
  for (const sq of b[turn]) {
    const p = b.get(sq);
    if (!p || p.role === "king") continue;
    if ((oppAttackCount[sq] ?? 0) > 0 && (myAttackCount[sq] ?? 0) === 0) hangingMineCount++;
  }

  const myBishops = b[turn].intersect(b.bishop).size();
  const oppBishops = b[opp].intersect(b.bishop).size();

  const openFiles: string[] = [];
  for (let file = 0; file < 8; file++) {
    if (SquareSet.fromFile(file).intersect(b.pawn).isEmpty()) {
      const ch = "abcdefgh"[file];
      if (ch) openFiles.push(ch);
    }
  }

  const myPawns = b[turn].intersect(b.pawn);
  const oppPawns = b[opp].intersect(b.pawn);
  let isolatedPawns = 0;
  let passedPawns = 0;

  for (const sq of myPawns) {
    const file = sq & 7;
    const rank = sq >> 3;
    let adj = SquareSet.empty();
    if (file > 0) adj = adj.union(SquareSet.fromFile(file - 1));
    if (file < 7) adj = adj.union(SquareSet.fromFile(file + 1));
    if (adj.intersect(myPawns).isEmpty()) isolatedPawns++;

    const span = adj.union(SquareSet.fromFile(file));
    const blockedAhead = [...span.intersect(oppPawns)].some((osq) =>
      turn === "white" ? (osq >> 3) > rank : (osq >> 3) < rank,
    );
    if (!blockedAhead) passedPawns++;
  }

  let materialDelta = 0;
  for (const sq of occ) {
    const p = b.get(sq);
    if (!p) continue;
    materialDelta += (p.color === turn ? 1 : -1) * PIECE_VALUE[p.role];
  }

  const centerSqs = [27, 28, 35, 36];
  const centerAttackBalance = centerSqs.reduce(
    (sum, s) => sum + (myAttackCount[s] ?? 0) - (oppAttackCount[s] ?? 0),
    0,
  );

  const myKingSq = b.kingOf(turn);
  const kingInCenter = myKingSq !== undefined && (myKingSq & 7) >= 3 && (myKingSq & 7) <= 5;

  let doubleAttackOnHighValue = false;
  for (const sq of b[turn]) {
    const p = b.get(sq);
    if (!p || p.role === "king") continue;
    const hits = p.role === "pawn" ? pawnAttacks(turn, sq) : attacks(p, sq, occ);
    let valuable = 0;
    for (const target of hits.intersect(b[opp])) {
      const tp = b.get(target);
      if (
        tp &&
        (tp.role === "king" ||
          tp.role === "queen" ||
          tp.role === "rook" ||
          ((oppAttackCount[target] ?? 0) === 0 && PIECE_VALUE[tp.role] >= 3))
      ) {
        valuable++;
      }
    }
    if (valuable >= 2) {
      doubleAttackOnHighValue = true;
      break;
    }
  }

  return {
    inCheck: pos.isCheck(),
    materialDelta,
    hasBishopPair: myBishops >= 2 && oppBishops < 2,
    hangingOppCount,
    hangingMineCount,
    openFiles,
    isolatedPawns,
    passedPawns,
    centerAttackBalance,
    kingInCenter,
    doubleAttackOnHighValue,
  };
}
