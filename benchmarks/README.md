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
   - Needs **no `COOP`/`COEP` headers or `SharedArrayBuffer`**, cold init **`331 ms`**.
   - **Two-pass strategy prevents the `43.1 s` tail spike** observed at bare `depth=14, MultiPV=3`:
     - Uncapped `d=12, mpv=1` (8 real game plies): `54 ms` median, `~3.2 s / 60 plies`.
     - Verified capped Pass 1 (`go depth 12 movetime 250`, MultiPV 1, 6 sample plies): **`111 ms` avg, `141 ms` max**.
     - Verified capped Pass 2 (`go depth 14 movetime 1200`, MultiPV 3, 6 sample plies): **`641 ms` avg, `981 ms` max** (critical moments only!).
     - Cold init: `331–345 ms`. POV mirror symmetry: **`0/20` mismatches**.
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
