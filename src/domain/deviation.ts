import { makeFen } from "chessops/fen";
import { parsePgn, startingPosition } from "chessops/pgn";
import { parseSan } from "chessops/san";
import { asWhiteCp, countPieces, scoreToMoverWinPct } from "./chess-boundary.js";
import type {
  Color,
  Deviation,
  EngineScore,
  PositionKey,
  SanMove,
  StudyAnnotation,
  ValidatedFen,
} from "./types.js";

export interface RawLichessEval {
  readonly eval?: number;
  readonly cp?: number;
  readonly mate?: number;
}

export function normalizeLichessEval(raw: RawLichessEval | undefined): EngineScore | null {
  if (!raw) return null;
  if (typeof raw.eval === "number" && Number.isFinite(raw.eval)) {
    return { kind: "cp", whiteCp: asWhiteCp(raw.eval) };
  }
  if (typeof raw.cp === "number" && Number.isFinite(raw.cp)) {
    return { kind: "cp", whiteCp: asWhiteCp(raw.cp) };
  }
  if (typeof raw.mate === "number" && Number.isFinite(raw.mate) && raw.mate !== 0) {
    return {
      kind: "mate",
      mateIn: Math.abs(raw.mate),
      whiteSign: raw.mate > 0 ? 1 : -1,
    };
  }
  return null;
}

export interface NormalizedPly {
  readonly ply: number;
  readonly positionKey: PositionKey;
  readonly fenBefore: ValidatedFen;
  readonly fenAfter: ValidatedFen;
  readonly san: SanMove;
  readonly mover: Color;
  readonly evalAfter: EngineScore | null;
  readonly winPctLoss: number;
}

export function parseGamePlies(args: {
  readonly pgn: string;
  readonly analysis?: readonly RawLichessEval[];
}): NormalizedPly[] {
  const parsed = parsePgn(args.pgn)[0];
  if (!parsed) return [];
  const startRes = startingPosition(parsed.headers);
  if (startRes.isErr) return [];

  const pos = startRes.value;
  if (countPieces(makeFen(pos.toSetup())) > 32) return [];

  const plies: NormalizedPly[] = [];
  let node = parsed.moves;
  let ply = 0;
  let prevScore: EngineScore | null = { kind: "cp", whiteCp: asWhiteCp(20) };

  while (node.children.length > 0) {
    const child = node.children[0];
    if (!child) break;
    const move = parseSan(pos, child.data.san);
    if (!move) break;

    const mover: Color = pos.turn;
    const fenBefore = makeFen(pos.toSetup()) as ValidatedFen;
    const positionKey = makeFen(pos.toSetup(), { epd: true }) as PositionKey;
    pos.play(move);
    const fenAfter = makeFen(pos.toSetup()) as ValidatedFen;

    const evalAfter = normalizeLichessEval(args.analysis?.[ply]);
    let winPctLoss = 0;
    if (prevScore && evalAfter) {
      winPctLoss = Math.max(
        0,
        scoreToMoverWinPct(prevScore, mover) - scoreToMoverWinPct(evalAfter, mover),
      );
    }

    plies.push({
      ply: ply + 1,
      positionKey,
      fenBefore,
      fenAfter,
      san: child.data.san as SanMove,
      mover,
      evalAfter,
      winPctLoss: Number(winPctLoss.toFixed(2)),
    });

    if (evalAfter) prevScore = evalAfter;
    node = child;
    ply++;
  }

  return plies;
}

export function findFirstDeviation(args: {
  readonly moves: readonly {
    readonly ply: number;
    readonly positionKey: PositionKey;
    readonly san: SanMove;
    readonly mover: Color;
  }[];
  readonly repertoire: ReadonlyMap<PositionKey, StudyAnnotation>;
  readonly playerColor: Color;
}): Deviation {
  let lastMatchedPly = 0;
  for (const m of args.moves) {
    const expected = args.repertoire.get(m.positionKey);
    if (!expected) continue;
    if (m.san === expected.expectedSan) {
      lastMatchedPly = m.ply;
      continue;
    }
    return {
      kind: m.mover === args.playerColor ? "player" : "opponent",
      ply: m.ply,
      playedSan: m.san,
      expected,
    };
  }
  return { kind: "none", lastMatchedPly };
}
