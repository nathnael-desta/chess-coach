# Open-source license posture, browser Stockfish 19, and ongoing benchmarking

Chess Coach will be **open source** (GPL-3.0 / AGPL-3.0 compatible), enabling `chessops@0.15.2`, `@lichess-org/chessground`, `stockfish@19.0.2` (`stockfish-19-lite-single.wasm`, `1.76 MiB`), and head-to-head evaluation of **Maia-2 (MIT)** vs. **Maia-3 (AGPL-3.0)**.

## Defaults Adopted (Open to Benchmark-Driven Upgrades)

- **Engine:** Two-pass capped `stockfish-19-lite-single.wasm` in a Web Worker (no `COOP`/`COEP` needed), validated FEN inputs before sending `position fen` (prevents `exit(1)` crash), never depending on `cloud-eval` (hit 15/15 HTTP 429) or `chess-api.com` (15 s timeout).
- **Personalization:** Silent rolling-median rating band (optional Zen Mode rating hiding), hybrid authenticated Lichess Explorer (`n ≥ 50`) / Maia fallback, `P_reach × ΔWin%` ranking, `ts-fsrs` (FSRS-6) live-game auto-credit, and `BinProp`-style motif **Leak** buckets.
- **Continuous Benchmarking & R&D:** We will keep testing alternatives with `pstack`'s `benchmark-checklist` — including 1500 Rapid games with real blunders, mobile phone WASM timings, Maia-2 vs. Maia-3, and experimental **Anomaly `blood`** kernels for tiny freestanding WASM benchmarks (outside the production critical path).

## Consequences

- Running Stockfish on the **Player**'s device keeps per-user compute cost at \$0 on Cloudflare Free Tier.
- Because the project is open source, GPL/AGPL dependencies are compliant as long as source and licenses are published alongside deployments.
- Experimental `blood` benchmarks are welcomed for learning and speed/size comparisons, without blocking shipping the working coach.
