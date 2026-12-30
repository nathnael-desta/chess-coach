/**
 * Pure chess domain types for Chess Coach v1 (/architect sketch).
 *
 * Zero framework, browser, or database imports.
 * Branded primitives are produced only by boundary parsers (never `as` casts).
 * Discriminated unions replace nullable/optional-field bags so invalid states
 * cannot be constructed.
 */

export type Color = "white" | "black";

/** 4-field FEN with pseudo-legal en passant squares cleared (matches transpositions). */
export type PositionKey = string & { readonly __brand: "PositionKey" };

/** Validated full FEN guaranteed to have <= 32 pieces and legal replay origin. */
export type ValidatedFen = string & { readonly __brand: "ValidatedFen" };

/** Standard Algebraic Notation move legal in its paired position. */
export type SanMove = string & { readonly __brand: "SanMove" };

/** Centipawn score strictly from White's point of view. */
export type WhiteCp = number & { readonly __brand: "WhiteCp" };

/** Expected winning percentage strictly from the mover's point of view (0..100). */
export type MoverWinPct = number & { readonly __brand: "MoverWinPct" };

/** Exact single-engine score. Cannot hold both cp and mate, or neither. */
export type EngineScore =
  | { readonly kind: "cp"; readonly whiteCp: WhiteCp }
  | { readonly kind: "mate"; readonly mateIn: number; readonly whiteSign: 1 | -1 };

export interface StudyAnnotation {
  readonly studyId: string;
  readonly chapterId: string;
  readonly chapterName: string;
  readonly expectedSan: SanMove;
  readonly notesVerbatim: readonly string[];
  readonly shapes: readonly string[];
  readonly nags: readonly number[];
}

export type Deviation =
  | {
      readonly kind: "none";
      readonly lastMatchedPly: number;
    }
  | {
      readonly kind: "player";
      readonly ply: number;
      readonly playedSan: SanMove;
      readonly expected: StudyAnnotation;
    }
  | {
      readonly kind: "opponent";
      readonly ply: number;
      readonly playedSan: SanMove;
      readonly expected: StudyAnnotation;
    };

export interface EngineLine {
  readonly id: string;
  readonly pvSan: readonly SanMove[];
  readonly score: EngineScore;
}

export interface EngineAnalysis {
  readonly pass: 1 | 2;
  readonly depth: number;
  readonly lines: readonly EngineLine[];
  readonly winPctLoss: number;
}

export type HumanMoveStats =
  | { readonly kind: "none" }
  | {
      readonly kind: "explorer";
      readonly sampleCount: number;
      readonly topMoves: readonly { readonly san: SanMove; readonly freq: number }[];
    }
  | {
      readonly kind: "maia";
      readonly model: "maia2" | "maia3";
      readonly bandElo: number;
      readonly topMoves: readonly { readonly san: SanMove; readonly freq: number }[];
    };

export interface BoardMotifs {
  readonly inCheck: boolean;
  readonly materialDelta: number;
  readonly hasBishopPair: boolean;
  readonly hangingOppCount: number;
  readonly hangingMineCount: number;
  readonly openFiles: readonly string[];
  readonly isolatedPawns: number;
  readonly passedPawns: number;
  readonly centerAttackBalance: number;
  readonly kingInCenter: boolean;
  readonly doubleAttackOnHighValue: boolean;
}

export interface EvidencePacket {
  readonly positionKey: PositionKey;
  readonly fen: ValidatedFen;
  readonly sideToMove: Color;
  readonly repertoireMatch: StudyAnnotation | null;
  readonly deviation: Deviation;
  readonly engine: EngineAnalysis;
  readonly humanStats: HumanMoveStats;
  readonly motifs: BoardMotifs;
}

export type TacticBacking =
  | { readonly kind: "engine_line"; readonly lineId: string }
  | { readonly kind: "study_note"; readonly studyId: string; readonly chapterId: string }
  | { readonly kind: "unbacked" };

/** Structured claim emitted by an LLM so verification checks facts, not prose guesses. */
export interface CoachingClaim {
  readonly citedMoves: readonly string[];
  readonly citedSquares: readonly string[];
  readonly evalVerdict: "winning" | "better" | "equal" | "worse" | "losing";
  readonly tacticClaims: readonly {
    readonly description: string;
    readonly backing: TacticBacking;
  }[];
}

export interface DraftCoachingNote {
  readonly text: string;
  readonly claims: CoachingClaim;
}

export type AiSource = "byo_google_ai_studio" | "cloudflare_workers_ai" | "deterministic_template";

export type FaithfulnessVerdict =
  | { readonly kind: "pass"; readonly source: AiSource; readonly checkedClaims: number }
  | {
      readonly kind: "blocked";
      readonly source: AiSource;
      readonly reasons: readonly string[];
      readonly fallbackText: string;
    };

export type CoachingResult =
  | {
      readonly kind: "verified";
      readonly text: string;
      readonly verdict: Extract<FaithfulnessVerdict, { readonly kind: "pass" }>;
    }
  | {
      readonly kind: "fallback";
      readonly text: string;
      readonly verdict: Extract<FaithfulnessVerdict, { readonly kind: "blocked" }>;
    };
