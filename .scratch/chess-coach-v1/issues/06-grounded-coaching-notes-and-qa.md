# 06: Grounded Coaching Notes, Q&A chat, and Faithfulness Check

**What to build:** Pair Goal 1 (post-**Game** **Coaching Notes**) and Goal 3 (interactive grounded Q&A chat on any **Game** or **Deviation**) together behind Cloudflare AI Gateway. Default to **Cloudflare Workers AI (free Neurons)** when no external key is set, allow an optional bring-your-own Google AI Studio key, and always fall back cleanly to deterministic **Evidence Packet** notes. Gate every AI reply with a deterministic **Faithfulness Check** that catches both wrong moves and ungrounded deep-calculation tactical claims before anything reaches the screen.

**Blocked by:** 05: Browser Stockfish 19 Lite and deterministic Evidence Packet

**Status:** ready-for-agent

- [ ] AI Gateway routing chain honors: optional BYO Google AI Studio key → default Cloudflare Workers AI free Neurons → deterministic **Evidence Packet** template (never sends **Player** **Games** to Google AI Studio free tier by default).
- [ ] Prompts never pass raw FENs to the model; they send only the compact `TRACE-Chess` subgraph, executed motif facts, **Deviation** record, and verbatim **Repertoire** Study notes/ideas/traps.
- [ ] Model emits structured JSON claims (referenced moves, squares, eval verdict, cited numbers, tactical/threat claims grounded in PV line IDs or Study notes).
- [ ] Deterministic **Faithfulness Check** blocks illegal moves, bare-square false matches, flipped eval verdicts, unverified numbers, and any multi-move tactic/threat claim not backed by verified engine PV lines or Study notes — falling back cleanly with a visible proof badge when blocked.
- [ ] Interactive Q&A chat answers questions about the selected **Game**/**Deviation** with tappable cited engine lines and verbatim Study quotes.
- [ ] Unit/integration tests verify Gateway fallback order, quota exhaustion fallback, and poisoned fixtures covering both illegal moves and fabricated deep-calculation traps.
