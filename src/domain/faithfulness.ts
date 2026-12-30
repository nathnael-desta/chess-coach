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

const SQUARE_CTX_RE = /\b(?:on|at|to|from|targets?|protects?|defends?|defending|attacks?|attacking|pressures?|hits?|hitting|pins?|skewers?|eyes?|covers?|covering|threatens?|controls?|controlling|guards?|guarding|aims?\s+at|reaches?|occupies|occupying|blocking|square|weak(?:ness)?(?:\s+on)?|pawn\s+on|piece\s+on|king\s+on|queen\s+on|rook\s+on|bishop\s+on|knight\s+on)\s+([a-h][1-8])\b/gi;
const SQUARE_BEFORE_NOUN_RE = /\b([a-h][1-8])\s+(?:square|pawn|knight|bishop|rook|queen|king|outpost|file|diagonal|weakness|break|capture|trade|exchange|check|defense|threat)\b/gi;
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
  for (const match of text.matchAll(SQUARE_BEFORE_NOUN_RE)) {
    const sq = match[1];
    if (!sq || match.index === undefined) continue;
    ranges.push({ start: match.index, end: match.index + sq.length });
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

import type { FactCode, KeyMoment } from "./facts.js";
import { parseSan as parseSanMove } from "chessops/san";

export interface DraftDigestMoment {
  readonly id: string;
  readonly ply: number;
  readonly headline: string;
  readonly why: string;
  readonly whyNotPlayed?: string;
  readonly betterPlan?: string;
  readonly plan: string;
  readonly fact_refs: readonly string[];
}

export interface DraftGameDigest {
  readonly summary: string;
  readonly takeaway: string;
  readonly moments: readonly DraftDigestMoment[];
}

export interface MomentVerificationResult {
  readonly ok: boolean;
  readonly reasons: readonly string[];
}

const PIECE_ON_SQ_RE = /\b(pawn|knight|bishop|rook|queen|king)\s+(?:on|at)\s+([a-h][1-8])\b/gi;
const SQ_HYPHEN_PIECE_RE = /\b([a-h][1-8])-(pawn|knight|bishop|rook|queen|king)\b/gi;
const PRAISE_RE = /\b(?:strong|great|excellent|brilliant|best|accurate|superb|winning)\s+move\b|\bgreat\s+find\b|\bspot[- ]on\b/i;
const ERROR_RE = /\b(?:blunder|mistake|loses|drops\s+a\s+(?:piece|pawn|queen|rook)|throws\s+away|terrible\s+move)\b/i;
const EXPLORER_CLAIM_RE = /\b(?:\d+%\s+of\s+(?:games|players|club)|most\s+common\s+(?:at|move|reply)|masters\s+(?:usually\s+)?play|database\s+shows|in\s+opening\s+explorer)\b/i;
const EVAL_NUM_RE = /(?<![a-zA-Z])([+-]\d+\.\d+)(?!\s*%)/g;
const PCT_NUM_RE = /\b(\d{1,3})\s*%/g;
const MATE_NUM_RE = /\b(?:mate|checkmate)\s+in\s+(\d+)\b/gi;

const MOTIF_ALLOWLIST: readonly { readonly re: RegExp; readonly codes: readonly FactCode[]; readonly label: string }[] = [
  { re: /\bforks?\b|\bforking\b/i, codes: ["FORK", "DOUBLE_ATTACK"], label: "fork" },
  { re: /\bpins?\b|\bpinned\b/i, codes: ["PIN"], label: "pin" },
  { re: /\bskewers?\b/i, codes: ["SKEWER"], label: "skewer" },
  { re: /\bback[- ]rank\b/i, codes: ["BACK_RANK"], label: "back-rank" },
  { re: /\bsmothered\b/i, codes: ["CHECKMATE_THREAT"], label: "smothered" },
  { re: /\bzugzwang\b/i, codes: ["QUIET_DEFENSE"], label: "zugzwang" },
  { re: /\bdiscovered\s+(?:attack|check)\b/i, codes: ["DISCOVERED_ATTACK"], label: "discovered attack" },
  { re: /\boutpost\b/i, codes: ["CENTER_CONTROL"], label: "outpost" },
  { re: /\bpassed\s+pawns?\b/i, codes: ["PASSED_PAWN"], label: "passed pawn" },
  { re: /\bhanging\b|\bundefended\b/i, codes: ["HANGING_PIECE"], label: "hanging" },
  { re: /\boverloaded\b/i, codes: ["OVERLOADED_DEFENDER"], label: "overloaded" },
  { re: /\btrapped\b/i, codes: ["TRAPPED_PIECE", "MATERIAL_LOSS"], label: "trapped" },
  { re: /\bbishop\s+pair\b/i, codes: ["BISHOP_PAIR"], label: "bishop pair" },
  { re: /\bpawn\s+break\b/i, codes: ["PAWN_BREAK"], label: "pawn break" },
  { re: /\ben\s+passant\b/i, codes: [], label: "en passant" },
];

function stripMoveDecor(tok: string): string {
  return tok.replace(/[!?#+]+$/g, "");
}

function squareToIndex(sq: string): number {
  const file = sq.charCodeAt(0) - 97;
  const rank = sq.charCodeAt(1) - 49;
  return rank * 8 + file;
}

function isNegatedBefore(text: string, index: number): boolean {
  const prefix = text.slice(Math.max(0, index - 22), index).toLowerCase();
  return /\b(?:no|not|never|avoids?|without|prevents?|wasn't|isn't|instead of|misses?)\s+$/.test(prefix);
}

function collectAllowedBoards(moment: KeyMoment): Chess[] {
  const boards: Chess[] = [];
  for (const fen of [moment.rootFen, moment.afterPlayedFen]) {
    const setup = parseFen(fen);
    if (setup.isErr) continue;
    const pos = Chess.fromSetup(setup.value);
    if (!pos.isErr) boards.push(pos.value);
  }
  if (moment.witnessPv.length > 0) {
    const setup = parseFen(moment.rootFen);
    if (!setup.isErr) {
      const posRes = Chess.fromSetup(setup.value);
      if (!posRes.isErr) {
        const pos = posRes.value;
        for (const san of moment.witnessPv) {
          const mv = parseSanMove(pos, san);
          if (!mv) break;
          pos.play(mv);
          boards.push(pos.clone());
        }
      }
    }
  }
  return boards;
}

/**
 * 7-gate zero-token deterministic Claim Verifier for Tier 1 Batch Digest moments:
 * 1. Schema & fact_refs binding
 * 2. SAN token whitelist (blocks off-witness extrapolations)
 * 3. Piece-on-square grounding (root, after-played, or witness PV boards)
 * 4. Closed-world motif allowlist
 * 5. Verdict polarity guard
 * 6. Numeric & eval tolerance (±0.15 pawns, ±2%, exact mate count)
 * 7. Study fidelity & missing-data explorer guard
 */
export function verifyDigestMoment(args: {
  readonly draft: DraftDigestMoment;
  readonly moment: KeyMoment;
  readonly explorerAvailable: boolean;
}): MomentVerificationResult {
  const { draft, moment, explorerAvailable } = args;
  const reasons: string[] = [];
  const prose = `${draft.headline} ${draft.why} ${draft.whyNotPlayed ?? ""} ${draft.betterPlan ?? ""} ${draft.plan}`.trim();

  // Gate 1: Schema & citation binding
  if (!draft.headline.trim() || !draft.why.trim()) {
    reasons.push("Gate 1: Missing required headline or why text.");
  }
  const validFactIds = new Set(moment.facts.map((f) => f.id));
  if (!Array.isArray(draft.fact_refs) || draft.fact_refs.length === 0) {
    reasons.push("Gate 1: Moment cites no fact_refs.");
  } else {
    for (const ref of draft.fact_refs) {
      if (!validFactIds.has(ref)) {
        reasons.push(`Gate 1: Unknown fact_refs ID "${ref}".`);
      }
    }
  }

  // Gate 2: SAN Token Whitelist
  const allowedSans = new Set<string>();
  allowedSans.add(stripMoveDecor(moment.playedSan));
  if (moment.bestSan) allowedSans.add(stripMoveDecor(moment.bestSan));
  if (moment.studyExpected) allowedSans.add(stripMoveDecor(moment.studyExpected));
  for (const m of moment.witnessPv) allowedSans.add(stripMoveDecor(m));
  for (const f of moment.facts) {
    for (const m of f.pv) allowedSans.add(stripMoveDecor(m));
  }
  const squareRanges = extractSquareContextRanges(prose);
  for (const match of prose.matchAll(SAN_TOKEN_RE)) {
    const tok = match[1];
    if (!tok || match.index === undefined) continue;
    const end = match.index + tok.length;
    if (squareRanges.some((r) => match.index! >= r.start && end <= r.end)) continue;
    const cleaned = stripMoveDecor(tok);
    if (!allowedSans.has(cleaned)) {
      reasons.push(`Gate 2: Off-witness or unsupported SAN move "${tok}".`);
    }
  }

  // Gate 3: Piece-on-Square Grounding
  const boards = collectAllowedBoards(moment);
  const checkOccupancy = (roleRaw: string, sqRaw: string) => {
    const role = roleRaw.toLowerCase();
    const sqIdx = squareToIndex(sqRaw.toLowerCase());
    if (boards.length === 0) return;
    const ok = boards.some((b) => b.board.get(sqIdx)?.role === role);
    if (!ok) {
      reasons.push(`Gate 3: No ${role} occupies ${sqRaw.toLowerCase()} in root or witness PV.`);
    }
  };
  for (const m of prose.matchAll(PIECE_ON_SQ_RE)) {
    if (m[1] && m[2]) checkOccupancy(m[1], m[2]);
  }
  for (const m of prose.matchAll(SQ_HYPHEN_PIECE_RE)) {
    if (m[1] && m[2]) checkOccupancy(m[2], m[1]);
  }

  // Gate 4: Closed-World Motif Allowlist
  const emittedCodes = new Set(moment.facts.map((f) => f.code));
  for (const rule of MOTIF_ALLOWLIST) {
    const hit = prose.match(rule.re);
    if (!hit || hit.index === undefined) continue;
    if (isNegatedBefore(prose, hit.index)) continue;
    if (rule.codes.length === 0 || !rule.codes.some((c) => emittedCodes.has(c))) {
      reasons.push(`Gate 4: Unemitted motif claim "${rule.label}" absent from VerifiedFacts.`);
    }
  }

  // Gate 5: Verdict Polarity Guard
  if (moment.judgment === "Blunder" || moment.judgment === "Mistake") {
    const hit = prose.match(PRAISE_RE);
    if (hit && hit.index !== undefined && !isNegatedBefore(prose, hit.index)) {
      const phrase = hit[0].toLowerCase();
      const ctx = prose.slice(Math.max(0, hit.index - 28), Math.min(prose.length, hit.index + hit[0].length + 28));
      const refersToBest =
        phrase === "best move" &&
        moment.bestSan !== null &&
        moment.bestSan !== moment.playedSan &&
        ctx.includes(stripMoveDecor(moment.bestSan)) &&
        !ctx.includes(stripMoveDecor(moment.playedSan));
      if (!refersToBest) {
        reasons.push(`Gate 5: Praised a ${moment.judgment.toLowerCase()} ("${hit[0]}").`);
      }
    }
  } else if (moment.judgment === "Good") {
    const hit = prose.match(ERROR_RE);
    if (hit && hit.index !== undefined && !isNegatedBefore(prose, hit.index)) {
      reasons.push(`Gate 5: Called a sound move an error ("${hit[0]}").`);
    }
  }

  // Gate 6: Numeric & Evaluation Tolerance (±0.15 pawns, ±2%, exact mate count)
  const allowedPawns: number[] = [];
  if (moment.evalBeforeWhiteCp !== null) allowedPawns.push(moment.evalBeforeWhiteCp / 100, -moment.evalBeforeWhiteCp / 100);
  if (moment.evalAfterWhiteCp !== null) allowedPawns.push(moment.evalAfterWhiteCp / 100, -moment.evalAfterWhiteCp / 100);
  for (const m of prose.matchAll(EVAL_NUM_RE)) {
    const val = Number(m[1]);
    if (!Number.isFinite(val)) continue;
    if (allowedPawns.length === 0 || !allowedPawns.some((a) => Math.abs(a - val) <= 0.15)) {
      reasons.push(`Gate 6: Evaluation "${m[1]}" outside ±0.15 pawn tolerance.`);
    }
  }

  const allowedPcts: number[] = [Math.round(moment.winPctLoss)];
  for (const f of moment.facts) {
    for (const pm of f.summary.matchAll(/\b(\d{1,3})\s*%/g)) {
      allowedPcts.push(Number(pm[1]));
    }
  }
  for (const m of prose.matchAll(PCT_NUM_RE)) {
    const val = Number(m[1]);
    if (!allowedPcts.some((a) => Math.abs(a - val) <= 2)) {
      reasons.push(`Gate 6: Percentage "${val}%" outside ±2% tolerance.`);
    }
  }

  for (const m of prose.matchAll(MATE_NUM_RE)) {
    if (m.index !== undefined && isNegatedBefore(prose, m.index)) continue;
    const claimedMate = Number(m[1]);
    const actualMate = moment.evalAfterMate !== null ? Math.abs(moment.evalAfterMate) : null;
    if (actualMate === null || actualMate !== claimedMate) {
      reasons.push(`Gate 6: Mate-in-${claimedMate} mismatch (engine mate=${actualMate ?? "none"}).`);
    }
  }

  // Gate 7: Study Fidelity & Missing-Data Guard
  if (!explorerAvailable) {
    const expHit = prose.match(EXPLORER_CLAIM_RE);
    if (expHit) {
      reasons.push(`Gate 7: Opening Explorer unavailable; blocked popularity claim "${expHit[0]}".`);
    }
  }
  if (moment.studyExpected && /\bstudy\b/i.test(prose)) {
    if (!prose.includes(stripMoveDecor(moment.studyExpected)) && !prose.includes(moment.studyExpected)) {
      reasons.push(`Gate 7: Study referenced without expected move "${moment.studyExpected}".`);
    }
  }

  return { ok: reasons.length === 0, reasons };
}

export function verifyGameDigest(args: {
  readonly draft: DraftGameDigest;
  readonly moments: readonly KeyMoment[];
  readonly explorerAvailable: boolean;
}): {
  readonly passed: DraftDigestMoment[];
  readonly failed: { readonly moment: KeyMoment; readonly reasons: readonly string[] }[];
} {
  const byId = new Map(args.draft.moments.map((m) => [m.id, m]));
  const passed: DraftDigestMoment[] = [];
  const failed: { moment: KeyMoment; reasons: readonly string[] }[] = [];

  for (const km of args.moments) {
    const cand = byId.get(km.id) ?? args.draft.moments.find((m) => m.ply === km.ply);
    if (!cand) {
      failed.push({ moment: km, reasons: [`Gate 1: Missing moment ${km.id} (ply ${km.ply}).`] });
      continue;
    }
    const res = verifyDigestMoment({ draft: cand, moment: km, explorerAvailable: args.explorerAvailable });
    if (res.ok) passed.push(cand);
    else failed.push({ moment: km, reasons: res.reasons });
  }
  return { passed, failed };
}
