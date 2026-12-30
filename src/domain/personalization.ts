import { createEmptyCard, fsrs, Rating, type Card } from "ts-fsrs";
import type { BoardMotifs, Deviation, PositionKey } from "./types.js";

const scheduler = fsrs();

export function inferRatingBand(recentRatings: readonly number[]): number | null {
  const valid = recentRatings.filter((r) => Number.isFinite(r) && r > 0).slice(-30);
  if (valid.length === 0) return null;
  const sorted = [...valid].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] ?? null;
}

export function scorePriority(args: {
  readonly reachProb: number;
  readonly winPctLoss: number;
  readonly timesFaced: number;
}): number {
  if (args.reachProb < 0.01 && args.timesFaced < 2) return 0;
  return Number((args.reachProb * Math.max(args.winPctLoss, 0.5)).toFixed(4));
}

export interface ReviewUpdate {
  readonly positionKey: PositionKey;
  readonly grade: "good" | "again";
  readonly card: Card;
}

export function applyLiveGameFsrs(args: {
  readonly existingCard: Card | null;
  readonly positionKey: PositionKey;
  readonly matchedExpected: boolean;
  readonly now: Date;
}): ReviewUpdate {
  const base: Card = args.existingCard ?? createEmptyCard(args.now);
  const grade = args.matchedExpected ? Rating.Good : Rating.Again;
  const next = scheduler.repeat(base, args.now)[grade].card;
  return {
    positionKey: args.positionKey,
    grade: args.matchedExpected ? "good" : "again",
    card: next,
  };
}

export interface LeakBuckets {
  readonly playerDeviations: number;
  readonly opponentGaps: number;
  readonly hangingMine: number;
  readonly isolatedPawns: number;
  readonly kingInCenter: number;
  readonly earlyOpeningLoss: number;
  readonly middlegameLoss: number;
  readonly endgameLoss: number;
}

export function emptyLeakBuckets(): LeakBuckets {
  return {
    playerDeviations: 0,
    opponentGaps: 0,
    hangingMine: 0,
    isolatedPawns: 0,
    kingInCenter: 0,
    earlyOpeningLoss: 0,
    middlegameLoss: 0,
    endgameLoss: 0,
  };
}

export function accumulateLeaks(
  buckets: LeakBuckets,
  deviation: Deviation,
  significantMistakes: readonly { readonly ply: number; readonly winPctLoss: number; readonly motifs: BoardMotifs }[],
): LeakBuckets {
  let {
    playerDeviations,
    opponentGaps,
    hangingMine,
    isolatedPawns,
    kingInCenter,
    earlyOpeningLoss,
    middlegameLoss,
    endgameLoss,
  } = buckets;

  if (deviation.kind === "player") playerDeviations++;
  if (deviation.kind === "opponent") opponentGaps++;

  for (const m of significantMistakes) {
    if (m.winPctLoss < 10) continue;
    if (m.ply <= 16) earlyOpeningLoss++;
    else if (m.ply <= 50) middlegameLoss++;
    else endgameLoss++;
    if (m.motifs.hangingMineCount > 0) hangingMine++;
    if (m.motifs.isolatedPawns > 0) isolatedPawns++;
    if (m.motifs.kingInCenter && m.ply >= 14) kingInCenter++;
  }

  return {
    playerDeviations,
    opponentGaps,
    hangingMine,
    isolatedPawns,
    kingInCenter,
    earlyOpeningLoss,
    middlegameLoss,
    endgameLoss,
  };
}
