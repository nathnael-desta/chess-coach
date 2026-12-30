import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { createBloodMotifEngine, extractMotifsWithFallback, unpackBloodMotifs } from "../src/domain/blood-motifs.js";
import { validateFen } from "../src/domain/chess-boundary.js";
import { extractMotifs } from "../src/domain/motifs.js";

const WASM_PATH = path.resolve(import.meta.dirname, "../src/domain/blood_motifs_v3.wasm");

const SAMPLE_FENS = [
  "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
  "r1bqkb1r/pppp1ppp/2n2n2/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR w KQkq - 4 4", // Scholar's setup (pressure f7)
  "r1bqkb1r/pppp1Qpp/2n2n2/4p3/2B1P3/8/PPPP1PPP/RNB1K1NR b KQkq - 0 4", // Check on black king
  "r2q1rk1/ppp2ppp/2np1n2/2b1p1B1/2B1P1b1/2NP1N2/PPP2PPP/R2Q1RK1 w - - 4 8", // Symmetrical Italian
  "rnbqkb1r/pp3ppp/2p1pn2/3p4/2PP4/2N5/PP2PPPP/R1BQKBNR w KQkq - 0 4", // Slav/QGD structure
  "4k3/3P4/8/8/8/8/8/4K3 b - - 0 1", // Passed pawn + check + king in center
  "r3k2r/pp1n1ppp/2p1p3/3pP3/1b1P4/2NB4/PPP2PPP/R3K2R b KQkq - 0 10", // Isolated/open files/king center
  "r1bqk2r/pppp1ppp/2n2n2/2b1p3/4P3/2NP1N2/PPP2PPP/R1BQKB1R w KQkq - 2 5",
  "3r2k1/5ppp/8/3N4/8/8/5PPP/4R1K1 w - - 0 25", // Knight attacking rook/center
  "r2qk2r/ppp1bppp/2n5/3pN3/3P4/8/PPP2PPP/R1BQK2R b KQkq - 0 9", // Hanging/fork pressure
  "2r3k1/1p3ppp/p7/3p4/3P4/P3P3/1P3PPP/2R3K1 w - - 0 20", // Open c-file, isolated d-pawn
];

function mustFen(raw: string) {
  const res = validateFen(raw);
  if (typeof res !== "string") throw new Error(res.error);
  return res;
}

describe("Blood v3 WASM motif parity", () => {
  const bytes = fs.readFileSync(WASM_PATH);
  const mod = new WebAssembly.Module(bytes);
  const engine = createBloodMotifEngine(mod);

  it("matches chessops extractMotifs field-for-field on all sample positions", () => {
    for (const rawFen of SAMPLE_FENS) {
      const fen = mustFen(rawFen);
      expect(engine.extractMotifs(fen)).toEqual(extractMotifs(fen));
      expect(extractMotifsWithFallback(fen, engine)).toEqual(extractMotifs(fen));
    }
  });

  it("returns null on invalid sentinel packed value", () => {
    expect(unpackBloodMotifs(63n)).toBeNull();
    expect(unpackBloodMotifs(0n)).toBeNull();
  });

  it("falls back cleanly to chessops when no Blood engine is injected", () => {
    const fen = mustFen(SAMPLE_FENS[0]!);
    expect(extractMotifsWithFallback(fen, null)).toEqual(extractMotifs(fen));
  });
});
