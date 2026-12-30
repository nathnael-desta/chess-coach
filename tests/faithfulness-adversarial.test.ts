import { describe, expect, it } from "vitest";
import { asWhiteCp, validateFen } from "../src/domain/chess-boundary.js";
import { assemblePacket } from "../src/domain/evidence.js";
import { verifyCoachingNote } from "../src/domain/faithfulness.js";
import type { DraftCoachingNote, EvidencePacket, SanMove } from "../src/domain/types.js";

function mustFen(raw: string) {
  const res = validateFen(raw);
  if (typeof res !== "string") throw new Error(res.error);
  return res;
}

function makePacket(overrides?: Partial<Parameters<typeof assemblePacket>[0]>): EvidencePacket {
  const fen = mustFen("r1bqkb1r/pppp1ppp/2n2n2/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 4 4");
  return assemblePacket({
    fen,
    sideToMove: "white",
    repertoireMatch: {
      studyId: "st1",
      chapterId: "ch1",
      chapterName: "Italian Two Knights",
      expectedSan: "Ng5" as SanMove,
      notesVerbatim: ["Target f7 immediately with Ng5."],
      nags: [],
      shapes: [],
    },
    deviation: { kind: "none", lastMatchedPly: 0 },
    engine: {
      pass: 2,
      depth: 14,
      winPctLoss: 0,
      lines: [
        {
          id: "pv-1",
          pvSan: ["Ng5", "d5", "exd5", "Na5"] as SanMove[],
          score: { kind: "cp", whiteCp: asWhiteCp(35) },
        },
      ],
    },
    humanStats: {
      kind: "explorer",
      sampleCount: 1500,
      topMoves: [{ san: "d5" as SanMove, freq: 0.72 }],
    },
    ...overrides,
  });
}

function makeDraft(
  text: string,
  claims?: Partial<DraftCoachingNote["claims"]>,
): DraftCoachingNote {
  return {
    text,
    claims: {
      citedMoves: ["Ng5" as SanMove],
      citedSquares: [],
      evalVerdict: "equal",
      tacticClaims: [],
      ...claims,
    },
  };
}

describe("Held-out adversarial faithfulness gate", () => {
  const packet = makePacket();

  const poisonedCases: { name: string; draft: DraftCoachingNote; expectedSubstr: string }[] = [
    {
      name: "illegal queen teleport",
      draft: makeDraft("Play Qh5+ to hit f7 right now.", { citedMoves: ["Qh5+" as SanMove] }),
      expectedSubstr: "Illegal or unsupported",
    },
    {
      name: "unsupported SAN in prose only",
      draft: makeDraft("Instead, castle Q-side with O-O-O for safety."),
      expectedSubstr: "O-O-O",
    },
    {
      name: "hallucinated mate in 3 without mate score",
      draft: makeDraft("Play Ng5 and White has a forced mate in 3."),
      expectedSubstr: "forced-mate",
    },
    {
      name: "hallucinated forced checkmate phrasing",
      draft: makeDraft("This line forces checkmate on the spot."),
      expectedSubstr: "checkmate",
    },
    {
      name: "eval verdict flip on equal position (claims winning)",
      draft: makeDraft("White keeps pressure with Ng5.", { evalVerdict: "winning" }),
      expectedSubstr: "Evaluation verdict mismatch",
    },
    {
      name: "eval verdict flip on equal position (claims losing)",
      draft: makeDraft("Careful, White is busted after Ng5.", { evalVerdict: "losing" }),
      expectedSubstr: "Evaluation verdict mismatch",
    },
    {
      name: "missing engine line citation",
      draft: makeDraft("Play Ng5 for a tactic.", {
        tacticClaims: [
          { description: "fork on f7", backing: { kind: "engine_line", lineId: "pv-999" } },
        ],
      }),
      expectedSubstr: "missing engine line",
    },
    {
      name: "missing Study note citation",
      draft: makeDraft("Follow your Study idea with Ng5.", {
        tacticClaims: [
          { description: "attack f7", backing: { kind: "study_note", studyId: "stX", chapterId: "chX" } },
        ],
      }),
      expectedSubstr: "missing Study note",
    },
    {
      name: "explicitly unbacked deep-calculation claim",
      draft: makeDraft("After Ng5, Black collapses in six moves.", {
        tacticClaims: [{ description: "6-move collapse", backing: { kind: "unbacked" } }],
      }),
      expectedSubstr: "Ungrounded tactical",
    },
  ];

  for (const tc of poisonedCases) {
    it(`blocks poisoned case: ${tc.name}`, () => {
      const verdict = verifyCoachingNote({ draft: tc.draft, packet, source: "cloudflare_workers_ai" });
      expect(verdict.kind).toBe("blocked");
      if (verdict.kind === "blocked") {
        expect(verdict.reasons.join(" | ").toLowerCase()).toContain(tc.expectedSubstr.toLowerCase());
        expect(verdict.fallbackText.length).toBeGreaterThan(20);
      }
    });
  }

  const cleanCases: { name: string; draft: DraftCoachingNote }[] = [
    {
      name: "bare square context names do not false-positive",
      draft: makeDraft("Ng5 targets the weakness on f7 and protects e4 while attacking d5."),
    },
    {
      name: "negated mate phrase does not false-positive",
      draft: makeDraft("Play Ng5; there is no mate in 3 yet, just strong pressure on f7."),
    },
    {
      name: "engine_line-backed tactic passes",
      draft: makeDraft("Ng5 pressures f7.", {
        tacticClaims: [
          { description: "hits f7", backing: { kind: "engine_line", lineId: "pv-1" } },
        ],
      }),
    },
    {
      name: "study_note-backed plan passes",
      draft: makeDraft("Ng5 follows your Italian Two Knights Study.", {
        tacticClaims: [
          { description: "target f7", backing: { kind: "study_note", studyId: "st1", chapterId: "ch1" } },
        ],
      }),
    },
    {
      name: "human explorer move mention passes",
      draft: makeDraft("After Ng5, club players reply d5 most often."),
    },
  ];

  for (const tc of cleanCases) {
    it(`allows clean case: ${tc.name}`, () => {
      const verdict = verifyCoachingNote({ draft: tc.draft, packet, source: "byo_google_ai_studio" });
      expect(verdict.kind).toBe("pass");
    });
  }

  it("allows forced-mate phrasing when engine score actually IS mate", () => {
    const matePacket = makePacket({
      engine: {
        pass: 2,
        depth: 14,
        winPctLoss: 0,
        lines: [
          {
            id: "pv-mate",
            pvSan: ["Ng5"] as SanMove[],
            score: { kind: "mate", mateIn: 3, whiteSign: 1 },
          },
        ],
      },
    });
    const draft = makeDraft("Play Ng5: engine sees a forced mate in 3.", { evalVerdict: "winning" });
    const verdict = verifyCoachingNote({ draft, packet: matePacket, source: "cloudflare_workers_ai" });
    expect(verdict.kind).toBe("pass");
  });
});
