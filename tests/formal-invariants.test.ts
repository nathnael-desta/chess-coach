import fs from "node:fs";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { asWhiteCp, validateFen } from "../src/domain/chess-boundary.js";
import { parseGamePlies, type RawLichessEval } from "../src/domain/deviation.js";
import { extractKeyMoments, replayVerifyFact, toCanonicalEpd } from "../src/domain/facts.js";
import {
  classifyJudgment,
  computeGameScoreSummary,
  computeSideAccuracyFromWinPercents,
  LILA_PRE_MOVE_SEED_CP,
  moveAccuracyPercent,
  moveCentipawnLoss,
  winPercentFromScore,
  winPercentFromWhiteCp,
  winningChancesFromWhiteCp,
} from "../src/domain/lila-scoring.js";
import { DEFAULT_WORKERS_AI_MODEL, resolveWorkersAiModel } from "../src/worker/ai.js";
import type { Color, ValidatedFen } from "../src/domain/types.js";

describe("formal lila scoring invariants (fast-check)", () => {
  it("winningChances is bounded [-1, 1], odd-symmetric, and monotonic", () => {
    fc.assert(
      fc.property(fc.integer({ min: -5000, max: 5000 }), fc.integer({ min: -5000, max: 5000 }), (a, b) => {
        const wa = winningChancesFromWhiteCp(a);
        const wb = winningChancesFromWhiteCp(b);
        const sym = Math.abs(winningChancesFromWhiteCp(a) + winningChancesFromWhiteCp(-a)) < 1e-12;
        const mono = a <= b ? wa <= wb : wa >= wb;
        return wa >= -1 && wa <= 1 && sym && mono;
      }),
      { numRuns: 500 },
    );
  });

  it("moveAccuracyPercent is bounded [0, 100], returns 100 when winAfter >= winBefore, and is monotonic", () => {
    fc.assert(
      fc.property(
        fc.double({ min: 0, max: 100, noNaN: true }),
        fc.double({ min: 0, max: 100, noNaN: true }),
        (wBefore, wAfter) => {
          const acc = moveAccuracyPercent(wBefore, wAfter);
          if (acc < 0 || acc > 100) return false;
          if (wAfter >= wBefore && acc !== 100) return false;
          const accWorse = moveAccuracyPercent(wBefore, Math.max(0, wAfter - 1));
          return accWorse <= acc + 1e-12;
        },
      ),
      { numRuns: 500 },
    );
  });

  it("classifyJudgment obeys exact 0.1/0.2/0.3 cutoffs and fortress/checkmate guards", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: -1000, max: 1000 }),
        fc.integer({ min: -1000, max: 1000 }),
        fc.constantFrom<Color>("white", "black"),
        (pCp, cCp, mover) => {
          const prev = { kind: "cp" as const, whiteCp: asWhiteCp(pCp) };
          const curr = { kind: "cp" as const, whiteCp: asWhiteCp(cCp) };
          const sign = mover === "white" ? 1 : -1;
          const drop = (winningChancesFromWhiteCp(pCp) - winningChancesFromWhiteCp(cCp)) * sign;
          const j = classifyJudgment({ prev, curr, mover });
          const expected = drop >= 0.3 ? "Blunder" : drop >= 0.2 ? "Mistake" : drop >= 0.1 ? "Inaccuracy" : null;
          if (j !== expected) return false;
          // Checkmate delivered => 0 CPL and null judgment
          if (classifyJudgment({ prev, curr, mover, isCheckmateDelivered: true }) !== null) return false;
          if (moveCentipawnLoss({ prev, curr, mover, isCheckmateDelivered: true }) !== 0) return false;
          // Fortress guard => null judgment
          if (classifyJudgment({ prev, curr, mover, drawProb: 0.9 }) !== null) return false;
          return true;
        },
      ),
      { numRuns: 500 },
    );
  });

  it("toCanonicalEpd always clears pseudo-legal en passant squares", () => {
    const f1 = toCanonicalEpd("rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq e3 0 1");
    const f2 = toCanonicalEpd("rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1");
    expect(f1).not.toBeNull();
    expect(f1).toBe(f2);
    expect(f1).not.toContain("e3");
  });

  it("resolveWorkersAiModel never allows downgrading below @cf/google/gemma-4-26b-a4b-it", () => {
    expect(resolveWorkersAiModel(undefined)).toBe(DEFAULT_WORKERS_AI_MODEL);
    expect(resolveWorkersAiModel("@cf/meta/llama-3.1-8b-instruct-fp8-fast")).toBe(DEFAULT_WORKERS_AI_MODEL);
    expect(resolveWorkersAiModel("@cf/meta/llama-3.1-8b-instruct")).toBe(DEFAULT_WORKERS_AI_MODEL);
    expect(resolveWorkersAiModel("@cf/meta/llama-3.2-3b-instruct")).toBe(DEFAULT_WORKERS_AI_MODEL);
    expect(resolveWorkersAiModel("@cf/google/gemma-3-12b-it")).toBe(DEFAULT_WORKERS_AI_MODEL);
    expect(resolveWorkersAiModel("@cf/google/gemma-4-26b-a4b-it")).toBe("@cf/google/gemma-4-26b-a4b-it");
  });
});

describe("real Lichess-analyzed corpus parity & VerifiedFact replay soundness", () => {
  const files = ["/tmp/eric_analyzed.ndjson", "/tmp/thibault_analyzed.ndjson"].filter((f) => fs.existsSync(f));

  it("computes judgments, ACPL, and accuracy closely matching real Lichess server analysis with 0 unverifiable facts", () => {
    if (files.length === 0) return;

    let totalGames = 0;
    let totalFacts = 0;
    let badFacts = 0;
    let judgmentExact = 0;
    let judgmentTotal = 0;
    const accErrors: number[] = [];

    for (const file of files) {
      const lines = fs.readFileSync(file, "utf8").trim().split("\n").filter(Boolean);
      for (const line of lines) {
        const g = JSON.parse(line) as {
          id: string;
          pgn?: string;
          clocks?: number[];
          analysis?: RawLichessEval[];
          players?: {
            white?: { analysis?: { accuracy?: number; acpl?: number; inaccuracy?: number; mistake?: number; blunder?: number } };
            black?: { analysis?: { accuracy?: number; acpl?: number; inaccuracy?: number; mistake?: number; blunder?: number } };
          };
        };
        if (!g.pgn || !g.analysis || g.analysis.length === 0) continue;
        totalGames++;

        // Strip judgment field to verify our classifier independently against Lichess!
        const stripped = g.analysis.map((a) => ({ eval: a.eval, mate: a.mate, best: a.best, variation: a.variation }));
        const plies = parseGamePlies({ pgn: g.pgn, analysis: stripped, clocks: g.clocks });

        for (let i = 0; i < Math.min(plies.length, g.analysis.length); i++) {
          const expectedName = g.analysis[i]?.judgment?.name ?? null;
          const normExp =
            expectedName === "Inaccuracy" || expectedName === "Mistake" || expectedName === "Blunder"
              ? expectedName
              : null;
          judgmentTotal++;
          if (plies[i]!.judgment === normExp) judgmentExact++;
        }

        const whiteWps = [winPercentFromWhiteCp(LILA_PRE_MOVE_SEED_CP)];
        for (const p of plies) {
          whiteWps.push(p.evalAfter ? winPercentFromScore(p.evalAfter, "white") : whiteWps[whiteWps.length - 1]!);
        }
        const compW = computeSideAccuracyFromWinPercents(whiteWps, "white");
        const compB = computeSideAccuracyFromWinPercents(whiteWps, "black");
        if (typeof g.players?.white?.analysis?.accuracy === "number" && compW !== null) {
          accErrors.push(Math.abs(compW - g.players.white.analysis.accuracy));
        }
        if (typeof g.players?.black?.analysis?.accuracy === "number" && compB !== null) {
          accErrors.push(Math.abs(compB - g.players.black.analysis.accuracy));
        }

        // Verify summary prefers Lichess verbatim when present
        const summary = computeGameScoreSummary({
          plies,
          meta: {
            whiteAnalysis: g.players?.white?.analysis ?? null,
            blackAnalysis: g.players?.black?.analysis ?? null,
            division: null,
            clocks: g.clocks ?? [],
          },
        });
        expect(summary.white.source).toBe("lichess");

        // Replay-verify 100% of emitted VerifiedFacts
        const moments = extractKeyMoments({ plies, playerColor: "white", deviation: { kind: "none", lastMatchedPly: 0 } });
        for (const m of moments) {
          for (const f of m.facts) {
            totalFacts++;
            if (!replayVerifyFact(f, m.rootFen, m.afterPlayedFen)) badFacts++;
          }
        }
      }
    }

    if (totalGames > 0) {
      expect(badFacts).toBe(0);
      expect(totalFacts).toBeGreaterThan(0);
      const judgmentAgree = judgmentExact / judgmentTotal;
      expect(judgmentAgree).toBeGreaterThanOrEqual(0.95);
      const meanAccErr = accErrors.reduce((s, e) => s + e, 0) / accErrors.length;
      expect(meanAccErr).toBeLessThanOrEqual(5);
    }
  });

  it("handles validateFen/replay edge check without crashing on empty PV", () => {
    const start = validateFen("rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1") as ValidatedFen;
    expect(
      replayVerifyFact(
        {
          id: "F1",
          category: "plan_delta",
          code: "CENTER_CONTROL",
          plyScope: "root",
          pvFrom: "root",
          actors: [],
          pv: [],
          summary: "Center matters.",
        },
        start,
      ),
    ).toBe(true);
  });

  it("loads offline CC0 ECO EPD table and resolves canonical openings cleanly", () => {
    const raw = fs.readFileSync("public/data/eco-epd.json", "utf8");
    const table = JSON.parse(raw) as Record<string, [string, string]>;
    expect(Object.keys(table).length).toBeGreaterThan(3500);
    // 1. e4 c5 2. Nc3 (Closed Sicilian)
    const epd = toCanonicalEpd("rnbqkbnr/pp1ppppp/8/2p5/4P3/2N5/PPPP1PPP/R1BQKBNR b KQkq - 1 2");
    expect(epd).not.toBeNull();
    expect(table[epd!]).toEqual(["B23", "Sicilian Defense: Closed"]);
  });

  it("detects SKEWER and DISCOVERED_ATTACK facts with zero unverifiable outputs", async () => {
    const { extractMomentFacts } = await import("../src/domain/facts.js");
    // Black rook on e8 skewers White king on e2 with queen on e1 behind it? Even simpler:
    // After White plays 1. a3, Black rook e8 skewers White king e4 and queen e1.
    const mustValid = (s: string): ValidatedFen => {
      const r = validateFen(s);
      if (typeof r !== "string") throw new Error(`Invalid test FEN: ${r.error}`);
      return r;
    };
    const rootFen = mustValid("4r2k/8/8/8/4Q3/8/P7/4R2K w - - 0 1");
    const afterFen = mustValid("4r2k/8/8/8/4Q3/P7/8/4R2K b - - 0 1");
    const facts = extractMomentFacts({
      ply: {
        ply: 41,
        positionKey: toCanonicalEpd(rootFen)!,
        fenBefore: rootFen,
        fenAfter: afterFen,
        san: "a3" as never,
        playedUci: "a2a3",
        mover: "white",
        evalBefore: { kind: "cp", whiteCp: asWhiteCp(0) },
        evalAfter: { kind: "cp", whiteCp: asWhiteCp(-900) },
        winPctLoss: 45,
        bestUci: null,
        bestSan: null,
        variation: [],
        judgment: "Blunder",
        judgmentComment: null,
        clockSec: null,
        timeSpentSec: null,
        conversionSlip: false,
      },
      deviation: { kind: "none", lastMatchedPly: 0 },
    });
    expect(facts.some((f) => f.code === "SKEWER")).toBe(true);
    for (const f of facts) {
      expect(replayVerifyFact(f, rootFen, afterFen)).toBe(true);
    }

    // Discovered attack: White queen on e1, Black knight on e5 blocking Black rook on e8 -> Ke5 / e1?
    const dRoot = mustValid("4r2k/8/8/4n3/8/8/P7/4Q2K w - - 0 1");
    const dAfter = mustValid("4r2k/8/8/4n3/8/P7/8/4Q2K b - - 0 1");
    const dFacts = extractMomentFacts({
      ply: {
        ply: 41,
        positionKey: toCanonicalEpd(dRoot)!,
        fenBefore: dRoot,
        fenAfter: dAfter,
        san: "a3" as never,
        playedUci: "a2a3",
        mover: "white",
        evalBefore: { kind: "cp", whiteCp: asWhiteCp(0) },
        evalAfter: { kind: "cp", whiteCp: asWhiteCp(-500) },
        winPctLoss: 30,
        bestUci: null,
        bestSan: null,
        variation: [],
        judgment: "Blunder",
        judgmentComment: null,
        clockSec: null,
        timeSpentSec: null,
        conversionSlip: false,
      },
      deviation: { kind: "none", lastMatchedPly: 0 },
    });
    expect(dFacts.some((f) => f.code === "DISCOVERED_ATTACK")).toBe(true);
  });
});
