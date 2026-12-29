# 07: Reach-weighted Leaks, hybrid Explorer/Maia fallback, and FSRS-6 auto-credit

**What to build:** Personalize study priorities across a **Player**'s **Games**: rank **Deviations** and **Leaks** by `P_reach × ΔWin%` using authenticated Lichess Explorer (`n ≥ 50`, Dirichlet smoothing) with a Maia fallback interface when samples are scarce, automatically credit remembered live moves in `ts-fsrs` (FSRS-6), display a mobile-friendly **Leak** dashboard grouping repeated mistakes by motif and game phase, and run bulk imports (20+ **Games**) in the browser to stay inside Workers Free's 10 ms CPU cap.

**Blocked by:** 05: Browser Stockfish 19 Lite and deterministic Evidence Packet

**Status:** ready-for-agent

- [ ] Authenticated Explorer client sends Bearer token (never calls unauthenticated Explorer) and switches to the Maia fallback slot when band sample count `< 50` or out of book.
- [ ] `P_reach × ΔWin%` ranks frequent, costly **Deviations** above rare one-off sidelines (`P_reach < 1%` hidden unless faced ≥2× personally).
- [ ] Playing a memorized **Repertoire** move in a live **Game** automatically records an FSRS-6 `Good` review; committing a **Player Deviation** records `Again` (idempotent on resync — re-syncing the same **Game** does not double-credit).
- [ ] **Leak** dashboard surfaces repeated **Player Deviations**, common **Opponent Deviations** (gaps), and motif/phase mistake buckets (hanging pieces, isolated pawns, king in center, opening/middlegame/endgame drops).
- [ ] Bulk import of 20+ **Games** runs parsing/profiling client-side and syncs compact summary rows to D1 without hitting Worker CPU limits.
- [ ] Verified in `control-chess-coach` on mobile viewport with Zen Mode Elo hiding honored across the dashboard.
