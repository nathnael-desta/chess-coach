import { Chess } from "chessops/chess";
import { parseFen } from "chessops/fen";
import { makeSan } from "chessops/san";
import { parseUci } from "chessops/util";
import type { Color, EngineScore, SanMove, WhiteCp } from "./types.js";

/** Exact constants from lichess-org/scalachess (eval.scala) and lila (Advice.scala / AccuracyPercent.scala). */
export const LILA_CP_CEILING = 1000;
export const LILA_PRE_MOVE_SEED_CP = 15;
export const LILA_WINNING_CHANCES_K = -0.00368208;
export const LILA_ACC_A = 103.1668100711649;
export const LILA_ACC_B = -0.04354415386753951;
export const LILA_ACC_C = -3.166924740191411;
export const LILA_ACC_BONUS = 1;

/** Advice.scala thresholds on winningChances delta in [-1, +1] (width 2.0 => 5, 10, 15 Win%-pts). */
export const LILA_ADVICE_INACCURACY = 0.1;
export const LILA_ADVICE_MISTAKE = 0.2;
export const LILA_ADVICE_BLUNDER = 0.3;

export type JudgmentName = "Inaccuracy" | "Mistake" | "Blunder";

export interface SideAnalysisSummary {
  readonly accuracy: number | null;
  readonly acpl: number | null;
  readonly inaccuracy: number;
  readonly mistake: number;
  readonly blunder: number;
  readonly phases?: {
    readonly opening?: number;
    readonly middlegame?: number;
    readonly endgame?: number;
  };
  readonly source: "lichess" | "computed" | "none";
}

export interface GameDivision {
  readonly middle?: number;
  readonly end?: number;
}

export interface GameScoreSummary {
  readonly white: SideAnalysisSummary;
  readonly black: SideAnalysisSummary;
  readonly division: GameDivision | null;
}

export interface RawLichessPlayerAnalysis {
  readonly accuracy?: number;
  readonly acpl?: number;
  readonly inaccuracy?: number;
  readonly mistake?: number;
  readonly blunder?: number;
  readonly phases?: {
    readonly opening?: number;
    readonly middlegame?: number;
    readonly endgame?: number;
  };
}

export interface GameMetaBlob {
  readonly whiteAnalysis: RawLichessPlayerAnalysis | null;
  readonly blackAnalysis: RawLichessPlayerAnalysis | null;
  readonly division: GameDivision | null;
  /** Centiseconds remaining after each ply (index 0 = after White move 1). */
  readonly clocks: readonly number[];
}

export function clampCp(cp: number): WhiteCp {
  if (!Number.isFinite(cp)) throw new Error(`Invalid cp: ${cp}`);
  return Math.max(-LILA_CP_CEILING, Math.min(LILA_CP_CEILING, cp)) as WhiteCp;
}

export function scoreToCeiledWhiteCp(score: EngineScore): WhiteCp {
  if (score.kind === "mate") {
    return (score.whiteSign > 0 ? LILA_CP_CEILING : -LILA_CP_CEILING) as WhiteCp;
  }
  return clampCp(score.whiteCp);
}

/** Exact scalachess WinningChances in [-1, +1] from White's point of view. */
export function winningChancesFromWhiteCp(whiteCp: number): number {
  const ceiled = Math.max(-LILA_CP_CEILING, Math.min(LILA_CP_CEILING, whiteCp));
  const raw = 2 / (1 + Math.exp(LILA_WINNING_CHANCES_K * ceiled)) - 1;
  return Math.max(-1, Math.min(1, raw));
}

export function winningChancesFromScore(score: EngineScore): number {
  return winningChancesFromWhiteCp(scoreToCeiledWhiteCp(score));
}

/** Exact lila WinPercent in [0, 100] from White's point of view. */
export function winPercentFromWhiteCp(whiteCp: number): number {
  return 50 + 50 * winningChancesFromWhiteCp(whiteCp);
}

export function winPercentFromScore(score: EngineScore, pov: Color = "white"): number {
  const w = winPercentFromWhiteCp(scoreToCeiledWhiteCp(score));
  return pov === "white" ? w : 100 - w;
}

/** Exact lila AccuracyPercent move formula (includes the +1 bonus in AccuracyPercent.scala). */
export function moveAccuracyPercent(winBefore: number, winAfter: number): number {
  if (winAfter >= winBefore) return 100;
  const winDiff = winBefore - winAfter;
  const raw = LILA_ACC_A * Math.exp(LILA_ACC_B * winDiff) + LILA_ACC_C + LILA_ACC_BONUS;
  return Math.max(0, Math.min(100, raw));
}

function sampleStdDev(values: readonly number[]): number {
  if (values.length < 2) return 0;
  const mean = values.reduce((s, v) => s + v, 0) / values.length;
  const variance = values.reduce((s, v) => s + (v - mean) * (v - mean), 0) / (values.length - 1);
  return Math.sqrt(variance);
}

/**
 * Exact lila AccuracyPercent.scala game accuracy:
 * average of volatility-weighted mean and harmonic mean of move accuracies.
 * Expects white-POV winPercents length >= 2 (starting from pre-move-1 seed).
 */
export function computeSideAccuracyFromWinPercents(
  whiteWinPercents: readonly number[],
  side: Color,
): number | null {
  if (whiteWinPercents.length < 2) return null;
  const plies = whiteWinPercents.length - 1;
  const windowSize = Math.max(2, Math.min(8, Math.floor(plies / 10) || 2));
  const padded = new Array<number>(Math.max(0, windowSize - 2)).fill(whiteWinPercents[0]!).concat(whiteWinPercents);

  const moveAccs: number[] = [];
  const weights: number[] = [];

  for (let i = 0; i < plies; i++) {
    const mover: Color = i % 2 === 0 ? "white" : "black";
    if (mover !== side) continue;
    const prevWhite = whiteWinPercents[i]!;
    const currWhite = whiteWinPercents[i + 1]!;
    const winBefore = side === "white" ? prevWhite : 100 - prevWhite;
    const winAfter = side === "white" ? currWhite : 100 - currWhite;
    moveAccs.push(moveAccuracyPercent(winBefore, winAfter));

    // Exact lila padded sliding window volatility (clamped [0.5, 12.0]).
    const slice = padded.slice(i, i + windowSize);
    const sd = sampleStdDev(slice);
    weights.push(Math.max(0.5, Math.min(12, sd)));
  }

  if (moveAccs.length === 0) return null;

  const weightSum = weights.reduce((s, w) => s + w, 0);
  const weightedMean =
    weightSum > 0
      ? moveAccs.reduce((s, a, idx) => s + a * weights[idx]!, 0) / weightSum
      : moveAccs.reduce((s, a) => s + a, 0) / moveAccs.length;

  const eps = 1e-6;
  const harmonicDenom = moveAccs.reduce((s, a) => s + 1 / Math.max(eps, a), 0);
  const harmonicMean = moveAccs.length / harmonicDenom;

  const combined = (weightedMean + harmonicMean) / 2;
  return Math.max(0, Math.min(100, Math.round(combined)));
}

/**
 * Exact lila Advice.scala judgment classifier with checkmate 0-CPL fix (lila#11207/#21952)
 * and optional fortress guard (drawProb >= 0.85 suppresses false blunder alarms).
 */
export function classifyJudgment(args: {
  readonly prev: EngineScore;
  readonly curr: EngineScore;
  readonly mover: Color;
  readonly isCheckmateDelivered?: boolean;
  readonly drawProb?: number;
}): JudgmentName | null {
  if (args.isCheckmateDelivered) return null;
  if (args.drawProb !== undefined && args.drawProb >= 0.85) return null;

  const sign = args.mover === "white" ? 1 : -1;
  const prevIsMate = args.prev.kind === "mate";
  const currIsMate = args.curr.kind === "mate";

  // MateAdvice rules (mover POV)
  if (prevIsMate && currIsMate) {
    const prevMoverMate = args.prev.whiteSign * sign;
    const currMoverMate = args.curr.whiteSign * sign;
    // MateDelayed: still winning mate, just longer => None
    if (prevMoverMate > 0 && currMoverMate > 0) return null;
    // Winning mate flipped into getting mated => Blunder
    if (prevMoverMate > 0 && currMoverMate < 0) return "Blunder";
    return null;
  }

  if (!prevIsMate && currIsMate) {
    const currMoverMate = args.curr.whiteSign * sign;
    if (currMoverMate > 0) return null;
    // MateCreated against mover
    const prevPovCp = args.prev.whiteCp * sign;
    if (prevPovCp < -999) return "Inaccuracy";
    if (prevPovCp < -700) return "Mistake";
    return "Blunder";
  }

  if (prevIsMate && !currIsMate) {
    const prevMoverMate = args.prev.whiteSign * sign;
    if (prevMoverMate < 0) return null;
    // MateLost by mover
    const currPovCp = args.curr.whiteCp * sign;
    if (currPovCp > 999) return "Inaccuracy";
    if (currPovCp > 700) return "Mistake";
    return "Blunder";
  }

  // CpAdvice rules on winningChances [-1, +1]
  const prevWc = winningChancesFromScore(args.prev);
  const currWc = winningChancesFromScore(args.curr);
  const delta = (prevWc - currWc) * sign;

  if (delta >= LILA_ADVICE_BLUNDER) return "Blunder";
  if (delta >= LILA_ADVICE_MISTAKE) return "Mistake";
  if (delta >= LILA_ADVICE_INACCURACY) return "Inaccuracy";
  return null;
}

/** Exact lila AccuracyCP.scala per-move centipawn loss (checkmate delivered = 0 CPL). */
export function moveCentipawnLoss(args: {
  readonly prev: EngineScore;
  readonly curr: EngineScore;
  readonly mover: Color;
  readonly isCheckmateDelivered?: boolean;
}): number {
  if (args.isCheckmateDelivered) return 0;
  const s1 = scoreToCeiledWhiteCp(args.prev);
  const s2 = scoreToCeiledWhiteCp(args.curr);
  const raw = (s2 - s1) * (args.mover === "white" ? -1 : 1);
  return Math.max(0, raw);
}

/** Non-scoring conversion guard: flags >=250 cp drop inside an already-winning (+4.0+) plateau. */
export function isConversionSlip(args: {
  readonly prev: EngineScore;
  readonly curr: EngineScore;
  readonly mover: Color;
}): boolean {
  if (args.prev.kind !== "cp" || args.curr.kind !== "cp") return false;
  const sign = args.mover === "white" ? 1 : -1;
  const prevPov = args.prev.whiteCp * sign;
  const currPov = args.curr.whiteCp * sign;
  return prevPov >= 400 && currPov >= 200 && prevPov - currPov >= 250;
}

export function uciToSan(fen: string, uci: string | undefined | null): SanMove | null {
  if (!uci || !/^[a-h][1-8][a-h][1-8][qrbn]?$/.test(uci)) return null;
  const setup = parseFen(fen);
  if (setup.isErr) return null;
  const pos = Chess.fromSetup(setup.value);
  if (pos.isErr) return null;
  const move = parseUci(uci);
  if (!move || !pos.value.isLegal(move)) return null;
  return makeSan(pos.value, move) as SanMove;
}

export function normalizeJudgmentName(name: string | undefined): JudgmentName | null {
  if (name === "Inaccuracy" || name === "Mistake" || name === "Blunder") return name;
  return null;
}

export interface PlyScoreInput {
  readonly mover: Color;
  readonly evalBefore: EngineScore | null;
  readonly evalAfter: EngineScore | null;
  readonly judgment: JudgmentName | null;
  readonly san: string;
}

export function computeGameScoreSummary(args: {
  readonly plies: readonly PlyScoreInput[];
  readonly meta?: GameMetaBlob | null;
}): GameScoreSummary {
  const buildSide = (side: Color, lichessRaw: RawLichessPlayerAnalysis | null | undefined): SideAnalysisSummary => {
    const sidePlies = args.plies.filter((p) => p.mover === side && p.evalBefore && p.evalAfter);
    let computedInacc = 0;
    let computedMist = 0;
    let computedBlun = 0;
    let cplSum = 0;

    for (const p of sidePlies) {
      const isMate = p.san.endsWith("#");
      cplSum += moveCentipawnLoss({
        prev: p.evalBefore!,
        curr: p.evalAfter!,
        mover: side,
        isCheckmateDelivered: isMate,
      });
      if (p.judgment === "Inaccuracy") computedInacc++;
      else if (p.judgment === "Mistake") computedMist++;
      else if (p.judgment === "Blunder") computedBlun++;
    }

    const whiteWps: number[] = [];
    if (args.plies.length > 0 && args.plies[0]?.evalBefore) {
      whiteWps.push(winPercentFromScore(args.plies[0].evalBefore, "white"));
      for (const p of args.plies) {
        whiteWps.push(
          p.evalAfter
            ? winPercentFromScore(p.evalAfter, "white")
            : whiteWps[whiteWps.length - 1]!,
        );
      }
    }

    const hasLichess = Boolean(
      lichessRaw &&
        (typeof lichessRaw.accuracy === "number" ||
          typeof lichessRaw.acpl === "number" ||
          typeof lichessRaw.blunder === "number"),
    );

    if (hasLichess && lichessRaw) {
      return {
        accuracy: typeof lichessRaw.accuracy === "number" ? lichessRaw.accuracy : computeSideAccuracyFromWinPercents(whiteWps, side),
        acpl: typeof lichessRaw.acpl === "number" ? lichessRaw.acpl : sidePlies.length > 0 ? Math.round(cplSum / sidePlies.length) : null,
        inaccuracy: typeof lichessRaw.inaccuracy === "number" ? lichessRaw.inaccuracy : computedInacc,
        mistake: typeof lichessRaw.mistake === "number" ? lichessRaw.mistake : computedMist,
        blunder: typeof lichessRaw.blunder === "number" ? lichessRaw.blunder : computedBlun,
        phases: lichessRaw.phases,
        source: "lichess",
      };
    }

    if (sidePlies.length === 0) {
      return { accuracy: null, acpl: null, inaccuracy: 0, mistake: 0, blunder: 0, source: "none" };
    }

    return {
      accuracy: computeSideAccuracyFromWinPercents(whiteWps, side),
      acpl: Math.round(cplSum / sidePlies.length),
      inaccuracy: computedInacc,
      mistake: computedMist,
      blunder: computedBlun,
      source: "computed",
    };
  };

  return {
    white: buildSide("white", args.meta?.whiteAnalysis),
    black: buildSide("black", args.meta?.blackAnalysis),
    division: args.meta?.division ?? null,
  };
}
