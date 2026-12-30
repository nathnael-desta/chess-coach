import { Chess } from "chessops/chess";
import { parseFen } from "chessops/fen";
import { parseSan } from "chessops/san";
import { renderDeterministicNote, scoreToEvalVerdict } from "./evidence.js";
import type {
  AiSource,
  DraftCoachingNote,
  EvidencePacket,
  FaithfulnessVerdict,
} from "./types.js";

const SQUARE_CTX_RE = /\b(?:on|at|to|from|targets?|protects?|defends?|attacks?|pressures?|hits?|pins?|skewers?|eyes?|covers?|threatens?|controls?|occupies|square|weak(?:ness)?(?:\s+on)?|pawn\s+on|piece\s+on|king\s+on|queen\s+on|rook\s+on|bishop\s+on|knight\s+on)\s+([a-h][1-8])\b/gi;
const SAN_TOKEN_RE = /\b(O-O-O|O-O|[KQRBN][a-h]?[1-8]?x?[a-h][1-8](?:=[QRBN])?[+#]?|[a-h]x[a-h][1-8](?:=[QRBN])?[+#]?|[a-h][1-8](?:=[QRBN])?[+#]?)\b/g;
const MATE_CLAIM_RE = /\b(?:forced\s+(?:check)?mate|forces?\s+(?:check)?mate|mate\s+in\s+\d+|checkmate\s+in\s+\d+)\b/i;

function extractSquareContextRanges(text: string): { start: number; end: number }[] {
  const ranges: { start: number; end: number }[] = [];
  for (const match of text.matchAll(SQUARE_CTX_RE)) {
    const sq = match[1];
    if (!sq || match.index === undefined) continue;
    const sqStart = match.index + match[0].length - sq.length;
    ranges.push({ start: sqStart, end: sqStart + sq.length });
  }
  return ranges;
}

function isLegalMoveInPosition(fen: string, rawSan: string): boolean {
  const setup = parseFen(fen);
  if (setup.isErr) return false;
  const pos = Chess.fromSetup(setup.value);
  if (pos.isErr) return false;
  const clean = rawSan.replace(/[!?]+$/g, "");
  return parseSan(pos.value, clean) !== undefined;
}

function isMoveInVerifiedContext(packet: EvidencePacket, rawSan: string): boolean {
  const clean = rawSan.replace(/[!?#+]+$/g, "");
  for (const line of packet.engine.lines) {
    if (line.pvSan.some((m) => m.replace(/[!?#+]+$/g, "") === clean)) return true;
  }
  if (packet.repertoireMatch?.expectedSan.replace(/[!?#+]+$/g, "") === clean) return true;
  if (packet.deviation.kind !== "none") {
    if (packet.deviation.playedSan.replace(/[!?#+]+$/g, "") === clean) return true;
    if (packet.deviation.expected.expectedSan.replace(/[!?#+]+$/g, "") === clean) return true;
  }
  if (packet.humanStats.kind !== "none") {
    if (packet.humanStats.topMoves.some((m) => m.san.replace(/[!?#+]+$/g, "") === clean)) return true;
  }
  return false;
}

export function verifyCoachingNote(args: {
  readonly draft: DraftCoachingNote;
  readonly packet: EvidencePacket;
  readonly source: AiSource;
}): FaithfulnessVerdict {
  const { draft, packet, source } = args;
  const reasons: string[] = [];
  let checkedClaims = 0;

  for (const move of draft.claims.citedMoves) {
    checkedClaims++;
    if (!isLegalMoveInPosition(packet.fen, move) && !isMoveInVerifiedContext(packet, move)) {
      reasons.push(`Illegal or unsupported cited move: ${move}`);
    }
  }

  const squareRanges = extractSquareContextRanges(draft.text);
  for (const match of draft.text.matchAll(SAN_TOKEN_RE)) {
    const token = match[1];
    if (!token || match.index === undefined) continue;
    const end = match.index + token.length;
    const insideSquareCtx = squareRanges.some((r) => match.index! >= r.start && end <= r.end);
    if (insideSquareCtx) continue;
    checkedClaims++;
    if (!isLegalMoveInPosition(packet.fen, token) && !isMoveInVerifiedContext(packet, token)) {
      reasons.push(`Illegal or unsupported move token in prose: ${token}`);
    }
  }

  const topLine = packet.engine.lines[0];
  if (topLine) {
    checkedClaims++;
    const actualVerdict = scoreToEvalVerdict(topLine.score, packet.sideToMove);
    const rank = { losing: 0, worse: 1, equal: 2, better: 3, winning: 4 } as const;
    if (Math.abs(rank[draft.claims.evalVerdict] - rank[actualVerdict]) >= 2) {
      reasons.push(
        `Evaluation verdict mismatch: claimed "${draft.claims.evalVerdict}" vs engine "${actualVerdict}"`,
      );
    }
    const mateMatch = draft.text.match(MATE_CLAIM_RE);
    if (mateMatch && topLine.score.kind !== "mate") {
      const idx = mateMatch.index ?? 0;
      const prefix = draft.text.slice(Math.max(0, idx - 18), idx).toLowerCase();
      if (!/\b(?:no|not|avoids?|prevents?|without|misses?)\s+$/.test(prefix)) {
        reasons.push(`Ungrounded forced-mate claim "${mateMatch[0]}" without mate score from engine.`);
      }
    }
  }

  for (const tactic of draft.claims.tacticClaims) {
    checkedClaims++;
    switch (tactic.backing.kind) {
      case "engine_line": {
        const lineId = tactic.backing.lineId;
        if (!packet.engine.lines.some((l) => l.id === lineId)) {
          reasons.push(`Tactic claim cites missing engine line: ${lineId}`);
        }
        break;
      }
      case "study_note": {
        const rep = packet.repertoireMatch ?? (packet.deviation.kind !== "none" ? packet.deviation.expected : null);
        if (
          !rep ||
          rep.studyId !== tactic.backing.studyId ||
          rep.chapterId !== tactic.backing.chapterId ||
          rep.notesVerbatim.length === 0
        ) {
          reasons.push(`Tactic claim cites missing Study note: ${tactic.backing.studyId}/${tactic.backing.chapterId}`);
        }
        break;
      }
      case "unbacked": {
        reasons.push(`Ungrounded tactical/deep-calculation claim blocked: "${tactic.description}"`);
        break;
      }
      default: {
        const _exhaustive: never = tactic.backing;
        throw new Error(`Unhandled tactic backing: ${String(_exhaustive)}`);
      }
    }
  }

  if (reasons.length > 0) {
    return {
      kind: "blocked",
      source,
      reasons,
      fallbackText: renderDeterministicNote(packet),
    };
  }

  return { kind: "pass", source, checkedClaims };
}
