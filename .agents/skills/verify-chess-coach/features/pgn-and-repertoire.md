# PGN and Repertoire parsing

Verifies `chessops@0.15.2` outperforms `chess.js`, `@mliebelt/pgn-parser`, and `cm-pgn` while preserving nested variations, comments, NAGs, `[%cal]`/`[%csl]` arrows, and non-ASCII figurines.

## Sub-features

- `pgn-speed`: 5 alternating runs × 200 × 40-ply games, checksum verified at `8000`.
- `pgn-fidelity`: confirms `chessops` keeps nested RAVs and annotations (`chess.js` drops them; `cm-pgn` hits circular JSON).

## How to get to it (user POV)

Runs the parser benchmark that justifies the **Repertoire** import layer used in Ticket `#4`.

## Driving it with control-chess-coach

Preconditions: `doctor` passes with `benchmarks_node_modules` ok.

- **Run parser benchmark:** `node .agents/skills/verify-chess-coach/control-chess-coach.mjs run-bench pgn` → exits `0`; inspect `<evidenceDir>/stdout.log` for median times, gzip sizes, and `checksum=8000`.
- **Confirm proof persisted:** `node .agents/skills/verify-chess-coach/control-chess-coach.mjs verify-evidence <evidenceDir>` → exits `0`.

## Gotchas

- `chessops` `Chess.fromSetup()` does not reject a hand-typed 33-piece FEN. Always build FENs by replaying PGN moves or assert `pieceCount <= 32`.
