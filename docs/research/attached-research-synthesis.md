# Deep Research Synthesis: Attached Reports, TanStack, `pstack` & Anomaly `blood`

*Verified December 29, 2026 — synthesizes both attached user research reports (`Lichess_Chess_Coach_Research_(1)-x2vw99.pdf` and `Ground_the_Board_First,_Then_Let_the_Coach_Speak_—_Personal_Chess_Coaching_Architecture-yvs2m6.html`), live API probes, and independent primary-source checks.*

---

## 1. Key Upgrades Extracted from Your Two Attached Research Reports

### A. Stronger Grounding & Motif Architecture
- **`BinProp` (`arXiv:2610.23166v2`, Nov 2026, Nebius AI):** Compile chess concepts into **executable boolean motif functions** (`motif(fen) -> bool`) validated against *nearby negatives* (lines sharing the same prefix that deviate in the last 2 plies). Fill deterministic templates first, then let the LLM *only rewrite for readability* behind a fact-checker. Nearly triples motif generalization across 8 models (`0.079 → 0.235`, vs. `0.051` for CCC).
- **4-Field Legal-EP Position Key (`en_passant="legal"`):** Standard FEN includes an en passant target square after every double pawn push even when *no enemy pawn can legally capture*, causing silent transposition/cache misses (`python-chess #162`). Always strip halfmove/fullmove clocks **and** clear pseudo-legal EP squares.
- **No same-side plan lists without turn placeholders:** Passing `["g5", "g4"]` directly to a SAN parser flips color attribution on move 2 — use `"."` opponent placeholders or explicit UCI/ply-indexed moves.
- **Never send raw FENs to reasoning models:** In `ACT-Eval` Appendix C.3, Qwen3-32B hit thinking-token cutoffs on **62%** of runs (Qwen3-8B: **92%**) just counting rank squares.

### B. Human Move Modeling & Personalization (Strengths / Weaknesses / Study Plan!)
- **`Maia-2` (NeurIPS 2024, MIT) vs. `Maia-3` / Chessformer (ICLR 2026, AGPL-3.0):**
  - **Maia-2** (MIT code + weights): unified 23M model across 11 Elo buckets; **INT8/FP16 ONNX shrinks to 22.7 MB** for browser execution (`dev.to`, Oct 2026). Caveat: Markovian (weak on moves 1–10), and `inference_each()` returns **White-POV expected score** even though its board input is mirrored!
  - **Maia-3** (AGPL-3.0): keeps 10 moves of history, ships CPU-friendly 5M/23M/79M sizes, covers 600–2600 Elo, boosts accuracy `52.0% → 57.1%`. Restrictive AGPL-3.0 if ever commercializing.
- **Expected Win% Cost Ranking (Personalized Prioritization!):**
  $$P_{\text{reach}}(v \mid B) = \sum_{u \to v\text{ (opp)}} P_{\text{reach}}(u \mid B) \cdot P_B(m_{uv} \mid u)$$
  $$\text{Priority}(v) = P_{\text{reach}}(v \mid B) \times \Delta\text{Win\%}(v)$$
  - Filter out rare sidelines (`P_reach < 1/100` unless faced ≥2× personally) so your study queue stays small and high-yield.
  - **Hybrid Explorer + Maia fallback:** Use authenticated Lichess Explorer when band sample count `n ≥ 50` (with Dirichlet smoothing); fall back to Maia when `n < 50` or out-of-book to catch tempting human traps (`P_Maia(inaccuracy) > 10%`).
- **Auto-Personalizing Strengths & Weaknesses (new user ask!):**
  - Silently infer active rating band (e.g., rolling median of last 30 games in that time control) — never hardcode `1500` or `rapid`.
  - Optionally support **Zen Mode Rating Privacy** (hide Elo numbers in coaching UI while still using band internally).
  - Track **per-opening / per-motif / per-phase** performance across games:
    - Repeated **Player Deviations** (recall/habit leaks) vs. **Repertoire Gaps** (common opponent surprises) vs. **Tactical/Structural Misses** (grouped by executable `BinProp`-style motif detectors + Lichess game `phases`/`accuracy` fields added in May–Jul 2026!).
    - Credit **remembered live Lichess moves** as automatic **FSRS-6** reviews (via `ts-fsrs`, MIT) — like Chessbook, where real games supply ~20% of review credit!

### C. Critical Lichess API & Mobile Traps (Verified Late 2026)
- **Lichess Flutter App `v0.33.1` (Dec 21, 2026):** Now includes **Stockfish 19**, **offline Maia**, persistent Zen Mode, server analysis requests on study chapters, variation promotion sync, and in-app chapter creation.
- **Opening Explorer Auth (March 2026):** Locked behind OAuth Bearer token (`lila#19610`). **Live-confirmed `HTTP 401`** in our sandbox probe today!
- **64-Chapter Silent Overflow (`lila#17737`):** `POST /api/study/{studyId}/import-pgn` past 64 chapters returns **HTTP 200** with `"error"` in JSON while silently dropping overflow! Always parse JSON body for `"error"`.
- **In-place chapter updates:** Verified directly from `lichess-org/api` OpenAPI YAML — **`POST /api/study/{studyId}/{chapterId}/moves`** (returns `204`, replaces moves without altering tags). Reuse fixed coaching slots rather than blowing past 64 chapters! Renaming chapters via API is still open (`api#660`).
- **Cloud Eval Lockout (`lila#18781`):** Hard `3,000 req/24h per IP` cap with a 24h lockout — treat only as optional cache hit (and notice our live probe confirmed `access-control-allow-origin: *`!).
- **Non-ASCII glyph trap:** `∓`, `□` directly after moves break Lichess PGN import — export standard NAGs (`$1–$19`).
- **Real Study Export Timeout Trap:** Calling `/api/study/by/{user}/export.pgn` on an account with large studies timed out after 15s (895 KB streamed) in our live probe — always fetch **selected `studyId`s individually**.
- **Tool Status Corrections (from attached audit):**
  - **Listudy** is effectively stalled (changelog stopped 2022, broken 2026 issues `#183/#188/#194`). Don't adopt or fork it.
  - **En Croissant v0.16.2** (Dec 12, 2026, GPL-3.0 desktop), **NeuralPGN v0.1.4** (Jul 2026, MIT desktop), and **Chessic v1.0.0** (Dec 2026, Chrome ext with `ts-fsrs` + Maia ONNX + Stockfish) are the standout OSS references to borrow ideas from.

### D. License Awareness (Important if Opening to Others Later)
| License | Libraries / Assets | Implication |
| --- | --- | --- |
| **MIT / BSD-2** | `chess.js`, `ts-fsrs`, `Maia-2`, `NeuralPGN`, `hono`, `zod`, `drizzle-orm`, `better-auth`, `@tanstack/*`, `BinProp` | Safe for both open-source and commercial/closed apps. |
| **GPL-3.0** | `chessops`, `@lichess-org/chessground`, `stockfish`, `OpeningTree`, `En Croissant` | Fine for personal/open-source; shipping in a web app requires GPL compliance (disclosing modified/combined frontend source). |
| **AGPL-3.0** | `Maia-3`, `chessagine-mcp`, `Chessstack`, `Listudy`, `Lichess` | Network-copyleft: if exposed as a hosted multi-user service, you must publish your service source under AGPL-3.0. |

*Practical takeaway:* If you plan to **open-source** Chess Coach, GPL/AGPL is totally fine. If you ever want the option to keep it **closed-source / commercial**, prefer `Maia-2` (MIT) over `Maia-3` (AGPL), and avoid bundling `chessagine-mcp` directly into a closed backend.

---

## 2. Live API Probe Results (Dec 29, 2026, Idle Devbox)

| Endpoint | HTTP | Latency | Size | CORS `*`? | Notes |
| --- | :---: | :---: | :---: | :---: | --- |
| `lichess.org/api/games/user/DrNykterstein?max=5&evals=true&opening=true&clocks=true&accuracy=true&pgnInJson=true` | **200** | 0.26s | 29.4 KB | n/a | 5/5 GM games had `analysis`, `accuracy`, `opening`, `clocks`, `pgn`. (1500 Rapid players often lack server evals until requested.) |
| `explorer.lichess.org/lichess?...` (unauth) | **401** | 0.13s | 172 B | — | **Confirmed** March 2026 auth requirement live! |
| `lichess.org/api/cloud-eval?...&multiPv=3` (single probe) | **200** | 0.09s | 317 B | **Yes** | Depth 55! Safe only as a rare opportunistic cache hit. |
| `lichess.org/api/cloud-eval` burst (`L07dBpjM`, 15 plies, 150ms spacing) | **429** | — | — | — | **0/15 hits — ALL HTTP 429!** Shared-IP 3,000/24h cap or strict rate limit confirms **do NOT rely on Cloud Eval**. |
| `www.chessdb.cn/cdb.php?action=queryall...` | **200** | 0.69s | 3.5 KB | **No** | 7× slower, no CORS, engine/master draw rates (`96.4%` draw) — don't mix with human Win%. |
| `chess-api.com/v1` (POST depth=12) | **000** | **15.0s timeout** | 0 B | — | **Do NOT depend on this** as core infra! |
| `lichess.org/api/study/by/lichess/export.pgn` | **200** | **>15s timeout** | 895 KB+ | — | Real studies include unicode figurines (`♔e8`, `♗d7`), 4-level RAVs, multiple `{}` comments per move! Export **by `studyId`**, never bulk all studies. |

---

## 3. TanStack on Cloudflare Workers Free: Start vs. Router+Query SPA + Hono

Both are first-class on Cloudflare in late 2026 ([Cloudflare TanStack Start guide](https://developers.cloudflare.com/workers/framework-guides/web-apps/tanstack-start/), updated Nov 5, 2026). Latest `@tanstack/react-start` on npm is **`1.170.3`** (Dec 23, 2026; requires `vite >= 8.0.0`, bundles `@tanstack/react-start-rsc`, `@tanstack/start-server-core` 532 KB unpacked, `@tanstack/react-start` 106 KB unpacked, `@tanstack/react-start-server` 9 KB unpacked — opt-in RSC, not RSC-by-default). Key trade-off for **our** app:

| Dimension | **TanStack Start** (SSR + Server Functions) | **TanStack Router + Query (Vite SPA) + Hono API Worker** *(Recommended)* |
| --- | --- | --- |
| **Free-tier CPU & request budget** | Every non-prerendered SSR navigation invokes the Worker (counts toward 100k/day & 10 ms CPU). | **All page loads are free, unlimited Static Assets (0 ms Worker CPU).** Worker runs only on `/api/*`. |
| **Offline PWA + Stockfish WASM + Chessground** | Extra SSR/hydration guards (`typeof window`) around board & Web Worker. | Client-first by nature — zero hydration mismatches, trivial Service Worker caching. |
| **Better Auth + Drizzle + D1** | Works (community starters exist), occasional Vite/SSR issues (e.g. `TanStack/router#5323`). | Battle-tested Hono middleware (`c.set("auth", auth)` + `ctx.waitUntil`). |
| **Type safety (RPC)** | Built-in `createServerFn`. | **Hono RPC (`hc<AppType>`) + Zod** gives identical end-to-end typed calls into TanStack Query! |
| **SEO / public pages** | Great SSR SEO. | Add static prerendered landing page later if needed (doesn't matter for a logged-in coach app!). |

**Verdict:** You get everything you love about **TanStack (Router + Query + Form/Table)** with *zero* SSR/hydration pain and *zero* wasted Worker CPU by choosing **Vite + TanStack Router + TanStack Query + Hono RPC + Better Auth + D1** via `@cloudflare/vite-plugin`.

---

## 4. `blood` by Anomaly (`anomalyco/blood`) — Verified Check

- **What it is:** A brand-new MIT-licensed general-purpose language from **Anomaly** (the OpenCode team), published Dec 22, 2026 (`v0.0.25` README / `v0.0.26` skill snapshot, 21k★, self-hosting compiler, native + WebAssembly, zero GC, no lifetime syntax, typed effects `needs`/`provide`, refinement types, shrinking property tests, finite model checking, bundled `skills/blood/SKILL.md`, custom zero-import WASM UI adapter `pkg/ui/web/`).
- **WASM bench check:** `bench/wasm/README.md` runs 6 freestanding workloads against Rust (`-C opt-level=3 -C lto=fat +simd128`), though current repo notes *"Speed numbers are left out until they are measured again."*
- **Official warning straight from Anomaly's README & `SKILL.md`:** *"Pre-alpha: No back-compat before 1.0. `std.crypto`, `std.hash` BLAKE3, and crypto/TLS packages are unaudited; **not for production**."* Ownership checker has known gaps; outside PRs closed; no Cloudflare/Better Auth/chess ecosystem.
- **Verdict for Chess Coach:** **Do NOT build our app in Blood today.** Keep an eye on it for future *freestanding tiny WASM kernels* or side CLI experiments. Meanwhile, steal Blood's best **ideas** into TypeScript right now: explicit DI boundaries (`needs`/`provide` style), discriminated/branded types (`pstack`'s `typescript-best-practices`), and property-based testing (`fast-check` for POV symmetry & legal-EP FEN!).

---

## 5. `pstack` Deep Inspection (Stacks, Flows & Antigravity Fit)

- **Stack orientation:** Scanned all markdown files in `backnotprop/pstack` — it is **framework-agnostic** (mentions `worktree` in 26 files, `perf` in 14, `TypeScript` in 8, `Lean 4` in 6, `CDP`/`Playwright` in 5/3, `SQLite` in 3). It doesn't care if you pick TanStack, Hono, or Cloudflare.
- **Official Antigravity support (`docs/harness/antigravity.md`):**
  - **Plugin install (recommended to avoid `/swarm` clash):** `agy plugin install https://github.com/backnotprop/pstack` → exposes `/pstack:<name>` skills + `comment-sicko` agent.
  - **Standalone install:** `npx skills add backnotprop/pstack` into `.agents/skills/` or `~/.gemini/config/skills/` (`/<name>`).
  - Maps Cursor primitives cleanly to Antigravity: `Task` → `invoke_subagent` (4 tiers: `inherit`/`flash_lite`/`flash`/`pro`, **no cross-vendor slug pinning**), `AskQuestion` → `ask_question`, todolist → `update_steps`, `control-ui` → `browser` subagent, `create-skill` → `agy-customizations`.
- **Core workflow model:**
  1. Give `/poteto-mode` **goal + pass/fail check + proof wanted + constraints** (not a list of skill names).
  2. It selects from **22 playbooks** (`feature`, `bug fix`, `prototype`, `perf`, `hillclimb`, `eval`, `autonomous run`, etc.) and cites leaf **principles** (`foundational-thinking`, `laziness-protocol`, `attack-the-premise`, `prove-it-works`, `type-system-discipline`, `boundary-discipline`, `make-operations-idempotent`, etc.).
  3. Built-in discipline gems perfect for *this* project:
     - **`benchmark-checklist`** (7-question measurement vetting: limiter, tuning, limits, errors, ≥5 alternating runs, end-to-end relevance, work happened).
     - **`create-verification-skill`** (generates a repeatable `verify-chess-coach` skill + feature map driven against the real app).
     - **`create-formal-verification-skill`** (great for proving **idempotent Lichess Study sync**, **64-chapter rollover safety**, or **no POV sign flips**!).
     - **`hillclimb`** playbook (best possible way to iterate on **Coaching Note** prompt + **BinProp** motif quality with frozen harness scores!).
     - **`typescript-best-practices`** (branded `EpdLegal`, `WhiteCp`, `MoverWinPct` types make eval sign flips a **compile-time error**!).
- **How to combine with Matt Pocock cleanly:** Matt Pocock for **Discovery → `GLOSSARY.md` / ADRs → Spec → Tickets**; `pstack` (skipping colliding `tdd`/`teach`) for **Architect → TS Discipline → Verify → Benchmark/Hillclimb**.
