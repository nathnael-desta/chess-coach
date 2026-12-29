# 10: Experimental R&D benchmark — Anomaly blood WASM kernel vs TypeScript

**What to build:** Optional, non-blocking R&D spike to test whether **Anomaly `blood`** produces a smaller or faster freestanding WebAssembly kernel for one pure, self-contained chess helper (such as the 4-field legal-EP `PositionKey` normalizer or a `BinProp` motif scanner) compared side-by-side against our TypeScript baseline (and Rust if available).

**Blocked by:** 05: Browser Stockfish 19 Lite and deterministic Evidence Packet (independent R&D track — does not block shipping v1)

**Status:** ready-for-agent

- [ ] Isolates the experiment cleanly outside the production app bundle so pre-alpha compiler breaks cannot affect v1.
- [ ] Implements identical inputs/outputs and checksum-verified test fixtures across TypeScript and `blood` (reports compiler/toolchain setup blocker honestly if `blood` cannot compile in the sandbox).
- [ ] Measures raw/gzip/brotli WASM size, cold instantiation time, and ≥5 alternating throughput runs per `pstack`'s `benchmark-checklist` (with error counts and exact hardware noted).
- [ ] Records a clear keep/skip verdict in `benchmarks/README.md` with reproducible run instructions.
