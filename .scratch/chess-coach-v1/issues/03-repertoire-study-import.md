# 03: Select and sync Lichess Studies into transposition-aware Repertoire

**What to build:** Let a **Player** pick specific Lichess Study IDs (never bulk `/study/by/{user}/export.pgn`) or paste raw PGN to build their **Repertoire** in D1. Parse with `chessops` while validating positions (`pieceCount <= 32`), index every node by 4-field legal-EP `PositionKey` so move-order transpositions merge cleanly, and preserve every variation, comment, NAG, `[%cal]`/`[%csl]` arrow, clock/eval annotation, and Study idea/trick/trap verbatim.

**Blocked by:** 02: Lichess OAuth PKCE sign-in and session isolation

**Status:** ready-for-agent

- [ ] Selecting a Study ID fetches that single Study's PGN (or accepts pasted PGN) and displays imported chapters, line counts, and any skipped invalid boards.
- [ ] Parsing preserves nested RAV variations, comments, NAGs, `[%cal]`/`[%csl]` shapes, `[%eval]`, `[%clk]`, and unicode figurines (verified against GM David Navara's 19 KB WCC 2026 study fixture with 0 illegal moves).
- [ ] Rejects invalid FENs/setups with >32 pieces before storage or downstream engine calls.
- [ ] Reaching the same position via different move orders (e.g., `1.c4 e6 2.Nc3 Nf6 3.d4 d5` vs QGD) resolves to the same `PositionKey`, and pseudo-legal en passant squares are stripped.
- [ ] Resyncing a Study updates **Repertoire** theory idempotently without deleting coaching history or FSRS review state.
