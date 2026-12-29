# Separate deterministic Evidence Packets from LLM narration

Most AI chess coaches pass raw PGN/FEN to an LLM and rely on prompting to reduce hallucinations, but even tool-augmented frontier models still make 7.5%–14.4% factual sub-claim errors and miss strategic plans (`arXiv:2608.04240v1`). We decided that a deterministic core always produces a typed **Evidence Packet** first (normalized **Position Key** transposition matching, **Repertoire** notes verbatim, single-engine Win% deltas, human move frequencies, and board facts), and any LLM **Coaching Note** may only narrate that packet and must pass a deterministic **Faithfulness Check** before display.

## Considered Options

- Direct LLM prompting over PGN/FEN — rejected because LLMs hallucinate piece positions, illegal lines, and move quality verdicts.
- Pure tool-calling agent without post-generation verification — rejected because factual error rates remain unacceptably high even with tools.

## Consequences

- Layer 1 delivers immediate, zero-hallucination coaching before any LLM is even enabled.
- Every LLM failure, quota exhaustion, or failed **Faithfulness Check** degrades cleanly to a deterministic note from the **Evidence Packet**.
- Changing the **Evidence Packet** schema requires updating both narration prompts and **Faithfulness Check** fixtures.
