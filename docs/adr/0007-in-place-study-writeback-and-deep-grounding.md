# In-place Lichess Study write-back and deep-calculation grounding

Two core constraints govern accuracy and mobile study sync:

1. **In-place Study Write-Back (Q19):** Optional coaching write-back reuses fixed `gamebook` chapter slots via `POST /api/study/{studyId}/{chapterId}/moves` (HTTP 204) instead of appending endless new chapters, parses JSON bodies for `"error"` on `import-pgn` (Lichess returns HTTP 200 when dropping chapters past 64, `lila#17737`), and emits standard NAGs (`$1–$19`) instead of non-ASCII glyphs (`∓`, `□`).
2. **Study-Grounded & Deep-Calculation Grounding:** The coach must tell the **Player** what they should have done **based on their selected Lichess Studies and opening courses** — preserving verbatim **ideas, tricks, traps, plans, and annotations**. Hallucinations include **not only illegal or wrong moves**, but also **missed tactical lines and ideas hidden several moves deep** that an LLM cannot see by intuition.

## Consequences

- Every **Evidence Packet** must pair verbatim **Repertoire** Study notes/arrows/variations with multi-ply deterministic Stockfish PV lines (`TRACE-Chess` supporting + contrastive subgraph) and executable `BinProp`-style motif facts.
- **Faithfulness Check** must verify move legality, board facts, evaluation verdicts, **and** that any claimed threat/plan/tactic appears in the verified engine lines or Study notes — never invented from LLM memory.
- Bulk `/api/study/by/{user}/export.pgn` is banned (timed out >15 s); always sync user-selected `studyId`s individually.
