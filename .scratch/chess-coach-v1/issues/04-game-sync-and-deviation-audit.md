# 04: Sync Lichess Games, detect Deviations, and show verbatim Study notes

**What to build:** Let a **Player** sync recent Lichess **Games** (parsing `evals`, `opening`, `clocks`, `accuracy`, `phases`, and reading NDJSON `.eval` with `.cp`/`.mate` fallbacks), walk each **Game** against their **Repertoire** by `PositionKey` to find the first **Deviation**, classify **Player Deviation** vs **Opponent Deviation**, and display the position on an interactive mobile-first `chessground` board with what they *should* have played and their Study's verbatim ideas, tricks, traps, and plans.

**Blocked by:** 03: Select and sync Lichess Studies into transposition-aware Repertoire

**Status:** ready-for-agent

- [ ] Syncing **Games** stores normalized move history, parsed evaluations (handles both `.eval` and `.cp`/`.mate`), accuracy, and phase metadata without relying on Cloud Eval.
- [ ] First **Deviation** is found via transposition-aware `PositionKey` lookup and labeled clearly as **Player Deviation** or **Opponent Deviation** (with side-to-move attribution verified for both White and Black).
- [ ] Tapping a **Game** shows an interactive `chessground` board jumping straight to the **Deviation**, highlighting played vs expected move, and displaying verbatim **Repertoire** Study notes, traps, plans, and `[%cal]`/`[%csl]` arrows.
- [ ] Active rating band is silently inferred from the rolling median of the **Player**'s recent **Games** per time control (never hardcoded to 1500 Rapid), with an optional Zen Mode toggle that hides Elo numbers in the UI.
- [ ] Verified live in `control-chess-coach` on mobile viewport (360 px) with zero console errors.
