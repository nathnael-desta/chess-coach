---
name: verify-chess-coach
description: Drive and verify chess-coach's full runnable surface (pure domain contracts, Blood v3 WASM runtime, live SQLite/Hono API smoke checks, and chess/engine/verifier benchmarks) using control-chess-coach.mjs.
---

# Verify Chess Coach

Project-local verification harness for `chess-coach`. Covers pure domain contracts, Blood v3 WASM parity/activation, a live end-to-end local HTTP smoke test (`smoke-api`), and reproducible benchmarks (`benchmarks/`).

## Doctor

Run this first whenever anything looks off:

```bash
node .agents/skills/verify-chess-coach/control-chess-coach.mjs doctor
```

Checks Node `>=20`, `benchmarks/node_modules`, `esbuild`, `stockfish-19-lite-single.wasm` (`<25 MiB`), `src/domain/blood_motifs_v3.wasm` (`<64 KiB`), `src/domain/types.ts`, `src/domain/contracts.ts`, optional `/tmp/lichess_games.ndjson` fixture, and web app scaffold.

## Drive

Run commands from the repo root via `.agents/skills/verify-chess-coach/control-chess-coach.mjs`:

- **Domain types (0 runtime bytes):** `node .agents/skills/verify-chess-coach/control-chess-coach.mjs check-domain`
- **Live HTTP + Blood v3 + SF19 WASM smoke test:** `node .agents/skills/verify-chess-coach/control-chess-coach.mjs smoke-api`
  - Boots `scripts/dev-server.mjs` against an isolated `/tmp/chess-coach-verify-smoke-*/smoke.sqlite`, verifies `server_ready`, `health_ok`, `blood_wasm_active` (`blood-wasm-v3`), `dev_login`, `study_import`, `games_sync`, `leaks_summary`, `game_detail`, `writeback_preview`, and `sf19_wasm_asset` (`application/wasm`), then shuts down cleanly and removes the temp DB.
- **Benchmarks:** `node .agents/skills/verify-chess-coach/control-chess-coach.mjs run-bench <target>`
  - Valid targets: `pgn`, `sf19`, `sf19-accuracy`, `worker-bundle`, `verifier`, `motifs`, `blood-arena`, `rapid-1500`.
- **Confirm saved evidence:** `node .agents/skills/verify-chess-coach/control-chess-coach.mjs verify-evidence <evidence-dir>`

## Evidence & Cleanup

Every command writes `proof.json`, `stdout.log`, and `stderr.log` under `~/.cache/chess-coach-verify/<timestamp>-<cmd>/` (or `--out <dir>`).

```bash
node .agents/skills/verify-chess-coach/control-chess-coach.mjs cleanup
```

Always confirm `verify-evidence <evidence-dir>` still passes after cleanup. Feature map: [`features/README.md`](features/README.md).
