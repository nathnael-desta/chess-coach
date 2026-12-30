# Open-source license posture, benchmark-driven Blood adoption, and continuous R&D

Chess Coach is an **open-source learning and benchmarking project** (GPL-3.0 / AGPL-3.0 compatible). We optimize aggressively for measurable wins across the whole stack rather than playing it conservatively.

## Core Decisions

1. **Benchmark-first `blood` adoption (replaces prior "R&D only" restriction):** We **will** use **Anomaly `blood`** directly in Chess Coach wherever benchmarks prove it beats TypeScript/Rust in speed, WASM binary size, or correctness — **even while pre-alpha**. To manage churn cleanly:
   - Keep `blood` updated regularly to the latest release (currently `v0.0.27`) and run `blood check` + `blood test` + checksum equivalence tests against TypeScript on every update.
   - Keep a thin JS/TS boundary wrapper so any compiler regression fails loudly in CI/tests instead of silently shipping wrong chess facts.
   - Run `blood` `verify`/model-checking and shrinking property tests alongside `fast-check` on critical invariants (4-field legal-EP `PositionKey`, POV mirror symmetry, 64-chapter rollover safety).
2. **Engine & chess core:** Start with `chessops@0.15.2`, `@lichess-org/chessground`, and two-pass capped `stockfish@19.0.2` (`stockfish-19-lite-single.wasm`, `1.76 MiB`), validated FEN inputs before `position fen`, never depending on `cloud-eval` (15/15 HTTP 429) or `chess-api.com` (15 s timeout).
3. **Personalization defaults (always open to measured upgrades):** Silent rolling-median rating band (optional Zen Mode Elo hiding), hybrid authenticated Lichess Explorer (`n ≥ 50`) / Maia fallback, `P_reach × ΔWin%` ranking, `ts-fsrs` (FSRS-6) live-game auto-credit, and `BinProp`-style motif **Leak** buckets.
4. **Think big & benchmark everything continuously:** Treat every subsystem as fair game for bold improvements and `pstack` `benchmark-checklist` duels:
   - `Blood WASM` vs `Rust WASM` vs `TypeScript/chessops` on real chess kernels (FEN validation + 4-field legal-EP `PositionKey` + bitboard motif extraction + full PGN/transposition DAG).
   - 1500-Rapid blunder recall, **Maia-2 (MIT)** vs **Maia-3 (AGPL-3.0)** ONNX accuracy on moves 1–20, Stockfish 19 depth/time Pareto curve, and real phone browser timings.
   - Coaching Note quality hillclimbing (`TRACE-Chess` + `BinProp` + held-out `ACT-Eval` deep-tactic blind-spot suites).

## Consequences

- Every `blood` upgrade runs inside one reproducible benchmark & parity script before swapping in.
- Winning `blood` WASM kernels can slash Cloudflare Workers Free CPU consumption per game (e.g., fitting far more than 1 game per 10 ms request) and shrink client payloads.
- Open-source licensing keeps GPL/AGPL options (`chessops`, `chessground`, `stockfish`, `Maia-3`) fully compliant.
