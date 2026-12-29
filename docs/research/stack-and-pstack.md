# Stack, Engine, Auth, Secrets & `pstack` Research (Verified Dec 2026)

## 1. Zero-Server-Cost Stockfish Options (Q8)

Cloudflare Workers Free caps CPU at **10 ms/request** (no Containers — paid $5/mo), so Stockfish cannot run inside the Worker. Verified alternatives:

| Option | Server Cost / Effort | Consistency & Multi-User Scaling | Catch |
| --- | --- | --- | --- |
| **`stockfish` npm (`stockfish-19-lite-single.js` + `.wasm`)** ([npm](https://www.npmjs.com/package/stockfish), Dec 2026) | **$0** — runs in Web Worker on each user's browser/phone! | **Best.** Scales to unlimited users for $0; consistent Stockfish 19 NNUE; **no `COOP`/`COEP` headers or `SharedArrayBuffer` required**. | Runs only while browser tab is open (not headless cron); ~3–7 MB one-time cached download. |
| **Lichess `?evals=true` export** ([Lichess API](https://lichess.org/api)) | **$0** — instant if game already has Lichess server analysis. | Good shortcut; skips games nobody requested server analysis for. | Mixes SF versions if combined with Cloud Eval; can't trigger analysis on unanalyzed games via API. |
| **ChessDB (`chessdb.cn/cdb.php`)** | **$0** — deep propagated evals for popular lines. | Great for opening positions; poor for novel middlegames. | External dependency, undocumented rate limits/SLA. |
| **`chess-api.com`** ([site](https://chess-api.com/)) | Free REST API (SF 19, depth-limited). | Easy prototyping, risky as sole multi-user backbone. | Third-party server, potential throttling/downtime. |

**Recommendation:** Put a clean `EngineEvaluator` interface in shared TypeScript:
1. Reuse Lichess `?evals=true` instantly when present, and
2. Run **`stockfish-19-lite-single.wasm`** in a browser Web Worker for any unanalyzed game (lazy-loaded on demand, cached by Service Worker). Zero servers to run, $0 per user.

---

## 2. Recommended Stack (Cloudflare Free Tier + Multi-User Ready)

Single TypeScript monorepo (`pnpm` workspaces) so `chess.js`, **Position Key** normalization, **Evidence Packet** Zod schemas, and the **Faithfulness Check** run identically in the browser, Worker, and benchmark CLI:

- **Backend API:** Cloudflare Workers + **Hono** + **Drizzle ORM** + **D1** (SQLite) + **Workers Static Assets** (free & unlimited for the PWA + WASM).
- **Auth:** **Better Auth** (1.5+, [docs](https://better-auth.com/docs/adapters/drizzle)) + `genericOAuth` for **Sign in with Lichess** (OAuth2 **PKCE** public client — **no client secret needed**, verified via [lichess-org/api-demo](https://github.com/lichess-org/api-demo)). Zero password hashing = stays way under Workers Free 10 ms CPU!
  - *4 mandatory Better Auth + D1 gotchas* (from [Feb 2026 production guide](https://medium.com/@senioro.valentino/better-auth-cloudflare-workers-the-integration-guide-nobody-wrote-8480331d805f)):
    1. Create one `auth` instance per request and attach via `c.set("auth", auth)` (no module-level singletons).
    2. Pass `ctx.waitUntil` so background session/token cleanup completes.
    3. Keep interactive transactions **off** (unsupported on D1).
    4. Disable `cookieCache` if using KV `secondaryStorage` (known bug `#4203`).
- **AI Layer:** Cloudflare **AI Gateway** → Google AI Studio (Flash/Flash-Lite free tier) → Workers AI (10k free Neurons/day) → deterministic template fallback.
- **Secrets:** **Infisical** Cloud (Free tier: 5 identities, unlimited projects, 3 environments) with native **Cloudflare Workers Secret Sync** ([Infisical docs](https://infisical.com/docs/integrations/secret-syncs/cloudflare-workers), updated Dec 2026). *Note:* Worker Preview environments aren't separately targeted by native sync yet ([infisical#8498](https://github.com/Infisical/infisical/issues/8498)), so use separate Worker names or `infisical run` locally.
- **Frontend / PWA:** React + Vite + TypeScript + Tailwind + **Chessground** (Lichess's touch-friendly board) + lazy `stockfish-19-lite-single.wasm` Worker.
- **PGN Parsing Trap:** `chess.js` alone handles *mainlines* only — for Lichess Study chapters with **variations, comments, and arrows**, pair it with a variation-aware PGN parser (e.g., `@mliebelt/pgn-parser` or `pgn-parser` / Lichess `chessops`!) and verify against real exported Study PGNs. *(Note: `chessops` is Lichess's own TypeScript library with PGN trees, FEN/EPD, legal moves, and Chessground compatibility!)*
- **Benchmarks & Tests:** **Vitest** + `packages/evals` benchmark suite (golden faithfulness fixtures + `ACT-Eval` sample slice + latency/token tracking).

---

## 3. `pstack` Guide, Flows & Comparison vs. Matt Pocock Skills

**What is `pstack`?** Created by Lauren Tan (`@poteto`, React Core Team / Cursor), `pstack` is an open-source pack of **skills, 22 playbooks, and 24 engineering principles** designed to stop AI coding agents from shipping "slop" ([backnotprop/pstack](https://github.com/backnotprop/pstack), 9.8k★, MIT, includes an **Antigravity adapter**!).

**How its flow works:**
1. You give `/poteto-mode` **a goal + how you'll prove it's done** (don't micromanage steps).
2. It picks a playbook (e.g., `feature`, `bug fix`, `prototype`, `perf`, `hillclimb`, `eval`, `investigation`).
3. It applies named principles (e.g., `foundational-thinking`, `laziness-protocol`, `attack-the-premise`, `subtract-before-you-add`) and routes to specialist skills (`architect`, `how`/`why`, `interrogate`, `arena`, `create-verification-skill`, `benchmark-checklist`, `unslop`, `bro`).

**How it pairs with Matt Pocock's skills (already installed):**
- **Overlaps (avoid colliding):** Both have `tdd` and `teach`. Matt's `grill-with-docs` + `domain-modeling` + `to-spec` + `to-tickets` are cleaner for **product/domain discovery & specs**; `pstack`'s `poteto-mode` + `architect` + `create-verification-skill` + `benchmark-checklist` + `hillclimb` are stronger for **implementation rigor, verification, and scientific metric improvement**.
- **Recommended selective installs from `backnotprop/pstack`** (skip full duplicate install so names don't collide with Matt's `tdd`/`teach`!):
  - `typescript-best-practices` (sharper TS types across our monorepo)
  - `benchmark-checklist` (vets our Day-1 faithfulness & latency numbers)
  - `create-verification-skill` + `maintain-verification-skill` (scripts real end-to-end app proof!)
  - `architect`, `arena`, `interrogate`, `blast-radius` (design & adversarial code review)
  - `unslop`, `bro` (clear, jargon-free explanations!)
  - *(Optional)* `poteto-mode` + `principle-*` if you want to try the full playbook driver — best learned by invoking it explicitly on one feature (`feature`) and on prompt/verifier tuning (`hillclimb`)!
