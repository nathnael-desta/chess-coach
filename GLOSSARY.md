# Chess Coach

Personal, accuracy-first chess opening and game-coaching system grounded in the player's own opening repertoire, deterministic chess engine analysis, and real human move frequencies.

## Language

**Player**:
The chess player whose games are analyzed and whose improvement the system coaches (supports calibrating to any rating band and time control, starting with the owner's Lichess Rapid games).
_Avoid_: User, account, profile

**Game**:
A completed chess game played by the **Player**, identified by its source record and normalized move history.
_Avoid_: Match, party, replay

**Repertoire**:
The **Player**'s curated set of target opening positions, preferred moves, continuations, ideas, tricks, traps, plans, arrows, and human annotations imported from selected Lichess Studies or PGN courses.
_Avoid_: Opening book, database

**Position Key**:
The transposition-independent identity of a chess position (piece placement, side to move, castling rights, and legal en passant square only — ignoring halfmove/fullmove clocks and pseudo-legal en passant squares).
_Avoid_: Move order, FEN string, line ID

**Deviation**:
The first move in a **Game** that leaves the **Repertoire** (matched by **Position Key**).
_Avoid_: Mistake, novelty, out-of-book

**Player Deviation**:
A **Deviation** played by the **Player** when the opponent stayed inside the **Repertoire** — signals a recall or habit gap.
_Avoid_: Memory slip, blunder

**Opponent Deviation**:
A **Deviation** played by the opponent when the **Player** was still in the **Repertoire** — signals either a missing **Repertoire** branch (if common at the **Player**'s level) or an ad-hoc sideline to punish by principle.
_Avoid_: Surprise move, trap

**Evidence Packet**:
The deterministic, engine- and database-backed factual record for a **Game** or position (matched **Repertoire** Study notes, ideas, traps, and plans verbatim; **Deviation**; multi-ply engine PV lines and Win% deltas; human move frequencies; and verified executable motif facts) produced without any language model.
_Avoid_: Context, prompt dump, raw JSON

**Coaching Note**:
A concise, human-readable explanation, plan, or actionable tip grounded exclusively in an **Evidence Packet** and **Repertoire** annotations.
_Avoid_: AI review, commentary, LLM output

**Faithfulness Check**:
The deterministic verification step that checks a **Coaching Note** against its **Evidence Packet** for legal moves, accurate board facts, consistent evaluation verdicts, exact cited statistics, and claimed deep-calculation tactics/threats (catching both wrong moves and blind spots hidden several moves deep) before the note is shown.
_Avoid_: Guardrail prompt, LLM judge, sanity check

**Leak**:
A recurring pattern across multiple **Games** (such as a repeated **Player Deviation**, unpunished common **Opponent Deviation**, or repeated mistake type) prioritized by frequency and evaluation impact.
_Avoid_: Weakness, bug, error
