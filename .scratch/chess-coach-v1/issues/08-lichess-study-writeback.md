# 08: Optional in-place Lichess Study gamebook write-back

**What to build:** Let a **Player** who granted `study:write` push a reviewed **Game**'s **Coaching Notes** and verified engine/Study variations into a reusable `gamebook` chapter slot inside a dedicated Lichess Study, avoiding the 64-chapter silent drop bug and non-ASCII glyph import breakage, with a preview/dry-run step before modifying the remote Study.

**Blocked by:** 06: Grounded Coaching Notes, Q&A chat, and Faithfulness Check

**Status:** ready-for-agent

- [ ] Generates valid Lichess-safe PGN using standard NAGs (`$1–$19`) instead of non-ASCII glyphs (`∓`, `□`) and preserves verified `[%cal]`/`[%csl]` arrows and Study notes.
- [ ] Shows a dry-run preview of the chapter PGN/changes before sending any write request to Lichess.
- [ ] Reuses fixed chapter slots via `POST /api/study/{studyId}/{chapterId}/moves` (HTTP 204) instead of appending unbounded chapters.
- [ ] When creating a chapter via `import-pgn`, inspects the JSON response body for `"error"` even when Lichess returns HTTP 200 (handles the 64-chapter silent overflow trap `lila#17737`).
- [ ] Players in read-only mode (without `study:write`) see a clear copy-PGN fallback instead of a broken button.
- [ ] Tested against mocked Lichess Study HTTP responses covering 204 update, HTTP 200 + JSON `"error"`, and read-only scope.
