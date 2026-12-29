# 05: Browser Stockfish 19 Lite and deterministic Evidence Packet

**What to build:** Run `stockfish-19-lite-single.wasm` (`1.76 MiB`, zero `COOP`/`COEP` headers) inside a browser Web Worker using validated FENs and two-pass `movetime` caps, extract deterministic `BinProp`-style board motifs (`chessops/attacks`), build a compact supporting+contrastive `TRACE-Chess` line subgraph, and assemble the full typed **Evidence Packet** — delivering zero-hallucination Layer 1 coaching before any LLM runs.

**Blocked by:** 04: Sync Lichess Games, detect Deviations, and show verbatim Study notes

**Status:** ready-for-agent

- [ ] Validates every FEN (`pieceCount <= 32` + legal replay) before calling Stockfish so the WASM worker never triggers an `exit(1)` crash; surfaces graceful recovery if the worker errors or falls back to `stockfish-19-asm.js`.
- [ ] Two-pass analysis runs Pass 1 (`go depth 12 movetime 250`, MultiPV 1) across the **Game** and Pass 2 (`go depth 14 movetime 1200`, MultiPV 3) only on critical swings, showing live progress and preventing multi-second tail freezes.
- [ ] Produces normalized `WhiteCp` / `MoverWinPct` scores with zero White/Black POV mirror mismatches (verified on 20+ mirrored positions).
- [ ] Computes deterministic motif facts (hanging pieces, checks, forks/double attacks, bishop pair, isolated/passed pawns, center control, king safety) and bundles them with multi-ply PV lines + verbatim **Repertoire** notes into one typed **Evidence Packet**.
- [ ] Layer 1 coaching displays accurate deterministic **Coaching Notes** and interactive PV lines immediately with LLM turned off.
