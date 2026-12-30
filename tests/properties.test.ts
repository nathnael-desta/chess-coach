import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { asWhiteCp, toMoverWinPct, toPositionKey, validateFen } from "../src/domain/chess-boundary.js";
import { inferRatingBand } from "../src/domain/personalization.js";
import { checkStudyImportResponse } from "../src/domain/study-export.js";
import type { ValidatedFen } from "../src/domain/types.js";

describe("property invariants (fast-check)", () => {
  it("White + Black mover Win% always sums to 100", () => {
    fc.assert(
      fc.property(fc.integer({ min: -10000, max: 10000 }), (rawCp) => {
        const cp = asWhiteCp(rawCp);
        const total = toMoverWinPct(cp, "white") + toMoverWinPct(cp, "black");
        return Math.abs(total - 100) < 1e-9;
      }),
      { numRuns: 200 },
    );
  });

  it("4-field legal-EP PositionKey ignores halfmove and fullmove clocks", () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 99 }), fc.integer({ min: 1, max: 150 }), (hm, fm) => {
        const f1 = validateFen(`rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1`) as ValidatedFen;
        const f2 = validateFen(`rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - ${hm} ${fm}`) as ValidatedFen;
        return toPositionKey(f1) === toPositionKey(f2);
      }),
      { numRuns: 50 },
    );
  });

  it("checkStudyImportResponse never accepts HTTP 200 JSON containing an error string", () => {
    fc.assert(
      fc.property(fc.string({ minLength: 1, maxLength: 80 }), (msg) => {
        const res = checkStudyImportResponse(200, JSON.stringify({ error: msg }));
        return res.ok === false && res.error === msg;
      }),
      { numRuns: 100 },
    );
  });

  it("inferRatingBand stays within min..max of valid positive ratings and ignores order", () => {
    fc.assert(
      fc.property(fc.array(fc.integer({ min: 400, max: 3500 }), { minLength: 1, maxLength: 30 }), (arr) => {
        const rev = [...arr].reverse();
        const m = inferRatingBand(arr);
        const mRev = inferRatingBand(rev);
        if (m === null || mRev === null) return false;
        const min = Math.min(...arr);
        const max = Math.max(...arr);
        return m >= min && m <= max && m === mRev;
      }),
      { numRuns: 100 },
    );
  });
});
