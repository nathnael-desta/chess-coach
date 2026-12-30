import { makeFen } from "chessops/fen";
import { parsePgn, startingPosition } from "chessops/pgn";
import { parseSan } from "chessops/san";
import { makeUci } from "chessops/util";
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

import {
  classifyJudgment,
  isConversionSlip,
  LILA_PRE_MOVE_SEED_CP,
  normalizeJudgmentName,
  uciToSan,
  type JudgmentName,
} from "./lila-scoring.js";

export interface RawLichessEval {
  readonly eval?: number;
  readonly cp?: number;
  readonly mate?: number;
  readonly best?: string;
  readonly variation?: string;
  readonly judgment?: {
    readonly name?: string;
    readonly comment?: string;
  };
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
  readonly playedUci: string | null;
  readonly mover: Color;
  readonly evalBefore: EngineScore | null;
  readonly evalAfter: EngineScore | null;
  readonly winPctLoss: number;
  readonly bestUci: string | null;
  readonly bestSan: SanMove | null;
  readonly variation: readonly SanMove[];
  readonly judgment: JudgmentName | null;
  readonly judgmentComment: string | null;
  readonly clockSec: number | null;
  readonly timeSpentSec: number | null;
  readonly conversionSlip: boolean;
}

function parseVariationSan(raw: string | undefined): SanMove[] {
  if (!raw) return [];
  return raw
    .trim()
    .split(/\s+/)
    .filter((tok) => tok.length > 0 && !/^\d+\.+$/.test(tok))
    .slice(0, 10) as SanMove[];
}

export function parseGamePlies(args: {
  readonly pgn: string;
  readonly analysis?: readonly RawLichessEval[];
  readonly clocks?: readonly number[];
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
  let prevScore: EngineScore | null = { kind: "cp", whiteCp: asWhiteCp(LILA_PRE_MOVE_SEED_CP) };
  let lastClockByColor: { white: number | null; black: number | null } = { white: null, black: null };

  while (node.children.length > 0) {
    const child = node.children[0];
    if (!child) break;
    const move = parseSan(pos, child.data.san);
    if (!move) break;

    const mover: Color = pos.turn;
    const fenBefore = makeFen(pos.toSetup()) as ValidatedFen;
    const positionKey = makeFen(pos.toSetup(), { epd: true }) as PositionKey;
    const playedUci = makeUci(move);
    pos.play(move);
    const fenAfter = makeFen(pos.toSetup()) as ValidatedFen;

    const rawEval = args.analysis?.[ply];
    const evalBefore = prevScore;
    const evalAfter = normalizeLichessEval(rawEval);
    const isMateDelivered = child.data.san.endsWith("#");

    let winPctLoss = 0;
    if (!isMateDelivered && evalBefore && evalAfter) {
      winPctLoss = Math.max(
        0,
        scoreToMoverWinPct(evalBefore, mover) - scoreToMoverWinPct(evalAfter, mover),
      );
    }

    const bestUci = typeof rawEval?.best === "string" && rawEval.best.length >= 4 ? rawEval.best : null;
    const bestSan = uciToSan(fenBefore, bestUci);
    const variation = parseVariationSan(rawEval?.variation);
    const lichessJudgment = normalizeJudgmentName(rawEval?.judgment?.name);
    const judgment =
      lichessJudgment ??
      (evalBefore && evalAfter
        ? classifyJudgment({
            prev: evalBefore,
            curr: evalAfter,
            mover,
            isCheckmateDelivered: isMateDelivered,
          })
        : null);
    const judgmentComment = rawEval?.judgment?.comment ?? null;
    const rawClock = args.clocks?.[ply];
    const clockSec = typeof rawClock === "number" && Number.isFinite(rawClock) ? rawClock / 100 : null;
    const prevMoverClock = lastClockByColor[mover];
    const timeSpentSec =
      clockSec !== null && prevMoverClock !== null ? Math.max(0, prevMoverClock - clockSec) : null;
    if (clockSec !== null) lastClockByColor = { ...lastClockByColor, [mover]: clockSec };

    const conversionSlip =
      evalBefore && evalAfter ? isConversionSlip({ prev: evalBefore, curr: evalAfter, mover }) : false;

    plies.push({
      ply: ply + 1,
      positionKey,
      fenBefore,
      fenAfter,
      san: child.data.san as SanMove,
      playedUci,
      mover,
      evalBefore,
      evalAfter,
      winPctLoss: Number(winPctLoss.toFixed(2)),
      bestUci,
      bestSan,
      variation,
      judgment,
      judgmentComment,
      clockSec,
      timeSpentSec: timeSpentSec !== null ? Number(timeSpentSec.toFixed(1)) : null,
      conversionSlip,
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
