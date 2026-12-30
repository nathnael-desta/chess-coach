---
name: verify-chess-coach
description: Drive and verify chess-coach's current runnable surface (pure domain type contracts and chess/engine/verifier benchmarks) using control-chess-coach.mjs. Re-run maintain-verification-skill after Ticket #2 scaffolds the Vite PWA and Hono Worker to add live browser and API recipes.
---

# Verify Chess Coach

Project-local verification harness for `chess-coach`. Today's checkout contains pure domain types (`src/domain/`) and executable Node benchmarks (`benchmarks/`). The Vite PWA and Hono Worker arrive in Ticket `#2`; upgrade this skill and its feature map via `/maintain-verification-skill` once the app server exists.

## Launch

No persistent server runs yet on this surface. Prepare dependencies once from the repo root:

```bash
cd benchmarks && npm ci
```

Ready means `control-chess-coach.mjs doctor` exits `0` with `ok: true`.

## Doctor

Run this first whenever anything looks off:

```bash
node .agents/skills/verify-chess-coach/control-chess-coach.mjs doctor
```

It checks Node `>=20`, `benchmarks/node_modules`, `esbuild`, `stockfish-19-lite-single.wasm` (`<25 MiB`), `src/domain/types.ts`, `src/domain/contracts.ts`, the optional `/tmp/lichess_games.ndjson` fixture, and whether the Ticket `#2` web app exists yet.

## Drive

Run commands from the repo root via `.agents/skills/verify-chess-coach/control-chess-coach.mjs`:

- **Domain types:** `node .agents/skills/verify-chess-coach/control-chess-coach.mjs check-domain`
- **Benchmarks / core proof:** `node .agents/skills/verify-chess-coach/control-chess-coach.mjs run-bench <target>`
  - Valid targets: `pgn`, `sf19`, `sf19-accuracy`, `worker-bundle`, `verifier`, `motifs`.
- **Confirm saved evidence:** `node .agents/skills/verify-chess-coach/control-chess-coach.mjs verify-evidence <evidence-dir>`

Every subcommand runs synchronously in its own process, so concurrent read-only benchmark runs do not share mutable files (avoid overlapping `run-bench` writes to the same `--out` directory).

## Evidence

- Every `check-domain` and `run-bench` invocation writes `proof.json`, `stdout.log`, and `stderr.log` under `~/.cache/chess-coach-verify/<timestamp>-<cmd>/` (or `--out <dir>`).
- Proof standards:
  - Always capture the command, stdout, stderr, duration, and exit code (`proof.json`).
  - For `check-domain`, verify `outputs` reports `0` emitted JS bytes for both `types.js` and `contracts.js` (pure types, zero bundle cost). Note `tscChecked: false` until Ticket `#2` installs TypeScript.
  - For `sf19-accuracy` and `motifs`, confirm `/tmp/lichess_games.ndjson` exists first; do not claim those targets passed when the fixture is missing.
  - Never treat `benchmarks/` server-Node timings as phone-browser timings.

## Cleanup

Remove transient `/tmp/chess-coach-verify-*` scratch folders created during `check-domain` (never touches `~/.cache/chess-coach-verify/`):

```bash
node .agents/skills/verify-chess-coach/control-chess-coach.mjs cleanup
```

After cleanup, run `verify-evidence <evidence-dir>` on your saved proof path to confirm evidence survived teardown.

## Helpers

- `node .agents/skills/verify-chess-coach/control-chess-coach.mjs --help` — executable CLI covering `doctor`, `check-domain`, `run-bench`, `verify-evidence`, and `cleanup`.
- Feature map: [`features/README.md`](features/README.md).
