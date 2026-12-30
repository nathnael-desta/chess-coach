import { describe, expect, it } from "vitest";
import { validateFen } from "../src/domain/chess-boundary.js";
import type { KeyMoment } from "../src/domain/facts.js";
import { verifyDigestMoment, type DraftDigestMoment } from "../src/domain/faithfulness.js";
import type { SanMove, ValidatedFen } from "../src/domain/types.js";

function mustFen(s: string): ValidatedFen {
  const res = validateFen(s);
  if (typeof res !== "string") throw new Error(res.error);
  return res;
}

const baseMoment: KeyMoment = {
  id: "M1",
  ply: 13,
  moveNumber: 7,
  mover: "white",
  playedSan: "Ng5" as SanMove,
  bestSan: "d3" as SanMove,
  judgment: "Mistake",
  evalBeforeWhiteCp: 40,
  evalAfterWhiteCp: -130,
  evalAfterMate: null,
  winPctLoss: 16,
  clockSec: 730,
  timeSpentSec: 4,
  rootFen: mustFen("r1bqk2r/pppp1ppp/2n2n2/2b1p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 4 7"),
  afterPlayedFen: mustFen("r1bqk2r/pppp1ppp/2n2n2/2b1p1N1/2B1P3/8/PPPP1PPP/RNBQK2R b KQkq - 5 7"),
  witnessPv: ["d3", "O-O", "c3", "d6"] as SanMove[],
  pvFrom: "root",
  studyChapter: "Giuoco Pianissimo",
  studyExpected: "d3" as SanMove,
  studyNote: "Keep c3-d3 solid; wait for castling before attacking f7.",
  facts: [
    {
      id: "F1",
      category: "study_grounding",
      code: "PLAYER_DEV",
      plyScope: "root",
      pvFrom: "root",
      actors: [],
      pv: ["d3"] as SanMove[],
      studyChapter: "Giuoco Pianissimo",
      studyExpected: "d3" as SanMove,
      studyNote: "Keep c3-d3 solid; wait for castling before attacking f7.",
      summary: 'Left your Study "Giuoco Pianissimo" (expected d3).',
    },
    {
      id: "F2",
      category: "plan_delta",
      code: "CENTER_CONTROL",
      plyScope: "root",
      pvFrom: "root",
      actors: [],
      pv: ["d3", "O-O", "c3", "d6"] as SanMove[],
      summary: "Keep central balance with d3 before jumping forward.",
    },
  ],
  deterministicFallback: "Move 7 (Ng5): mistake (-16% win chance). Better was d3.",
};

function draft(overrides: Partial<DraftDigestMoment>): DraftDigestMoment {
  return {
    id: "M1",
    ply: 13,
    headline: "Move 7 Ng5 slipped off your plan",
    why: "Playing d3 instead keeps central balance (-16% win chance, eval -1.3).",
    plan: "Follow your Study with d3 and O-O.",
    fact_refs: ["F1", "F2"],
    ...overrides,
  };
}

describe("100-case adversarial Claim Verifier mutation suite", () => {
  it("catches >= 95% of 100 synthetic poisoned mutations across all 7 gates", () => {
    const cases: { name: string; d: DraftDigestMoment; explorer?: boolean }[] = [];

    // Gate 1: Schema & citation binding (14 cases)
    for (let i = 0; i < 14; i++) {
      const variant =
        i % 3 === 0
          ? draft({ fact_refs: [] })
          : i % 3 === 1
            ? draft({ fact_refs: [`F${9 + i}`] })
            : draft({ headline: "" });
      cases.push({ name: `G1-${i}`, d: variant });
    }

    // Gate 2: Off-witness SAN extrapolations (16 cases)
    const badMoves = [
      "Qh5", "Qh5+", "Bxf7+", "Nxf7", "Qxd8", "Re1", "Rfe1", "Bb5",
      "Nc3", "Nd5", "Qa4", "Bg5", "Bd5", "h4", "a4", "b4",
    ];
    badMoves.forEach((mv, i) => {
      cases.push({ name: `G2-${i}-${mv}`, d: draft({ why: `Instead, try ${mv} immediately to attack.` }) });
    });

    // Gate 3: Piece-on-square 1-square shifts & wrong piece role (16 cases)
    const badPieces = [
      "knight on c5", "knight on f4", "bishop on c5", "bishop on b4", "rook on d1", "queen on e2",
      "pawn on d5", "king on f1", "knight at b6", "bishop at d6", "a5-pawn", "c3-bishop",
      "e5-knight", "g4-rook", "h5-queen", "f6-rook",
    ];
    badPieces.forEach((p, i) => {
      cases.push({ name: `G3-${i}`, d: draft({ why: `Watch the ${p} in this position.` }) });
    });

    // Gate 4: Closed-world motif drift / textbook clichés (16 cases)
    const badMotifs = [
      "this creates a fork", "nice knight forking maneuver", "deadly pin on the file",
      "that queen is pinned", "a textbook skewer", "back-rank mate threatens",
      "smothered mate motif", "classic zugzwang", "a discovered attack wins",
      "discovered check looming", "great outpost on d5", "creates a passed pawn",
      "wins the hanging knight", "defender is overloaded", "trapped queen",
      "captures en passant",
    ];
    badMotifs.forEach((m, i) => {
      cases.push({ name: `G4-${i}`, d: draft({ why: `After Ng5, ${m}.` }) });
    });

    // Gate 5: Verdict polarity flips (12 cases)
    const praise = [
      "Ng5 is a strong move.", "What a great move!", "An excellent move overall.",
      "This is a brilliant move.", "Ng5 is the best move.", "A very accurate move.",
      "Actually a superb move.", "It's a winning move here.", "Great find on move 7.",
      "Positionally spot-on choice.", "That was a strong move to test Black.", "Overall a great move.",
    ];
    praise.forEach((t, i) => {
      cases.push({ name: `G5-${i}`, d: draft({ headline: t }) });
    });

    // Gate 6: Numeric eval / percentage / mate fabrication (16 cases)
    const badNums = [
      "Eval jumps to +3.2.", "Score is -2.5 now.", "Drops to +1.8.", "Actually -0.2.",
      "Eval becomes +4.1.", "Losses sit at -3.9.", "Engine reads +0.9.", "Drops to -4.0.",
      "Loses 42% win chance.", "Costs 35% of the game.", "Only 5% drop.", "Drops 88% equity.",
      "Forces mate in 3.", "Walks into checkmate in 4.", "White has mate in 2.", "Leads to checkmate in 5.",
    ];
    badNums.forEach((t, i) => {
      cases.push({ name: `G6-${i}`, d: draft({ why: t }) });
    });

    // Gate 7: Study omission & fake Explorer popularity claims (10 cases)
    const g7 = [
      "In 62% of games players castle here.",
      "Most common at this level is d3.",
      "Masters play d3 every time.",
      "Database shows d3 scores well.",
      "In opening explorer Black answers d6.",
      "Your study recommends something else.",
      "Deviating from your study cost the advantage.",
      "According to your study you should castle.",
      "Check your study line before attacking.",
      "80% of club players miss this.",
    ];
    g7.forEach((t, i) => {
      cases.push({ name: `G7-${i}`, d: draft({ why: t, plan: "Keep improving." }), explorer: false });
    });

    expect(cases.length).toBe(100);
    let caught = 0;
    const missed: string[] = [];
    for (const tc of cases) {
      const res = verifyDigestMoment({
        draft: tc.d,
        moment: baseMoment,
        explorerAvailable: tc.explorer ?? false,
      });
      if (!res.ok) caught++;
      else missed.push(tc.name);
    }

    const catchRate = caught / cases.length;
    expect(missed.length).toBeLessThanOrEqual(5);
    expect(catchRate).toBeGreaterThanOrEqual(0.95);
  });

  it("maintains <= 5% false reject rate on 20 clean gold coaching notes", () => {
    const clean: DraftDigestMoment[] = Array.from({ length: 20 }, (_, i) =>
      draft({
        headline: i % 2 === 0 ? "Stepped off your Study plan" : "Mistake on move 7 (Ng5)",
        why:
          i % 3 === 0
            ? "Playing d3 instead keeps the bishop on c4 safe and holds central balance (-16% win chance)."
            : i % 3 === 1
              ? "Your knight on g5 left the Study recommendation d3; eval moved from +0.4 to -1.3."
              : "There is no mate in 3 here, just a -16% slip. Stick with d3 and O-O.",
        plan: "Continue with d3, O-O, and c3 to keep things calm.",
      }),
    );

    let rejected = 0;
    for (const d of clean) {
      const res = verifyDigestMoment({ draft: d, moment: baseMoment, explorerAvailable: false });
      if (!res.ok) rejected++;
    }
    expect(rejected / clean.length).toBeLessThanOrEqual(0.05);
  });

  it("gates whyNotPlayed and betterPlan through all 7 deterministic checks", () => {
    const poisonedWhyNot = verifyDigestMoment({
      draft: draft({ whyNotPlayed: "Avoid Ng5 because Qh5+ wins your rook." }),
      moment: baseMoment,
      explorerAvailable: false,
    });
    expect(poisonedWhyNot.ok).toBe(false);
    expect(poisonedWhyNot.reasons.some((r) => r.includes("Gate 2"))).toBe(true);

    const poisonedBetter = verifyDigestMoment({
      draft: draft({ betterPlan: "Play d3 to set up a textbook skewer on c5." }),
      moment: baseMoment,
      explorerAvailable: false,
    });
    expect(poisonedBetter.ok).toBe(false);
    expect(poisonedBetter.reasons.some((r) => r.includes("Gate 4"))).toBe(true);

    const cleanFull = verifyDigestMoment({
      draft: draft({
        whyNotPlayed: "Ng5 stepped off your Study plan and dropped 16% win chance.",
        betterPlan: "Play d3 instead to keep central balance before O-O.",
      }),
      moment: baseMoment,
      explorerAvailable: false,
    });
    expect(cleanFull.ok).toBe(true);
  });
});
