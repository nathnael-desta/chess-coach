# Chess Coach

Open-source (`GPL-3.0-or-later`), accuracy-first chess opening and game-coaching PWA designed for **Lichess mobile** and hosted on **Cloudflare Free Tier**.

Every coaching note separates deterministic **Evidence Packets** (Study notes verbatim, multi-ply Stockfish lines, human frequencies, bitboard motifs) from LLM narration, then gates every output through a deterministic **Faithfulness Verifier** that catches wrong/illegal moves, eval flips, unbacked tactics, and hallucinated forced-mate claims.

## Quickstart (Local)

```bash
git clone https://github.com/nathnael-desta/chess-coach.git
cd chess-coach
npm ci
npm run verify   # tsc --noEmit + vitest run + vite build
npm run dev      # http://127.0.0.1:8787 (local Node 22 SQLite + dev auth)
```

Requires **Node >= 22**.

## Infisical & Cloudflare Deploy

Secrets live in **Infisical** (project `5588f971-1fcd-43f6-bc1e-65c98624c23b`, path `/`). Variable names are listed in [`.env.example`](.env.example).

- **On your laptop:** run `infisical login` once.
- **In CI / headless VMs:** set `INFISICAL_CLIENT_ID` and `INFISICAL_CLIENT_SECRET` (Machine Identity Universal Auth).

```bash
make setup-check      # confirms node, infisical, wrangler, and auth state
make infisical-keys   # prints secret KEY NAMES only (never values)
make deploy-dry-run   # checks required keys without deploying
make deploy-infisical # builds dist/, resolves D1, deploys Worker + secrets
```

Both `make deploy-infisical` and [`.github/workflows/deploy.yml`](.github/workflows/deploy.yml) execute the same shared script: [`scripts/deploy-cloudflare.mjs`](scripts/deploy-cloudflare.mjs). Lowercase Cloudflare keys (`cloudflare_api_token`, `cloudflare_account_id`, `cloudflare_d1_database_id`) are normalized automatically by [`scripts/with-infisical.sh`](scripts/with-infisical.sh).

### Required Cloudflare Token Permissions

- **Account → Workers Scripts → Edit** (all Workers)
- **Account → D1 → Edit**
- **Account → Account Settings → Read**
- *(Optional)* **Account → Workers AI → Edit**

### AI Routing (Zero Key Required by Default)

1. **Optional BYO Google AI Studio key** (kept in browser `sessionStorage` only) via Cloudflare AI Gateway.
2. **Default:** Cloudflare Workers AI (free Neurons tier).
3. **Floor:** Deterministic Evidence Packet template (zero hallucinations, zero API cost).

## Architecture

| Layer | Path | Notes |
| --- | --- | --- |
| Domain | `src/domain/` | Pure TS + `chessops` + `ts-fsrs` (FSRS-6) + `blood_motifs_v3.wasm` (3.85 KiB brotli) |
| Worker API | `src/worker/` | Hono RPC, Better Auth (Lichess PKCE), D1 / Node 22 `node:sqlite`, Workers AI |
| Mobile PWA | `src/web/` | Vite, React 19, TanStack Router & Query, Chessground, SF19 Lite WASM worker |
| Benchmarks | `benchmarks/` | Reproducible PGN, Stockfish 19 Lite, Verifier, Blood vs Rust WASM arena, 1500 Rapid |
| Docs & ADRs | `GLOSSARY.md`, `docs/adr/` | Domain glossary and decision records (`0001`–`0007`) |

## Verification & Benchmarks

```bash
npm run verify
node .agents/skills/verify-chess-coach/control-chess-coach.mjs doctor
node .agents/skills/verify-chess-coach/control-chess-coach.mjs smoke-api
node benchmarks/chess-kernel-arena/run-arena-v2.mjs
```

See [`benchmarks/README.md`](benchmarks/README.md) for all measured results, hardware specs, and honest caveats:

- **`chessops@0.15.2`:** 35× faster than `chess.js` on PGN parsing.
- **`stockfish-19-lite-single.wasm` (`1.76 MiB`):** 12.4× faster than `asm.js`, two-pass capped (`d12/250ms` + `d14/1200ms mpv=3`).
- **`blood_motifs_v3.wasm` (Anomaly `blood v0.0.27`):** **36.1×** faster than `chessops` JS (`4.40 ms` vs `159.07 ms`, `0.71 µs/pos`, `236.2` games / 10 ms Worker CPU, `0 / 2,267` parity mismatches across GM + ~1500 Rapid games), statically imported in Workers with deterministic TS fallback.
- **Faithfulness Gate:** Covered by `tests/faithfulness-adversarial.test.ts` (illegal moves, prose SAN tokens, eval flips, unbacked tactics, forced-mate hallucinations, and square-context false-positive guards).

## License

`GPL-3.0-or-later`
