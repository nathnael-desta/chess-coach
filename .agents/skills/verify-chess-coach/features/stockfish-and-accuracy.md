# Stockfish 19 Lite and accuracy

Verifies the `1.76 MiB` single-threaded Stockfish 19 WASM asset, two-pass `movetime` caps, White/Black POV mirror symmetry, accuracy vs Lichess server evals, and speedup vs `asm.js`.

## Sub-features

- `sf-capped`: Pass 1 (`d12 / 250 ms`, mpv=1) and Pass 2 (`d14 / 1200 ms`, mpv=3) prevent the uncapped 43 s tail spike.
- `sf-pov`: confirms 0/20 White/Black POV mirror mismatches.
- `sf-accuracy`: compares Win% loss MAE against real Lichess server analysis in `/tmp/lichess_games.ndjson`.
- `sf-asm`: compares `lite-single.wasm` against `stockfish-19-asm.js` legacy fallback.

## How to get to it (user POV)

Runs the engine checks backing browser analysis in Ticket `#6` and accuracy evaluation in Ticket `#10`.

## Driving it with control-chess-coach

Preconditions: `doctor` passes with `sf19_lite_wasm_under_25mib` ok. `sf19-accuracy` also requires `/tmp/lichess_games.ndjson`.

- **Run engine caps + POV check:** `node .agents/skills/verify-chess-coach/control-chess-coach.mjs run-bench sf19` → exits `0`; check `<evidenceDir>/stdout.log` for Pass 1/Pass 2 timings and `0/20` mismatches.
- **Run accuracy + asm.js check:** `node .agents/skills/verify-chess-coach/control-chess-coach.mjs run-bench sf19-accuracy` → exits `0`; inspect `win_pct_loss_mae` and WASM speedup ratio.

## Gotchas

- Invalid FENs cause `stockfish-19-lite-single.wasm` to hard-exit (`exit(1)`). Validate FENs first.
- Lichess NDJSON `analysis[]` uses `ev.eval` (not `ev.cp`).
- GM games in `/tmp/lichess_games.ndjson` have only 1 blunder `>20%`; do not generalize blunder recall until Ticket `#10` tests 1500 Rapid games.
- Phone browser CPUs are ~2–4× slower than this VM.
