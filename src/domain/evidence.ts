import { extractMotifsFast } from "./blood-motifs.js";
import { scoreToMoverWinPct, toPositionKey } from "./chess-boundary.js";
import type {
  CoachingClaim,
  Color,
  Deviation,
  EngineAnalysis,
  EngineScore,
  EvidencePacket,
  HumanMoveStats,
  StudyAnnotation,
  ValidatedFen,
} from "./types.js";

export function scoreToEvalVerdict(
  score: EngineScore,
  mover: Color,
): CoachingClaim["evalVerdict"] {
  const winPct = scoreToMoverWinPct(score, mover);
  if (winPct >= 75) return "winning";
  if (winPct >= 57) return "better";
  if (winPct >= 43) return "equal";
  if (winPct >= 25) return "worse";
  return "losing";
}

export function formatScoreForMover(score: EngineScore, mover: Color): string {
  if (score.kind === "mate") {
    const sign = (mover === "white" ? score.whiteSign : -score.whiteSign) > 0 ? "#" : "-#";
    return `${sign}${score.mateIn}`;
  }
  const pawns = ((mover === "white" ? score.whiteCp : -score.whiteCp) / 100).toFixed(2);
  return Number(pawns) >= 0 ? `+${pawns}` : pawns;
}

export function assemblePacket(args: {
  readonly fen: ValidatedFen;
  readonly sideToMove: Color;
  readonly repertoireMatch: StudyAnnotation | null;
  readonly deviation: Deviation;
  readonly engine: EngineAnalysis;
  readonly humanStats: HumanMoveStats;
}): EvidencePacket {
  return {
    positionKey: toPositionKey(args.fen),
    fen: args.fen,
    sideToMove: args.sideToMove,
    repertoireMatch: args.repertoireMatch,
    deviation: args.deviation,
    engine: args.engine,
    humanStats: args.humanStats,
    motifs: extractMotifsFast(args.fen),
  };
}

export function renderDeterministicNote(packet: EvidencePacket): string {
  const parts: string[] = [];

  if (packet.deviation.kind === "player") {
    parts.push(
      `Player Deviation at ply ${packet.deviation.ply}: played ${packet.deviation.playedSan} instead of Study move ${packet.deviation.expected.expectedSan} (${packet.deviation.expected.chapterName}).`,
    );
    if (packet.deviation.expected.notesVerbatim.length > 0) {
      parts.push(`Study note: "${packet.deviation.expected.notesVerbatim.join(" ")}"`);
    }
  } else if (packet.deviation.kind === "opponent") {
    parts.push(
      `Opponent Deviation at ply ${packet.deviation.ply}: opponent played ${packet.deviation.playedSan} instead of Study move ${packet.deviation.expected.expectedSan} (${packet.deviation.expected.chapterName}).`,
    );
    if (packet.deviation.expected.notesVerbatim.length > 0) {
      parts.push(`Study plan: "${packet.deviation.expected.notesVerbatim.join(" ")}"`);
    }
  } else if (packet.repertoireMatch) {
    parts.push(`In Repertoire (${packet.repertoireMatch.chapterName}): next move ${packet.repertoireMatch.expectedSan}.`);
    if (packet.repertoireMatch.notesVerbatim.length > 0) {
      parts.push(`Study note: "${packet.repertoireMatch.notesVerbatim.join(" ")}"`);
    }
  }

  const topLine = packet.engine.lines[0];
  if (topLine) {
    const scoreText = formatScoreForMover(topLine.score, packet.sideToMove);
    const pv = topLine.pvSan.slice(0, 6).join(" ");
    parts.push(
      `Engine (d${packet.engine.depth}, ${scoreText}): ${pv}${packet.engine.winPctLoss > 0 ? ` (Win% loss ${packet.engine.winPctLoss.toFixed(1)}%)` : ""}.`,
    );
  }

  const facts: string[] = [];
  if (packet.motifs.inCheck) facts.push("in check");
  if (packet.motifs.hangingOppCount > 0) facts.push(`${packet.motifs.hangingOppCount} undefended opponent piece(s)`);
  if (packet.motifs.hangingMineCount > 0) facts.push(`${packet.motifs.hangingMineCount} undefended own piece(s)`);
  if (packet.motifs.doubleAttackOnHighValue) facts.push("double-attack motif available");
  if (packet.motifs.isolatedPawns > 0) facts.push(`${packet.motifs.isolatedPawns} isolated pawn(s)`);
  if (packet.motifs.passedPawns > 0) facts.push(`${packet.motifs.passedPawns} passed pawn(s)`);
  if (packet.motifs.hasBishopPair) facts.push("bishop pair");
  if (facts.length > 0) parts.push(`Board facts: ${facts.join(", ")}.`);

  if (packet.humanStats.kind === "explorer" && packet.humanStats.topMoves[0]) {
    const top = packet.humanStats.topMoves[0];
    parts.push(
      `Explorer (n=${packet.humanStats.sampleCount}): top reply ${top.san} (${Math.round(top.freq * 100)}%).`,
    );
  } else if (packet.humanStats.kind === "maia" && packet.humanStats.topMoves[0]) {
    const top = packet.humanStats.topMoves[0];
    parts.push(
      `${packet.humanStats.model} (~${packet.humanStats.bandElo}): likely reply ${top.san} (${Math.round(top.freq * 100)}%).`,
    );
  }

  return parts.join(" ");
}
