/**
 * Module boundary signatures for Chess Coach v1 (/architect sketch).
 *
 * Pure business logic lives behind these contracts inside `src/domain/`.
 * `src/worker/` (Hono + D1 + Better Auth + AI Gateway) and `src/web/` (React +
 * TanStack + Chessground + SF19 WASM Worker) stay thin shells over them.
 */

import type {
  AiSource,
  BoardMotifs,
  Color,
  Deviation,
  DraftCoachingNote,
  EngineAnalysis,
  EvidencePacket,
  FaithfulnessVerdict,
  HumanMoveStats,
  MoverWinPct,
  PositionKey,
  SanMove,
  StudyAnnotation,
  ValidatedFen,
  WhiteCp,
} from "./types.js";

/** Boundary parsers: the ONLY place branded primitives are minted. */
export interface ChessBoundary {
  validateFen(rawFen: string): ValidatedFen | { readonly error: string };
  toPositionKey(fen: ValidatedFen): PositionKey;
  toMoverWinPct(whiteCp: WhiteCp, mover: Color): MoverWinPct;
  parseRepertoirePgn(pgn: string, studyId: string): {
    readonly nodes: ReadonlyMap<PositionKey, StudyAnnotation>;
    readonly skippedInvalid: number;
  };
}

/** Deterministic analysis pipeline (runs without any LLM). */
export interface EvidenceBuilder {
  findFirstDeviation(args: {
    readonly moves: readonly { readonly positionKey: PositionKey; readonly san: SanMove; readonly mover: Color }[];
    readonly repertoire: ReadonlyMap<PositionKey, StudyAnnotation>;
    readonly playerColor: Color;
  }): Deviation;

  extractMotifs(fen: ValidatedFen): BoardMotifs;

  assemblePacket(args: {
    readonly fen: ValidatedFen;
    readonly sideToMove: Color;
    readonly repertoireMatch: StudyAnnotation | null;
    readonly deviation: Deviation;
    readonly engine: EngineAnalysis;
    readonly humanStats: HumanMoveStats;
  }): EvidencePacket;
}

/** Verifier gate: rejects wrong moves, eval flips, and ungrounded deep tactics. */
export interface FaithfulnessGate {
  renderDeterministicNote(packet: EvidencePacket): string;

  verify(args: {
    readonly draft: DraftCoachingNote;
    readonly packet: EvidencePacket;
    readonly source: AiSource;
  }): FaithfulnessVerdict;
}

/** External adapter seam: injected by `src/worker/` or mocked cleanly in tests. */
export interface NarrationProvider {
  narrate(args: {
    readonly packet: EvidencePacket;
    readonly question: string | null;
    readonly byoGoogleApiKey: string | null;
  }): Promise<{ readonly source: AiSource; readonly draft: DraftCoachingNote }>;
}

/** Personalization ranking: prioritizes common, costly issues over rare sidelines. */
export interface StudyPrioritizer {
  inferRatingBand(recentRatings: readonly number[]): number | null;
  scorePriority(args: { readonly reachProb: number; readonly winPctLoss: number; readonly timesFaced: number }): number;
}
