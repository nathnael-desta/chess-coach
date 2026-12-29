# 09: 1500-Rapid benchmarks, Maia-2 vs Maia-3 test, and formal invariants

**What to build:** Close every open empirical caveat from the prototype benchmarks using `pstack`'s `benchmark-checklist`: test **Stockfish 19 Lite** accuracy on real 1500-band Rapid **Games** containing real blunders, benchmark **Maia-2 (MIT)** vs **Maia-3 (AGPL-3.0)** on opening moves 1–10 and full games, evaluate the **Faithfulness Check** on held-out `ACT-Eval`-style fixtures (including missed deep-calculation traps), add `fast-check` property-based tests for core invariants, and document real phone browser WASM timings.

**Blocked by:** 06: Grounded Coaching Notes, Q&A chat, and Faithfulness Check; 07: Reach-weighted Leaks, hybrid Explorer/Maia fallback, and FSRS-6 auto-credit; 08: Optional in-place Lichess Study gamebook write-back

**Status:** ready-for-agent

- [ ] Accuracy benchmark compares `stockfish-19-lite-single.wasm` vs Lichess server evals on ≥10 real 1500-band Rapid **Games** with sufficient >20% Win% blunders to report meaningful precision/recall/F1 (replacing the GM-only `n=1` blunder caveat).
- [ ] Side-by-side Maia-2 vs Maia-3 benchmark reports model size, browser/local inference latency, White-POV bug check on Maia-2 `inference_each()`, and move-matching accuracy on plies 1–20 (plus recommends the default winner).
- [ ] Held-out **Faithfulness Check** eval covers both illegal/wrong-move hallucinations and fabricated/blind-spot deep-calculation tactical claims (zero regressions on bare-square context guard).
- [ ] Property tests (`fast-check`) verify White/Black POV mirror symmetry, 4-field legal-EP `PositionKey` idempotence, and 64-chapter rollover safety / idempotent **Game** resync.
- [ ] Real hardware measurement notes (or explicit pending manual phone check) and `control-chess-coach` end-to-end Feature Map audit are updated with screenshots and zero console errors.
