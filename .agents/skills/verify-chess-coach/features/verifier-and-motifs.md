# Faithfulness Check and motifs

Verifies the deterministic poisoned-note **Faithfulness Check** prototype, executable `BinProp`-style motif extraction, 4-field legal-EP transposition matching, silent rating-band inference, and `ts-fsrs` live auto-credit.

## Sub-features

- `vf-poisoned`: checks 10 faithful and 16 poisoned **Coaching Note** fixtures (bare-square context guard prevents false positives).
- `vf-motifs`: runs `chessops/attacks` motif detectors across real game plies and reports `µs/position`.
- `vf-personalize`: checks transposition hit (`1.c4 e6 2.Nc3 Nf6 3.d4 d5` → QGD), silent rating median, FSRS-6 auto-credit, and per-game CPU vs 10 ms Workers Free cap.

## How to get to it (user POV)

Verifies the deterministic grounding and personalization layer behind Tickets `#6`, `#7`, and `#8`.

## Driving it with control-chess-coach

Preconditions: `doctor` passes; `motifs` requires `/tmp/lichess_games.ndjson`.

- **Run verifier prototype:** `node .agents/skills/verify-chess-coach/control-chess-coach.mjs run-bench verifier` → exits `0`; check `<evidenceDir>/stdout.log` for `16/16` caught and `0/10` false positives.
- **Run motif + personalization prototype:** `node .agents/skills/verify-chess-coach/control-chess-coach.mjs run-bench motifs` → exits `0`; verify `Transposition hit: true` and per-game CPU ms.

## Gotchas

- `bench-verifier-eval.mjs` uses synthetic in-sample fixtures only; Ticket `#10` must add held-out `ACT-Eval` and deep-calculation blind-spot fixtures.
- Full personalization pass averaged `5.69 ms/game` on Node — bulk 20+ game imports must run client-side to stay under Workers Free's 10 ms CPU cap.
