# Chess Coach Benchmarks (Dec 29, 2026)

*Environment: Linux VM, 4 vCPU, 15 GiB RAM, idle (`load avg 0.06`), Node `v22.23.5`.*
*Caveat (per `pstack` `benchmark-checklist`): WASM timings on server x86 Node are **faster** than mid-range mobile browsers (~2–4× slower on phone CPU), so always apply `go movetime` caps and measure again on a real phone before shipping.*

## Re-run Commands
```bash
cd /home/antigravity/code/chess-coach/benchmarks
node bench-pgn-parsers.mjs
node bench-stockfish-wasm.mjs
node bench-worker-bundle-and-cpu.mjs
node bench-verifier-eval.mjs
node bench-sf19-accuracy-and-asm.mjs
node bench-motifs-and-personalization.mjs
```

## Summary of Measured Winners

1. **PGN + Chess Rules Library → `chessops@0.15.2`** *(GPL-3.0-or-later)*
   - **35× faster** than `chess.js` (`40.4 ms` vs `1,422 ms` for 200 × 40-ply games, median of 5 alternating runs).
   - **Smaller gzip** (`11.9 KiB` vs `12.5 KiB` for `chess.js`).
   - Preserves variations, nested RAVs, comments, `[%cal]`/`[%csl]` shapes, `[%eval]`, `[%clk]`, NAGs, and non-ASCII figurines (`parseComment()` built-in).
   - Parsed GM David Navara's **19 KB WCC 2026 Game 1 Study** (533 nodes, 72 variations, 4 levels deep, 197 comments, 114 NAGs) in **6.05 ms** with **0 illegal moves**.
   - **Bug caught:** `Chess.fromSetup()` did NOT reject a hand-typed 33-piece FEN — always build FENs by replaying PGN moves or assert `pieceCount <= 32`.

2. **Client-Side Engine → `stockfish@19.0.2` (`stockfish-19-lite-single.wasm`)** *(GPL-3.0)*
   - **Only `1.76 MiB` raw / `1.05 MiB` brotli** (full SF19 WASM is `94.6 MiB`, exceeding Cloudflare's 25 MiB static asset cap!).
   - Needs **no `COOP`/`COEP` headers or `SharedArrayBuffer`**, cold init **`326–364 ms`**.
   - **Two-pass strategy prevents the `43.1 s` tail spike** observed at bare `depth=14, MultiPV=3`:
     - Uncapped `d=12, mpv=1` (8 real game plies): `54 ms` median, `~3.2 s / 60 plies`.
     - Verified capped Pass 1 (`go depth 12 movetime 250`, MultiPV 1, 6 sample plies): **`111 ms` avg, `141 ms` max**.
     - Verified capped Pass 2 (`go depth 14 movetime 1200`, MultiPV 3, 6 sample plies): **`641 ms` avg, `981 ms` max** (critical moments only!).
     - POV mirror symmetry: **`0/20` mismatches**.
   - **Accuracy vs. Lichess Server Stockfish** (58 real move transitions / 60 unique FENs from GM games `L07dBpjM` + `6p6wZYne`, `go depth 12 movetime 250`):
     - **`0.63%` Win% loss MAE**, **`57/58 (98.3%)` within ±5% Win%**, `17.3 ms` median / `130.8 ms` max per FEN, **`0` errors**.
     - Bad-move agreement (excluding 10–20% gray band): `tp=1, fp=0, fn=0, tn=57` (*caveat: only 1 blunder >20% occurred in these GM games — re-measure on 1500 Rapid games with real blunders before trusting recall!*).
   - **Speed vs. legacy `stockfish-19-asm.js` fallback** (`d=10 / 500ms`, 6 FENs):
     - `lite-single.wasm`: `326 ms` init, **`32 ms/fen` avg**, `0` errors.
     - `asm.js` fallback: `1,495 ms` init, `396 ms/fen` avg, `0` errors → **WASM is `12.4×` faster search (`4.6×` faster init)**.
   - **Bug caught:** Invalid FEN causes `stockfish-19-lite-single.wasm` to **hard-exit (`exit(1)`)**.

3. **Cloudflare Worker + SPA Stack (TanStack + Hono + Better Auth + D1)**
   - Worker API (`Hono + Zod + Drizzle + Better Auth 1.7.32 + chessops + ts-fsrs`): **`1.24 MiB` raw (`1.94%` of 64 MiB Workers Free cap)**, `319.2 KiB` gzip.
   - Client SPA Core (`React 19 + TanStack Router + TanStack Query + chessops + ts-fsrs`): **`373.0 KiB` raw, `117.4 KiB` gzip (`102.6 KiB` br)**.
   - CPU budget vs. 10 ms Workers Free limit: Deviation walk (1,000-node DAG + PGN parse) = **`1.35 ms` median**; `ts-fsrs` (`5.4.2`, FSRS-6 21-param confirmed, MIT, Node `>=20`) = **`0.023 ms` median**.
   - `better-auth@1.7.32` `genericOAuth` confirmed optional `clientSecret` + `pkce: true` for Lichess PKCE.

4. **Deterministic Faithfulness Verifier Prototype**
   - Iteration 1 (naive SAN regex): 15/16 poisoned caught (93.8%), **4/10 false positives** (bare square names like `f7` matched as pawn moves).
   - Iteration 2 (square-context guard + valid fixture fix): **16/16 poisoned caught (100%), 0/10 false positives (0%), `421 µs` median latency**.
   - *Caveat:* In-sample synthetic fixtures only — real LLM coaching must emit structured JSON move/claim lists and be benchmarked on held-out `ACT-Eval` examples.

5. **`BinProp`-Style Motif Extractor & Personalization Engine** (`bench-motifs-and-personalization.mjs`)
   - Deterministic `chessops/attacks` + `SquareSet` motif extractor across **312 real game plies** (5 GM games): **`36.56 ms` total (`117.2 µs/position`)**.
   - Real motifs detected: `inCheck: 14`, `hangingOpp: 59`, `hangingMine: 64`, `bishopPair: 26`, `isolated: 94`, `passed: 15`, `forkLike: 2`.
   - Full personalization pass (5 games: parse PGN + 4-field legal-EP transposition DAG + `P_reach × ΔWin%` + silent rating-band inference + FSRS-6 live auto-credit + leak buckets): **`28.43 ms` total (`5.69 ms/game` avg vs. `10 ms` Workers Free CPU cap)** → run single-game sync on Worker or batch imports client-side/queued!
   - Transposition hit (`QGD` via `1.c4 e6 2.Nc3 Nf6 3.d4 d5`): **`true`**. Silent rating median inferred: **`3195`**. FSRS-6 cards auto-updated: **`7`**. Leak buckets (`loss > 10%`): `hangingMine: 1`, `isolatedPawns: 1`, `earlyOpeningLoss: 1`, `middlegameLoss: 1`.
   - **Bug caught:** Lichess NDJSON `analysis[]` uses **`ev.eval`** (not `ev.cp`) — fixed in both `bench-sf19-accuracy-and-asm.mjs` and `bench-motifs-and-personalization.mjs`.

6. **Experimental R&D: Anomaly `blood v0.0.27` vs Node 22 JS** (`benchmarks/blood-rd/run-blood-bench.mjs`, Ticket `#11`)
   - Task: `200,000` chess FEN piece-count + material-balance scans (`checksum = 5200100000`, `0` errors on both sides, `blood test` 1/1 passed).
   - **`blood 0.0.27` native binary:** **`190.3 KiB`** binary (built in `1,564 ms`), **`37.03 ms` median** (`[35.17, 64.66]`, *includes ~2 ms subprocess spawn overhead*).
   - **Node 22 V8 JS (in-process):** **`58.85 ms` median** (`[53.92, 80.20]`) → **`blood` was `1.59×` faster** on 5 alternating runs.
   - *Caveats:* `wasm32-unknown-unknown` WASM comparison skipped because `wasm-ld` is not installed on this VM; pre-alpha language stays outside production bundle (see ADR 0006).

7. **3-Way WASM Arena: `blood v0.0.27` vs `Rust` vs `chessops` JS** (`benchmarks/chess-kernel-arena/run-arena.mjs`)
   - Task: Full FEN validation (`<=32` pcs, 1 king each) + 64-bit bitboard motif extraction across **312 real Lichess game plies**, `7` alternating runs × `20` rounds (`6,240` calls/run). **Parity: `0` mismatches on all 312 positions** (checksum `0x11e63071fe6dc3a`, `0` errors).
   - **`chessops` JS (production baseline):** `150.58 ms` med (`[144.83, 174.27]`), `24.13 µs/pos`, **`6.9` games / 10 ms** (`1.00×`).
   - **`blood v0.0.27` (`--opt z`):** `7,071 B` raw (`3,191 B` br), `92.91 ms` (`[89.42, 98.23]`), `14.89 µs/pos`, **`11.2` games / 10 ms** (`1.62×` vs JS).
   - **`blood v0.0.27` (`--opt 3 --lto full`):** `13,338 B` raw (`4,234 B` br), `0.96 ms` init, **`63.49 ms`** (`[60.72, 65.26]`), `10.17 µs/pos`, **`16.4` games / 10 ms** (`2.37×` vs JS).
   - **`Rust` (`opt-level=3 + lto=fat + simd128`):** **`6,030 B` raw (`2,210 B` br)**, `0.59 ms` init, **`57.62 ms`** (`[55.68, 58.98]`), `9.23 µs/pos`, **`18.0` games / 10 ms** (`2.61×` vs JS).
   - *Next bold experiment:* Replace per-target `count_attackers_on` scan with a single-pass attack-map bitboard to target another `5×–10×` speedup; re-benchmark on each `blood` release (ADR 0006).


