# Chess Coach verification map

This directory is the maintained source for verifying `chess-coach` behavior. Read this index before running checks, then follow the matching feature file.

*Current surface: pure `src/domain/` contracts + executable `benchmarks/` scripts. Web PWA, Hono Worker, and D1 UI routes will be added via `/maintain-verification-skill` once Ticket `#2` lands.*

## Baseline preconditions

- Run from the `chess-coach` repository root with Node `>=20`.
- `benchmarks/node_modules` installed (`cd benchmarks && npm ci` if absent).
- Run `node .agents/skills/verify-chess-coach/control-chess-coach.mjs doctor` and require `ok: true`.
- Targets `sf19-accuracy` and `motifs` require `/tmp/lichess_games.ndjson` (real Lichess NDJSON game export with `.analysis[].eval`).

## Driving conventions

- Run every check through `node .agents/skills/verify-chess-coach/control-chess-coach.mjs`.
- Pass explicit `--out <dir>` only when piping into another tool; otherwise let the CLI allocate `~/.cache/chess-coach-verify/<timestamp>-<cmd>/`.
- Never delete `~/.cache/chess-coach-verify/` during cleanup.

## Proof and skip reporting

- Every check writes `proof.json`, `stdout.log`, and `stderr.log`.
- Confirm evidence survives `cleanup` by calling `verify-evidence <dir>`.
- If `/tmp/lichess_games.ndjson` is absent, report `sf19-accuracy` and `motifs` as skipped with the unmet precondition rather than passing.

## Feature entry contract

Each feature file starts with an H1 title and one summary paragraph, then exactly four H2 sections in order: `Sub-features`, `How to get to it (user POV)`, `Driving it with control-chess-coach`, and `Gotchas`.

## Features

- [Domain type contracts](./domain-types.md) — branded chess primitives and discriminated unions emit zero runtime JS bytes.
- [PGN and Repertoire parsing](./pgn-and-repertoire.md) — `chessops` parses nested variations, comments, NAGs, arrows, and real Studies cleanly.
- [Stockfish 19 Lite and accuracy](./stockfish-and-accuracy.md) — `1.76 MiB` WASM, two-pass `movetime` caps, POV symmetry, and comparison vs Lichess server SF and `asm.js`.
- [Faithfulness Check and motifs](./verifier-and-motifs.md) — poisoned-note blocker, `BinProp`-style motif extraction, transposition DAG, and FSRS-6 auto-credit.
