# Chess Coach v1 — Grounded Opening & Game Coaching Spec

**Status:** ready-for-agent  
**Tracker:** Local markdown under `.scratch/chess-coach-v1/` (no remote GitHub repo configured yet)  
**References:** [GLOSSARY.md](../../GLOSSARY.md), ADRs `0001`–`0007`, [benchmarks/README.md](../../benchmarks/README.md)

## Problem Statement

A chess **Player** who plays and studies mainly on Lichess mobile wants to improve from their own **Games** and their own curated Lichess Studies and opening courses — not generic advice. Existing AI chess coaches fail in two ways:

1. **Shallow hallucinations:** they suggest illegal moves, misread board squares, or flip who is winning because they try to parse raw FEN/PGN text.
2. **Deep-calculation blind spots:** even when a suggested move is legal, language models miss tactics, traps, and refutations hidden several moves deep because they do not run real search.

On top of that, server-side Stockfish hosting gets expensive fast if other **Players** join later, existing Lichess Study tooling has API quirks (64-chapter silent drops, Explorer login requirements, Cloud Eval rate limits), and the **Player** wants to stay grounded inside their chosen Studies — preserving the exact ideas, tricks, traps, plans, and arrows they saved — while learning their own strengths and recurring **Leaks** automatically.

## Solution

Build an open-source, mobile-first PWA hosted on Cloudflare's free tier (static SPA + thin Hono API + D1 + Better Auth + Infisical secret sync) paired with optional Lichess Study write-back. Every coaching flow follows the same strict rule: **compute deterministic facts first, narrate second, verify deterministically before display.**

- Run **Stockfish 19 Lite** (`1.76 MiB` WASM, zero `COOP`/`COEP` headers) directly on the **Player**'s device with two-pass time caps, so compute costs \$0 per additional **Player**.
- Import selected Lichess Studies (or raw PGN) into a transposition-independent **Repertoire** keyed by 4-field legal en passant **Position Key**, keeping all Study ideas, tricks, traps, plans, arrows, and variations verbatim.
- Compare recent **Games** against the **Repertoire** to surface **Player Deviations** and **Opponent Deviations**, backed by multi-ply Stockfish lines, executable board motifs, and authenticated human move stats.
- Pair post-**Game** **Coaching Notes** (Goal 1) and interactive grounded Q&A (Goal 3) together through Cloudflare AI Gateway: **default Cloudflare Workers AI free Neurons**, optional bring-your-own Google AI Studio key, and an always-available deterministic template floor.
- Gate every **Coaching Note** with a deterministic **Faithfulness Check** catching both illegal/unsupported moves and invented or blind-spot deep tactical claims.
- Track recurring **Leaks**, silently infer active rating band (with optional Zen Mode Elo hiding), prioritize issues by reach probability × Win% loss, and auto-credit remembered live moves with FSRS-6 spacing.
- Keep an ongoing benchmark lane covering 1500-band Rapid **Games**, Maia-2 vs. Maia-3, mobile timings, and an experimental Anomaly `blood` WASM kernel benchmark.

## User Stories

1. As a **Player**, I want to sign in with my Lichess account using OAuth PKCE, so that the app can read my **Games** and selected Studies securely without storing my password.
2. As a **Player**, I want the app to work in read-only mode if I decline `study:write`, so that I can still use the PWA coach without granting edit access to my Lichess Studies.
3. As a **Player**, I want to select specific Lichess Study IDs (or paste raw PGN) to build my **Repertoire**, so that I never wait for or hit timeouts on a bulk export of all my studies.
4. As a **Player**, I want my **Repertoire** import to preserve nested variations, comments, NAG annotations, `[%cal]`/`[%csl]` arrows, `[%eval]`, `[%clk]`, and unicode figurines, so that none of my opening ideas, tricks, traps, or plans are lost.
5. As a **Player**, I want resyncing a Study to refresh opening theory without deleting my coaching history or FSRS review state, so that my Study remains the single source of truth.
6. As a **Player**, I want move-order transpositions (such as reaching QGD via `1.c4 e6 2.Nc3 Nf6 3.d4 d5`) to match the exact same **Position Key**, so that the coach never falsely flags a transposed move as out of book.
7. As a **Player**, I want pseudo-legal en passant squares stripped from the **Position Key**, so that positions that are identical in chess rules always share cache entries and **Repertoire** notes.
8. As a **Player**, I want to pull my recent Lichess **Games** (including evaluations, opening tags, clocks, accuracy, and phase splits when present), so that I can review games I just played on mobile.
9. As a **Player**, I want bulk imports of 20+ **Games** to parse and profile in my browser, so that imports never trip Cloudflare Workers Free's 10 ms CPU cap.
10. As a **Player**, I want the app to automatically locate the first **Deviation** in each **Game** and tell me whether it was a **Player Deviation** or an **Opponent Deviation**, so that I know whether I forgot theory or faced a surprise.
11. As a **Player**, I want to see what I *should* have played directly from *my* **Repertoire** Study — along with its verbatim ideas, tricks, traps, and plans — on an interactive mobile-friendly board.
12. As a **Player**, I want the app to analyze unanalyzed **Games** right inside my browser with **Stockfish 19 Lite** WASM, so that I get accurate evaluations without waiting on rate-limited online services like Cloud Eval.
13. As a **Player**, I want engine search to run in two capped passes (fast scan on every move, deeper multi-PV only on critical swings), so that a single sharp position never freezes my phone for 40+ seconds.
14. As a **Player**, I want **Evidence Packets** to include real multi-move engine lines (supporting and contrastive), Win% deltas, and executable board facts (hanging pieces, pins/forks, isolated/passed pawns, center control, king safety), so that deep tactical threats are never left to AI guesswork.
15. As a **Player**, I want zero-LLM deterministic **Coaching Notes** to display immediately when analysis finishes (or when AI quotas run out), so that the coach is always accurate and usable.
16. As a **Player**, I want optional AI-written **Coaching Notes** to default to Cloudflare Workers AI (free Neurons) when I haven't added my own key, so that my **Games** are not sent to Google AI Studio's free tier unless I opt in.
17. As a **Player**, I want an optional setting to bring my own Google AI Studio key routed through Cloudflare AI Gateway, so that I can get higher quality/headroom when I want it.
18. As a **Player**, I want an interactive Q&A chat tied to the current **Game** or **Deviation** position, so that I can ask "why doesn't my move work?" or "what's the trap in my Study?" and get answers grounded strictly in the **Evidence Packet** and **Repertoire**.
19. As a **Player**, I want every AI **Coaching Note** and Q&A answer to pass a deterministic **Faithfulness Check** before I see it, so that invented illegal moves, bare-square misreads, flipped evaluation verdicts, and ungrounded deep-calculation claims are blocked automatically.
20. As a **Player**, I want every displayed **Coaching Note** to let me tap through the cited engine line and see the matching Study note verbatim, so that I can verify the coach's reasoning myself.
21. As a **Player**, I want the app to infer my active rating band silently from my recent **Games** per time control (not hardcoded to 1500 Rapid), so that coaching adapts automatically as I improve or play other time controls.
22. As a **Player**, I want an optional Zen Mode toggle that hides Elo numbers while still calibrating analysis to my band internally, so that I can focus on improvement without rating anxiety.
23. As a **Player**, I want **Deviations** and **Leaks** prioritized by how often they occur at my level multiplied by how much Win% they cost (`P_reach × ΔWin%`), so that rare one-off sidelines stop cluttering my study list.
24. As a **Player**, I want authenticated Lichess Explorer stats used when a position has enough real games (`n ≥ 50`), with a Maia human-trap fallback when sample count is low, so that I learn to punish practical traps rather than obscure computer quirks.
25. As a **Player**, I want my mistakes grouped into recurring **Leak** buckets (repeated **Player Deviations**, common **Opponent Deviations**, motif leaks like hanging pieces/isolated pawns, and opening/middlegame/endgame phase drops), so that I know my actual strengths and weaknesses.
26. As a **Player**, I want moves I remember correctly in live Lichess **Games** to automatically count as FSRS-6 reviews (and forgotten ones as lapses), so that real play feeds my spaced repetition schedule with zero extra clicks.
27. As a **Player**, I want an optional button to save a reviewed **Game**'s **Coaching Notes** and variations back into a reusable `gamebook` chapter inside a dedicated Lichess Study, so that I can review it inside the Lichess mobile app without blowing past the 64-chapter limit.
28. As a **Player**, I want Study write-back to emit standard NAGs (`$1–$19`) instead of non-ASCII symbols (`∓`, `□`) and check JSON `"error"` fields even on HTTP 200 responses, so that imports never silently fail or drop chapters.
29. As a maintainer, I want a scripted verification CLI + Feature Map generated early against the real running app, so that every subsequent change proves itself end-to-end with real checks and screenshots rather than guesswork.
30. As a maintainer, I want benchmarks covering real 1500-band Rapid blunders, Maia-2 vs. Maia-3, mobile WASM timings, and an experimental Anomaly `blood` WASM kernel, so that every architecture claim stays grounded in measured numbers.

## Implementation Decisions

- **Open-source stack (ADR 0005, 0006):** Client-first PWA built with Vite, TanStack Router, TanStack Query, `@lichess-org/chessground`, `chessops`, `ts-fsrs` (FSRS-6), and `stockfish` (`stockfish-19-lite-single.wasm`), talking via typed Hono RPC (`hc<AppType>`) + Zod to a Cloudflare Worker with Drizzle + D1 + Better Auth + KV (optional secondary storage). Secrets are managed in Infisical and synced to Cloudflare Workers. Page loads serve from unlimited Cloudflare static assets at 0 ms Worker CPU.
- **Better Auth + D1 invariants:** Instantiate auth per request on Hono context, pass `ctx.waitUntil` for async tasks, disable interactive D1 transactions, and disable `cookieCache` when KV `secondaryStorage` is enabled. Use `genericOAuth` with `pkce: true` and optional `clientSecret`.
- **Canonical chess domain types (branded for compile-time safety):** Separate `WhiteCp`, `MoverWinPct`, `PositionKey` (4-field legal en passant EPD), and `SanMove` so White/Black POV sign flips and unnormalized FENs fail at compile time rather than runtime.

```ts
// Decision-rich shape from benchmark prototypes
type PositionKey = string & { readonly __brand: "EpdLegal4Field" };
type WhiteCp = number & { readonly __brand: "WhiteCp" };
type MoverWinPct = number & { readonly __brand: "MoverWinPct" };

interface EvidencePacket {
  positionKey: PositionKey;
  fen: string; // always replayed & validated (pieceCount <= 32)
  sideToMove: "white" | "black";
  repertoireMatch: {
    studyId: string;
    chapterName: string;
    expectedSan: string;
    notesVerbatim: string[];
    shapes: string[]; // [%cal] / [%csl]
    nags: number[];
  } | null;
  deviation: { ply: number; actor: "player" | "opponent"; playedSan: string; expectedSan: string } | null;
  engine: {
    pass: 1 | 2;
    depth: number;
    lines: Array<{ pvSan: string[]; scoreWhiteCp: WhiteCp | null; mate: number | null }>;
    winPctLoss: number;
  };
  humanStats: { source: "explorer" | "maia2" | "maia3" | "none"; sampleCount: number; topMoves: Array<{ san: string; freq: number }> };
  motifs: Record<string, boolean | number>;
}
```

- **Lichess API rules:**
  - NDJSON game export reads `ev.eval` (fallback `ev.cp`, `ev.mate`), never assuming `ev.cp` only.
  - Selected `studyId` export only (bulk user study export timed out >15 s).
  - Explorer requires Bearer OAuth token (confirmed HTTP 401 unauthenticated).
  - Cloud Eval is strictly banned as a dependency (confirmed 15/15 HTTP 429 on burst).
  - Study write-back uses in-place `POST /api/study/{studyId}/{chapterId}/moves` (HTTP 204), parses JSON `"error"` on HTTP 200 `import-pgn`, emits NAGs instead of non-ASCII glyphs, and supports preview/dry-run before mutating a remote Study.
- **Safety around WASM and PGN parsing:** Always replay PGN moves or assert `pieceCount <= 32` before calling Stockfish (invalid FEN causes `stockfish-19-lite-single.wasm` to hard-exit with `exit(1)`, and `chessops` `Chess.fromSetup()` did not reject a 33-piece FEN). Run Stockfish in a Web Worker with `go depth 12 movetime 250` (Pass 1, MultiPV 1) and `go depth 14 movetime 1200` (Pass 2, MultiPV 3 on critical swings).
- **LLM routing & Faithfulness Check (ADR 0001, 0004, 0007):** Never send raw FENs to reasoning models (62%–92% cutoff in ACT-Eval). Send compact supporting+contrastive subgraph (`TRACE-Chess`) + executed `BinProp`-style motifs + verbatim Study notes. Default route: Cloudflare Workers AI free Neurons (optional BYO Google AI Studio key goes first via AI Gateway). Require structured claim output (moves, squares, eval verdict, tactic claims, cited numbers); reject any illegal move, bare-square false match, flipped verdict, unverified stat, or tactic/threat absent from the verified engine PV lines or Study notes — falling back cleanly to the deterministic template.
- **Personalization engine:** Rolling median of last 30 **Games** per time control infers active rating band; `P_reach × ΔWin%` prioritizes **Deviations** (`P_reach < 1%` suppressed unless faced ≥2× personally); `ts-fsrs` auto-credits live **Games**; bulk imports run client-side to respect Workers Free's 10 ms CPU cap.
- **Verification & R&D workflow (`pstack` + Matt Pocock):** Build a scripted verification CLI (`control-chess-coach`) + Feature Map in ticket 01 and maintain it throughout. Run `pstack`'s `benchmark-checklist` on all performance/accuracy claims. Keep experimental Anomaly `blood` WASM kernel work isolated in its own non-blocking benchmark ticket.

## Testing Decisions

- **Highest seams preferred:**
  1. **Typed Hono RPC + D1 API seam:** Test auth/session isolation, **Repertoire** import/resync idempotence, **Game** sync `.eval` parsing, **Deviation** classification, Study write-back dry-run/HTTP-200-error handling, and AI Gateway fallback routing using mocked external Lichess/AI HTTP adapters (no flaky network calls in unit tests).
  2. **Pure chess core seam (`chessops` + **Evidence Packet** + **Faithfulness Check**):** Test external behavior with real PGNs/Studies (including Navara WCC 2026 nested RAVs, unicode figurines, transpositions, legal-vs-pseudo-legal en passant), `fast-check` property tests (POV mirror symmetry, idempotent **Position Key**, 64-chapter rollover safety), and held-out poisoned **Coaching Note** fixtures (both illegal moves *and* fabricated deep-calculation traps).
  3. **Live end-to-end UI seam (`control-chess-coach` CLI + browser subagent):** Drive the running PWA like a real **Player** (open board, import sample PGN Study, run local SF19 Lite analysis, inspect verbatim Study note, ask grounded Q&A, check mobile viewport screenshots and console errors).
- **Good test rule:** Assert observable outputs (verdicts, cited moves, returned errors, UI state) — never internal helper call counts or private structure.
- **Prior art:** Prototype scripts under `benchmarks/` (`bench-pgn-parsers.mjs`, `bench-stockfish-wasm.mjs`, `bench-sf19-accuracy-and-asm.mjs`, `bench-verifier-eval.mjs`, `bench-motifs-and-personalization.mjs`, `bench-worker-bundle-and-cpu.mjs`) establish the baseline fixtures and measurements.

## Out of Scope

- Full standalone spaced-repetition drill trainer UI beyond auto-crediting live **Games** and displaying prioritized **Leaks** (Goal 2 follows after v1 ships).
- Opponent prep scouting reports (Goal 4 follows after v1).
- Custom in-app **Repertoire** tree editor (Lichess Studies remain the editor).
- Paid tiers, billing, multi-region paid Cloudflare Containers, or closed-source licensing.
- Relying on `cloud-eval`, `chess-api.com`, `chessdb.cn`, or unauthenticated Explorer endpoints.
- Shipping production code in Anomaly `blood` (restricted to non-blocking R&D benchmark ticket).
- Multi-user shared global game databases or social features.

## Further Notes

- Check **Maia-2 (MIT)** vs **Maia-3 (AGPL-3.0)** empirically in ticket 09 (especially moves 1–10 where Maia-3 improved accuracy `52.0% → 57.1%`); because the app is open source, either license is acceptable.
- Google AI Studio free tier allows prompt content to improve Google's products — only active when a **Player** opts in with their own key (never default).
- All benchmark numbers from server Node must be labeled as server-measured until timed on a real mid-range phone.
