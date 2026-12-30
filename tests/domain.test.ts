import fs from "node:fs";
import { describe, expect, it } from "vitest";
import {
  asWhiteCp,
  parseRepertoirePgn,
  toMoverWinPct,
  toPositionKey,
  validateFen,
} from "../src/domain/chess-boundary.js";
import { findFirstDeviation, normalizeLichessEval, parseGamePlies } from "../src/domain/deviation.js";
import { assemblePacket, renderDeterministicNote } from "../src/domain/evidence.js";
import { verifyCoachingNote } from "../src/domain/faithfulness.js";
import { extractMotifs } from "../src/domain/motifs.js";
import {
  applyLiveGameFsrs,
  inferRatingBand,
  scorePriority,
} from "../src/domain/personalization.js";
import {
  buildGamebookChapterPgn,
  checkStudyImportResponse,
  sanitizeLichessPgnText,
} from "../src/domain/study-export.js";
import type { PositionKey, SanMove, ValidatedFen } from "../src/domain/types.js";

describe("chess-boundary", () => {
  it("rejects a 33-piece FEN that chessops Chess.fromSetup alone accepts", () => {
    const bad33 = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
    const extraPawn = "rnbqkbnr/pppppppp/8/8/4P3/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
    expect(typeof validateFen(bad33)).toBe("string");
    const res = validateFen(extraPawn);
    expect(typeof res).toBe("object");
    if (typeof res === "object") expect(res.error).toMatch(/33/);
  });

  it("strips pseudo-legal en passant squares and matches QGD transpositions", () => {
    const afterE4 = validateFen("rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq e3 0 1") as ValidatedFen;
    expect(toPositionKey(afterE4)).not.toContain("e3");

    const qgdMain = parseGamePlies({ pgn: "1. d4 d5 2. c4 e6 3. Nc3 Nf6 *" });
    const qgdViaEnglish = parseGamePlies({ pgn: "1. c4 e6 2. Nc3 Nf6 3. d4 d5 *" });
    expect(qgdViaEnglish[5]?.fenAfter).not.toBe(qgdMain[5]?.fenAfter);
    expect(toPositionKey(qgdViaEnglish[5]!.fenAfter)).toBe(toPositionKey(qgdMain[5]!.fenAfter));
  });

  it("preserves nested variations, Study notes, arrows, and real WCC 2026 study fixture", () => {
    const rep = parseRepertoirePgn(
      `[ChapterId "ch1"]\n[ChapterName "Polish Ideas"]\n1. b4 g6 2. Bb2 Nf6 3. c4 { Clamp d5 [%cal Gc4d5] } (1. d4 d5 2. c4 e6) *`,
      "study1",
    );
    expect(rep.skippedInvalid).toBe(0);
    expect(rep.nodes.size).toBeGreaterThanOrEqual(5);
    const notes = [...rep.nodes.values()].flatMap((n) => n.notesVerbatim);
    expect(notes.some((n) => n.includes("Clamp d5"))).toBe(true);
    const shapes = [...rep.nodes.values()].flatMap((n) => n.shapes);
    expect(shapes).toContain("Gc4d5");

    if (fs.existsSync("/tmp/public_study.pgn")) {
      const sample = fs.readFileSync("/tmp/public_study.pgn", "utf8").split("\n[Event ")[0] ?? "";
      if (sample.includes("1.")) {
        const real = parseRepertoirePgn(sample, "wcc");
        expect(real.skippedInvalid).toBe(0);
        expect(real.nodes.size).toBeGreaterThan(20);
      }
    }
  });
});

describe("deviation & NDJSON normalization", () => {
  it("normalizes Lichess NDJSON .eval, .cp, and .mate fields", () => {
    expect(normalizeLichessEval({ eval: -37 })).toEqual({ kind: "cp", whiteCp: -37 });
    expect(normalizeLichessEval({ cp: 120 })).toEqual({ kind: "cp", whiteCp: 120 });
    expect(normalizeLichessEval({ mate: -3 })).toEqual({ kind: "mate", mateIn: 3, whiteSign: -1 });
    expect(normalizeLichessEval(undefined)).toBeNull();
  });

  it("distinguishes player deviation from opponent deviation on transposed move order", () => {
    // Two chapters reaching the same QGD Position Key via different move orders,
    // with 4.Nf3 stored only under the QGD branch.
    const qgd = parseRepertoirePgn("1. d4 d5 2. c4 e6 3. Nc3 Nf6 4. Nf3 Be7 *", "s1");
    const englishPrefix = parseRepertoirePgn("1. c4 e6 2. Nc3 Nf6 3. d4 d5 *", "s2");
    const combined = new Map([...qgd.nodes, ...englishPrefix.nodes]);
    const whiteMiss = parseGamePlies({ pgn: "1. c4 e6 2. Nc3 Nf6 3. d4 d5 4. e3 Be7 *" });
    const d1 = findFirstDeviation({ moves: whiteMiss, repertoire: combined, playerColor: "white" });
    expect(d1.kind).toBe("player");
    if (d1.kind !== "none") {
      expect(d1.playedSan).toBe("e3");
      expect(d1.expected.expectedSan).toBe("Nf3");
    }

    const oppMiss = parseGamePlies({ pgn: "1. d4 d5 2. c4 c6 *" });
    const d2 = findFirstDeviation({ moves: oppMiss, repertoire: qgd.nodes, playerColor: "white" });
    expect(d2.kind).toBe("opponent");
    if (d2.kind !== "none") expect(d2.playedSan).toBe("c6");
  });
});

describe("faithfulness gate & motifs", () => {
  const startFen = validateFen("rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1") as ValidatedFen;
  const packet = assemblePacket({
    fen: startFen,
    sideToMove: "black",
    repertoireMatch: {
      studyId: "s1",
      chapterId: "c1",
      chapterName: "Caro-Kann",
      expectedSan: "c6" as SanMove,
      notesVerbatim: ["Contest d5 on move 2."],
      shapes: [],
      nags: [],
    },
    deviation: { kind: "none", lastMatchedPly: 1 },
    engine: {
      pass: 1,
      depth: 12,
      lines: [
        {
          id: "pv1",
          pvSan: ["c6", "d4", "d5"] as SanMove[],
          score: { kind: "cp", whiteCp: asWhiteCp(20) },
        },
      ],
      winPctLoss: 0,
    },
    humanStats: { kind: "none" },
  });

  it("extracts board motifs deterministically and renders non-empty fallback note", () => {
    const m = extractMotifs(startFen);
    expect(m.inCheck).toBe(false);
    expect(m.materialDelta).toBe(0);
    expect(renderDeterministicNote(packet)).toContain("Contest d5 on move 2.");
  });

  it("passes faithful prose containing bare squares (no false positive)", () => {
    const v = verifyCoachingNote({
      source: "cloudflare_workers_ai",
      packet,
      draft: {
        text: "Play c6 to prepare d5 while watching the weakness on f7.",
        claims: {
          citedMoves: ["c6"],
          citedSquares: ["f7"],
          evalVerdict: "equal",
          tacticClaims: [
            { description: "Prepares d5 challenge", backing: { kind: "engine_line", lineId: "pv1" } },
            { description: "Study theme", backing: { kind: "study_note", studyId: "s1", chapterId: "c1" } },
          ],
        },
      },
    });
    expect(v.kind).toBe("pass");
  });

  it("blocks illegal moves, flipped verdicts, and unbacked deep-calculation claims", () => {
    const v = verifyCoachingNote({
      source: "cloudflare_workers_ai",
      packet,
      draft: {
        text: "Play O-O-O to win a piece in 5 moves.",
        claims: {
          citedMoves: ["O-O-O"],
          citedSquares: [],
          evalVerdict: "winning",
          tacticClaims: [{ description: "Wins queen in 5 moves", backing: { kind: "unbacked" } }],
        },
      },
    });
    expect(v.kind).toBe("blocked");
    if (v.kind === "blocked") {
      expect(v.reasons.some((r) => r.includes("O-O-O"))).toBe(true);
      expect(v.reasons.some((r) => r.includes("Evaluation verdict mismatch"))).toBe(true);
      expect(v.reasons.some((r) => r.includes("Ungrounded tactical"))).toBe(true);
    }
  });
});

describe("personalization & study export", () => {
  it("computes rating median, reach filter, and FSRS-6 auto-credit", () => {
    expect(inferRatingBand([1480, 1520, 1500, 1510, 1490])).toBe(1500);
    expect(scorePriority({ reachProb: 0.005, winPctLoss: 30, timesFaced: 1 })).toBe(0);
    expect(scorePriority({ reachProb: 0.005, winPctLoss: 30, timesFaced: 2 })).toBeGreaterThan(0);

    const key = "k" as PositionKey;
    const good = applyLiveGameFsrs({ existingCard: null, positionKey: key, matchedExpected: true, now: new Date() });
    const again = applyLiveGameFsrs({ existingCard: good.card, positionKey: key, matchedExpected: false, now: new Date() });
    expect(good.grade).toBe("good");
    expect(again.grade).toBe("again");
  });

  it("sanitizes glyphs into NAGs and catches lila#17737 HTTP-200 JSON error", () => {
    expect(sanitizeLichessPgnText("1. e4 e5 ∓ □")).toBe("1. e4 e5 $17 $7");
    const pgn = buildGamebookChapterPgn({
      event: "Coach Review",
      white: "W",
      black: "B",
      moves: [{ san: "e4", comment: "Center control", shapes: ["Ge2e4"], nags: [1] }],
    });
    expect(pgn).toContain("$1");
    expect(pgn).toContain("[%cal Ge2e4]");

    const bad200 = checkStudyImportResponse(200, JSON.stringify({ error: "Max 64 chapters reached" }));
    expect(bad200.ok).toBe(false);
    expect(bad200.chapterOverflow).toBe(true);
    expect(checkStudyImportResponse(204, "").ok).toBe(true);
  });

  it("maintains exact White/Black Win% complement", () => {
    const cp = asWhiteCp(185);
    expect(toMoverWinPct(cp, "white") + toMoverWinPct(cp, "black")).toBeCloseTo(100, 8);
  });
});
