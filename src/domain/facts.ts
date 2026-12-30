import { attacks, between, pawnAttacks, ray } from "chessops/attacks";
import { Chess } from "chessops/chess";
import { makeFen, parseFen } from "chessops/fen";
import { makeSan, parseSan } from "chessops/san";
import { SquareSet } from "chessops/squareSet";
import { squareFile, squareRank } from "chessops/util";
import { extractMotifsFast } from "./blood-motifs.js";
import type { NormalizedPly } from "./deviation.js";
import { scoreToCeiledWhiteCp, type JudgmentName } from "./lila-scoring.js";
import type { Color, Deviation, EngineScore, PositionKey, SanMove, ValidatedFen } from "./types.js";

export type FactCategory =
  | "tactic_refutation"
  | "prophylaxis"
  | "plan_delta"
  | "pawn_break"
  | "piece_function"
  | "study_grounding"
  | "rating_trap"
  | "endgame_tb"
  | "time_trouble";

export type FactCode =
  | "FORK"
  | "PIN"
  | "SKEWER"
  | "HANGING_PIECE"
  | "DOUBLE_ATTACK"
  | "DISCOVERED_ATTACK"
  | "BACK_RANK"
  | "CHECKMATE_THREAT"
  | "MATERIAL_LOSS"
  | "TRAPPED_PIECE"
  | "OVERLOADED_DEFENDER"
  | "PAWN_BREAK"
  | "OPEN_FILE"
  | "PASSED_PAWN"
  | "CENTER_CONTROL"
  | "KING_SAFETY"
  | "BISHOP_PAIR"
  | "QUIET_DEFENSE"
  | "CONVERSION_SLIP"
  | "PLAYER_DEV"
  | "OPP_DEV"
  | "IN_BOOK"
  | "POPULAR_BLUNDER"
  | "TB_WIN"
  | "TB_DRAW"
  | "TB_LOSS"
  | "CURSED_WIN"
  | "BLESSED_LOSS"
  | "TIME_SCRAMBLE"
  | "IMPULSIVE_MOVE";

export interface VerifiedFact {
  readonly id: string;
  readonly category: FactCategory;
  readonly code: FactCode;
  readonly plyScope: string;
  readonly pvFrom: "root" | "after_played";
  readonly actors: readonly string[];
  readonly pv: readonly SanMove[];
  readonly summary: string;
  readonly studyChapter?: string;
  readonly studyExpected?: SanMove;
  readonly studyNote?: string;
}

export interface KeyMoment {
  readonly id: string;
  readonly ply: number;
  readonly moveNumber: number;
  readonly mover: Color;
  readonly playedSan: SanMove;
  readonly bestSan: SanMove | null;
  readonly judgment: JudgmentName | "Study" | "Good";
  readonly evalBeforeWhiteCp: number | null;
  readonly evalAfterWhiteCp: number | null;
  readonly evalAfterMate: number | null;
  readonly winPctLoss: number;
  readonly clockSec: number | null;
  readonly timeSpentSec: number | null;
  readonly rootFen: ValidatedFen;
  readonly afterPlayedFen: ValidatedFen;
  readonly witnessPv: readonly SanMove[];
  readonly pvFrom: "root" | "after_played";
  readonly studyChapter: string | null;
  readonly studyExpected: SanMove | null;
  readonly studyNote: string | null;
  readonly facts: readonly VerifiedFact[];
  readonly deterministicFallback: string;
  readonly whyNotPlayedFallback?: string;
  readonly betterPlanFallback?: string;
}

const PIECE_VAL: Record<"pawn" | "knight" | "bishop" | "rook" | "queen" | "king", number> = {
  pawn: 1,
  knight: 3,
  bishop: 3,
  rook: 5,
  queen: 9,
  king: 100,
};

const FILES = "abcdefgh";

function sqName(sq: number): string {
  return `${FILES[sq & 7]}${(sq >> 3) + 1}`;
}

/** 4-field legal-EP EPD canonical key (clears pseudo-legal en passant squares). */
export function toCanonicalEpd(fen: string): PositionKey | null {
  const setup = parseFen(fen);
  if (setup.isErr) return null;
  const pos = Chess.fromSetup(setup.value);
  if (pos.isErr) return null;
  return makeFen(pos.value.toSetup(), { epd: true }) as PositionKey;
}

function parsePos(fen: string): Chess | null {
  const setup = parseFen(fen);
  if (setup.isErr) return null;
  const pos = Chess.fromSetup(setup.value);
  return pos.isErr ? null : pos.value;
}

function attacksOf(pos: Chess, sq: number, occ: SquareSet): SquareSet {
  const p = pos.board.get(sq);
  if (!p) return SquareSet.empty();
  return p.role === "pawn" ? pawnAttacks(p.color, sq) : attacks(p, sq, occ);
}

/** Returns true if removing `sq` exposes own king to a sliding enemy piece (piece is pinned). */
function isPinnedToOwnKing(pos: Chess, sq: number, color: Color): boolean {
  const kingSq = pos.board.kingOf(color);
  if (kingSq === undefined || sq === kingSq) return false;
  const line = ray(kingSq, sq);
  if (line.isEmpty()) return false;
  const betweenK = between(kingSq, sq);
  if (!betweenK.intersect(pos.board.occupied).isEmpty()) return false;

  const opp: Color = color === "white" ? "black" : "white";
  const occWithout = pos.board.occupied.without(sq);
  const sliders = pos.board[opp].intersect(pos.board.rook.union(pos.board.bishop).union(pos.board.queen));
  for (const attackerSq of sliders.intersect(line)) {
    const p = pos.board.get(attackerSq);
    if (!p) continue;
    if (attacks(p, attackerSq, occWithout).has(kingSq)) return true;
  }
  return false;
}

function attackersTo(pos: Chess, targetSq: number, color: Color, occ: SquareSet): number[] {
  const list: number[] = [];
  for (const sq of pos.board[color].intersect(occ)) {
    if (isPinnedToOwnKing(pos, sq, color)) continue;
    if (attacksOf(pos, sq, occ).has(targetSq)) list.push(sq);
  }
  return list.sort((a, b) => {
    const pa = pos.board.get(a)?.role ?? "king";
    const pb = pos.board.get(b)?.role ?? "king";
    return PIECE_VAL[pa] - PIECE_VAL[pb];
  });
}

/**
 * Lightweight Static Exchange Evaluation (SEE) with X-ray pin filtering.
 * Returns net material gain (in pawns) for `attackerColor` capturing on `targetSq`.
 */
export function computeSee(pos: Chess, targetSq: number, attackerSq: number): number {
  const target = pos.board.get(targetSq);
  const attacker = pos.board.get(attackerSq);
  if (!target || !attacker || target.color === attacker.color) return 0;

  let occ = pos.board.occupied.without(attackerSq);
  const gains: number[] = [PIECE_VAL[target.role]];
  let currentPieceVal = PIECE_VAL[attacker.role];
  let side: Color = target.color;

  for (let depth = 1; depth < 12; depth++) {
    const atks = attackersTo(pos, targetSq, side, occ);
    const nextSq = atks[0];
    if (nextSq === undefined) break;
    const nextP = pos.board.get(nextSq);
    if (!nextP) break;
    gains.push(currentPieceVal - gains[depth - 1]!);
    if (Math.max(-gains[depth - 1]!, gains[depth]!) < 0) break;
    currentPieceVal = PIECE_VAL[nextP.role];
    occ = occ.without(nextSq);
    side = side === "white" ? "black" : "white";
  }

  for (let i = gains.length - 2; i >= 0; i--) {
    gains[i] = -Math.max(-gains[i]!, gains[i + 1]!);
  }
  return gains[0] ?? 0;
}

/** Detects hanging pieces (SEE-positive capture against undefended/under-defended piece). */
function detectHangingTargets(pos: Chess, attackerColor: Color): { sq: string; role: string }[] {
  const victimColor: Color = attackerColor === "white" ? "black" : "white";
  const out: { sq: string; role: string }[] = [];
  for (const sq of pos.board[victimColor]) {
    const p = pos.board.get(sq);
    if (!p || p.role === "king") continue;
    const atks = attackersTo(pos, sq, attackerColor, pos.board.occupied);
    if (atks.length === 0) continue;
    const defs = attackersTo(pos, sq, victimColor, pos.board.occupied);
    if (defs.length === 0 || computeSee(pos, sq, atks[0]!) >= 2) {
      out.push({ sq: sqName(sq), role: p.role });
    }
  }
  return out;
}

/** Detects fork / double attack by side `color` attacking >=2 valuable or hanging enemy pieces. */
function detectFork(pos: Chess, color: Color): { from: string; targets: string[] } | null {
  const opp: Color = color === "white" ? "black" : "white";
  for (const sq of pos.board[color]) {
    const p = pos.board.get(sq);
    if (!p || p.role === "king") continue;
    const hits = attacksOf(pos, sq, pos.board.occupied).intersect(pos.board[opp]);
    const valuable: string[] = [];
    for (const t of hits) {
      const tp = pos.board.get(t);
      if (!tp) continue;
      const defs = attackersTo(pos, t, opp, pos.board.occupied);
      if (tp.role === "king" || tp.role === "queen" || tp.role === "rook" || (defs.length === 0 && PIECE_VAL[tp.role] >= 3)) {
        valuable.push(sqName(t));
      }
    }
    if (valuable.length >= 2) {
      return { from: sqName(sq), targets: valuable.slice(0, 3) };
    }
  }
  return null;
}

/** Detects an active absolute pin by side `color` against opponent's king. */
function detectAbsolutePin(pos: Chess, color: Color): { pinner: string; pinned: string; king: string } | null {
  const opp: Color = color === "white" ? "black" : "white";
  const kingSq = pos.board.kingOf(opp);
  if (kingSq === undefined) return null;
  for (const sq of pos.board[opp]) {
    if (sq === kingSq) continue;
    const p = pos.board.get(sq);
    if (!p || p.role === "king") continue;
    if (!isPinnedToOwnKing(pos, sq, opp)) continue;
    const occWithout = pos.board.occupied.without(sq);
    const line = ray(kingSq, sq);
    const sliders = pos.board[color].intersect(pos.board.rook.union(pos.board.bishop).union(pos.board.queen));
    for (const aSq of sliders.intersect(line)) {
      const ap = pos.board.get(aSq);
      if (ap && attacks(ap, aSq, occWithout).has(kingSq)) {
        return { pinner: sqName(aSq), pinned: sqName(sq), king: sqName(kingSq) };
      }
    }
  }
  return null;
}

/** Detects an active skewer by side `color` attacking a high-value enemy piece with a lesser valuable target behind it. */
function detectSkewer(pos: Chess, color: Color): { attacker: string; front: string; behind: string } | null {
  const opp: Color = color === "white" ? "black" : "white";
  const occ = pos.board.occupied;
  const sliders = pos.board[color].intersect(pos.board.bishop.union(pos.board.rook).union(pos.board.queen));
  for (const aSq of sliders) {
    const ap = pos.board.get(aSq);
    if (!ap) continue;
    const hits = attacks(ap, aSq, occ).intersect(pos.board[opp]);
    for (const firstSq of hits) {
      const fp = pos.board.get(firstSq);
      if (!fp || (fp.role !== "king" && fp.role !== "queen" && fp.role !== "rook")) continue;
      const df = Math.sign(squareFile(firstSq) - squareFile(aSq));
      const dr = Math.sign(squareRank(firstSq) - squareRank(aSq));
      let f = squareFile(firstSq) + df;
      let r = squareRank(firstSq) + dr;
      while (f >= 0 && f < 8 && r >= 0 && r < 8) {
        const sq = r * 8 + f;
        const bp = pos.board.get(sq);
        if (bp) {
          if (
            bp.color === opp &&
            PIECE_VAL[bp.role] < PIECE_VAL[fp.role] &&
            (PIECE_VAL[bp.role] >= 3 || attackersTo(pos, sq, opp, occ).length === 0)
          ) {
            return { attacker: sqName(aSq), front: sqName(firstSq), behind: sqName(sq) };
          }
          break;
        }
        f += df;
        r += dr;
      }
    }
  }
  return null;
}

/** Detects a discovered attack threat where vacating one piece exposes an enemy king or queen to a slider. */
function detectDiscoveredAttack(pos: Chess, color: Color): { blocker: string; slider: string; target: string } | null {
  const opp: Color = color === "white" ? "black" : "white";
  const occ = pos.board.occupied;
  const sliders = pos.board[color].intersect(pos.board.bishop.union(pos.board.rook).union(pos.board.queen));
  const targets = pos.board[opp].intersect(pos.board.king.union(pos.board.queen));
  for (const sSq of sliders) {
    const sp = pos.board.get(sSq);
    if (!sp) continue;
    for (const tSq of targets) {
      const line = ray(sSq, tSq);
      if (line.isEmpty()) continue;
      if (!attacks(sp, sSq, SquareSet.empty()).has(tSq)) continue;
      const blockers = between(sSq, tSq).intersect(occ);
      if (blockers.size() !== 1) continue;
      const bSq = blockers.first();
      if (bSq === undefined) continue;
      const bp = pos.board.get(bSq);
      if (!bp || bp.color !== color || bp.role === "king") continue;
      if (isPinnedToOwnKing(pos, bSq, color)) continue;
      return { blocker: sqName(bSq), slider: sqName(sSq), target: sqName(tSq) };
    }
  }
  return null;
}

/** Detects an attacked minor/major piece with zero safe escape squares. */
function detectTrappedPiece(pos: Chess, victimColor: Color): { sq: string; role: string } | null {
  const opp: Color = victimColor === "white" ? "black" : "white";
  const fenParts = makeFen(pos.toSetup()).split(" ");
  fenParts[1] = victimColor === "white" ? "w" : "b";
  fenParts[3] = "-";
  const flipped = parsePos(fenParts.join(" "));
  if (!flipped || flipped.isCheck()) return null;

  const occ = pos.board.occupied;
  const allDests = flipped.allDests();
  for (const sq of pos.board[victimColor]) {
    const p = pos.board.get(sq);
    if (!p || p.role === "pawn" || p.role === "king") continue;
    const atks = attackersTo(pos, sq, opp, occ);
    if (atks.length === 0) continue;
    const dests = allDests.get(sq);
    if (!dests || dests.isEmpty()) {
      return { sq: sqName(sq), role: p.role };
    }
    let hasSafeEscape = false;
    for (const dest of dests) {
      const trial = flipped.clone();
      trial.play({ from: sq, to: dest });
      const oppAtks = attackersTo(trial, dest, opp, trial.board.occupied);
      if (oppAtks.length === 0 || computeSee(trial, dest, oppAtks[0]!) <= 0) {
        hasSafeEscape = true;
        break;
      }
    }
    if (!hasSafeEscape) {
      return { sq: sqName(sq), role: p.role };
    }
  }
  return null;
}

/** Counterfactual leave-one-out check for an overloaded enemy defender. */
function detectOverloadedDefender(pos: Chess, color: Color): { defender: string; guards: string[] } | null {
  const opp: Color = color === "white" ? "black" : "white";
  for (const defSq of pos.board[opp]) {
    const dp = pos.board.get(defSq);
    if (!dp || dp.role === "king") continue;
    const guarded = attacksOf(pos, defSq, pos.board.occupied).intersect(pos.board[opp]);
    const critical: string[] = [];
    for (const targetSq of guarded) {
      const tp = pos.board.get(targetSq);
      if (!tp || tp.role === "king") continue;
      const atks = attackersTo(pos, targetSq, color, pos.board.occupied);
      if (atks.length === 0) continue;
      const defsWith = attackersTo(pos, targetSq, opp, pos.board.occupied).length;
      const defsWithout = attackersTo(pos, targetSq, opp, pos.board.occupied.without(defSq)).length;
      if (defsWithout < defsWith && defsWithout < atks.length) {
        critical.push(sqName(targetSq));
      }
    }
    if (critical.length >= 2) {
      return { defender: sqName(defSq), guards: critical.slice(0, 2) };
    }
  }
  return null;
}

/** Detects a legal pawn break (pawn push attacking an enemy pawn with SEE >= 0). */
function detectPawnBreak(pos: Chess, color: Color): { san: SanMove; to: string } | null {
  const opp: Color = color === "white" ? "black" : "white";
  const oppPawns = pos.board[opp].intersect(pos.board.pawn);
  if (pos.turn !== color) return null;
  for (const [from, dests] of pos.allDests()) {
    const p = pos.board.get(from);
    if (!p || p.role !== "pawn") continue;
    for (const to of dests) {
      if (pos.board.get(to)) continue;
      if (pawnAttacks(color, to).intersect(oppPawns).isEmpty()) continue;
      const test = pos.clone();
      test.play({ from, to });
      const oppAtks = attackersTo(test, to, opp, test.board.occupied);
      if (oppAtks.length === 0 || computeSee(test, to, oppAtks[0]!) <= 0) {
        const san = makeSan(pos, { from, to }) as SanMove;
        return { san, to: sqName(to) };
      }
    }
  }
  return null;
}

function detectBackRankWeakness(pos: Chess, victimColor: Color): string | null {
  const kingSq = pos.board.kingOf(victimColor);
  if (kingSq === undefined) return null;
  const backRank = victimColor === "white" ? 0 : 7;
  if (squareRank(kingSq) !== backRank) return null;
  const escapeRank = victimColor === "white" ? 1 : 6;
  const kf = squareFile(kingSq);
  const blocked = [-1, 0, 1].every((df) => {
    const f = kf + df;
    if (f < 0 || f > 7) return true;
    const escSq = escapeRank * 8 + f;
    const p = pos.board.get(escSq);
    return p?.color === victimColor && p.role === "pawn";
  });
  return blocked ? sqName(kingSq) : null;
}

function validatePvFromFen(startFen: string, rawPv: readonly string[]): SanMove[] {
  const pos = parsePos(startFen);
  if (!pos) return [];
  const valid: SanMove[] = [];
  for (const tok of rawPv.slice(0, 8)) {
    const clean = tok.replace(/[!?]+$/g, "");
    const mv = parseSan(pos, clean);
    if (!mv) break;
    valid.push(makeSan(pos, mv) as SanMove);
    pos.play(mv);
  }
  return valid;
}

export function replayVerifyFact(fact: VerifiedFact, rootFen: string, afterPlayedFen?: string): boolean {
  const baseFen = fact.pvFrom === "after_played" && afterPlayedFen ? afterPlayedFen : rootFen;
  const pos = parsePos(baseFen);
  if (!pos) return false;
  for (const san of fact.pv) {
    const mv = parseSan(pos, san);
    if (!mv) return false;
    pos.play(mv);
  }
  return true;
}

export function extractMomentFacts(args: {
  readonly ply: NormalizedPly;
  readonly deviation: Deviation;
}): VerifiedFact[] {
  const { ply, deviation } = args;
  const facts: VerifiedFact[] = [];
  let seq = 1;
  const push = (f: Omit<VerifiedFact, "id">) => {
    if (facts.length >= 6) return;
    facts.push({ id: `F${seq++}`, ...f });
  };

  const opp: Color = ply.mover === "white" ? "black" : "white";
  const rootPos = parsePos(ply.fenBefore);
  const afterPos = parsePos(ply.fenAfter);
  const rootMotifs = extractMotifsFast(ply.fenBefore);
  const afterMotifs = extractMotifsFast(ply.fenAfter);
  const validatedVariation = validatePvFromFen(ply.fenBefore, ply.variation);

  // 1. Study grounding fact (always first when relevant)
  if (deviation.kind !== "none" && deviation.ply === ply.ply) {
    const isPlayer = deviation.kind === "player";
    const note = deviation.expected.notesVerbatim[0];
    push({
      category: "study_grounding",
      code: isPlayer ? "PLAYER_DEV" : "OPP_DEV",
      plyScope: "root",
      pvFrom: "root",
      actors: [],
      pv: validatePvFromFen(ply.fenBefore, [deviation.expected.expectedSan]),
      studyChapter: deviation.expected.chapterName,
      studyExpected: deviation.expected.expectedSan,
      studyNote: note,
      summary: isPlayer
        ? `Left your Study "${deviation.expected.chapterName}" (expected ${deviation.expected.expectedSan}${note ? `: "${note}"` : ""}).`
        : `Opponent left your Study "${deviation.expected.chapterName}" (expected ${deviation.expected.expectedSan}).`,
    });
  }

  // 2. Time trouble / impulsive move diagnostic
  if (ply.clockSec !== null && ply.clockSec < 30 && ply.judgment) {
    push({
      category: "time_trouble",
      code: "TIME_SCRAMBLE",
      plyScope: "root",
      pvFrom: "root",
      actors: [],
      pv: [],
      summary: `Low clock (${Math.round(ply.clockSec)}s left) contributed to this ${ply.judgment.toLowerCase()}.`,
    });
  } else if (ply.timeSpentSec !== null && ply.timeSpentSec <= 4 && (ply.judgment === "Mistake" || ply.judgment === "Blunder")) {
    push({
      category: "time_trouble",
      code: "IMPULSIVE_MOVE",
      plyScope: "root",
      pvFrom: "root",
      actors: [],
      pv: [],
      summary: `Played quickly (${ply.timeSpentSec.toFixed(0)}s spent) on a critical moment.`,
    });
  }

  // 3. Tactical facts after played move
  if (afterPos) {
    if (ply.evalAfter?.kind === "mate" && ply.evalAfter.whiteSign * (ply.mover === "white" ? 1 : -1) < 0) {
      push({
        category: "tactic_refutation",
        code: "CHECKMATE_THREAT",
        plyScope: "after_played",
        pvFrom: "after_played",
        actors: [],
        pv: [],
        summary: `Allows forced checkmate in ${ply.evalAfter.mateIn} for ${opp}.`,
      });
    }

    const fork = detectFork(afterPos, opp);
    if (fork) {
      push({
        category: "tactic_refutation",
        code: "FORK",
        plyScope: "after_played",
        pvFrom: "after_played",
        actors: [fork.from, ...fork.targets],
        pv: [],
        summary: `Opponent piece on ${fork.from} hits both ${fork.targets.join(" and ")} (fork).`,
      });
    }

    const pin = detectAbsolutePin(afterPos, opp);
    if (pin) {
      push({
        category: "tactic_refutation",
        code: "PIN",
        plyScope: "after_played",
        pvFrom: "after_played",
        actors: [pin.pinner, pin.pinned, pin.king],
        pv: [],
        summary: `Opponent piece on ${pin.pinner} pins the piece on ${pin.pinned} to the king on ${pin.king}.`,
      });
    }

    const skewer = detectSkewer(afterPos, opp);
    if (skewer && ply.winPctLoss >= 5) {
      push({
        category: "tactic_refutation",
        code: "SKEWER",
        plyScope: "after_played",
        pvFrom: "after_played",
        actors: [skewer.attacker, skewer.front, skewer.behind],
        pv: [],
        summary: `Opponent piece on ${skewer.attacker} skewers ${skewer.front} with ${skewer.behind} behind it.`,
      });
    }

    const disc = detectDiscoveredAttack(afterPos, opp);
    if (disc && ply.winPctLoss >= 8) {
      push({
        category: "tactic_refutation",
        code: "DISCOVERED_ATTACK",
        plyScope: "after_played",
        pvFrom: "after_played",
        actors: [disc.blocker, disc.slider, disc.target],
        pv: [],
        summary: `Moving ${disc.blocker} opens a discovered attack from ${disc.slider} toward ${disc.target}.`,
      });
    }

    const trapped = ply.winPctLoss >= 8 ? detectTrappedPiece(afterPos, ply.mover) : null;
    if (trapped) {
      push({
        category: "tactic_refutation",
        code: "TRAPPED_PIECE",
        plyScope: "after_played",
        pvFrom: "after_played",
        actors: [trapped.sq],
        pv: [],
        summary: `The ${trapped.role} on ${trapped.sq} is trapped with no safe retreat.`,
      });
    }

    const hanging = detectHangingTargets(afterPos, opp);
    if (hanging.length > 0 && (ply.winPctLoss >= 5 || afterMotifs.hangingMineCount > rootMotifs.hangingOppCount)) {
      const h = hanging[0]!;
      push({
        category: "tactic_refutation",
        code: "HANGING_PIECE",
        plyScope: "after_played",
        pvFrom: "after_played",
        actors: [h.sq],
        pv: [],
        summary: `Leaves the ${h.role} on ${h.sq} hanging or under-defended.`,
      });
    }

    const overloaded = detectOverloadedDefender(afterPos, opp);
    if (overloaded) {
      push({
        category: "piece_function",
        code: "OVERLOADED_DEFENDER",
        plyScope: "after_played",
        pvFrom: "after_played",
        actors: [overloaded.defender, ...overloaded.guards],
        pv: [],
        summary: `Defender on ${overloaded.defender} is overloaded guarding ${overloaded.guards.join(" and ")}.`,
      });
    }

    const backRankSq = detectBackRankWeakness(afterPos, ply.mover);
    if (backRankSq && ply.winPctLoss >= 10) {
      push({
        category: "tactic_refutation",
        code: "BACK_RANK",
        plyScope: "after_played",
        pvFrom: "after_played",
        actors: [backRankSq],
        pv: [],
        summary: `King on ${backRankSq} lacks an escape square on the back rank.`,
      });
    }
  }

  // 4. Conversion slip guard (still winning, gave back buffer)
  if (ply.conversionSlip) {
    push({
      category: "plan_delta",
      code: "CONVERSION_SLIP",
      plyScope: "root",
      pvFrom: "root",
      actors: [],
      pv: validatedVariation,
      summary: "Still winning, but gave back some margin; simplify cleanly.",
    });
  }

  // 5. Structural & plan facts on root / best continuation
  if (rootPos) {
    const pBreak = detectPawnBreak(rootPos, ply.mover);
    if (pBreak && facts.length < 5) {
      push({
        category: "pawn_break",
        code: "PAWN_BREAK",
        plyScope: "root",
        pvFrom: "root",
        actors: [pBreak.to],
        pv: validatePvFromFen(ply.fenBefore, [pBreak.san]),
        summary: `Pawn break ${pBreak.san} challenges the enemy pawn chain.`,
      });
    }

    if (rootMotifs.openFiles.length > 0 && facts.length < 5) {
      push({
        category: "plan_delta",
        code: "OPEN_FILE",
        plyScope: "root",
        pvFrom: "root",
        actors: [],
        pv: validatedVariation,
        summary: `Open ${rootMotifs.openFiles.slice(0, 2).join("/")} file${rootMotifs.openFiles.length > 1 ? "s" : ""} available for rooks.`,
      });
    }

    if (rootMotifs.passedPawns > 0 && facts.length < 5) {
      push({
        category: "plan_delta",
        code: "PASSED_PAWN",
        plyScope: "root",
        pvFrom: "root",
        actors: [],
        pv: validatedVariation,
        summary: `Position features ${rootMotifs.passedPawns} passed pawn${rootMotifs.passedPawns > 1 ? "s" : ""} to push or blockade.`,
      });
    }

    if (rootMotifs.kingInCenter && facts.length < 5) {
      push({
        category: "plan_delta",
        code: "KING_SAFETY",
        plyScope: "root",
        pvFrom: "root",
        actors: [],
        pv: validatedVariation,
        summary: "King is still near the center; prioritize safety before opening lines.",
      });
    }

    if (rootMotifs.hasBishopPair && facts.length < 5) {
      push({
        category: "plan_delta",
        code: "BISHOP_PAIR",
        plyScope: "root",
        pvFrom: "root",
        actors: [],
        pv: validatedVariation,
        summary: "Bishop pair favors opening the position cleanly.",
      });
    }
  }

  // Always guarantee >=1 grounded fact when a judgment or best move exists
  if (facts.length === 0) {
    if (ply.bestSan) {
      push({
        category: "prophylaxis",
        code: "QUIET_DEFENSE",
        plyScope: "root",
        pvFrom: "root",
        actors: [],
        pv: validatePvFromFen(ply.fenBefore, ply.variation.length > 0 ? ply.variation : [ply.bestSan]),
        summary: `Playing ${ply.bestSan} keeps stronger control${ply.winPctLoss > 0 ? ` (saves ~${Math.round(ply.winPctLoss)}% win chance)` : ""}.`,
      });
    } else {
      push({
        category: "plan_delta",
        code: "CENTER_CONTROL",
        plyScope: "root",
        pvFrom: "root",
        actors: [],
        pv: [],
        summary:
          rootMotifs.centerAttackBalance >= 0
            ? "Maintaining central balance was the main priority here."
            : "Opponent held more pressure on the central squares.",
      });
    }
  }

  return facts;
}

export function renderMomentFallback(moment: {
  readonly moveNumber: number;
  readonly playedSan: string;
  readonly bestSan: string | null;
  readonly judgment: string;
  readonly winPctLoss: number;
  readonly studyChapter: string | null;
  readonly studyExpected: string | null;
  readonly studyNote: string | null;
  readonly facts: readonly VerifiedFact[];
}): string {
  const parts: string[] = [];
  const isOppDev = moment.facts.some((f) => f.code === "OPP_DEV");
  if (moment.judgment === "Study" && moment.studyExpected) {
    parts.push(
      isOppDev
        ? `Move ${moment.moveNumber} (${moment.playedSan}): opponent deviated from your Study "${moment.studyChapter ?? "Study"}" (which covers ${moment.studyExpected}).`
        : `Move ${moment.moveNumber} (${moment.playedSan}): outside your Study "${moment.studyChapter ?? "Study"}", which recommends ${moment.studyExpected}.`,
    );
  } else {
    const lossNote = moment.winPctLoss >= 3 ? ` (-${Math.round(moment.winPctLoss)}% win chance)` : "";
    const bestNote = moment.bestSan && moment.bestSan !== moment.playedSan ? ` Better was ${moment.bestSan}.` : "";
    parts.push(`Move ${moment.moveNumber} (${moment.playedSan}): ${moment.judgment.toLowerCase()}${lossNote}.${bestNote}`);
  }
  const primary = moment.facts.find((f) => f.category !== "study_grounding") ?? moment.facts[0];
  if (primary) parts.push(primary.summary);
  if (moment.studyNote && !parts.some((p) => p.includes(moment.studyNote!))) {
    parts.push(`Study note: "${moment.studyNote}"`);
  }
  return parts.join(" ");
}

function scoreToWhiteCp(score: EngineScore | null): number | null {
  if (!score) return null;
  return scoreToCeiledWhiteCp(score);
}

export function extractKeyMoments(args: {
  readonly plies: readonly NormalizedPly[];
  readonly playerColor: Color;
  readonly deviation: Deviation;
  readonly maxMoments?: number;
}): KeyMoment[] {
  const maxMoments = Math.max(1, Math.min(10, args.maxMoments ?? 10));
  const candidates: { ply: NormalizedPly; priority: number; tag: JudgmentName | "Study" | "Good" }[] = [];

  for (const p of args.plies) {
    const isDev = args.deviation.kind !== "none" && args.deviation.ply === p.ply;
    const isMine = p.mover === args.playerColor;
    if (isDev && args.deviation.kind === "player") {
      candidates.push({ ply: p, priority: 1000 + p.winPctLoss, tag: "Study" });
    } else if (isMine && p.judgment === "Blunder") {
      candidates.push({ ply: p, priority: 800 + p.winPctLoss, tag: "Blunder" });
    } else if (isMine && p.judgment === "Mistake") {
      candidates.push({ ply: p, priority: 500 + p.winPctLoss, tag: "Mistake" });
    } else if (isMine && p.judgment === "Inaccuracy") {
      candidates.push({ ply: p, priority: 200 + p.winPctLoss, tag: "Inaccuracy" });
    } else if (isDev && args.deviation.kind === "opponent") {
      candidates.push({ ply: p, priority: 180, tag: "Study" });
    } else if (p.judgment === "Blunder") {
      candidates.push({ ply: p, priority: 120 + p.winPctLoss, tag: "Blunder" });
    }
  }

  // Ensure even a spotless or unanalyzed game has 1 calm anchor moment.
  if (candidates.length === 0 && args.plies.length > 0) {
    const mid = args.plies[Math.min(args.plies.length - 1, Math.floor(args.plies.length / 2))]!;
    candidates.push({ ply: mid, priority: 1, tag: "Good" });
  }

  const picked = candidates
    .sort((a, b) => b.priority - a.priority)
    .slice(0, maxMoments)
    .sort((a, b) => a.ply.ply - b.ply.ply);

  return picked.map((item, idx) => {
    const p = item.ply;
    const facts = extractMomentFacts({ ply: p, deviation: args.deviation });
    const isDev = args.deviation.kind !== "none" && args.deviation.ply === p.ply;
    const studyChapter = isDev ? args.deviation.expected.chapterName : null;
    const studyExpected = isDev ? args.deviation.expected.expectedSan : null;
    const studyNote = isDev ? (args.deviation.expected.notesVerbatim[0] ?? null) : null;
    const witnessPv = validatePvFromFen(p.fenBefore, p.variation.length > 0 ? p.variation : p.bestSan ? [p.bestSan] : []);
    const moveNumber = Math.ceil(p.ply / 2);
    const isOppDev = facts.some((f) => f.code === "OPP_DEV");
    const primaryTactic = facts.find((f) => f.category === "tactic_refutation" || f.category === "piece_function");
    const whyNotPlayedFallback =
      item.tag === "Study" && isOppDev
        ? `Opponent played ${p.san}, stepping away from your "${studyChapter ?? "Study"}" notes.`
        : item.tag === "Study" && studyExpected
          ? `${p.san} leaves your "${studyChapter ?? "Study"}" plan early (expected ${studyExpected}).`
          : primaryTactic
            ? `After ${p.san}, ${primaryTactic.summary.charAt(0).toLowerCase()}${primaryTactic.summary.slice(1)}`
            : p.winPctLoss >= 3
              ? `${p.san} lost about ${Math.round(p.winPctLoss)}% winning chances.`
              : `${p.san} gave up a little edge compared to the top move.`;
    const betterPlanFallback =
      item.tag === "Study" && !isOppDev && studyExpected
        ? `Stay in your "${studyChapter ?? "Study"}" preparation with ${studyExpected}.`
        : p.bestSan && p.bestSan !== p.san
          ? witnessPv.length > 1
            ? `Follows ${witnessPv.slice(0, 4).join(" ")}.`
            : `Keeps stronger control than ${p.san}.`
          : "Check opponent forcing checks and captures before committing.";

    const momentBase = {
      moveNumber,
      playedSan: p.san,
      bestSan: p.bestSan,
      judgment: item.tag,
      winPctLoss: p.winPctLoss,
      studyChapter,
      studyExpected,
      studyNote,
      facts,
    };

    return {
      id: `M${idx + 1}`,
      ply: p.ply,
      moveNumber,
      mover: p.mover,
      playedSan: p.san,
      bestSan: p.bestSan,
      judgment: item.tag,
      evalBeforeWhiteCp: scoreToWhiteCp(p.evalBefore),
      evalAfterWhiteCp: scoreToWhiteCp(p.evalAfter),
      evalAfterMate: p.evalAfter?.kind === "mate" ? p.evalAfter.mateIn * p.evalAfter.whiteSign : null,
      winPctLoss: p.winPctLoss,
      clockSec: p.clockSec,
      timeSpentSec: p.timeSpentSec,
      rootFen: p.fenBefore,
      afterPlayedFen: p.fenAfter,
      witnessPv,
      pvFrom: "root",
      studyChapter,
      studyExpected,
      studyNote,
      facts,
      deterministicFallback: renderMomentFallback(momentBase),
      whyNotPlayedFallback,
      betterPlanFallback,
    };
  });
}
